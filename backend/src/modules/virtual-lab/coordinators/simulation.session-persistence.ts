import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../../../utils/logger';
import prisma from '../../../config/database';
import { withTransaction } from '../../../utils/with-transaction';
import { type GoalPathRequest } from '../../../coordinators/path.coordinator';
import aiTeachingOrchestrator from '../../../services/ai-teaching/AITeachingCoordinator';
import { executeSkill, virtualLearnerGoalDialogueSimulatorDefinition } from '../../../skills';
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
import type { LeaseClientLike } from '../../../modules/virtual-lab/vlab-types';
import type {
  SimulationMilestone,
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

type SimulationSessionPersistenceHost = {
  assertCurrentSessionLeaseOwned(sessionId: string): Promise<void>;
  getVirtualSession(sessionId: string): Promise<VirtualSessionWithProfile>;
  addSessionLog(sessionId: string, log: SimulationLogEntry): Promise<void>;
  persistTeachingPauseMarker(sessionId: string, error: unknown, options?: { code?: string }): Promise<void>;
  updateSessionStatus(
    sessionId: string,
    status: string,
    currentStage?: string,
    goalConversationId?: string,
    learningPathId?: string
  ): Promise<void>;
  updateStageResults(sessionId: string, stage: string, result: Record<string, unknown>): Promise<void>;
};

export async function addSessionLogImpl(this: SimulationSessionPersistenceHost, sessionId: string, log: SimulationLogEntry) {
    // 只取 id：确认会话存在即可（日志追加进子表，不再读/写 logs 大列）
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      select: { id: true }
    });

    if (!session) return;

    await this.assertCurrentSessionLeaseOwned(sessionId);
    // 子表追加（O(新增)）：首写惰性播种旧列，字节预算裁最旧行
    await appendSessionLogs(sessionId, [log]);
  }

  /**
   * 统计会话日志里某个 phase 的条数。
   * 用于收敛护栏：`path-replan`（重规划次数）。
   */
export async function countSessionLogsByPhaseImpl(this: SimulationSessionPersistenceHost, sessionId: string, phase: string): Promise<number> {
    const logs = await loadSessionLogs(sessionId);
    return logs.filter((entry) => entry?.phase === phase).length;
  }

  /**
   * 批量追加日志：一次落多条。
   * 背景：调用方曾普遍 `for (const log of logs) await addSessionLog(...)`，叠加旧列
   * 整包重写形成 O(n²) 写放大（单会话累计冗余写可达 MB 级）。
   * 子表化后每批 = 一次 INSERT，天然 O(新增)。
   */
export async function addSessionLogsImpl(this: SimulationSessionPersistenceHost, sessionId: string, entries: SimulationLogEntry[]) {
    if (!entries.length) return;
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      select: { id: true }
    });
    if (!session) return;

    await this.assertCurrentSessionLeaseOwned(sessionId);
    await appendSessionLogs(sessionId, entries);
  }
  
export async function updateSessionStatusImpl(this: SimulationSessionPersistenceHost, 
    sessionId: string,
    status: string,
    currentStage?: string,
    goalConversationId?: string,
    learningPathId?: string
  ) {
    await this.assertCurrentSessionLeaseOwned(sessionId);
    const now = new Date();
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: {
        status,
        currentStage: currentStage || undefined,
        goalConversationId: goalConversationId || undefined,
        learningPathId: learningPathId || undefined,
        // 终态时间与状态同写：旧实现只写 status，completed 会话的 completedAt 恒为 null
        // （2026-12-01 虚拟学习者实证：路径已完成但驾驶舱/会话列表没有完成时间）。
        ...(status === 'completed' ? { completedAt: now } : {}),
        updatedAt: now
      }
    });
  }
  
export async function updateStageResultsImpl(this: SimulationSessionPersistenceHost, sessionId: string, stage: string, result: Record<string, unknown>) {
    await this.assertCurrentSessionLeaseOwned(sessionId);
    // 事务内原子读-改-写，防止并发覆盖（step 更新 goal 与 advanceToPathGeneration 更新 path 同时写入）
    await withTransaction(async (tx) => {
      const session = await tx.virtual_sessions.findUnique({
        where: { id: sessionId },
        select: { stageResults: true }
      });
      if (!session) return;
      const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
      stageResults[stage] = result;
      await tx.virtual_sessions.update({
        where: { id: sessionId },
        data: {
          stageResults: JSON.stringify(stageResults),
          updatedAt: new Date()
        }
      });
    });
  }

  /**
   * 卡死探针归因的 append-only 落点（stageResults.stuckAttributions）。
   * 为什么不放 teaching：restart-learning 整包重写 teaching，归因会被覆盖；
   * resetSessionRuntime 只删显式列出的键，根部数组能活下来。
   */
