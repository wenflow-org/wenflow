import {
  SkillDefinition,
  SkillExecutionResult,
} from '../protocol';
import { callPrompt } from '../../composers/prompt-composer';
import { mapSkillOutputEnvelope } from '../../core/envelope-adapter';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import {
  type VirtualLearnerPersona,
  type VirtualLearnerStory,
  type FrictionBudget,
  decideFrictionTrigger,
  PERSONA_FIELD_ANCHORS_HINT,
  projectSimulatorPayload,
  collectVisibleHistoryImages,
} from '../virtual-learner-shared';
import { buildVisionContent } from '../../utils/vision-content';

export const VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_MAX_TOKENS = 1200;
export const VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_TEMPERATURE = 0.8;
export const VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATION_FAILED = 'VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATION_FAILED';

// File-as-Truth：运行时生效的 ACTIVE prompt 由 prompts/core/*.yaml 编译而来，
// 这里只从编译产物加载，不内嵌第二份 prompt，避免双源漂移。
export const VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_PROMPT =
  loadPromptFile('skill:simulation-goal-dialogue')?.systemPrompt || '';

export type GoalLearnerPhase = 'opening' | 'understanding' | 'proposal_evaluation';

export interface GoalLearnerVisibleMessage {
  role: 'learner' | 'goal_agent';
  content: string;
  /** 配图（#123）：目标阶段对话当前无图，保留通道以待后续（如学习者上传参考图） */
  images?: Array<{ url: string; caption?: string | null }>;
}

export interface GoalLearnerSimulationInput {
  learner: VirtualLearnerPersona | Record<string, unknown>;
  story?: VirtualLearnerStory | Record<string, unknown> | null;
  visibleContext: {
    history: GoalLearnerVisibleMessage[];
    lastGoalAgentMessage?: string;
  };
  currentPhase: GoalLearnerPhase;
  previousLearnerState?: Record<string, unknown> | null;
  /** 学习者长期记忆（已掌握/到期复习/最近完成），供自然引用 */
  learnerMemory?: {
    mastered?: string[];
    dueReview?: string[];
    struggling?: string[];
    recentCompleted?: string[];
  } | null;
  /** 控制学习者对抗度. 默认 'normal' */
  frictionBudget?: FrictionBudget;
  task?: Record<string, unknown>;
}

export interface GoalLearnerSimulationOutput {
  reply: string;
  emotion: 'neutral' | 'slightly_frustrated' | 'happy' | 'confident' | 'confused' | string;
  /**
   * 本轮之后真人是否暂时不再发消息（去忙/离线/已得到答案/明确拒绝）。
   * 协调器据此提前收尾 Goal 回合，避免"告别死循环"（2026-11-11 真机 8 轮复读）。
   */
  shouldEnd?: boolean;
  /** shouldEnd=true 的一句话原因：leaving|satisfied|declining|no_more_questions */
  endReason?: string;
  /** 当 LLM 失败/校验失败时返回兜底数据, 评估时应排除这些 turn */
  degraded?: boolean;
  learnerState: {
    phaseFocus: GoalLearnerPhase;
    feltUnderstood: number;
    problemClarity: number;
    proposalFit: number;
    taskRelevance: number;
    executionConcern: number;
    willingToTry: boolean;
    readyToProceed: boolean;
    wantsClarification: boolean;
    readyToAdvance: boolean;
    goalReadiness: number;
    remainingUnknowns: string[];
  };
  debug?: {
    visibleSignal?: string;
    stateChangeReason?: string;
    /** 归一化补齐检测：LLM 未输出、由代码用 fallback 默认值填充的状态字段统计 */
    normalizedFallback?: {
      fieldCount: number;
      fields: string[];
    };
    rawModelOutput?: string;
    extractedJson?: string;
    systemPromptVersion?: number;
  };
  runtimeEnvelope?: ReturnType<typeof mapSkillOutputEnvelope>;
}

