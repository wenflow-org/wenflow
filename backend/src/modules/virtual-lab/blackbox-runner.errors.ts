import { safeJsonParse } from '../../utils/safe-json';
import { VIRTUAL_SESSION_LEASE_TTL_MS, VIRTUAL_SESSION_LEASE_RENEW_MS } from '../../core/lease-protocol';
import type { ResolvedRoute } from '../../gateway/api-gateway';
import type { SkillDefinition } from '../../skills/protocol';
import type {
  BlackboxExperimentSummary,
  BlackboxPublicTraceEntry,
  LearnerAction,
  LearnerObservation,
  PlatformControlReceipt,
  PlatformInteractionResult,
  RefereeMetricCompleteness,
  RefereeStoryMeta,
  TaskCompletionCheckpoint,
} from './contracts';
import type { FlowHomeSnapshot } from './platform-user-adapter';
import { asErrorLike, type ExperimentSnapshot, type SimulatorRoute, type SimulatorSkillOutput, type StageResults, type VirtualSessionRow } from './vlab-types';
import type { MemoryCuratedMasteredItem, MemoryCuratedStruggleItem } from './learner-memory';

/** stageResults JSON 解析（带类型参数的 safeJsonParse，fallback 缺省空对象） */
export function parseStageResults(value: string | null | undefined, fallback: StageResults = {}): StageResults {
  return safeJsonParse<StageResults>(value, fallback)
}

/** 安全读取深层字段（unknown 中间层不报错，返回 undefined 表示路径缺失） */
export function deepValue(value: Record<string, unknown>, path: string[]): unknown {
  let cursor: unknown = value
  for (const key of path) {
    if (typeof cursor !== 'object' || cursor === null) return undefined
    cursor = (cursor as Record<string, unknown>)[key]
  }
  return cursor
}

export const TERMINAL_SESSION_STATUSES = new Set(['completed', 'failed', 'abandoned'])
export const COMMAND_LEASE_MS = VIRTUAL_SESSION_LEASE_TTL_MS
export const COMMAND_LEASE_RENEW_MS = VIRTUAL_SESSION_LEASE_RENEW_MS
// 崩溃残留命令自愈阈值（报告 #39）：processing 命令无平台回执且静默超过该时长，视为持有进程已死亡
// （命令租约 TTL=10min，能进入 barrier 逻辑即代表旧租约已过期），允许后续命令将其命令级落 failed 放行
export const CRASH_STALE_COMMAND_MS = (() => {
  const raw = Number(process.env.BLACKBOX_STALE_COMMAND_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : 10 * 60 * 1000
})()
/** 模拟器 LLM 调用重试次数（3-strike：瞬态失败/空回复可重试） */
export const BLACKBOX_SIMULATOR_RETRY_ATTEMPTS = 3
export const BLACKBOX_SIMULATOR_RETRY_DELAY_MS = 750
/**
 * 黑盒 stageResults 单行字节护栏（#176-1）。
 *
 * stageResults 是追加式 JSON：每条命令都把整个 publicTrace/refereeTrace 重新 stringify 写回，
 * 单行实测可达数十 MB（写放大 O(n²)，且 VACUUM 收不回仍存活的大字段）。
 * 阈值口径对齐模拟日志写入期预算（2 MB），可用 BLACKBOX_STAGE_RESULTS_MAX_BYTES 覆盖。
 */
export const DEFAULT_BLACKBOX_STAGE_RESULTS_MAX_BYTES = 2 * 1024 * 1024

export function resolveBlackboxStageResultsMaxBytes(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = env.BLACKBOX_STAGE_RESULTS_MAX_BYTES
  if (!raw || raw.trim() === '') return DEFAULT_BLACKBOX_STAGE_RESULTS_MAX_BYTES
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 64 * 1024) return DEFAULT_BLACKBOX_STAGE_RESULTS_MAX_BYTES
  return Math.floor(parsed)
}

/**
 * 轨迹首尾保留的默认配比：头部 20 条 + 尾部 180 条。
 *
 * 为什么不能只留尾部：Goal/Path 阶段的起步观测只在头部（goal→path 迁移证据），
 * 审计输入（buildSharedAuditTrace）与当前课历史（visibleLessonHistory）都依赖这段头部；
 * 纯 slice(-n) 会让"这段实验怎么开始的"从状态里消失。
 */
export const BLACKBOX_TRACE_HEAD_KEEP = 20
const BLACKBOX_TRACE_TAIL_KEEP = 180
export const BLACKBOX_TRACE_ENTRY_LIMIT = BLACKBOX_TRACE_HEAD_KEEP + BLACKBOX_TRACE_TAIL_KEEP
/** 字节护栏逐级收紧的备选配比（head, tail 总数由 head+tail 决定） */
export const BLACKBOX_TRACE_SHRINK_PLANS: ReadonlyArray<readonly [number, number]> = [
  [BLACKBOX_TRACE_HEAD_KEEP, BLACKBOX_TRACE_TAIL_KEEP],
  [12, 80],
  [8, 40],
  [4, 16],
  [2, 6]
]
// TODO(#176-1)：轨迹封顶后，乐观并发令牌 `expectedTraceCount`（前端 SessionCockpit 与
// autopilot 都从 `publicTrace.length` 推导）在达到上限后退化为常量，不再能识别"中途被并发追加"。
// 是否把该令牌改读 `publicTraceSequence`（需同步 routes/admin + frontend）属产品口径，未在本次拍板。
/**
 * 延伸意愿（#124）每会话最多放行次数：达标后 VL 可表示「还想深入」，平台继续陪学；
 * 有上限才能防止把收束点拖成无限轮（#46 的 40 轮空转教训）。
 */
