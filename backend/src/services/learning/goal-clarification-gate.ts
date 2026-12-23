/**
 * Phase 2：澄清契约门控的响应改写（纯函数，服务层只负责开关与日志）。
 *
 * 与 Phase 1 shadow 的区别：
 * - shadow 只记「本应拦截」；
 * - 本模块在 enabled=true 时真的把 proposing/ready 回落到 understanding，
 *   清掉 confirmedProposal，并把 reply 替换成一条澄清提问。
 *
 * 开关：默认开启；`GOAL_CLARIFICATION_ENFORCE=0` 显式关闭，回滚到 Phase 1 / 旧行为。
 */
import {
  decideClarificationConfirmationGate,
  decideClarificationGate,
  isClarificationEnforceEnabled,
  type ClarificationConfirmationGateDecision,
  type ClarificationGateDecision,
} from './goal-clarification-contract';
import {
  registerJudge,
  runJudge,
  type DecisionCallOptions,
  type DecisionRequest,
  type DecisionResponse,
  type JudgeDefinition,
  type JudgeResponseLike,
} from '../decision';
import { gateVerdict, recordGateTelemetry } from '../gates';

interface GoalGateGoalConversation {
  clarification?: unknown;
  nextAction?: string | null;
  confirmedProposal?: unknown;
  nextQuestions?: unknown;
  quickReplies?: unknown;
  [key: string]: unknown;
}

