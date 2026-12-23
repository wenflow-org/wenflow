import {
  SkillDefinition,
  SkillExecutionResult,
} from '../protocol';
import { callPrompt } from '../../composers/prompt-composer';
import { adaptToRuntimeEnvelope } from '../../services/prompt-lab/envelope-adapter';
import { buildDefaultRuntimeContract } from '../../services/prompt-lab/runtime-contract';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import {
  registerJudge,
  runJudge,
  type DecisionCallOptions,
  type DecisionRequest,
  type DecisionResponse,
  type JudgeDefinition,
  type JudgeResponseLike,
} from '../../services/decision';
import { gateVerdict, recordGateTelemetry } from '../../services/gates';
import {
  PATH_REVIEW_DIMENSION_KEYS,
  PATH_REVIEW_PASS_THRESHOLD,
  PATH_REVIEW_TIER_KEYS,
  PATH_REVIEW_TIER_SCORES,
  computePathReviewNeedsReplan,
  computePathReviewScore,
  validatePathReviewOutput,
  type PathReviewDimensionKey,
  type PathReviewDimensions,
  type PathReviewTier,
} from './contract';

export { PATH_REVIEW_PASS_THRESHOLD, computePathReviewNeedsReplan } from './contract';

// File-as-Truth：systemPrompt 以 prompts/core/path-reviewer.yaml 为唯一事实源
export const PATH_REVIEWER_PROMPT = loadPromptFile('skill:path-reviewer')?.systemPrompt || '';

export const pathReviewerDefinition: SkillDefinition = {
  name: 'path-reviewer',
  displayName: '路径质量评审器',
  version: '1.0.0',
  category: 'analysis',
  description: '对 path-planning 生成的路径做 CIDDP 五维度评分，低于阈值输出重规划指令',
  inputSchema: {
    type: 'object',
    properties: {
      pathPlan: { type: 'object', required: true },
      goalContext: { type: 'object', required: true },
      prerequisiteTree: { type: 'object' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      score: { type: 'number' },
      dimensions: { type: 'object' },
      issues: { type: 'array' },
      passed: { type: 'boolean' },
      replanInstructions: { type: 'string' },
    },
  },
  capabilities: ['path-quality-review', 'cidpp-evaluation'],
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0,
  }
};

export interface PathReviewerIssue {
  dimension: string;
  severity: string;
  description: string;
  suggestion: string;
}

export interface PathReviewerOutput {
  [key: string]: unknown;
  score: number;
  dimensions: PathReviewDimensions;
  issues: PathReviewerIssue[];
  passed: boolean;
  replanInstructions?: string | null;
}

function normalizeIssues(raw: unknown): PathReviewerIssue[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      const item = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
      return {
        dimension: typeof item.dimension === 'string' && (PATH_REVIEW_DIMENSION_KEYS as readonly string[]).includes(item.dimension) ? item.dimension : 'clarity',
        severity: typeof item.severity === 'string' && ['low', 'medium', 'high'].includes(item.severity) ? item.severity : 'medium',
        description: typeof item.description === 'string' ? item.description.trim().slice(0, 300) : '',
        suggestion: typeof item.suggestion === 'string' ? item.suggestion.trim().slice(0, 300) : '',
      };
    })
    .filter((item) => item.description);
}

/**
 * 归一化前校验：五个维度必须齐全（档位 strong|adequate|weak|fail，兼容旧 0-1 数字），
 * needsReplan（加权分不达标 ∨ severity=high ∨ fail 档）时必须带返工指令。
 * 失败即抛（callPrompt 会按 retryStrategy 重试）；重试耗尽后调用方记「证据不足」。
 */
export function validatePathReviewerOutput(parsed: unknown) {
  const verdict = validatePathReviewOutput(parsed);
  if (verdict.valid === false) {
    return { valid: false as const, failureReason: verdict.failureReason };
  }
  return { valid: true as const };
}

