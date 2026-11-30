import { randomUUID as uuidv4 } from 'crypto'
import { createHash } from 'crypto'
import prisma from '../config/database'
import { recordDegradation } from '../skills/degradation-telemetry';
import { isExtensionSourceSettled } from './contracts';
import { signProjectionToken, SYNTHETIC_CAPABILITIES } from '../utils/projection-token'
import type { ResolvedRoute } from '../gateway/api-gateway'
import type {
  BlackboxExperimentSummary,
  BlackboxPublicTraceEntry,
  BlackboxRefereeTraceEntry,
  LearnerAction,
  LearnerObservation,
  PlatformControlReceipt,
  PlatformInteractionResult,
  RefereeMetricCompleteness,
  RefereeStoryMeta,
  TaskCompletionCheckpoint,
  VirtualLearnerActorAuditInput,
  VirtualLearnerActorAuditOutput,
  VirtualLearnerRefereeInput,
  VirtualLearnerRefereeOutput
} from './contracts'
import { PlatformUserAdapter, type FlowHomeSnapshot } from './platform-user-adapter'
import { assertBlackboxSessionMode, VirtualSessionModeError } from './session-mode'
import { sanitizeVisibleImages } from './teacher-visible-content'

/** 一轮学习者可见消息（含随带配图，供模拟器视觉通道使用） */
type VisibleMessage = LearnerObservation['visibleMessages'][number]
// #106：租约 TTL/续租/退避与 DB_BUSY 判定与 assisted 会话租约共用同一份定义
import {
  VIRTUAL_SESSION_LEASE_TTL_MS,
  VIRTUAL_SESSION_LEASE_RENEW_MS,
  LEASE_RETRY_DELAYS_MS,
  isPrismaErrorCode,
  isLeaseDatabaseBusyError,
} from './lease-protocol'
import { resolveStorySessionDemand } from './story-demand'
import {
  executeSkill,
  VIRTUAL_LEARNER_ACTOR_AUDITOR_MAX_TOKENS,
  VIRTUAL_LEARNER_ACTOR_AUDITOR_PROMPT,
  VIRTUAL_LEARNER_ACTOR_AUDITOR_TEMPERATURE,
  VIRTUAL_LEARNER_REFEREE_MAX_TOKENS,
  VIRTUAL_LEARNER_REFEREE_PROMPT,
  VIRTUAL_LEARNER_REFEREE_TEMPERATURE,
  VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_MAX_TOKENS,
  VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_PROMPT,
  VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_TEMPERATURE,
  VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_MAX_TOKENS,
  VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_PROMPT,
  VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_TEMPERATURE,
  virtualLearnerGoalDialogueSimulatorDefinition,
  virtualLearnerLearnTurnSimulatorDefinition,
  virtualLearnerEpistemicGroundingDefinition,
  virtualLearnerActorAuditorDefinition,
  virtualLearnerRefereeDefinition,
  virtualLearnerMemoryCuratorDefinition,
} from '../skills'
import { getRequestContext, runWithContext } from '../gateway/api-gateway/context'
import { getAPIGateway } from '../gateway/api-gateway'
import { agentConfigService } from '../services/agentConfig.service'
import { learningStateService } from '../services/learning/learning-state.service'
import { logger } from '../utils/logger'
import { ensureFixtureMaterialsForVirtualSession } from './fixture-materials'
import {
  buildLearnerMemorySnapshot,
  deriveCuratedSelfState,
  extractSelfStateFromTrace,
  recordCompletedArtifact,
  writeProfileConceptsAfterLesson,
  type LessonKnowledgePoint,
  type SelfReportedLearnerState,
} from './learner-memory'
import { buildMemoryRecallHints, type MemoryRecallHint } from './memory-recall'

import { safeJsonParse } from '../utils/safe-json'
import { bumpFrictionBudget, normalizeFrictionBudget } from '../skills/virtual-learner-shared'
import { decideControlledError } from '../skills/virtual-learner-shared/schemas'
import { findMisconceptionFor } from '../config/misconception-corpus'
import type { SkillDefinition } from '../skills/protocol'
import { asErrorLike } from './vlab-types'
import {
  accumulateCheckpointAnswerStats,
  buildCheckpointAction,
  checkpointFallbackRate,
  resolveCheckpointDraft,
} from './blackbox-checkpoint'
import { computeStageCoverage, normalizeObservedStage } from './run-outcome'
import { buildProbeAnswers, type ProbePrompt } from './probe-answers'
import { detectTeacherOverload } from './cognitive-load'
import { shouldFreezeSimulatorRoute } from './simulator-route-policy'
import type {
  ActorProfileSnapshot,
  BlackboxRunState,
  ErrorLike,
  LearnerPrivateStateTraceEntry,
  ExperimentSnapshot,
  SimulatorConfig,
  SimulatorRoute,
  SimulatorSkillOutput,
  Simulators,
  StageResults,
  VirtualExperimentCommandRow,
  VirtualLearnerProfileRow,
  VirtualSessionRow,
  VirtualSessionWithProfile
} from './vlab-types'

/** stageResults JSON 解析（带类型参数的 safeJsonParse，fallback 缺省空对象） */
function parseStageResults(value: string | null | undefined, fallback: StageResults = {}): StageResults {
  return safeJsonParse<StageResults>(value, fallback)
}

/** 安全读取深层字段（unknown 中间层不报错，返回 undefined 表示路径缺失） */
function deepValue(value: Record<string, unknown>, path: string[]): unknown {
  let cursor: unknown = value
  for (const key of path) {
    if (typeof cursor !== 'object' || cursor === null) return undefined
    cursor = (cursor as Record<string, unknown>)[key]
  }
  return cursor
}