export const MAX_EXTENSION_REQUESTS = 2
/**
 * 延伸课（#124）轮次上限：本课结算后开一节 extension 课堂，最多陪学这么多轮，
 * 到上限即 end_only 收束回路径——防止延伸课把整场实验拖成无限轮。
 */
export const MAX_EXTENSION_TURNS = 4
/**
 * 全流程 VL 每场最多跨路径切换次数（2026-11-30）。
 * 合成用户可能带着历史运行留下的多条 active 路径；没有上限时「回学习台继续下一节」
 * 会把一场实验拖成无限长跑。默认最多再学 2 条路径，够覆盖「多路径并行」流程。
 */
export const MAX_FLOW_PATH_SWITCHES = (() => {
  const raw = Number(process.env.BLACKBOX_FLOW_MAX_PATH_SWITCHES)
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 2
})()
/**
 * 同一节课 finalize(complete_task) 被课堂契约/检查点门禁拒绝的上限。
 * 门禁本身是真实流程（不是故障），但 VL 若反复补不上证据，不能无限打转；
 * 到上限按失败收口并留下门禁原文，让运营看到「这节课为什么结不了」。
 */
export const MAX_FINALIZE_GATE_RETRIES = 4
/**
 * 路径生成失败后自动重试的次数上限（2026-11-30）。
 * 真人遇到「生成失败」会点重试；一次 LLM 抖动不该把整场实验判死。
 * 但重试不是无限重生成——两次仍失败按失败收口，留平台原文。
 */
export const MAX_PATH_RETRIES = (() => {
  const raw = Number(process.env.BLACKBOX_PATH_MAX_RETRIES)
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 2
})()
/**
 * 「自述做完但平台还没给完成入口」时，学习者最多追问几次收尾（2026-11-30 实测）。
 * 真实学生在自认为学完、页面上又没有「完成本节」时会问一句「还有要补的吗」，
 * 老师据此补终检/收尾；直接 abandon 会把一节本该结算的课留成 abandoned。
 */
export const MAX_TASK_DONE_NUDGES = 2

/**
 * LLM/Provider 瞬时失败识别（黑盒可恢复失败判定）：
 * 超时、网络、上游 5xx、限流、空回复、JSON 结构非法等——这类失败发生时
 * 平台副作用尚未发生，命令可用相同 Idempotency-Key 安全重试。
 */
export function isTransientLlMFailure(error: unknown): boolean {
  const message = String(asErrorLike(error).message || error || '').toLowerCase()
  if (!message.trim()) return true
  return /structured_output_invalid|invalid chat completion|finish_reason|empty content|api request canceled|fetch failed|timeout|timed out|econnreset|socket|network|rate.?limit|\b429\b|\b5\d\d\b|does not contain valid json|invalid json response|response does not contain|response is empty|missing reply|missing learnerstate/i.test(message)
}

export type PendingProjectionReceipt = {
  projectionPending: true
  projectionKey: string
  finalProjection: boolean
} & ({
  receiptKind: 'result'
  platformResult: PlatformInteractionResult
  commandResult: unknown
} | {
  receiptKind: 'checkpoint'
  checkpoint: TaskCompletionCheckpoint
})

export type CommandContext = {
  commandRowId: string
  kind: 'action' | 'step' | 'observe'
  projectionSequence: number
}

export type LeaseContext = {
  sessionId: string
  ownerId: string
  expiresAt: number
  renewal: Promise<void>
  failureError: unknown | null
  timer?: NodeJS.Timeout
}

export class BlackboxRunStateError extends Error {
  readonly retryable = false

  constructor(message: string, readonly code: string, readonly statusCode = 409) {
    super(message)
    this.name = 'BlackboxRunStateError'
  }
}

export class BlackboxReconciliationPendingError extends Error {
  readonly code = 'BLACKBOX_RECONCILIATION_PENDING'
  readonly statusCode = 503
  readonly retryable = true

  constructor(message: string, readonly originalError?: unknown) {
    super(message)
    this.name = 'BlackboxReconciliationPendingError'
  }
}

export class BlackboxLeaseLostError extends Error {
  readonly code = 'BLACKBOX_LEASE_LOST'
  readonly statusCode = 503
  readonly retryable = true

  constructor(message = '黑盒实验执行租约已丢失，请使用相同 Idempotency-Key 重试') {
    super(message)
    this.name = 'BlackboxLeaseLostError'
  }
}

export class BlackboxSessionBusyError extends Error {
  readonly code = 'BLACKBOX_SESSION_BUSY'
  readonly statusCode = 409
  readonly retryable = true