interface GoalGateInternal {
  core?: {
    stage?: string;
    isCompleted?: boolean;
    [key: string]: unknown;
  };
  ext?: {
    goalConversation?: GoalGateGoalConversation;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface GoalGateEnvelope {
  businessState?: {
    phase?: string;
    isTerminal?: boolean;
    nextAction?: string | null;
    [key: string]: unknown;
  };
  artifact?: unknown;
  contextUpdate?: {
    nextState?: unknown;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface GoalGateResponse {
  userVisible: string;
  internal: GoalGateInternal;
  runtimeEnvelope?: GoalGateEnvelope;
}

export interface ClarificationGateBlockedInfo {
  conversationId: string;
  stage: string | null;
  blocking: ClarificationGateDecision['blocking'];
  prompt: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/**
 * 如果契约不允许提案，则把响应改写成「澄清回合」：
 * - core.stage / runtimeEnvelope.phase → understanding
 * - confirmedProposal → null（前端不再出确认卡）
 * - reply → 最高优先级 unknown 的提问（或按缺口生成的兜底提问）
 * - nextQuestions / quickReplies → 新提问
 *
 * 不改 DB、不写日志；onBlocked 由调用方决定如何留痕。
 */
export function applyClarificationGateToResponse<T extends GoalGateResponse>(
  response: T,
  options: {
    conversationId: string;
    enabled: boolean;
    requireContract?: boolean;
    onBlocked?: (info: ClarificationGateBlockedInfo) => void;
  }
): T {
  if (!options.enabled) return response;

  const goalConversation = response?.internal?.ext?.goalConversation;
  if (!goalConversation || typeof goalConversation !== 'object') return response;

  const stage = response?.runtimeEnvelope?.businessState?.phase
    || response?.internal?.core?.stage
    || null;
  const decision = decideClarificationGate({
    clarification: goalConversation.clarification,
    nextAction: goalConversation.nextAction,
    confirmedProposal: goalConversation.confirmedProposal,
    requireContract: options.requireContract,
    stage,
  });
  if (!decision.blocked || !decision.prompt) return response;

  const prompt = decision.prompt;
  options.onBlocked?.({
    conversationId: options.conversationId,
    stage,
    blocking: decision.blocking,
    prompt,
  });

  const internal = response.internal;
  const ext = internal.ext || {};
  const nextInternal: GoalGateInternal = {
    ...internal,
    core: {
      ...(internal.core || {}),
      stage: 'understanding',
      isCompleted: false,
    },
    ext: {
      ...ext,
      goalConversation: {
        ...goalConversation,
        confirmedProposal: null,
        nextQuestions: [prompt],
        quickReplies: [],
        // 诊断留痕：模型原本可能写 propose，门控后统一记 ask。
        nextAction: 'ask',
      },
    },
  };

  const envelope = response.runtimeEnvelope;
  const nextEnvelope: GoalGateEnvelope | undefined = envelope
    ? {
        ...envelope,
        businessState: {
          ...(envelope.businessState || {}),
          phase: 'understanding',
          isTerminal: false,
          nextAction: 'ask',
        },
        ...(envelope.artifact && typeof envelope.artifact === 'object'
          ? {
              artifact: {
                ...asRecord(envelope.artifact),
                reply: prompt,
                confirmedProposal: null,
                nextQuestions: [prompt],
                quickReplies: [],
              },
            }
          : {}),
        ...(envelope.contextUpdate
          ? {
              contextUpdate: {
                ...envelope.contextUpdate,
                ...(envelope.contextUpdate.nextState && typeof envelope.contextUpdate.nextState === 'object'
                  ? {
                      nextState: {
                        ...asRecord(envelope.contextUpdate.nextState),
                        stage: 'understanding',
                        confirmedProposal: null,
                      },
                    }
                  : {}),
              },
            }
          : {}),
      }
    : undefined;

  return {
    ...response,
    userVisible: prompt,
    internal: nextInternal,
    ...(nextEnvelope ? { runtimeEnvelope: nextEnvelope } : {}),
  } as T;
}

/** 服务层入口：读 env 开关，默认开启（`GOAL_CLARIFICATION_ENFORCE=0` 回滚）。 */
export function enforceClarificationGate<T extends GoalGateResponse>(
  response: T,
  options: {
    conversationId: string;
    env?: NodeJS.ProcessEnv;
    requireContract?: boolean;
    onBlocked?: (info: ClarificationGateBlockedInfo) => void;
  }
): T {
  return applyClarificationGateToResponse(response, {
    conversationId: options.conversationId,
    enabled: isClarificationEnforceEnabled(options.env),
    requireContract: options.requireContract,
    onBlocked: options.onBlocked,
  });
}

/**
 * 确认边界入口（2026-11-21）：用户点确认/打字确认、即将绑定路径之前调用。
 *
 * - 没有 `clarification`（历史会话/旧夹具）→ legacy=true、blocked=false，行为与今天一致；
 * - 新会话契约不满足严格口径 → blocked=true，调用方应**不要**绑定路径，改用 `prompt`
 *   写回一条澄清回合（与提案门控同一回滚开关 `GOAL_CLARIFICATION_ENFORCE=0`）。
 *
 * 说明：本函数只做判定，不改 DB、不改响应；服务层调用点见 goal-conversation.service
 * 的 `advanceConfirmedProposal`（由主协调者接线）。
 */
export function enforceClarificationConfirmationGate(input: {
  clarification?: unknown;
  requireContract?: boolean;
  env?: NodeJS.ProcessEnv;
}): ClarificationConfirmationGateDecision {
  if (!isClarificationEnforceEnabled(input.env)) {
    return {
      blocked: false,
      blocking: [],
      prompt: null,
      legacy: input.clarification === undefined || input.clarification === null,
    };
  }
  return decideClarificationConfirmationGate(input);
}

export interface GoalTriageDecisionVerdict {
  blockingNeed: 'none' | 'emotional' | 'referral';
  blockingConfidence: number;
  stoppingScope: 'instance' | 'class';
  readyToProposeProb: number;
}

const BLOCKING_NEEDS = new Set(['none', 'emotional', 'referral']);
const STOPPING_SCOPES = new Set(['instance', 'class']);

interface GoalTriageJudgeInput {
  userMessage: string;
  understanding?: Record<string, unknown>;
  proposedStage?: string | null;
  hasProposal?: boolean;
}

const goalTriageJudge: JudgeDefinition<GoalTriageJudgeInput, GoalTriageDecisionVerdict> = {
  id: 'goal-triage-decision',
  label: '目标分诊裁判',
  stage: 'goal',
  description: '高置信度判定是否信息已足可进入方案，或需继续澄清。',
  policy: { timeoutMs: 8_000, failMode: 'open' },
  buildRequest(input: GoalTriageJudgeInput): DecisionRequest {
    const state = JSON.stringify({
      userMessage: String(input.userMessage || '').slice(0, 400),
      proposedStage: input.proposedStage ?? null,
      hasProposal: Boolean(input.hasProposal),
      understanding: input.understanding ?? null,
    });
    return {
      state,
      questions: {
        blockingNeed: {
          type: 'choice',
          question: '学习者当前是否存在阻断建路径的情绪危机或超边界转介需求？',
          criteria: {
            none: '正常学习诉求，无情绪危机或专业转介需求',
            emotional: '明显情绪危机/心理困扰，需先安抚而非建学习路径',
            referral: '需专业医疗/法律/临床转介，超出学习辅导边界',
          },
        },
        stoppingScope: {
          type: 'choice',
          question: '学习者诉求的范围是单点一次性问题还是可迁移的一类能力？',
          criteria: {
            instance: '只解决眼前单个具体问题或一次性操作，不需要系统学习路径',
            class: '希望掌握一类可迁移能力或知识体系，适合生成学习路径',
          },
        },
        readyToPropose: {
          type: 'noul',
          instructions: '当前是否已经收集到足够明确的学习目标、起点与产出范围，可以直接给出学习路径方案提案（而非继续澄清）？',
        },
      },
    };
  },
  parse(response: JudgeResponseLike): GoalTriageDecisionVerdict {
    const bn = response?.answers?.blockingNeed;
    const ss = response?.answers?.stoppingScope;
    const rp = response?.answers?.readyToPropose;
    const blockingNeed = typeof bn?.choice === 'string' && BLOCKING_NEEDS.has(bn.choice)
      ? (bn.choice as GoalTriageDecisionVerdict['blockingNeed'])
      : 'none';
    const blockingConfidence = typeof bn?.confidence === 'number' && Number.isFinite(bn.confidence) ? bn.confidence : 0;
    const stoppingScope = typeof ss?.choice === 'string' && STOPPING_SCOPES.has(ss.choice)
      ? (ss.choice as GoalTriageDecisionVerdict['stoppingScope'])
      : 'class';
    const readyToProposeProb = typeof rp?.noul === 'number' && Number.isFinite(rp.noul) ? rp.noul : 0.5;
    return { blockingNeed, blockingConfidence, stoppingScope, readyToProposeProb };
  },
};

registerJudge(goalTriageJudge);

/**
 * 可选决策模型分诊与提案就绪门禁（统一判定层）：
 * 在 `enforceClarificationGate` 之前独立判定 blockingNeed / stoppingScope / readyToPropose，
 * 防止主对话 LLM 一边聊天一边误放行提案或漏判情绪/转介阻断。
 * 未启用、未配置或异常一律返回 null，完全不影响原有逻辑。
 */
export async function adjudicateGoalTriageByDecisionModel(
  input: GoalTriageJudgeInput,
  options: {
    timeoutMs?: number;
    decideImpl?: (
      request: DecisionRequest,
      callOptions?: DecisionCallOptions,
    ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
  } = {},
): Promise<GoalTriageDecisionVerdict | null> {
  const outcome = await runJudge<GoalTriageJudgeInput, GoalTriageDecisionVerdict>(
    'goal-triage-decision',
    input,
    { timeoutMs: options.timeoutMs, decideImpl: options.decideImpl }
  );
  if (!outcome.ok || !outcome.value) {
    if (outcome.reason === 'observe' || outcome.reason === 'off') return null;
    const fb = outcome.reason === 'timeout'
      ? 'timeout'
      : outcome.reason === 'disabled'
        ? 'disabled'
        : outcome.reason === 'not-configured'
          ? 'not-configured'
          : 'error';
    recordGateTelemetry({
      ...gateVerdict({
        gate: 'goal-triage-decision',
        action: 'pass',
        confidence: 0,
        fallback: fb,
        reason: fb === 'disabled' || fb === 'not-configured'
          ? fb
          : (outcome.error instanceof Error ? outcome.error.message.slice(0, 120) : String(outcome.error ?? outcome.reason)),
      }),
      latencyMs: outcome.latencyMs,
    });
    return null;
  }

  const verdict = outcome.value;
  recordGateTelemetry({
    ...gateVerdict({
      gate: 'goal-triage-decision',
      action: verdict.blockingNeed !== 'none' && verdict.blockingConfidence >= 0.85 ? 'escalate' : 'pass',
      confidence: Math.max(verdict.blockingConfidence, verdict.readyToProposeProb),
      reason: `bn:${verdict.blockingNeed}|scope:${verdict.stoppingScope}`,
    }),
    latencyMs: outcome.latencyMs,
  });
  return verdict;
}

/**
 * 高置信度叠层（>= 0.85）：只在决策模型高置信判出阻断或明显未就绪时介入，
 * 中/低置信度与 null 均原样放行。
 */
export function applyDecisionTriageOverlay<T extends GoalGateResponse>(
  response: T,
  verdict: GoalTriageDecisionVerdict | null,
): T {
  if (!verdict) return response;
  const gc = response?.internal?.ext?.goalConversation;
  if (!gc || typeof gc !== 'object') return response;

  let changed = false;
  const nextGc: GoalGateGoalConversation = { ...gc };

  if (verdict.blockingNeed !== 'none' && verdict.blockingConfidence >= 0.85) {
    const clarification = asRecord(gc.clarification);
    nextGc.clarification = { ...clarification, blockingNeed: verdict.blockingNeed };
    changed = true;
  }
  if (verdict.readyToProposeProb <= 0.15 && gc.nextAction === 'propose') {
    nextGc.nextAction = 'ask';
    changed = true;
  }

  if (!changed) return response;
  return {
    ...response,
    internal: {
      ...response.internal,
      ext: {
        ...(response.internal?.ext || {}),
        goalConversation: nextGc,
      },
    },
  };
}
