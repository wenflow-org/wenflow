import { refereeImpl, actorAuditImpl, actImpl, autoStepImpl, contextImpl } from './blackbox-runner.autostep';
import { persistImpl, currentTraceSequenceImpl, serializeBoundedStageResultsImpl, projectPlatformResultImpl, journalProjectionReceiptImpl, journalCheckpointReceiptImpl, projectionSequenceImpl, reconciliationPendingErrorImpl, tryResolveOrderingBarrierImpl, completeCommandImpl, recordCommandFailureImpl, assertMutableSessionImpl, reuseCommandImpl, assertCommandMatchesImpl, isReconciliationPendingCommandImpl, markSessionLostCommandImpl, isCrashStaleCommandImpl, selfHealCrashStaleCommandImpl, isRetryableFailedCommandImpl, isCommandOrderingBarrierImpl, pendingProjectionReceiptImpl, acquireCommandLeaseImpl, releaseCommandLeaseImpl, startLeaseRenewalImpl, stopLeaseRenewalImpl, cleanupLeaseImpl, renewLeaseImpl, assertCurrentLeaseImpl } from './blackbox-runner.commands';
import { assertActionAllowedImpl, startExtensionSessionImpl, endExtensionSessionImpl, completeCurrentTaskImpl } from './blackbox-runner.completion';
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
import type { LearningStateSessionTimelineEntry } from '../../services/learning/learning-state-types'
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

