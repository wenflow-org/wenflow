/**
 * teaching-observer —— 课堂回合旁路观测器（handler-only 小 skill，2026-11-30）。
 *
 * 为什么存在：teaching-turn 每轮在一个大 prompt 里同时写回复、判状态、控流程；其中
 * selfAssessmentSignal / rsmAttempts 两项只供后台校准（calibration.service）与收束证据
 * （computeSessionEvidence）消费，core 自己写明"不改变教学行为"。把它们交给回合提交后
 * 异步运行的观测器，是给后续异步观测铺骨架的第一步。本阶段（shadow）speaker 照旧输出
 * 这两个字段，观测器结果另表落库对账——两边一致率达标后才切读侧、再删 speaker 侧规格。
 *
 * 不搬别的字段：understanding / emotionalState / loadBand / ktEstimate 当轮驱动阶段机与
 * 检查点预测，misconceptions 驱动卡点 chip 与台账，studentNeed 驱动支线，helpSeekingType
 * 决定"要不要拒绝直接给答案"。搬走任何一项都是把教学时序推后一轮，不是省字符。
 *
 * 形态照 teaching-classroom-judge 的 handler-only 成例：
 * 不进 agentMembers、不进字段路由；prompt 由 prompts/core/teaching-observer.yaml 编译产物承载；
 * handler 零 DB 直读（输入由 teaching-observer.service 直供，落库也在 service）。
 */
import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import type { SkillDefinition, SkillExecutionResult } from '../protocol';

export const TEACHING_OBSERVER_PROMPT = loadPromptFile('skill:teaching-observer')?.systemPrompt || '';

export type ObservedSelfAssessment = 'high' | 'medium' | 'low';
export type ObservedAttemptOutcome = 'stuck' | 'partial' | 'wrong' | 'success';
export type ObservedLoadBand = 'under' | 'flow' | 'hint' | 'overload' | 'unknown';

export interface ObservedIndependentJudge {
  understanding: number | null;
  loadBand: ObservedLoadBand;
  roteParaphrase: boolean;
  causalReasoning: boolean;
  /** 此前 transcript 中老师是否已直接给出最终答案/完整解法（替代旁路 exposure 词面检测） */
  teacherRevealedAnswer?: boolean;
  note?: string;
}

export interface TurnObservationTranscriptTurn {
  role: 'teacher' | 'learner';
  content: string;
}

/** 调用方（teaching-observer.service）直供的输入；本 skill 不读库 */
export interface TurnObservationInput {
  /** 学生本轮原话（判定对象） */
  learnerMessage: string;
  /** 老师本轮回复正文（只用于理解语境） */
  teacherReply: string;
  /** 本轮之前的最近几轮对话（不含本轮学生消息） */
  transcript: TurnObservationTranscriptTurn[];
  /** 任务模式；productiveFailure 时才识别解法尝试 */
  taskMode?: string | null;
}

/** 观测结果：两个字段都可缺省（无证据就不输出），与 speaker 侧同名字段同形 */
export interface TurnObservation {
  selfAssessmentSignal?: ObservedSelfAssessment;
  rsmAttempts?: Array<{ method: string; outcome: ObservedAttemptOutcome; evidence: string }>;
  independentJudge?: ObservedIndependentJudge;
}

const SELF_ASSESSMENT_VALUES: ReadonlyArray<ObservedSelfAssessment> = ['high', 'medium', 'low'];
const LOAD_BAND_VALUES: ReadonlyArray<ObservedLoadBand> = ['under', 'flow', 'hint', 'overload', 'unknown'];
/** 与 teaching-turn normalizeRsmAttempts 同一套四值与兜底（shadow 对账要口径一致） */
const ATTEMPT_OUTCOMES: ReadonlyArray<ObservedAttemptOutcome> = ['stuck', 'partial', 'wrong', 'success'];
const MAX_ATTEMPTS = 6;
const METHOD_LIMIT = 200;
const EVIDENCE_LIMIT = 300;

/** 载荷裁剪：观测器不需要全文，限长既控成本也防超长回合把小模型拖垮 */
const LEARNER_MESSAGE_LIMIT = 2000;
const TEACHER_REPLY_LIMIT = 1500;
const TRANSCRIPT_TURN_LIMIT = 600;
const TRANSCRIPT_TURNS = 6;

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

/**
 * 归一化观测结果：枚举外的自评信号丢弃；解法尝试缺方法描述的项丢弃，outcome 收敛到四值
 * （非法值回落 partial，与 speaker 侧一致），evidence 可缺省。模型给什么都不抛。
 */