export async function appendStuckAttributionImpl(this: SimulationSessionPersistenceHost, sessionId: string, entry: StuckClosureAttributionRecord) {
    await this.assertCurrentSessionLeaseOwned(sessionId);
    await withTransaction(async (tx) => {
      const session = await tx.virtual_sessions.findUnique({
        where: { id: sessionId },
        select: { stageResults: true }
      });
      if (!session) return;
      const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
      stageResults.stuckAttributions = appendStuckAttributionEntry(stageResults.stuckAttributions, entry);
      await tx.virtual_sessions.update({
        where: { id: sessionId },
        data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() }
      });
    });
  }

  /**
   * 步骤回写专用：teaching 状态整包写回前，用 DB 最新值覆盖控制标志（paused/manualStop*）。
   * 背景：executeLearningStep 用步骤开始时的快照整体回写，管理员在步骤执行期间经 pause/stop
   * 旁路写入的标志会被旧快照静默抹掉（丢失更新）。此处让「最新写入的控制标志」获胜；
   * 读取失败时退回直接写入（与旧行为一致）。非原子，但窗口从「整个步骤时长」缩到毫秒级。
   */
export async function updateTeachingStatePreservingControlFlagsImpl(this: SimulationSessionPersistenceHost, sessionId: string, incoming: Record<string, unknown>) {
    try {
      const session = await this.getVirtualSession(sessionId);
      const latestTeaching = parseStageResultsPayload(session.stageResults).teaching || {};
      const merged: Record<string, unknown> = { ...incoming };
      for (const key of ['paused', 'manualStop', 'stoppedAt', 'stoppedReason'] as const) {
        if ((latestTeaching as Record<string, unknown>)[key] !== undefined) {
          merged[key] = (latestTeaching as Record<string, unknown>)[key];
        }
      }
      await this.updateStageResults(sessionId, 'teaching', merged);
    } catch {
      await this.updateStageResults(sessionId, 'teaching', incoming);
    }
  }

  /** 上游 Learn 调用耗尽重试后的终态记录；checkpoint 恢复分支不会走这里。 */
export async function persistLearningFailureImpl(this: SimulationSessionPersistenceHost, sessionId: string, error: unknown, _logs: SimulationLogEntry[]) {
    // #137 最后防线：中止类错误（客户端断开 / 请求级取消 in-flight 上游）在任何调用点都不是
    // 「这节课坏了」，而是「这一段被打断了」。内层教学回合 catch 与最外层步骤 catch 已各自
    // 识别 abort-like，但「本课已结算、开下一课时中断」等路径由别的 catch 直接调本方法——
    // 一旦某个调用点漏判就会重演 2026-10-25 夜批的终态 failed（整节课不可续）。
    // 因此在**终态唯一写入口**统一兜底：abort-like 改写为可续跑暂停标记，不写 failed。
    if (isAbortLikeLearnError(error)) {
      logger.warn('[simulation-coordinator] Learn 失败被判定为中止类，改写为可续跑暂停标记（不终局化）', {
        sessionId,
        error: boundTaskCompletionError(error)
      });
      await this.persistTeachingPauseMarker(sessionId, error, { code: 'LEARN_REQUEST_ABORTED_PAUSED' });
      return;
    }
    const message = boundTaskCompletionError(error);
    try {
      const session = await this.getVirtualSession(sessionId);
      const stageResults = parseStageResultsPayload(session.stageResults);
      const learning = (stageResults.teaching || {}) as Record<string, unknown>;
      const now = new Date().toISOString();
      const failedLearning: Record<string, unknown> = {
        ...learning,
        taskRuntime: {
          ...((learning.taskRuntime ?? {}) as Record<string, unknown>),
          status: 'error',
          error: message,
          failedAt: now,
          updatedAt: now
        }
      };

      await this.updateStageResults(sessionId, 'teaching', failedLearning);
      await this.updateSessionStatus(sessionId, 'failed', 'teaching');
      const failureLog: SimulationLogEntry = {
        timestamp: now,
        phase: 'error',
        details: {
          error: message,
          output: {
            action: 'learn-upstream-retries-exhausted',
            currentTaskId: failedLearning.currentTaskId || session.currentTaskId || null
          }
        }
      };
      // 只写库、不推入 logs 数组：调用方随后会批量 flush logs，
      // 若这里也 push 会导致同一条失败日志重复落库
      await this.addSessionLog(sessionId, failureLog);
    } catch (persistError: unknown) {
      logger.error('[simulation-coordinator] 持久化 Learn 失败状态失败（failed 标记可能静默丢失）', {
        sessionId,
        error: asErrorLike(persistError).message || String(persistError),
        stack: persistError instanceof Error ? persistError.stack : undefined,
        sourceError: asErrorLike(error).message || String(error)
      });
    }
  }

  /**
   * 教学回合因「模型抖动」暂停（新发现问题 #3）：落可重试标记，**不把会话打成 failed**。
   *
   * 会话 status 枚举（created/running/completed/failed/abandoned）**无法表达 paused**，
   * 且 `teaching.paused` 已被管理员手动暂停占用（语义完全不同，误用会让 UI 显示"已暂停"）。
   * 因此这里保持 `running`，以 `runtimeStats.lastError`（`retryable:true`）作为可续跑暂停的
   * 权威标记：下一次 `advance-day runTasks` 见到同一 task 会重新推进该回合。
   *
   * 边界：**不写入任何教师 reply**，本方法只记录错误标记。
   */
