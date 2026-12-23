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

interface EpistemicGrounding {
  sampledCorrectness?: boolean
  blockedConcept?: string | null
  errorPattern?: string | null
  masteryProb?: number
  [key: string]: unknown
}

interface BlackboxAutostepThis extends Omit<BlackboxRunnerHost, 'projectPlatformResult'> {
  context(sessionId: string, operatorId: string): Promise<{
    session: VirtualSessionRow
    state: StageResults
    adapter: PlatformUserAdapter
  }>
  act(sessionId: string, operatorId: string, action: LearnerAction): Promise<PlatformInteractionResult>
  observe(sessionId: string, operatorId: string): Promise<PlatformInteractionResult>
  executeWithFailurePersistence<T>(sessionId: string, code: string, work: () => Promise<T>): Promise<T>
  buildRefereeInput(session: VirtualSessionRow, state: StageResults): Promise<VirtualLearnerRefereeInput>
  buildActorAuditInput(session: VirtualSessionRow, state: StageResults): Promise<VirtualLearnerActorAuditInput>
  resolveEvaluatorFingerprintMeta(
    userId: string,
    agentId: string,
    definition: Pick<SkillDefinition, 'name' | 'version'>,
    fallbackPrompt: string,
    fallbackTemperature: number,
    fallbackMaxTokens: number
  ): Promise<Record<string, unknown>>
  experimentFingerprintMeta(state: StageResults): Record<string, unknown>
  reportFingerprint(input: unknown, evaluator: Record<string, unknown>): string
  visibleHistory(state: StageResults): VisibleMessage[]
  visibleLessonHistory(state: StageResults): VisibleMessage[]
  executeSimulatorSkillWithRetry(
    sessionId: string,
    definition: SkillDefinition,
    input: Record<string, unknown>,
    snapshot: ExperimentSnapshot,
    stage: 'goal' | 'teaching'
  ): Promise<SimulatorSkillOutput>
  buildLearnerMemoryForSimulator(userId: string): Promise<{
    mastered: string[]
    dueReview: string[]
    struggling: string[]
    recentCompleted: string[]
  } | null>
  buildLearnerMemoryContextForSimulator(
    userId: string,
    sessionId: string,
    stepIndex: number
  ): Promise<{
    learnerMemory: {
      mastered: string[]
      dueReview: string[]
      struggling: string[]
      recentCompleted: string[]
    } | null
    memoryRecall: MemoryRecallHint[]
  }>
  buildLearnerKnowledgeSnapshot(
    visibleTask: LearnerObservation['visibleTask'] | undefined
  ): Array<{ name: string; status: string; progress: number }>
  persistPrivateState(
    session: VirtualSessionRow,
    state: StageResults,
    stage: string,
    privateState: Record<string, unknown>,
    metadata?: {
      emotion?: unknown
      degraded?: unknown
      visibleSignal?: unknown
      stateChangeReason?: unknown
    },
    patchFresh?: (fresh: StageResults) => void
  ): Promise<void>
  retryPathGeneration(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    observed: PlatformInteractionResult,
    attempt: number,
    retryType: string | null
  ): Promise<PlatformInteractionResult>
  startExtensionSession(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    control: PlatformControlReceipt
  ): Promise<PlatformInteractionResult>
  endExtensionSession(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    control: PlatformControlReceipt
  ): Promise<PlatformInteractionResult>
  completeCurrentTask(
    session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    control: PlatformControlReceipt,
    latestObservation?: LearnerObservation,
    finalizedTeachingResult?: PlatformInteractionResult
  ): Promise<PlatformInteractionResult>
  currentTaskCompletionCheckpoint(control: PlatformControlReceipt): TaskCompletionCheckpoint | null
  assertActionAllowed(
    action: LearnerAction,
    latestObservation: LearnerObservation | undefined,
    control: PlatformControlReceipt
  ): void
  projectPlatformResult(
    session: VirtualSessionRow,
    state: StageResults,
    result: PlatformInteractionResult,
    action?: LearnerAction
  ): Promise<PlatformInteractionResult>
}

