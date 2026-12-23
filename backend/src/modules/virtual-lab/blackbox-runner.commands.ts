import { randomUUID as uuidv4 } from 'crypto'
import { createHash } from 'crypto'
import prisma from '../../config/database'
import { recordDegradation } from '../../skills/degradation-telemetry';
import { isExtensionSourceSettled } from './contracts';
import { signProjectionToken, SYNTHETIC_CAPABILITIES } from '../../utils/projection-token'
import type { ResolvedRoute } from '../../gateway/api-gateway'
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
} from '../../core/lease-protocol'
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
} from '../../skills'
import { getRequestContext, runWithContext } from '../../gateway/api-gateway/context'
import { getAPIGateway } from '../../gateway/api-gateway'
import { agentConfigService } from '../../services/agents/agent-config.service'
import { learningStateService } from '../../services/learning/learning-state.service'
import { logger } from '../../utils/logger'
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

import { safeJsonParse } from '../../utils/safe-json'
import { bumpFrictionBudget, normalizeFrictionBudget } from '../../skills/virtual-learner-shared'
import { decideControlledError } from '../../skills/virtual-learner-shared/schemas'
import { findMisconceptionFor } from '../../config/misconception-corpus'
import type { SkillDefinition } from '../../skills/protocol'
import { asErrorLike } from './vlab-types'
import {
  accumulateCheckpointAnswerStats,
  buildCheckpointAction,
  checkpointFallbackRate,
  resolveCheckpointDraft,
} from './blackbox-checkpoint'
import { computeStageCoverage, normalizeObservedStage } from './run-outcome'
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