export async function persistTeachingPauseMarkerImpl(this: SimulationSessionPersistenceHost, sessionId: string, error: unknown, options: { code?: string } = {}): Promise<void> {
    const message = boundTaskCompletionError(error);
    const at = new Date().toISOString();
    try {
      await withTransaction(async (tx) => {
        const session = await tx.virtual_sessions.findUnique({
          where: { id: sessionId },
          select: { stageResults: true }
        });
        if (!session) return;
        const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
        const stats = (stageResults.runtimeStats || {}) as Record<string, unknown>;
        stageResults.runtimeStats = {
          ...stats,
          lastError: {
            // 默认是"教学回合模型抖动"；上游突发暂停用调用方传入的 code（I-1），便于分诊
            code: options.code || 'TEACHING_TURN_STEP_PAUSED',
            message,
            stage: 'teaching',
            retryable: true,
            at
          }
        };
        await tx.virtual_sessions.update({
          where: { id: sessionId },
          data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() }
        });
      });
    } catch (markError: unknown) {
      logger.warn('[simulation-coordinator] 写入教学暂停标记失败（会话仍为 running，可续跑）', {
        sessionId,
        error: asErrorLike(markError).message || String(markError)
      });
    }
  }

  /**
   * 清除上一次教学暂停标记（仅当存在时写库）。
   *
   * 无标记时**零写入**，保证正常成功路径与改动前逐字节一致；有标记时在本次步骤开始时清除，
   * 若本回合再次抖动则由 `persistTeachingPauseMarker` 重新写入，避免陈旧标记污染 harness 判定。
   */
export async function clearTeachingPauseMarkerImpl(this: SimulationSessionPersistenceHost, sessionId: string): Promise<void> {
    try {
      await withTransaction(async (tx) => {
        const session = await tx.virtual_sessions.findUnique({
          where: { id: sessionId },
          select: { stageResults: true }
        });
        if (!session) return;
        const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
        const stats = (stageResults.runtimeStats || {}) as Record<string, unknown>;
        if (!stats.lastError) return;
        const nextStats = { ...stats };
        delete nextStats.lastError;
        stageResults.runtimeStats = nextStats;
        await tx.virtual_sessions.update({
          where: { id: sessionId },
          data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() }
        });
      });
    } catch (clearError: unknown) {
      logger.warn('[simulation-coordinator] 清除教学暂停标记失败（不阻断主流程）', {
        sessionId,
        error: asErrorLike(clearError).message || String(clearError)
      });
    }
  }

export async function resetSessionRuntimeImpl(this: SimulationSessionPersistenceHost, 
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
  ) {
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId }
    })

    if (!session) {
      throw new Error('模拟会话不存在')
    }

    const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {})

    for (const key of options.removeStageResults || []) {
      delete stageResults[key]
    }

    const logs = await loadSessionLogs(sessionId)

    const logPhasesToRemove = new Set(options.logPhasesToRemove || [])
    const nextLogs = logPhasesToRemove.size
      ? logs.filter((entry) => !logPhasesToRemove.has(String(entry?.phase || '')))
      : logs

    await this.assertCurrentSessionLeaseOwned(sessionId)
    // 日志重建进子表（过滤 phase 后落行，旧列置 null 冻结）
    await replaceSessionLogs(sessionId, boundSimulationLog(nextLogs))
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: {
        status: options.nextStatus || 'running',
        currentStage: options.nextStage,
        goalConversationId: options.keepGoalConversation ? session.goalConversationId || undefined : null,
        learningPathId: options.keepLearningPath ? session.learningPathId || undefined : null,
        currentTaskId: null,
        completedTasks: options.resetTaskProgress ? 0 : session.completedTasks,
        totalTasks: options.resetTaskProgress ? 0 : session.totalTasks,
        stageResults: JSON.stringify(stageResults),
        completedAt: options.clearCompletedAt ? null : session.completedAt,
        updatedAt: new Date()
      }
    })
  }

