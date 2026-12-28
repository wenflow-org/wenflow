import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../../../utils/logger';
import prisma from '../../../config/database';
import { assertPathMutationSafe } from '../../../services/learning/path-mutation-safety';
import aiTeachingOrchestrator from '../../../services/ai-teaching/AITeachingCoordinator';
import { sessionWrapupAgent, type SessionWrapupInput } from '../../../skills/teaching-wrapup';
import { safeJsonParse } from '../../../utils/safe-json';
import { withTransaction } from '../../../utils/with-transaction';
import { loadSessionLogs, replaceSessionLogs, type VirtualSessionLogStoreClient } from '../../../services/platform/virtual-session-log-store';
import { boundSimulationLog } from '../../../services/platform/simulation-log-buffer';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import type { SimulationMilestone, StageResults, VirtualSessionWithProfile } from '../../../modules/virtual-lab/vlab-types';
import type { SimulationContext } from './simulation.types';
import type { SimulationLogEntry } from './simulation.types';
import {
  getRunnableTasks,
  parseStageResultsPayload,
} from './simulation.helpers';
import { VirtualSessionLeaseBusyError } from './simulation.errors';
import { acquireSessionLease, releaseSessionLease } from './simulation.lease';

/**
 * 学习者视角的单节软时间预算（回合数）：只用于模拟器判断「今天是不是该下课了」，
 * 不是教学硬闸门（硬闸门仍是 LEARN_AUTO_TURN_CAP / turnBudget）。18 轮约等于
 * 一次 20 分钟微课的真实话轮量；有未解卡点时允许再留 1-2 轮。
 */
const LEARN_LEARNER_SOFT_TURN_BUDGET = 18;
import type { SimulationOrchestrator } from './simulation.coordinator';

export async function emergencyStopLearning(ctx: SimulationOrchestrator, sessionId: string, reason = 'admin-emergency-stop'): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const session = await ctx.getVirtualSession(sessionId);

    const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});

    const learningState = stageResults.teaching || {};
    const teachingSessionId = learningState.teachingSessionId;

    if (teachingSessionId) {
      const teachingRevision = await ctx.resolveTeachingRevision(
        teachingSessionId,
        session.userId,
        learningState.teachingRevision
      );
      await ctx.assertCurrentSessionLeaseOwned(sessionId);
      await aiTeachingOrchestrator.resetSession(
        teachingSessionId,
        session.userId,
        teachingRevision
      ).catch(() => {});
    }

    await ctx.updateStageResults(sessionId, 'teaching', {
      ...learningState,
      manualStop: true,
      stoppedAt: new Date().toISOString(),
      stoppedReason: reason
    });

    // 人为终止统一记 abandoned（拍板 2026-08-21）：failed 只留给系统/上游失败，
    // 避免管理员主动停止污染失败率口径。abandoned 仍可经「重启学习」恢复
    // 不改 currentStage：终止可以发生在 goal / path / teaching 任一阶段，写死 'teaching'
    // 会让「在目标阶段被终止」的会话自称进过课堂——阶段推进把未发生的 Path 标成已完成、
    // deriveRunProgress 判 learnStarted、goalReadiness 抬到 0.86 三处读数一起失真。
    await ctx.updateSessionStatus(sessionId, 'abandoned');

    await ctx.addSessionLog(sessionId, {
      timestamp: new Date().toISOString(),
      phase: 'error',
      details: {
        error: `EMERGENCY_STOP:${reason}`
      }
    });

    return { success: true };
  } catch (error: unknown) {
    logger.error('[simulation-coordinator] 紧急停止学习失败', {
      sessionId,
      error: asErrorLike(error).message
    });

    return {
      success: false,
      error: asErrorLike(error).message
    };
  }
}

/**
 * 紧急停止（旁路版）：不经租约队列，避免被正在运行的 auto-learning（整循环持一次租约）
 * 阻塞到自然结束——紧急语义要求立即生效。
 * 流程：① 旁路合并写入 manualStop 标志（循环每轮开头检查后自行退出）；
 * ② 尝试无排队获取 DB 租约：拿到说明没有活跃循环，就地复用 emergencyStopLearning 终态化；
 *    拿不到说明循环在跑，返回 deferred，由循环出口或后续学习入口就地终态化
 *    （见 finalizeManualStopIfNeeded；F5 修复前只在循环顶收口，停止落在最后一次迭代/节间会悬挂）。
 */