export function normalizeTurnObservation(parsed: unknown): TurnObservation {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  const result: TurnObservation = {};
  const selfAssessmentSignal = record.selfAssessmentSignal;
  if (SELF_ASSESSMENT_VALUES.includes(selfAssessmentSignal as ObservedSelfAssessment)) {
    result.selfAssessmentSignal = selfAssessmentSignal as ObservedSelfAssessment;
  }
  if (Array.isArray(record.rsmAttempts)) {
    const attempts = (record.rsmAttempts as unknown[])
      .filter((item: unknown) => {
        if (!item || typeof item !== 'object') return false;
        const method = (item as Record<string, unknown>).method;
        return typeof method === 'string' && method.trim();
      })
      .slice(0, MAX_ATTEMPTS)
      .map((item: unknown) => {
        const attempt = item as Record<string, unknown>;
        const outcome = attempt.outcome;
        return {
          method: String(attempt.method).trim().slice(0, METHOD_LIMIT),
          outcome: ATTEMPT_OUTCOMES.includes(outcome as ObservedAttemptOutcome)
            ? outcome as ObservedAttemptOutcome
            : 'partial',
          evidence: text(attempt.evidence, EVIDENCE_LIMIT),
        };
      });
    if (attempts.length > 0) result.rsmAttempts = attempts;
  }
  const rawJudge = record.independentJudge;
  if (rawJudge && typeof rawJudge === 'object' && !Array.isArray(rawJudge)) {
    const j = rawJudge as Record<string, unknown>;
    const rawU = j.understanding;
    const understanding = rawU === null || rawU === undefined
      ? null
      : (typeof rawU === 'number' && Number.isFinite(rawU) ? Math.max(0, Math.min(1, rawU)) : null);
    const loadBand: ObservedLoadBand = LOAD_BAND_VALUES.includes(j.loadBand as ObservedLoadBand)
      ? j.loadBand as ObservedLoadBand
      : 'unknown';
    const note = text(j.note, 200);
    result.independentJudge = {
      understanding,
      loadBand,
      roteParaphrase: j.roteParaphrase === true,
      causalReasoning: j.causalReasoning === true,
      ...(typeof j.teacherRevealedAnswer === 'boolean' ? { teacherRevealedAnswer: j.teacherRevealedAnswer } : {}),
      ...(note ? { note } : {}),
    };
  }
  return result;
}

/** 组装发给模型的载荷：固定键序、逐项限长、历史只取最近几轮 */
export function buildObservationPayload(input: TurnObservationInput): TurnObservationInput {
  const transcript = (Array.isArray(input.transcript) ? input.transcript : [])
    .slice(-TRANSCRIPT_TURNS)
    .map((turn) => ({
      role: turn?.role === 'teacher' ? 'teacher' as const : 'learner' as const,
      content: text(turn?.content, TRANSCRIPT_TURN_LIMIT),
    }));
  const taskMode = typeof input.taskMode === 'string' && input.taskMode.trim() ? input.taskMode.trim() : null;
  return {
    learnerMessage: text(input.learnerMessage, LEARNER_MESSAGE_LIMIT),
    teacherReply: text(input.teacherReply, TEACHER_REPLY_LIMIT),
    transcript,
    ...(taskMode ? { taskMode } : {}),
  };
}

/** 经 callPrompt 调用 skill:teaching-observer 的 ACTIVE prompt；单测经依赖注入替换本层。 */
export async function observeTurn(
  input: TurnObservationInput
): Promise<SkillExecutionResult<TurnObservation>> {
  const payload = buildObservationPayload(input);
  const result = await callPrompt<TurnObservationInput, TurnObservation>({
    agentId: 'skill:teaching-observer',
    defaultSystemPrompt: TEACHING_OBSERVER_PROMPT,
    requireActivePrompt: true,
    caller: { skillId: 'teaching-observer' },
    buildUserPayload: (value) => value,
    normalizeOutput: (parsed) => normalizeTurnObservation(parsed),
    validateParsedOutput: (parsed) => (
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? { valid: true }
        : { valid: false, failureReason: 'TEACHING_OBSERVER_OUTPUT_NOT_OBJECT' }
    ),
    // 旁路观测不重试：失败即丢弃（fail-open），不为一次观测多花一次调用
    retryStrategy: { maxAttempts: 1 },
  }, payload);

  if (!result.success || !result.output) {
    const message = result.error?.message || 'TEACHING_OBSERVER_FAILED';
    return { success: false, duration: 0, error: { code: 'TEACHING_OBSERVER_FAILED', message } };
  }
  return { success: true, output: result.output, duration: 0 };
}

export const teachingObserverDefinition: SkillDefinition = {
  name: 'teaching-observer',
  displayName: '课堂回合观测器 Skill',
  version: '1.0.0',
  category: 'analysis',
  description: '课堂回合旁路观测器：只提取不参与当轮教学决策的观测信号（selfAssessmentSignal / rsmAttempts），回合提交后异步运行，与教学关键路径解耦',
  status: 'working',
  inputSchema: {
    type: 'object',
    properties: {
      learnerMessage: { type: 'string', description: '学生本轮原话（判定对象）', required: true },
      teacherReply: { type: 'string', description: '老师本轮回复正文（只用于理解语境）', required: true },
      transcript: { type: 'object[]', description: '本轮之前的最近几轮对话 [{ role, content }]' },
      taskMode: { type: 'string', description: '任务模式；productiveFailure 时才识别解法尝试' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      selfAssessmentSignal: { type: 'string', description: 'high | medium | low；无明确信号时缺省' },
      rsmAttempts: { type: 'object[]', description: '本轮新出现的解法尝试 [{ method, outcome, evidence }]；无则缺省' },
    },
  },
  capabilities: ['turn-observation', 'self-assessment-signal', 'solution-attempt-ledger'],
  stats: { callCount: 0, successRate: 1, avgLatency: 0 },
};

export default observeTurn;
