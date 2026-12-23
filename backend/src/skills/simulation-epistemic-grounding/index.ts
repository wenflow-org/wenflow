import {
  SkillDefinition,
  SkillExecutionResult,
} from '../protocol';
import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { projectSimulatorPayload } from '../virtual-learner-shared';

export const VIRTUAL_LEARNER_EPISTEMIC_GROUNDING_MAX_TOKENS = 800;
export const VIRTUAL_LEARNER_EPISTEMIC_GROUNDING_TEMPERATURE = 0.3;
export const VIRTUAL_LEARNER_EPISTEMIC_GROUNDING_FAILED = 'VIRTUAL_LEARNER_EPISTEMIC_GROUNDING_FAILED';

// File-as-Truth: the ACTIVE prompt at runtime is compiled from prompts/core/*.yaml.
export const VIRTUAL_LEARNER_EPISTEMIC_GROUNDING_PROMPT =
  loadPromptFile('skill:simulation-epistemic-grounding')?.systemPrompt || '';

export interface EpistemicGrounding {
  sampledCorrectness: boolean;
  blockedConcept: string | null;
  errorPattern: string | null;
  masteryProb: number;
}

export interface EpistemicGroundingInput {
  learner: Record<string, unknown>;
  currentTask?: {
    title?: string | null;
    description?: string | null;
    milestoneTitle?: string | null;
    acceptanceCriteria?: string | null;
  } | null;
  knowledgeSnapshot?: Array<{ name: string; status?: string; progress?: number }>;
  previousLearnerState?: Record<string, unknown> | null;
  /** 派生调用路由身份（调用链用于解析用户自有 provider） */
  routingUserId?: string;
  /** 编排层受控错误指令（decideControlledError 采样命中时传入，判决必须服从） */
  forcedCorrectness?: { forced: boolean; targetConcept: string | null; hint: string | null } | null;
  /** 工作记忆超载信号（2026-11-21）：overloaded=true 时判决必须为未接住 */
  overloadSignal?: { overloaded?: boolean; loadScore?: number; reason?: string } | null;
  /** 跨轮持有的错误直觉：老师给出反例前按它判错 */
  heldMisconception?: { concept: string; statement: string; why?: string | null; source?: string | null } | null;
  /**
   * 学习者可见的对话上下文（P1-7）：判决"本轮能否做对当前这一步"必须看到教师本轮实际讲了什么——
   * 此前 payload 无对话历史/教师最新消息，判决对象是模型从未见过的"这一步"。
   */
  visibleContext?: {
    history?: Array<{ role?: string; content?: string }>;
    lastTeacherMessage?: string | null;
  } | null;
  /** 当前待作答检查点（不含答案键）；选择题的题干/选项只在这里，教师 reply 不会再打印 */
  pendingCheckpoint?: {
    question?: string | null;
    type?: string | null;
    options?: Array<{ id?: string; text?: string }>;
    hint?: string | null;
  } | null;
}

function clamp01(value: unknown, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, num));
}

function safeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeGrounding(parsed: unknown): EpistemicGrounding {
  const parsedRecord = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
  const rawGrounding = parsedRecord.epistemicGrounding;
  const g = rawGrounding && typeof rawGrounding === 'object' && !Array.isArray(rawGrounding)
    ? rawGrounding as Record<string, unknown>
    : {};
  return {
    sampledCorrectness: typeof g.sampledCorrectness === 'boolean' ? g.sampledCorrectness : false,
    blockedConcept: typeof g.blockedConcept === 'string' ? g.blockedConcept.trim() || null : null,
    errorPattern: typeof g.errorPattern === 'string' ? g.errorPattern.trim() || null : null,
    masteryProb: clamp01(g.masteryProb, 0.5),
  };
}

function buildVisibleContextProjection(
  input: EpistemicGroundingInput['visibleContext']
): { history: Array<{ role: 'teacher' | 'learner'; content: string }>; lastTeacherMessage: string } | null {
  if (!input || typeof input !== 'object') return null;
  const history = Array.isArray(input.history)
    ? input.history
        .map((message) => ({
          role: message?.role === 'teacher' ? 'teacher' as const : 'learner' as const,
          content: safeText(message?.content).slice(0, 400),
        }))
        .filter((message) => message.content)
        .slice(-6)
    : [];
  const lastTeacherMessage = safeText(input.lastTeacherMessage)
    || [...history].reverse().find((message) => message.role === 'teacher')?.content
    || '';
  if (!history.length && !lastTeacherMessage) return null;
  return { history, lastTeacherMessage };
}