export async function requestStopLearning(ctx: SimulationOrchestrator, sessionId: string, reason = 'admin-emergency-stop'): Promise<{
  success: boolean;
  deferred?: boolean;
  alreadyStopped?: boolean;
  error?: string;
}> {
  try {
    const session = await ctx.getVirtualSession(sessionId);
    if (['completed', 'failed', 'abandoned'].includes(session.status)) {
      return { success: true, alreadyStopped: true };
    }

    // ① 旁路写停止标志（保留 teaching 其余键；已在停止流程中则不重复写）
    const stageResults = parseStageResultsPayload(session.stageResults);
    const teaching: Record<string, unknown> = { ...(stageResults.teaching || {}) };
    if (teaching.manualStop !== true) {
      teaching.manualStop = true;
      teaching.stoppedAt = new Date().toISOString();
      teaching.stoppedReason = reason;
      await ctx.updateStageResults(sessionId, 'teaching', teaching);
    }

    // ② 无排队尝试获取租约
    const ownerId = `stop_${uuidv4()}`;
    try {
      await acquireSessionLease(sessionId, ownerId);
    } catch (error) {
      if (error instanceof VirtualSessionLeaseBusyError) {
        logger.info('[simulation-coordinator] 停止标志已写入，运行中的学习循环将自行退出并终态化', { sessionId });
        return { success: true, deferred: true };
      }
      throw error;
    }

    try {
      const result = await ctx.emergencyStopLearning(sessionId, reason);
      return result.success ? { success: true } : result;
    } finally {
      await releaseSessionLease(sessionId, ownerId).catch(() => {});
    }
  } catch (error: unknown) {
    logger.error('[simulation-coordinator] 旁路紧急停止失败', {
      sessionId,
      error: asErrorLike(error).message
    });
    return { success: false, error: asErrorLike(error).message };
  }
}

export async function restartPathPhase(ctx: SimulationOrchestrator, sessionId: string): Promise<{
  success: boolean;
  learningPathId?: string;
  error?: string;
}> {
  try {
    const session = await ctx.getVirtualSession(sessionId)

    const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});

    const learningState = stageResults.teaching || {}
    const teachingSessionId = learningState.teachingSessionId

    if (session.learningPathId) {
      // 已进入 Learn/有任务进度的正式 Path 不能删除重建，保留故事→Goal→Path→Learn 证据链。
      await assertPathMutationSafe(prisma, session.learningPathId, 'delete-path')
    }

    if (teachingSessionId) {
      const teachingRevision = await ctx.resolveTeachingRevision(
        teachingSessionId,
        session.userId,
        learningState.teachingRevision
      )
      await ctx.assertCurrentSessionLeaseOwned(sessionId)
      await aiTeachingOrchestrator.resetSession(
        teachingSessionId,
        session.userId,
        teachingRevision
      ).catch(() => {})
    }

    if (session.learningPathId) {
      await prisma.learning_paths.delete({
        where: { id: session.learningPathId }
      })
      // Goal 上的 Path 指针同步清空，避免后续重规划引用已删除的旧 Path。
      if (session.goalConversationId) {
        await prisma.goal_conversations.update({
          where: { id: session.goalConversationId },
          data: { learningPathId: null }
        }).catch(() => {})
      }
    }

    await ctx.resetSessionRuntime(sessionId, {
      keepGoalConversation: true,
      keepLearningPath: false,
      nextStage: 'path',
      nextStatus: 'running',
      removeStageResults: ['path', 'path_review', 'teaching'],
      logPhasesToRemove: ['teaching-start', 'teaching-step', 'stage-transition'],
      // 重启课堂不重置 Path 上已完成 task 的真实进度。
      resetTaskProgress: false,
      clearCompletedAt: true
    })

    return await ctx.advanceToPathGeneration(sessionId)
  } catch (error: unknown) {
    logger.error('[simulation-coordinator] 重建路径失败', {
      sessionId,
      error: asErrorLike(error).message
    })

    return {
      success: false,
      error: asErrorLike(error).message
    }
  }
}

interface LearningRestartSnapshot {
  status: string;
  currentStage: string;
  currentTaskId: string | null;
  completedTasks: number;
  totalTasks: number;
  completedAt: Date | null;
  stageResults: string;
  logs: SimulationLogEntry[];
}

