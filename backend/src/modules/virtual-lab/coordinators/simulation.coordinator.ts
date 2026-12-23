/**
 * Simulation Orchestrator - 模拟流程协调器
 * 
 * 负责协调虚拟用户模拟的完整流程：
 * - Goal对话阶段：VirtualLearnerSimulationAgent ↔ GoalConversationService
 * - Path生成阶段：调用PathOrchestrator
 * - Learning阶段：调用AITeachingService
 */

import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../../../utils/logger';
import prisma from '../../../config/database';
import { withTransaction } from '../../../utils/with-transaction';
import { type GoalPathRequest } from '../../../coordinators/path.coordinator';
import aiTeachingOrchestrator from '../../../services/ai-teaching/AITeachingCoordinator';
import { executeSkill, virtualLearnerGoalDialogueSimulatorDefinition } from '../../../skills';
import type { GoalLearnerSimulationOutput } from '../../../skills/simulation-goal-dialogue';
import { type FrictionBudget } from '../../../skills/virtual-learner-shared';
import {
} from '../../../modules/virtual-lab/story-demand';
import { safeJsonParse } from '../../../utils/safe-json';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { resolveSessionBudget } from '../../../modules/virtual-lab/session-budget';
import { boundSimulationLog } from '../../../services/platform/simulation-log-buffer';
import {
  appendSessionLogs,
  loadSessionLogs,
  replaceSessionLogs
} from '../../../services/platform/virtual-session-log-store';
import { now as clockNow } from '../../../core/clock';
import type { LeaseClientLike } from '../../../modules/virtual-lab/vlab-types';
import type {
  SimulationMilestone,
  SimulatorSkillOutput,
  StageResults,
  StuckClosureAttributionRecord,
  VirtualSessionWithProfile
} from '../../../modules/virtual-lab/vlab-types';
import type { 
  SimulationContext,
  SimulationStepResult,
  SimulationLogEntry,
  VirtualLearnerProfile,
  VirtualLearnerProfileData,
  LearnerLatentState,
  AssistedLeaseContext,
  SimulationOrchestratorInput,
  AutoLoopOptions,
  RunFullOptions,
  ConversationHistoryItem
} from './simulation.types';
import {
  COORDINATOR_ID,
  ASSISTED_SESSION_LEASE_MS,
  ASSISTED_SESSION_LEASE_RENEW_MS,
  LEARN_UPSTREAM_RETRY_ATTEMPTS,
  LEARN_UPSTREAM_RETRY_DELAY_MS,
  WORK_SETTLE_TIMEOUT_MS
} from './simulation.constants';
import {
  buildProgressAfterTaskCompletion,
  isRetryableLearnUpstreamError,
  isAbortLikeLearnError,
  isRequestAborted,
  isTeachingSessionStaleError,
  isTerminalTeachingSessionConflictError,
  attachStaleRetryContext,
  boundTaskCompletionError,
  parseStageResultsPayload,
  buildGoalVisibleContext,
  buildLessonOpeningHistory
} from './simulation.helpers';
import {
  detectStaleRunningSession,
  renewSessionLease,
  acquireSessionLease,
  releaseSessionLease
} from './simulation.lease';
import { buildAssistedLearnerMemory } from './simulation.memory';
import {
  waitForPathReady as pathPhaseWaitForPathReady,
  buildGoalPathRequest as pathPhaseBuildGoalPathRequest,
  advanceToPathGeneration as pathPhaseAdvanceToPathGeneration,
  retryPathGeneration as pathPhaseRetryPathGeneration,
  reviewPathProposal as pathPhaseReviewPathProposal,
  acceptPathReview as pathPhaseAcceptPathReview,
  replanPathFromReview as pathPhaseReplanPathFromReview,
  resolvePathReview as pathPhaseResolvePathReview,
} from './simulation.path-phase';
import type { GoalPathConversationSnapshot } from './simulation.path-phase';
import {
  startLearningPhase as learnPhaseStartLearningPhase,
  finalizePathCompletion as learnPhaseFinalizePathCompletion,
  executeLearningStep as learnPhaseExecuteLearningStep,
  executeAutoLearning as learnPhaseExecuteAutoLearning,
  emergencyStopLearning as learnPhaseEmergencyStopLearning,
  requestStopLearning as learnPhaseRequestStopLearning,
  restartPathPhase as learnPhaseRestartPathPhase,
  restartLearningPhase as learnPhaseRestartLearningPhase,
  findFirstRunnableTaskId as learnPhaseFindFirstRunnableTaskId,
  generateWrapupForSession as learnPhaseGenerateWrapupForSession,
} from './simulation.learn-phase';
import { isTeachingTurnHiccupError } from './simulation.learn-phase';
import { appendStuckAttributionEntry } from './simulation.learn.steps';
import {
  completeCheckpointedSimulationTask as execPhaseCompleteCheckpointedSimulationTask,
  executeSingleStep as execPhaseExecuteSingleStep,
  executeAutoLoop as execPhaseExecuteAutoLoop,
  executeFullSession as execPhaseExecuteFullSession,
} from './simulation.execution';
export {
  VirtualSessionLeaseBusyError,
  VirtualSessionLeaseLostError,
  VirtualSessionDatabaseBusyError
} from './simulation.errors';
export type {
  SimulationOrchestratorInput,
  AutoLoopOptions,
  RunFullOptions,
  AssistedLeaseContext
} from './simulation.types';

