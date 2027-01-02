/**
 * 课堂回合旁路观测（teaching-observer，2026-11-30 shadow 双写）。
 *
 * 职责：回合提交成功后，把本轮对话交给 teaching-observer 提取两个**不参与当轮教学决策**的
 * 观测信号（selfAssessmentSignal / rsmAttempts），另表落库；入队不 await、不写 teachingState。
 *
 * 为什么是独立表而不是 teachingState：teachingState 是整包 JSON + operationId 门禁
 * （TeachingSessionRepository.commitTurnState），迟到的异步写会与下一回合提交互相覆盖；
 * turn_observations 以 (sessionId, revision) 唯一键只追加，晚到即丢，读侧按 revision 精确取。
 *
 * 并发口径：
 * - 幂等：同 (sessionId, revision) 进程内去重 + 库唯一键兜底（多实例 / 幂等重放）
 * - 不阻塞回合：enqueue 是同步函数，模型调用在后台跑；失败 / 超时只 warn
 * - 收尾前可 flush：finalize 调 flushPendingObservations 等在途观测（有上限，不卡收尾）
 * - 退化回合跳过：resume-continue / 检查点作答 / 空文本 / 与上一条学习者消息相同
 * - 失败预算：同一会话连续失败 3 次后本会话停用（防模型或路由故障时每回合白跑）
 *
 * 本阶段（shadow）：speaker 输出仅剩 rsmAttempts（teaching-turn 提示词已不声明 selfAssessmentSignal，selfAssessmentSignal 由本观测器提取）；观测结果只落库对账，不回写教学状态。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { getRequestContext, requestContextStorage } from '../../core/request-context';
import { observeTurn } from '../../skills/teaching-observer';
import type {
  ObservedIndependentJudge,
  TurnObservation,
  TurnObservationInput,
  TurnObservationTranscriptTurn,
} from '../../skills/teaching-observer';
import type { LoadBand } from '../learning/load-band';
import type { SkillExecutionResult } from '../../skills/protocol';

export type TeachingObserverMode = 'off' | 'shadow' | 'on';

/**
 * 单次观测硬超时。它只防「挂着不回来」的连接，不约束课堂时延（入队不 await）——
 * 冒烟实测（2026-11-30，未钉模型、回落平台默认档）：简单回合约 2.3s，带解法尝试的回合 56s。
 * 给到 60s 是为了默认档也能跑完；要快就在 skill_model_configs 给本 skill 钉轻量档。
 */
export const TEACHING_OBSERVER_TIMEOUT_MS = 60_000;
/** 同一会话连续失败上限：超过后本会话停用 */
export const TEACHING_OBSERVER_MAX_FAILURES = 3;
/** 收尾前等待在途观测的上限（与 recordMisconceptions 同级 best-effort，不让收尾卡死） */
export const TEACHING_OBSERVER_FLUSH_TIMEOUT_MS = 5_000;
/** 送给观测器的历史轮数：只够识别"本轮新出现"与语境，不搬整节课 */
const TRANSCRIPT_TURNS = 6;
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;
/** 失败计数的会话键上限（防长跑进程无限攒键；清空只是让个别会话多重试几次，无正确性影响） */
const FAILURE_TRACK_LIMIT = 5000;

export type ObservationSkipReason =
  | 'mode-off'
  | 'resume-continue'
  | 'checkpoint-submit'
  | 'empty-message'
  | 'duplicate-message'
  | 'duplicate-turn'
  | 'failure-budget'
  | 'error';

export interface EnqueueTurnObservationParams {
  sessionId: string;
  /** 本回合提交后的 revision（= 提交前 session.revision + 1），是观测结果的幂等键 */
  revision: number;
  learnerMessage: string;
  teacherReply: string;
  /** 本轮之前的历史消息（不含本轮学生消息） */
  priorMessages: ReadonlyArray<{ role?: string | null; content?: string | null }>;
  taskMode?: string | null;
  isResumeContinue?: boolean;
  isCheckpointSubmit?: boolean;
}

export type ObservationEnqueueResult =
  | { status: 'skipped'; reason: ObservationSkipReason }
  | { status: 'scheduled' };

export type PersistTurnObservationOutcome = 'created' | 'duplicate' | 'dropped';

export interface TurnObserverDeps {
  observe: (input: TurnObservationInput) => Promise<SkillExecutionResult<TurnObservation>>;
  persist: (
    sessionId: string,
    revision: number,
    payload: TurnObservation
  ) => Promise<PersistTurnObservationOutcome>;
  /** 观测模式开关；缺省 off（旁路能力默认不启用） */
  mode?: () => TeachingObserverMode;
  timeoutMs?: number;
  flushTimeoutMs?: number;
  maxFailures?: number;
}