export const virtualLearnerGoalDialogueSimulatorDefinition: SkillDefinition = {
  name: 'simulation-goal-dialogue',
  displayName: '虚拟学习者 Goal 对话模拟器',
  version: '1.0.0',
  category: 'generation',
  description: '基于学习者画像、故事触发面和 Goal Agent 可见上下文，模拟虚拟学习者在 Goal 阶段的自然反应与方案适配感。',
  inputSchema: {
    type: 'object',
    properties: {
      learner: { type: 'object', description: '学习者画像', required: true },
      story: { type: 'object', description: '故事触发面' },
      visibleContext: { type: 'object', description: '完整可见对话上下文', required: true },
      currentPhase: { type: 'string', description: 'opening|understanding|proposal_evaluation', required: true },
      previousLearnerState: { type: 'object', description: '上一轮学习者主观状态' },
      task: { type: 'object', description: '结构化任务说明' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      reply: { type: 'string', description: '学习者自然回复' },
      emotion: { type: 'string', description: '当前情绪' },
      // 离场语义（2026-11-11）：协调器直接消费，不进字段路由；admin 契约视图需与 core fields 对齐
      shouldEnd: { type: 'boolean', description: '本轮之后真人是否暂时不再发消息（去忙/离线/得到答案/拒绝）' },
      endReason: { type: 'string', description: 'shouldEnd=true 的原因：leaving|satisfied|declining|no_more_questions' },
      learnerState: { type: 'object', description: 'Goal 阶段学习者主观状态' },
      debug: { type: 'object', description: '调试信息' },
    },
  },
  capabilities: ['goal-stage-learner-simulation', 'proposal-fit-evaluation', 'visible-context-roleplay'],
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0,
  }
};

function clamp01(value: unknown, fallback: number) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, num));
}

function safeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function safeBool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => safeText(item)).filter(Boolean).slice(0, 5);
}