const COMMAND_LEASE_MS = VIRTUAL_SESSION_LEASE_TTL_MS
const COMMAND_LEASE_RENEW_MS = VIRTUAL_SESSION_LEASE_RENEW_MS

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
    /* abandon（运营终止实验）是终局动作，不依赖客户端见过的轨迹内容。
       2026-12-12 走查：自动驾驶每步跑 2–5 分钟、轨迹持续前移，运营点「终止实验」
       排队到当前步结束后必然撞上 TRACE_SEQUENCE_MISMATCH，终止永远失败且要重试。
       只对 abandon 放行轨迹前移：动作语义仍是「以最新状态立即终止」。 */
    allowTraceDrift?: boolean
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
          if (!options.allowTraceDrift && currentTraceCount !== options.expectedTraceCount) {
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
      return await this.projectPlatformResult(session, state, result) as unknown as PlatformInteractionResult
    })
  }

  /**
   * 只读已落库的最新双评估（2026-12-11）：评审页打开已有报告时不再走 POST 的幂等检查，
   * 直接读 blackbox JSON 里的 refereeReports / actorAuditReports。
   */
  async getStoredReports(sessionId: string) {
    const session = await this.getSession(sessionId)
    const state = parseStageResults(session.stageResults)
    assertBlackboxSessionMode(state)
    const platform = this.latestRefereeReport(state)
    const actor = this.latestActorAuditReport(state)
    return {
      platform: platform ? { ...platform, reused: true } : null,
      actor: actor ? { ...actor, reused: true } : null
    }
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
      refereeTrace: this.compactTrace(state.blackbox?.refereeTrace || [], 120).map((entry: BlackboxRefereeTraceEntry) => ({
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
          entries: platformTimeline.map((entry: LearningStateSessionTimelineEntry) => ({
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

  referee(...args: Parameters<OmitThisParameter<typeof refereeImpl>>) { return refereeImpl.apply(this, args); }
  actorAudit(...args: Parameters<OmitThisParameter<typeof actorAuditImpl>>) { return actorAuditImpl.apply(this, args); }
  act(...args: Parameters<OmitThisParameter<typeof actImpl>>) { return actImpl.apply(this, args); }
  autoStep(...args: Parameters<OmitThisParameter<typeof autoStepImpl>>) { return autoStepImpl.apply(this, args); }
  private context(...args: Parameters<OmitThisParameter<typeof contextImpl>>) { return contextImpl.apply(this, args); }
  private persist(...args: Parameters<OmitThisParameter<typeof persistImpl>>) { return persistImpl.apply(this, args); }
  private currentTraceSequence(...args: Parameters<OmitThisParameter<typeof currentTraceSequenceImpl>>) { return currentTraceSequenceImpl.apply(this, args); }
  private serializeBoundedStageResults(...args: Parameters<OmitThisParameter<typeof serializeBoundedStageResultsImpl>>) { return serializeBoundedStageResultsImpl.apply(this, args); }
  private projectPlatformResult(...args: Parameters<OmitThisParameter<typeof projectPlatformResultImpl>>) { return projectPlatformResultImpl.apply(this, args); }
  private journalProjectionReceipt(...args: Parameters<OmitThisParameter<typeof journalProjectionReceiptImpl>>) { return journalProjectionReceiptImpl.apply(this, args); }
  private journalCheckpointReceipt(...args: Parameters<OmitThisParameter<typeof journalCheckpointReceiptImpl>>) { return journalCheckpointReceiptImpl.apply(this, args); }
  private projectionSequence(...args: Parameters<OmitThisParameter<typeof projectionSequenceImpl>>) { return projectionSequenceImpl.apply(this, args); }
  private reconciliationPendingError(...args: Parameters<OmitThisParameter<typeof reconciliationPendingErrorImpl>>) { return reconciliationPendingErrorImpl.apply(this, args); }
  private tryResolveOrderingBarrier(...args: Parameters<OmitThisParameter<typeof tryResolveOrderingBarrierImpl>>) { return tryResolveOrderingBarrierImpl.apply(this, args); }
  private completeCommand(...args: Parameters<OmitThisParameter<typeof completeCommandImpl>>) { return completeCommandImpl.apply(this, args); }
  private recordCommandFailure(...args: Parameters<OmitThisParameter<typeof recordCommandFailureImpl>>) { return recordCommandFailureImpl.apply(this, args); }
  private assertMutableSession(...args: Parameters<OmitThisParameter<typeof assertMutableSessionImpl>>) { return assertMutableSessionImpl.apply(this, args); }
  private reuseCommand<T>(command: VirtualExperimentCommandRow, kind: string, request: unknown): { result: T; reused: boolean } {
    return reuseCommandImpl.call(this, command, kind, request) as { result: T; reused: boolean };
  }
  private assertCommandMatches(...args: Parameters<OmitThisParameter<typeof assertCommandMatchesImpl>>) { return assertCommandMatchesImpl.apply(this, args); }
  private isReconciliationPendingCommand(...args: Parameters<OmitThisParameter<typeof isReconciliationPendingCommandImpl>>) { return isReconciliationPendingCommandImpl.apply(this, args); }
  private markSessionLostCommand(...args: Parameters<OmitThisParameter<typeof markSessionLostCommandImpl>>) { return markSessionLostCommandImpl.apply(this, args); }
  private isCrashStaleCommand(...args: Parameters<OmitThisParameter<typeof isCrashStaleCommandImpl>>) { return isCrashStaleCommandImpl.apply(this, args); }
  private selfHealCrashStaleCommand(...args: Parameters<OmitThisParameter<typeof selfHealCrashStaleCommandImpl>>) { return selfHealCrashStaleCommandImpl.apply(this, args); }
  private isRetryableFailedCommand(...args: Parameters<OmitThisParameter<typeof isRetryableFailedCommandImpl>>) { return isRetryableFailedCommandImpl.apply(this, args); }
  private isCommandOrderingBarrier(...args: Parameters<OmitThisParameter<typeof isCommandOrderingBarrierImpl>>) { return isCommandOrderingBarrierImpl.apply(this, args); }
  private pendingProjectionReceipt(...args: Parameters<OmitThisParameter<typeof pendingProjectionReceiptImpl>>) { return pendingProjectionReceiptImpl.apply(this, args); }
  private acquireCommandLease(...args: Parameters<OmitThisParameter<typeof acquireCommandLeaseImpl>>) { return acquireCommandLeaseImpl.apply(this, args); }
  private releaseCommandLease(...args: Parameters<OmitThisParameter<typeof releaseCommandLeaseImpl>>) { return releaseCommandLeaseImpl.apply(this, args); }
  private startLeaseRenewal(...args: Parameters<OmitThisParameter<typeof startLeaseRenewalImpl>>) { return startLeaseRenewalImpl.apply(this, args); }
  private stopLeaseRenewal(...args: Parameters<OmitThisParameter<typeof stopLeaseRenewalImpl>>) { return stopLeaseRenewalImpl.apply(this, args); }
  private cleanupLease(...args: Parameters<OmitThisParameter<typeof cleanupLeaseImpl>>) { return cleanupLeaseImpl.apply(this, args); }
  private renewLease(...args: Parameters<OmitThisParameter<typeof renewLeaseImpl>>) { return renewLeaseImpl.apply(this, args); }
  private assertCurrentLease(...args: Parameters<OmitThisParameter<typeof assertCurrentLeaseImpl>>) { return assertCurrentLeaseImpl.apply(this, args); }
  private assertActionAllowed(...args: Parameters<OmitThisParameter<typeof assertActionAllowedImpl>>) { return assertActionAllowedImpl.apply(this, args); }
  private startExtensionSession(...args: Parameters<OmitThisParameter<typeof startExtensionSessionImpl>>) { return startExtensionSessionImpl.apply(this, args); }
  private endExtensionSession(...args: Parameters<OmitThisParameter<typeof endExtensionSessionImpl>>) { return endExtensionSessionImpl.apply(this, args); }
  private completeCurrentTask(...args: Parameters<OmitThisParameter<typeof completeCurrentTaskImpl>>) { return completeCurrentTaskImpl.apply(this, args); }
  private degradedFlowHome(message: string): FlowHomeSnapshot { return degradedFlowHomeImpl(this as unknown as BlackboxRunnerHost, message) }
  private compactTaskEvaluation(evaluation: Record<string, unknown> | null): Record<string, unknown> | null { return compactTaskEvaluationImpl(this as unknown as BlackboxRunnerHost, evaluation) }
  private numberOrNull(value: unknown): number | null { return numberOrNullImpl(this as unknown as BlackboxRunnerHost, value) }
  private compactFlowHome(home: FlowHomeSnapshot): Record<string, unknown> & {
    errors: Array<{ endpoint: string; message: string }>
  } { return compactFlowHomeImpl(this as unknown as BlackboxRunnerHost, home) }
  private currentTaskCompletionCheckpoint(control: PlatformControlReceipt): TaskCompletionCheckpoint | null { return currentTaskCompletionCheckpointImpl(this as unknown as BlackboxRunnerHost, control) }
  private checkpointTeachingRevision(primary: unknown, fallback: unknown): number | null { return checkpointTeachingRevisionImpl(this as unknown as BlackboxRunnerHost, primary, fallback) }
  private async persistLearnerMemoryAfterTask(
    session: VirtualSessionRow,
    taskId: string,
    teachingSessionId: string,
    state: StageResults
  ): Promise<void> { return persistLearnerMemoryAfterTaskImpl(this as unknown as BlackboxRunnerHost, session, taskId, teachingSessionId, state) }
  private async runMemoryCurator(
    session: VirtualSessionRow,
    state: StageResults,
    teachingSessionId: string,
    task: { title: string; linkedConcept?: string | null; acceptanceCriteria?: string | null } | null,
    trace: Array<Record<string, unknown>> | null
  ): Promise<{
    masteredConcepts: Array<{ name: string; evidence: string; confidence: number }>;
    struggleConcepts: Array<{ name: string; blocker: string; severity: string }>;
    selfCalibration: string;
    selfCalibrationBias: 'accurate' | 'overestimate' | 'underestimate' | 'unknown';
    memoryDelta: string;
    transferEvidence: import('../../skills/simulation-memory-curate').TransferEvidence[];
  } | null> { return runMemoryCuratorImpl(this as unknown as BlackboxRunnerHost, session, state, teachingSessionId, task, trace) }
  private async buildFallbackTurnSequence(teachingSessionId: string): Promise<Array<Record<string, unknown>>> { return buildFallbackTurnSequenceImpl(this as unknown as BlackboxRunnerHost, teachingSessionId) }
  private buildLearnerKnowledgeSnapshot(
    visibleTask: LearnerObservation['visibleTask'] | undefined
  ): Array<{ name: string; status: string; progress: number }> { return buildLearnerKnowledgeSnapshotImpl(this as unknown as BlackboxRunnerHost, visibleTask) }
  private async buildLearnerMemoryForSimulator(
    userId: string
  ): Promise<{
    mastered: string[];
    dueReview: string[];
    struggling: string[];
    recentCompleted: string[];
  } | null> { return buildLearnerMemoryForSimulatorImpl(this as unknown as BlackboxRunnerHost, userId) }
  private async buildLearnerMemoryContextForSimulator(
    userId: string,
    sessionId: string,
    stepIndex: number
  ): Promise<{ learnerMemory: { mastered: string[]; dueReview: string[]; struggling: string[]; recentCompleted: string[] } | null; memoryRecall: MemoryRecallHint[] }> { return buildLearnerMemoryContextForSimulatorImpl(this as unknown as BlackboxRunnerHost, userId, sessionId, stepIndex) }
  private async persistTaskCompletionCheckpoint(
    sessionId: string,
    state: StageResults,
    checkpoint: TaskCompletionCheckpoint,
    projectionKey?: string
  ) { return persistTaskCompletionCheckpointImpl(this as unknown as BlackboxRunnerHost, sessionId, state, checkpoint, projectionKey) }
  private async persistTaskCompletionCheckpointAfterExternal(
    sessionId: string,
    state: StageResults,
    checkpoint: TaskCompletionCheckpoint
  ) { return persistTaskCompletionCheckpointAfterExternalImpl(this as unknown as BlackboxRunnerHost, sessionId, state, checkpoint) }
  private taskCompletionRetryResult(
    control: PlatformControlReceipt,
    checkpoint: TaskCompletionCheckpoint,
    latestObservation: LearnerObservation | undefined,
    teachingEndResult: PlatformInteractionResult | null,
    error: unknown,
    taskCompleted = false
  ): PlatformInteractionResult { return taskCompletionRetryResultImpl(this as unknown as BlackboxRunnerHost, control, checkpoint, latestObservation, teachingEndResult, error, taskCompleted) }
  private async retryPathGeneration(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    observed: PlatformInteractionResult,
    attempt: number,
    retryType: string | null
  ): Promise<PlatformInteractionResult> { return retryPathGenerationImpl(this as unknown as BlackboxRunnerHost, session, state, adapter, observed, attempt, retryType) }
  private completedTaskPathResult(
    pathResult: PlatformInteractionResult,
    taskResult: PlatformInteractionResult | null,
    teachingEndResult: PlatformInteractionResult | null,
    checkpoint: TaskCompletionCheckpoint,
    flowHome?: Record<string, unknown>
  ): PlatformInteractionResult { return completedTaskPathResultImpl(this as unknown as BlackboxRunnerHost, pathResult, taskResult, teachingEndResult, checkpoint, flowHome) }
  private async executeWithFailurePersistence<T>(sessionId: string, code: string, work: () => Promise<T>): Promise<T> { return executeWithFailurePersistenceImpl(this as unknown as BlackboxRunnerHost, sessionId, code, work) }
  private async persistUnexpectedFailure(sessionId: string, code: string, error: unknown) { return persistUnexpectedFailureImpl(this as unknown as BlackboxRunnerHost, sessionId, code, error) }

  private visibleHistory(state: StageResults): VisibleMessage[] { return visibleHistoryImpl(this as unknown as BlackboxRunnerHost, state) }
  private visibleLessonHistory(state: StageResults): VisibleMessage[] { return visibleLessonHistoryImpl(this as unknown as BlackboxRunnerHost, state) }
  private latestRefereeReport(state: StageResults) { return latestRefereeReportImpl(this as unknown as BlackboxRunnerHost, state) }
  private latestActorAuditReport(state: StageResults) { return latestActorAuditReportImpl(this as unknown as BlackboxRunnerHost, state) }
  private teachingSessionIds(state: StageResults): string[] { return teachingSessionIdsImpl(this as unknown as BlackboxRunnerHost, state) }
  private async assertSyntheticUserBinding(session: VirtualSessionRow) { return assertSyntheticUserBindingImpl(this as unknown as BlackboxRunnerHost, session) }
  private displayPlatformMetrics(metrics: { lss: number; ktl: number; lf: number; lsb: number }) { return displayPlatformMetricsImpl(this as unknown as BlackboxRunnerHost, metrics) }
  private actorStateTimeline(state: StageResults) { return actorStateTimelineImpl(this as unknown as BlackboxRunnerHost, state) }
  private displayActorMetric(value: unknown): number | null { return displayActorMetricImpl(this as unknown as BlackboxRunnerHost, value) }
  private timelineText(value: unknown, limit: number): string | null { return timelineTextImpl(this as unknown as BlackboxRunnerHost, value, limit) }
  private async buildRefereeInput(session: VirtualSessionRow, state: StageResults): Promise<VirtualLearnerRefereeInput> { return buildRefereeInputImpl(this as unknown as BlackboxRunnerHost, session, state) }
  private async buildRefereeStoryMeta(session: VirtualSessionRow, state: StageResults): Promise<RefereeStoryMeta | null> { return buildRefereeStoryMetaImpl(this as unknown as BlackboxRunnerHost, session, state) }
  private async buildRefereeMetricCompleteness(session: VirtualSessionRow, state: StageResults): Promise<RefereeMetricCompleteness> { return buildRefereeMetricCompletenessImpl(this as unknown as BlackboxRunnerHost, session, state) }
  private async buildActorAuditInput(session: VirtualSessionRow, state: StageResults): Promise<VirtualLearnerActorAuditInput> { return buildActorAuditInputImpl(this as unknown as BlackboxRunnerHost, session, state) }
  private buildSharedAuditTrace(session: VirtualSessionRow, state: StageResults) { return buildSharedAuditTraceImpl(this as unknown as BlackboxRunnerHost, session, state) }
  private compactTrace<T>(items: T[], limit: number, head = Math.floor(limit / 2)): T[] { return compactTraceImpl(this as unknown as BlackboxRunnerHost, items, limit, head) }
  private compactLearnerPrivateStateTrace(raw: unknown): Array<Record<string, unknown>> { return compactLearnerPrivateStateTraceImpl(this as unknown as BlackboxRunnerHost, raw) }
  private async resolveEvaluatorFingerprintMeta(
    userId: string,
    agentId: string,
    definition: Pick<SkillDefinition, 'name' | 'version'>,
    fallbackPrompt: string,
    fallbackTemperature: number,
    fallbackMaxTokens: number
  ) { return resolveEvaluatorFingerprintMetaImpl(this as unknown as BlackboxRunnerHost, userId, agentId, definition, fallbackPrompt, fallbackTemperature, fallbackMaxTokens) }
  private experimentFingerprintMeta(state: StageResults) { return experimentFingerprintMetaImpl(this as unknown as BlackboxRunnerHost, state) }
  private reportFingerprint(input: unknown, evaluator: Record<string, unknown>) { return reportFingerprintImpl(this as unknown as BlackboxRunnerHost, input, evaluator) }
  private valueFingerprint(value: unknown) { return valueFingerprintImpl(this as unknown as BlackboxRunnerHost, value) }
  private sanitizeObservation(value: unknown): LearnerObservation { return sanitizeObservationImpl(this as unknown as BlackboxRunnerHost, value) }
  private sanitizeDiagnostic(value: unknown): Record<string, unknown> | null { return sanitizeDiagnosticImpl(this as unknown as BlackboxRunnerHost, value) }
  private sanitizeAuditValue(value: unknown, depth: number): unknown { return sanitizeAuditValueImpl(this as unknown as BlackboxRunnerHost, value, depth) }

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


  private async getExperimentSnapshot(session: VirtualSessionRow, state: StageResults): Promise<ExperimentSnapshot> { return getExperimentSnapshotImpl(this as unknown as BlackboxRunnerHost, session, state) }
  private async captureCurrentExperimentSnapshot(session: VirtualSessionRow, state: StageResults): Promise<ExperimentSnapshot> { return captureCurrentExperimentSnapshotImpl(this as unknown as BlackboxRunnerHost, session, state) }
  private async captureSimulatorExperimentSnapshot(
    routingUserId: string | undefined,
    capturedAt: string,
    input: { actorProfile: Record<string, unknown>; story: Record<string, unknown> | null; frictionBudget: string; modelOverride?: string | null }
  ): Promise<ExperimentSnapshot> { return captureSimulatorExperimentSnapshotImpl(this as unknown as BlackboxRunnerHost, routingUserId, capturedAt, input) }
  private async resolveSimulatorPrompts() { return resolveSimulatorPromptsImpl(this as unknown as BlackboxRunnerHost) }
  private sanitizeSimulatorRoute(route: ResolvedRoute, modelOverride?: string | null) { return sanitizeSimulatorRouteImpl(this as unknown as BlackboxRunnerHost, route, modelOverride) }
  private replaySafeEndpoint(rawEndpoint: string) { return replaySafeEndpointImpl(this as unknown as BlackboxRunnerHost, rawEndpoint) }
  private cloneExperimentSnapshot(snapshot: ExperimentSnapshot, capturedAt: string, input: {
    actorProfile: Record<string, unknown>
    story: Record<string, unknown> | null
    frictionBudget: string
  }) { return cloneExperimentSnapshotImpl(this as unknown as BlackboxRunnerHost, snapshot, capturedAt, input) }
  private assertReplayableExperimentSnapshot(snapshot: ExperimentSnapshot) { return assertReplayableExperimentSnapshotImpl(this as unknown as BlackboxRunnerHost, snapshot) }
  private simulatorRuntime(snapshot: ExperimentSnapshot, stage: 'goal' | 'teaching') { return simulatorRuntimeImpl(this as unknown as BlackboxRunnerHost, snapshot, stage) }
  private async executeSimulatorSkill(definition: SkillDefinition, input: Record<string, unknown>, snapshot: ExperimentSnapshot, stage: 'goal' | 'teaching'): Promise<SimulatorSkillOutput> { return executeSimulatorSkillImpl(this as unknown as BlackboxRunnerHost, definition, input, snapshot, stage) }
  private async executeSimulatorSkillWithRetry(
    sessionId: string,
    definition: SkillDefinition,
    input: Record<string, unknown>,
    snapshot: ExperimentSnapshot,
    stage: 'goal' | 'teaching'
  ): Promise<SimulatorSkillOutput> { return executeSimulatorSkillWithRetryImpl(this as unknown as BlackboxRunnerHost, sessionId, definition, input, snapshot, stage) }
  private isRetryableSimulatorError(error: unknown): boolean { return isRetryableSimulatorErrorImpl(this as unknown as BlackboxRunnerHost, error) }
  private isRecoverableExecutionFailure(error: unknown): boolean { return isRecoverableExecutionFailureImpl(this as unknown as BlackboxRunnerHost, error) }
  private async markSimulatorDegraded(sessionId: string, stage: 'goal' | 'teaching', error: unknown) { return markSimulatorDegradedImpl(this as unknown as BlackboxRunnerHost, sessionId, stage, error) }

  private async getSession(sessionId: string) {
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) throw new Error('模拟会话不存在')
    return session
  }
}

export default new BlackboxVirtualLearnerRunner()