export async function refereeImpl(this: unknown, sessionId: string, operatorId: string) {
    const self = this as unknown as BlackboxAutostepThis
    const session = await self.getSession(sessionId)
    const state = parseStageResults(session.stageResults)
    if (state.experiment?.mode !== 'blackbox-api') throw new Error('当前会话不是 blackbox-api 实验')
    if (!['completed', 'abandoned', 'failed'].includes(session.status)) {
      throw new Error('黑盒实验尚未结束，不能生成终局裁判报告')
    }

    const input = await self.buildRefereeInput(session, state)
    // 指纹必须覆盖「实际生效」的模型与提示词版本（以及产生本实验的 Simulator 配置），
    // 否则管理员改了 prompt/模型后仍会复用旧报告（2026-11-21 报告口径）。
    const evaluator = await self.resolveEvaluatorFingerprintMeta(
      session.userId,
      'skill:simulation-referee',
      virtualLearnerRefereeDefinition,
      VIRTUAL_LEARNER_REFEREE_PROMPT,
      VIRTUAL_LEARNER_REFEREE_TEMPERATURE,
      VIRTUAL_LEARNER_REFEREE_MAX_TOKENS
    )
    const experimentConfig = self.experimentFingerprintMeta(state)
    const inputFingerprint = self.reportFingerprint(input, { evaluator, experiment: experimentConfig })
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

    const fresh = await self.getSession(sessionId)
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
    await self.assertCurrentLease(sessionId)
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: { stageResults: JSON.stringify(nextState), updatedAt: new Date() }
    })
    return { ...refereeRecord, reused: false }
  }

export async function actorAuditImpl(this: unknown, sessionId: string, operatorId: string) {
    const self = this as unknown as BlackboxAutostepThis
    const session = await self.getSession(sessionId)
    const state = parseStageResults(session.stageResults)
    if (state.experiment?.mode !== 'blackbox-api') throw new Error('当前会话不是 blackbox-api 实验')
    if (!['completed', 'abandoned', 'failed'].includes(session.status)) {
      throw new Error('黑盒实验尚未结束，不能生成角色保真报告')
    }

    const input = await self.buildActorAuditInput(session, state)
    const evaluator = await self.resolveEvaluatorFingerprintMeta(
      session.userId,
      'skill:simulation-actor-audit',
      virtualLearnerActorAuditorDefinition,
      VIRTUAL_LEARNER_ACTOR_AUDITOR_PROMPT,
      VIRTUAL_LEARNER_ACTOR_AUDITOR_TEMPERATURE,
      VIRTUAL_LEARNER_ACTOR_AUDITOR_MAX_TOKENS
    )
    const experimentConfig = self.experimentFingerprintMeta(state)
    const inputFingerprint = self.reportFingerprint(input, { evaluator, experiment: experimentConfig })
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

    const fresh = await self.getSession(sessionId)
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
    await self.assertCurrentLease(session.id)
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
          await self.assertCurrentLease(session.id);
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

export async function actImpl(this: unknown, sessionId: string, operatorId: string, action: LearnerAction): Promise<PlatformInteractionResult> {
    const self = this as unknown as BlackboxAutostepThis
    return self.executeWithFailurePersistence(sessionId, 'BLACKBOX_ACTION_FAILED', async () => {
      const { session, state, adapter } = await self.context(sessionId, operatorId)
      self.assertMutableSession(session)
      const control = (state.blackbox?.control || {}) as PlatformControlReceipt
      const latestObservation = state.blackbox?.publicTrace?.slice(-1)[0]?.observation as LearnerObservation | undefined
      self.assertActionAllowed(action, latestObservation, control)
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
        result = await self.completeCurrentTask(session, state, adapter, control, latestObservation)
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
          result = await self.completeCurrentTask(session, state, adapter, control, latestObservation, nextTeachingResult)
        } else {
          result = nextTeachingResult
        }
      }

      return self.projectPlatformResult(session, state, result, action)
    })
  }