function buildUserPayload(input: EpistemicGroundingInput) {
  // 缓存前缀优化：learner 里逐回合被回写的概念数组（knownConcepts/struggleConcepts，含 profile 内副本）
  // 从 learner 剥离，稳定画像（profile/learningGoal/personalityTraits 等）前置。
  // 2026-11-08 全 skill 缓存调查修正：概念数组此前被放在**索引 2/3**（注释却写"移到 payload 尾部"，
  // 与实现不符），每一个概念数组一变就把其后的 knowledgeSnapshot/previousLearnerState/visibleContext
  // 的 KV 前缀全部打断。现真正下沉到易变尾部，稳定段由 2 键扩到 3 键（learner→currentTask→knowledgeSnapshot）。
  const learnerSrc: Record<string, unknown> = input.learner && typeof input.learner === 'object' ? input.learner : {};
  const { knownConcepts, struggleConcepts, ...learnerRest } = learnerSrc;
  const learnerProfileSrc = learnerRest.profile && typeof learnerRest.profile === 'object'
    ? { ...(learnerRest.profile as Record<string, unknown>) }
    : null;
  if (learnerProfileSrc) {
    delete learnerProfileSrc.knownConcepts;
    delete learnerProfileSrc.struggleConcepts;
  }
  const stableLearner: Record<string, unknown> = { ...learnerRest };
  if (learnerProfileSrc) stableLearner.profile = learnerProfileSrc;
  // P1-7：可见对话上下文（逐回合变化）放尾部缓存区，稳定画像仍前置
  const visibleContext = buildVisibleContextProjection(input.visibleContext);
  return {
    learner: stableLearner,
    currentTask: input.currentTask || null,
    knowledgeSnapshot: Array.isArray(input.knowledgeSnapshot) ? input.knowledgeSnapshot.slice(0, 5) : [],
    previousLearnerState: input.previousLearnerState || null,
    // —— 以下为逐回合回写项，统一后置（概念数组从索引 2/3 下沉至此）——
    knownConcepts: Array.isArray(knownConcepts) ? knownConcepts : [],
    struggleConcepts: Array.isArray(struggleConcepts) ? struggleConcepts : [],
    ...(visibleContext ? { visibleContext } : {}),
    ...(input.pendingCheckpoint ? { pendingCheckpoint: input.pendingCheckpoint } : {}),
    // 编排层硬指令放 payload 尾部（与逐轮变化的概念数组同区，保住稳定画像的前缀缓存）
    ...(input.forcedCorrectness?.forced ? { forcedCorrectness: input.forcedCorrectness } : {}),
    ...(input.overloadSignal && typeof input.overloadSignal === 'object' ? { overloadSignal: input.overloadSignal } : {}),
    ...(input.heldMisconception ? { heldMisconception: input.heldMisconception } : {}),
  };
}

export const virtualLearnerEpistemicGroundingDefinition: SkillDefinition = {
  name: 'simulation-epistemic-grounding',
  displayName: '虚拟学习者认知判决器',
  version: '1.0.0',
  category: 'generation',
  description: '基于学习者画像掌握度，对本轮能否做对当前步骤做离散认知判决（BEAGLE Strategist 段，物理两阶段第一段）。',
  inputSchema: {
    type: 'object',
    properties: {
      learner: { type: 'object', description: '学习者画像（含掌握度描述）', required: true },
      currentTask: { type: 'object', description: '当前 task 信息' },
      knowledgeSnapshot: { type: 'array', description: '当前任务知识看板' },
      overloadSignal: { type: 'object', description: '工作记忆超载信号（overloaded=true 时判决必须未接住）' },
      heldMisconception: { type: 'object', description: '跨轮持有的错误直觉（老师给出反例前按它判错）' },
      forcedCorrectness: { type: 'object', description: '编排层受控错误指令（出现时判决必须服从）' },
      pendingCheckpoint: { type: 'object', description: '待作答检查点（题干/选项，不含答案键）' },
      previousLearnerState: { type: 'object', description: '上一轮学习者主观状态' },
      visibleContext: { type: 'object', description: '学习者可见的对话上下文（history + lastTeacherMessage）' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      epistemicGrounding: { type: 'object', description: '本轮认知判决（sampledCorrectness/blockedConcept/errorPattern/masteryProb）' },
    },
  },
  capabilities: ['learner-epistemic-grounding', 'competency-bias-mitigation'],
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0,
  }
};