export interface TurnObservationRecord {
  revision: number;
  observation: TurnObservation;
  createdAt: Date;
}

/** TEACHING_OBSERVER_MODE=shadow 或 on 时启用；其余取值（含未设置）一律 off */
export function resolveTeachingObserverMode(env: NodeJS.ProcessEnv = process.env): TeachingObserverMode {
  if (env.TEACHING_OBSERVER_MODE === 'on') return 'on';
  return env.TEACHING_OBSERVER_MODE === 'shadow' ? 'shadow' : 'off';
}

/** 把引擎的消息形状转成观测器输入：system 消息不是课堂对话，直接剔除 */
export function buildObservationInput(params: EnqueueTurnObservationParams): TurnObservationInput {
  // 先剔除非课堂消息再取窗口：否则 system 消息会占掉一个历史名额
  const classroomTurns = params.priorMessages.flatMap((message): TurnObservationTranscriptTurn[] => {
    const role = message.role === 'assistant' ? 'teacher' : message.role === 'user' ? 'learner' : null;
    if (!role) return [];
    return [{ role, content: typeof message.content === 'string' ? message.content : '' }];
  });
  const transcript = classroomTurns.slice(-TRANSCRIPT_TURNS);
  return {
    learnerMessage: params.learnerMessage,
    teacherReply: params.teacherReply,
    transcript,
    ...(params.taskMode ? { taskMode: params.taskMode } : {}),
  };
}

/** 上一条学习者消息的原文（没有则 null）——用来识别按钮回声 / 重复发送 */
function lastLearnerMessage(priorMessages: EnqueueTurnObservationParams['priorMessages']): string | null {
  for (let index = priorMessages.length - 1; index >= 0; index -= 1) {
    const message = priorMessages[index];
    if (message?.role === 'user' && typeof message.content === 'string') return message.content;
  }
  return null;
}

/**
 * 跳过判据（纯函数）。注意**不要**用 `understanding===null` 之类的信号判空：
 * 不可观测的回合恰恰常有自评 / 求助信号（"再讲一遍"就是典型），那是本方案唯一可搬的东西。
 */
export function resolveObservationSkip(
  params: EnqueueTurnObservationParams,
  mode: TeachingObserverMode,
  state: { failureCount: number; inFlight: boolean },
  maxFailures: number = TEACHING_OBSERVER_MAX_FAILURES,
): ObservationSkipReason | null {
  if (mode === 'off') return 'mode-off';
  if (params.isResumeContinue) return 'resume-continue';
  // 检查点作答回合的 message 是判分载荷（选项回声 / 简答），不是自然语言自评的对象——
  // shadow 阶段保守跳过；speaker 侧照常产出，无行为差异。
  if (params.isCheckpointSubmit) return 'checkpoint-submit';
  const learnerMessage = params.learnerMessage.trim();
  if (!learnerMessage) return 'empty-message';
  if (lastLearnerMessage(params.priorMessages)?.trim() === learnerMessage) return 'duplicate-message';
  if (state.failureCount >= maxFailures) return 'failure-budget';
  if (state.inFlight) return 'duplicate-turn';
  return null;
}

/**
 * 观测器本体。状态全部挂在实例上：生产用默认单例，单测注入假的 observe / persist 覆盖全部分支。
 */
export class TurnObserver {
  private readonly inFlight = new Set<string>();
  /** sessionId → (幂等键 → 在途 promise)；收尾 flush 按会话取 */
  private readonly pending = new Map<string, Map<string, Promise<void>>>();
  private readonly failures = new Map<string, number>();

  constructor(private readonly deps: TurnObserverDeps) {}

