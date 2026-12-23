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

const COMMAND_LEASE_MS = VIRTUAL_SESSION_LEASE_TTL_MS
const COMMAND_LEASE_RENEW_MS = VIRTUAL_SESSION_LEASE_RENEW_MS

function completionCtx(self: unknown): CompletionRunnerContext {
  return self as CompletionRunnerContext;
}

interface CompletionRunnerContext {
  currentTaskCompletionCheckpoint(control: PlatformControlReceipt): TaskCompletionCheckpoint | null;
  checkpointTeachingRevision(primary: unknown, fallback: unknown): number | null;
  persistTaskCompletionCheckpointAfterExternal(
    sessionId: string,
    state: StageResults,
    checkpoint: TaskCompletionCheckpoint,
  ): Promise<void>;
  taskCompletionRetryResult(
    control: PlatformControlReceipt,
    checkpoint: TaskCompletionCheckpoint,
    latestObservation: LearnerObservation | undefined,
    teachingEndResult: PlatformInteractionResult | null,
    error: unknown,
    taskCompleted?: boolean,
  ): PlatformInteractionResult;
  compactTaskEvaluation(evaluation: Record<string, unknown> | null): Record<string, unknown> | null;
  persistLearnerMemoryAfterTask(
    session: VirtualSessionRow,
    taskId: string,
    teachingSessionId: string,
    state: StageResults,
  ): Promise<void>;
  degradedFlowHome(message: string): FlowHomeSnapshot;
  compactFlowHome(home: FlowHomeSnapshot): Record<string, unknown> & {
    errors: Array<{ endpoint: string; message: string }>;
  };
  completedTaskPathResult(
    pathResult: PlatformInteractionResult,
    taskResult: PlatformInteractionResult | null,
    teachingEndResult: PlatformInteractionResult | null,
    checkpoint: TaskCompletionCheckpoint,
    flowHome?: Record<string, unknown>,
  ): PlatformInteractionResult;
}

export function assertActionAllowedImpl(this: unknown, 
    action: LearnerAction,
    latestObservation: LearnerObservation | undefined,
    control: PlatformControlReceipt
  ) {
    const completionCheckpoint = completionCtx(this).currentTaskCompletionCheckpoint(control)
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
export async function startExtensionSessionImpl(this: unknown, 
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
export async function endExtensionSessionImpl(this: unknown, 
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

export async function completeCurrentTaskImpl(this: unknown, 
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

    let checkpoint = completionCtx(this).currentTaskCompletionCheckpoint(control)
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
          teachingRevision: completionCtx(this).checkpointTeachingRevision(ended.control?.teachingRevision, control.teachingRevision),
          status: 'teaching_finalized',
          updatedAt: new Date().toISOString()
        }
        await completionCtx(this).persistTaskCompletionCheckpointAfterExternal(session.id, state, checkpoint)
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
          teachingRevision: completionCtx(this).checkpointTeachingRevision(previousRevision, control.teachingRevision),
          status: 'teaching_finalized',
          updatedAt: new Date().toISOString(),
          lastError: String(asErrorLike(error).message || '任务完成同步失败').slice(0, 1000)
        }
        await completionCtx(this).persistTaskCompletionCheckpointAfterExternal(session.id, state, checkpoint)
        return completionCtx(this).taskCompletionRetryResult(control, checkpoint, latestObservation, taskResult, error)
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
              postClassEvaluation: completionCtx(this).compactTaskEvaluation(evaluation)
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
        await completionCtx(this).persistLearnerMemoryAfterTask(session, taskId, teachingSessionId, state)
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
        teachingRevision: completionCtx(this).checkpointTeachingRevision(
          taskResult.control?.teachingRevision,
          checkpoint?.teachingRevision ?? control.teachingRevision
        ),
        status: 'task_completed',
        updatedAt: new Date().toISOString()
      }
      // 注意：检查点落库失败必须向上抛（BlackboxReconciliationPendingError），
      // 不能被上面的结算 catch 吞成「可重试结果」——否则命令回执会丢对账信号。
      await completionCtx(this).persistTaskCompletionCheckpointAfterExternal(session.id, state, checkpoint)
    }

    // 回学习台（真实用户每节课后的动作）：与路径刷新并行读取，失败不阻断路径推进。
    const homePromise = typeof adapter.getFlowHome === 'function'
      ? adapter.getFlowHome().catch((error: unknown) => completionCtx(this).degradedFlowHome(
          `/flow-home:${String(asErrorLike(error).message || error).slice(0, 200)}`
        ))
      : Promise.resolve(completionCtx(this).degradedFlowHome('adapter-missing-flow-home'))
    let pathResult: PlatformInteractionResult
    try {
      pathResult = await adapter.getPath(learningPathId)
    } catch (error: unknown) {
      await homePromise
      return completionCtx(this).taskCompletionRetryResult(
        control,
        checkpoint,
        latestObservation,
        taskResult,
        error,
        true
      )
    }
    const home = await homePromise
    const flowHome = completionCtx(this).compactFlowHome(home)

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

    return completionCtx(this).completedTaskPathResult(pathResult, taskResult, null, checkpoint, flowHome)
  }

  /** 学习台快照读取失败时的降级结构（不阻断完课主链） */