/** Path 评审护栏（MAX_PATH_REPLANS / shouldForceAcceptPathReview）已迁至 simulation.path-phase，此处 re-export 维持既有 import 路径 */
export { shouldForceAcceptPathReview } from './simulation.path-phase';

/**
 * 教学回合「模型抖动」的步骤级兜底重试参数（新发现问题 #3）。
 *
 * 背景：`TEACHING_TURN_REPLY_MISSING` 之类结构化校验失败在 prompt 级已重试 2 次
 * （见 skills/teaching-turn 的 retryStrategy），失败后抛出的错误**不匹配**
 * `isRetryableLearnUpstreamError` 的正则，于是 `retryLearnUpstream` 一次即抛 →
 * 整个助手会话被标记 `failed`（终局，需人工续跑）。实测约 1/3 跑数受影响。
 *
 * 处置：在步骤层再做至多 2 次短退避重试；仍失败则**暂停本回合（不终局）**，
 * 保留同一 task 供下一次 `advance-day runTasks` 重试。
 */
const TEACHING_TURN_STEP_RETRY_ATTEMPTS = 2;
const TEACHING_TURN_STEP_RETRY_DELAY_MS = 1500;

export { isTeachingTurnHiccupError } from './simulation.learn-phase';

/**
 * 教学检查点消费（assisted 链路）——纯函数决策 + 结果归一化。
 *
 * 背景：`executeLearningStep`（`POST /advance-day` 的 `runTasks:true` 路径）此前只把学习者的
 * 聊天回复交给 `processStudentMessage`，**从不读取** `getSessionDetail` 暴露的
 * `pendingCheckpoint`、也从不调用 `submitCheckpoint`。结果：一旦教学系统出题，
 * 待答检查点永远挂着，`learner_evidence(type='checkpoint:result')`（成功带传感器的输入）
 * 一条也不会写。黑盒链路已用 `buildCheckpointAction` 做对了（见 virtual-lab/blackbox-*），
 * 这里按同思路抽出纯函数，便于单测覆盖 assisted 路径。
 */

type ProcessTeachingTurnResult = Awaited<ReturnType<typeof aiTeachingOrchestrator.processStudentMessage>>;
type CheckpointSubmitOutcome = Awaited<ReturnType<typeof aiTeachingOrchestrator.submitCheckpoint>>;

/** getSessionDetail 返回的待答检查点（答案键已被教学协调器剥离）。 */
export * from './simulation.checkpoint-helpers';
import {
  resolveCheckpointSubmitAction,
  normalizeCheckpointSubmitTurn,
  normalizeProcessTeachingTurn,
  type NormalizedTeachingTurn,
  type RunTeachingTurnParams,
} from './simulation.checkpoint-helpers';
import {
  addSessionLogImpl,
  countSessionLogsByPhaseImpl,
  addSessionLogsImpl,
  updateSessionStatusImpl,
  updateStageResultsImpl,
  appendStuckAttributionImpl,
  updateTeachingStatePreservingControlFlagsImpl,
  persistLearningFailureImpl,
  persistTeachingPauseMarkerImpl,
  clearTeachingPauseMarkerImpl,
  resetSessionRuntimeImpl,
} from './simulation.session-persistence';

class SimulationOrchestrator {  readonly id = COORDINATOR_ID;
  private readonly sessionLocks = new Map<string, Promise<void>>();
  private readonly sessionLeaseContext = new AsyncLocalStorage<AssistedLeaseContext>();