  /**
   * 回合提交后调用。同步返回：只做判据与登记，模型调用在后台跑，调用方不得 await。
   * 任何同步异常都吞掉——它是课堂关键路径上的最后一步，不能让观测把回合打挂。
   */
  enqueue(params: EnqueueTurnObservationParams): ObservationEnqueueResult {
    try {
      const mode = this.deps.mode?.() ?? 'off';
      const key = `${params.sessionId}:${params.revision}`;
      const skip = resolveObservationSkip(params, mode, {
        failureCount: this.failures.get(params.sessionId) ?? 0,
        inFlight: this.inFlight.has(key),
      }, this.deps.maxFailures ?? TEACHING_OBSERVER_MAX_FAILURES);
      if (skip) {
        logger.debug('[teaching-observer] 回合观测跳过', { sessionId: params.sessionId, revision: params.revision, reason: skip });
        return { status: 'skipped', reason: skip };
      }
      this.inFlight.add(key);
      // 必须脱离 HTTP 回合请求的 abortSignal/streamRequest（保留 traceId/userId 等溯源字段），
      // 否则 SSE 回合响应关闭时会直接中断在途观测并耗尽会话失败预算。
      const {
        abortSignal: _detachedAbortSignal,
        streamRequest: _detachedStreamRequest,
        ...detachedContext
      } = getRequestContext();
      const task = requestContextStorage.run(detachedContext, () => this.run(params)).finally(() => {
        this.inFlight.delete(key);
        const sessionPending = this.pending.get(params.sessionId);
        sessionPending?.delete(key);
        if (sessionPending?.size === 0) this.pending.delete(params.sessionId);
      });
      let sessionPending = this.pending.get(params.sessionId);
      if (!sessionPending) {
        sessionPending = new Map();
        this.pending.set(params.sessionId, sessionPending);
      }
      sessionPending.set(key, task);
      return { status: 'scheduled' };
    } catch (error) {
      logger.warn('[teaching-observer] 回合观测入队异常（已忽略，不影响课堂）', {
        sessionId: params.sessionId,
        revision: params.revision,
        error: error instanceof Error ? error.message : String(error),
      });
      return { status: 'skipped', reason: 'error' };
    }
  }

  /** 等待该会话的在途观测；超时按既有 best-effort 语义返回，不抛 */
  async flush(
    sessionId: string,
    timeoutMs?: number
  ): Promise<{ pending: number; settled: number; timedOut: boolean }> {
    const tasks = [...(this.pending.get(sessionId)?.values() ?? [])];
    if (tasks.length === 0) return { pending: 0, settled: 0, timedOut: false };
    const ms = timeoutMs ?? this.deps.flushTimeoutMs ?? TEACHING_OBSERVER_FLUSH_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    try {
      const settledInTime = await Promise.race([
        Promise.all(tasks.map((task) => task.then(() => true, () => false))).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), ms);
        }),
      ]);
      return { pending: tasks.length, settled: settledInTime ? tasks.length : 0, timedOut: !settledInTime };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async run(params: EnqueueTurnObservationParams): Promise<void> {
    const { sessionId, revision } = params;
    const input = buildObservationInput(params);
    try {
      const result = await this.withTimeout(this.deps.observe(input));
      if (!result.success || !result.output) {
        this.recordFailure(sessionId);
        logger.warn('[teaching-observer] 回合观测失败（已丢弃，不影响课堂）', {
          sessionId,
          revision,
          reason: result.error?.message ?? 'TEACHING_OBSERVER_FAILED',
        });
        return;
      }
      const outcome = await this.deps.persist(sessionId, revision, result.output);
      // 落库被拒（重复 / 会话已删 / 表未建）不是模型故障，不计失败预算
      this.failures.delete(sessionId);
      logger.info('[teaching-observer] 回合观测已落库', {
        sessionId,
        revision,
        outcome,
        hasSelfAssessment: result.output.selfAssessmentSignal !== undefined,
        attemptCount: result.output.rsmAttempts?.length ?? 0,
      });
    } catch (error) {
      this.recordFailure(sessionId);
      logger.warn('[teaching-observer] 回合观测异常（已丢弃，不影响课堂）', {
        sessionId,
        revision,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private withTimeout<T>(promise: Promise<T>): Promise<T> {
    const ms = this.deps.timeoutMs ?? TEACHING_OBSERVER_TIMEOUT_MS;
    if (ms <= 0) return promise;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`TEACHING_OBSERVER_TIMEOUT(${ms}ms)`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  private recordFailure(sessionId: string): void {
    // 失败计数只对「同一会话后续回合」有意义；长跑进程里不让它无限攒会话键
    if (this.failures.size >= FAILURE_TRACK_LIMIT) this.failures.clear();
    this.failures.set(sessionId, (this.failures.get(sessionId) ?? 0) + 1);
  }
}

/** 落库：只追加。唯一键冲突 = 同一回合已观测过（多实例 / 重放），按重复处理不覆盖 */
export async function persistTurnObservation(
  sessionId: string,
  revision: number,
  payload: TurnObservation
): Promise<PersistTurnObservationOutcome> {
  try {
    await prisma.turn_observations.create({
      data: { sessionId, revision, payload: JSON.stringify(payload) },
    });
    return 'created';
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'P2002') return 'duplicate';
    if (code === 'P2003' || code === 'P2021' || code === 'P2022') {
      // 会话已删（外键级联）/ 迁移未应用：观测是旁路数据，丢弃并留 debug
      logger.debug('[teaching-observer] 观测结果无处落库（会话已删或表未建），丢弃', { sessionId, revision, code });
      return 'dropped';
    }
    throw error;
  }
}

function parseObservationPayload(raw: string | null | undefined): TurnObservation {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as TurnObservation : {};
  } catch {
    return {};
  }
}

function toRecord(row: { revision: number; payload: string | null; createdAt: Date }): TurnObservationRecord {
  return { revision: row.revision, observation: parseObservationPayload(row.payload), createdAt: row.createdAt };
}

/** 读侧（shadow 对账脚本 / 后续切读侧用）：按 revision 升序，默认最近 20 条 */
export async function listTurnObservations(
  sessionId: string,
  options: { limit?: number } = {}
): Promise<TurnObservationRecord[]> {
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_LIST_LIMIT, 1), MAX_LIST_LIMIT);
  const rows = await prisma.turn_observations.findMany({
    where: { sessionId },
    orderBy: { revision: 'desc' },
    take: limit,
    select: { revision: true, payload: true, createdAt: true },
  });
  return rows.reverse().map(toRecord);
}