const TERMINAL_SESSION_STATUSES = new Set(['completed', 'failed', 'abandoned'])
const COMMAND_LEASE_MS = VIRTUAL_SESSION_LEASE_TTL_MS
const COMMAND_LEASE_RENEW_MS = VIRTUAL_SESSION_LEASE_RENEW_MS
// 崩溃残留命令自愈阈值（报告 #39）：processing 命令无平台回执且静默超过该时长，视为持有进程已死亡
// （命令租约 TTL=10min，能进入 barrier 逻辑即代表旧租约已过期），允许后续命令将其命令级落 failed 放行
const CRASH_STALE_COMMAND_MS = (() => {
  const raw = Number(process.env.BLACKBOX_STALE_COMMAND_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : 10 * 60 * 1000
})()
/** 模拟器 LLM 调用重试次数（3-strike：瞬态失败/空回复可重试） */
const BLACKBOX_SIMULATOR_RETRY_ATTEMPTS = 3
const BLACKBOX_SIMULATOR_RETRY_DELAY_MS = 750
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
const BLACKBOX_TRACE_HEAD_KEEP = 20
const BLACKBOX_TRACE_TAIL_KEEP = 180
const BLACKBOX_TRACE_ENTRY_LIMIT = BLACKBOX_TRACE_HEAD_KEEP + BLACKBOX_TRACE_TAIL_KEEP
/** 字节护栏逐级收紧的备选配比（head, tail 总数由 head+tail 决定） */
const BLACKBOX_TRACE_SHRINK_PLANS: ReadonlyArray<readonly [number, number]> = [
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
const MAX_EXTENSION_REQUESTS = 2
/**
 * 延伸课（#124）轮次上限：本课结算后开一节 extension 课堂，最多陪学这么多轮，
 * 到上限即 end_only 收束回路径——防止延伸课把整场实验拖成无限轮。
 */
const MAX_EXTENSION_TURNS = 4
/**
 * 全流程 VL 每场最多跨路径切换次数（2026-11-30）。
 * 合成用户可能带着历史运行留下的多条 active 路径；没有上限时「回学习台继续下一节」
 * 会把一场实验拖成无限长跑。默认最多再学 2 条路径，够覆盖「多路径并行」流程。
 */
const MAX_FLOW_PATH_SWITCHES = (() => {
  const raw = Number(process.env.BLACKBOX_FLOW_MAX_PATH_SWITCHES)
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 2
})()
/**
 * 同一节课 finalize(complete_task) 被课堂契约/检查点门禁拒绝的上限。
 * 门禁本身是真实流程（不是故障），但 VL 若反复补不上证据，不能无限打转；
 * 到上限按失败收口并留下门禁原文，让运营看到「这节课为什么结不了」。
 */
const MAX_FINALIZE_GATE_RETRIES = 4
/**
 * 路径生成失败后自动重试的次数上限（2026-11-30）。
 * 真人遇到「生成失败」会点重试；一次 LLM 抖动不该把整场实验判死。
 * 但重试不是无限重生成——两次仍失败按失败收口，留平台原文。
 */
const MAX_PATH_RETRIES = (() => {
  const raw = Number(process.env.BLACKBOX_PATH_MAX_RETRIES)
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 2
})()
/**
 * 「自述做完但平台还没给完成入口」时，学习者最多追问几次收尾（2026-11-30 实测）。
 * 真实学生在自认为学完、页面上又没有「完成本节」时会问一句「还有要补的吗」，
 * 老师据此补终检/收尾；直接 abandon 会把一节本该结算的课留成 abandoned。
 */
const MAX_TASK_DONE_NUDGES = 2

/**
 * LLM/Provider 瞬时失败识别（黑盒可恢复失败判定）：
 * 超时、网络、上游 5xx、限流、空回复、JSON 结构非法等——这类失败发生时
 * 平台副作用尚未发生，命令可用相同 Idempotency-Key 安全重试。
 */
function isTransientLlMFailure(error: unknown): boolean {
  const message = String(asErrorLike(error).message || error || '').toLowerCase()
  if (!message.trim()) return true
  return /structured_output_invalid|invalid chat completion|finish_reason|empty content|api request canceled|fetch failed|timeout|timed out|econnreset|socket|network|rate.?limit|\b429\b|\b5\d\d\b|does not contain valid json|invalid json response|response does not contain|response is empty|missing reply|missing learnerstate/i.test(message)
}

type PendingProjectionReceipt = {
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

type CommandContext = {
  commandRowId: string
  kind: 'action' | 'step' | 'observe'
  projectionSequence: number
}

type LeaseContext = {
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

export class BlackboxVirtualLearnerRunner {
  private readonly sessionLocks = new Map<string, Promise<void>>()
  private readonly commandContexts = new Map<string, CommandContext>()
  private readonly leaseContexts = new Map<string, LeaseContext>()
  private readonly stageResultsMaxBytes = resolveBlackboxStageResultsMaxBytes()

  async runExclusive<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) || Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    const queued = previous.then(() => current)
    this.sessionLocks.set(sessionId, queued)
    await previous
    try {
      return await work()
    } finally {
      release()
      if (this.sessionLocks.get(sessionId) === queued) this.sessionLocks.delete(sessionId)
    }
  }

  async runCommand<T>(options: {
    sessionId: string
    operatorId: string
    commandId: string
    kind: 'action' | 'step' | 'observe'
    request: unknown
    expectedTraceCount: number
  }, work: () => Promise<T>): Promise<{ result: T; reused: boolean }> {
    const commandId = String(options.commandId || '').trim()
    if (!commandId || commandId.length > 128) {
      throw new BlackboxRunStateError('黑盒写操作缺少合法 Idempotency-Key', 'BLACKBOX_COMMAND_ID_INVALID', 400)
    }
    if (!Number.isInteger(options.expectedTraceCount) || options.expectedTraceCount < 0) {
      throw new BlackboxRunStateError('黑盒写操作缺少合法的预期轨迹序号', 'BLACKBOX_EXPECTED_TRACE_INVALID', 400)
    }

    return this.runExclusive(options.sessionId, async () => {
      const session = await this.getSession(options.sessionId)
      const state = parseStageResults(session.stageResults)
      assertBlackboxSessionMode(state)
      const runId = state.experiment.runId
      const experimentId = state.experiment.experimentId
      const existing = await prisma.virtual_experiment_commands.findUnique({
        where: { runId_commandId: { runId, commandId } }
      })
      if (existing && existing.status !== 'processing'
        && !this.isReconciliationPendingCommand(existing)
        && !this.isRetryableFailedCommand(existing)) {
        return this.reuseCommand<T>(existing, options.kind, options.request)
      }
      if (existing) this.assertCommandMatches(existing, options.kind, options.request)
      if (TERMINAL_SESSION_STATUSES.has(session.status)) {
        throw new BlackboxRunStateError('当前黑盒实验已经结束，不能继续执行命令', 'BLACKBOX_RUN_TERMINAL')
      }

      const leaseOwner = `cmd_${uuidv4()}`
      const leaseExpiresAt = await this.acquireCommandLease(options.sessionId, leaseOwner)
      const lease = this.startLeaseRenewal(options.sessionId, leaseOwner, leaseExpiresAt)
      let primaryError: unknown
      try {
        const afterLease = await prisma.virtual_experiment_commands.findUnique({
          where: { runId_commandId: { runId, commandId } }
        })
        if (afterLease && afterLease.status !== 'processing'
          && !this.isReconciliationPendingCommand(afterLease)
          && !this.isRetryableFailedCommand(afterLease)) {
          await this.assertCurrentLease(options.sessionId)
          return this.reuseCommand<T>(afterLease, options.kind, options.request)
        }
        if (afterLease) this.assertCommandMatches(afterLease, options.kind, options.request)

        // barrier 清理（逐个放行）：优先自动对账（有完整回执仅重放投影）；崩溃残留
        // （processing 无回执且超过 stale 阈值，报告 #39）落命令级 failed 自愈放行；
        // 其余保持「请使用原 Idempotency-Key 重试」的 409 语义。
        let barrierSweeps = 0
        for (;;) {
          const pendingCommands = await prisma.virtual_experiment_commands.findMany({
            where: { runId, status: { in: ['processing', 'failed'] } },
            orderBy: { sequence: 'asc' }
          })
          const barriers = pendingCommands.filter(command => this.isCommandOrderingBarrier(command)
            && (!afterLease || command.commandId === commandId || command.sequence < afterLease.sequence))
          if (afterLease && this.isCommandOrderingBarrier(afterLease)
            && !barriers.some(command => command.id === afterLease.id)) barriers.push(afterLease)
          barriers.sort((left, right) => (left.sequence || 0) - (right.sequence || 0))
          const earliestPending = barriers[0] || null
          if (!earliestPending || earliestPending.commandId === commandId) break
          barrierSweeps += 1
          if (barrierSweeps > 8) {
            // 极多 barrier 时宁可 409 也不能跳过 ordering 语义
            throw new BlackboxReconciliationPendingError(
              `较早的黑盒命令 ${earliestPending.commandId} 仍待对账，请先使用其 Idempotency-Key 重试`
            )
          }
          if (this.isCrashStaleCommand(earliestPending)) {
            await this.selfHealCrashStaleCommand(options.sessionId, earliestPending)
            continue
          }
          // 死锁修复：barrier 命令已具备完整平台回执（finalProjection=true 的 result 回执）时，
          // 自动落盘其投影并完成该命令再放行当前命令；仅重放已发生的平台副作用，不重新执行平台操作，
          // 幂等语义不变。无完整回执（checkpoint/未终局 step）的 barrier 保持原语义要求同 key 重试。
          if (!(await this.tryResolveOrderingBarrier(options.sessionId, earliestPending))) {
            throw new BlackboxReconciliationPendingError(
              `较早的黑盒命令 ${earliestPending.commandId} 仍待对账，请先使用其 Idempotency-Key 重试`
            )
          }
        }

        const freshSession = await this.getSession(options.sessionId)
        const freshState = parseStageResults(freshSession.stageResults)
        let command = afterLease
        let projectionSequence = 0
        let retryRebuilt = false
        if (command) {
          const receipt = this.pendingProjectionReceipt(command)
          if (!receipt) {
            if (this.isRetryableFailedCommand(command)) {
              // 可恢复失败续跑：命令失败时平台副作用尚未发生（LLM/Provider 瞬时失败），
              // 用相同 Idempotency-Key 重置命令后重新执行，幂等语义不变。
              await this.assertCurrentLease(options.sessionId)
              await prisma.virtual_experiment_commands.update({
                where: { id: command.id },
                data: {
                  status: 'processing',
                  errorJson: null,
                  resultJson: null,
                  completedAt: null,
                  triggeredBy: options.operatorId
                }
              })
              command = {
                ...command,
                status: 'processing',
                errorJson: null,
                resultJson: null,
                completedAt: null,
                triggeredBy: options.operatorId
              }
              retryRebuilt = true
            } else if (this.isCrashStaleCommand(command)) {
              // 崩溃残留自愈（报告 #39）：同 key 重试遇到「processing 无回执且已超 stale 阈值」的命令，
              // 命令级落 failed（会话保活），操作方换新 Idempotency-Key 继续；
              // 不再把整条 run 废成 abandoned（不重放、不猜测平台副作用，语义与 barrier 级自愈一致）。
              await this.selfHealCrashStaleCommand(options.sessionId, command)
              throw new BlackboxRunStateError(
                '崩溃残留命令已自愈为 failed，请换新的 Idempotency-Key 重新发起操作',
                'BLACKBOX_CRASH_STALE_SELF_HEAL'
              )
            } else {
              // 死锁兜底（2026-09-15）：进程在「命令已落 processing、平台回执未落盘」之间崩溃时，
              // 该命令永远无法对账（同 key 重试因缺回执被拒；新命令被 ordering barrier 挡住），
              // 会话会永久停在 running。此处落终态 abandoned：**不重放、不猜测平台副作用**，并留痕。
              await this.markSessionLostCommand(options.sessionId, command.commandId).catch(() => undefined)
              throw new BlackboxRunStateError(
                '待对账命令缺少平台投影回执，不能安全重试（已将会话标记为 abandoned）',
                'BLACKBOX_RECONCILIATION_RECEIPT_MISSING'
              )
            }
          }
          if (!retryRebuilt) {
            await this.assertCurrentLease(options.sessionId)
            await prisma.virtual_experiment_commands.update({
              where: { id: command.id },
              data: {
                status: 'processing',
                errorJson: null,
                completedAt: null,
                triggeredBy: options.operatorId
              }
            })
            command = {
              ...command,
              status: 'processing',
              errorJson: null,
              completedAt: null,
              triggeredBy: options.operatorId
            }
            try {
              if (receipt!.receiptKind === 'checkpoint') {
                await this.persistTaskCompletionCheckpoint(
                  options.sessionId,
                  freshState,
                  receipt!.checkpoint,
                  receipt!.projectionKey
                )
                projectionSequence = this.projectionSequence(receipt!.projectionKey)
              } else {
                await this.persist(freshSession, freshState, receipt!.platformResult, receipt!.projectionKey)
                if (receipt!.finalProjection) {
                  await this.completeCommand(options.sessionId, command.id, receipt!.commandResult)
                  return { result: receipt!.commandResult as T, reused: false }
                }
                projectionSequence = this.projectionSequence(receipt!.projectionKey)
              }
            } catch (error: unknown) {
              if (error instanceof BlackboxLeaseLostError || error instanceof BlackboxDatabaseBusyError) {
                throw error
              }
              const reconciliationError = error instanceof BlackboxReconciliationPendingError
                ? error
                : this.reconciliationPendingError(error)
              await this.recordCommandFailure(options.sessionId, command.id, reconciliationError)
              throw reconciliationError
            }
          }
        } else {
          const currentTraceCount = Array.isArray(freshState.blackbox?.publicTrace)
            ? freshState.blackbox.publicTrace.length : 0
          if (currentTraceCount !== options.expectedTraceCount) {
            throw new BlackboxRunStateError(
              `实验轨迹已更新，当前序号为 ${currentTraceCount}`,
              'BLACKBOX_TRACE_SEQUENCE_MISMATCH'
            )
          }
          const latestCommand = await prisma.virtual_experiment_commands.findFirst({
            where: { runId },
            orderBy: { sequence: 'desc' },
            select: { sequence: true }
          })
          await this.assertCurrentLease(options.sessionId)
          command = await prisma.virtual_experiment_commands.create({
            data: {
              sessionId: options.sessionId,
              experimentId,
              runId,
              commandId,
              sequence: (latestCommand?.sequence || 0) + 1,
              kind: options.kind,
              requestJson: JSON.stringify(options.request ?? null),
              triggeredBy: options.operatorId
            }
          })
        }
        this.commandContexts.set(options.sessionId, {
          commandRowId: command.id,
          kind: options.kind,
          projectionSequence
        })
        try {
          const result = await work()
          await this.completeCommand(options.sessionId, command.id, result)
          return { result, reused: false }
        } catch (error: unknown) {
          await this.recordCommandFailure(options.sessionId, command.id, error)
          throw error
        } finally {
          this.commandContexts.delete(options.sessionId)
        }
      } catch (error) {
        primaryError = error
        throw error
      } finally {
        await this.cleanupLease(lease, primaryError)
      }
    })
  }

  async runLeasedExclusive<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    return this.runExclusive(sessionId, async () => {
      const ownerId = `lease_${uuidv4()}`
      const leaseExpiresAt = await this.acquireCommandLease(sessionId, ownerId)
      const lease = this.startLeaseRenewal(sessionId, ownerId, leaseExpiresAt)
      let primaryError: unknown
      try {
        const result = await work()
        await this.assertCurrentLease(sessionId)
        return result
      } catch (error) {
        primaryError = error
        throw error
      } finally {
        await this.cleanupLease(lease, primaryError)
      }
    })
  }

  async initialize(sessionId: string, operatorId: string) {
    const session = await this.getSession(sessionId)
    const stageResults = parseStageResults(session.stageResults)
    if (stageResults.experiment?.mode && stageResults.experiment.mode !== 'blackbox-api') {
      throw new BlackboxRunStateError('当前会话已绑定其他实验模式', 'BLACKBOX_MODE_CONFLICT')
    }
    const experimentId = stageResults.experiment?.experimentId || `exp_${uuidv4()}`
    const runId = stageResults.experiment?.runId || `run_${uuidv4()}`
    const snapshot = stageResults.experimentSnapshot || await this.captureCurrentExperimentSnapshot(session, stageResults)
    const next = {
      ...stageResults,
      experiment: {
        ...stageResults.experiment,
        experimentId,
        runId,
        mode: 'blackbox-api',
        operatorId,
        createdAt: stageResults.experiment?.createdAt || new Date().toISOString()
      },
      experimentSnapshot: snapshot,
      blackbox: stageResults.blackbox || {
        publicTrace: [],
        control: {},
        refereeTrace: [],
        learnerPrivateState: {},
        learnerPrivateStateTrace: []
      }
    }

    await this.assertCurrentLease(sessionId)
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: { stageResults: JSON.stringify(next), updatedAt: new Date() }
    })
    return { experimentId, runId, mode: 'blackbox-api' as const }
  }

  async createExperimentState(input: {
    operatorId: string
    actorProfile: Record<string, unknown>
    story: Record<string, unknown> | null
    frictionBudget: string
    experimentId?: string | null
    parentRunId?: string | null
    experimentSnapshotOverride?: Record<string, unknown> | null
  }) {
    const experimentId = input.experimentId || `exp_${uuidv4()}`
    const runId = `run_${uuidv4()}`
    const createdAt = new Date().toISOString()
    const experimentSnapshot = input.experimentSnapshotOverride
      ? this.cloneExperimentSnapshot(input.experimentSnapshotOverride, createdAt, input)
      : await this.captureSimulatorExperimentSnapshot(input.operatorId, createdAt, input)
    return {
      experiment: {
        experimentId,
        runId,
        mode: 'blackbox-api',
        operatorId: input.operatorId,
        createdAt,
        parentRunId: input.parentRunId || null
      },
      experimentSnapshot,
      blackbox: {
        publicTrace: [],
        control: {},
        refereeTrace: [],
        learnerPrivateState: {},
        learnerPrivateStateTrace: []
      }
    }
  }

  async observe(sessionId: string, operatorId: string): Promise<PlatformInteractionResult> {
    return this.executeWithFailurePersistence(sessionId, 'BLACKBOX_OBSERVE_FAILED', async () => {
      const { session, state, adapter } = await this.context(sessionId, operatorId)
      this.assertMutableSession(session)
      const pathId = state.blackbox?.control?.learningPathId || session.learningPathId
      if (!pathId) {
        const latest = state.blackbox?.publicTrace?.slice(-1)[0]
        if (latest?.observation) return latest
        throw new BlackboxRunStateError('当前还没有可观察的 Path，请先执行 Goal 动作', 'BLACKBOX_PATH_NOT_AVAILABLE')
      }
      const result = await adapter.getPath(pathId)
      return this.projectPlatformResult(session, state, result)
    })
  }

  async getSnapshot(sessionId: string) {
    const session = await this.getSession(sessionId)
    const state = parseStageResults(session.stageResults)
    assertBlackboxSessionMode(state)
    await this.assertSyntheticUserBinding(session)
    const teachingSessionIds = this.teachingSessionIds(state)
    let platformTimeline: Awaited<ReturnType<typeof learningStateService.getSessionStateTimeline>> = []
    let platformTimelineStatus: 'ok' | 'unavailable' = 'ok'
    try {
      platformTimeline = await learningStateService.getSessionStateTimeline(session.userId, teachingSessionIds)
    } catch (error) {
      platformTimelineStatus = 'unavailable'
      logger.warn('[Blackbox] 获取当前 Run 的平台学习状态失败', {
        sessionId,
        teachingSessionCount: teachingSessionIds.length,
        error: error instanceof Error ? error.message : String(error)
      })
    }
    return {
      experiment: state.experiment || null,
      observation: state.blackbox?.publicTrace?.slice(-1)[0]?.observation || null,
      control: state.blackbox?.control || {},
      publicTrace: state.blackbox?.publicTrace || [],
      refereeTrace: this.compactTrace(state.blackbox?.refereeTrace, 120).map((entry: BlackboxRefereeTraceEntry) => ({
        timestamp: String(entry?.timestamp || ''),
        traceId: typeof entry?.traceId === 'string' ? entry.traceId : null,
        diagnostic: this.sanitizeDiagnostic(entry?.diagnostic)
      })),
      refereeTraceCount: state.blackbox?.refereeTrace?.length || 0,
      latestRefereeReport: this.latestRefereeReport(state),
      refereeReportCount: state.blackbox?.refereeReports?.length || 0,
      latestActorAuditReport: this.latestActorAuditReport(state),
      actorAuditReportCount: state.blackbox?.actorAuditReports?.length || 0,
      // 角色私有状态（latest + trace）—— 供前端可视化"虚拟学习者脑子里在想什么"
      learnerPrivateState: state.blackbox?.learnerPrivateState || {},
      learnerPrivateStateTraceCount: Array.isArray(state.blackbox?.learnerPrivateStateTrace)
        ? state.blackbox.learnerPrivateStateTrace.length : 0,
      learnerPrivateStateTrace: this.compactLearnerPrivateStateTrace(state.blackbox?.learnerPrivateStateTrace),
      // harness 级检查点作答计数（2026-11-30）：兜底作答（无草稿时选中第一个选项）不是模拟器的判断，
      // 会系统性制造答错样本；读 wrongAnswerPassed / F1-b 时必须连同兜底率一起解释（条件清单 checkpointFallbackRate）
      checkpointAnswerStats: state.checkpointAnswerStats || null,
      checkpointFallbackRate: checkpointFallbackRate(state.checkpointAnswerStats),
      // 全流程 VL：课后回学习台看到的数据（最近 12 次）
      flow: {
        visits: Array.isArray(state.blackbox?.flowVisits) ? state.blackbox.flowVisits : [],
        visitCount: Array.isArray(state.blackbox?.flowVisits) ? state.blackbox.flowVisits.length : 0
      },
      stateTimeline: {
        scope: 'current-run',
        actor: {
          scale: 'display-100',
          entries: this.actorStateTimeline(state)
        },
        platform: {
          scale: 'display-100',
          status: platformTimelineStatus,
          errorCode: platformTimelineStatus === 'unavailable' ? 'PLATFORM_STATE_TIMELINE_UNAVAILABLE' : null,
          entries: platformTimeline.map((entry) => ({
            teachingSessionId: entry.teachingSessionId,
            taskId: entry.taskId,
            pathId: entry.pathId,
            status: entry.status,
            metrics: entry.metrics ? this.displayPlatformMetrics(entry.metrics) : null,
            calculatedAt: entry.calculatedAt.toISOString(),
            source: entry.source,
            summarySource: entry.summarySource,
            evaluationSource: entry.evaluationSource,
            degraded: entry.degraded
          }))
        }
      }
    }
  }

  async referee(sessionId: string, operatorId: string) {
    const session = await this.getSession(sessionId)
    const state = parseStageResults(session.stageResults)
    if (state.experiment?.mode !== 'blackbox-api') throw new Error('当前会话不是 blackbox-api 实验')
    if (!['completed', 'abandoned', 'failed'].includes(session.status)) {
      throw new Error('黑盒实验尚未结束，不能生成终局裁判报告')
    }

    const input = await this.buildRefereeInput(session, state)
    // 指纹必须覆盖「实际生效」的模型与提示词版本（以及产生本实验的 Simulator 配置），
    // 否则管理员改了 prompt/模型后仍会复用旧报告（2026-11-21 报告口径）。
    const evaluator = await this.resolveEvaluatorFingerprintMeta(
      session.userId,
      'skill:simulation-referee',
      virtualLearnerRefereeDefinition,
      VIRTUAL_LEARNER_REFEREE_PROMPT,
      VIRTUAL_LEARNER_REFEREE_TEMPERATURE,
      VIRTUAL_LEARNER_REFEREE_MAX_TOKENS
    )
    const experimentConfig = this.experimentFingerprintMeta(state)
    const inputFingerprint = this.reportFingerprint(input, { evaluator, experiment: experimentConfig })
    const existing = (state.blackbox?.refereeReports || []).find((item) =>
      item.runId === input.experimentSummary.runId && item.inputFingerprint === inputFingerprint && item.status === 'completed'
    )
    if (existing) return { ...existing, reused: true }

    const parentContext = getRequestContext()
    const report = await runWithContext({
      ...parentContext,
      userId: session.userId,
      sourceEntry: 'simulation',
      callerAgent: 'simulation-agent',
      experimentId: input.experimentSummary.experimentId,
      runId: input.experimentSummary.runId
    }, () => executeSkill(virtualLearnerRefereeDefinition, input))

    const fresh = await this.getSession(sessionId)
    const latestState = parseStageResults(fresh.stageResults, state)
    const refereeRecord = {
      id: `vref_${uuidv4()}`,
      runId: input.experimentSummary.runId,
      inputFingerprint,
      skillId: virtualLearnerRefereeDefinition.name,
      reportVersion: virtualLearnerRefereeDefinition.version,
      evaluator,
      experimentConfig,
      status: 'completed',
      triggeredBy: operatorId,
      evaluatedAt: new Date().toISOString(),
      traceCounts: {
        publicTrace: input.publicTrace.length,
        refereeTrace: input.refereeTrace.length
      },
      report
    }
    const reports = [...(latestState.blackbox?.refereeReports || []), refereeRecord].slice(-10)
    const nextState = {
      ...latestState,
      blackbox: {
        ...(latestState.blackbox || {}),
        refereeReports: reports,
        latestRefereeReportId: refereeRecord.id
      }
    }
    await this.assertCurrentLease(sessionId)
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: { stageResults: JSON.stringify(nextState), updatedAt: new Date() }
    })
    return { ...refereeRecord, reused: false }
  }

  async actorAudit(sessionId: string, operatorId: string) {
    const session = await this.getSession(sessionId)
    const state = parseStageResults(session.stageResults)
    if (state.experiment?.mode !== 'blackbox-api') throw new Error('当前会话不是 blackbox-api 实验')
    if (!['completed', 'abandoned', 'failed'].includes(session.status)) {
      throw new Error('黑盒实验尚未结束，不能生成角色保真报告')
    }

    const input = await this.buildActorAuditInput(session, state)
    const evaluator = await this.resolveEvaluatorFingerprintMeta(
      session.userId,
      'skill:simulation-actor-audit',
      virtualLearnerActorAuditorDefinition,
      VIRTUAL_LEARNER_ACTOR_AUDITOR_PROMPT,
      VIRTUAL_LEARNER_ACTOR_AUDITOR_TEMPERATURE,
      VIRTUAL_LEARNER_ACTOR_AUDITOR_MAX_TOKENS
    )
    const experimentConfig = this.experimentFingerprintMeta(state)
    const inputFingerprint = this.reportFingerprint(input, { evaluator, experiment: experimentConfig })
    const existing = (state.blackbox?.actorAuditReports || []).find((item) =>
      item.runId === input.experimentSummary.runId && item.inputFingerprint === inputFingerprint && item.status === 'completed'
    )
    if (existing) return { ...existing, reused: true }

    const parentContext = getRequestContext()
    const report = await runWithContext({
      ...parentContext,
      userId: session.userId,
      sourceEntry: 'simulation',
      callerAgent: 'simulation-agent',
      experimentId: input.experimentSummary.experimentId,
      runId: input.experimentSummary.runId
    }, () => executeSkill(virtualLearnerActorAuditorDefinition, input))

    const fresh = await this.getSession(sessionId)
    const latestState = parseStageResults(fresh.stageResults, state)
    const auditRecord = {
      id: `vaudit_${uuidv4()}`,
      runId: input.experimentSummary.runId,
      inputFingerprint,
      skillId: virtualLearnerActorAuditorDefinition.name,
      reportVersion: virtualLearnerActorAuditorDefinition.version,
      evaluator,
      experimentConfig,
      status: 'completed',
      triggeredBy: operatorId,
      evaluatedAt: new Date().toISOString(),
      traceCounts: { publicTrace: input.publicTrace.length },
      report
    }
    const reports = [...(latestState.blackbox?.actorAuditReports || []), auditRecord].slice(-10)
    const nextState = {
      ...latestState,
      blackbox: {
        ...(latestState.blackbox || {}),
        actorAuditReports: reports,
        latestActorAuditReportId: auditRecord.id
      }
    }
    await this.assertCurrentLease(session.id)
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: { stageResults: JSON.stringify(nextState), updatedAt: new Date() }
    })

    // TIR 反馈闭环：auditor frictionCalibration < 60 → **上调本会话**的 frictionBudget 档位
    //（让虚拟学习者更多挣扎/求助，更真实）。
    //
    // 修复（18 号报告观察项「TIR 摩擦反馈死写」，实测共**两处**）：
    //  ① 触发条件原写 `report.success && report.output.scores...`，但 `executeSkill` 返回的就是
    //     技能输出本身（`src/skills/index.ts` 返回 `result.output`）→ `report.output` 恒 undefined，
    //     条件恒 false，这条环路**从未真正跑过**；
    //  ② 写入画像级 `profile.frictionBudget`（数字 1-10），而读方 `getSessionFrictionBudget` 读的是
    //     **会话级** `stageResults.simulationConfig.frictionBudget`（none/low/normal/high/stress_test 标签）。
    const reportRecord = report as unknown as Record<string, unknown>;
    const auditScores = (reportRecord.scores
      ?? (reportRecord.output as Record<string, unknown> | undefined)?.scores) as
      | { frictionCalibration?: unknown }
      | undefined;
    const frictionCalibration = Number(auditScores?.frictionCalibration);
    if (reportRecord.verdict !== 'inconclusive' && Number.isFinite(frictionCalibration) && frictionCalibration < 60) {
      try {
        const stateRecord = nextState as unknown as Record<string, unknown>;
        const simulationConfig = (stateRecord.simulationConfig as Record<string, unknown> | undefined) ?? {};
        const currentBudget = normalizeFrictionBudget(simulationConfig.frictionBudget);
        const adjustedBudget = bumpFrictionBudget(currentBudget);
        if (adjustedBudget !== currentBudget) {
          stateRecord.simulationConfig = { ...simulationConfig, frictionBudget: adjustedBudget };
          await this.assertCurrentLease(session.id);
          await prisma.virtual_sessions.update({
            where: { id: sessionId },
            data: { stageResults: JSON.stringify(nextState), updatedAt: new Date() },
          });
          logger.info('[vlab-auditor] TIR 反馈：本会话 frictionBudget 已上调', {
            userId: session.userId,
            previous: currentBudget,
            adjusted: adjustedBudget,
            frictionCalibration,
          });
        }
      } catch (tirError) {
        logger.warn('[vlab-auditor] TIR 反馈写入失败', { error: tirError instanceof Error ? tirError.message : String(tirError) });
      }
    }

    return { ...auditRecord, reused: false }
  }

  async act(sessionId: string, operatorId: string, action: LearnerAction): Promise<PlatformInteractionResult> {
    return this.executeWithFailurePersistence(sessionId, 'BLACKBOX_ACTION_FAILED', async () => {
      const { session, state, adapter } = await this.context(sessionId, operatorId)
      this.assertMutableSession(session)
      const control = (state.blackbox?.control || {}) as PlatformControlReceipt
      const latestObservation = state.blackbox?.publicTrace?.slice(-1)[0]?.observation as LearnerObservation | undefined
      this.assertActionAllowed(action, latestObservation, control)
      let result: PlatformInteractionResult

      if (action.type === 'abandon') {
        result = control.teachingSessionId
          ? await adapter.endTeaching(control.teachingSessionId, control.teachingRevision, 'abandoned', action.reason)
          : adapter.abandonExperiment(latestObservation?.stage || 'goal', action.reason)
        // 离场原因透传（外部评审 P1.3）：abandonExperiment 的合成回执只有 abandoned 终态，
        // satisfied/declining 的差异在这里补进 control（projectPlatformResult 落库前）。
        if (action.exitReason) {
          result = { ...result, control: { ...result.control, learnerExitReason: action.exitReason } }
        }
      } else if (!control.conversationId) {
        if (action.type !== 'chat') {
          throw new BlackboxRunStateError('Blackbox Goal 首轮必须使用 chat 动作', 'BLACKBOX_FIRST_ACTION_INVALID')
        }
        // 起 Goal 之前注入预设声明的附件夹具（幂等 + fail-open）：
        // 让「附件 → 路径 → 任务 → 课堂(materialRefs)」这条链在跑批里也能被覆盖
        await ensureFixtureMaterialsForVirtualSession({
          userId: session.userId,
          virtualProfileId: session.virtualProfileId,
        })
        result = await adapter.startGoal(action.text)
      } else if (!control.learningPathId && (action.type === 'chat' || action.type === 'confirm_proposal')) {
        result = await adapter.replyGoal(control.conversationId, action)
      } else if (action.type === 'start_learning') {
        const taskId = action.taskId || control.taskId
        const teachingResult = await adapter.startTeaching(taskId!)
        result = {
          ...teachingResult,
          control: {
            ...teachingResult.control,
            taskCompleted: false,
            taskCompletionCheckpoint: null
          }
        }
      } else if (action.type === 'confirm_complete') {
        result = await this.completeCurrentTask(session, state, adapter, control, latestObservation)
      } else if (action.type === 'submit_answer' && action.checkpointId) {
        // 检查点走专用提交接口（P1-3）：普通聊天接口不判定对错、也不会消费待答检查点
        if (!control.teachingSessionId) {
          throw new BlackboxRunStateError('当前没有可交互的教学会话', 'BLACKBOX_TEACHING_NOT_AVAILABLE')
        }
        result = await adapter.submitTeachingCheckpoint(control.teachingSessionId, control.teachingRevision, action)
      } else if (action.type === 'skip') {
        throw new BlackboxRunStateError('平台当前没有公开的跳过任务动作', 'BLACKBOX_SKIP_UNSUPPORTED')
      } else {
        if (!control.teachingSessionId) {
          throw new BlackboxRunStateError('当前没有可交互的教学会话', 'BLACKBOX_TEACHING_NOT_AVAILABLE')
        }
        const teachingResult = await adapter.sendTeachingMessage(control.teachingSessionId, control.teachingRevision, action)
        // 延伸课（#124）：达标轮里的「还想深入」既是一条课堂发言，也是开延伸课的意图——
        // 意图先记在 control 上，等本课结算后由 autoStep 开一节 extension 课堂（见 startExtensionSession）。
        const extensionControl = action.type === 'request_extension' && !control.extensionMode
          ? {
              extensionPhase: 'pending' as const,
              extensionTaskId: control.taskId ?? null,
              extensionSourceSessionId: control.teachingSessionId ?? null,
              extensionText: action.text.slice(0, 500)
            }
          : control.extensionMode
            ? { extensionTurns: (control.extensionTurns ?? 0) + 1 }
            : {}
        const nextTeachingResult = Object.keys(extensionControl).length > 0
          ? { ...teachingResult, control: { ...teachingResult.control, ...extensionControl } }
          : teachingResult
        if (nextTeachingResult.observation.stage === 'completed' && control.taskId && control.learningPathId) {
          result = await this.completeCurrentTask(session, state, adapter, control, latestObservation, nextTeachingResult)
        } else {
          result = nextTeachingResult
        }
      }

      return this.projectPlatformResult(session, state, result, action)
    })
  }

  async autoStep(sessionId: string, operatorId: string): Promise<{ action?: LearnerAction; result: PlatformInteractionResult; waitingForObservation?: boolean }> {
    return this.executeWithFailurePersistence(sessionId, 'BLACKBOX_STEP_FAILED', async () => {
      const { session, state, adapter } = await this.context(sessionId, operatorId)
      this.assertMutableSession(session)
      const latest = state.blackbox?.publicTrace?.slice(-1)[0]?.observation
      const control = (state.blackbox?.control || {}) as PlatformControlReceipt
      if (this.currentTaskCompletionCheckpoint(control)) {
        const action: LearnerAction = { type: 'confirm_complete' }
        return { action, result: await this.act(sessionId, operatorId, action) }
      }
      // 延伸课（#124）：本课已结算且学习者表达过延伸意愿 → 基于源任务开一节 extension 课堂。
      // 路径观察面本身不提供 request_extension，所以这是 runner 的内部状态迁移，不走 act 的动作白名单。
      // 结算守卫（修复批 24-①，CTRL_EXT_CONFLICT u17 reeval23 critical）：延伸意图常在课中记下
      // （学习者在 active 课里说「还想深入」）——源课未结算（teachingSessionId 仍是源课且阶段还在
      // teaching）时绝不开延伸：平台计数守卫会把「完成课=0」的延伸请求 400 拒掉（「该任务还没有
      // 完成过课堂」），旧实现把这个 400 冒成未捕获异常整场跑死（reeval22/23 两批实证），
      // 且失败终局化不收口平台会话，幽灵 active 由此而来。源课结算后 teachingSessionId 已让位
      // （下一课/清空）或阶段离开 teaching，此时才开延伸。
      const extensionSourceSettled = isExtensionSourceSettled(control)
      if (control.extensionPhase === 'pending' && control.extensionTaskId && !control.extensionMode && extensionSourceSettled) {
        const action: LearnerAction = {
          type: 'request_extension',
          text: control.extensionText || '老师，我想就这节课再深入学一点。'
        }
        let extensionResult: PlatformInteractionResult
        try {
          extensionResult = await this.startExtensionSession(session, state, adapter, control)
        } catch (error) {
          // 永久性失败（平台守卫 400 等）：取消延伸意图继续实验——延伸是一期观测功能，
          // 不值得用整场实验陪葬；瞬态失败照旧抛出，走可恢复重试通道。
          if (this.isRecoverableExecutionFailure(error)) throw error
          logger.warn('[Blackbox] 延伸课开启失败（永久性），取消延伸意图继续实验', {
            sessionId: session.id,
            extensionTaskId: control.extensionTaskId,
            error: error instanceof Error ? error.message : String(error)
          })
          recordDegradation({
            source: 'virtual-lab/blackbox-runner',
            faultCategory: 'UPSTREAM_EMPTY',
            severity: 'P3_NOTICE',
            impactedDimensions: ['blackbox.extension', `session:${session.id}`],
            mitigationApplied: 'extension-intent-cancelled',
            rootCauseMessage: `extension start failed permanently: ${String(error instanceof Error ? error.message : error).slice(0, 300)}`
          })
          const fallbackObservation: LearnerObservation = latest ?? {
            stage: 'teaching',
            visibleMessages: [],
            availableActions: ['chat', 'abandon']
          }
          return {
            action,
            result: await this.projectPlatformResult(session, state, {
              observation: fallbackObservation,
              control: { ...control, extensionPhase: 'cancelled', extensionTaskId: null }
            }, action)
          }
        }
        return { action, result: await this.projectPlatformResult(session, state, extensionResult, action) }
      }
      const snapshot = await this.getExperimentSnapshot(session, state)
      const story = snapshot.story
      const learner = snapshot.actorProfile
      let action: LearnerAction

      if (!latest) {
        // 故事当次需求经 Goal 开场传入正式链路；不在此改 Path
        const demand = resolveStorySessionDemand({
          story,
          profileLearningGoal: learner?.learningGoal,
        })
        if (!demand.text) throw new Error('虚拟学习者缺少 Goal 开场信息：请绑定故事诉求或画像长期倾向')
        action = { type: 'chat', text: demand.text }
      } else if (latest.stage === 'goal') {
        const history = this.visibleHistory(state).map((item) => ({
          role: item.role === 'platform' ? 'goal_agent' : 'learner',
          content: item.content
        }))
        const output = await this.executeSimulatorSkillWithRetry(
          sessionId,
          virtualLearnerGoalDialogueSimulatorDefinition,
          {
            learner,
            story,
            visibleContext: {
              history,
              lastGoalAgentMessage: [...history].reverse().find((item) => item.role === 'goal_agent')?.content || ''
            },
            currentPhase: latest.availableActions.includes('confirm_proposal') ? 'proposal_evaluation' : 'understanding',
            previousLearnerState: state.blackbox?.learnerPrivateState?.goal || null,
            learnerMemory: await this.buildLearnerMemoryForSimulator(session.userId),
            frictionBudget: snapshot.frictionBudget
          },
          snapshot,
          'goal'
        )
        // 离场优先于一切后续动作（外部评审 P1.3）：Goal 支线此前不消费模拟器的 shouldEnd，
        // 学习者明确告别后仍被下一轮 step 继续驱动。教学支线已有同款处理（learner-exited:…）。
        // 离场且 readyToAdvance 同真时也按离场走——真人说了再见就不会再确认方案。
        if (output?.shouldEnd === true && latest.availableActions.includes('abandon')) {
          const exitReason = typeof output.endReason === 'string' && output.endReason.trim()
            ? output.endReason.trim().slice(0, 40)
            : 'other'
          await this.persistPrivateState(session, state, 'goal', output.learnerState, {
            emotion: output.emotion,
            degraded: output.degraded,
            visibleSignal: output.debug?.visibleSignal,
            stateChangeReason: output.debug?.stateChangeReason
          })
          action = {
            type: 'abandon',
            reason: `learner-exited:${exitReason}:${String(output.reply || '').slice(0, 80)}`,
            exitReason
          }
          return { action, result: await this.act(sessionId, operatorId, action) }
        }
        const shouldConfirm = latest.availableActions.includes('confirm_proposal') && output?.learnerState?.readyToAdvance === true
        // C1（2026-11-21）：确认时把前置自测作答一起提交。题目在上一轮观测的旁路诊断里
        // （platform-user-adapter 从 confirmedProposal 抽取，含判分键，不回流学习者）；
        // 作答按画像 struggleConcepts 确定性生成：卡点命中→故意答错，否则答对。
        const lastDiagnostic = state.blackbox?.refereeTrace?.slice(-1)[0]?.diagnostic as Record<string, unknown> | undefined
        const probePrompts = Array.isArray(lastDiagnostic?.probePrompts)
          ? lastDiagnostic.probePrompts as ProbePrompt[]
          : []
        const probeAnswers = shouldConfirm
          ? buildProbeAnswers(
              probePrompts,
              Array.isArray(learner?.struggleConcepts)
                ? learner.struggleConcepts.filter((item): item is string => typeof item === 'string' && !!item.trim())
                : []
            )
          : []
        action = {
          type: shouldConfirm ? 'confirm_proposal' : 'chat',
          text: output.reply,
          ...(shouldConfirm && probeAnswers.length ? { probeAnswers } : {})
        }
        await this.persistPrivateState(session, state, 'goal', output.learnerState, {
          emotion: output.emotion,
          degraded: output.degraded,
          visibleSignal: output.debug?.visibleSignal,
          stateChangeReason: output.debug?.stateChangeReason
        })
      } else if (latest.stage === 'path') {
        if (!latest.visiblePath || !latest.availableActions.includes('start_learning')) {
          const observed = await this.observe(sessionId, operatorId)
          if (observed.observation.stage === 'error') return { result: observed }
          /**
           * 生成失败可重试（2026-11-30）：真人页面此时给的是「重试/补跑阶段设计」按钮，
           * 不是终局。按同一端点自动点一次，再回轮询；次数用尽才按失败收口。
           */
          if (observed.diagnostic?.retryAllowed === true) {
            const attempt = Number(control.pathRetryCount || 0) + 1
            if (attempt <= MAX_PATH_RETRIES) {
              const retryType = typeof observed.diagnostic.retryType === 'string'
                ? observed.diagnostic.retryType
                : null
              return {
                result: await this.retryPathGeneration(session, state, adapter, observed, attempt, retryType),
                waitingForObservation: true
              }
            }
            throw new BlackboxRunStateError(
              `学习路径连续生成失败，已自动重试 ${MAX_PATH_RETRIES} 次仍不可学，按失败收口`,
              'BLACKBOX_PATH_GENERATION_BLOCKED'
            )
          }
          if (!observed.observation.availableActions.includes('start_learning')) {
            return { result: observed, waitingForObservation: true }
          }
          action = { type: 'start_learning', taskId: observed.observation.visibleTask?.id }
          return { action, result: await this.act(sessionId, operatorId, action) }
        }
        action = { type: 'start_learning', taskId: latest.visibleTask?.id }
      } else if (latest.stage === 'teaching') {
        // 延伸课（#124）：达到轮次上限直接 end_only 收束，不再多烧一轮模拟器调用。
        if (control.extensionMode && (control.extensionTurns ?? 0) >= MAX_EXTENSION_TURNS) {
          const ended = await this.endExtensionSession(session, state, adapter, control)
          return { result: await this.projectPlatformResult(session, state, ended) }
        }
        const lessonHistory = this.visibleLessonHistory(state)
        // 与 assisted 链路同口径：模型只看最近 6 条可见消息；turnIndex 仍按本课全量计。
        // 配图（images）随消息保留：模拟器模型声明 vision 时由 buildVisionContent 转成
        // image_url 内容块——黑盒 VL 因此能和真人一样"看见"课堂配图，而不只是读图注。
        const history = lessonHistory.slice(-6).map((item) => ({
          role: item.role === 'platform' ? 'teacher' : 'learner',
          content: item.content,
          ...(item.images?.length ? { images: item.images } : {})
        }))
        const knowledgeSnapshot = this.buildLearnerKnowledgeSnapshot(latest.visibleTask)
        const lastTeacherMessage = [...history].reverse().find((item) => item.role === 'teacher')?.content || ''
        // 受控错误（与 assisted 链路同口径，外部审计 P1-5）：旧黑盒链路没有采样，
        // 画像 struggle 与真人误区语料在 blackbox 实验里完全不生效，学习者永远零失手。
        const controlledError = decideControlledError({
          frictionBudget: snapshot.frictionBudget,
          struggleConcepts: (learner as Record<string, unknown> | null)?.struggleConcepts,
          currentTaskConcepts: [
            latest.visibleTask?.title,
            latest.visibleTask?.linkedConcept,
            latest.visibleTask?.description,
            // 不要用 knowledgeSnapshot：它含画像 struggling/dueReview，会把旧课卡点
            // 重新算进本轮概念域，让受控错误的域过滤失效（独立评审 P1-5）。
          ].filter((item): item is string => typeof item === 'string' && item.trim().length > 0),
          turnIndex: lessonHistory.filter((item) => item.role === 'learner').length,
          resolveMisconception: (concept) => {
            const hit = findMisconceptionFor(concept)
            return hit ? { statement: hit.statement, why: hit.why ?? null, source: hit.source ?? null } : null
          },
        })
        // 稳定误区（2026-11-21）：与 assisted 同口径——受控错误命中真人误区后跨轮持有，
        // 最多 3 轮；老师在反例轮说服后，模型输出 null 即修正。
        const lessonTurn = lessonHistory.filter((item) => item.role === 'learner').length
        const teachingPrivate = state.blackbox?.learnerPrivateState?.teaching as Record<string, unknown> | undefined
        const previousHeld = teachingPrivate?.heldMisconception as
          | { concept: string; statement: string; why?: string | null; source?: string | null; createdTurn?: number }
          | null
          | undefined
        const heldMisconception = controlledError.forced && controlledError.targetMisconception && controlledError.targetConcept
          ? {
              concept: controlledError.targetConcept,
              statement: controlledError.targetMisconception.statement,
              why: controlledError.targetMisconception.why ?? null,
              source: controlledError.targetMisconception.source ?? null,
              createdTurn: lessonTurn,
            }
          : previousHeld && lessonTurn - Number(previousHeld.createdTurn ?? 0) < 3
            ? previousHeld
            : null
        // 工作记忆超载（2026-11-21）：与 assisted 同口径，按教师本轮信息量 + 人设耐受度掷信号。
        const overloadSignal = detectTeacherOverload({
          message: lastTeacherMessage,
          tolerance: (learner as Record<string, unknown> | null)?.profile
            ? ((learner as Record<string, unknown>).profile as Record<string, unknown>).cognitiveLoadTolerance as string | null
            : null,
        })
        // 阶段1：认知判决（BEAGLE Strategist 段，物理两阶段第一段；失败降级 null，不阻断叙事）
        let epistemicGrounding: any = null
        try {
          const groundingOutput = await this.executeSimulatorSkill(
            virtualLearnerEpistemicGroundingDefinition,
            {
              learner,
              currentTask: latest.visibleTask || null,
              knowledgeSnapshot,
              overloadSignal,
              previousLearnerState: state.blackbox?.learnerPrivateState?.teaching || null,
              visibleContext: {
                history,
                lastTeacherMessage
              },
              ...(latest.visibleCheckpoint ? { pendingCheckpoint: latest.visibleCheckpoint } : {}),
              ...(controlledError.forced ? { forcedCorrectness: controlledError } : {}),
              ...(heldMisconception ? { heldMisconception } : {}),
            },
            snapshot,
            'teaching'
          )
          epistemicGrounding = (groundingOutput as any)?.epistemicGrounding || null
          if (controlledError.forced && epistemicGrounding?.sampledCorrectness !== false) {
            epistemicGrounding = {
              ...(epistemicGrounding || {}),
              sampledCorrectness: false,
              blockedConcept: controlledError.targetConcept ?? epistemicGrounding?.blockedConcept ?? null,
              errorPattern: controlledError.targetMisconception?.statement
                ?? epistemicGrounding?.errorPattern
                ?? (controlledError.targetConcept ? `卡在「${controlledError.targetConcept}」` : null),
              masteryProb: 0.15,
            }
          }
          // 工作记忆超载：判决器若仍判对，按代码信号兜底覆写（与 assisted 同口径）。
          if (overloadSignal.overloaded && epistemicGrounding?.sampledCorrectness !== false) {
            const overloadConcept = latest.visibleTask?.linkedConcept || latest.visibleTask?.title || null
            const rawMastery = Number(epistemicGrounding?.masteryProb)
            epistemicGrounding = {
              ...(epistemicGrounding || {}),
              sampledCorrectness: false,
              blockedConcept: overloadConcept,
              errorPattern: '单轮信息量过载，没接住',
              masteryProb: Number.isFinite(rawMastery) ? Math.min(rawMastery, 0.3) : 0.3,
            }
          }
        } catch (groundingError) {
          logger.warn('[Blackbox] 认知判决失败（降级为无硬约束叙事）', {
            sessionId,
            error: groundingError instanceof Error ? groundingError.message : String(groundingError),
          })
          if (controlledError.forced) {
            epistemicGrounding = {
              sampledCorrectness: false,
              blockedConcept: controlledError.targetConcept,
              errorPattern: controlledError.targetMisconception?.statement
                ?? (controlledError.targetConcept ? `卡在「${controlledError.targetConcept}」` : null),
              masteryProb: 0.15,
            }
          }
        }
        const output = await this.executeSimulatorSkillWithRetry(
          sessionId,
          virtualLearnerLearnTurnSimulatorDefinition,
          {
            learner,
            story,
            visibleContext: {
              history,
              lastTeacherMessage
            },
            currentPhase: (state.blackbox?.learnerPrivateState?.teaching as Record<string, unknown> | undefined)?.phaseFocus || 'trying',
            previousLearnerState: state.blackbox?.learnerPrivateState?.teaching || null,
            currentTask: latest.visibleTask || null,
            knowledgeSnapshot,
            overloadSignal,
            ...(heldMisconception ? { heldMisconception } : {}),
            turnIndex: lessonHistory.filter((item) => item.role === 'learner').length,
            turnBudget: 18,
            ...(await this.buildLearnerMemoryContextForSimulator(session.userId, sessionId, history.length)),
            epistemicGrounding,
            frictionBudget: snapshot.frictionBudget,
            // 有待答检查点时把题目交给模拟器（不含答案键），让它按人设作答
            pendingCheckpoint: latest.visibleCheckpoint || null
          },
          snapshot,
          'teaching'
        )
        // 延伸课（#124）：学习者在延伸段自己收束（自述做完且不再追问）→ end_only 回路径。
        if (control.extensionMode
          && output.learnerFeedback?.selfReportedTaskDone === true
          && output.learnerFeedback?.stopAsking === true) {
          const ended = await this.endExtensionSession(session, state, adapter, control)
          return { result: await this.projectPlatformResult(session, state, ended) }
        }
        // 延伸意愿（#124）：达标后仍想深入 → 不确认完成，继续陪学；
        // 上限 MAX_EXTENSION_REQUESTS 次，防止把收束点拖成无限轮（#46 的 40 轮空转教训）。
        const priorExtensionRequests = Number(
          (state.blackbox?.learnerPrivateState?.teaching as Record<string, unknown> | undefined)?.extensionRequests
        ) || 0
        const wantsExtension = latest.availableActions.includes('request_extension')
          && output.learnerFeedback?.wantsExtension === true
          && priorExtensionRequests < MAX_EXTENSION_REQUESTS
        /**
         * 自述做完 ≠ 平台已收口（2026-11-30 实测）：老师只是点评上一题、还没发终检/
         * 进入总结时，页面并没有「完成本节」，此时按 task-done 离场会把课留成 abandoned。
         * 真人会追问一句「还有要补的吗」，老师据此收尾；追问有上限，避免卡死。
         */
        const priorTaskDoneNudges = Number(
          (state.blackbox?.learnerPrivateState?.teaching as Record<string, unknown> | undefined)?.taskDoneNudges
        ) || 0
        const nudgePrematureTaskDone = output.shouldEnd === true
          && output.endReason === 'task-done'
          && output.learnerFeedback?.selfReportedTaskDone === true
          && !latest.availableActions.includes('confirm_complete')
          && priorTaskDoneNudges < MAX_TASK_DONE_NUDGES
        // harness 计数用：本回合若因待答检查点而提交，记录草案如何落地
        //（兜底作答不是模拟器的判断，会系统性制造答错样本，必须可计数——见 blackbox-checkpoint）
        const checkpointDraftResolution = latest.visibleCheckpoint
          ? resolveCheckpointDraft(latest.visibleCheckpoint, output.checkpointAnswer)
          : null
        action = latest.visibleCheckpoint
          ? buildCheckpointAction(latest.visibleCheckpoint, output.checkpointAnswer)
          : wantsExtension
            ? { type: 'request_extension', text: output.reply }
            : latest.availableActions.includes('confirm_complete')
              && output.learnerFeedback?.selfReportedTaskDone === true
              && output.learnerFeedback?.stopAsking === true
              ? { type: 'confirm_complete' }
              : nudgePrematureTaskDone
                ? {
                    type: 'chat',
                    text: '我这边觉得这节课的内容都理清了；你看还有要补的吗？没有的话我就点完成本节了。'
                  }
              : output.shouldEnd === true && latest.availableActions.includes('abandon')
                ? {
                    type: 'abandon',
                    reason: `learner-exited:${output.endReason || 'other'}:${String(output.reply || '').slice(0, 80)}`
                  }
              : output.learnerState?.wantsHint
                ? { type: 'request_hint', text: output.reply }
              : output.learnerState?.wantsWorkedExample
                ? { type: 'request_example', text: output.reply }
                : { type: 'chat', text: output.reply }
        await this.persistPrivateState(session, state, 'teaching', {
          ...output.learnerState,
          learnerFeedback: output.learnerFeedback,
          epistemicGrounding,
          // 课后记忆提炼器从私有轨迹的 state.reply 取学习者原话（外部审计 P1-6）：
          // 旧实现只存 learnerState，trace 里 reply 恒空，curator 只能对数值自评做断言。
          reply: output.reply,
          taskDoneNudges: priorTaskDoneNudges + (nudgePrematureTaskDone ? 1 : 0),
          extensionRequests: priorExtensionRequests + (action.type === 'request_extension' ? 1 : 0)
        }, {
          emotion: output.emotion,
          degraded: output.degraded,
          visibleSignal: output.debug?.visibleSignal,
          stateChangeReason: output.debug?.stateChangeReason
        },
          // 与私有状态同一次落库；基于 fresh 状态累加，避免用过期的 state 覆盖并发写入。
          // 没有待答检查点时不追加第 6 个实参（保持 persistPrivateState 的调用形状不变）。
          ...(checkpointDraftResolution
            ? [(fresh: StageResults) => {
                fresh.checkpointAnswerStats = accumulateCheckpointAnswerStats(fresh.checkpointAnswerStats, checkpointDraftResolution)
              }]
            : []))
      } else {
        throw new BlackboxRunStateError('当前黑盒实验已经结束', 'BLACKBOX_OBSERVATION_TERMINAL')
      }

      return { action, result: await this.act(sessionId, operatorId, action) }
    })
  }

  private async context(sessionId: string, operatorId: string) {
    const session = await this.getSession(sessionId)
    const state = parseStageResults(session.stageResults)
    assertBlackboxSessionMode(state)
    const token = signProjectionToken({
      targetUserId: session.userId,
      sourceProfileId: session.virtualProfileId,
      issuedByAdminId: operatorId,
      grantSource: 'synthetic',
      virtualSessionId: session.id,
      scope: 'full',
      capabilities: [...SYNTHETIC_CAPABILITIES],
      experimentId: state.experiment.experimentId,
      runId: state.experiment.runId,
      type: 'projection'
    })
    return {
      session,
      state,
      adapter: new PlatformUserAdapter({ credentialProvider: async () => ({ kind: 'projection', token }) })
    }
  }

  private async persist(
    session: VirtualSessionRow,
    state: StageResults,
    result: PlatformInteractionResult,
    projectionCommandId?: string
  ) {
    const fresh = await this.getSession(session.id)
    const latestState = parseStageResults(fresh.stageResults, state)
    const projectedCommandIds = Array.isArray(latestState.blackbox?.projectedCommandIds)
      ? latestState.blackbox.projectedCommandIds : []
    if (projectionCommandId && projectedCommandIds.includes(projectionCommandId)) return result
    this.assertMutableSession(fresh)
    const previousControl = latestState.blackbox?.control || {}
    const control = Object.fromEntries(
      Object.entries({ ...previousControl, ...result.control }).filter(([, value]) => value !== undefined)
    ) as PlatformControlReceipt
    if (control.terminalReason === 'completed' && control.runCompleted !== true) delete control.terminalReason
    // 单调轨迹序号（#176-1）：publicTrace 做首尾保留压缩后长度会封顶，
    // 不能再拿 publicTrace.length 当序号（会回绕/重复）。序号持久在 nextState 里，
    // 老会话没有该字段时以当前长度为首个基线。
    const previousTraceSequence = this.currentTraceSequence(latestState)
    const publicTraceSequence = previousTraceSequence + 1
    const retainedTrace = latestState.blackbox?.publicTrace || []
    const stageObservationCounts = {
      ...(latestState.blackbox?.stageObservationCounts ?? computeStageCoverage(retainedTrace).observedCounts)
    }
    const stageObservationSource = latestState.blackbox?.stageObservationSource
      ?? (previousTraceSequence === 0 && retainedTrace.length === 0 ? 'full-trace' : 'retained-window')
    const stage = normalizeObservedStage(result.observation.stage)
    if (stage) stageObservationCounts[stage] += 1
    const observedAt = new Date().toISOString()
    // 写入侧归一化（#176-1）：存 sanitize 后的观测（读侧历史数据仍会在读时再 sanitize），
    // 并把两条轨迹压到首尾保留上限，避免整行随命令数无界增长。
    const publicTrace = this.compactTrace([...(latestState.blackbox?.publicTrace || []), {
      timestamp: observedAt,
      observation: this.sanitizeObservation(result.observation),
      control: result.control
    }], BLACKBOX_TRACE_ENTRY_LIMIT, BLACKBOX_TRACE_HEAD_KEEP)
    const refereeTrace = this.compactTrace([...(latestState.blackbox?.refereeTrace || []), {
      timestamp: observedAt,
      traceId: result.control.rawTraceId || null,
      diagnostic: result.diagnostic || null
    }], BLACKBOX_TRACE_ENTRY_LIMIT, BLACKBOX_TRACE_HEAD_KEEP)
    // 全流程 VL：每节课后回学习台的观测（dashboard/stats/state/review）留在会话里，
    // 供座舱与裁判查看「平台在课后到底给用户看到了什么」。最多保留最近 12 次。
    const flowHome = result.diagnostic?.flowHome as Record<string, unknown> | undefined
    const flowVisits = Array.isArray(latestState.blackbox?.flowVisits)
      ? latestState.blackbox.flowVisits as Array<Record<string, unknown>>
      : []
    const nextState = {
      ...latestState,
      blackbox: {
        ...(latestState.blackbox || {}),
        control,
        publicTrace,
        refereeTrace,
        publicTraceSequence,
        stageObservationCounts,
        stageObservationSource,
        ...(flowHome && typeof flowHome === 'object'
          ? { flowVisits: [...flowVisits, flowHome].slice(-12) }
          : {}),
        ...(projectionCommandId
          ? { projectedCommandIds: [...projectedCommandIds, projectionCommandId].slice(-200) }
          : {})
      }
    }
    const abandoned = result.control.terminalReason === 'abandoned'
    const completed = result.control.runCompleted === true
    const failed = result.control.terminalReason === 'failed' || result.observation.stage === 'error'
    if (failed) {
      control.terminalReason = 'failed'
      control.terminalCode = control.terminalCode || 'PLATFORM_OBSERVATION_ERROR'
      control.terminalDetail = control.terminalDetail || result.observation.lastActionResult?.visibleMessage || '平台返回错误观察'
      nextState.blackbox.control = control
    }
    if (result.diagnostic?.resetLearningPrivateState === true && nextState.blackbox?.learnerPrivateState?.teaching) {
      const completedTaskState = nextState.blackbox.learnerPrivateState.teaching as Record<string, unknown>
      const privateStateTrace = Array.isArray(nextState.blackbox.learnerPrivateStateTrace)
        ? nextState.blackbox.learnerPrivateStateTrace : []
      const completedTaskTrace = [...privateStateTrace].reverse().find((entry) =>
        entry?.stage === 'teaching' && (!entry?.taskId || entry.taskId === previousControl.taskId)
      )
      const completedTaskId = previousControl.taskId || fresh.currentTaskId || null
      const alreadyArchived = privateStateTrace.some((entry) =>
        entry?.stage === 'teaching' && entry?.taskId === completedTaskId && entry?.transition === 'task_completed'
      )
      nextState.blackbox.learnerPrivateStateTrace = (alreadyArchived ? privateStateTrace : [...privateStateTrace, {
        sequence: publicTraceSequence,
        stage: 'teaching',
        taskId: completedTaskId,
        state: completedTaskState,
        emotion: completedTaskTrace?.emotion || null,
        degraded: completedTaskTrace?.degraded === true,
        visibleSignal: completedTaskTrace?.visibleSignal || null,
        stateChangeReason: completedTaskTrace?.stateChangeReason || null,
        transition: 'task_completed',
        generatedAt: new Date().toISOString()
      }]).slice(-120)
      const { teaching: _completedTaskState, ...remainingPrivateState } = nextState.blackbox.learnerPrivateState
      nextState.blackbox.learnerPrivateState = remainingPrivateState
    }
    const completedTaskIncrement = result.control.taskCompleted === true && previousControl.taskId !== result.control.taskId ? 1 : 0
    const totalTasks = typeof control.totalTasks === 'number' ? control.totalTasks : fresh.totalTasks || 0
    const completedTasks = typeof control.completedTasks === 'number'
      ? control.completedTasks
      : completedTaskIncrement ? (fresh.completedTasks || 0) + completedTaskIncrement : fresh.completedTasks || 0
    await this.assertCurrentLease(session.id)
    await prisma.virtual_sessions.update({
      where: { id: session.id },
      data: {
        goalConversationId: control.conversationId || fresh.goalConversationId,
        learningPathId: control.learningPathId || fresh.learningPathId,
        currentTaskId: control.taskId === null ? null : control.taskId || fresh.currentTaskId,
        completedTasks,
        totalTasks,
        currentStage: abandoned || completed ? 'completed' : failed ? 'error' : result.observation.stage,
        status: abandoned ? 'abandoned' : completed ? 'completed' : failed ? 'failed' : 'running',
        completedAt: abandoned || completed || failed ? new Date() : null,
        stageResults: this.serializeBoundedStageResults(nextState, session.id),
        updatedAt: new Date()
      }
    })
    return result
  }

  /**
   * 当前轨迹序号（#176-1）：publicTrace 封顶后长度不再是序号，读持久在 nextState 里的
   * 单调计数器；老会话没有该字段时以当时的 publicTrace.length 作为基线。
   */
  private currentTraceSequence(state: StageResults): number {
    const persisted = state.blackbox?.publicTraceSequence
    return Number.isFinite(persisted)
      ? Math.floor(Number(persisted))
      : (state.blackbox?.publicTrace?.length || 0)
  }

  /**
   * stageResults 单行字节护栏（#176-1）。
   *
   * 常规路径（首尾保留已生效）直接序列化返回；只有当整行仍超过预算时才逐级收紧两条轨迹，
   * 并 warn 一次留痕。收紧只作用于**落库内容**，调用方内存里的 nextState 不受影响。
   */
  private serializeBoundedStageResults(state: StageResults, sessionId: string): string {
    const budget = this.stageResultsMaxBytes
    const serialized = JSON.stringify(state)
    if (Buffer.byteLength(serialized, 'utf8') <= budget) return serialized
    let bounded = state
    let boundedSerialized = serialized
    for (const [head, tail] of BLACKBOX_TRACE_SHRINK_PLANS) {
      bounded = {
        ...state,
        blackbox: {
          ...(state.blackbox || {}),
          publicTrace: this.compactTrace(state.blackbox?.publicTrace || [], head + tail, head),
          refereeTrace: this.compactTrace(state.blackbox?.refereeTrace || [], head + tail, head)
        }
      }
      boundedSerialized = JSON.stringify(bounded)
      if (Buffer.byteLength(boundedSerialized, 'utf8') <= budget) break
    }
    logger.warn('[Blackbox] stageResults 超过单行字节护栏，已压缩轨迹后落库', {
      sessionId,
      bytes: Buffer.byteLength(boundedSerialized, 'utf8'),
      budget,
      publicTraceCount: bounded.blackbox?.publicTrace?.length || 0,
      refereeTraceCount: bounded.blackbox?.refereeTrace?.length || 0
    })
    return boundedSerialized
  }

  private async projectPlatformResult(
    session: VirtualSessionRow,
    state: StageResults,
    result: PlatformInteractionResult,
    action?: LearnerAction
  ) {
    try {
      const projection = await this.journalProjectionReceipt(session.id, result, action)
      return await this.persist(session, state, result, projection?.projectionKey)
    } catch (error: unknown) {
      if (error instanceof BlackboxReconciliationPendingError) throw error
      if (error instanceof BlackboxLeaseLostError) throw error
      if (error instanceof BlackboxDatabaseBusyError) throw error
      throw this.reconciliationPendingError(error)
    }
  }

  private async journalProjectionReceipt(
    sessionId: string,
    platformResult: PlatformInteractionResult,
    action?: LearnerAction
  ) {
    const context = this.commandContexts.get(sessionId)
    if (!context || context.kind === 'observe' && action) return undefined
    const projectionKey = `${context.commandRowId}:${++context.projectionSequence}`
    const commandResult = context.kind === 'step'
      ? action ? { action, result: platformResult } : { result: platformResult }
      : platformResult
    const receipt: PendingProjectionReceipt = {
      projectionPending: true,
      projectionKey,
      finalProjection: context.kind !== 'step' || Boolean(action),
      receiptKind: 'result',
      platformResult,
      commandResult
    }
    try {
      await this.assertCurrentLease(sessionId)
      await prisma.virtual_experiment_commands.update({
        where: { id: context.commandRowId },
        data: { resultJson: JSON.stringify(receipt) }
      })
      return {
        projectionKey,
        finalProjection: receipt.finalProjection,
        commandRowId: context.commandRowId
      }
    } catch (error: unknown) {
      if (error instanceof BlackboxLeaseLostError || error instanceof BlackboxDatabaseBusyError) throw error
      throw this.reconciliationPendingError(error)
    }
  }

  private async journalCheckpointReceipt(sessionId: string, checkpoint: TaskCompletionCheckpoint) {
    const context = this.commandContexts.get(sessionId)
    if (!context) return undefined
    const projectionKey = `${context.commandRowId}:${++context.projectionSequence}`
    const receipt: PendingProjectionReceipt = {
      projectionPending: true,
      projectionKey,
      finalProjection: false,
      receiptKind: 'checkpoint',
      checkpoint
    }
    try {
      await this.assertCurrentLease(sessionId)
      await prisma.virtual_experiment_commands.update({
        where: { id: context.commandRowId },
        data: { resultJson: JSON.stringify(receipt) }
      })
      return { commandRowId: context.commandRowId, projectionKey }
    } catch (error: unknown) {
      if (error instanceof BlackboxLeaseLostError || error instanceof BlackboxDatabaseBusyError) throw error
      throw this.reconciliationPendingError(error)
    }
  }

  private projectionSequence(projectionKey: string) {
    const suffix = Number(projectionKey.split(':').at(-1))
    return Number.isInteger(suffix) && suffix > 0 ? suffix : 0
  }

  private reconciliationPendingError(error: unknown) {
    const detail = String(asErrorLike(error).message || '虚拟会话持久化失败').slice(0, 500)
    return new BlackboxReconciliationPendingError(
      `平台操作已完成，但黑盒会话持久化失败，请使用相同 Idempotency-Key 重试对账：${detail}`,
      error
    )
  }

  /**
   * 自动对账阻塞 barrier（不同 key 的新命令请求到达时触发）：
   * barrier 命令已持有完整平台回执（finalProjection=true 的 result 回执）时，先落盘该投影
   * 并完成命令，再放行新命令。仅重放已发生的平台副作用（journal 回执），绝不重新执行平台
   * 操作——与同 key 重试的对账路径完全一致，幂等语义不变。
   * 无完整回执（checkpoint / 未终局 step）返回 false，保持「请使用原 Idempotency-Key 重试」语义。
   */
  private async tryResolveOrderingBarrier(sessionId: string, command: VirtualExperimentCommandRow): Promise<boolean> {
    const receipt = this.pendingProjectionReceipt(command)
    if (!receipt || receipt.receiptKind !== 'result' || receipt.finalProjection !== true) return false
    try {
      const session = await this.getSession(sessionId)
      const state = parseStageResults(session.stageResults)
      await this.persist(session, state, receipt.platformResult, receipt.projectionKey)
      await prisma.virtual_experiment_commands.update({
        where: { id: command.id },
        data: {
          status: 'completed',
          resultJson: JSON.stringify(receipt.commandResult),
          errorJson: null,
          completedAt: new Date()
        }
      })
      logger.warn('[Blackbox] 自动对账较早命令并放行后续命令', {
        sessionId,
        commandId: command.commandId,
        projectionKey: receipt.projectionKey
      })
      return true
    } catch (error: unknown) {
      if (error instanceof BlackboxLeaseLostError || error instanceof BlackboxDatabaseBusyError) throw error
      const reconciliationError = error instanceof BlackboxReconciliationPendingError
        ? error
        : this.reconciliationPendingError(error)
      await this.recordCommandFailure(sessionId, command.id, reconciliationError)
      throw reconciliationError
    }
  }

  private async completeCommand(sessionId: string, commandId: string, result: unknown) {
    const resultJson = JSON.stringify(result)
    try {
      await this.assertCurrentLease(sessionId)
      await prisma.virtual_experiment_commands.update({
        where: { id: commandId },
        data: {
          status: 'completed',
          resultJson,
          errorJson: null,
          completedAt: new Date()
        }
      })
    } catch (error) {
      if (error instanceof BlackboxLeaseLostError) throw error
      const current = await prisma.virtual_experiment_commands.findUnique({ where: { id: commandId } })
      if (current?.status === 'completed' && current.resultJson === resultJson) return
      throw error
    }
  }

  private async recordCommandFailure(sessionId: string, commandId: string, error: unknown) {
    if (error instanceof BlackboxLeaseLostError) return
    let current: VirtualExperimentCommandRow | null = null
    try {
      current = await prisma.virtual_experiment_commands.findUnique({ where: { id: commandId } })
    } catch {
      return
    }
    if (current?.status === 'completed') return
    if (error instanceof BlackboxReconciliationPendingError) {
      if (!this.pendingProjectionReceipt(current)) return
    }
    await this.assertCurrentLease(sessionId)
    try {
      await prisma.virtual_experiment_commands.update({
        where: { id: commandId },
        data: {
          status: 'failed',
          errorJson: JSON.stringify({
            name: asErrorLike(error).name || 'Error',
            message: asErrorLike(error).message || '黑盒命令执行失败',
            code: asErrorLike(error).code || null,
            statusCode: asErrorLike(error).statusCode || null,
            // 可恢复标志：LLM/Provider 瞬时失败（平台副作用未发生）→ 同 key 可续跑
            retryable: typeof asErrorLike(error).retryable === 'boolean'
              ? asErrorLike(error).retryable
              : isTransientLlMFailure(error)
          }),
          completedAt: new Date()
        }
      })
    } catch (markError) {
      if (!(error instanceof BlackboxReconciliationPendingError)) throw markError
    }
  }

  private assertMutableSession(session: VirtualSessionRow) {
    if (TERMINAL_SESSION_STATUSES.has(session.status)) {
      throw new BlackboxRunStateError('当前黑盒实验已经结束，不能继续修改', 'BLACKBOX_RUN_TERMINAL')
    }
  }

  private reuseCommand<T>(command: VirtualExperimentCommandRow, kind: string, request: unknown): { result: T; reused: boolean } {
    this.assertCommandMatches(command, kind, request)
    if (command.status === 'completed' && command.resultJson) {
      return { result: safeJsonParse(command.resultJson, null) as T, reused: true }
    }
    if (command.status === 'failed') {
      const error = safeJsonParse<{ message?: string }>(command.errorJson, {})
      throw new BlackboxRunStateError(
        `相同命令此前执行失败：${error.message || '未知错误'}`,
        'BLACKBOX_COMMAND_PREVIOUSLY_FAILED'
      )
    }
    throw new BlackboxRunStateError('相同黑盒命令正在执行或结果待对账', 'BLACKBOX_COMMAND_IN_PROGRESS')
  }

  private assertCommandMatches(command: VirtualExperimentCommandRow, kind: string, request: unknown) {
    if (command.kind !== kind || command.requestJson !== JSON.stringify(request ?? null)) {
      throw new BlackboxRunStateError('Idempotency-Key 已用于其他黑盒命令', 'BLACKBOX_COMMAND_ID_REUSED')
    }
  }

  private isReconciliationPendingCommand(command: VirtualExperimentCommandRow): boolean {
    if (this.pendingProjectionReceipt(command)) return true
    return command?.status === 'failed'
      && safeJsonParse<{ code?: string }>(command.errorJson, {}).code === 'BLACKBOX_RECONCILIATION_PENDING'
  }

  /** 可恢复失败命令：errorJson 带 retryable=true（LLM/Provider 瞬时失败，平台副作用未发生），同 key 可续跑 */
  /**
   * 命令回执丢失 → 会话不可恢复：落终态 abandoned（不重放平台副作用），并写 refereeTrace + 日志留痕。
   * 只改变会话生命周期，不让任何被中断的命令"看起来成功了"。
   */
  private async markSessionLostCommand(sessionId: string, commandId: string): Promise<void> {
    const session = await this.getSession(sessionId)
    if (TERMINAL_SESSION_STATUSES.has(session.status)) return
    const state = parseStageResults(session.stageResults)
    const blackbox = (state.blackbox = state.blackbox || {})
    blackbox.control = {
      ...(blackbox.control || {}),
      terminalReason: 'abandoned',
      terminalCode: 'BLACKBOX_COMMAND_LOST',
      terminalDetail: `命令 ${commandId} 缺少平台投影回执，无法对账；会话不可继续`
    }
    const refereeTrace = Array.isArray(blackbox.refereeTrace) ? blackbox.refereeTrace : []
    blackbox.refereeTrace = [
      ...refereeTrace,
      {
        timestamp: new Date().toISOString(),
        traceId: null,
        diagnostic: { code: 'command-lost', commandId, detail: 'missing platform projection receipt' }
      }
    ].slice(-120)
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: {
        status: 'abandoned',
        currentStage: 'error',
        completedAt: new Date(),
        stageResults: JSON.stringify(state),
        updatedAt: new Date()
      }
    })
    logger.warn('[blackbox-runner] 命令回执丢失，会话已标记 abandoned', { sessionId, commandId })
  }

  /** 崩溃残留判定（报告 #39）：processing、无平台回执、静默超过 stale 阈值（此时租约必然已过期，持有进程已死） */
  private isCrashStaleCommand(command: VirtualExperimentCommandRow, now = Date.now()): boolean {
    if (!command || command.status !== 'processing') return false
    if (this.pendingProjectionReceipt(command)) return false
    const updatedAt = command.updatedAt instanceof Date
      ? command.updatedAt.getTime()
      : Number(command.updatedAt)
    if (!Number.isFinite(updatedAt)) return false
    return now - updatedAt > CRASH_STALE_COMMAND_MS
  }

  /**
   * 崩溃残留命令自愈（报告 #39）：两次真实使用死于「step 中途进程死亡」留下的 processing 无回执命令——
   * 同 key 重试把整条 run 废成 abandoned、新 key 被 ordering barrier 永久 409，只能等 24h stale 回收。
   * 此处将该命令**命令级**落 failed（retryable=false、code=BLACKBOX_CRASH_STALE_SELF_HEAL），
   * 不重放、不猜测平台副作用，会话保活；操作方换新 Idempotency-Key 即可继续。
   */
  private async selfHealCrashStaleCommand(sessionId: string, command: VirtualExperimentCommandRow): Promise<void> {
    await this.assertCurrentLease(sessionId)
    await prisma.virtual_experiment_commands.update({
      where: { id: command.id },
      data: {
        status: 'failed',
        errorJson: JSON.stringify({
          name: 'BlackboxRunStateError',
          message: '进程崩溃残留：命令超过 stale 阈值仍无平台回执，已命令级自愈为 failed（会话保活）',
          code: 'BLACKBOX_CRASH_STALE_SELF_HEAL',
          statusCode: null,
          retryable: false
        }),
        completedAt: new Date()
      }
    })
    logger.warn('[blackbox-runner] 崩溃残留命令已自愈为 failed，放行后续命令', {
      sessionId,
      commandId: command.commandId
    })
  }

  private isRetryableFailedCommand(command: VirtualExperimentCommandRow): boolean {
    if (command?.status !== 'failed') return false
    return safeJsonParse<{ retryable?: unknown }>(command.errorJson, {}).retryable === true
  }

  private isCommandOrderingBarrier(command: VirtualExperimentCommandRow): boolean {
    return command?.status === 'processing' || this.isReconciliationPendingCommand(command)
  }

  private pendingProjectionReceipt(command: VirtualExperimentCommandRow): PendingProjectionReceipt | null {
    const receipt = safeJsonParse(command?.resultJson, null)
    if (receipt?.projectionPending !== true || typeof receipt.projectionKey !== 'string'
      || !receipt.projectionKey || typeof receipt.finalProjection !== 'boolean') return null
    if (receipt.receiptKind === 'result' && receipt.platformResult && 'commandResult' in receipt) {
      return receipt as PendingProjectionReceipt
    }
    if (receipt.receiptKind === 'checkpoint' && receipt.checkpoint) return receipt as PendingProjectionReceipt
    return null
  }

  private async acquireCommandLease(sessionId: string, ownerId: string): Promise<Date> {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + COMMAND_LEASE_MS)
    try {
      const updated = await prisma.virtual_experiment_leases.updateMany({
        where: { sessionId, expiresAt: { lt: now } },
        data: { ownerId, expiresAt }
      })
      if (updated.count === 1) return expiresAt
    } catch (error) {
      if (isLeaseDatabaseBusyError(error)) throw new BlackboxDatabaseBusyError(error)
      throw error
    }
    try {
      await prisma.virtual_experiment_leases.create({ data: { sessionId, ownerId, expiresAt } })
      return expiresAt
    } catch (error) {
      if (isPrismaErrorCode(error, 'P2002')) throw new BlackboxSessionBusyError()
      if (isLeaseDatabaseBusyError(error)) throw new BlackboxDatabaseBusyError(error)
      throw error
    }
  }

  private async releaseCommandLease(sessionId: string, ownerId: string) {
    try {
      await prisma.virtual_experiment_leases.deleteMany({ where: { sessionId, ownerId } })
    } catch (error) {
      if (isLeaseDatabaseBusyError(error)) throw new BlackboxDatabaseBusyError(error)
      throw error
    }
  }

  private startLeaseRenewal(sessionId: string, ownerId: string, expiresAt: Date): LeaseContext {
    const context: LeaseContext = {
      sessionId,
      ownerId,
      expiresAt: expiresAt.getTime(),
      renewal: Promise.resolve(),
      failureError: null
    }
    context.timer = setInterval(() => {
      void this.renewLease(context).catch(() => undefined)
    }, COMMAND_LEASE_RENEW_MS)
    context.timer.unref?.()
    this.leaseContexts.set(sessionId, context)
    return context
  }

  private async stopLeaseRenewal(context: LeaseContext) {
    if (context.timer) clearInterval(context.timer)
    try {
      await context.renewal
    } finally {
      if (this.leaseContexts.get(context.sessionId) === context) this.leaseContexts.delete(context.sessionId)
    }
  }

  private async cleanupLease(context: LeaseContext, primaryError: unknown) {
    let cleanupError: unknown
    try {
      await this.stopLeaseRenewal(context)
    } catch (error) {
      cleanupError = error
    }
    try {
      await this.releaseCommandLease(context.sessionId, context.ownerId)
    } catch (error) {
      if (!cleanupError) cleanupError = error
    }
    if (!cleanupError) return
    logger.error('[Blackbox] 执行租约清理失败', {
      sessionId: context.sessionId,
      ownerId: context.ownerId,
      error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
    })
    if (!primaryError) throw cleanupError
  }

  private async renewLease(context: LeaseContext) {
    const renewal = context.renewal.then(async () => {
      if (context.failureError) throw context.failureError
      for (let attempt = 0; ; attempt += 1) {
        const now = new Date()
        if (now.getTime() >= context.expiresAt) {
          context.failureError = new BlackboxLeaseLostError()
          throw context.failureError
        }
        const expiresAt = new Date(now.getTime() + COMMAND_LEASE_MS)
        try {
          const renewed = await prisma.virtual_experiment_leases.updateMany({
            where: { sessionId: context.sessionId, ownerId: context.ownerId, expiresAt: { gt: now } },
            data: { expiresAt }
          })
          if (renewed.count !== 1) {
            context.failureError = new BlackboxLeaseLostError()
            throw context.failureError
          }
          context.expiresAt = expiresAt.getTime()
          return
        } catch (error) {
          if (!isLeaseDatabaseBusyError(error)) throw error
          const delayMs = LEASE_RETRY_DELAYS_MS[attempt]
          const remainingMs = context.expiresAt - Date.now()
          if (delayMs === undefined || remainingMs <= delayMs) {
            context.failureError = new BlackboxDatabaseBusyError(error)
            throw context.failureError
          }
          await new Promise(resolve => setTimeout(resolve, delayMs))
        }
      }
    })
    context.renewal = renewal.catch(error => {
      if (!context.failureError) context.failureError = error
      throw error
    })
    await context.renewal
  }

  private async assertCurrentLease(sessionId: string) {
    const context = this.leaseContexts.get(sessionId)
    if (context) await this.renewLease(context)
  }

  private assertActionAllowed(
    action: LearnerAction,
    latestObservation: LearnerObservation | undefined,
    control: PlatformControlReceipt
  ) {
    const completionCheckpoint = this.currentTaskCompletionCheckpoint(control)
    if (action.type === 'confirm_complete' && completionCheckpoint) return

    if (!latestObservation) {
      if (action.type !== 'chat' && action.type !== 'abandon') {
        throw new BlackboxRunStateError('Blackbox Goal 首轮必须使用 chat 动作', 'BLACKBOX_FIRST_ACTION_INVALID')
      }
      return
    }

    if (!latestObservation.availableActions.includes(action.type)) {
      throw new BlackboxRunStateError(
        `当前 Observation 不允许 ${action.type} 动作`,
        action.type === 'confirm_complete' ? 'BLACKBOX_COMPLETION_NOT_READY' : 'BLACKBOX_ACTION_NOT_ALLOWED'
      )
    }

    if (action.type === 'start_learning') {
      const taskId = action.taskId || control.taskId
      if (!taskId || taskId !== control.taskId || taskId !== latestObservation.visibleTask?.id) {
        throw new BlackboxRunStateError('启动任务与当前 Observation 不一致', 'BLACKBOX_TASK_MISMATCH')
      }
    }

    if (action.type === 'confirm_complete') {
      if (latestObservation.stage !== 'teaching' || !control.taskId || !control.teachingSessionId) {
        throw new BlackboxRunStateError('当前教学任务尚未满足完成条件', 'BLACKBOX_COMPLETION_NOT_READY')
      }
      if (latestObservation.visibleTask?.id && latestObservation.visibleTask.id !== control.taskId) {
        throw new BlackboxRunStateError('完成任务与当前 Observation 不一致', 'BLACKBOX_TASK_MISMATCH')
      }
    }
  }

  /**
   * 延伸课开课（#124 Phase 1）：本课结算后基于同一 task 开一节 extension 课堂。
   * 课堂不结算任务（后端 finalize 只接受 end_only），学到的新概念照常进记忆/画像；
   * wrapup 侧留 extensionObservability，用于后续「延伸学了什么 vs 后续路径」的对照观测。
   */
  private async startExtensionSession(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    control: PlatformControlReceipt
  ): Promise<PlatformInteractionResult> {
    const taskId = control.extensionTaskId
    if (!taskId) throw new BlackboxRunStateError('延伸课缺少源任务', 'BLACKBOX_EXTENSION_TASK_MISSING')
    const extension = await adapter.startExtensionSession(taskId)
    return {
      observation: extension.observation,
      control: {
        ...extension.control,
        taskId,
        learningPathId: control.learningPathId,
        platformStage: 'teaching',
        extensionMode: true,
        extensionPhase: 'active',
        extensionTaskId: taskId,
        extensionSourceSessionId: control.extensionSourceSessionId ?? control.teachingSessionId ?? null,
        extensionTurns: 0,
        taskCompleted: false,
        taskCompletionCheckpoint: null
      },
      diagnostic: { extensionStarted: extension.diagnostic ?? null }
    }
  }

  /**
   * 延伸课收束（#124）：end_only 结算延伸课，刷新路径并把控制面切回「路径选下一任务」。
   * 收束失败也回路径（fail-open）：延伸课是观测段，不能把整条学习路径卡死在这里。
   */
  private async endExtensionSession(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    control: PlatformControlReceipt
  ): Promise<PlatformInteractionResult> {
    let ended: PlatformInteractionResult | null = null
    if (control.teachingSessionId) {
      try {
        ended = await adapter.endTeaching(control.teachingSessionId, control.teachingRevision, 'completed')
      } catch (error) {
        logger.warn('[Blackbox] 延伸课收束失败（继续回路径）', {
          sessionId: session.id,
          teachingSessionId: control.teachingSessionId,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    let pathResult: PlatformInteractionResult | null = null
    if (control.learningPathId) {
      try {
        pathResult = await adapter.getPath(control.learningPathId)
      } catch (error) {
        logger.warn('[Blackbox] 延伸课后刷新路径失败', {
          sessionId: session.id,
          learningPathId: control.learningPathId,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    const observation: LearnerObservation = pathResult?.observation ?? {
      stage: 'completed',
      visibleMessages: [],
      availableActions: []
    }
    return {
      observation,
      control: {
        ...(pathResult?.control || {}),
        extensionMode: false,
        extensionPhase: 'completed',
        taskCompleted: true,
        taskCompletionCheckpoint: null
      },
      diagnostic: { extensionEnded: ended?.diagnostic ?? null, pathRefreshed: pathResult !== null }
    }
  }

  private async completeCurrentTask(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    control: PlatformControlReceipt,
    latestObservation?: LearnerObservation,
    finalizedTeachingResult?: PlatformInteractionResult
  ): Promise<PlatformInteractionResult> {
    const taskId = control.taskId
    const teachingSessionId = control.teachingSessionId
    const learningPathId = control.learningPathId
    if (!taskId || !teachingSessionId || !learningPathId) {
      throw new BlackboxRunStateError('当前教学任务缺少完成所需的平台标识', 'BLACKBOX_COMPLETION_NOT_READY')
    }

    let checkpoint = this.currentTaskCompletionCheckpoint(control)
    let taskResult: PlatformInteractionResult | null = null
    const supportsAtomicFinalize = typeof adapter.finalizeTask === 'function'
    if (checkpoint?.status !== 'task_completed') {
      if (!checkpoint && !supportsAtomicFinalize) {
        // 兼容注入的轻量 adapter（单测替身/旧实现）：保留两步结算。
        // 平台已自动结束（finalizedTeachingResult）时不再重复 endTeaching。
        // 原子结算不需要先 end_only：finalize(complete_task) 会自己关课。
        const ended = finalizedTeachingResult
          || await adapter.endTeaching(teachingSessionId, control.teachingRevision, 'completed')
        checkpoint = {
          taskId,
          teachingSessionId,
          teachingRevision: this.checkpointTeachingRevision(ended.control?.teachingRevision, control.teachingRevision),
          status: 'teaching_finalized',
          updatedAt: new Date().toISOString()
        }
        await this.persistTaskCompletionCheckpointAfterExternal(session.id, state, checkpoint)
      }

      try {
        if (supportsAtomicFinalize) {
          // 真实用户点「完成并结算」走的就是 finalize(complete_task)：
          // 自动关课 → wrapup → 任务结算 → 投影刷新一次完成。
          // 旧实现 end_only + /learning/tasks/:id/complete 两步拼接，会绕过这条链路。
          taskResult = await adapter.finalizeTask(
            teachingSessionId,
            checkpoint?.teachingRevision ?? control.teachingRevision
          )
          if (taskResult.diagnostic?.finalizeGate) {
            // 课堂契约 / 检查点 / 末问门禁：课还没到能结的状态，返回课堂观察让学习者继续回应。
            // 这不是实验失败，也不能继续 confirm_complete（否则会原地打转）。
            const gateCount = Number(control.finalizeGateCount || 0) + 1
            if (gateCount > MAX_FINALIZE_GATE_RETRIES) {
              const message = String(taskResult.observation.lastActionResult?.visibleMessage
                || '课堂多次未达到结算条件')
              return {
                observation: {
                  stage: 'error',
                  visibleMessages: [{ role: 'platform', content: message }],
                  availableActions: [],
                  lastActionResult: { status: 'error', visibleMessage: message }
                },
                control: {
                  ...control,
                  ...taskResult.control,
                  taskCompleted: false,
                  teachingSessionId,
                  terminalReason: 'failed',
                  terminalCode: 'BLACKBOX_FINALIZATION_BLOCKED',
                  terminalDetail: `课堂连续 ${gateCount} 次未达到结算条件：${message}`.slice(0, 500)
                },
                diagnostic: {
                  finalizeGate: taskResult.diagnostic.finalizeGate,
                  finalizeGateCount: gateCount,
                  finalizeGateMessage: message
                }
              }
            }
            return {
              ...taskResult,
              control: {
                ...control,
                ...taskResult.control,
                taskCompleted: false,
                finalizeGateCount: gateCount,
                // 清掉待重试检查点：门禁要求先回应课堂，不能让 autoStep 立刻再 confirm_complete
                taskCompletionCheckpoint: null
              }
            }
          }
        } else {
          taskResult = await adapter.completeTask(taskId, teachingSessionId, checkpoint?.teachingRevision)
        }
      } catch (error: unknown) {
        const previousRevision = checkpoint?.teachingRevision ?? control.teachingRevision
        checkpoint = {
          taskId,
          teachingSessionId,
          teachingRevision: this.checkpointTeachingRevision(previousRevision, control.teachingRevision),
          status: 'teaching_finalized',
          updatedAt: new Date().toISOString(),
          lastError: String(asErrorLike(error).message || '任务完成同步失败').slice(0, 1000)
        }
        await this.persistTaskCompletionCheckpointAfterExternal(session.id, state, checkpoint)
        return this.taskCompletionRetryResult(control, checkpoint, latestObservation, taskResult, error)
      }

      // 课后评价页（真实学生结算后看到的反馈页）：读一次，确认页面数据可读并留证。
      // best-effort：评价读失败不影响任务已完成的事实。
      if (taskResult && typeof adapter.getLatestTaskEvaluation === 'function') {
        try {
          const evaluation = await adapter.getLatestTaskEvaluation(taskId)
          taskResult = {
            ...taskResult,
            diagnostic: {
              ...(taskResult.diagnostic || {}),
              postClassEvaluation: this.compactTaskEvaluation(evaluation)
            }
          }
        } catch (evaluationError: unknown) {
          logger.warn('[Blackbox] 课后评价读取失败（任务已完成，不阻断）', {
            sessionId: session.id,
            taskId,
            error: asErrorLike(evaluationError).message || String(evaluationError)
          })
        }
      }

      // 任务真正结算后：虚拟学习者记忆回写（画像概念 + 成果物登记），best-effort。
      // 放在结算 try 之外：记忆回写失败不能把「平台已完成结算」误记成待重试。
      try {
        await this.persistLearnerMemoryAfterTask(session, taskId, teachingSessionId, state)
      } catch (memoryError: unknown) {
        logger.warn('[Blackbox] 任务结算后记忆回写失败（不阻断完成主链）', {
          sessionId: session.id,
          taskId,
          error: asErrorLike(memoryError).message || String(memoryError)
        })
      }

      checkpoint = {
        taskId,
        teachingSessionId,
        teachingRevision: this.checkpointTeachingRevision(
          taskResult.control?.teachingRevision,
          checkpoint?.teachingRevision ?? control.teachingRevision
        ),
        status: 'task_completed',
        updatedAt: new Date().toISOString()
      }
      // 注意：检查点落库失败必须向上抛（BlackboxReconciliationPendingError），
      // 不能被上面的结算 catch 吞成「可重试结果」——否则命令回执会丢对账信号。
      await this.persistTaskCompletionCheckpointAfterExternal(session.id, state, checkpoint)
    }

    // 回学习台（真实用户每节课后的动作）：与路径刷新并行读取，失败不阻断路径推进。
    const homePromise = typeof adapter.getFlowHome === 'function'
      ? adapter.getFlowHome().catch((error: unknown) => this.degradedFlowHome(
          `/flow-home:${String(asErrorLike(error).message || error).slice(0, 200)}`
        ))
      : Promise.resolve(this.degradedFlowHome('adapter-missing-flow-home'))
    let pathResult: PlatformInteractionResult
    try {
      pathResult = await adapter.getPath(learningPathId)
    } catch (error: unknown) {
      await homePromise
      return this.taskCompletionRetryResult(
        control,
        checkpoint,
        latestObservation,
        taskResult,
        error,
        true
      )
    }
    const home = await homePromise
    const flowHome = this.compactFlowHome(home)

    // 当前路径全部完成且学习台上还有另一条可学路径：像真实用户一样回看板后切过去。
    // 切换次数有上限：历史遗留路径不应把一场实验拖成长跑。
    const switchCount = Number(control.flowPathSwitchCount || 0)
    if (pathResult.control.runCompleted === true
      && switchCount < MAX_FLOW_PATH_SWITCHES
      && home?.nextTask
      && home.nextTask.pathId !== learningPathId) {
      try {
        const switched = await adapter.getPath(home.nextTask.pathId)
        if (switched.observation.stage === 'path'
          && switched.observation.availableActions.includes('start_learning')) {
          return {
            ...switched,
            control: {
              ...switched.control,
              // 跨路径后会话级计数改用账号总量（学习台口径），否则会回落到新路径的 0/N
              ...(home.stats?.completedTasks != null ? { completedTasks: home.stats.completedTasks } : {}),
              ...(home.stats?.totalTasks != null ? { totalTasks: home.stats.totalTasks } : {}),
              previousPathId: learningPathId,
              pathCompleted: true,
              flowPathSwitchCount: switchCount + 1,
              // 新路径重新给一份生成重试预算
              pathRetryCount: 0,
              pathRetryType: null,
              taskCompleted: true,
              taskCompletionCheckpoint: null,
              runCompleted: false,
              terminalReason: undefined
            } as PlatformControlReceipt,
            diagnostic: {
              ...(switched.diagnostic || {}),
              completedTask: taskResult?.diagnostic || null,
              resetLearningPrivateState: true,
              flowHome,
              flowSwitch: {
                fromPathId: learningPathId,
                toPathId: home.nextTask.pathId,
                nextTaskId: switched.observation.visibleTask?.id || home.nextTask.id,
                reason: 'path-completed-returned-to-dashboard'
              }
            }
          }
        }
      } catch (error: unknown) {
        flowHome.errors.push({
          endpoint: `/learning/paths/${home.nextTask.pathId}`,
          message: String(asErrorLike(error).message || error).slice(0, 300)
        })
      }
    }

    return this.completedTaskPathResult(pathResult, taskResult, null, checkpoint, flowHome)
  }

  /** 学习台快照读取失败时的降级结构（不阻断完课主链） */
  private degradedFlowHome(message: string): FlowHomeSnapshot {
    return {
      capturedAt: new Date().toISOString(),
      primaryPathId: null,
      nextTask: null,
      stats: null,
      paths: [],
      recentSessions: [],
      learningState: null,
      review: null,
      achievements: null,
      guidance: null,
      errors: [{ endpoint: 'flow-home', message }]
    }
  }

  /** 课后评价页摘要（只留反馈正文与关键读数，不落整页原始载荷） */
  private compactTaskEvaluation(evaluation: Record<string, any> | null): Record<string, unknown> | null {
    if (!evaluation) return null
    const wrapup = (evaluation.wrapup || {}) as Record<string, any>
    const summary = (wrapup.summary || {}) as Record<string, any>
    const points = Array.isArray(evaluation.knowledgePoints) ? evaluation.knowledgePoints : []
    return {
      available: true,
      sessionId: evaluation.sessionId ?? null,
      duration: this.numberOrNull(evaluation.duration),
      messageCount: this.numberOrNull(evaluation.messageCount),
      knowledgePoints: points.slice(0, 10).map((item: Record<string, any>) => ({
        name: typeof item?.name === 'string' ? item.name : null,
        status: typeof item?.status === 'string' ? item.status : null,
        progress: this.numberOrNull(item?.progress),
      })),
      feedback: {
        topicSummary: this.timelineText(summary.topicSummary, 400),
        learningEvaluation: this.timelineText(summary.learningEvaluation, 400),
        practiceAdvice: this.timelineText(summary.practiceAdvice, 400),
        knowledgeSummary: this.timelineText(summary.knowledgeSummary, 400),
      },
      advisoryPresent: !!evaluation.advisory,
    }
  }

  private numberOrNull(value: unknown): number | null {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }

  /** 落库/裁判用的学习台快照（去掉逐任务明细，只留选课所需摘要） */
  private compactFlowHome(home: FlowHomeSnapshot): Record<string, unknown> & {
    errors: Array<{ endpoint: string; message: string }>
  } {
    return {
      capturedAt: home.capturedAt,
      primaryPathId: home.primaryPathId,
      nextTask: home.nextTask,
      stats: home.stats,
      paths: home.paths.map(({ tasks, ...rest }) => ({ ...rest, taskCount: tasks.length })),
      recentSessions: home.recentSessions.slice(0, 3),
      learningState: home.learningState,
      review: home.review,
      achievements: home.achievements,
      guidance: home.guidance,
      errors: home.errors,
    }
  }

  private currentTaskCompletionCheckpoint(control: PlatformControlReceipt): TaskCompletionCheckpoint | null {
    const checkpoint = control.taskCompletionCheckpoint
    if (!checkpoint || typeof checkpoint !== 'object') return null
    if (checkpoint.taskId !== control.taskId || checkpoint.teachingSessionId !== control.teachingSessionId) return null
    if (!['teaching_finalized', 'task_completed'].includes(checkpoint.status)) return null
    return checkpoint
  }

  private checkpointTeachingRevision(primary: unknown, fallback: unknown): number | null {
    if (Number.isInteger(primary) && Number(primary) >= 0) return Number(primary)
    if (Number.isInteger(fallback) && Number(fallback) >= 0) return Number(fallback)
    return null
  }

  /**
   * 黑盒任务结算后的记忆回写：
   * - 从 teaching session 的 knowledgeState（课堂知识看板）回写画像概念
   * - 登记「做完的事」（成果物，含验收标准 / 课堂掌握概念）
   * best-effort：失败不阻断任务完成主流程。
   */
  private async persistLearnerMemoryAfterTask(
    session: VirtualSessionRow,
    taskId: string,
    teachingSessionId: string,
    state: StageResults
  ): Promise<void> {
    try {
      const [teaching, task] = await Promise.all([
        prisma.teaching_sessions.findUnique({ where: { id: teachingSessionId } }).catch(() => null),
        prisma.subtasks.findUnique({ where: { id: taskId } }).catch(() => null),
      ]);
      const knowledgePoints: LessonKnowledgePoint[] = Array.isArray(teaching?.knowledgeState)
        ? (teaching.knowledgeState as LessonKnowledgePoint[]).filter(
            (kp) => kp && typeof kp.name === 'string' && kp.name.trim()
          )
        : [];
      // 内部提炼：从私有状态轨迹（模拟器自己的收束轮自述）提取，而非抄老师侧看板
      const trace = Array.isArray(state.blackbox?.learnerPrivateStateTrace)
        ? state.blackbox.learnerPrivateStateTrace
        : null;
      const selfState = extractSelfStateFromTrace(trace, taskId);
      // 记忆提炼 skill（LLM 主路径，失败走确定性 fallback）
      const curated = await this.runMemoryCurator(session, state, teachingSessionId, task, trace);
      // P1-2：mastery 取 curator confidence（不再写死 0.85）；taskDone 尊重学习者原话
      const effectiveSelfState: SelfReportedLearnerState | null = curated
        ? deriveCuratedSelfState(selfState, {
            mastered: curated.masteredConcepts,
            struggle: curated.struggleConcepts,
            fallbackConcept: task?.linkedConcept || null,
          })
        : selfState;
      await writeProfileConceptsAfterLesson(session.userId, knowledgePoints, {
        source: 'blackbox',
        selfState: effectiveSelfState,
        curatedConcepts: curated
          ? { mastered: curated.masteredConcepts, struggling: curated.struggleConcepts.map((s) => s.name), transferEvidence: curated.transferEvidence }
          : null,
      });
      await recordCompletedArtifact({
        userId: session.userId,
        taskId,
        taskTitle: task?.title || '当前任务',
        artifactType: task?.taskType || null,
        deliverable: task?.acceptanceCriteria || null,
        knowledgePoints,
        selfState: effectiveSelfState,
        milestoneTitle: (task as any)?.milestones?.title || null,
        memoryDelta: curated?.memoryDelta || null,
        memoryCurated: curated ? {
          // P2-32：evidence/confidence/severity 随名单落库（不再只留 name）
          mastered: curated.masteredConcepts,
          struggling: curated.struggleConcepts,
          selfCalibration: curated.selfCalibration,
          selfCalibrationBias: curated.selfCalibrationBias,
        } : undefined,
      });
    } catch (error) {
      logger.warn('[Blackbox] 虚拟学习者记忆回写失败（不影响任务完成）', {
        sessionId: session.id,
        taskId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 调用记忆提炼 skill（LLM 主路径；失败返回 null，由确定性 fallback 兜底）。
   * 输入：画像 + 本课回合压缩序列 + 当前任务 + 旧记忆。
   */
  private async runMemoryCurator(
    session: VirtualSessionRow,
    state: StageResults,
    teachingSessionId: string,
    task: { title: string; linkedConcept?: string | null; acceptanceCriteria?: string | null } | null,
    trace: Array<Record<string, any>> | null
  ): Promise<{
    masteredConcepts: Array<{ name: string; evidence: string; confidence: number }>;
    struggleConcepts: Array<{ name: string; blocker: string; severity: string }>;
    selfCalibration: string;
    selfCalibrationBias: 'accurate' | 'overestimate' | 'underestimate' | 'unknown';
    memoryDelta: string;
    transferEvidence: import('../skills/simulation-memory-curate').TransferEvidence[];
  } | null> {
    try {
      const profile = await prisma.virtual_learner_profiles.findUnique({ where: { id: session.virtualProfileId } });
      if (!profile) return null;
      const persona = {
        ...safeJsonParse<Record<string, unknown>>(profile.profile, {}),
        learningGoal: profile.learningGoal,
      };
      // 从私有轨迹构建回合压缩序列（只取 teaching 阶段）
      const teachingEntries = (trace || []).filter((entry) => entry?.stage === 'teaching');
      // P2-32：turn 用轨迹里的**绝对序号**（sequence），slice 窗口内序号落库会误导回溯
      const absoluteStart = Math.max(0, teachingEntries.length - 24);
      const turnSequence = teachingEntries
        .slice(-24)
        .map((entry, index) => {
          const s = (entry?.state && typeof entry.state === 'object' ? entry.state : {}) as Record<string, any>;
          const f = (s.learnerFeedback && typeof s.learnerFeedback === 'object' ? s.learnerFeedback : {}) as Record<string, any>;
          const absoluteTurn = Number.isFinite(Number(entry?.sequence))
            ? Number(entry.sequence)
            : absoluteStart + index + 1;
          return {
            turn: absoluteTurn,
            reply: typeof s.reply === 'string' ? s.reply : '',
            emotion: typeof s.emotion === 'string' ? s.emotion : null,
            learnerState: {
              phaseFocus: typeof s.phaseFocus === 'string' ? s.phaseFocus : undefined,
              conceptualMastery: typeof s.conceptualMastery === 'number' ? s.conceptualMastery : undefined,
              taskUnderstanding: typeof s.taskUnderstanding === 'number' ? s.taskUnderstanding : undefined,
              wantsHint: typeof s.wantsHint === 'boolean' ? s.wantsHint : undefined,
            },
            learnerFeedback: {
              selfReportedTaskDone: typeof f.selfReportedTaskDone === 'boolean' ? f.selfReportedTaskDone : undefined,
              confidence: typeof f.confidence === 'number' ? f.confidence : undefined,
              wantsMoreHelp: typeof f.wantsMoreHelp === 'boolean' ? f.wantsMoreHelp : undefined,
              remainingBlockers: Array.isArray(f.remainingBlockers) ? f.remainingBlockers : undefined,
            },
          };
        });
      // 若轨迹无 teaching 回合（异常），回退 teaching session 消息
      // （buildFallbackTurnSequence 是 async——必须 await，否则传下去的是 Promise 而非数组，
      //  projectSimulatorPayload 的 Array.isArray 守卫会把它当空序列，回退路径静默失效）
      const effectiveTurns = turnSequence.length > 0
        ? turnSequence
        : await this.buildFallbackTurnSequence(teachingSessionId);
      const existing = await buildLearnerMemorySnapshot(session.userId, { limit: 30 }).catch(() => null);
      const result = await executeSkill(virtualLearnerMemoryCuratorDefinition, {
        persona,
        turnSequence: effectiveTurns,
        currentTask: {
          title: task?.title || null,
          linkedConcept: task?.linkedConcept || null,
          acceptanceCriteria: task?.acceptanceCriteria || null,
        },
        existingKnown: existing?.mastered.map((m) => m.name) || [],
        existingStruggle: existing?.struggling.map((m) => m.name) || [],
      });
      // P1-1：executeSkill 已解包（skills/index.ts:296-301 return result.output），
      // 返回值就是 output 本身——不能再检查 result.success（恒 undefined → 恒 return null）。
      const output = result as any;
      if (!output || typeof output !== 'object') return null;
      return {
        masteredConcepts: Array.isArray(output.masteredConcepts) ? output.masteredConcepts : [],
        struggleConcepts: Array.isArray(output.struggleConcepts) ? output.struggleConcepts : [],
        transferEvidence: Array.isArray(output.transferEvidence) ? output.transferEvidence : [],
        selfCalibration: typeof output.selfCalibration === 'string' ? output.selfCalibration : '',
        selfCalibrationBias: output.selfCalibrationBias === 'accurate'
          || output.selfCalibrationBias === 'overestimate'
          || output.selfCalibrationBias === 'underestimate'
          || output.selfCalibrationBias === 'unknown'
          ? output.selfCalibrationBias
          : 'unknown',
        memoryDelta: typeof output.memoryDelta === 'string' ? output.memoryDelta : '',
      };
    } catch (error) {
      logger.warn('[Blackbox] 记忆提炼 skill 调用失败，走确定性 fallback', {
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** 回退：从 teaching session 消息构建回合序列（轨迹缺失时） */
  private async buildFallbackTurnSequence(teachingSessionId: string): Promise<Array<Record<string, any>>> {
    try {
      const teaching = await prisma.teaching_sessions.findUnique({ where: { id: teachingSessionId } });
      const raw = teaching?.messages ?? null;
      const messages = typeof raw === 'string'
        ? safeJsonParse<any[]>(raw, [])
        : Array.isArray(raw)
          ? raw
          : [];
      // P2-32：与主路径同口径，turn 用 messages 里的绝对序号（不是 slice 窗口内序号）。
      // 只取学习者自己的发言：把 assistant/teacher 消息当 reply 送进提炼器，等于用老师的嘴
      // 给学习者做自评，curator 会从教师讲解里"提炼"出虚假掌握证据（独立评审 P2）。
      const learnerMessages = messages.filter((m: any) => m?.role === 'user' || m?.role === 'learner');
      const fallbackWindow = learnerMessages.slice(-24);
      const fallbackOffset = Math.max(0, learnerMessages.length - fallbackWindow.length);
      return fallbackWindow.map((m: any, index: number) => ({
        turn: fallbackOffset + index + 1,
        reply: typeof m.content === 'string' ? m.content : '',
        emotion: null,
        learnerState: undefined,
        learnerFeedback: undefined,
        role: 'learner',
      }));
    } catch {
      return [];
    }
  }

  /**
   * 组装学习者记忆快照（knowledgeSnapshot 用）：
   * - 画像 knownConcepts（历次课后沉淀的已掌握概念）
   * - memory_traces 到期复习点（旧知唤醒：记得学过、但快忘了）
   * - 画像 struggleConcepts（仍在学/易混淆）
   * - 最近完成事项（成果物标题）
   * 当前任务概念固定附加在首位（保持「当前在看什么」）。
   */
  /**
   * 学习者页面可见的本节知识看板：只放当前任务锚点。
   * 画像长期记忆（mastered/dueReview/struggling）走 learnerMemory；混进看板会让
   * 模拟器自评过度贴合教师后台判定（2026-11-21 黑盒边界审计）。
   */
  private buildLearnerKnowledgeSnapshot(
    visibleTask: LearnerObservation['visibleTask'] | undefined
  ): Array<{ name: string; status: string; progress: number }> {
    const currentName = visibleTask?.linkedConcept || visibleTask?.title || null;
    return currentName ? [{ name: String(currentName), status: 'learning', progress: 40 }] : [];
  }

  /**
   * 组装学习者记忆（learnerMemory 用，供模拟器自然引用）：
   * 已掌握 / 到期复习 / 易混淆 + 最近完成事项（成果物标题）。
   */
  private async buildLearnerMemoryForSimulator(
    userId: string
  ): Promise<{
    mastered: string[];
    dueReview: string[];
    struggling: string[];
    recentCompleted: string[];
  } | null> {
    const memory = await buildLearnerMemorySnapshot(userId, { limit: 8 }).catch(() => null);
    if (!memory) return null;
    return {
      mastered: memory.mastered.map((item) => item.name),
      dueReview: memory.dueReview.map((item) => item.name),
      struggling: memory.struggling.map((item) => item.name),
      recentCompleted: memory.recentTaskTitles,
    };
  }

  /**
   * Q4：组装 learnerMemory + 到期旧知的概率化提取提示（确定性，可回放）。
   * 只读、不改状态；按 (会话, stepIndex, 概念) 派生随机流。
   */
  private async buildLearnerMemoryContextForSimulator(
    userId: string,
    sessionId: string,
    stepIndex: number
  ): Promise<{ learnerMemory: { mastered: string[]; dueReview: string[]; struggling: string[]; recentCompleted: string[] } | null; memoryRecall: MemoryRecallHint[] }> {
    const memory = await buildLearnerMemorySnapshot(userId, { limit: 8 }).catch(() => null);
    if (!memory) return { learnerMemory: null, memoryRecall: [] };
    return {
      learnerMemory: {
        mastered: memory.mastered.map((item) => item.name),
        dueReview: memory.dueReview.map((item) => item.name),
        struggling: memory.struggling.map((item) => item.name),
        recentCompleted: memory.recentTaskTitles,
      },
      memoryRecall: buildMemoryRecallHints({
        memory,
        experimentRunSeed: sessionId,
        virtualLearnerId: userId,
        sessionId,
        stepIndex: Number.isFinite(stepIndex) ? stepIndex : 0,
      }),
    };
  }

  private async persistTaskCompletionCheckpoint(
    sessionId: string,
    state: StageResults,
    checkpoint: TaskCompletionCheckpoint,
    projectionKey?: string
  ) {    const fresh = await this.getSession(sessionId)
    this.assertMutableSession(fresh)
    const latestState = parseStageResults(fresh.stageResults, state)
    const projectedCommandIds = Array.isArray(latestState.blackbox?.projectedCommandIds)
      ? latestState.blackbox.projectedCommandIds : []
    if (projectionKey && projectedCommandIds.includes(projectionKey)) return
    const control = {
      ...(latestState.blackbox?.control || {}),
      taskCompletionCheckpoint: checkpoint
    }
    if (control.terminalReason === 'completed' && control.runCompleted !== true) delete control.terminalReason
    const nextState = {
      ...latestState,
      blackbox: {
        ...(latestState.blackbox || {}),
        control,
        ...(projectionKey
          ? { projectedCommandIds: [...projectedCommandIds, projectionKey].slice(-200) }
          : {})
      }
    }
    await this.assertCurrentLease(sessionId)
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: { stageResults: JSON.stringify(nextState), updatedAt: new Date() }
    })
  }

  private async persistTaskCompletionCheckpointAfterExternal(
    sessionId: string,
    state: StageResults,
    checkpoint: TaskCompletionCheckpoint
  ) {
    try {
      const receipt = await this.journalCheckpointReceipt(sessionId, checkpoint)
      await this.persistTaskCompletionCheckpoint(sessionId, state, checkpoint, receipt?.projectionKey)
    } catch (error: unknown) {
      if (error instanceof BlackboxReconciliationPendingError) throw error
      if (error instanceof BlackboxLeaseLostError || error instanceof BlackboxDatabaseBusyError) throw error
      throw this.reconciliationPendingError(error)
    }
  }

  private taskCompletionRetryResult(
    control: PlatformControlReceipt,
    checkpoint: TaskCompletionCheckpoint,
    latestObservation: LearnerObservation | undefined,
    teachingEndResult: PlatformInteractionResult | null,
    error: unknown,
    taskCompleted = false
  ): PlatformInteractionResult {
    const errorMessage = String(asErrorLike(error).message || '任务完成同步失败').slice(0, 300)
    const visibleMessage = taskCompleted
      ? `任务已完成，但学习路径刷新失败：${errorMessage}。请重试刷新学习路径。`
      : `课堂已结束，但任务完成同步失败：${errorMessage}。请重试完成任务。`
    return {
      observation: {
        stage: 'teaching',
        visibleMessages: [
          ...(teachingEndResult?.observation?.visibleMessages || []),
          { role: 'platform', content: visibleMessage }
        ],
        visibleTask: latestObservation?.visibleTask,
        availableActions: ['confirm_complete', 'abandon'],
        lastActionResult: { status: 'error', visibleMessage }
      },
      control: {
        learningPathId: control.learningPathId,
        teachingSessionId: checkpoint.teachingSessionId,
        teachingRevision: checkpoint.teachingRevision,
        taskId: checkpoint.taskId,
        taskCompleted,
        platformStage: taskCompleted ? 'path-refresh-pending' : 'task-completion-pending',
        taskCompletionCheckpoint: checkpoint
      },
      diagnostic: {
        teachingEnd: teachingEndResult?.diagnostic || null,
        completedTask: {
          status: taskCompleted ? 'completed_path_refresh_pending' : 'pending_retry',
          error: {
            name: String(asErrorLike(error).name || 'Error'),
            message: errorMessage,
            status: typeof asErrorLike(error).status === 'number' ? asErrorLike(error).status : null
          }
        }
      }
    }
  }

  /**
   * 路径生成失败后的自动重试（与真人「重试 / 补跑阶段设计」按钮同端点）。
   * 返回一条**非错误**的路径观察：会话保持 running，下一轮 autoStep 继续轮询生成状态。
   */
  private async retryPathGeneration(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    observed: PlatformInteractionResult,
    attempt: number,
    retryType: string | null
  ): Promise<PlatformInteractionResult> {
    const pathId = observed.control.learningPathId || observed.observation.visiblePath?.id
    if (!pathId) {
      throw new BlackboxRunStateError('缺少学习路径，无法重试生成', 'BLACKBOX_PATH_NOT_AVAILABLE')
    }
    const { message } = await adapter.retryPath(pathId, retryType)
    logger.info('[Blackbox] 路径生成失败，自动重试（与真人页面同端点）', {
      sessionId: session.id,
      pathId,
      retryType,
      attempt
    })
    return this.projectPlatformResult(session, state, {
      observation: {
        ...observed.observation,
        lastActionResult: { status: 'success', visibleMessage: message || '已提交重新生成' }
      },
      control: {
        ...observed.control,
        platformStage: 'path',
        runCompleted: false,
        terminalReason: undefined,
        pathRetryCount: attempt,
        pathRetryType: retryType
      },
      diagnostic: {
        ...(observed.diagnostic || {}),
        pathRetry: { attempt, retryType, message }
      }
    })
  }

  private completedTaskPathResult(
    pathResult: PlatformInteractionResult,
    taskResult: PlatformInteractionResult | null,
    teachingEndResult: PlatformInteractionResult | null,
    checkpoint: TaskCompletionCheckpoint,
    flowHome?: Record<string, unknown>
  ): PlatformInteractionResult {
    return {
      ...pathResult,
      control: { ...pathResult.control, taskCompleted: true, taskCompletionCheckpoint: checkpoint },
      diagnostic: {
        ...(pathResult.diagnostic || {}),
        completedTask: taskResult?.diagnostic || null,
        teachingEnd: teachingEndResult?.diagnostic || null,
        ...(flowHome ? { flowHome } : {}),
        resetLearningPrivateState: pathResult.control.runCompleted !== true
      }
    }
  }

  private async executeWithFailurePersistence<T>(sessionId: string, code: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error: unknown) {
      if (!(error instanceof BlackboxRunStateError)
        && !(error instanceof VirtualSessionModeError)
        && !(error instanceof BlackboxReconciliationPendingError)
        && !(error instanceof BlackboxLeaseLostError)
        && !(error instanceof BlackboxDatabaseBusyError)
        && !(error instanceof BlackboxSessionBusyError)) {
        if (this.isRecoverableExecutionFailure(error)) {
          // 可恢复瞬时失败（LLM 超时/上游 5xx/结构非法等）：不终局化整场实验，
          // 命令已由 runCommand 标记 failed + retryable，前端可用相同 Idempotency-Key 续跑。
          // 平台副作用未发生（这类错误发生在平台调用或模拟器生成阶段），重放是安全的。
          logger.warn('[Blackbox] 可恢复瞬时失败，实验保持 running，可用相同 Idempotency-Key 重试', {
            sessionId,
            code,
            error: error instanceof Error ? error.message : String(error)
          })
        } else {
          await this.persistUnexpectedFailure(sessionId, code, error)
        }
      }
      throw error
    }
  }

  private async persistUnexpectedFailure(sessionId: string, code: string, error: unknown) {
    try {
      const session = await this.getSession(sessionId)
      if (TERMINAL_SESSION_STATUSES.has(session.status)) return
      const state = parseStageResults(session.stageResults)
      assertBlackboxSessionMode(state)
      const message = String(asErrorLike(error).message || '黑盒实验执行失败').slice(0, 1000)
      await this.persist(session, state, {
        observation: {
          stage: 'error',
          visibleMessages: [],
          availableActions: [],
          lastActionResult: { status: 'error', visibleMessage: message }
        },
        control: {
          platformStage: state.blackbox?.control?.platformStage || session.currentStage,
          terminalReason: 'failed',
          terminalCode: code,
          terminalDetail: message
        },
        diagnostic: {
          error: {
            name: String(asErrorLike(error).name || 'Error'),
            message,
            status: typeof asErrorLike(error).status === 'number' ? asErrorLike(error).status : null
          }
        }
      })
    } catch {
      // 保留原始异常，失败记录不能掩盖调用方真正收到的错误。
    }
  }

  private visibleHistory(state: StageResults): VisibleMessage[] {
    return (state.blackbox?.publicTrace || []).flatMap((entry) => entry?.observation?.visibleMessages || [])
  }

  /**
   * 当前这一课的学习者可见历史：从最近一次进入 teaching 的观测开始。
   * publicTrace 是整个实验的累积轨迹（含 Goal/Path/上一课），直接喂给模拟器会让
   * 学习者"记得"前几节课和 Goal 对话原文，且上下文无界增长（独立评审 P1）。
   */
  private visibleLessonHistory(state: StageResults): VisibleMessage[] {
    const trace = state.blackbox?.publicTrace || []
    let startIdx = 0
    for (let i = trace.length - 1; i >= 0; i -= 1) {
      const stage = trace[i]?.observation?.stage
      const prevStage = i > 0 ? trace[i - 1]?.observation?.stage : null
      if (stage === 'teaching' && prevStage !== 'teaching') {
        startIdx = i
        break
      }
    }
    return trace.slice(startIdx).flatMap((entry) => entry?.observation?.visibleMessages || [])
  }

  private latestRefereeReport(state: StageResults) {
    const reports = Array.isArray(state.blackbox?.refereeReports) ? state.blackbox.refereeReports : []
    const latestId = state.blackbox?.latestRefereeReportId
    return reports.find((item) => item.id === latestId) || reports[reports.length - 1] || null
  }

  private latestActorAuditReport(state: StageResults) {
    const reports = Array.isArray(state.blackbox?.actorAuditReports) ? state.blackbox.actorAuditReports : []
    const latestId = state.blackbox?.latestActorAuditReportId
    return reports.find((item) => item.id === latestId) || reports[reports.length - 1] || null
  }

  private teachingSessionIds(state: StageResults): string[] {
    const ids = new Set<string>()
    const trace = Array.isArray(state.blackbox?.publicTrace) ? state.blackbox.publicTrace : []
    for (const entry of trace) {
      const sessionId = entry?.control?.teachingSessionId
      if (typeof sessionId === 'string' && sessionId.trim()) ids.add(sessionId.trim())
    }
    const currentSessionId = state.blackbox?.control?.teachingSessionId
    if (typeof currentSessionId === 'string' && currentSessionId.trim()) ids.add(currentSessionId.trim())
    return [...ids]
  }

  private async assertSyntheticUserBinding(session: VirtualSessionRow) {
    const profile = await prisma.virtual_learner_profiles.findUnique({
      where: { id: session.virtualProfileId },
      select: { userId: true }
    })
    if (!profile) {
      throw new BlackboxRunStateError('虚拟学习者画像不存在', 'BLACKBOX_PROFILE_NOT_FOUND', 404)
    }
    if (profile.userId !== session.userId) {
      throw new BlackboxRunStateError('虚拟会话与合成用户绑定不一致', 'BLACKBOX_SYNTHETIC_USER_MISMATCH')
    }
  }

  private displayPlatformMetrics(metrics: { lss: number; ktl: number; lf: number; lsb: number }) {
    return {
      lss: Number((metrics.lss * 10).toFixed(2)),
      ktl: Number((metrics.ktl * 10).toFixed(2)),
      lf: Number((metrics.lf * 10).toFixed(2)),
      lsb: Number((metrics.lsb * 10).toFixed(2))
    }
  }

  private actorStateTimeline(state: StageResults) {
    const trace = Array.isArray(state.blackbox?.learnerPrivateStateTrace)
      ? state.blackbox.learnerPrivateStateTrace.slice(-120) : []
    return trace.map((entry: LearnerPrivateStateTraceEntry, index: number) => {
      const stage = entry?.stage === 'teaching' ? 'teaching' : 'goal'
      const actorState = (entry?.state && typeof entry.state === 'object' ? entry.state : {}) as Record<string, unknown>
      const feedback = (actorState.learnerFeedback && typeof actorState.learnerFeedback === 'object'
        ? actorState.learnerFeedback : {}) as Record<string, unknown>
      const metricKeys = stage === 'goal'
        ? ['feltUnderstood', 'problemClarity', 'proposalFit', 'taskRelevance', 'executionConcern', 'goalReadiness']
        : ['taskUnderstanding', 'conceptualMastery', 'proceduralMastery', 'misconceptionRisk', 'helpSeekingReadiness', 'cognitiveLoad']
      const feedbackKeys = stage === 'teaching' ? ['satisfaction', 'confidence'] : []
      const metrics = Object.fromEntries([
        ...metricKeys.map((key) => [key, this.displayActorMetric(actorState[key])]),
        ...feedbackKeys.map((key) => [key, this.displayActorMetric(feedback[key])])
      ].filter(([, value]) => value !== null))
      const flagKeys = stage === 'goal'
        ? ['willingToTry', 'readyToProceed', 'wantsClarification', 'readyToAdvance']
        : ['wantsHint', 'wantsWorkedExample', 'readyForNextTask']
      const feedbackFlagKeys = stage === 'teaching'
        ? ['selfReportedTaskDone', 'wantsMoreHelp', 'stopAsking'] : []
      const flags = Object.fromEntries([
        ...flagKeys.map((key) => [key, actorState[key]]),
        ...feedbackFlagKeys.map((key) => [key, feedback[key]])
      ].filter(([, value]) => typeof value === 'boolean'))
      const blockers = stage === 'goal'
        ? actorState.remainingUnknowns
        : Array.isArray(feedback.remainingBlockers) && feedback.remainingBlockers.length
          ? feedback.remainingBlockers : actorState.remainingBlockers
      const visibleSignal = this.timelineText(entry?.visibleSignal || deepValue(actorState, ['debug', 'visibleSignal']), 240)

      return {
        sequence: Number.isInteger(entry?.sequence) ? entry.sequence : index,
        stage,
        taskId: typeof entry?.taskId === 'string' ? entry.taskId : null,
        phaseFocus: this.timelineText(actorState.phaseFocus, 64),
        emotion: this.timelineText(entry?.emotion || actorState.emotion, 64),
        degraded: entry?.degraded === true || actorState.degraded === true || visibleSignal === 'fallback',
        transition: this.timelineText(entry?.transition, 64),
        stateChangeReason: this.timelineText(entry?.stateChangeReason || deepValue(actorState, ['debug', 'stateChangeReason']), 320),
        visibleSignal,
        metrics,
        flags,
        blockers: Array.isArray(blockers)
          ? blockers.map((item: unknown) => this.timelineText(item, 240)).filter(Boolean).slice(0, 5) : [],
        generatedAt: this.timelineText(entry?.generatedAt, 64)
      }
    })
  }

  private displayActorMetric(value: unknown): number | null {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
    const numeric = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(numeric)) return null
    return Number((Math.max(0, Math.min(1, numeric)) * 100).toFixed(2))
  }

  private timelineText(value: unknown, limit: number): string | null {
    if (typeof value !== 'string') return null
    const normalized = value.trim()
    return normalized ? normalized.slice(0, limit) : null
  }

  private async buildRefereeInput(session: VirtualSessionRow, state: StageResults): Promise<VirtualLearnerRefereeInput> {
    const { publicTrace, summary } = this.buildSharedAuditTrace(session, state)
    const rawReferee = Array.isArray(state.blackbox?.refereeTrace) ? state.blackbox.refereeTrace : []
    const refereeTrace = this.compactTrace(rawReferee, 120).map((entry: BlackboxRefereeTraceEntry) => ({
      timestamp: String(entry?.timestamp || ''),
      traceId: typeof entry?.traceId === 'string' ? entry.traceId : null,
      diagnostic: this.sanitizeDiagnostic(entry?.diagnostic)
    })) as BlackboxRefereeTraceEntry[]
    const control = state.blackbox?.control && typeof state.blackbox.control === 'object' ? state.blackbox.control : {}
    summary.refereeTraceCount = rawReferee.length
    summary.inputCoverage.originalRefereeTraceCount = rawReferee.length
    summary.inputCoverage.includedRefereeTraceCount = refereeTrace.length
    summary.inputCoverage.truncated = summary.inputCoverage.truncated || rawReferee.length !== refereeTrace.length
    return {
      publicTrace,
      refereeTrace,
      control,
      experimentSummary: summary,
      storyMeta: await this.buildRefereeStoryMeta(session, state),
      metricCompleteness: await this.buildRefereeMetricCompleteness(session, state)
    }
  }

  /** 平行通道：故事元数据 + 当次诉求（不进入 Goal/Path 主链，只给裁判评估「目标理解」） */
  private async buildRefereeStoryMeta(session: VirtualSessionRow, state: StageResults): Promise<RefereeStoryMeta | null> {
    const snapshot = await this.getExperimentSnapshot(session, state)
    const story = snapshot.story && typeof snapshot.story === 'object' ? snapshot.story : null
    const learner = snapshot.actorProfile && typeof snapshot.actorProfile === 'object' ? snapshot.actorProfile : {}
    const demand = resolveStorySessionDemand({
      story,
      profileLearningGoal: learner?.learningGoal,
    })
    if (!story && !demand.text) return null
    const goalSeed = (story?.goalSeed && typeof story.goalSeed === 'object' ? story.goalSeed : {}) as Record<string, unknown>
    return {
      personaSummary: typeof learner?.profile?.occupation === 'string'
        ? `${learner?.learningGoal || ''}｜${learner.profile.occupation}`
        : learner?.learningGoal || null,
      storyId: demand.storyId,
      storyTitle: this.timelineText(story?.title, 200),
      surfaceGoal: this.timelineText(goalSeed.surfaceGoal, 500),
      realProblem: this.timelineText(goalSeed.realProblem, 500),
      triggerEvent: this.timelineText(story?.triggerEvent || story?.storyTriggerEvent, 500),
      demandText: demand.text ? demand.text.slice(0, 800) : null,
      demandSource: demand.source === 'none' ? null : demand.source
    }
  }

  /** 数据完整性：平台侧教学指标 / wrapup 产出情况（供裁判 evidenceSufficiency 判断） */
  private async buildRefereeMetricCompleteness(session: VirtualSessionRow, state: StageResults): Promise<RefereeMetricCompleteness> {
    const base = { available: true, teachingSessions: 0, wrapupPresent: 0, metricsPresent: 0, lssPresent: 0, degraded: false, error: null as string | null }
    try {
      const teachingSessionIds = this.teachingSessionIds(state)
      if (!teachingSessionIds.length) return base
      const timeline = await learningStateService.getSessionStateTimeline(session.userId, teachingSessionIds)
      base.teachingSessions = timeline.length
      for (const entry of timeline) {
        if (entry.summarySource || entry.evaluationSource || entry.source !== 'missing') base.wrapupPresent += 1
        if (entry.metrics) {
          base.metricsPresent += 1
          if (typeof entry.metrics.lss === 'number') base.lssPresent += 1
        }
        if (entry.degraded) base.degraded = true
      }
      return base
    } catch (error) {
      return {
        ...base,
        available: false,
        error: String(error instanceof Error ? error.message : error).slice(0, 300)
      }
    }
  }

  private async buildActorAuditInput(session: VirtualSessionRow, state: StageResults): Promise<VirtualLearnerActorAuditInput> {
    const snapshot = await this.getExperimentSnapshot(session, state)
    const { publicTrace, summary } = this.buildSharedAuditTrace(session, state)
    return {
      actorProfile: this.sanitizeAuditValue(snapshot.actorProfile, 0) as VirtualLearnerActorAuditInput['actorProfile'],
      story: (snapshot.story && typeof snapshot.story === 'object' ? this.sanitizeAuditValue(snapshot.story, 0) : null) as Record<string, unknown> | null,
      frictionBudget: snapshot.frictionBudget as VirtualLearnerActorAuditInput['frictionBudget'],
      learnerPrivateState: this.sanitizeAuditValue({
        latest: state.blackbox?.learnerPrivateState || {},
        trace: state.blackbox?.learnerPrivateStateTrace || []
      }, 0) as Record<string, unknown>,
      publicTrace: publicTrace.map(entry => ({ timestamp: entry.timestamp, observation: entry.observation })),
      experimentSummary: summary
    }
  }

  private buildSharedAuditTrace(session: VirtualSessionRow, state: StageResults) {
    const rawPublic = Array.isArray(state.blackbox?.publicTrace) ? state.blackbox.publicTrace : []
    const publicTrace = this.compactTrace(rawPublic, 120).map((entry: BlackboxPublicTraceEntry) => ({
      timestamp: String(entry?.timestamp || ''),
      observation: this.sanitizeObservation(entry?.observation),
      control: entry?.control && typeof entry.control === 'object' ? entry.control : {}
    })) as BlackboxPublicTraceEntry[]
    const control = state.blackbox?.control && typeof state.blackbox.control === 'object' ? state.blackbox.control : {}
    const retainedCoverage = computeStageCoverage(rawPublic)
    const observedCounts = state.blackbox?.stageObservationCounts ?? retainedCoverage.observedCounts
    const coverageSource = state.blackbox?.stageObservationSource ?? 'retained-window'
    const stageCoverage = { ...retainedCoverage.stageCoverage }
    for (const stage of Object.keys(stageCoverage) as Array<keyof typeof stageCoverage>) {
      stageCoverage[stage] = observedCounts[stage] > 0
    }
    const originalPublicTraceCount = Math.max(rawPublic.length, this.currentTraceSequence(state))
    const declaredStageScope = state.experiment.declaredStageScope
    const startedAt = state.experiment?.createdAt || session.createdAt?.toISOString?.() || null
    const completedAt = session.completedAt?.toISOString?.() || null
    const summary: BlackboxExperimentSummary = {
      experimentId: state.experiment.experimentId,
      runId: state.experiment.runId,
      virtualSessionId: session.id,
      mode: 'blackbox-api',
      status: session.status,
      currentStage: session.currentStage,
      terminalReason: control.terminalReason
        || (session.status === 'abandoned' ? 'abandoned'
          : session.status === 'completed' ? 'completed'
            : session.status === 'failed' ? 'failed' : null),
      startedAt,
      completedAt,
      durationMs: startedAt && completedAt ? Math.max(0, new Date(completedAt).getTime() - new Date(startedAt).getTime()) : null,
      goalCompleted: control.goalCompleted === true,
      taskCompleted: control.taskCompleted === true,
      runCompleted: control.runCompleted === true,
      publicTraceCount: originalPublicTraceCount,
      refereeTraceCount: 0,
      stageCoverage,
      stageCoverageSource: coverageSource,
      observedStageCounts: observedCounts,
      ...(Array.isArray(declaredStageScope) ? { declaredStageScope } : {}),
      inputCoverage: {
        originalPublicTraceCount,
        includedPublicTraceCount: publicTrace.length,
        originalRefereeTraceCount: 0,
        includedRefereeTraceCount: 0,
        truncated: originalPublicTraceCount !== publicTrace.length,
        coverageComputedBeforeTruncation: coverageSource === 'full-trace'
      }
    }
    return { rawPublic, publicTrace, control, summary }
  }

  /**
   * 首尾保留压缩：头部保 `head` 条、尾部保 `limit - head` 条。
   * 默认 head = limit/2（保持历史调用方「上下各半」的口径不变）。
   */
  private compactTrace<T>(items: T[], limit: number, head = Math.floor(limit / 2)): T[] {
    if (!Array.isArray(items)) return []
    if (items.length <= limit) return items
    const headCount = Math.max(0, Math.min(head, limit))
    const tailCount = Math.max(0, limit - headCount)
    return [...items.slice(0, headCount), ...items.slice(-tailCount)]
  }

  // 私有状态轨迹（learnerPrivateStateTrace）的展示序列化：去掉 state 内部的大对象重影，
  // 只保留前端"私有状态时间线"需要的索引字段与精简 metrics/flags。
  private compactLearnerPrivateStateTrace(raw: unknown): Array<Record<string, unknown>> {
    const trace = Array.isArray(raw) ? (raw as LearnerPrivateStateTraceEntry[]).slice(-120) : []
    return trace.map((entry: LearnerPrivateStateTraceEntry, index: number) => {
      const stage = entry?.stage === 'teaching' ? 'teaching' : 'goal'
      const actorState = (entry?.state && typeof entry.state === 'object' ? entry.state : {}) as Record<string, unknown>
      const feedback = (actorState.learnerFeedback && typeof actorState.learnerFeedback === 'object'
        ? actorState.learnerFeedback : {}) as Record<string, unknown>
      const metricKeys = stage === 'goal'
        ? ['feltUnderstood', 'problemClarity', 'proposalFit', 'taskRelevance', 'executionConcern', 'goalReadiness']
        : ['taskUnderstanding', 'conceptualMastery', 'proceduralMastery', 'misconceptionRisk', 'helpSeekingReadiness', 'cognitiveLoad']
      const feedbackKeys = stage === 'teaching' ? ['satisfaction', 'confidence'] : []
      const metrics = Object.fromEntries([
        ...metricKeys.map((key) => [key, this.displayActorMetric(actorState[key])]),
        ...feedbackKeys.map((key) => [key, this.displayActorMetric(feedback[key])])
      ].filter(([, value]) => value !== null))
      const flagKeys = stage === 'goal'
        ? ['willingToTry', 'readyToProceed', 'wantsClarification', 'readyToAdvance']
        : ['wantsHint', 'wantsWorkedExample', 'readyForNextTask']
      const feedbackFlagKeys = stage === 'teaching' ? ['selfReportedTaskDone', 'wantsMoreHelp', 'stopAsking'] : []
      const flags = Object.fromEntries([
        ...flagKeys.map((key) => [key, actorState[key]]),
        ...feedbackFlagKeys.map((key) => [key, feedback[key]])
      ].filter(([, value]) => typeof value === 'boolean'))
      const blockers = stage === 'goal'
        ? actorState.remainingUnknowns
        : Array.isArray(feedback.remainingBlockers) && feedback.remainingBlockers.length
          ? feedback.remainingBlockers : actorState.remainingBlockers
      return {
        sequence: Number.isInteger(entry?.sequence) ? entry.sequence : index,
        stage,
        taskId: typeof entry?.taskId === 'string' ? entry.taskId : null,
        transition: this.timelineText(entry?.transition, 64),
        emotion: this.timelineText(entry?.emotion || actorState.emotion, 64),
        phaseFocus: this.timelineText(actorState.phaseFocus, 64),
        degraded: entry?.degraded === true || actorState.degraded === true,
        visibleSignal: this.timelineText(entry?.visibleSignal, 240),
        stateChangeReason: this.timelineText(entry?.stateChangeReason, 320),
        metrics,
        flags,
        blockers: Array.isArray(blockers) ? blockers.map((item: unknown) => this.timelineText(item, 240)).filter(Boolean).slice(0, 5) : [],
        generatedAt: this.timelineText(entry?.generatedAt, 64)
      }
    })
  }

  /**
   * 实际生效的评审身份：ACTIVE prompt 版本/指纹 + 路由模型。
   * 解析失败不阻断报告生成，但会显式把对应字段置 null（指纹仍稳定）。
   */
  private async resolveEvaluatorFingerprintMeta(
    userId: string,
    agentId: string,
    definition: Pick<SkillDefinition, 'name' | 'version'>,
    fallbackPrompt: string,
    fallbackTemperature: number,
    fallbackMaxTokens: number
  ) {
    const active = await agentConfigService.getActivePrompt(agentId).catch(() => null)
    const route: ResolvedRoute | null = await (async () => {
      try {
        return await getAPIGateway().resolveRoute({ skillId: definition.name }, userId)
      } catch {
        return null
      }
    })()
    const activePrompt = typeof active?.systemPrompt === 'string' && active.systemPrompt.trim()
      ? active.systemPrompt.trim()
      : null
    const activeTemperature = Number(active?.temperature)
    const activeMaxTokens = Number(active?.maxTokens)
    return {
      skillId: definition.name,
      version: definition.version,
      agentId,
      promptVersion: active?.version ?? null,
      promptFingerprint: this.valueFingerprint(activePrompt || fallbackPrompt),
      temperature: Number.isFinite(activeTemperature) ? activeTemperature : fallbackTemperature,
      maxTokens: activeMaxTokens > 0 ? activeMaxTokens : fallbackMaxTokens,
      model: route?.model ?? null,
      providerId: route?.providerId ?? null,
      providerType: route?.providerType ?? null,
      thinkingMode: route?.thinkingMode ?? null,
      reasoningEffort: route?.reasoningEffort ?? null,
    }
  }

  /** 产生本实验的 Simulator 配置（模型/prompt 版本）；配置变化必须使旧评审指纹失效。 */
  private experimentFingerprintMeta(state: StageResults) {
    const simulators = state.experimentSnapshot?.simulators || null
    const pick = (stage: 'goal' | 'teaching') => {
      const item = simulators?.[stage]
      if (!item) return null
      return {
        version: item.version ?? null,
        promptVersion: item.promptVersion ?? null,
        promptFingerprint: item.promptFingerprint ?? null,
        model: item.route?.model ?? null,
        providerId: item.route?.providerId ?? null,
        temperature: Number.isFinite(item.temperature) ? item.temperature : null,
        maxTokens: Number.isFinite(item.maxTokens) ? item.maxTokens : null,
      }
    }
    return {
      capturedAt: state.experimentSnapshot?.capturedAt ?? null,
      frictionBudget: state.simulationConfig?.frictionBudget ?? null,
      goal: pick('goal'),
      teaching: pick('teaching'),
    }
  }

  private reportFingerprint(input: unknown, evaluator: Record<string, unknown>) {
    return createHash('sha256').update(JSON.stringify({ evidenceContract: 2, evaluator, input })).digest('hex')
  }

  private valueFingerprint(value: unknown) {
    return createHash('sha256').update(JSON.stringify(value) ?? String(value)).digest('hex')
  }

  /**
   * 观测面归一化：既用于读侧展示，也用于**写入侧落库**（#176-1）。
   *
   * 写入侧复用的前提是「不许丢下游要用的字段」——`visibleCheckpoint` 是 autoStep
   * 出题作答动作的唯一来源（buildCheckpointAction），这里必须原样保留（只是裁长度）。
   * 其余字段按上限裁剪，保证单条观测字节有界。
   */
  private sanitizeObservation(value: unknown): LearnerObservation {
    const v = (value ?? {}) as {
      stage?: string
      visibleMessages?: Array<{
        role?: string
        content?: unknown
        images?: Array<{ url?: unknown; caption?: unknown }>
      }>
      visibleChoices?: unknown[]
      visiblePath?: LearnerObservation['visiblePath']
      visibleTask?: LearnerObservation['visibleTask']
      visibleCheckpoint?: LearnerObservation['visibleCheckpoint']
      availableActions?: string[]
      lastActionResult?: LearnerObservation['lastActionResult']
    }
    const stage = ['goal', 'path', 'teaching', 'completed', 'error'].includes(v?.stage || '') ? v.stage : 'error'
    const path = v?.visiblePath
    const task = v?.visibleTask
    const checkpoint = v?.visibleCheckpoint
    const lastAction = v?.lastActionResult
    return {
      stage: stage as LearnerObservation['stage'],
      visibleMessages: (Array.isArray(v?.visibleMessages) ? v.visibleMessages : []).slice(0, 30).map((item) => {
        // 视觉附件落库有界：只保留 http(s) 且最多 2 张——base64/相对路径既不进公开轨迹
        // 也不进模拟器请求（网关只认 http(s)/data:image），持久化时更会撑爆 stageResults。
        const images = sanitizeVisibleImages(item?.images)
        return {
          role: item?.role === 'learner' ? 'learner' as const : 'platform' as const,
          content: String(item?.content || '').slice(0, 1200),
          ...(images.length ? { images } : {})
        }
      }),
      visibleChoices: Array.isArray(v?.visibleChoices) ? v.visibleChoices.map((item) => String(item).slice(0, 160)).slice(0, 12) : undefined,
      visiblePath: path
        ? {
            id: String(path.id || '').slice(0, 120),
            title: String(path.title || '').slice(0, 200),
            description: path.description == null ? path.description : String(path.description).slice(0, 600),
            status: path.status == null ? path.status : String(path.status).slice(0, 64),
            milestones: (Array.isArray(path.milestones) ? path.milestones : []).slice(0, 20).map((item) => ({
              title: String(item?.title || '').slice(0, 200),
              description: item?.description == null ? item.description : String(item.description).slice(0, 600)
            }))
          }
        : undefined,
      visibleTask: task
        ? {
            id: String(task.id || '').slice(0, 120),
            title: String(task.title || '').slice(0, 200),
            description: task.description == null ? task.description : String(task.description).slice(0, 600),
            linkedConcept: task.linkedConcept == null ? task.linkedConcept : String(task.linkedConcept).slice(0, 200)
          }
        : undefined,
      visibleCheckpoint: checkpoint
        ? {
            id: String(checkpoint.id || '').slice(0, 120),
            type: checkpoint.type,
            question: String(checkpoint.question || '').slice(0, 1200),
            options: Array.isArray(checkpoint.options)
              ? checkpoint.options.slice(0, 12).map((item) => ({
                  id: String(item?.id || '').slice(0, 120),
                  text: String(item?.text || '').slice(0, 300)
                }))
              : undefined,
            allowSkip: checkpoint.allowSkip === true
          }
        : undefined,
      availableActions: (Array.isArray(v?.availableActions) ? v.availableActions : [])
        .filter((item): item is LearnerAction['type'] => typeof item === 'string')
        .slice(0, 20) as LearnerAction['type'][],
      lastActionResult: lastAction
        ? {
            status: lastAction.status === 'error' ? 'error' : 'success',
            visibleMessage: String(lastAction.visibleMessage || '').slice(0, 1200)
          }
        : undefined
    }
  }

  private sanitizeDiagnostic(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object') return null
    const allowedKeys = [
      'schemaVersion', 'renderHints', 'generationStatus', 'canStartLearning', 'replan',
      'analysis', 'state', 'strategies', 'completionCandidate', 'endResult', 'completedTask', 'task',
      // 全流程 VL：裁判需要看到「课后回学习台」的页面口径与跨路径切换，才能判断平台流程是否连贯
      'flowHome', 'flowSwitch', 'finalizeGate', 'finalizeGateCount', 'finalizeGateMessage', 'finalization',
      // 路径生成失败恢复：与真人页面同口径（lifecycle/重试类型/重试次数）
      'generation', 'retryAllowed', 'retryType', 'pathRetry',
      // C1：前置自测题（含判分键）只留在旁路诊断，供 runner 生成作答计划
      'probePrompts'
    ]
    const sanitize = (item: unknown, depth = 0): unknown => {
      if (depth > 3) return '[truncated]'
      if (item === null || typeof item === 'number' || typeof item === 'boolean') return item
      if (typeof item === 'string') return item.slice(0, 1000)
      if (Array.isArray(item)) return item.slice(0, 20).map(child => sanitize(child, depth + 1))
      if (typeof item === 'object') {
        return Object.fromEntries(Object.entries(item).slice(0, 24).map(([key, child]) => [key, sanitize(child, depth + 1)]))
      }
      return String(item)
    }
    const v = (value ?? {}) as Record<string, unknown>
    return Object.fromEntries(allowedKeys.filter(key => key in v).map(key => [key, sanitize(v[key])]))
  }

  private sanitizeAuditValue(value: unknown, depth: number): unknown {
    if (depth > 4) return '[truncated]'
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
    if (typeof value === 'string') return value.slice(0, 1200)
    if (Array.isArray(value)) return value.slice(0, 30).map(item => this.sanitizeAuditValue(item, depth + 1))
    if (typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, item]) => [key, this.sanitizeAuditValue(item, depth + 1)]))
    }
    return String(value)
  }

  private async persistPrivateState(
    session: VirtualSessionRow,
    state: StageResults,
    stage: string,
    privateState: Record<string, unknown>,
    metadata: {
      emotion?: unknown
      degraded?: unknown
      visibleSignal?: unknown
      stateChangeReason?: unknown
    } = {},
    /** 同一次落库里顺带更新 harness 级字段（如 checkpointAnswerStats）；入参是刚读回的 fresh 状态，不得用调用方的 state 代替 */
    patchFresh?: (fresh: StageResults) => void
  ) {
    const fresh = await this.getSession(session.id)
    const latestState = parseStageResults(fresh.stageResults, state)
    const trace = Array.isArray(latestState.blackbox?.learnerPrivateStateTrace)
      ? latestState.blackbox.learnerPrivateStateTrace : []
    latestState.blackbox = {
      ...(latestState.blackbox || {}),
      learnerPrivateState: {
        ...(latestState.blackbox?.learnerPrivateState || {}),
        [stage]: privateState
      },
      learnerPrivateStateTrace: [...trace, {
        sequence: this.currentTraceSequence(latestState),
        stage,
        taskId: stage === 'teaching' ? latestState.blackbox?.control?.taskId || fresh.currentTaskId || null : null,
        state: privateState,
        emotion: this.timelineText(metadata.emotion, 64),
        degraded: metadata.degraded === true,
        visibleSignal: this.timelineText(metadata.visibleSignal, 240),
        stateChangeReason: this.timelineText(metadata.stateChangeReason, 320),
        generatedAt: new Date().toISOString()
      }].slice(-120)
    }
    patchFresh?.(latestState)
    await this.assertCurrentLease(session.id)
    await prisma.virtual_sessions.update({
      where: { id: session.id },
      data: { stageResults: JSON.stringify(latestState), updatedAt: new Date() }
    })
  }

  private async getExperimentSnapshot(session: VirtualSessionRow, state: StageResults): Promise<ExperimentSnapshot> {
    const snapshot = state.experimentSnapshot
    if (snapshot?.actorProfile && snapshot?.frictionBudget) {
      return {
        actorProfile: snapshot.actorProfile,
        story: snapshot.story || null,
        frictionBudget: snapshot.frictionBudget,
        simulatorPrompts: snapshot.simulatorPrompts || null,
        simulators: snapshot.simulators || null,
        routingUserId: snapshot.routingUserId || null
      }
    }

    const current = await this.captureCurrentExperimentSnapshot(session, state)
    return {
      actorProfile: current.actorProfile,
      story: current.story,
      frictionBudget: current.frictionBudget,
      simulatorPrompts: current.simulatorPrompts,
      simulators: current.simulators,
      routingUserId: current.routingUserId
    }
  }

  private async captureCurrentExperimentSnapshot(session: VirtualSessionRow, state: StageResults): Promise<ExperimentSnapshot> {
    const profileRecord = await prisma.virtual_learner_profiles.findUnique({ where: { id: session.virtualProfileId } })
    if (!profileRecord) throw new Error('虚拟学习者画像不存在')
    const capturedAt = new Date().toISOString()
    const actorProfile: ActorProfileSnapshot = {
      profile: safeJsonParse<Record<string, unknown>>(profileRecord.profile, {}),
      learningGoal: profileRecord.learningGoal,
      knownConcepts: safeJsonParse<unknown[]>(profileRecord.knownConcepts, []),
      struggleConcepts: safeJsonParse<unknown[]>(profileRecord.struggleConcepts, []),
      personalityTraits: safeJsonParse<Record<string, unknown>>(profileRecord.personalityTraits, {})
    }
    return this.captureSimulatorExperimentSnapshot(
      state.experiment?.operatorId || getRequestContext().userId,
      capturedAt,
      {
        actorProfile,
        story: state.story || null,
        frictionBudget: ['none', 'low', 'normal', 'high', 'stress_test'].includes(state.simulationConfig?.frictionBudget)
          ? state.simulationConfig.frictionBudget : 'normal',
        modelOverride: typeof state.simulationConfig?.model === 'string' && state.simulationConfig.model.trim()
          ? state.simulationConfig.model.trim() : null
      }
    )
  }

  private async captureSimulatorExperimentSnapshot(
    routingUserId: string | undefined,
    capturedAt: string,
    input: { actorProfile: Record<string, unknown>; story: Record<string, unknown> | null; frictionBudget: string; modelOverride?: string | null }
  ): Promise<ExperimentSnapshot> {
    const prompts = await this.resolveSimulatorPrompts()
    const gateway = getAPIGateway()
    const [goalRoute, teachingRoute] = await Promise.all([
      gateway.resolveRoute({ skillId: virtualLearnerGoalDialogueSimulatorDefinition.name }, routingUserId),
      gateway.resolveRoute({ skillId: virtualLearnerLearnTurnSimulatorDefinition.name }, routingUserId)
    ])
    return {
      capturedAt,
      routingUserId: routingUserId || null,
      actorProfile: {
        ...input.actorProfile
      },
      story: input.story,
      frictionBudget: input.frictionBudget,
      simulatorPrompts: prompts.values,
      simulators: {
        goal: {
          skillId: virtualLearnerGoalDialogueSimulatorDefinition.name,
          version: virtualLearnerGoalDialogueSimulatorDefinition.version,
          promptVersion: prompts.goal.version,
          promptFingerprint: this.valueFingerprint(prompts.values.goal),
          temperature: prompts.goal.temperature,
          maxTokens: prompts.goal.maxTokens,
          route: this.sanitizeSimulatorRoute(goalRoute, input.modelOverride)
        },
        teaching: {
          skillId: virtualLearnerLearnTurnSimulatorDefinition.name,
          version: virtualLearnerLearnTurnSimulatorDefinition.version,
          promptVersion: prompts.teaching.version,
          promptFingerprint: this.valueFingerprint(prompts.values.teaching),
          temperature: prompts.teaching.temperature,
          maxTokens: prompts.teaching.maxTokens,
          route: this.sanitizeSimulatorRoute(teachingRoute, input.modelOverride)
        }
      }
    }
  }

  private async resolveSimulatorPrompts() {
    const [goal, teaching] = await Promise.all([
      agentConfigService.getActivePrompt('skill:simulation-goal-dialogue'),
      agentConfigService.getActivePrompt('skill:simulation-learn-turn')
    ])
    const goalPrompt = goal?.systemPrompt?.trim()
    const teachingPrompt = teaching?.systemPrompt?.trim()
    if (!goalPrompt || !teachingPrompt) {
      throw new BlackboxRunStateError('虚拟学习者 Simulator 缺少 ACTIVE Prompt，不能创建可复现实验', 'BLACKBOX_SIMULATOR_PROMPT_MISSING', 503)
    }
    return {
      goal: {
        version: goal?.version || null,
        temperature: goal?.temperature ?? VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_TEMPERATURE,
        maxTokens: Number(goal?.maxTokens) > 0
          ? Number(goal.maxTokens) : VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_MAX_TOKENS
      },
      teaching: {
        version: teaching?.version || null,
        temperature: teaching?.temperature ?? VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_TEMPERATURE,
        maxTokens: Math.max(
          Number(teaching?.maxTokens) > 0 ? Number(teaching.maxTokens) : VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_MAX_TOKENS,
          VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_MAX_TOKENS
        )
      },
      values: { goal: goalPrompt, teaching: teachingPrompt }
    }
  }

  private sanitizeSimulatorRoute(route: ResolvedRoute, modelOverride?: string | null) {
    return {
      providerType: route.providerType,
      providerId: route.providerId,
      source: route.source,
      endpoint: this.replaySafeEndpoint(route.endpoint),
      model: typeof modelOverride === 'string' && modelOverride.trim() ? modelOverride.trim() : route.model,
      privateNetworkPolicy: route.privateNetworkPolicy || 'runtime',
      thinkingMode: route.thinkingMode || 'default',
      reasoningEffort: route.reasoningEffort || 'default',
      timeoutMs: route.timeoutMs ?? null,
      credentialFingerprint: this.valueFingerprint(route.apiKey || '')
    }
  }

  private replaySafeEndpoint(rawEndpoint: string) {
    const endpoint = new URL(rawEndpoint)
    const sensitiveQuery = [...endpoint.searchParams.keys()].find(key => /key|token|secret|signature|credential|password|auth/i.test(key))
    if (endpoint.username || endpoint.password || sensitiveQuery) {
      throw new BlackboxRunStateError('模型 Endpoint 包含不能写入实验快照的凭据', 'BLACKBOX_RUNTIME_ENDPOINT_UNSAFE', 500)
    }
    endpoint.hash = ''
    return endpoint.toString()
  }

  private cloneExperimentSnapshot(snapshot: ExperimentSnapshot, capturedAt: string, input: {
    actorProfile: Record<string, unknown>
    story: Record<string, unknown> | null
    frictionBudget: string
  }) {
    this.assertReplayableExperimentSnapshot(snapshot)
    return JSON.parse(JSON.stringify({
      ...snapshot,
      capturedAt,
      actorProfile: input.actorProfile,
      story: input.story,
      frictionBudget: input.frictionBudget
    }))
  }

  private assertReplayableExperimentSnapshot(snapshot: ExperimentSnapshot) {
    const simulators = [snapshot?.simulators?.goal, snapshot?.simulators?.teaching]
    const complete = snapshot?.actorProfile
      && snapshot?.frictionBudget
      && typeof snapshot?.simulatorPrompts?.goal === 'string'
      && typeof snapshot?.simulatorPrompts?.teaching === 'string'
      && simulators.every((item: SimulatorConfig | undefined) => item?.route?.providerId
        && item?.route?.credentialFingerprint
        && item?.route?.endpoint
        && item?.route?.model
        && Number.isFinite(item?.temperature)
        && Number.isFinite(item?.maxTokens))
    if (!complete) {
      throw new BlackboxRunStateError('实验缺少完整运行时快照，不能按同配置创建新 Run', 'BLACKBOX_RERUN_SNAPSHOT_INCOMPLETE')
    }
  }

  private simulatorRuntime(snapshot: ExperimentSnapshot, stage: 'goal' | 'teaching') {
    const simulator = snapshot.simulators?.[stage] || null
    const route = simulator?.route || null
    return {
      systemPromptOverride: snapshot.simulatorPrompts?.[stage] || undefined,
      routingUserIdOverride: snapshot.routingUserId || undefined,
      modelOverride: route?.model || undefined,
      temperatureOverride: Number.isFinite(simulator?.temperature) ? simulator.temperature : undefined,
      maxTokensOverride: Number.isFinite(simulator?.maxTokens) ? simulator.maxTokens : undefined,
      routeOverride: route ? {
        expectedProviderId: route.providerId || undefined,
        expectedCredentialFingerprint: route.credentialFingerprint || undefined,
        endpoint: route.endpoint || undefined,
        model: route.model || undefined,
        thinkingMode: route.thinkingMode || undefined,
        reasoningEffort: route.reasoningEffort || undefined,
        timeoutMs: Number.isFinite(route.timeoutMs) ? route.timeoutMs : undefined,
        ...(route.privateNetworkPolicy ? { privateNetworkPolicy: route.privateNetworkPolicy } : {})
      } : undefined
    }
  }

  private async executeSimulatorSkill(definition: SkillDefinition, input: Record<string, unknown>, snapshot: ExperimentSnapshot, stage: 'goal' | 'teaching'): Promise<SimulatorSkillOutput> {
    const parentContext = getRequestContext()
    // L2 声明化装配（只读对账）：仿真 skill 的输入字段即 simulation 状态池，
    // 校验对应 core yaml 声明的 sandbox refs（实验链，仅运行时可见性，不阻断）
    void (async () => {
      try {
        const { checkAgentSandboxRefsFromContext } = await import('../services/sandbox-resolver.service');
        const skillId = String(definition?.id || '').replace(/^skill:/, '');
        if (!skillId) return;
        await checkAgentSandboxRefsFromContext(skillId, 'simulation', { input });
      } catch {
        // 对账失败不影响主流程
      }
    })();
    // 只给本阶段的主模拟器套冻结路由；epistemic-grounding 等旁路 skill 走平台正常路由。
    // 全部套用会让认知判决每次都被 provider 校验打回并静默降级（2026-11-13 7/7 实证）。
    const promptRuntimeOverride = shouldFreezeSimulatorRoute(definition.name, stage)
      ? this.simulatorRuntime(snapshot, stage)
      : undefined
    return runWithContext({
      ...parentContext,
      promptRuntimeOverride
    }, () => executeSkill(definition, input))
  }

  /**
   * 模拟器 LLM 调用重试（S1，3-strike 语义）：
   * 瞬态 provider 失败（网络/超时/限流/5xx）与「输出缺 reply」的语义失败最多重试
   * BLACKBOX_SIMULATOR_RETRY_ATTEMPTS 次（指数退避）；耗尽后落 degraded 标记并明确失败
   * （不再单次失败即报废整场实验）。
   */
  private async executeSimulatorSkillWithRetry(
    sessionId: string,
    definition: SkillDefinition,
    input: Record<string, unknown>,
    snapshot: ExperimentSnapshot,
    stage: 'goal' | 'teaching'
  ): Promise<SimulatorSkillOutput> {
    let lastError: unknown = new Error(`虚拟学习者${stage === 'goal' ? 'Goal' : 'Learn'}动作生成失败`)
    for (let attempt = 1; attempt <= BLACKBOX_SIMULATOR_RETRY_ATTEMPTS; attempt += 1) {
      try {
        const output = await this.executeSimulatorSkill(definition, input, snapshot, stage)
        if (output?.reply) return output
        lastError = new Error(`虚拟学习者${stage === 'goal' ? 'Goal' : 'Learn'}动作生成失败`)
      } catch (error: unknown) {
        lastError = error
        if (!this.isRetryableSimulatorError(error)) break
      }
      if (attempt < BLACKBOX_SIMULATOR_RETRY_ATTEMPTS) {
        logger.warn('[Blackbox] 模拟器调用失败，准备重试', {
          sessionId,
          stage,
          attempt,
          error: lastError instanceof Error ? lastError.message : String(lastError)
        })
        await new Promise(resolve => setTimeout(resolve, BLACKBOX_SIMULATOR_RETRY_DELAY_MS * attempt))
      }
    }
    await this.markSimulatorDegraded(sessionId, stage, lastError)
    // 标记可恢复：模拟器生成失败时平台副作用尚未发生，黑盒命令可用相同 key 重试续跑（不终局化实验）
    const retryableError = lastError instanceof Error
      ? Object.assign(lastError, { retryable: true } as { retryable: boolean })
      : Object.assign(new Error(String(lastError || '虚拟学习者模拟失败')), { retryable: true })
    throw retryableError
  }

  private isRetryableSimulatorError(error: unknown): boolean {
    // 空消息按瞬态处理（超时/连接重置等在上层已归一化）
    const raw = error instanceof Error ? error.message : error ?? ''
    if (typeof raw === 'string' && !raw.trim()) return true
    return isTransientLlMFailure(error)
  }

  /**
   * 会话级可恢复瞬时失败：LLM/Provider 瞬态错误（超时、网络、5xx、限流、
   * 响应结构非法等）。此类失败发生时平台副作用尚未发生，命令可安全地用
   * 相同 Idempotency-Key 重试；实验保持 running，不终局化整场实验。
   */
  private isRecoverableExecutionFailure(error: unknown): boolean {
    const err = asErrorLike(error)
    if (typeof err.retryable === 'boolean') return err.retryable
    return isTransientLlMFailure(error)
  }

  /** 重试耗尽时的降级标记：写入 stageResults.blackbox.simulatorDegraded（供裁判/审计降权评估），不删除任何数据 */
  private async markSimulatorDegraded(sessionId: string, stage: 'goal' | 'teaching', error: unknown) {
    try {
      const session = await this.getSession(sessionId)
      if (TERMINAL_SESSION_STATUSES.has(session.status)) return
      const state = parseStageResults(session.stageResults)
      const record = {
        stage,
        retryAttempts: BLACKBOX_SIMULATOR_RETRY_ATTEMPTS,
        degradedAt: new Date().toISOString(),
        error: String(error instanceof Error ? error.message : error).slice(0, 500)
      }
      const history = Array.isArray(state.blackbox?.simulatorDegradedHistory)
        ? state.blackbox.simulatorDegradedHistory : []
      state.blackbox = {
        ...(state.blackbox || {}),
        simulatorDegraded: record,
        simulatorDegradedHistory: [...history, record].slice(-20)
      }
      await prisma.virtual_sessions.update({
        where: { id: sessionId },
        data: { stageResults: JSON.stringify(state), updatedAt: new Date() }
      })
    } catch {
      // 降级标记失败不影响主流程（原始异常继续上抛）
    }
  }

  private async getSession(sessionId: string) {
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) throw new Error('模拟会话不存在')
    return session
  }
}

export default new BlackboxVirtualLearnerRunner()