  async runLeasedExclusive<T>(
    sessionId: string,
    work: (assertLeaseOwned: (leaseClient?: LeaseClientLike) => Promise<void>) => Promise<T>,
    options: { skipFinalLeaseCheck?: boolean } = {}
  ): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) || Promise.resolve();
    let releaseQueue!: () => void;
    const current = new Promise<void>(resolve => { releaseQueue = resolve; });
    const queued = previous.then(() => current);
    this.sessionLocks.set(sessionId, queued);

    await previous;
    const ownerId = `assisted_${uuidv4()}`;
    let acquiredExpiresAt: Date;
    try {
      acquiredExpiresAt = await acquireSessionLease(sessionId, ownerId);
    } catch (error) {
      releaseQueue();
      if (this.sessionLocks.get(sessionId) === queued) this.sessionLocks.delete(sessionId);
      throw error;
    }
    await detectStaleRunningSession(sessionId);

    let rejectLeaseFailure!: (error: unknown) => void;
    const leaseFailurePromise = new Promise<never>((_, reject) => {
      rejectLeaseFailure = reject;
    });
    const context = {
      sessionId,
      ownerId,
      expiresAt: acquiredExpiresAt.getTime(),
      renewal: Promise.resolve(),
      failureError: null,
      assertLeaseOwned: async () => undefined
    } as AssistedLeaseContext;
    const markLeaseFailure = (error: unknown) => {
      if (context.failureError) return;
      context.failureError = error;
      logger.warn('[simulation-coordinator] 模拟会话执行租约续期失败', {
        sessionId,
        ownerId,
        error: error instanceof Error ? error.message : String(error)
      });
      rejectLeaseFailure(error);
    };
    context.assertLeaseOwned = async (leaseClient = prisma) => {
      try {
        await this.renewAssistedLease(context, leaseClient);
      } catch (error) {
        markLeaseFailure(error);
        throw error;
      }
    };
    const renewalTimer = setInterval(() => {
      if (context.failureError) return;
      void context.assertLeaseOwned().catch(() => undefined);
    }, ASSISTED_SESSION_LEASE_RENEW_MS);
    renewalTimer.unref();

    const workPromise = Promise.resolve().then(() => this.sessionLeaseContext.run(
      context,
      () => work(context.assertLeaseOwned)
    ));
    let workDone = false;
    const workSettled = workPromise.then(() => undefined, () => undefined);
    void workSettled.then(() => { workDone = true; });

    let result!: T;
    let primaryError: unknown;
    let failed = false;
    try {
      result = await Promise.race([workPromise, leaseFailurePromise]);
      if (!options.skipFinalLeaseCheck) await context.assertLeaseOwned();
    } catch (error) {
      failed = true;
      primaryError = error;
    }

    clearInterval(renewalTimer);
    const cleanupPromise = (async () => {
      try {
        await context.renewal;
      } catch {
        // 续租错误已经作为主结果处理，清理仍需继续释放 owner-scoped lease。
      }
      let forceReleaseTimer: NodeJS.Timeout | undefined;
      const forceReleaseDeadline = new Promise<void>(resolve => {
        forceReleaseTimer = setTimeout(() => {
          logger.warn('[simulation-coordinator] 保护工作超过时限仍未收尾，强制放行会话队列', {
            sessionId,
            ownerId,
            timeoutMs: WORK_SETTLE_TIMEOUT_MS
          });
          resolve();
        }, WORK_SETTLE_TIMEOUT_MS);
      });
      forceReleaseTimer?.unref();
      await Promise.race([workSettled, forceReleaseDeadline]);
      if (forceReleaseTimer) clearTimeout(forceReleaseTimer);
      await releaseSessionLease(sessionId, ownerId);
    })()
      .finally(() => {
        releaseQueue();
        if (this.sessionLocks.get(sessionId) === queued) this.sessionLocks.delete(sessionId);
      });

    const logCleanupError = (cleanupError: unknown) => {
      logger.error('[simulation-coordinator] 保护工作清理失败', {
        sessionId,
        ownerId,
        error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
      });
    };

    if (failed) {
      if (primaryError === context.failureError && !workDone) {
        void cleanupPromise.catch(logCleanupError);
      } else {
        await cleanupPromise.catch(logCleanupError);
      }
      throw primaryError;
    }

    await cleanupPromise;
    return result;
  }

  // 测试直接调用入口：保持与原实例方法同名，委托给抽离后的模块函数
  private async renewSessionLease(
    sessionId: string,
    ownerId: string,
    knownExpiresAt = Date.now() + ASSISTED_SESSION_LEASE_MS,
    leaseClient: LeaseClientLike = prisma
  ) {
    return renewSessionLease(sessionId, ownerId, knownExpiresAt, leaseClient);
  }

  private async renewAssistedLease(context: AssistedLeaseContext, leaseClient: LeaseClientLike = prisma) {
    const renewal = context.renewal.then(async () => {
      if (context.failureError) throw context.failureError;
      const expiresAt = await renewSessionLease(
        context.sessionId,
        context.ownerId,
        context.expiresAt,
        leaseClient
      );
      context.expiresAt = expiresAt.getTime();
    });
    context.renewal = renewal;
    await renewal;
  }


  async assertCurrentSessionLeaseOwned(sessionId: string) {
    const context = this.sessionLeaseContext.getStore();
    if (context?.sessionId === sessionId) await context.assertLeaseOwned();
  }

  async retryLearnUpstream<T>(sessionId: string, operation: string, execute: () => Promise<T>): Promise<T> {
    // 预算来源：故事级覆盖（storyContext.budget）优先，否则角色级（profile.simulationBudget）。
    // 语义：maxRetriesPerStep = 单次上游调用的重试次数；costCeiling = 单会话累计 AI 调用
    // 上限（防无限跑的成本护栏，含重试）；两者任一耗尽即终止。解析统一走 resolveSessionBudget。
    let maxRetries = LEARN_UPSTREAM_RETRY_ATTEMPTS;
    let maxTotalCalls: number | null = null;
    try {
      const session = await this.getVirtualSession(sessionId);
      const profileData = safeJsonParse<VirtualLearnerProfileData>(session.virtual_learner_profiles.profile, {});
      const stageResults = parseStageResultsPayload(session.stageResults);
      const budget = resolveSessionBudget({ stageResults, profileData });
      maxRetries = budget.maxRetriesPerStep;
      maxTotalCalls = budget.costCeiling;
    } catch {
      // 会话尚不可用或 profile 无预算配置：沿用默认值
    }
    let lastError: unknown;
    let attempts = 0;
    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      attempts = attempt;
      // 请求级取消（客户端断开 / 上层 abort）：不再发起或重试上游调用，避免白烧预算。
      // 自动驾驶路径的 runWithContext 已剥离 abortSignal，故这里对其无影响。
      if (isRequestAborted()) {
        const err = new Error('request_aborted：请求已取消，停止 Learn 上游调用');
        (err as Error & { code?: string }).code = 'REQUEST_ABORTED';
        throw err;
      }
      // 总 AI 调用护栏：每次实际执行前检查累计值（含本次），超限即终止
      if (maxTotalCalls !== null) {
        const consumed = await this.readAiCallCount(sessionId);
        if (consumed + 1 > maxTotalCalls) {
          const err = new Error(`retry_budget_exhausted：本会话累计 AI 调用已达上限（${maxTotalCalls}），已终止。可调高预算后重试续传。`);
          (err as Error & { code?: string }).code = 'RETRY_BUDGET_EXHAUSTED';
          throw err;
        }
      }
      try {
        await this.assertCurrentSessionLeaseOwned(sessionId);
        const result = await execute();
        // 成功也计入一次 AI 调用（重试次数 + 最终成功那次）
        await this.consumeAiCall(sessionId, attempts);
        return result;
      } catch (error: unknown) {
        lastError = error;
        if (!isRetryableLearnUpstreamError(error) || attempt === maxRetries) break;
        // 失败后若已取消，不再等待/重试
        if (isRequestAborted()) break;
        logger.warn('[simulation-coordinator] Learn 上游调用失败，准备重试', {
          sessionId,
          operation,
          attempt,
          maxRetries,
          error: asErrorLike(error).message || String(error)
        });
        await new Promise(resolve => setTimeout(resolve, LEARN_UPSTREAM_RETRY_DELAY_MS * attempt));
      }
    }
    // 重试耗尽：也计入消耗（失败的重试调用）
    if (maxTotalCalls !== null) {
      await this.consumeAiCall(sessionId, attempts).catch(() => undefined);
    }
    throw lastError;
  }

  /** 读取该会话累计 AI 调用次数（stageResults.runtimeStats.aiCalls） */
  private async readAiCallCount(sessionId: string): Promise<number> {
    try {
      const session = await this.getVirtualSession(sessionId);
      const stageResults = parseStageResultsPayload(session.stageResults);
      return Number((stageResults.runtimeStats as Record<string, unknown> | undefined)?.aiCalls) || 0;
    } catch {
      return 0;
    }
  }

  /** 原子累计该会话 AI 调用次数（并发安全：事务内读-改-写） */
  private async consumeAiCall(sessionId: string, count: number): Promise<void> {
    if (!Number.isFinite(count) || count < 1) return;
    try {
      await withTransaction(async (tx) => {
        const session = await tx.virtual_sessions.findUnique({
          where: { id: sessionId },
          select: { stageResults: true }
        });
        if (!session) return;
        const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
        const stats = (stageResults.runtimeStats || {}) as Record<string, unknown>;
        const prev = Number(stats.aiCalls) || 0;
        stageResults.runtimeStats = { ...stats, aiCalls: prev + count };
        await tx.virtual_sessions.update({
          where: { id: sessionId },
          data: { stageResults: JSON.stringify(stageResults) }
        });
      });
    } catch (error) {
      // 计数失败不阻断主流程（护栏是尽力而为，宁可少计一次也不让学习卡死）
      logger.warn('[simulation-coordinator] 累计 AI 调用计数失败', { sessionId, error: String(error) });
    }
  }

  /**
   * 同一虚拟会话可以跨多个 Path task。完成当前 task 后，立即为下一 task 建立新课堂，
   * 不让已完成 taskRuntime 阻塞后续 executeLearningStep。
   */
  async transitionToNextLearningTask(
    sessionId: string,
    session: VirtualSessionWithProfile,
    learningState: Record<string, unknown>,
    completedTaskRuntime: Record<string, unknown>,
    nextProgress: ReturnType<typeof buildProgressAfterTaskCompletion>,
    milestones: SimulationMilestone[],
    logs: SimulationLogEntry[]
  ): Promise<{ learningState: Record<string, unknown>; nextTaskStarted: boolean }> {
    if (nextProgress.isPathCompleted || !nextProgress.currentTask) {
      return { learningState, nextTaskStarted: false };
    }

    await this.assertCurrentSessionLeaseOwned(sessionId);
    const nextTeachingSession = await this.retryLearnUpstream(
      sessionId,
      'start-next-learning-task',
      () => aiTeachingOrchestrator.startSession({
        userId: session.userId,
        taskId: nextProgress.currentTask.id
      })
    );
    const now = clockNow().toISOString();
    const teachingSessionHistory = [
      ...(Array.isArray(learningState.teachingSessionHistory) ? learningState.teachingSessionHistory : []),
      {
        teachingSessionId: completedTaskRuntime.teachingSessionId || null,
        taskId: completedTaskRuntime.taskId || null,
        taskTitle: completedTaskRuntime.taskTitle || null,
        status: 'completed',
        completedAt: completedTaskRuntime.completedAt || now
      }
    ];
    const nextLearningState = {
      ...learningState,
      ...nextProgress.progress,
      teachingSessionId: nextTeachingSession.sessionId,
      teachingRevision: nextTeachingSession.revision,
      // 新 task = 新课堂：上一课的可见对话、学习者主观状态与收束判决不得跨课继承。
      // 旧实现只做浅拷贝，conversationHistory 原样带入 → 学习者在新课开场就"记得"
      // 上一课的操作细节与收束状态（外部审计 P0-1）。开场白此前只写日志、从不进入
      // 可见历史，学习者第一轮看不到老师开场。
      conversationHistory: buildLessonOpeningHistory(nextTeachingSession.welcomeMessage),
      learnerState: undefined,
      latestLearnerFeedback: null,
      closureDecision: null,
      closureTrace: null,
      completionDeferrals: 0,
      // 课内看板只属于上一课；新课从当前任务锚点重新建板
      lessonKnowledgePoints: undefined,
      // 降级名单同样按课隔离：跨课继承会在下一课结算时把已重新掌握的概念从画像里删掉
      lessonDowngradedConcepts: undefined,
      // 延伸段属于上一课（有界陪学）：不清掉会让新任务被误判成延伸段并挂到旧课堂结算
      extensionRuntime: undefined,
      taskRuntime: {
        status: 'active',
        taskId: nextProgress.currentTask.id,
        taskTitle: nextProgress.currentTask.title,
        teachingSessionId: nextTeachingSession.sessionId,
        teachingRevision: nextTeachingSession.revision,
        startedAt: now,
        error: null,
        updatedAt: now
      },
      teachingSessionHistory
    };

    logs.push({
      timestamp: now,
      phase: 'teaching-start',
      details: {
        output: {
          teachingSessionId: nextTeachingSession.sessionId,
          welcomeMessage: nextTeachingSession.welcomeMessage,
          currentMilestone: nextLearningState.currentMilestoneTitle,
          currentTask: nextProgress.currentTask.title,
          previousTaskId: completedTaskRuntime.taskId || null
        }
      }
    });

    return { learningState: nextLearningState as Record<string, unknown>, nextTaskStarted: true };
  }

  async resolveTeachingRevision(
    sessionId: string,
    userId: string,
    revision?: number | null
  ): Promise<number> {
    if (Number.isInteger(revision) && Number(revision) >= 0) return Number(revision);
    const detail = await aiTeachingOrchestrator.getSessionDetail(sessionId, userId);
    if (!detail || !Number.isInteger(detail.revision)) {
      throw new Error('课堂缺少有效 revision');
    }
    return detail.revision;
  }

  /**
   * 执行一个教学回合：有待答检查点且模拟器给出作答 → 提交检查点（消费 pendingCheckpoint，
   * 由教学协调器写 `learner_evidence(checkpoint:result)`）；否则走原聊天路径。
   *
   * 提交失败（revision 冲突 / 检查点已失效 / 作答非法等）→ 记警告并**回退**到
   * `processStudentMessage`，绝不阻断学习循环（与黑盒链路的兜底语义一致）。
   */
  private async runTeachingTurn(params: RunTeachingTurnParams): Promise<NormalizedTeachingTurn> {
    const action = resolveCheckpointSubmitAction({
      pendingCheckpoint: params.pendingCheckpoint,
      checkpointAnswer: params.checkpointAnswer,
    });

    if (action.kind === 'submit') {
      try {
        const submitResult = await this.retryLearnUpstream(params.sessionId, 'submit-checkpoint', () =>
          aiTeachingOrchestrator.submitCheckpoint(
            params.teachingSessionId,
            action.checkpointId,
            action.payload,
            params.teachingRevision,
          )
        );
        return normalizeCheckpointSubmitTurn(submitResult, {
          checkpoint: params.pendingCheckpoint,
          payload: action.payload,
          simulatorReply: params.learnerMessage,
        });
      } catch (checkpointError) {
        logger.warn('[simulation-coordinator] 提交理解检查点失败，回退到普通教学回合', {
          sessionId: params.sessionId,
          teachingSessionId: params.teachingSessionId,
          checkpointId: action.checkpointId,
          error: asErrorLike(checkpointError).message || String(checkpointError),
        });
      }
    }

    const turn = await this.retryLearnUpstream(params.sessionId, 'process-teaching-turn', () =>
      aiTeachingOrchestrator.processStudentMessage(
        params.teachingSessionId,
        params.learnerMessage,
        { expectedRevision: params.teachingRevision }
      )
    );
    return normalizeProcessTeachingTurn(turn);
  }

  /**
   * 教学回合的步骤级有界重试（新发现问题 #3）。
   *
   * 仅对「模型抖动」类错误（`isTeachingTurnHiccupError`）追加至多
   * `TEACHING_TURN_STEP_RETRY_ATTEMPTS` 次短退避尝试；其余错误原样抛出，交给上层按既有
   * 语义处理（中止/预算/终局）。每次尝试仍复用 `runTeachingTurn` → `retryLearnUpstream`
   * （含单次 300s wall-clock 超时约束），不改变 prompt 级 `maxAttempts: 2`。
   *
   * 边界（**禁止伪造教师回复**）：本方法只在失败之间重试，**不**生成、**不**合成任何教师
   * `reply`。若重试全部耗尽，调用方（`executeLearningStep`）把会话降级为可续跑暂停，
   * 绝不产出兜底教师话术冒充教学。
   *
   * #153：另加一层「revision 过期」兜底——上一回合可能**已提交、只是虚拟侧状态没写回**
   * （进程在提交与 `updateTeachingStatePreservingControlFlags` 之间重启，或网关超时后的重试
   * 落在提交之后），重入用旧 `teachingRevision` 必然撞 `TEACHING_SESSION_STALE`。这里现读课堂
   * 当前 revision 后**原样重试该回合一次**（与 `simulation.execution.ts` 的 #46 收束兜底同口径），
   * 而不是把整节课打成终态 `failed`。
   *
   * 已知残留（不在本方法内消除）：被中断的那一轮已经落在教师会话、但虚拟侧
   * `conversationHistory` 没写回，两条轨道的轮次会长期差一轮。补齐它要读课堂消息增量、
   * 并决定哪条轨为准（且检查点/续讲回合的 user 消息语义不同），属产品决策，故只在此留痕，
   * 不在这里做自动对账。
   */
  async runTeachingTurnWithStepRetry(params: RunTeachingTurnParams): Promise<NormalizedTeachingTurn> {
    try {
      return await this.runTeachingTurnStepRetries(params);
    } catch (error: unknown) {
      if (!isTeachingSessionStaleError(error)) throw error;
      let freshTeachingRevision: number;
      try {
        freshTeachingRevision = await this.resolveTeachingRevision(params.teachingSessionId, params.userId);
      } catch (resolveError: unknown) {
        logger.warn('[simulation-coordinator] 教学回合 revision 过期且现读 revision 失败，交上层按非终局暂停处理', {
          sessionId: params.sessionId,
          teachingSessionId: params.teachingSessionId,
          error: asErrorLike(resolveError).message || String(resolveError),
        });
        // 保留原始 STALE：上层 isTransientUpstreamLearnError 会把它归类为可续跑暂停，而非终局 failed
        throw error;
      }
      logger.warn('[simulation-coordinator] 教学回合 revision 过期（上一回合可能已提交但状态未写回；两轨轮次可能差一轮，需对账），现读 revision 后重试一次', {
        sessionId: params.sessionId,
        teachingSessionId: params.teachingSessionId,
        staleTeachingRevision: params.teachingRevision ?? null,
        freshTeachingRevision,
        error: asErrorLike(error).message || String(error),
      });
      try {
        return await this.runTeachingTurnStepRetries({ ...params, teachingRevision: freshTeachingRevision });
      } catch (retryError: unknown) {
        // #206：重试失败的真实原因不能被原始 STALE 覆盖。终局类课堂错误（课堂状态已变 /
        // 收束被接管，见 isTerminalTeachingSessionConflictError）与「中断窗口」语义相反：
        // 覆盖成 STALE 会让上层永远归类为可续跑暂停 → 反复空转、会话不升级，真实原因只剩一条
        // warn。这里把「本次是 STALE 重试后的失败」作为附加信息挂上，主错误原样交给分类器。
        if (isTerminalTeachingSessionConflictError(retryError)) {
          attachStaleRetryContext(retryError, error);
          logger.warn('[simulation-coordinator] 教学回合 revision 过期后重试撞终局类错误，交上层分类器', {
            sessionId: params.sessionId,
            teachingSessionId: params.teachingSessionId,
            freshTeachingRevision,
            retryError: asErrorLike(retryError).message || String(retryError),
            retryErrorCode: (retryError as { code?: unknown } | null)?.code ?? null,
            staleErrorCode: 'TEACHING_SESSION_STALE',
          });
          throw retryError;
        }
        // 其余（仍 STALE / BUSY / 上游突发）：保留原始 STALE，维持 #153 的可续跑语义。
        logger.warn('[simulation-coordinator] 教学回合 revision 过期后重试仍失败，按中断窗口（可续跑）处理', {
          sessionId: params.sessionId,
          teachingSessionId: params.teachingSessionId,
          freshTeachingRevision,
          retryError: asErrorLike(retryError).message || String(retryError),
          retryErrorCode: (retryError as { code?: unknown } | null)?.code ?? null,
        });
        throw error;
      }
    }
  }

  private async runTeachingTurnStepRetries(params: RunTeachingTurnParams): Promise<NormalizedTeachingTurn> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= TEACHING_TURN_STEP_RETRY_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        if (isRequestAborted()) break;
        logger.warn('[simulation-coordinator] 教学回合失败，步骤级额外重试（非终局）', {
          sessionId: params.sessionId,
          teachingSessionId: params.teachingSessionId,
          attempt,
          maxExtraAttempts: TEACHING_TURN_STEP_RETRY_ATTEMPTS,
          error: asErrorLike(lastError).message || String(lastError),
        });
        await new Promise(resolve => setTimeout(resolve, TEACHING_TURN_STEP_RETRY_DELAY_MS * attempt));
      }
      try {
        await this.assertCurrentSessionLeaseOwned(params.sessionId);
        return await this.runTeachingTurn(params);
      } catch (error: unknown) {
        lastError = error;
        if (!isTeachingTurnHiccupError(error) || attempt === TEACHING_TURN_STEP_RETRY_ATTEMPTS) break;
      }
    }
    throw lastError;
  }

  async getVirtualSession(sessionId: string): Promise<VirtualSessionWithProfile> {
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      include: {
        virtual_learner_profiles: true
      }
    });
    
    if (!session) {
      throw new Error('模拟会话不存在');
    }
    
    return session;
  }
  
  async getGoalConversation(conversationId: string, userId: string) {
    const conversation = await prisma.goal_conversations.findFirst({
      where: { id: conversationId, userId }
    });
    
    return conversation;
  }
  
  async simulateGoalLearnerReply(params: {
    profile: VirtualLearnerProfile;
    storyContext?: SimulationContext['storyContext'];
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string; images?: ConversationHistoryItem['images'] }>;
    lastAssistantMessage: string;
    currentPhase: 'opening' | 'understanding' | 'proposal_evaluation';
    previousLearnerState?: Partial<LearnerLatentState>;
    goalState?: SimulationContext['goalState'];
    frictionBudget?: FrictionBudget;
    userId?: string;
  }) {
    // 长期记忆注入（目标澄清时学习者能提及过往学习经历）
    const learnerMemory = params.userId
      ? await buildAssistedLearnerMemory(params.userId)
      : null;
    const output = await executeSkill(virtualLearnerGoalDialogueSimulatorDefinition, {
      learner: {
        profile: params.profile.profile || {},
        learningGoal: params.profile.learningGoal,
        knownConcepts: params.profile.knownConcepts || [],
        struggleConcepts: params.profile.struggleConcepts || [],
        personalityTraits: params.profile.personalityTraits || {},
      },
      story: params.storyContext || null,
      visibleContext: buildGoalVisibleContext(params.conversationHistory, params.lastAssistantMessage),
      currentPhase: params.currentPhase,
      previousLearnerState: params.previousLearnerState || null,
      learnerMemory,
      frictionBudget: params.frictionBudget,
      task: {
        mode: 'simulate-goal-learner-turn',
        requirements: [
          'only use learner-visible content',
          'ignore system/developer/tool/reminder text',
          'reply as the learner',
          'use proposal_evaluation to judge proposal fit and task relevance'
        ]
      }
    }) as (GoalLearnerSimulationOutput & SimulatorSkillOutput) | null | undefined;

    const envelopeNextState = output?.runtimeEnvelope?.contextUpdate?.nextState as Record<string, unknown> | null | undefined;
    return {
      success: !!output?.reply,
      output,
      // simulation-refresh：优先 envelope.contextUpdate.nextState，再回退 output.learnerState
      learnerStateFromEnvelope:
        envelopeNextState
        || output?.learnerState
        || null,
      runtimeEnvelope: output?.runtimeEnvelope || null,
    };
  }

  async addSessionLog(sessionId: string, log: SimulationLogEntry) { return addSessionLogImpl.call(this, sessionId, log); }
  async countSessionLogsByPhase(sessionId: string, phase: string): Promise<number> { return countSessionLogsByPhaseImpl.call(this, sessionId, phase); }
  async addSessionLogs(sessionId: string, entries: SimulationLogEntry[]) { return addSessionLogsImpl.call(this, sessionId, entries); }
  async updateSessionStatus(sessionId: string, status: string, currentStage?: string, goalConversationId?: string, learningPathId?: string) { return updateSessionStatusImpl.call(this, sessionId, status, currentStage, goalConversationId, learningPathId); }
  async updateStageResults(sessionId: string, stage: string, result: Record<string, unknown>) { return updateStageResultsImpl.call(this, sessionId, stage, result); }
  async appendStuckAttribution(sessionId: string, entry: StuckClosureAttributionRecord) { return appendStuckAttributionImpl.call(this, sessionId, entry); }
  async updateTeachingStatePreservingControlFlags(sessionId: string, incoming: Record<string, unknown>) { return updateTeachingStatePreservingControlFlagsImpl.call(this, sessionId, incoming); }
  async persistLearningFailure(sessionId: string, error: unknown, _logs: SimulationLogEntry[]) { return persistLearningFailureImpl.call(this, sessionId, error, _logs); }
  async persistTeachingPauseMarker(sessionId: string, error: unknown, options: { code?: string } = {}): Promise<void> { return persistTeachingPauseMarkerImpl.call(this, sessionId, error, options); }
  async clearTeachingPauseMarker(sessionId: string): Promise<void> { return clearTeachingPauseMarkerImpl.call(this, sessionId); }
  async resetSessionRuntime(
    sessionId: string,
    options: {
      keepGoalConversation?: boolean;
      keepLearningPath?: boolean;
      nextStage: 'goal' | 'path' | 'teaching';
      nextStatus?: 'created' | 'running' | 'completed' | 'failed';
      removeStageResults?: string[];
      logPhasesToRemove?: string[];
      resetTaskProgress?: boolean;
      clearCompletedAt?: boolean;
    }
  ) { return resetSessionRuntimeImpl.call(this, sessionId, options); }
  async completeCheckpointedSimulationTask(
    sessionId: string,
    session: VirtualSessionWithProfile,
    learningState: Record<string, unknown>,
    milestones: SimulationMilestone[],
    taskRuntime: Record<string, unknown>,
    logs: SimulationLogEntry[]
  ) {
    return execPhaseCompleteCheckpointedSimulationTask(this, sessionId, session, learningState, milestones, taskRuntime, logs);
  }

  async executeSingleStep(input: SimulationOrchestratorInput): Promise<SimulationStepResult> {
    return execPhaseExecuteSingleStep(this, input);
  }

  async executeAutoLoop(
    input: SimulationOrchestratorInput,
    options: AutoLoopOptions = {}
  ): Promise<SimulationStepResult[]> {
    return execPhaseExecuteAutoLoop(this, input, options);
  }

  async executeFullSession(
    sessionId: string,
    options: RunFullOptions = {}
  ): Promise<{
    success: boolean;
    goalRounds: number;
    learningSteps: number;
    pathGenerated: boolean;
    isPathCompleted: boolean;
    finalStage?: string;
    terminalReason?: 'converged' | 'learner-ended' | 'no-path' | 'max-rounds' | 'failed';
    error?: string;
  }> {
    return execPhaseExecuteFullSession(this, sessionId, options);
  }
  async waitForPathReady(
    sessionId: string,
    learningPathId: string | null,
    timeoutMs = 600_000
  ) {
    return pathPhaseWaitForPathReady(this, sessionId, learningPathId, timeoutMs);
  }

  private buildGoalPathRequest(
    session: VirtualSessionWithProfile,
    conversation: GoalPathConversationSnapshot
  ): { request: GoalPathRequest; rawGoalSource: string | undefined } {
    return pathPhaseBuildGoalPathRequest(session, conversation);
  }

  async advanceToPathGeneration(sessionId: string) {
    return pathPhaseAdvanceToPathGeneration(this, sessionId);
  }

  async retryPathGeneration(sessionId: string) {
    return pathPhaseRetryPathGeneration(this, sessionId);
  }

  async reviewPathProposal(sessionId: string) {
    return pathPhaseReviewPathProposal(this, sessionId);
  }

  async acceptPathReview(sessionId: string, options: { force?: boolean } = {}) {
    return pathPhaseAcceptPathReview(this, sessionId, options);
  }

  async replanPathFromReview(sessionId: string) {
    return pathPhaseReplanPathFromReview(this, sessionId);
  }

  async resolvePathReview(sessionId: string, options: { startLearning?: boolean } = {}) {
    return pathPhaseResolvePathReview(this, sessionId, options);
  }
  async startLearningPhase(
    sessionId: string,
    options: { taskId?: string; mode?: 'tutor' | 'review' } = {}
  ): Promise<{
    success: boolean;
    teachingSessionId?: string;
    welcomeMessage?: string;
    milestones?: SimulationMilestone[];
    selectedTaskId?: string;
    error?: string;
  }> {
    return learnPhaseStartLearningPhase(this, sessionId, options);
  }

  async finalizePathCompletion(sessionId: string, logs: SimulationLogEntry[]) {
    return learnPhaseFinalizePathCompletion(this, sessionId, logs);
  }

  async executeLearningStep(sessionId: string, options: { turnBudget?: number } = {}): Promise<{
    success: boolean;
    userMessage?: string;
    aiResponse?: string;
    milestoneProgress?: Record<string, unknown>;
    isPathCompleted?: boolean;
    taskCompleted?: boolean;
    currentTaskStopped?: boolean;
    logs?: SimulationLogEntry[];
    error?: string;
  }> {
    return learnPhaseExecuteLearningStep(this, sessionId, options);
  }

  async executeAutoLearning(
    sessionId: string,
    options: { maxMilestones?: number; maxTurns?: number } = {}
  ): Promise<{
    success: boolean;
    totalSteps?: number;
    completedMilestones?: number;
    /** 本课已完成但下一课启动失败（如预算耗尽）：进度已保留，会话为 failed 可续传 */
    taskCompleted?: boolean;
    error?: string;
  }> {
    return learnPhaseExecuteAutoLearning(this, sessionId, options);
  }

  async emergencyStopLearning(sessionId: string, reason = 'admin-emergency-stop'): Promise<{
    success: boolean;
    error?: string;
  }> {
    return learnPhaseEmergencyStopLearning(this, sessionId, reason);
  }

  async requestStopLearning(sessionId: string, reason = 'admin-emergency-stop'): Promise<{
    success: boolean;
    deferred?: boolean;
    alreadyStopped?: boolean;
    error?: string;
  }> {
    return learnPhaseRequestStopLearning(this, sessionId, reason);
  }

  async restartPathPhase(sessionId: string): Promise<{
    success: boolean;
    learningPathId?: string;
    error?: string;
  }> {
    return learnPhaseRestartPathPhase(this, sessionId);
  }

  async restartLearningPhase(sessionId: string, options: { taskId?: string } = {}): Promise<{
    success: boolean;
    teachingSessionId?: string;
    welcomeMessage?: string;
    milestones?: SimulationMilestone[];
    selectedTaskId?: string;
    error?: string;
  }> {
    return learnPhaseRestartLearningPhase(this, sessionId, options);
  }

  async findFirstRunnableTaskId(sessionId: string): Promise<string | null> {
    return learnPhaseFindFirstRunnableTaskId(this, sessionId);
  }

  async generateWrapupForSession(sessionId: string): Promise<{ success: boolean; error?: string }> {
    return learnPhaseGenerateWrapupForSession(this, sessionId);
  }
}

const simulationOrchestrator = new SimulationOrchestrator();

export default simulationOrchestrator;
export { SimulationOrchestrator };