  constructor() {
    super('当前实验正在由另一实例执行，请稍后重试')
    this.name = 'BlackboxSessionBusyError'
  }
}

export class BlackboxDatabaseBusyError extends Error {
  readonly code = 'DB_BUSY'
  readonly statusCode = 503
  readonly retryable = true

  constructor(readonly originalError?: unknown) {
    super('租约数据库暂时繁忙，请稍后重试')
    this.name = 'BlackboxDatabaseBusyError'
  }
}

export interface BlackboxRunnerHost {
  assertCurrentLease(sessionId: string): Promise<void>;
  assertMutableSession(session: VirtualSessionRow): void;
  assertReplayableExperimentSnapshot(snapshot: ExperimentSnapshot): void;
  buildFallbackTurnSequence(teachingSessionId: string): Promise<Array<Record<string, unknown>>>;
  buildRefereeMetricCompleteness(session: VirtualSessionRow, state: StageResults): Promise<RefereeMetricCompleteness>;
  buildRefereeStoryMeta(session: VirtualSessionRow, state: StageResults): Promise<RefereeStoryMeta | null>;
  buildSharedAuditTrace(session: VirtualSessionRow, state: StageResults): {
    rawPublic: BlackboxPublicTraceEntry[];
    publicTrace: BlackboxPublicTraceEntry[];
    control: Record<string, unknown>;
    summary: BlackboxExperimentSummary;
  };
  captureCurrentExperimentSnapshot(session: VirtualSessionRow, state: StageResults): Promise<ExperimentSnapshot>;
  captureSimulatorExperimentSnapshot(
    routingUserId: string | undefined,
    capturedAt: string,
    input: { actorProfile: Record<string, unknown>; story: Record<string, unknown> | null; frictionBudget: string; modelOverride?: string | null }
  ): Promise<ExperimentSnapshot>;
  compactTrace<T>(items: T[], limit: number, head?: number): T[];
  currentTraceSequence(state: StageResults): number;
  displayActorMetric(value: unknown): number | null;
  executeSimulatorSkill(definition: SkillDefinition, input: Record<string, unknown>, snapshot: ExperimentSnapshot, stage: 'goal' | 'teaching'): Promise<SimulatorSkillOutput>;
  getExperimentSnapshot(session: VirtualSessionRow, state: StageResults): Promise<ExperimentSnapshot>;
  getSession(sessionId: string): Promise<VirtualSessionRow>;
  isRecoverableExecutionFailure(error: unknown): boolean;
  isRetryableSimulatorError(error: unknown): boolean;
  journalCheckpointReceipt(sessionId: string, checkpoint: TaskCompletionCheckpoint): Promise<{ projectionKey?: string } | null>;
  markSimulatorDegraded(sessionId: string, stage: 'goal' | 'teaching', error: unknown): Promise<void>;
  numberOrNull(value: unknown): number | null;
  persist(session: VirtualSessionRow, state: StageResults, result: PlatformInteractionResult, projectionKey?: string, commandResult?: unknown): Promise<void>;
  persistTaskCompletionCheckpoint(sessionId: string, state: StageResults, checkpoint: TaskCompletionCheckpoint, projectionKey?: string): Promise<void>;
  persistUnexpectedFailure(sessionId: string, code: string, error: unknown): Promise<void>;
  projectPlatformResult(session: VirtualSessionRow, state: StageResults, result: PlatformInteractionResult, projectionKey?: string): Promise<PlatformInteractionResult>;
  reconciliationPendingError(error: unknown): BlackboxReconciliationPendingError;
  replaySafeEndpoint(rawEndpoint: string): string | null;
  resolveSimulatorPrompts(): Promise<{
    goal: { version: string | null; temperature: number; maxTokens: number };
    teaching: { version: string | null; temperature: number; maxTokens: number };
    values: { goal?: string; teaching?: string };
  }>;
  runMemoryCurator(
    session: VirtualSessionRow,
    state: StageResults,
    teachingSessionId: string,
    task: { title: string; linkedConcept?: string | null; acceptanceCriteria?: string | null } | null,
    trace: Array<Record<string, unknown>> | null
  ): Promise<{
    masteredConcepts: MemoryCuratedMasteredItem[];
    struggleConcepts: MemoryCuratedStruggleItem[];
    transferEvidence: Array<{ concept: string; kind: string }>;
    selfCalibration: string;
    selfCalibrationBias: 'accurate' | 'overestimate' | 'underestimate' | 'unknown';
    memoryDelta: string;
  } | null>;
  sanitizeAuditValue(value: unknown, depth: number): unknown;
  sanitizeDiagnostic(value: unknown): Record<string, unknown> | null;
  sanitizeObservation(value: unknown): LearnerObservation;
  sanitizeSimulatorRoute(route: ResolvedRoute, modelOverride?: string | null): SimulatorRoute;
  simulatorRuntime(snapshot: ExperimentSnapshot, stage: 'goal' | 'teaching'): Record<string, unknown>;
  teachingSessionIds(state: StageResults): string[];
  timelineText(value: unknown, limit: number): string | null;
  valueFingerprint(value: unknown): string;
}