const TIER_CRITERIA: Record<PathReviewTier, string> = {
  strong: '优秀：结构清晰、无硬伤、可直接高质量教学执行',
  adequate: '合格：核心链路成立，偶有小瑕疵但不影响整体推进',
  weak: '偏弱：存在明显缺口、跨度过大或贴合度不足，建议局部调整',
  fail: '不合格：存在终点前置/概念偷跑/与目标脱节等结构性红线',
};

const DIMENSION_PROMPTS: Record<PathReviewDimensionKey, string> = {
  clarity: '路径结构与阶段命名是否清晰（无功能模块名、阶段目标明确）？',
  integrity: '认知递进与前置依赖是否完整（无终点前置/概念偷跑/断层）？',
  depth: '深度与节奏分配是否合理（不过浅也不过载）？',
  practicality: '各阶段是否可落地、有可验证产出与真实应用场景？',
  pertinence: '是否紧扣用户真实学习目标与确认方案，不跑题？',
};

export interface PathReviewDecisionResult {
  dimensions: PathReviewDimensions;
  tiers: Record<PathReviewDimensionKey, PathReviewTier>;
  score: number;
  passed: boolean;
  confidence: number;
}

interface PathReviewJudgeInput {
  pathPlan: unknown;
  goalContext?: unknown;
  prerequisiteTree?: unknown;
}

type PathReviewJudgeOutput = Record<string, { choice?: string; confidence?: number }>;

const pathReviewDimensionsJudge: JudgeDefinition<PathReviewJudgeInput, PathReviewJudgeOutput> = {
  id: 'path-reviewer-dimensions-decision',
  label: '路径 CIDDP 评审',
  stage: 'path',
  description: '对五维质量档位做快速分诊，全过则跳过重型审稿。',
  policy: { timeoutMs: 8_000, failMode: 'open' },
  buildRequest(input: PathReviewJudgeInput): DecisionRequest {
    const plan = input.pathPlan && typeof input.pathPlan === 'object'
      ? input.pathPlan as Record<string, unknown>
      : {};
    const cognitiveCore = plan.cognitiveCore && typeof plan.cognitiveCore === 'object'
      ? plan.cognitiveCore as { coreConcepts?: unknown }
      : null;
    const milestones = Array.isArray(plan.milestones)
      ? plan.milestones.slice(0, 12).map((entry, idx: number) => {
          const m = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
          return {
            idx: idx + 1,
            title: String(m.title || ''),
            goal: String(m.goal || '').slice(0, 160),
            rationale: m.rationale || null,
          };
        })
      : [];
    const state = JSON.stringify({
      goalContext: input.goalContext ?? null,
      pathPlan: {
        title: plan.title || null,
        summary: String(plan.summary || '').slice(0, 240),
        topology: plan.topology || null,
        estimatedHours: plan.estimatedHours ?? null,
        coreConcepts: Array.isArray(cognitiveCore?.coreConcepts)
          ? cognitiveCore.coreConcepts.slice(0, 10)
          : undefined,
        milestones,
      },
    });
    const questions: DecisionRequest['questions'] = {};
    for (const key of PATH_REVIEW_DIMENSION_KEYS) {
      questions[key] = {
        type: 'choice',
        question: DIMENSION_PROMPTS[key],
        criteria: TIER_CRITERIA,
      };
    }
    return { state, questions };
  },
  parse(response: JudgeResponseLike): PathReviewJudgeOutput {
    const out: PathReviewJudgeOutput = {};
    for (const [key, ans] of Object.entries(response.answers ?? {})) {
      out[key] = {
        ...(typeof ans?.choice === 'string' ? { choice: ans.choice } : {}),
        ...(typeof ans?.confidence === 'number' && Number.isFinite(ans.confidence)
          ? { confidence: ans.confidence }
          : {}),
      };
    }
    return out;
  },
};

registerJudge(pathReviewDimensionsJudge);

/**
 * 可选决策模型异构评审（System One / 统一判定层）：
 * 对 CIDDP 五维用 5×choice（strong|adequate|weak|fail）独立定档，消除同族模型自评偏差。
 * 全部通过时可直接短路跳过 chat LLM；未启用/异常返回 null，无缝回退 `callPrompt('skill:path-reviewer')`。
 */