export * from './blackbox-runner.errors';
import {
  parseStageResults,
  deepValue,
  TERMINAL_SESSION_STATUSES,
  CRASH_STALE_COMMAND_MS,
  BLACKBOX_SIMULATOR_RETRY_ATTEMPTS,
  BLACKBOX_SIMULATOR_RETRY_DELAY_MS,
  DEFAULT_BLACKBOX_STAGE_RESULTS_MAX_BYTES,
  resolveBlackboxStageResultsMaxBytes,
  isTransientLlMFailure,
  MAX_PATH_RETRIES,
  MAX_EXTENSION_TURNS,
  MAX_EXTENSION_REQUESTS,
  MAX_TASK_DONE_NUDGES,
  BLACKBOX_TRACE_ENTRY_LIMIT,
  BLACKBOX_TRACE_HEAD_KEEP,
  BLACKBOX_TRACE_SHRINK_PLANS,
  MAX_FINALIZE_GATE_RETRIES,
  MAX_FLOW_PATH_SWITCHES,
  type PendingProjectionReceipt,
  type CommandContext,
  type LeaseContext,
  type BlackboxRunnerHost,
  BlackboxRunStateError,
  BlackboxReconciliationPendingError,
  BlackboxLeaseLostError,
  BlackboxSessionBusyError,
  BlackboxDatabaseBusyError,
} from './blackbox-runner.errors';
import { degradedFlowHome as degradedFlowHomeImpl, compactTaskEvaluation as compactTaskEvaluationImpl, numberOrNull as numberOrNullImpl, compactFlowHome as compactFlowHomeImpl, currentTaskCompletionCheckpoint as currentTaskCompletionCheckpointImpl, checkpointTeachingRevision as checkpointTeachingRevisionImpl, persistLearnerMemoryAfterTask as persistLearnerMemoryAfterTaskImpl, runMemoryCurator as runMemoryCuratorImpl, buildFallbackTurnSequence as buildFallbackTurnSequenceImpl, buildLearnerKnowledgeSnapshot as buildLearnerKnowledgeSnapshotImpl, buildLearnerMemoryForSimulator as buildLearnerMemoryForSimulatorImpl, buildLearnerMemoryContextForSimulator as buildLearnerMemoryContextForSimulatorImpl, persistTaskCompletionCheckpoint as persistTaskCompletionCheckpointImpl, persistTaskCompletionCheckpointAfterExternal as persistTaskCompletionCheckpointAfterExternalImpl, taskCompletionRetryResult as taskCompletionRetryResultImpl, retryPathGeneration as retryPathGenerationImpl, completedTaskPathResult as completedTaskPathResultImpl, executeWithFailurePersistence as executeWithFailurePersistenceImpl, persistUnexpectedFailure as persistUnexpectedFailureImpl } from './blackbox-runner.memory';
import { visibleHistory as visibleHistoryImpl, visibleLessonHistory as visibleLessonHistoryImpl, latestRefereeReport as latestRefereeReportImpl, latestActorAuditReport as latestActorAuditReportImpl, teachingSessionIds as teachingSessionIdsImpl, assertSyntheticUserBinding as assertSyntheticUserBindingImpl, displayPlatformMetrics as displayPlatformMetricsImpl, actorStateTimeline as actorStateTimelineImpl, displayActorMetric as displayActorMetricImpl, timelineText as timelineTextImpl, buildRefereeInput as buildRefereeInputImpl, buildRefereeStoryMeta as buildRefereeStoryMetaImpl, buildRefereeMetricCompleteness as buildRefereeMetricCompletenessImpl, buildActorAuditInput as buildActorAuditInputImpl, buildSharedAuditTrace as buildSharedAuditTraceImpl, compactTrace as compactTraceImpl, compactLearnerPrivateStateTrace as compactLearnerPrivateStateTraceImpl, resolveEvaluatorFingerprintMeta as resolveEvaluatorFingerprintMetaImpl, experimentFingerprintMeta as experimentFingerprintMetaImpl, reportFingerprint as reportFingerprintImpl, valueFingerprint as valueFingerprintImpl, sanitizeObservation as sanitizeObservationImpl, sanitizeDiagnostic as sanitizeDiagnosticImpl, sanitizeAuditValue as sanitizeAuditValueImpl } from './blackbox-runner.audit';
import { getExperimentSnapshot as getExperimentSnapshotImpl, captureCurrentExperimentSnapshot as captureCurrentExperimentSnapshotImpl, captureSimulatorExperimentSnapshot as captureSimulatorExperimentSnapshotImpl, resolveSimulatorPrompts as resolveSimulatorPromptsImpl, sanitizeSimulatorRoute as sanitizeSimulatorRouteImpl, replaySafeEndpoint as replaySafeEndpointImpl, cloneExperimentSnapshot as cloneExperimentSnapshotImpl, assertReplayableExperimentSnapshot as assertReplayableExperimentSnapshotImpl, simulatorRuntime as simulatorRuntimeImpl, executeSimulatorSkill as executeSimulatorSkillImpl, executeSimulatorSkillWithRetry as executeSimulatorSkillWithRetryImpl, isRetryableSimulatorError as isRetryableSimulatorErrorImpl, isRecoverableExecutionFailure as isRecoverableExecutionFailureImpl, markSimulatorDegraded as markSimulatorDegradedImpl } from './blackbox-runner.snapshot';

type BlackboxRunnerCommandsHost = BlackboxRunnerHost & {
  readonly commandContexts: Map<string, CommandContext>;
  readonly leaseContexts: Map<string, LeaseContext>;
  readonly stageResultsMaxBytes: number;
  serializeBoundedStageResults(state: StageResults, sessionId: string): string;
  journalProjectionReceipt(
    sessionId: string,
    platformResult: PlatformInteractionResult,
    action?: LearnerAction
  ): Promise<{ projectionKey: string } | undefined>;
  pendingProjectionReceipt(command: VirtualExperimentCommandRow): PendingProjectionReceipt | null;
  recordCommandFailure(sessionId: string, commandId: string, error: unknown): Promise<void>;
  assertCommandMatches(command: VirtualExperimentCommandRow, kind: string, request: unknown): void;
  isReconciliationPendingCommand(command: VirtualExperimentCommandRow): boolean;
  renewLease(context: LeaseContext): Promise<void>;
  stopLeaseRenewal(context: LeaseContext): Promise<void>;
  releaseCommandLease(sessionId: string, ownerId: string): Promise<void>;
};

const COMMAND_LEASE_MS = VIRTUAL_SESSION_LEASE_TTL_MS
const COMMAND_LEASE_RENEW_MS = VIRTUAL_SESSION_LEASE_RENEW_MS