export async function getTurnObservation(sessionId: string, revision: number): Promise<TurnObservationRecord | null> {
  const row = await prisma.turn_observations.findUnique({
    where: { sessionId_revision: { sessionId, revision } },
    select: { revision: true, payload: true, createdAt: true },
  });
  return row ? toRecord(row) : null;
}

export const turnObserver = new TurnObserver({
  observe: observeTurn,
  persist: persistTurnObservation,
  mode: () => resolveTeachingObserverMode(),
});

/** 引擎在回合提交成功后调用；同步返回，调用方不 await */
export function enqueueTurnObservation(params: EnqueueTurnObservationParams): ObservationEnqueueResult {
  return turnObserver.enqueue(params);
}

/** 收尾前等待该会话的在途观测（上限内）；超时不抛 */
export function flushPendingObservations(
  sessionId: string,
  timeoutMs?: number
): Promise<{ pending: number; settled: number; timedOut: boolean }> {
  return turnObserver.flush(sessionId, timeoutMs);
}

export interface T1T2JudgeReconciliation {
  effectivePreviousLoadBand: LoadBand | null;
  t2RoteParaphrase: boolean;
  diverged: boolean;
  divergenceReason: string | null;
}

/** 对比 T1 老师自评与 T2 独立裁判，供回合仲裁器在 TEACHING_OBSERVER_MODE=on 时纠偏。 */
export function reconcileT1WithT2Judge(input: {
  t1Understanding?: number | null;
  t1LoadBand?: LoadBand | null;
  t2Judge?: ObservedIndependentJudge | null;
}): T1T2JudgeReconciliation {
  const t1LoadBand = input.t1LoadBand ?? null;
  const judge = input.t2Judge ?? null;
  if (!judge) {
    return { effectivePreviousLoadBand: t1LoadBand, t2RoteParaphrase: false, diverged: false, divergenceReason: null };
  }
  const t2Overload = judge.loadBand === 'overload' && t1LoadBand !== 'overload';
  const t1Inflated = typeof input.t1Understanding === 'number'
    && input.t1Understanding >= 0.75
    && (judge.roteParaphrase === true || (typeof judge.understanding === 'number' && judge.understanding < 0.5));
  const effectivePreviousLoadBand: LoadBand | null = judge.loadBand === 'overload' ? 'overload' : t1LoadBand;
  const diverged = t2Overload || t1Inflated;
  const divergenceReason = t2Overload ? 't2-overload' : (t1Inflated ? 't1-inflated-vs-t2' : null);
  return {
    effectivePreviousLoadBand,
    t2RoteParaphrase: judge.roteParaphrase === true,
    diverged,
    divergenceReason,
  };
}

/** 读取最近一次落库的 T2 独立裁判结论；仅在 TEACHING_OBSERVER_MODE=on 时启用，fail-open。 */
export async function getLatestIndependentJudge(sessionId: string): Promise<ObservedIndependentJudge | null> {
  if (resolveTeachingObserverMode() !== 'on') return null;
  try {
    const rows = await listTurnObservations(sessionId, { limit: 1 });
    return rows[rows.length - 1]?.observation?.independentJudge ?? null;
  } catch {
    return null;
  }
}