/** 重开学习前快照：失败时恢复旧课堂状态，避免 resetSessionRuntime 把可继续的课抹掉（A3-02）。 */
async function captureLearningRestartSnapshot(
  sessionId: string,
  session: VirtualSessionWithProfile,
): Promise<LearningRestartSnapshot> {
  const logs = await loadSessionLogs(sessionId).catch(() => [] as SimulationLogEntry[]);
  return {
    status: session.status,
    currentStage: session.currentStage,
    currentTaskId: session.currentTaskId,
    completedTasks: session.completedTasks,
    totalTasks: session.totalTasks,
    completedAt: session.completedAt,
    stageResults: session.stageResults,
    logs,
  };
}

async function restoreLearningRestartSnapshot(sessionId: string, snapshot: LearningRestartSnapshot): Promise<void> {
  await withTransaction(async (tx) => {
    await replaceSessionLogs(sessionId, boundSimulationLog(snapshot.logs), {
      db: tx as unknown as VirtualSessionLogStoreClient,
    });
    await tx.virtual_sessions.update({
      where: { id: sessionId },
      data: {
        status: snapshot.status,
        currentStage: snapshot.currentStage,
        currentTaskId: snapshot.currentTaskId,
        completedTasks: snapshot.completedTasks,
        totalTasks: snapshot.totalTasks,
        completedAt: snapshot.completedAt,
        stageResults: snapshot.stageResults,
        updatedAt: new Date(),
      },
    });
  }, { label: 'virtual-lab.restartLearningPhase.rollback' });
}

/**
 * 回滚重开学习的破坏性副作用：先收掉本次启动成功创建的新课堂（若有），再恢复旧会话快照。
 * best-effort——回滚失败只记日志，不能掩盖 restart 的原始失败原因。
 */
async function rollbackLearningRestart(
  ctx: SimulationOrchestrator,
  sessionId: string,
  userId: string,
  snapshot: LearningRestartSnapshot,
): Promise<void> {
  try {
    const current = await ctx.getVirtualSession(sessionId);
    const oldTeaching = parseStageResultsPayload(snapshot.stageResults).teaching || {};
    const newTeaching = parseStageResultsPayload(current.stageResults).teaching || {};
    const oldId = typeof oldTeaching.teachingSessionId === 'string' ? oldTeaching.teachingSessionId : null;
    const newId = typeof newTeaching.teachingSessionId === 'string' ? newTeaching.teachingSessionId : null;
    if (newId && newId !== oldId) {
      const revision = await ctx.resolveTeachingRevision(newId, userId, newTeaching.teachingRevision).catch(() => null);
      if (revision !== null && revision !== undefined) {
        await aiTeachingOrchestrator.resetSession(newId, userId, revision).catch(() => {});
      }
    }
  } catch (error) {
    logger.warn('[simulation-coordinator] 回滚时收束新课堂失败（继续恢复会话快照）', {
      sessionId,
      error: asErrorLike(error).message,
    });
  }
  try {
    await ctx.assertCurrentSessionLeaseOwned(sessionId);
    await restoreLearningRestartSnapshot(sessionId, snapshot);
  } catch (error) {
    logger.error('[simulation-coordinator] 重开学习失败后恢复旧会话快照失败', {
      sessionId,
      error: asErrorLike(error).message,
    });
  }
}