export async function persistImpl(this: unknown, 
    session: VirtualSessionRow,
    state: StageResults,
    result: PlatformInteractionResult,
    projectionCommandId?: string
  ) {
  const host = this as BlackboxRunnerCommandsHost;
    const fresh = await host.getSession(session.id)
    const latestState = parseStageResults(fresh.stageResults, state)
    const projectedCommandIds = Array.isArray(latestState.blackbox?.projectedCommandIds)
      ? latestState.blackbox.projectedCommandIds : []
    if (projectionCommandId && projectedCommandIds.includes(projectionCommandId)) return result
    host.assertMutableSession(fresh)
    const previousControl = latestState.blackbox?.control || {}
    const control = Object.fromEntries(
      Object.entries({ ...previousControl, ...result.control }).filter(([, value]) => value !== undefined)
    ) as PlatformControlReceipt
    if (control.terminalReason === 'completed' && control.runCompleted !== true) delete control.terminalReason
    // 单调轨迹序号（#176-1）：publicTrace 做首尾保留压缩后长度会封顶，
    // 不能再拿 publicTrace.length 当序号（会回绕/重复）。序号持久在 nextState 里，
    // 老会话没有该字段时以当前长度为首个基线。
    const previousTraceSequence = host.currentTraceSequence(latestState)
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
    const publicTrace = host.compactTrace([...(latestState.blackbox?.publicTrace || []), {
      timestamp: observedAt,
      observation: host.sanitizeObservation(result.observation),
      control: result.control
    }], BLACKBOX_TRACE_ENTRY_LIMIT, BLACKBOX_TRACE_HEAD_KEEP)
    const refereeTrace = host.compactTrace([...(latestState.blackbox?.refereeTrace || []), {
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
    await host.assertCurrentLease(session.id)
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
        stageResults: host.serializeBoundedStageResults(nextState, session.id),
        updatedAt: new Date()
      }
    })
    return result
  }

  /**
   * 当前轨迹序号（#176-1）：publicTrace 封顶后长度不再是序号，读持久在 nextState 里的
   * 单调计数器；老会话没有该字段时以当时的 publicTrace.length 作为基线。
   */