export interface EpistemicGroundingResultBody {
  epistemicGrounding: EpistemicGrounding;
}

export interface EpistemicGroundingOutput extends EpistemicGroundingResultBody {
  _debug: {
    rawModelOutput: string;
    extractedJson: string | null;
    userPayload: string;
    systemPromptVersion: number | null;
  };
}

export async function virtualLearnerEpistemicGrounding(
  input: EpistemicGroundingInput
): Promise<SkillExecutionResult<EpistemicGroundingOutput>> {
  try {
    const result = await callPrompt<EpistemicGroundingInput, EpistemicGroundingResultBody>({
      agentId: 'skill:simulation-epistemic-grounding',
      defaultSystemPrompt: VIRTUAL_LEARNER_EPISTEMIC_GROUNDING_PROMPT,
      requireActivePrompt: true,
      caller: { skillId: 'simulation-epistemic-grounding' },
      buildUserPayload: (value) => projectSimulatorPayload(buildUserPayload(value)),
      // 2026-12-13 前缀缓存深化：将本任务恒定的 learner(洁)/currentTask 并入 system 尾部，
      // 逐回合变化的 knowledgeSnapshot/previousLearnerState/概念数组/visibleContext 留在 user。
      buildMessages: ({ systemPrompt, userPayload, retryMessage }) => {
        let systemContent = systemPrompt;
        let userText = userPayload;
        if (process.env.PAYLOAD_STABLE_PREFIX !== '0' && typeof userPayload === 'string') {
          try {
            const parsed = JSON.parse(userPayload) as Record<string, unknown>;
            const STABLE_KEYS = new Set(['learner', 'currentTask']);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
              && 'learner' in parsed && 'currentTask' in parsed) {
              const stable: Record<string, unknown> = {};
              const dynamic: Record<string, unknown> = {};
              for (const [key, val] of Object.entries(parsed)) {
                (STABLE_KEYS.has(key) ? stable : dynamic)[key] = val;
              }
              systemContent = `${systemPrompt}\n\n【学习者与任务稳定上下文】以下是本任务内保持不变的学习者画像与任务说明，全程有效：\n${JSON.stringify(stable)}`;
              userText = JSON.stringify(dynamic);
            }
          } catch {
            // 非法 JSON 回退整体载荷
          }
        }
        return [
          { role: 'system' as const, content: systemContent },
          { role: 'user' as const, content: retryMessage ? `${userText}\n\n${retryMessage}` : userText },
        ];
      },
      validateParsedOutput: (parsed: unknown) => {
        const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : null;
        const g = record?.epistemicGrounding;
        const ok = Boolean(
          g && typeof g === 'object' && !Array.isArray(g)
          && typeof (g as Record<string, unknown>).sampledCorrectness === 'boolean'
        );
        return {
          valid: ok,
          failureReason: ok ? undefined : 'missing epistemicGrounding.sampledCorrectness',
        };
      },
      normalizeOutput: (parsed: unknown): EpistemicGroundingResultBody => ({ epistemicGrounding: normalizeGrounding(parsed) }),
      retryStrategy: {
        maxAttempts: 2,
        onValidationFail: ({ failureReason }) => `上一次输出失败：${failureReason}。请只返回一个完整、可解析的 JSON 对象；不要 markdown，不要代码块，不要解释。`,
      },
    }, input || ({} as EpistemicGroundingInput), { userId: input?.routingUserId || undefined });

    if (!result.success || !result.output) {
      return {
        success: false,
        error: {
          code: VIRTUAL_LEARNER_EPISTEMIC_GROUNDING_FAILED,
          message: result.error?.message || 'epistemic-grounding-failed',
        },
        duration: result.debug.durationMs || 0,
      };
    }

    return {
      success: true,
      output: {
        ...result.output,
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
    const errorMessage = error instanceof Error
      ? error.message
      : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : '';
    return {
      success: false,
      error: {
        code: VIRTUAL_LEARNER_EPISTEMIC_GROUNDING_FAILED,
        message: errorMessage || 'Unknown error',
      },
      duration: 0,
    };
  }
}

export default virtualLearnerEpistemicGrounding;