export async function autoStepImpl(this: unknown, sessionId: string, operatorId: string): Promise<{ action?: LearnerAction; result: PlatformInteractionResult; waitingForObservation?: boolean }> {
    const self = this as unknown as BlackboxAutostepThis
    return self.executeWithFailurePersistence(sessionId, 'BLACKBOX_STEP_FAILED', async () => {
      const { session, state, adapter } = await self.context(sessionId, operatorId)
      self.assertMutableSession(session)
      const latest = state.blackbox?.publicTrace?.slice(-1)[0]?.observation
      const control = (state.blackbox?.control || {}) as PlatformControlReceipt
      if (self.currentTaskCompletionCheckpoint(control)) {
        const action: LearnerAction = { type: 'confirm_complete' }
        return { action, result: await self.act(sessionId, operatorId, action) }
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
          extensionResult = await self.startExtensionSession(session, state, adapter, control)
        } catch (error) {
          // 永久性失败（平台守卫 400 等）：取消延伸意图继续实验——延伸是一期观测功能，
          // 不值得用整场实验陪葬；瞬态失败照旧抛出，走可恢复重试通道。
          if (self.isRecoverableExecutionFailure(error)) throw error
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
            result: await self.projectPlatformResult(session, state, {
              observation: fallbackObservation,
              control: { ...control, extensionPhase: 'cancelled', extensionTaskId: null }
            }, action)
          }
        }
        return { action, result: await self.projectPlatformResult(session, state, extensionResult, action) }
      }
      const snapshot = await self.getExperimentSnapshot(session, state)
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
        const history = self.visibleHistory(state).map((item: VisibleMessage) => ({
          role: item.role === 'platform' ? 'goal_agent' : 'learner',
          content: item.content
        }))
        const output = await self.executeSimulatorSkillWithRetry(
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
            learnerMemory: await self.buildLearnerMemoryForSimulator(session.userId),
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
          await self.persistPrivateState(session, state, 'goal', output.learnerState, {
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
          return { action, result: await self.act(sessionId, operatorId, action) }
        }
        const shouldConfirm = latest.availableActions.includes('confirm_proposal') && output?.learnerState?.readyToAdvance === true
        action = {
          type: shouldConfirm ? 'confirm_proposal' : 'chat',
          text: output.reply
        }
        await self.persistPrivateState(session, state, 'goal', output.learnerState, {
          emotion: output.emotion,
          degraded: output.degraded,
          visibleSignal: output.debug?.visibleSignal,
          stateChangeReason: output.debug?.stateChangeReason
        })
      } else if (latest.stage === 'path') {
        if (!latest.visiblePath || !latest.availableActions.includes('start_learning')) {
          const observed = await self.observe(sessionId, operatorId)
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
                result: await self.retryPathGeneration(session, state, adapter, observed, attempt, retryType),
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
          return { action, result: await self.act(sessionId, operatorId, action) }
        }
        action = { type: 'start_learning', taskId: latest.visibleTask?.id }
      } else if (latest.stage === 'teaching') {
        // 延伸课（#124）：达到轮次上限直接 end_only 收束，不再多烧一轮模拟器调用。
        if (control.extensionMode && (control.extensionTurns ?? 0) >= MAX_EXTENSION_TURNS) {
          const ended = await self.endExtensionSession(session, state, adapter, control)
          return { result: await self.projectPlatformResult(session, state, ended) }
        }
        const lessonHistory = self.visibleLessonHistory(state)
        // 与 assisted 链路同口径：模型只看最近 6 条可见消息；turnIndex 仍按本课全量计。
        // 配图（images）随消息保留：模拟器模型声明 vision 时由 buildVisionContent 转成
        // image_url 内容块——黑盒 VL 因此能和真人一样"看见"课堂配图，而不只是读图注。
        const history = lessonHistory.slice(-6).map((item: VisibleMessage) => ({
          role: item.role === 'platform' ? 'teacher' : 'learner',
          content: item.content,
          ...(item.images?.length ? { images: item.images } : {})
        }))
        const knowledgeSnapshot = self.buildLearnerKnowledgeSnapshot(latest.visibleTask)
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
          turnIndex: lessonHistory.filter((item: VisibleMessage) => item.role === 'learner').length,
          resolveMisconception: (concept) => {
            const hit = findMisconceptionFor(concept)
            return hit ? { statement: hit.statement, why: hit.why ?? null, source: hit.source ?? null } : null
          },
        })
        // 稳定误区（2026-11-21）：与 assisted 同口径——受控错误命中真人误区后跨轮持有，
        // 最多 3 轮；老师在反例轮说服后，模型输出 null 即修正。
        const lessonTurn = lessonHistory.filter((item: VisibleMessage) => item.role === 'learner').length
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
        let epistemicGrounding: EpistemicGrounding | null = null
        try {
          const groundingOutput = await self.executeSimulatorSkill(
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
          epistemicGrounding = (groundingOutput as { epistemicGrounding?: EpistemicGrounding | null } | null | undefined)?.epistemicGrounding || null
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
        const output = await self.executeSimulatorSkillWithRetry(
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
            turnIndex: lessonHistory.filter((item: VisibleMessage) => item.role === 'learner').length,
            turnBudget: 18,
            ...(await self.buildLearnerMemoryContextForSimulator(session.userId, sessionId, history.length)),
            epistemicGrounding,
            frictionBudget: snapshot.frictionBudget,
            // 有待答检查点时把题目交给模拟器（不含答案键），让它按人设作答
            pendingCheckpoint: latest.visibleCheckpoint || null,
            // 收束确认面板（2026-12-10）：平台给出完成信号时，虚拟学习者和真人一样
            // 先看这张卡再表态；acceptClosure 是后续结算动作的唯一凭据。
            ...(latest.visibleClosurePanel ? { closurePanel: latest.visibleClosurePanel } : {})
          },
          snapshot,
          'teaching'
        )
        // 延伸课（#124）：学习者在延伸段自己收束（自述做完且不再追问）→ end_only 回路径。
        if (control.extensionMode
          && output.learnerFeedback?.selfReportedTaskDone === true
          && output.learnerFeedback?.stopAsking === true) {
          const ended = await self.endExtensionSession(session, state, adapter, control)
          return { result: await self.projectPlatformResult(session, state, ended) }
        }
        // 延伸意愿（#124）：达标后仍想深入 → 不确认完成，继续陪学；
        // 上限 MAX_EXTENSION_REQUESTS 次，防止把收束点拖成无限轮（#46 的 40 轮空转教训）。
        const priorExtensionRequests = Number(
          (state.blackbox?.learnerPrivateState?.teaching as Record<string, unknown> | undefined)?.extensionRequests
        ) || 0
        const wantsExtension = latest.availableActions.includes('request_extension')
          && output.learnerFeedback?.wantsExtension === true
          && priorExtensionRequests < MAX_EXTENSION_REQUESTS
        // harness 计数用：本回合若因待答检查点而提交，记录草案如何落地
        //（兜底作答不是模拟器的判断，会系统性制造答错样本，必须可计数——见 blackbox-checkpoint）
        const checkpointDraftResolution = latest.visibleCheckpoint
          ? resolveCheckpointDraft(latest.visibleCheckpoint, output.checkpointAnswer)
          : null
        // 结算只认收束面板表态（acceptClosure），不再保留「没看到卡也能靠自评做完 +
        // 别问了结算」的兜底——那正是 2026-12-10 走查里绕过面板的路径：面板没下发，
        // 学习者凭一句自评就被扣成完成。没看到卡就不结算，继续走教学回合。
        const closurePanelVisible = latest.visibleClosurePanel?.visible === true
        const closureAccepted = output.acceptClosure === true
        action = latest.visibleCheckpoint
          ? buildCheckpointAction(latest.visibleCheckpoint, output.checkpointAnswer)
          : wantsExtension
            ? { type: 'request_extension', text: output.reply }
            : latest.availableActions.includes('confirm_complete')
              && closurePanelVisible
              && closureAccepted
              ? { type: 'confirm_complete' }
              : output.shouldEnd === true
                && output.endReason !== 'task-done'
                && latest.availableActions.includes('abandon')
                ? {
                    type: 'abandon',
                    reason: `learner-exited:${output.endReason || 'other'}:${String(output.reply || '').slice(0, 80)}`
                  }
              : output.learnerState?.wantsHint
                ? { type: 'request_hint', text: output.reply }
              : output.learnerState?.wantsWorkedExample
                ? { type: 'request_example', text: output.reply }
                : { type: 'chat', text: output.reply }
        await self.persistPrivateState(session, state, 'teaching', {
          ...output.learnerState,
          learnerFeedback: output.learnerFeedback,
          epistemicGrounding,
          // 课后记忆提炼器从私有轨迹的 state.reply 取学习者原话（外部审计 P1-6）：
          // 旧实现只存 learnerState，trace 里 reply 恒空，curator 只能对数值自评做断言。
          reply: output.reply,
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

      return { action, result: await self.act(sessionId, operatorId, action) }
    })
  }

export async function contextImpl(this: unknown, sessionId: string, operatorId: string) {
    const self = this as unknown as BlackboxAutostepThis
    const session = await self.getSession(sessionId)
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