export function currentTraceSequenceImpl(this: unknown, state: StageResults): number {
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
export function serializeBoundedStageResultsImpl(this: unknown, state: StageResults, sessionId: string): string {
  const host = this as BlackboxRunnerCommandsHost;
    const budget = host.stageResultsMaxBytes
    const serialized = JSON.stringify(state)
    if (Buffer.byteLength(serialized, 'utf8') <= budget) return serialized
    let bounded = state
    let boundedSerialized = serialized
    for (const [head, tail] of BLACKBOX_TRACE_SHRINK_PLANS) {
      bounded = {
        ...state,
        blackbox: {
          ...(state.blackbox || {}),
          publicTrace: host.compactTrace(state.blackbox?.publicTrace || [], head + tail, head),
          refereeTrace: host.compactTrace(state.blackbox?.refereeTrace || [], head + tail, head)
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

export async function projectPlatformResultImpl(this: unknown, 
    session: VirtualSessionRow,
    state: StageResults,
    result: PlatformInteractionResult,
    action?: LearnerAction
  ) {
  const host = this as BlackboxRunnerCommandsHost;
    try {
      const projection = await host.journalProjectionReceipt(session.id, result, action)
      return await host.persist(session, state, result, projection?.projectionKey)
    } catch (error: unknown) {
      if (error instanceof BlackboxReconciliationPendingError) throw error
      if (error instanceof BlackboxLeaseLostError) throw error
      if (error instanceof BlackboxDatabaseBusyError) throw error
      throw host.reconciliationPendingError(error)
    }
  }

export async function journalProjectionReceiptImpl(this: unknown, 
    sessionId: string,
    platformResult: PlatformInteractionResult,
    action?: LearnerAction
  ) {
  const host = this as BlackboxRunnerCommandsHost;
    const context = host.commandContexts.get(sessionId)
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
      await host.assertCurrentLease(sessionId)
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
      throw host.reconciliationPendingError(error)
    }
  }

export async function journalCheckpointReceiptImpl(this: unknown, sessionId: string, checkpoint: TaskCompletionCheckpoint) {
  const host = this as BlackboxRunnerCommandsHost;
    const context = host.commandContexts.get(sessionId)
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
      await host.assertCurrentLease(sessionId)
      await prisma.virtual_experiment_commands.update({
        where: { id: context.commandRowId },
        data: { resultJson: JSON.stringify(receipt) }
      })
      return { commandRowId: context.commandRowId, projectionKey }
    } catch (error: unknown) {
      if (error instanceof BlackboxLeaseLostError || error instanceof BlackboxDatabaseBusyError) throw error
      throw host.reconciliationPendingError(error)
    }
  }

export function projectionSequenceImpl(this: unknown, projectionKey: string) {
    const suffix = Number(projectionKey.split(':').at(-1))
    return Number.isInteger(suffix) && suffix > 0 ? suffix : 0
  }

export function reconciliationPendingErrorImpl(this: unknown, error: unknown) {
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
export async function tryResolveOrderingBarrierImpl(this: unknown, sessionId: string, command: VirtualExperimentCommandRow): Promise<boolean> {
  const host = this as BlackboxRunnerCommandsHost;
    const receipt = host.pendingProjectionReceipt(command)
    if (!receipt || receipt.receiptKind !== 'result' || receipt.finalProjection !== true) return false
    try {
      const session = await host.getSession(sessionId)
      const state = parseStageResults(session.stageResults)
      await host.persist(session, state, receipt.platformResult, receipt.projectionKey)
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
        : host.reconciliationPendingError(error)
      await host.recordCommandFailure(sessionId, command.id, reconciliationError)
      throw reconciliationError
    }
  }

export async function completeCommandImpl(this: unknown, sessionId: string, commandId: string, result: unknown) {
  const host = this as BlackboxRunnerCommandsHost;
    const resultJson = JSON.stringify(result)
    try {
      await host.assertCurrentLease(sessionId)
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

export async function recordCommandFailureImpl(this: unknown, sessionId: string, commandId: string, error: unknown) {
  const host = this as BlackboxRunnerCommandsHost;
    if (error instanceof BlackboxLeaseLostError) return
    let current: VirtualExperimentCommandRow | null = null
    try {
      current = await prisma.virtual_experiment_commands.findUnique({ where: { id: commandId } })
    } catch {
      return
    }
    if (current?.status === 'completed') return
    if (error instanceof BlackboxReconciliationPendingError) {
      if (!host.pendingProjectionReceipt(current)) return
    }
    await host.assertCurrentLease(sessionId)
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

export function assertMutableSessionImpl(this: unknown, session: VirtualSessionRow) {
    if (TERMINAL_SESSION_STATUSES.has(session.status)) {
      throw new BlackboxRunStateError('当前黑盒实验已经结束，不能继续修改', 'BLACKBOX_RUN_TERMINAL')
    }
  }

export function reuseCommandImpl<T = unknown>(this: unknown, command: VirtualExperimentCommandRow, kind: string, request: unknown): { result: T; reused: boolean } {
  const host = this as BlackboxRunnerCommandsHost;
    host.assertCommandMatches(command, kind, request)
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

export function assertCommandMatchesImpl(this: unknown, command: VirtualExperimentCommandRow, kind: string, request: unknown) {
    if (command.kind !== kind || command.requestJson !== JSON.stringify(request ?? null)) {
      throw new BlackboxRunStateError('Idempotency-Key 已用于其他黑盒命令', 'BLACKBOX_COMMAND_ID_REUSED')
    }
  }

export function isReconciliationPendingCommandImpl(this: unknown, command: VirtualExperimentCommandRow): boolean {
  const host = this as BlackboxRunnerCommandsHost;
    if (host.pendingProjectionReceipt(command)) return true
    return command?.status === 'failed'
      && safeJsonParse<{ code?: string }>(command.errorJson, {}).code === 'BLACKBOX_RECONCILIATION_PENDING'
  }

  /** 可恢复失败命令：errorJson 带 retryable=true（LLM/Provider 瞬时失败，平台副作用未发生），同 key 可续跑 */
  /**
   * 命令回执丢失 → 会话不可恢复：落终态 abandoned（不重放平台副作用），并写 refereeTrace + 日志留痕。
   * 只改变会话生命周期，不让任何被中断的命令"看起来成功了"。
   */
export async function markSessionLostCommandImpl(this: unknown, sessionId: string, commandId: string): Promise<void> {
  const host = this as BlackboxRunnerCommandsHost;
    const session = await host.getSession(sessionId)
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
export function isCrashStaleCommandImpl(this: unknown, command: VirtualExperimentCommandRow, now = Date.now()): boolean {
  const host = this as BlackboxRunnerCommandsHost;
    if (!command || command.status !== 'processing') return false
    if (host.pendingProjectionReceipt(command)) return false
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
export async function selfHealCrashStaleCommandImpl(this: unknown, sessionId: string, command: VirtualExperimentCommandRow): Promise<void> {
  const host = this as BlackboxRunnerCommandsHost;
    await host.assertCurrentLease(sessionId)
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

export function isRetryableFailedCommandImpl(this: unknown, command: VirtualExperimentCommandRow): boolean {
    if (command?.status !== 'failed') return false
    return safeJsonParse<{ retryable?: unknown }>(command.errorJson, {}).retryable === true
  }

export function isCommandOrderingBarrierImpl(this: unknown, command: VirtualExperimentCommandRow): boolean {
  const host = this as BlackboxRunnerCommandsHost;
    return command?.status === 'processing' || host.isReconciliationPendingCommand(command)
  }

export function pendingProjectionReceiptImpl(this: unknown, command: VirtualExperimentCommandRow): PendingProjectionReceipt | null {
    // 显式带类型：fallback 传 null 时会推成 null 类型，后续按字段逐个校验的分支就成了 never
    const receipt = safeJsonParse<Record<string, unknown> | null>(command?.resultJson, null)
    if (receipt?.projectionPending !== true || typeof receipt.projectionKey !== 'string'
      || !receipt.projectionKey || typeof receipt.finalProjection !== 'boolean') return null
    if (receipt.receiptKind === 'result' && receipt.platformResult && 'commandResult' in receipt) {
      return receipt as PendingProjectionReceipt
    }
    if (receipt.receiptKind === 'checkpoint' && receipt.checkpoint) return receipt as PendingProjectionReceipt
    return null
  }

export async function acquireCommandLeaseImpl(this: unknown, sessionId: string, ownerId: string): Promise<Date> {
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

export async function releaseCommandLeaseImpl(this: unknown, sessionId: string, ownerId: string) {
    try {
      await prisma.virtual_experiment_leases.deleteMany({ where: { sessionId, ownerId } })
    } catch (error) {
      if (isLeaseDatabaseBusyError(error)) throw new BlackboxDatabaseBusyError(error)
      throw error
    }
  }

export function startLeaseRenewalImpl(this: unknown, sessionId: string, ownerId: string, expiresAt: Date): LeaseContext {
  const host = this as BlackboxRunnerCommandsHost;
    const context: LeaseContext = {
      sessionId,
      ownerId,
      expiresAt: expiresAt.getTime(),
      renewal: Promise.resolve(),
      failureError: null
    }
    context.timer = setInterval(() => {
      void host.renewLease(context).catch(() => undefined)
    }, COMMAND_LEASE_RENEW_MS)
    context.timer.unref?.()
    host.leaseContexts.set(sessionId, context)
    return context
  }

export async function stopLeaseRenewalImpl(this: unknown, context: LeaseContext) {
  const host = this as BlackboxRunnerCommandsHost;
    if (context.timer) clearInterval(context.timer)
    try {
      await context.renewal
    } finally {
      if (host.leaseContexts.get(context.sessionId) === context) host.leaseContexts.delete(context.sessionId)
    }
  }

export async function cleanupLeaseImpl(this: unknown, context: LeaseContext, primaryError: unknown) {
  const host = this as BlackboxRunnerCommandsHost;
    let cleanupError: unknown
    try {
      await host.stopLeaseRenewal(context)
    } catch (error) {
      cleanupError = error
    }
    try {
      await host.releaseCommandLease(context.sessionId, context.ownerId)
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

export async function renewLeaseImpl(this: unknown, context: LeaseContext) {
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

export async function assertCurrentLeaseImpl(this: unknown, sessionId: string) {
  const host = this as BlackboxRunnerCommandsHost;
    const context = host.leaseContexts.get(sessionId)
    if (context) await host.renewLease(context)
  }