export async function restartLearningPhase(ctx: SimulationOrchestrator, sessionId: string, options: { taskId?: string } = {}): Promise<{
  success: boolean;
  teachingSessionId?: string;
  welcomeMessage?: string;
  milestones?: SimulationMilestone[];
  selectedTaskId?: string;
  error?: string;
}> {
  let snapshot: LearningRestartSnapshot | null = null;
  let resetApplied = false;
  let restartUserId: string | null = null;
  try {
    const session = await ctx.getVirtualSession(sessionId)
    restartUserId = session.userId

    if (session.status === 'completed') {
      throw new Error('学习会话已完成，不能重新开始学习')
    }

    const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});

    const learningState = stageResults.teaching || {}
    const teachingSessionId = learningState.teachingSessionId
    const preferredTaskId = options.taskId || learningState.currentTaskId || undefined
    const teachingSessionHistory = [
      ...(Array.isArray(learningState.teachingSessionHistory) ? learningState.teachingSessionHistory : []),
      ...(teachingSessionId ? [{
        teachingSessionId,
        taskId: learningState.currentTaskId || null,
        taskTitle: learningState.currentTaskTitle || null,
        status: 'restarted',
        restartedAt: new Date().toISOString()
      }] : [])
    ]

    // 破坏性 reset 之前留快照；reset 之后任何一步失败都恢复到旧课堂。
    snapshot = await captureLearningRestartSnapshot(sessionId, session)

    if (teachingSessionId) {
      const teachingRevision = await ctx.resolveTeachingRevision(
        teachingSessionId,
        session.userId,
        learningState.teachingRevision
      )
      await ctx.assertCurrentSessionLeaseOwned(sessionId)
      await aiTeachingOrchestrator.resetSession(
        teachingSessionId,
        session.userId,
        teachingRevision
      ).catch(() => {})
    }

    // 先置位再 reset：即便 reset 自身部分写入后抛错，catch 也会恢复旧快照。
    resetApplied = true
    await ctx.resetSessionRuntime(sessionId, {
      keepGoalConversation: true,
      keepLearningPath: true,
      nextStage: 'teaching',
      nextStatus: 'running',
      removeStageResults: ['teaching'],
      logPhasesToRemove: ['teaching-start', 'teaching-step', 'teaching-reply', 'teaching-response', 'stage-transition'],
      // 保留已完成课程进度：重试/自动恢复从「第一个未完成课程」续传，
      // 只重开失败的本课（learning_paths 上已完成的 subtask 状态不受影响）。
      resetTaskProgress: false,
      clearCompletedAt: true
    })

    const rollbackOnFailure = async (result: { success: boolean; error?: string }): Promise<typeof result> => {
      if (!result.success && snapshot && restartUserId) {
        await rollbackLearningRestart(ctx, sessionId, restartUserId, snapshot)
        resetApplied = false
      }
      return result
    }

    const restartResult = await ctx.startLearningPhase(sessionId, preferredTaskId ? { taskId: preferredTaskId } : {})
    if (restartResult.success) {
      const restartedSession = await ctx.getVirtualSession(sessionId)
      const restartedStageResults = parseStageResultsPayload(restartedSession.stageResults)
      await ctx.updateStageResults(sessionId, 'teaching', {
        ...(restartedStageResults.teaching || {}),
        teachingSessionHistory
      })
      return restartResult
    }

    if (preferredTaskId && ['指定任务不存在', '指定任务已完成，不能重新启动', '指定任务当前不可启动'].includes(String(restartResult.error || ''))) {
      logger.warn('[simulation-coordinator] 重新开始学习时指定任务不可用，回退到首个可启动任务', {
        sessionId,
        preferredTaskId,
        error: restartResult.error
      })

      return await rollbackOnFailure(await ctx.startLearningPhase(sessionId))
    }

    // 保留进度后的续传兜底：当前任务缺失/第一个里程碑无可启动任务时，
    // 从「第一个存在可启动任务的里程碑」定位续传点，避免「全部清零重头学」与
    // 「第一里程碑已完成则报错」两个极端。
    if (['第一个里程碑没有可用任务', '指定任务当前不可启动'].includes(String(restartResult.error || ''))) {
      const resumeTaskId = await ctx.findFirstRunnableTaskId(sessionId)
      if (resumeTaskId) {
        logger.info('[simulation-coordinator] 从第一个未完成里程碑续传学习', { sessionId, resumeTaskId })
        return await rollbackOnFailure(await ctx.startLearningPhase(sessionId, { taskId: resumeTaskId }))
      }
      return await rollbackOnFailure(restartResult)
    }

    return await rollbackOnFailure(restartResult)
  } catch (error: unknown) {
    if (resetApplied && snapshot && restartUserId) {
      await rollbackLearningRestart(ctx, sessionId, restartUserId, snapshot)
    }
    logger.error('[simulation-coordinator] 重开学习失败', {
      sessionId,
      error: asErrorLike(error).message
    })

    return {
      success: false,
      error: asErrorLike(error).message
    }
  }
}

/** 扫描全部里程碑，返回第一个「当前可启动」任务 id（保留进度后重试的续传定位） */
export async function findFirstRunnableTaskId(ctx: SimulationOrchestrator, sessionId: string): Promise<string | null> {
  const session = await ctx.getVirtualSession(sessionId)
  if (!session.learningPathId) return null
  const learningPath = await prisma.learning_paths.findUnique({
    where: { id: session.learningPathId },
    include: {
      milestones: {
        orderBy: { stageNumber: 'asc' },
        include: { subtasks: { orderBy: { order: 'asc' } } }
      }
    }
  })
  if (!learningPath) return null
  for (const ms of learningPath.milestones as SimulationMilestone[]) {
    const runnable = getRunnableTasks(ms.subtasks || [])
    if (runnable.length) return runnable[0].id
  }
  return null
}

/**
 * 学习完成后生成 wrapup 总结 (调用 skill:teaching-wrapup)
 * 将结果写入 stageResults.teaching.wrapup
 */