function sanitizeVisibleContent(text: string): string {
  return safeText(text)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function normalizePhase(value: unknown): GoalLearnerPhase {
  return value === 'opening' || value === 'proposal_evaluation' ? value : 'understanding';
}

function buildFallback(input: GoalLearnerSimulationInput): GoalLearnerSimulationOutput {
  const phaseFocus = normalizePhase(input.currentPhase);
  const previous = input.previousLearnerState || {};
  const lastGoalAgentMessage = sanitizeVisibleContent(input.visibleContext?.lastGoalAgentMessage || '');
  const reply = phaseFocus === 'opening'
    ? safeText(input.story?.visibleOpening) || '我最近有个事情卡住了，想先弄明白到底问题在哪。'
    : lastGoalAgentMessage
      ? '嗯，我听懂你的意思了。我可以先按这个方向试一下，但有些现实细节我可能还要边做边看。'
      : '嗯，我先按自己的情况说一下。';

  const proposalFit = phaseFocus === 'proposal_evaluation' ? clamp01(previous.proposalFit, 0.62) : clamp01(previous.proposalFit, 0.3);
  const taskRelevance = phaseFocus === 'proposal_evaluation' ? clamp01(previous.taskRelevance, 0.65) : clamp01(previous.taskRelevance, 0.35);
  const executionConcern = clamp01(previous.executionConcern, phaseFocus === 'proposal_evaluation' ? 0.55 : 0.45);
  const willingToTry = phaseFocus === 'proposal_evaluation' ? safeBool(previous.willingToTry, proposalFit >= 0.55) : false;
  const readyToProceed = phaseFocus === 'proposal_evaluation' ? safeBool(previous.readyToProceed, willingToTry && executionConcern < 0.75) : false;

  return {
    reply,
    emotion: 'neutral',
    shouldEnd: false,
    endReason: '',
    learnerState: {
      phaseFocus,
      feltUnderstood: clamp01(previous.feltUnderstood, phaseFocus === 'opening' ? 0.25 : 0.58),
      problemClarity: clamp01(previous.problemClarity, phaseFocus === 'opening' ? 0.28 : 0.55),
      proposalFit,
      taskRelevance,
      executionConcern,
      willingToTry,
      readyToProceed,
      wantsClarification: !readyToProceed,
      readyToAdvance: readyToProceed,
      goalReadiness: readyToProceed ? 0.86 : Math.max(proposalFit, taskRelevance) * 0.8,
      remainingUnknowns: readyToProceed ? [] : ['还需要确认这版方向在现实执行中是否扛得住']
    },
    debug: {
      visibleSignal: 'fallback',
      stateChangeReason: '模型输出不可用时的保守兜底'
    }
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function normalizeOutput(parsed: unknown, input: GoalLearnerSimulationInput): GoalLearnerSimulationOutput {
  const fallback = buildFallback(input);
  const parsedRecord = asRecord(parsed);
  const rawState = asRecord(parsedRecord.learnerState);
  const rawDebug = asRecord(parsedRecord.debug);
  const phaseFocus = normalizePhase(rawState.phaseFocus || input.currentPhase);
  const proposalFit = clamp01(rawState.proposalFit, fallback.learnerState.proposalFit);
  const taskRelevance = clamp01(rawState.taskRelevance, fallback.learnerState.taskRelevance);
  const executionConcern = clamp01(rawState.executionConcern, fallback.learnerState.executionConcern);
  const willingToTry = safeBool(rawState.willingToTry, fallback.learnerState.willingToTry);
  const readyToProceed = safeBool(rawState.readyToProceed, willingToTry && proposalFit >= 0.7 && executionConcern < 0.7);
  const wantsClarification = safeBool(rawState.wantsClarification, !readyToProceed);
  // P1-12/GD-1：readyToAdvance 保留 LLM 自评，不再无条件改写为 readyToProceed。
  // 只有当存在显式拒绝信号（readyToProceed===false / wantsClarification / willingToTry===false）时
  // 才钳为 false；否则沿用模型给出的 readyToAdvance（缺失时回退到 readyToProceed）。
  // 「同意」不得被代码代答，也不得把明示的不同意翻转为 true。
  const explicitRefusal = readyToProceed === false || wantsClarification === true || willingToTry === false;
  const readyToAdvance = explicitRefusal ? false : safeBool(rawState.readyToAdvance, readyToProceed);
  const normalizedFallback = {
    fieldCount: GOAL_STATE_FIELDS.filter((field) => !(field in rawState)).length,
    fields: GOAL_STATE_FIELDS.filter((field) => !(field in rawState)).slice(0, 8),
  };

  return {
    reply: sanitizeVisibleContent(safeText(parsedRecord.reply)) || fallback.reply,
    emotion: safeText(parsedRecord.emotion) || fallback.emotion,
    // 只有显式 true 才收尾；字段缺失/非法一律按继续对话处理（旧模型输出零变化）。
    shouldEnd: parsedRecord.shouldEnd === true,
    endReason: parsedRecord.shouldEnd === true ? safeText(parsedRecord.endReason).slice(0, 40) : '',
    learnerState: {
      phaseFocus,
      feltUnderstood: clamp01(rawState.feltUnderstood, fallback.learnerState.feltUnderstood),
      problemClarity: clamp01(rawState.problemClarity, fallback.learnerState.problemClarity),
      proposalFit,
      taskRelevance,
      executionConcern,
      willingToTry,
      readyToProceed,
      wantsClarification,
      readyToAdvance,
      goalReadiness: readyToAdvance ? Math.max(clamp01(rawState.goalReadiness, 0), 0.82) : clamp01(rawState.goalReadiness, Math.max(proposalFit, taskRelevance) * 0.8),
      remainingUnknowns: readyToAdvance ? [] : normalizeStringArray(rawState.remainingUnknowns).length ? normalizeStringArray(rawState.remainingUnknowns) : fallback.learnerState.remainingUnknowns,
    },
    debug: {
      visibleSignal: sanitizeVisibleContent(safeText(rawDebug.visibleSignal)),
      stateChangeReason: sanitizeVisibleContent(safeText(rawDebug.stateChangeReason)),
      // 归一化补齐检测：LLM 未输出的状态字段由代码用 fallback 默认值填充，供审计区分
      normalizedFallback,
    }
  };
}

const GOAL_STATE_FIELDS = [
  'phaseFocus', 'feltUnderstood', 'problemClarity', 'proposalFit', 'taskRelevance',
  'executionConcern', 'willingToTry', 'readyToProceed', 'wantsClarification',
  'readyToAdvance', 'goalReadiness', 'remainingUnknowns',
] as const;

export { normalizeOutput, GOAL_STATE_FIELDS };

function buildUserPayload(input: GoalLearnerSimulationInput) {
  const history = Array.isArray(input.visibleContext?.history)
    ? input.visibleContext.history.map((message) => ({
        role: message?.role === 'goal_agent' ? 'goal_agent' : 'learner',
        content: sanitizeVisibleContent(message?.content || '')
      })).filter((message) => message.content)
    : [];

  const friction = decideFrictionTrigger(input.frictionBudget);

  const body = {
    learner: input.learner || {},
    story: input.story || null,
    visibleContext: {
      history,
      lastGoalAgentMessage: sanitizeVisibleContent(input.visibleContext?.lastGoalAgentMessage || history.filter((item) => item.role === 'goal_agent').slice(-1)[0]?.content || '')
    },
    currentPhase: normalizePhase(input.currentPhase),
    previousLearnerState: input.previousLearnerState || null,
    learnerMemory: input.learnerMemory && typeof input.learnerMemory === 'object'
      ? {
          mastered: Array.isArray(input.learnerMemory.mastered) ? input.learnerMemory.mastered.slice(0, 8) : [],
          dueReview: Array.isArray(input.learnerMemory.dueReview) ? input.learnerMemory.dueReview.slice(0, 8) : [],
          struggling: Array.isArray(input.learnerMemory.struggling) ? input.learnerMemory.struggling.slice(0, 8) : [],
          recentCompleted: Array.isArray(input.learnerMemory.recentCompleted)
            ? input.learnerMemory.recentCompleted.slice(0, 5)
            : [],
        }
      : null,
    friction: {
      budget: friction.budget,
      triggered: friction.triggered,
      guidance: friction.guidance
    },
    personaAnchorHint: PERSONA_FIELD_ANCHORS_HINT,
    // 2026-11-22 字段联动审查（对齐 learn-turn 2026-11-08 先例）：删掉零数据的整键 `task`。
    // 它此前只装 task.requirements——7 条英文硬指令在提示词（simulation-goal-dialogue.yaml）
    // 里全部有且更详细，其中 "apply friction.guidance to decide whether …" 是旧语义
    //（模型自行把握对抗概率），与已迁移到编排层采样的 friction.triggered 双权威打架：
    // triggered=false 时本条要求模型"自行决定是否演对抗"，而规则与 calmGuidance 要求必须合作。
    // 调用方（simulation.execution simulateGoalLearnerReply）不传 task；仍保留透传以防未来接入。
    ...(input.task ? { task: input.task } : {})
  };

  // 稳定前缀（默认启用；PAYLOAD_STABLE_PREFIX=0 回退旧序）：personaAnchorHint 常量前置，可见对话等易变块后置
  if (process.env.PAYLOAD_STABLE_PREFIX !== '0') {
    return {
      personaAnchorHint: body.personaAnchorHint,
      ...(body.task ? { task: body.task } : {}),
      learner: body.learner,
      story: body.story,
      learnerMemory: body.learnerMemory,
      friction: body.friction,
      currentPhase: body.currentPhase,
      previousLearnerState: body.previousLearnerState,
      visibleContext: body.visibleContext,
    };
  }
  return body;
}

export async function virtualLearnerGoalDialogueSimulator(input: GoalLearnerSimulationInput): Promise<SkillExecutionResult<GoalLearnerSimulationOutput>> {
  const startTime = Date.now();
  try {
    const result = await callPrompt<GoalLearnerSimulationInput, GoalLearnerSimulationOutput>({
      agentId: 'skill:simulation-goal-dialogue',
      defaultSystemPrompt: VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_PROMPT,
      requireActivePrompt: true,
      caller: { skillId: 'simulation-goal-dialogue' },
            buildUserPayload: (value) => projectSimulatorPayload(buildUserPayload(value)),
      /**
       * 消息形态（2026-10-18 #123 + 2026-12-28 前缀缓存深化）：
       * - PAYLOAD_STABLE_PREFIX!=0 时，将跨轮恒定块（personaAnchorHint/task/learner/story/learnerMemory）
       *   并入 system 尾部，user 只留逐轮变化块（friction/currentPhase/previousLearnerState/visibleContext），
       *   对齐 simulation-learn-turn，让多轮目标澄清共享稳定 KV 前缀。
       * - 可见历史里的配图作为 image_url 内容块附在 user 消息尾部（当前目标阶段无图，保留通道）。
       */
      buildMessages: ({ input: value, systemPrompt, userPayload, retryMessage }) => {
        let systemContent = systemPrompt;
        let userText = userPayload;
        if (process.env.PAYLOAD_STABLE_PREFIX !== '0' && typeof userPayload === 'string') {
          try {
            const parsed = JSON.parse(userPayload) as Record<string, unknown>;
            const STABLE_KEYS = new Set([
              'personaAnchorHint',
              'task',
              'learner',
              'story',
              'learnerMemory',
            ]);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
              && 'personaAnchorHint' in parsed && 'learner' in parsed) {
              const stable: Record<string, unknown> = {};
              const dynamic: Record<string, unknown> = {};
              for (const [key, val] of Object.entries(parsed)) {
                (STABLE_KEYS.has(key) ? stable : dynamic)[key] = val;
              }
              systemContent = `${systemPrompt}\n\n【稳定角色上下文】以下是本场目标澄清内保持不变的人设、故事与记忆数据，全程有效、与动态状态配合使用：\n${JSON.stringify(stable)}`;
              userText = JSON.stringify(dynamic);
            }
          } catch {
            // 非法/非完整 JSON 载荷回退原样发送
          }
        }
        return [
          { role: 'system' as const, content: systemContent },
          {
            role: 'user' as const,
            content: buildVisionContent(
              retryMessage ? `${userText}\n\n${retryMessage}` : userText,
              collectVisibleHistoryImages(value?.visibleContext?.history),
              { label: '配图', context: 'vl-goal-dialogue-simulator' }
            ),
          },
        ];
      },
      validateParsedOutput: (parsed: unknown) => {
        const record = asRecord(parsed);
        return {
          valid: !!safeText(record.reply) && !!record.learnerState && typeof record.learnerState === 'object',
          failureReason: 'missing reply or learnerState'
        };
      },
      normalizeOutput,
      mapEnvelope: (output, _input, runtimeContract) => mapSkillOutputEnvelope(runtimeContract, output, {
        phase: 'simulation-step-completed',
        nextState: output.learnerState ?? null,
      }),
      retryStrategy: {
        maxAttempts: 2,
        onValidationFail: () => '请只输出一个合法 JSON 对象，必须包含 reply 和 learnerState。'
      }
    }, input || {} as GoalLearnerSimulationInput);

    if (!result.success || !result.output) {
      // 失败显式传播：不产出伪 learnerState/伪 reply（与 learn-turn 统一 success:false 语义）
      return {
        success: false,
        error: {
          code: VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATION_FAILED,
          message: result.error?.message || 'goal-dialogue-simulator-failed',
        },
        duration: result.debug.durationMs || Date.now() - startTime,
      };
    }

    return {
      success: true,
      output: {
        ...result.output,
        runtimeEnvelope: result.runtimeEnvelope,
        debug: {
          ...(result.output.debug || {}),
          rawModelOutput: result.debug.rawModelOutput,
          extractedJson: result.debug.extractedJson || undefined,
          systemPromptVersion: result.debug.systemPromptVersion || undefined,
        },
      },
      duration: result.debug.durationMs,
      quality: 'model',
    };
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message || '')
      : '';
    return {
      success: false,
      error: {
        code: VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATION_FAILED,
        message: message || 'Unknown error',
      },
      duration: 0,
    };
  }
}

export default virtualLearnerGoalDialogueSimulator;