export async function judgePathReviewDimensionsByDecisionModel(
  input: PathReviewJudgeInput,
  options: {
    timeoutMs?: number;
    decideImpl?: (
      request: DecisionRequest,
      callOptions?: DecisionCallOptions,
    ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
  } = {},
): Promise<PathReviewDecisionResult | null> {
  const outcome = await runJudge<PathReviewJudgeInput, PathReviewJudgeOutput>(
    'path-reviewer-dimensions-decision',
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
        gate: 'path-reviewer-dimensions-decision',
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

  const answers = outcome.value;
  const tiers = {} as Record<PathReviewDimensionKey, PathReviewTier>;
  const dimensions = {} as PathReviewDimensions;
  const confs: number[] = [];

  for (const key of PATH_REVIEW_DIMENSION_KEYS) {
    const ans = answers[key];
    const choice = ans?.choice;
    if (typeof choice !== 'string' || !(PATH_REVIEW_TIER_KEYS as readonly string[]).includes(choice)) {
      recordGateTelemetry({
        ...gateVerdict({
          gate: 'path-reviewer-dimensions-decision',
          action: 'pass',
          confidence: 0,
          fallback: 'error',
          reason: `invalid-tier-${key}`,
        }),
        latencyMs: outcome.latencyMs,
      });
      return null;
    }
    const tier = choice as PathReviewTier;
    tiers[key] = tier;
    dimensions[key] = PATH_REVIEW_TIER_SCORES[tier];
    if (typeof ans?.confidence === 'number' && Number.isFinite(ans.confidence)) {
      confs.push(ans.confidence);
    }
  }

  const score = computePathReviewScore(dimensions);
  const hasFail = Object.values(tiers).includes('fail');
  const passed = score >= PATH_REVIEW_PASS_THRESHOLD && !hasFail;
  const confidence = confs.length > 0 ? confs.reduce((s, v) => s + v, 0) / confs.length : 0.75;

  recordGateTelemetry({
    ...gateVerdict({
      gate: 'path-reviewer-dimensions-decision',
      action: passed ? 'pass' : 'escalate',
      confidence,
      reason: passed ? 'decision-passed' : 'decision-flagged-replan',
    }),
    latencyMs: outcome.latencyMs,
  });
  return { dimensions, tiers, score, passed, confidence };
}

export async function pathReviewer(input: unknown): Promise<SkillExecutionResult<PathReviewerOutput>> {
  const startedAt = Date.now();
  try {
    const inputRecord = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    const pathPlan = inputRecord.pathPlan && typeof inputRecord.pathPlan === 'object' ? inputRecord.pathPlan : null;
    if (!pathPlan) {
      throw new Error('PATH_REVIEWER_INVALID_INPUT: pathPlan is required');
    }
    const decisionReview = await judgePathReviewDimensionsByDecisionModel({
      pathPlan,
      goalContext: inputRecord.goalContext,
      prerequisiteTree: inputRecord.prerequisiteTree,
    });
    if (decisionReview && decisionReview.passed) {
      const artifact = {
        score: decisionReview.score,
        dimensions: decisionReview.dimensions,
        issues: [] as PathReviewerIssue[],
        passed: true,
        replanInstructions: null as string | null,
      };
      const runtimeEnvelope = adaptToRuntimeEnvelope({
        contract: buildDefaultRuntimeContract('path-reviewer'),
        artifact,
        phase: 'path-reviewed',
        status: 'succeeded',
        isTerminal: true,
        nextAction: null,
        nextState: null,
      });
      return {
        success: true,
        output: { ...artifact, runtimeEnvelope },
        duration: Date.now() - startedAt,
      };
    }
    const result = await callPrompt<unknown, PathReviewerOutput>({
      agentId: 'skill:path-reviewer',
      defaultSystemPrompt: PATH_REVIEWER_PROMPT,
      requireActivePrompt: true,
      caller: { skillId: 'path-reviewer' },
      // 稳定前缀（默认启用；PAYLOAD_STABLE_PREFIX=0 回退旧序）：prerequisiteTree(常量) 前置，pathPlan 后置
      buildUserPayload: (payload) => {
        const fields = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
        return process.env.PAYLOAD_STABLE_PREFIX !== '0'
          ? {
              prerequisiteTree: fields.prerequisiteTree || null,
              goalContext: fields.goalContext || null,
              pathPlan: fields.pathPlan,
            }
          : {
              pathPlan: fields.pathPlan,
              goalContext: fields.goalContext || null,
              prerequisiteTree: fields.prerequisiteTree || null,
            };
      },
      normalizeOutput: (parsed, _payload) => {
        const verdict = validatePathReviewOutput(parsed);
        if (verdict.valid === false) {
          // 理论上 callPrompt 已用 validateParsedOutput 拦过一次；这里防归一化绕过校验。
          throw new Error(verdict.failureReason);
        }
        const parsedRecord = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
        const dims: PathReviewDimensions = verdict.dimensions;
        const finalScore = verdict.score;
        return {
          score: finalScore,
          dimensions: dims,
          issues: normalizeIssues(parsedRecord.issues),
          // #172-6① + 2026-11-22 合取闸：passed 由平台确定性判定（加权分 + severity=high
          // 结构红线 + fail 档三合一，见 contract.ts），不采信模型自报 passed/score。
          passed: !verdict.needsReplan,
          replanInstructions: typeof parsedRecord.replanInstructions === 'string' ? parsedRecord.replanInstructions.trim() : null,
        };
      },
      validateParsedOutput: (parsed) => validatePathReviewerOutput(parsed),
      mapEnvelope: (output, _input, runtimeContract) => adaptToRuntimeEnvelope({
        contract: runtimeContract,
        artifact: output,
        phase: 'path-reviewed',
        status: output.passed ? 'succeeded' : 'blocked',
        isTerminal: true,
        nextAction: output.passed ? null : 'replan',
        nextState: null,
      }),
      retryStrategy: {
        maxAttempts: 2,
        onValidationFail: ({ failureReason }) => `请只输出一个路径评审 JSON 对象：dimensions 五维（clarity/integrity/depth/practicality/pertinence）各填 strong|adequate|weak|fail 档位（不要小数分数），先在 issues 里列具体缺陷（含 severity/dimension/description/suggestion）再定档；存在 severity=high 缺陷、或五维出现任意 fail/weak 档位、或加权分不达 0.75 时必须给出具体 replanInstructions。上次失败原因：${failureReason}`,
      },
    }, input);

    if (!result.success || !result.output) {
      throw new Error(result.error?.message || 'PATH_REVIEWER_INVALID');
    }

    // 总分与 dimensions 加权一致性（确定性兜底，防 LLM 自报总分与分项不一致）：
    // 若异构决策模型已给出 5 维档位但未通过，则锚定决策模型的 dimensions/score，并用 chat LLM 补充 issues/replanInstructions。
    const dimensions = decisionReview
      ? decisionReview.dimensions
      : (result.output.dimensions as PathReviewDimensions);
    const finalScore = computePathReviewScore(dimensions);
    const failTiers = new Set<PathReviewDimensionKey>();
    if (decisionReview) {
      for (const key of PATH_REVIEW_DIMENSION_KEYS) {
        if (decisionReview.tiers[key] === 'fail') failTiers.add(key);
      }
    }
    const passed = decisionReview
      ? !(finalScore < PATH_REVIEW_PASS_THRESHOLD || computePathReviewNeedsReplan(result.output.issues, failTiers))
      : result.output.passed;

    return {
      success: true,
      output: {
        score: finalScore,
        dimensions,
        issues: result.output.issues,
        passed,
        replanInstructions: result.output.replanInstructions,
        runtimeEnvelope: result.runtimeEnvelope,
        _debug: {
          rawModelOutput: result.debug.rawModelOutput,
          extractedJson: result.debug.extractedJson,
          userPayload: result.debug.userPayload,
          systemPromptVersion: result.debug.systemPromptVersion,
        },
      },
      duration: result.debug.durationMs,
    };
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : 'Unknown error';
    return {
      success: false,
      error: {
        code: 'PATH_REVIEWER_FAILED',
        message
      },
      duration: 0,
    };
  }
}

export default pathReviewer;