export async function generateWrapupForSession(ctx: SimulationOrchestrator, sessionId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const session = await ctx.getVirtualSession(sessionId);
    const stageResults = parseStageResultsPayload(session.stageResults);
    const learning = stageResults.teaching || {};
    const storyContext = (stageResults.story || stageResults.storyContext || null) as SimulationContext['storyContext'];

    // 已经生成过就不重复
    if (learning.wrapup) {
      return { success: true };
    }

    const conversation = Array.isArray(learning.conversationHistory) ? learning.conversationHistory : [];
    const messages = conversation.map((m: { role?: string; isLearner?: boolean; content?: string; text?: string; timestamp?: string; createdAt?: string }) => ({
      role: m.role || (m.isLearner ? 'user' : 'assistant'),
      content: m.content || m.text || '',
      timestamp: m.timestamp || m.createdAt || undefined
    }));

    const userMessageCount = messages.filter(m => m.role === 'user').length;
    const assistantMessageCount = messages.filter(m => m.role === 'assistant').length;

    // 业务闸门（拍板 2026-08-21）：课堂总结是「课程学完」的产物。
    // 任务已结算（completed / task_completion_pending）或整路径完成才允许生成，
    // 防止 goal/path 阶段的空对话产出假完成信号、点亮驾驶舱的 wrapup 阶段条
    const runtimeStatus = String(((learning.taskRuntime || {}) as Record<string, unknown>).status || '');
    const taskSettled = runtimeStatus === 'completed' || runtimeStatus === 'task_completion_pending';
    if (session.status !== 'completed' && !taskSettled) {
      return { success: false, error: '课堂总结在课程完成后才会生成：当前任务尚未结算完成' };
    }
    if (userMessageCount < 1 || assistantMessageCount < 1) {
      return { success: false, error: '课堂对话为空，没有可总结的内容' };
    }

    const createdAt = session.createdAt ? new Date(session.createdAt).getTime() : Date.now();
    const completedAt = Date.now();
    const durationMinutes = Math.max(1, Math.round((completedAt - createdAt) / 60000));

    // 知识点: 从 learnerState 抽取
    const learnerState = (learning.learnerState && typeof learning.learnerState === 'object' ? learning.learnerState : {}) as Record<string, unknown>;
    const knowledgePoints: SessionWrapupInput['knowledgePoints'] = Array.isArray(learnerState.knowledgePoints)
      ? learnerState.knowledgePoints.map((kp: { name?: string; label?: string; status?: string; progress?: number }) => ({
          name: kp.name || kp.label || '未命名知识点',
          status: kp.status || 'in_progress',
          progress: typeof kp.progress === 'number' ? kp.progress : 50
        }))
      : [];

    const wrapupInput: SessionWrapupInput = {
      messages,
      knowledgePoints,
      sessionInfo: {
        subject: storyContext?.subject || '虚拟学习场景',
        topic: storyContext?.title || storyContext?.storyTitle || '本次故事',
        durationMinutes,
        userMessageCount,
        assistantMessageCount,
        taskType: 'practice',
        taskTitle: learning.currentTaskTitle || undefined,
        taskDescription: learning.currentTaskDescription || undefined,
        pathTitle: storyContext?.pathTitle || null,
        pathSummary: storyContext?.pathSummary || null
      },
      learningState: typeof learnerState.lss === 'number'
        ? {
            lss: Number(learnerState.lss) || 5,
            ktl: Number(learnerState.ktl) || 5,
            lf: Number(learnerState.lf) || 5,
            lsb: Number(learnerState.lsb) || 5,
            recentTrend: typeof learnerState.recentTrend === 'string' ? learnerState.recentTrend : undefined,
            recommendedPacing: typeof learnerState.recommendedPacing === 'string' ? learnerState.recommendedPacing : undefined
          }
        : undefined
    };

    const result = await sessionWrapupAgent.generate(wrapupInput);

    // 写回 stageResults.teaching.wrapup
    await ctx.updateStageResults(sessionId, 'teaching', {
      ...learning,
      wrapup: {
        generatedAt: new Date().toISOString(),
        summary: result.summary,
        evaluation: result.evaluation,
        summarySource: result.summarySource,
        evaluationSource: result.evaluationSource
      }
    });

    logger.info('[simulation-coordinator] wrapup 已生成', { sessionId });
    return { success: true };
  } catch (error: unknown) {
    logger.error('[simulation-coordinator] generateWrapupForSession 失败', { sessionId, error });
    return { success: false, error: asErrorLike(error).message || 'unknown' };
  }
}
