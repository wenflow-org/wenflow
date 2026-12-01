/**
 * 虚拟仿真执行引擎（架构审计 §5 行动 #2：simulation.coordinator 按生命周期阶段拆分）
 *
 * 职责：单步执行（executeSingleStep：Goal→Path→Learn 状态机推进）、自动循环（executeAutoLoop）、
 * 全程执行（executeFullSession：goal→path→learn 汇聚）与检查点任务结算
 * （completeCheckpointedSimulationTask）。是 path-phase / learn-phase 的上层驱动。
 *
 * 跨方法调用一律经 ctx（orchestrator 实例）转发，保证测试对实例方法的覆写缝隙不变
 * （full-session-honesty 覆写 executeAutoLoop / waitForPathReady / executeAutoLearning 即依赖此约定）。
 * 行为与拆分前 simulation.coordinator 同名方法逐一等价。
 */
import { logger } from '../utils/logger';
import prisma from '../config/database';
import learningService from '../services/learning/learning.service';
import goalConversationService from '../services/learning/goal-conversation.service';
import { getSimulationAgentConfig } from '../services/agentConfig.service';
import { safeJsonParse } from '../utils/safe-json';
import { asErrorLike } from '../virtual-lab/vlab-types';
import { buildProbeAnswers, extractProbePrompts, type ProbePrompt } from '../virtual-lab/probe-answers';
import { simulatedNowOr, isSimulatedClockActive } from '../services/virtual-lab/simulation-clock-context';
import type { SimulationMilestone, StageResults, VirtualSessionWithProfile } from '../virtual-lab/vlab-types';
import type {
  AutoLoopOptions,
  RunFullOptions,
  SimulationLogEntry,
  SimulationOrchestratorInput,
  SimulationStepResult,
} from './simulation.types';
import {
  boundTaskCompletionError,
  findTaskInPath,
  countTaskProgress,
  parseProfileData,
  parseStoryContextFromStageResults,
  getSessionFrictionBudget,
  finalizeGoalLearnerState,
  resolveSimLearnerState,
  shouldAutoConfirmGoalProposal,
  isGoalConverged,
  mapGoalStageToLearnerPhase,
  inferDisclosedGoalConcerns,
  getSessionPromptOverrides,
  buildProgressAfterTaskCompletion,
  findNextPendingMilestone,
  parseStageResultsPayload,
  resolveScenarioBudget,
  willEmitLessonCompletedOnEnd,
  isAbortLikeLearnError,
} from './simulation.helpers';
import {
  parseGoalConversationHistory,
  resolveGoalTurnState,
  buildGoalStepResult,
  isRepetitiveLearnerReply,
} from './simulation.goal.steps';
import { persistAssistedLearnerMemory } from './simulation.memory';
import aiTeachingOrchestrator from '../services/ai-teaching/AITeachingCoordinator';
import { teachingSessionRepository } from '../services/ai-teaching/TeachingSessionRepository';
import { applyWarmupExtractionForSession } from '../services/ai-teaching/warmup-writeback';
import { resolveStorySessionDemand } from '../virtual-lab/story-demand';
import type { SimulationOrchestrator } from './simulation.coordinator';

export async function completeCheckpointedSimulationTask(
  ctx: SimulationOrchestrator,
  sessionId: string,
  session: VirtualSessionWithProfile,
  learningState: Record<string, unknown>,
  milestones: SimulationMilestone[],
  taskRuntime: Record<string, unknown>,
  logs: SimulationLogEntry[]
) {
  const taskMatch = findTaskInPath(milestones, typeof taskRuntime.taskId === 'string' ? taskRuntime.taskId : undefined);
  if (!taskMatch) return null;

  let taskCompletionResult: Awaited<ReturnType<typeof learningService.completeTask>> | undefined;
  // 收束授课会话 id 先于结算取出：#105 观测统一要把 sessionId/通道写进完成事件
  const wrapupTeachingSessionId = typeof taskRuntime.teachingSessionId === 'string' ? taskRuntime.teachingSessionId : null;
  // timebox-skip 路径显式带来源；其余仍是 vl-assisted（保持既有口径）。
  // 只接受本函数可达的两个值，避免 taskRuntime 的任意字符串污染统计口径。
  const completionSource = taskRuntime.completionSource === 'timebox-skip'
    ? 'timebox-skip' as const
    : 'vl-assisted' as const;
  try {
    await ctx.assertCurrentSessionLeaseOwned(sessionId);
    // #204：先判定「本次结算前授课会话是否已闭合」。教学链路（带 sessionId）默认把该投影键的
    // 刷新让给同一节课的 lesson:completed；但会话已是 completed 时 endSession 只走 claimFinalization
    // 的幂等分支、**不再产出 lesson:completed**（end_only 补结算 / complete_task 重试正是这条路），
    // 消费者又按 sessionId 跳过 task:completed → 该次收尾对投影键 0 次刷新（静默陈旧至 getLatest
    // 的 10 分钟兜底）。故只有「本次收尾仍会产出 lesson:completed」时才让路，否则自己补刷。
    // 判据取库（taskRuntime 的 revision 快照不可靠）；读失败按「仍会收束」处理以保持既有让路语义。
    let teachingSessionClosedBeforeCompletion = false;
    if (wrapupTeachingSessionId) {
      try {
        const existingTeachingSession = await teachingSessionRepository.getById(wrapupTeachingSessionId);
        teachingSessionClosedBeforeCompletion = !existingTeachingSession
          || !willEmitLessonCompletedOnEnd(existingTeachingSession.status);
      } catch (error: unknown) {
        logger.warn('[simulation-coordinator] 读取授课会话状态失败，刷新仍让给 lesson:completed', {
          sessionId,
          teachingSessionId: wrapupTeachingSessionId,
          error: asErrorLike(error).message || String(error)
        });
      }
    }
    taskCompletionResult = await learningService.completeTask({
      taskId: taskMatch.task.id,
      userId: session.userId,
      actualMinutes: taskMatch.task.estimatedMinutes || 30,
      notes: '虚拟学习者完成当前 task 的教学会话',
      rating: 5,
      completionSource,
      sessionId: wrapupTeachingSessionId,
      ...(teachingSessionClosedBeforeCompletion ? { sessionClosedBeforeCompletion: true } : {}),
      // 日期模拟：台账/streak 落在模拟日（无模拟上下文时不传 → 现网行为不变）
      ...(isSimulatedClockActive() ? { asOf: simulatedNowOr() } : {}),
    });
    // 记忆回写：画像概念 + 成果物登记（best-effort，失败不阻断）
    await persistAssistedLearnerMemory(sessionId, session, taskMatch.task, learningState);
    // 收束授课会话（best-effort）：endSession 走 finalization 生成 wrapup 并把会话置 completed。
    // 此前恢复路径只 completeTask 不 endSession → wrapup 永不落库、授课会话恒 active
    // （2026-10-02 端到端实证；与 checkpoint 路径、timebox-skip 路径行为对齐）
    if (wrapupTeachingSessionId) {
      let teachingSessionClosed = false;
      let closedRevision: number | undefined;
      try {
        const endTeachingRevision = typeof taskRuntime.teachingRevision === 'number'
          ? taskRuntime.teachingRevision
          : (typeof learningState.teachingRevision === 'number' ? learningState.teachingRevision : undefined);
        const endResult = await aiTeachingOrchestrator.endSession(wrapupTeachingSessionId, 'task-completed', endTeachingRevision);
        teachingSessionClosed = endResult.status === 'completed';
        closedRevision = endResult.revision;
      } catch (error: unknown) {
        // #46：快照 revision 常被并发回合推进（TEACHING_SESSION_STALE），旧实现只 warn 就放行，
        // 结果任务 completed、授课会话永久 active（wrapup/证据/FSRS 全缺）。
        // 注意：endSession 的 revision 是必填乐观锁（缺省即抛 TEACHING_REVISION_REQUIRED），
        // 旧「去除 revision 重试」实测恒抛、是死代码 —— 这里改为**先现读当前 revision**，
        // 读到才重试；读不到/仍失败才留痕待对账。
        logger.warn('[simulation-coordinator] 完课收束 endSession 失败，现读 revision 后重试', {
          sessionId,
          teachingSessionId: wrapupTeachingSessionId,
          error: asErrorLike(error).message || String(error)
        });
        try {
          const freshTeachingRevision = await ctx.resolveTeachingRevision(wrapupTeachingSessionId, session.userId);
          const retryResult = await aiTeachingOrchestrator.endSession(wrapupTeachingSessionId, 'task-completed', freshTeachingRevision);
          teachingSessionClosed = retryResult.status === 'completed';
          closedRevision = retryResult.revision;
        } catch (retryError: unknown) {
          logger.warn('[simulation-coordinator] 完课收束 endSession 重试仍失败（孤儿会话待对账）', {
            sessionId,
            teachingSessionId: wrapupTeachingSessionId,
            error: asErrorLike(retryError).message || String(retryError)
          });
        }
      }
      // P1-3（2026-10-22 审计）：VL 直调 completeTask + endSession 不经过
      // SessionFinalizationService.complete_task，课堂台账 taskCompletion 会永久停在
      // not_started（DB 593/597）。任务已完成后补记 complete_task 步骤（不重复执行
      // completeTask），复用 claim/lease/台账，使结算通道与终态可追溯。
      if (teachingSessionClosed) {
        try {
          const ledgerStatus = await teachingSessionRepository.recordDirectTaskCompletion(
            wrapupTeachingSessionId,
            session.userId,
            completionSource,
            closedRevision
          );
          if (ledgerStatus === 'processing') {
            logger.warn('[simulation-coordinator] 任务结算台账仍在处理，待收束重试', {
              sessionId,
              teachingSessionId: wrapupTeachingSessionId,
              completionSource,
            });
          }
        } catch (ledgerError: unknown) {
          logger.warn('[simulation-coordinator] 任务结算台账补记失败（任务已完成，待对账）', {
            sessionId,
            teachingSessionId: wrapupTeachingSessionId,
            completionSource,
            error: asErrorLike(ledgerError).message || String(ledgerError)
          });
        }
      }
      // 课内温故回写（R2 判定#7 VL 轨断链修复）：VL 收束直接调 endSession、不经过
      // SessionFinalizationService.finalize（其 end_only/complete_task 分支才调
      // applyWarmupExtractionForSession）→ 温故结果永不入队 review:completed，
      // ReviewCompletedConsumer 不写证据/FSRS 重排（6 VL×3 模拟日实测 0 事件）。
      // 温故计划与作答结果都持久化在本授课会话的 sessionArtifacts.memoryWarmup 上，
      // 此处按会话取记录后走与 finalize/超时兜底共用的同一叶子实现；失败不阻断任务完成。
      try {
        const closedTeachingSession = await teachingSessionRepository.getById(wrapupTeachingSessionId);
        if (closedTeachingSession) {
          await applyWarmupExtractionForSession(closedTeachingSession);
        }
      } catch (error: unknown) {
        logger.warn('[simulation-coordinator] 完课温故回写失败（不阻断任务完成）', {
          sessionId,
          teachingSessionId: wrapupTeachingSessionId,
          error: asErrorLike(error).message || String(error)
        });
      }
    }
  } catch (error: unknown) {
    const boundedError = boundTaskCompletionError(error);
    const updatedAt = new Date().toISOString();
    await ctx.updateStageResults(sessionId, 'teaching', {
      ...learningState,
      teachingRevision: taskRuntime.teachingRevision ?? learningState.teachingRevision,
      taskRuntime: {
        ...taskRuntime,
        status: 'task_completion_pending',
        error: boundedError,
        updatedAt
      }
    }).catch((checkpointError: unknown) => {
      logger.warn('[simulation-coordinator] 更新任务完成待重试错误失败，保留原 pending checkpoint', {
        sessionId,
        error: asErrorLike(checkpointError).message || String(checkpointError)
      });
    });

    const errorLog: SimulationLogEntry = {
      timestamp: updatedAt,
      phase: 'error',
      details: {
        error: boundedError,
        output: {
          currentTask: taskMatch.task.title,
          currentMilestone: taskMatch.milestone.title,
          action: 'task-completion-pending'
        }
      }
    };
    logs.push(errorLog);
    await ctx.addSessionLogs(sessionId, logs).catch((logError: unknown) => {
      logger.warn('[simulation-coordinator] 记录任务完成待重试日志失败', {
        sessionId,
        error: asErrorLike(logError).message || String(logError)
      });
    });

    return {
      success: false,
      milestoneProgress: {
        currentMilestone: taskMatch.milestoneIdx + 1,
        totalMilestones: milestones.length,
        currentTask: taskMatch.task.title
      },
      isPathCompleted: false,
      taskCompleted: false,
      currentTaskStopped: true,
      logs,
      error: boundedError
    };
  }

  const completedAt = new Date().toISOString();
  const nextProgress = buildProgressAfterTaskCompletion(milestones, taskMatch.task.id);
  // 渐进式阶段设计（2026-12-01 虚拟学习者实证）：stage N 结算会后台生成 stage N+1 任务，
  // 任务落库前 subtask 为空。此处若把「骨架阶段、0 任务」判成路径完成，会话会被提前写成
  // completed，后续阶段任务生成后再无人推进。等任务落地由 Learn 循环（等待 + 开下一课）负责。
  const pendingStageDesign = nextProgress.isPathCompleted
    && findNextPendingMilestone(milestones)?.reason === 'design';
  const pathCompleted = nextProgress.isPathCompleted && !pendingStageDesign;
  const latestSession = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } });
  const latestStageResults = parseStageResultsPayload(latestSession?.stageResults);
  const latestLearningState = (latestStageResults.teaching || learningState) as Record<string, unknown>;
  const baseCompletedLearningState: Record<string, unknown> = {
    ...latestLearningState,
    teachingRevision: taskRuntime.teachingRevision ?? learningState.teachingRevision,
    ...nextProgress.progress,
    taskRuntime: {
      ...taskRuntime,
      status: 'completed',
      reason: ((taskRuntime.closureDecision && typeof taskRuntime.closureDecision === 'object' ? taskRuntime.closureDecision : {}) as Record<string, unknown>).reason || taskRuntime.reason || '教学系统与 AI 学生共同判定当前 task 已完成',
      completedAt,
      error: null,
      updatedAt: completedAt,
      completionResult: taskCompletionResult?.task ? {
        id: taskCompletionResult.task.id,
        status: taskCompletionResult.task.status,
        completedAt: taskCompletionResult.task.completedAt,
        alreadyCompleted: taskCompletionResult.alreadyCompleted === true
      } : null
    }
  };

  // 先持久化当前任务完成，再尝试启动下一课；下一课上游失败也不会丢失已完成 task。
  const currentProgress = countTaskProgress(milestones, taskMatch.task.id);

  await ctx.assertCurrentSessionLeaseOwned(sessionId);
  await prisma.virtual_sessions.update({
    where: { id: sessionId },
    data: {
      stageResults: JSON.stringify({
        ...latestStageResults,
        teaching: baseCompletedLearningState
      }),
      currentTaskId: nextProgress.progress.currentTaskId,
      completedTasks: currentProgress.completedTasks,
      totalTasks: currentProgress.totalTasks,
      status: pathCompleted ? 'completed' : undefined,
      currentStage: pathCompleted ? 'teaching' : undefined,
      // 终态时间与状态同写：旧实现只写 status，virtual_sessions.completedAt 永久为 null
      completedAt: pathCompleted ? new Date() : undefined,
      updatedAt: new Date()
    }
  });

  let completedLearningState: Record<string, unknown> = baseCompletedLearningState;
  let nextTaskStarted = false;
  if (!nextProgress.isPathCompleted) {
    try {
      const transition = await ctx.transitionToNextLearningTask(
        sessionId,
        session,
        baseCompletedLearningState,
        (baseCompletedLearningState.taskRuntime ?? {}) as Record<string, unknown>,
        nextProgress,
        milestones,
        logs
      );
      completedLearningState = transition.learningState;
      nextTaskStarted = transition.nextTaskStarted;
      await ctx.updateStageResults(sessionId, 'teaching', completedLearningState);
      await ctx.assertCurrentSessionLeaseOwned(sessionId);
      await prisma.virtual_sessions.update({
        where: { id: sessionId },
        data: {
          currentTaskId: typeof completedLearningState.currentTaskId === 'string' ? completedLearningState.currentTaskId : null,
          completedTasks: currentProgress.completedTasks,
          totalTasks: currentProgress.totalTasks,
          status: 'running',
          currentStage: 'teaching',
          updatedAt: new Date()
        }
      });
    } catch (error: unknown) {
      const rawMessage = boundTaskCompletionError(error);
      // #137（第三条漏网路径）：客户端断开 / 请求级取消会让 `transitionToNextLearningTask` 里的
      // `retryLearnUpstream` 立刻抛 `request_aborted`（simulation.coordinator.ts:568-572）。
      // 旧实现把它与「不可恢复失败」共用 `persistLearningFailure` → 会话被打成终态 failed，
      // 整节课不可续（2026-10-25 夜批 w01/w05 实证：唯一一条 phase:error 就是这句 abort 文案）。
      // 非终局语义：本课**已经结算并持久化**（上方已把 currentTaskId 推进到下一课），只是下一课的
      // 课堂没开起来。这里保留 `taskRuntime.status='completed'` + 新 currentTaskId，
      // 让 `executeLearningStep` 的「完成 → 下一课开课」恢复分支（simulation.learn-phase.ts:614-646）
      // 在下一次 advance-day 直接续开下一课；只落可续跑暂停标记，不写终态。
      if (isAbortLikeLearnError(error)) {
        await ctx.persistTeachingPauseMarker(sessionId, error, { code: 'LEARN_REQUEST_ABORTED_PAUSED' });
        logs.push({
          timestamp: new Date().toISOString(),
          phase: 'teaching-interrupted',
          details: {
            error: rawMessage,
            output: {
              action: 'start-next-learning-task-interrupted',
              completedTaskId: taskMatch.task.id,
              nextTaskId: nextProgress.progress.currentTaskId,
              retryable: true
            }
          }
        });
        return {
          success: false,
          milestoneProgress: {
            currentMilestone: taskMatch.milestoneIdx + 1,
            totalMilestones: milestones.length,
            currentTask: taskMatch.task.title
          },
          isPathCompleted: false,
          taskCompleted: true,
          currentTaskStopped: true,
          logs,
          error: rawMessage
        };
      }
      // 预算耗尽且本课已完成：文案明确「本课已学完、调高预算后可续传」，
      // 避免用户误以为学习失败；续传从下一课继续，不丢本课进度。
      const isBudget = /retry_budget_exhausted|budget_exhausted/i.test(rawMessage);
      const errorMessage = isBudget
        ? `本课已完成，但会话 AI 调用预算已耗尽，无法启动下一课。可在画像/故事预算中调高「会话 AI 调用上限」后重试续传（从下一课继续，不丢本课进度）。`
        : rawMessage;
      completedLearningState = {
        ...baseCompletedLearningState,
        taskRuntime: {
          ...((baseCompletedLearningState.taskRuntime ?? {}) as Record<string, unknown>),
          status: 'next_task_start_failed',
          error: errorMessage,
          updatedAt: new Date().toISOString()
        }
      };
      await ctx.updateStageResults(sessionId, 'teaching', completedLearningState);
      await ctx.persistLearningFailure(sessionId, error, logs);
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'error',
        details: {
          error: errorMessage,
          output: {
            action: 'start-next-learning-task-failed',
            completedTaskId: taskMatch.task.id,
            nextTaskId: nextProgress.progress.currentTaskId
          }
        }
      });
      return {
        success: false,
        milestoneProgress: {
          currentMilestone: nextProgress.progress.currentMilestone + 1,
          totalMilestones: milestones.length,
          currentTask: nextProgress.progress.currentTaskTitle
        },
        isPathCompleted: false,
        taskCompleted: true,
        currentTaskStopped: true,
        logs,
        error: errorMessage
      };
    }
  }

  return {
    success: true,
    milestoneProgress: {
      currentMilestone: pathCompleted
        ? milestones.length
        : pendingStageDesign
          ? taskMatch.milestoneIdx + 1
          : nextProgress.progress.currentMilestone + 1,
      totalMilestones: milestones.length,
      currentTask: nextProgress.progress.currentTaskTitle
    },
    isPathCompleted: pathCompleted,
    taskCompleted: true,
    currentTaskStopped: !nextTaskStarted,
    logs
  };
}

export async function executeSingleStep(ctx: SimulationOrchestrator, input: SimulationOrchestratorInput): Promise<SimulationStepResult> {
  const startTime = Date.now();
  const logs: SimulationLogEntry[] = [];
  
  try {
    logger.info('[simulation-coordinator] 执行单步模拟', {
      sessionId: input.sessionId,
      userId: input.userId
    });
    
    const session = await ctx.getVirtualSession(input.sessionId);
    const profile = parseProfileData(session.virtual_learner_profiles);
    const initialStageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
    const storyContext = parseStoryContextFromStageResults(initialStageResults);
    // 终局入口闸（V-D1）：学习者已离场 / 平台已判不排课，任何驱动方再次 step 都不得
    // 重新拉起 Goal 模型调用——旧实现会在同一告别回合上反复追问、烧满预算。
    const goalTerminal = (initialStageResults.goal || {}) as Record<string, unknown>;
    if (goalTerminal.learnerEnded === true) {
      return {
        success: true,
        virtualUserReply: typeof goalTerminal.lastReply === 'string' ? goalTerminal.lastReply : '',
        currentStage: 'goal',
        goalReady: false,
        learnerEnded: true,
        learnerEndReason: typeof goalTerminal.learnerEndReason === 'string' ? goalTerminal.learnerEndReason : null,
        logs
      };
    }
    if (goalTerminal.noPath === true && session.status === 'completed') {
      return {
        success: true,
        virtualUserReply: typeof goalTerminal.lastReply === 'string' ? goalTerminal.lastReply : '',
        currentStage: 'goal',
        goalReady: false,
        noPath: true,
        logs
      };
    }
    // 管理面终态（批量终止/僵尸回收/失败）的会话不可再推进：防止执行器复活会话
    if (session.status === 'failed' || session.status === 'abandoned') {
      throw new Error(`会话已终止（${session.status}），无法继续执行`);
    }
    // 阶段闸（175-4）：本函数只驱动 Goal 回合。驾驶舱 /step、/auto 只过模式检查，
    // 任何已进入 path/teaching 的会话再被调用都会把 Goal 回合强行叠加到后继阶段上（阶段倒退）。
    if (session.currentStage !== 'goal') {
      throw new Error(`会话当前阶段为 ${session.currentStage}，仅 goal 阶段支持单步模拟推进`);
    }
    if (!session.goalConversationId) {
      // 故事当次需求 → Goal 开场（写入 conversation.description）→ 正式 Path 只吃 Goal，不读 story
      // description 固定用 storyDemand.text，保证传递链不被模拟者改写；模拟者只负责后续轮次。
      const storyDemand = resolveStorySessionDemand({
        story: storyContext,
        profileLearningGoal: profile.learningGoal,
      });
      // 场景卡预算必须在 Goal 开场就出现：R4/R5 实证虚拟学习者不会主动说时间，
      // goal 只能按内容估（F88 估到 16-32h，spec 只有 3.5h）。把卡上的
      // 「几天 × 每天多少分钟 × 总小时」作为学习者开场自述注入，goal v73 的
      // 容量收窄规则才有输入；真实用户链路不经过这里。
      const scenarioBudget = resolveScenarioBudget(profile.profile as Record<string, unknown>);
      const budgetLine = scenarioBudget?.dailyMinutes && scenarioBudget?.horizonDays && scenarioBudget?.expectedHours
        ? `\n\n时间上我这边是 ${scenarioBudget.horizonDays} 天内，每天大约 ${scenarioBudget.dailyMinutes} 分钟，总投入约 ${scenarioBudget.expectedHours} 小时。`
        : '';
      const openingReply = `${storyDemand.text}${budgetLine}`;
      if (!openingReply) {
        throw new Error('缺少 Goal 开场诉求：请绑定故事（visibleOpening / goalSeed）或填写画像长期倾向');
      }

      const openingStart = Date.now();
      // 外部审计 P2-10：开场 reply 固定用 storyDemand.text（保证需求原样传递），
      // 旧实现在此额外调用一次模拟者，reply 被丢弃、只留下一个描述"另一句话"的 learnerState，
      // 既白烧一次 LLM 调用，又让状态与实际开场不自洽。开场主观状态改为从画像确定性推导。
      const openingLearnerState = finalizeGoalLearnerState(
        profile,
        {},
        storyContext,
        'understanding'
      );

      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'virtual-reply',
        durationMs: Date.now() - openingStart,
        details: {
          output: {
            reply: openingReply,
            learnerState: openingLearnerState,
            opening: true,
            storyDemandSource: storyDemand.source,
            storyId: storyDemand.storyId,
          }
        }
      });

      await ctx.assertCurrentSessionLeaseOwned(input.sessionId);
      // 负荷画像：仅在画像确实带信号时才附加选项（无信号时 options 形状与改动前逐字节一致）。
      // 随 Goal 会话落库（collectedData.learnerLoadProfile），让"生成路径"的真实入口
      // （goal-conversation.service.buildGoalPathRequest）也能拿到并收紧体量。
      const learnerAvailableTime = profile.profile.availableTime ?? null;
      const learnerLoadTolerance = profile.profile.cognitiveLoadTolerance ?? null;
      // goal agent 开场回应是真实 LLM 调用，计入会话 AI 调用预算
      const goalResult = await ctx.retryLearnUpstream(input.sessionId, 'goal-opening-turn', () =>
        goalConversationService.startConversation(
          input.userId,
          openingReply,
          {
            systemPromptOverrides: getSessionPromptOverrides(session),
            ...(learnerAvailableTime || learnerLoadTolerance
              ? { learnerLoadProfile: { availableTime: learnerAvailableTime, loadTolerance: learnerLoadTolerance } }
              : {}),
          }
        )
      );
      
      await ctx.updateSessionStatus(
        input.sessionId,
        'running',
        'goal',
        goalResult.internal.core.conversationId
      );

      // P1-12/GD-2：把开场轮 learnerState 落 stageResults.goal，接回
      // previousLearnerState 链（下一轮回复分支据此恢复上一轮主观状态）。
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...((initialStageResults.goal as Record<string, unknown> | undefined) || {}),
        learnerState: openingLearnerState,
        opening: true,
        conversationId: goalResult.internal.core.conversationId,
      });

      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'goal-response',
        details: {
          output: {
            userVisible: goalResult.userVisible,
            stage: goalResult.internal.core.stage,
            confidence: goalResult.internal.core.confidence,
            conversationId: goalResult.internal.core.conversationId,
            // 分诊命中率遥测：goal 结果透出的 responseTriage.mode（缺失为 null，默认行为不变）
            responseTriageMode: goalResult.internal.ext?.goalConversation?.responseTriage?.mode ?? null,
            quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
              typeof q === 'string' ? q : q.text
            ) || []
          }
        }
      });

      for (const log of logs) {
        await ctx.addSessionLog(input.sessionId, log);
      }

      const openingStage = String(goalResult.internal.core.stage || 'understanding');
      const openingReady = isGoalConverged(openingStage);
      const openingConversation = openingReady
        ? await ctx.getGoalConversation(goalResult.internal.core.conversationId, input.userId)
        : null;
      const openingPathId = openingConversation?.learningPathId ?? null;

      // answer-only / oneoff / referral 可能在开场一轮就完成且不生成路径：
      // 这是合法终局，不能把会话推进到 path 阶段空等（2026-11-11 游泳案例实证）。
      if (openingReady && !openingPathId) {
        await ctx.updateSessionStatus(input.sessionId, 'completed', 'goal', goalResult.internal.core.conversationId);
        await ctx.updateStageResults(input.sessionId, 'goal', {
          ...((initialStageResults.goal as Record<string, unknown> | undefined) || {}),
          learnerState: openingLearnerState,
          opening: true,
          conversationId: goalResult.internal.core.conversationId,
          finalStage: openingStage,
          noPath: true,
          responseTriage: goalResult.internal.ext?.goalConversation?.responseTriage ?? null,
        });
        logs.push({
          timestamp: new Date().toISOString(),
          phase: 'stage-transition',
          details: {
            output: {
              from: 'goal',
              to: 'goal',
              terminal: 'no-path',
              stage: openingStage,
              responseTriageMode: goalResult.internal.ext?.goalConversation?.responseTriage?.mode ?? null,
            }
          }
        });
        await ctx.addSessionLogs(input.sessionId, logs);
        return {
          success: true,
          virtualUserReply: openingReply,
          goalConversationResponse: {
            userVisible: goalResult.userVisible,
            stage: openingStage,
            confidence: goalResult.internal.core.confidence,
            quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
              typeof q === 'string' ? q : q.text
            )
          },
          currentStage: 'goal',
          goalReady: false,
          noPath: true,
          logs
        };
      }

      if (openingReady && openingPathId) {
        await ctx.updateSessionStatus(
          input.sessionId,
          'running',
          'path',
          goalResult.internal.core.conversationId,
          openingPathId
        );
        return {
          success: true,
          virtualUserReply: openingReply,
          goalConversationResponse: {
            userVisible: goalResult.userVisible,
            stage: openingStage,
            confidence: goalResult.internal.core.confidence,
            quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
              typeof q === 'string' ? q : q.text
            )
          },
          currentStage: 'path',
          goalReady: true,
          logs
        };
      }

      return {
        success: true,
        virtualUserReply: openingReply,
        goalConversationResponse: {
          userVisible: goalResult.userVisible,
          stage: openingStage,
          confidence: goalResult.internal.core.confidence,
          quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q => 
            typeof q === 'string' ? q : q.text
          )
        },
        currentStage: 'goal',
        goalReady: false,
        logs
      };
    }
    
    const conversation = await ctx.getGoalConversation(session.goalConversationId, input.userId);
    
    if (!conversation) {
      throw new Error('Goal对话不存在');
    }
    
    const { history: conversationHistory, lastAssistantMessage } = parseGoalConversationHistory(conversation.collectedData);

    const {
      stageResults,
      goalState,
      existingGoalState,
      activeStoryContext,
      concernPool,
      disclosedConcerns
    } = resolveGoalTurnState({
      profile,
      stageResultsRaw: session.stageResults,
      collectedData: conversation.collectedData
    });
    
    const virtualReplyStart = Date.now();
    const virtualReplyResult = await ctx.retryLearnUpstream(input.sessionId, 'simulate-goal-reply', () =>
      ctx.simulateGoalLearnerReply({
        profile,
        storyContext: activeStoryContext,
        conversationHistory,
        lastAssistantMessage,
        currentPhase: mapGoalStageToLearnerPhase(goalState?.stage || existingGoalState.stage as string | undefined),
        previousLearnerState: stageResults.goal?.learnerState,
        goalState,
        userId: input.userId,
        frictionBudget: getSessionFrictionBudget(session)
      })
    );
    
    if (!virtualReplyResult.success || !virtualReplyResult.output?.reply) {
      throw new Error('虚拟用户回复生成失败');
    }

    const currentGoalLearnerState = finalizeGoalLearnerState(
      profile,
      resolveSimLearnerState(
        virtualReplyResult.output,
        virtualReplyResult.learnerStateFromEnvelope || {}
      ),
      activeStoryContext,
      // 优先取本次对话的实时 stage；stageResults.goal 的 finalStage/stage 仅作兜底，
      // 避免历史落库字段遮蔽实时进度（issue #4 健壮性观察）
      goalState?.stage || (existingGoalState.finalStage as string | undefined) || (existingGoalState.stage as string | undefined)
    );

    const learnerReply = virtualReplyResult.output.reply;
    // 真人会离场：模型自报 shouldEnd 是主信号；连续两条高度相似的告别/承诺是确定性兜底。
    // 两者任一命中都不再跑下一轮 Goal 对话，避免「AI 收口 → 学习者再答应 → AI 再收口」死循环。
    const learnedEndedByModel = virtualReplyResult.output.shouldEnd === true;
    const repeatedFarewell = !learnedEndedByModel
      && isRepetitiveLearnerReply(conversationHistory, learnerReply);

    logs.push({
      timestamp: new Date().toISOString(),
      phase: 'virtual-reply',
      durationMs: virtualReplyStart,
      details: {
        output: {
            reply: learnerReply,
          thoughtProcess: virtualReplyResult.output?.debug?.stateChangeReason,
          learnerState: currentGoalLearnerState,
          emotion: virtualReplyResult.output?.emotion,
          shouldEnd: learnedEndedByModel,
          endReason: virtualReplyResult.output?.endReason || null,
          repeatedFarewell,
          runtimeEnvelope: virtualReplyResult.runtimeEnvelope || virtualReplyResult.output?.runtimeEnvelope || null,
        }
      }
    });

    if (learnedEndedByModel || repeatedFarewell) {
      const endReason = learnedEndedByModel
        ? (virtualReplyResult.output.endReason || 'learner-ended')
        : 'repetition-loop';
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'virtual-leave',
        details: {
          output: {
            reply: learnerReply,
            reason: endReason,
            source: learnedEndedByModel ? 'model' : 'repetition-guard',
          }
        }
      });
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...existingGoalState,
        concernPool,
        disclosedConcerns,
        learnerState: currentGoalLearnerState,
        learnerEnded: true,
        learnerEndReason: endReason,
        learnerEndedAt: new Date().toISOString(),
        lastReply: learnerReply,
      });
      await ctx.addSessionLogs(input.sessionId, logs);
      logger.info('[simulation-coordinator] 虚拟学习者离场，Goal 回合提前收尾', {
        sessionId: input.sessionId,
        reason: endReason,
        source: learnedEndedByModel ? 'model' : 'repetition-guard',
      });
      return buildGoalStepResult({
        virtualUserReply: learnerReply,
        goalResponse: {
          userVisible: '',
          stage: goalState?.stage || 'understanding',
          confidence: 0,
          quickReplies: [],
        },
        goalReady: false,
        learnerEnded: true,
        learnerEndReason: endReason,
        logs,
      });
    }

    const nextDisclosedConcerns = inferDisclosedGoalConcerns(
      virtualReplyResult.output.reply,
      concernPool,
      disclosedConcerns
    );

    await ctx.updateStageResults(input.sessionId, 'goal', {
      ...existingGoalState,
      concernPool,
      disclosedConcerns: nextDisclosedConcerns,
      learnerState: currentGoalLearnerState,
      lastRuntimeEnvelope: virtualReplyResult.runtimeEnvelope || virtualReplyResult.output?.runtimeEnvelope || null,
    });
    
    // C1（2026-11-21）：确认轮把上一轮方案里的前置自测作答一并提交。
    // 题目在上一轮 goalResult 的 confirmedProposal 里抽出并落 stageResults.goal.probePrompts；
    // 作答按画像 struggleConcepts 确定性生成（命中卡点→答错，否则答对）。
    const priorProbePrompts = Array.isArray(existingGoalState.probePrompts)
      ? existingGoalState.probePrompts as ProbePrompt[]
      : [];
    const probeAnswers = currentGoalLearnerState.readyToAdvance === true
      ? buildProbeAnswers(
          priorProbePrompts,
          Array.isArray(profile.struggleConcepts) ? profile.struggleConcepts : []
        )
      : [];

    const goalResponseStart = Date.now();
    await ctx.assertCurrentSessionLeaseOwned(input.sessionId);
    const goalResult = await ctx.retryLearnUpstream(input.sessionId, 'goal-conversation-turn', () =>
      goalConversationService.continueConversation(
        session.goalConversationId,
        virtualReplyResult.output.reply,
        input.userId,
        {
          systemPromptOverrides: getSessionPromptOverrides(session),
          // 平台硬规则（仅 UI 按钮确认）：Goal 阶段方案确认必须由 UI confirmProposal flag 触发，
          // 用户侧打字不再走自然语言裁决直通。
          // 虚拟学习者模拟器没有浏览器 UI 按钮，因此默认（非 VIRTUAL_LEARNER_PROXY_CONFIRM=0）
          // 在学习者判断方案可行且未主动要求澄清/拒绝时，由编排层代发 confirmProposal flag。
          ...(process.env.VIRTUAL_LEARNER_PROXY_CONFIRM !== '0' &&
          shouldAutoConfirmGoalProposal(currentGoalLearnerState)
            ? { confirmProposal: true }
            : {}),
          ...(probeAnswers.length ? { probeAnswers } : {})
        }
      )
    );
    
    // 分诊命中率遥测：goal 结果透出的 responseTriage（缺失为 null，默认行为不变）
    // continueConversation 返回联合形状，部分分支不带该字段，故按可选读取。
    const goalResponseTriage = (goalResult.internal.ext?.goalConversation as
      | { responseTriage?: { mode?: string } | null }
      | undefined)?.responseTriage ?? null;
    // C1：把本轮方案里的前置自测题落到 stageResults，供下一轮确认时作答。
    // 抽不到题时写空数组，避免上一轮旧题在新方案上继续生效。
    const nextProbePrompts = extractProbePrompts(
      (goalResult.internal.ext?.goalConversation as { confirmedProposal?: unknown } | undefined)?.confirmedProposal
    );

    logs.push({
      timestamp: new Date().toISOString(),
      phase: 'goal-response',
      durationMs: Date.now() - goalResponseStart,
      details: {
        output: {
          userVisible: goalResult.userVisible,
          stage: goalResult.internal.core.stage,
          confidence: goalResult.internal.core.confidence,
          responseTriageMode: goalResponseTriage?.mode ?? null,
          quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
            typeof q === 'string' ? q : q.text
          ) || []
        }
      }
    });

    const goalReady = isGoalConverged(goalResult.internal.core.stage);
    const finalGoalLearnerState = finalizeGoalLearnerState(
      profile,
      // 与 currentGoalLearnerState 同口径（含 envelope 回退），否则最终落库会丢掉
      // envelope.contextUpdate.nextState（issue #4 一致性观察）
      resolveSimLearnerState(virtualReplyResult.output, virtualReplyResult.learnerStateFromEnvelope || {}),
      activeStoryContext,
      goalResult.internal.core.stage
    );

    const updatedConversation = goalReady
      ? await prisma.goal_conversations.findUnique({ where: { id: session.goalConversationId } })
      : null;
    const goalPathId = updatedConversation?.learningPathId ?? null;
    const goalCompletedWithoutPath = goalReady && !goalPathId
      && (goalResult.internal.core.stage === 'completed' || goalResult.internal.core.stage === 'ready');

    if (goalCompletedWithoutPath) {
      // 合法的不排课终局：answer-only / oneoff 直答 / referral 硬阻断。
      // 会话到此完成，不再空转到 path 阶段（2026-11-11 游泳/心理案例实证）。
      await ctx.updateSessionStatus(
        input.sessionId,
        'completed',
        'goal',
        session.goalConversationId
      );
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...existingGoalState,
        success: true,
        durationMs: Date.now() - startTime,
        conversationId: session.goalConversationId,
        finalStage: goalResult.internal.core.stage,
        noPath: true,
        learnerState: finalGoalLearnerState,
        concernPool,
        disclosedConcerns: nextDisclosedConcerns,
        responseTriage: goalResponseTriage,
        probePrompts: nextProbePrompts,
      });
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'stage-transition',
        details: {
          output: {
            from: 'goal',
            to: 'goal',
            terminal: 'no-path',
            stage: goalResult.internal.core.stage,
            responseTriageMode: goalResponseTriage?.mode ?? null,
          }
        }
      });
      await ctx.addSessionLogs(input.sessionId, logs);
      logger.info('[simulation-coordinator] Goal 对话终局且不生成路径', {
        sessionId: input.sessionId,
        stage: goalResult.internal.core.stage,
        responseTriageMode: goalResponseTriage?.mode ?? null,
      });
      return buildGoalStepResult({
        virtualUserReply: virtualReplyResult.output.reply,
        goalResponse: {
          userVisible: goalResult.userVisible,
          stage: goalResult.internal.core.stage,
          confidence: goalResult.internal.core.confidence,
          quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
            typeof q === 'string' ? q : q.text
          ),
        },
        goalReady: false,
        noPath: true,
        logs,
      });
    }

    if (goalReady) {
      await ctx.updateSessionStatus(
        input.sessionId,
        'running',
        'path',
        undefined,
        goalPathId ?? undefined
      );
      
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...existingGoalState,
        success: true,
        durationMs: Date.now() - startTime,
        conversationId: session.goalConversationId,
        finalStage: goalResult.internal.core.stage,
        learningPathId: goalPathId,
        learnerState: finalGoalLearnerState,
        concernPool,
        disclosedConcerns: nextDisclosedConcerns,
        // 分诊命中率遥测：落 stageResults.goal.responseTriage（无迁移）
        responseTriage: goalResponseTriage,
        probePrompts: nextProbePrompts,
      });
      
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'stage-transition',
        details: {
          output: {
            from: 'goal',
            to: 'path',
            learningPathId: goalPathId,
            message: '路径已自动开始生成'
          }
        }
      });
      
    } else {
      // 非收束轮也要把本轮探测题落库，否则下一轮确认时 stageResults 里没有题可答。
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...existingGoalState,
        probePrompts: nextProbePrompts,
        learnerState: finalGoalLearnerState,
        concernPool,
        disclosedConcerns: nextDisclosedConcerns,
      });
    }

    await ctx.addSessionLogs(input.sessionId, logs);

    logger.info('[simulation-coordinator] 单步模拟完成', {
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      goalReady
    });
    
    const goalQuickReplies = goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
      typeof q === 'string' ? q : q.text
    );

    return buildGoalStepResult({
      virtualUserReply: virtualReplyResult.output.reply,
      goalResponse: {
        userVisible: goalResult.userVisible,
        stage: goalResult.internal.core.stage,
        confidence: goalResult.internal.core.confidence,
        quickReplies: goalQuickReplies
      },
      goalReady,
      logs
    });
  } catch (error: unknown) {
    const durationMs = Date.now() - startTime;
    
    logger.error('[simulation-coordinator] 单步模拟失败', {
      sessionId: input.sessionId,
      error: asErrorLike(error).message,
      durationMs
    });
    
    logs.push({
      timestamp: new Date().toISOString(),
      phase: 'error',
      durationMs,
      details: {
        error: asErrorLike(error).message
      }
    });
    
    await ctx.addSessionLog(input.sessionId, logs[logs.length - 1]);
    
    return {
      success: false,
      virtualUserReply: '',
      currentStage: 'goal',
      goalReady: false,
      logs,
      error: asErrorLike(error).message
    };
  }
}

export async function executeAutoLoop(
  ctx: SimulationOrchestrator,
  input: SimulationOrchestratorInput,
  options: AutoLoopOptions = {}
): Promise<SimulationStepResult[]> {
  const config = await getSimulationAgentConfig();
  const maxRounds = options.maxRounds || config.maxRounds;
  const results: SimulationStepResult[] = [];
  
  logger.info('[simulation-coordinator] 开始自动循环模拟', {
    sessionId: input.sessionId,
    maxRounds,
    config
  });
  
  for (let round = 0; round < maxRounds; round++) {
    const stepResult = await ctx.executeSingleStep(input);
    results.push(stepResult);
    
    if (options.onStep) {
      options.onStep(stepResult);
    }
    
    if (config.stepDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, config.stepDelayMs));
    }
    
    if (!stepResult.success) {
      logger.warn('[simulation-coordinator] 自动循环因错误终止', {
        sessionId: input.sessionId,
        round,
        error: stepResult.error
      });
      break;
    }

    // 学习者离场 / 平台分诊不排课都是正常终局：继续跑只会让同一个告别回合
    // 被重复追问到 maxRounds（虚拟学习者调查 V-H2 / V-D1）。
    if (stepResult.noPath) {
      logger.info('[simulation-coordinator] 自动循环因「不排课」正常收尾', {
        sessionId: input.sessionId,
        round
      });
      break;
    }
    if (stepResult.learnerEnded) {
      logger.info('[simulation-coordinator] 自动循环因学习者离场终止', {
        sessionId: input.sessionId,
        round,
        reason: stepResult.learnerEndReason
      });
      break;
    }

    if (stepResult.goalReady) {
      logger.info('[simulation-coordinator] 自动循环因Goal Ready终止', {
        sessionId: input.sessionId,
        round
      });
      
      const shouldAdvancePath = options.autoAdvanceToPath ?? config.autoAdvanceToPath;
      if (shouldAdvancePath) {
        logger.info('[simulation-coordinator] 自动推进到Path阶段', {
          sessionId: input.sessionId
        });
        await ctx.advanceToPathGeneration(input.sessionId);

        if (options.autoAdvanceToLearning) {
          logger.info('[simulation-coordinator] 自动推进到Learning阶段', {
            sessionId: input.sessionId
          });
          try {
            await ctx.resolvePathReview(input.sessionId, { startLearning: true });
          } catch (err: unknown) {
            logger.warn('[simulation-coordinator] 自动启动 Learn 失败', { error: asErrorLike(err).message });
          }
        }
      }
      break;
    }
  }
  
  logger.info('[simulation-coordinator] 自动循环模拟完成', {
    sessionId: input.sessionId,
    totalRounds: results.length
  });
  
  return results;
}

/**
 * 一键运行整个会话: Goal -> Path -> Learn
 * 适合"全自动"按钮，跑到 Goal 收敛 -> 自动生成 Path -> 自动启动 Learn -> 跑完所有 task
 * 诚实返回：任何阶段未推进到位都返回 error，不静默报 success（2026-08-22 修复）。
 */
export async function executeFullSession(
  ctx: SimulationOrchestrator,
  sessionId: string,
  options: RunFullOptions = {}
): Promise<{
  success: boolean;
  goalRounds: number;
  learningSteps: number;
  pathGenerated: boolean;
  isPathCompleted: boolean;
  finalStage?: string;
  /**
   * Goal 阶段的真实终局：converged=生成路径；learner-ended=学习者主动离场；
   * no-path=平台分诊不排课；max-rounds=预算内确实没收敛。
   * 后两者不再混报成「未收敛」（2026-11-19 虚拟学习者调查 V-H2）。
   */
  terminalReason?: 'converged' | 'learner-ended' | 'no-path' | 'max-rounds' | 'failed';
  error?: string;
}> {
  const config = await getSimulationAgentConfig();
  const maxRounds = options.maxRounds || config.maxRounds;
  const maxMilestones = options.maxMilestones || 10;
  const continueOnTaskComplete = options.continueOnTaskComplete ?? true;

  logger.info('[simulation-coordinator] 一键全流程开始', {
    sessionId,
    maxRounds,
    maxMilestones,
    continueOnTaskComplete
  });

  const session = await ctx.getVirtualSession(sessionId);
  const summary = {
    success: false,
    goalRounds: 0,
    learningSteps: 0,
    pathGenerated: false,
    isPathCompleted: false,
    finalStage: session.currentStage,
    terminalReason: undefined as 'converged' | 'learner-ended' | 'no-path' | 'max-rounds' | 'failed' | undefined,
    error: undefined as string | undefined
  };

  try {
    // ========== Phase A: Goal ==========
    if (session.currentStage === 'goal') {
      const goalResults = await ctx.executeAutoLoop(
        { sessionId, userId: session.userId, mode: 'auto-loop' },
        {
          maxRounds,
          autoAdvanceToPath: options.autoAdvanceToPath ?? true,
          autoAdvanceToLearning: false
        }
      );
      summary.goalRounds = goalResults.length;
      const lastGoal = goalResults[goalResults.length - 1];
      summary.terminalReason = lastGoal?.goalReady
        ? 'converged'
        : lastGoal?.learnerEnded
          ? 'learner-ended'
          : lastGoal?.noPath
            ? 'no-path'
            : 'max-rounds';
      // 学习者离场 / 分诊不排课都是正常收尾，不能报成「Goal 未收敛」。
      // 旧实现只认 goalReady：离场会话被当失败，且自动循环继续烧满预算（V-H2）。
      if (summary.terminalReason === 'learner-ended' || summary.terminalReason === 'no-path') {
        summary.error = summary.terminalReason === 'learner-ended'
          ? `学习者已在 Goal 阶段离场（${lastGoal?.learnerEndReason || 'learner-ended'}），正常收尾`
          : '平台分诊为不排课，Goal 正常收尾，未生成路径';
        return summary;
      }
      // 诚实返回：Goal 未在预算内收敛同样报错（不再静默跳到后续阶段）
      if (!lastGoal?.goalReady) {
        summary.error = lastGoal?.error || `Goal 阶段在 ${maxRounds} 轮内未收敛，请再次运行或调大 maxRounds`;
        return summary;
      }
    }

    // refresh session state
    const updatedAfterGoal = await ctx.getVirtualSession(sessionId);
    summary.finalStage = updatedAfterGoal.currentStage;
    summary.pathGenerated = !!updatedAfterGoal.learningPathId;

    // ========== Phase B: Path -> Learn bridge ==========
    if (updatedAfterGoal.currentStage === 'goal') {
      // Goal 已收敛但未进入 Path 生成（advance 未成功）——显式失败，不等候
      summary.error = 'Goal 已收敛但未进入 Path 生成，请检查路径生成状态或手动推进';
      return summary;
    }
    if (updatedAfterGoal.currentStage !== 'teaching') {
      // 等待 Path 生成完成（多点几分钟是正常的，黑盒实测 2-3 分钟）
      const waitResult = await ctx.waitForPathReady(sessionId, updatedAfterGoal.learningPathId);
      if (!waitResult.ready) {
        summary.error = waitResult.reason || '学习路径未就绪';
        return summary;
      }
      summary.pathGenerated = true;
      try {
        // 默认 true：一键全流程的契约就是「自动启动 Learn」（函数注释即此语义）；
        // 2026-10-02 小陈案例——调用方不传时标记接受即返回，会话停在 path-accepted
        // 直到僵尸回收。显式传 false 仍可只标记接受不推进。
        const review = await ctx.resolvePathReview(sessionId, {
          startLearning: options.autoAdvanceToLearning ?? true
        });
        if (!review.success) {
          summary.error = review.error || 'Path 评审失败';
          return summary;
        }
      } catch (err: unknown) {
        logger.warn('[simulation-coordinator] 启动 Learn 失败', { error: asErrorLike(err).message });
        summary.error = asErrorLike(err).message || '启动 Learn 失败';
        return summary;
      }
    }

    // ========== Phase C: Learn loop with continueOnTaskComplete ==========
    const refreshed = await ctx.getVirtualSession(sessionId);
    if (refreshed.currentStage !== 'teaching') {
      summary.finalStage = refreshed.currentStage;
      // 诚实返回：未能进入教学阶段 = 未完成，不允许 success=true 静默提前收工
      summary.error = `未能进入教学阶段（当前阶段：${refreshed.currentStage}），请检查路径生成或手动推进`;
      return summary;
    }

    // 边界预算按 path 实际任务数计算（不再用 maxMilestones*3 的下限截断：
    // 多任务 path（如 21 任务）一次点击必须能跑完，否则静默停在半路）
    let totalTasksBudget = 1;
    try {
      const milestones = refreshed.learningPathId
        ? await prisma.milestones.findMany({
            where: { learningPathId: refreshed.learningPathId },
            select: { subtasks: { select: { id: true } } }
          })
        : [];
      const taskCount = milestones.reduce((sum, m) => sum + m.subtasks.length, 0);
      totalTasksBudget = taskCount > 0 ? taskCount : 1;
    } catch {
      totalTasksBudget = 1;
    }
    const maxTaskBoundaries = continueOnTaskComplete ? totalTasksBudget + 2 : 1;

    let totalLearningSteps = 0;
    let taskBoundaries = 0;
    // #154：解绑课堂（LEARN_CLASSROOM_UNBOUND）在本入口同样无出口——旧实现直接 break → 一键全流程
    // 判失败。按 batch/autopilot 的口径统一走 restart-learning 续课，用独立上限兜底防无界重启。
    let unboundRecoveries = 0;
    const UNBOUND_RECOVERY_LIMIT = 3;
    let lastAfter: VirtualSessionWithProfile | null = null;
    while (taskBoundaries < maxTaskBoundaries) {
      const learnResult = await ctx.executeAutoLearning(sessionId, { maxMilestones });
      totalLearningSteps += learnResult.totalSteps || 0;

      // refresh
      const after = await ctx.getVirtualSession(sessionId);
      lastAfter = after;
      summary.finalStage = after.currentStage;

      if (after.status === 'completed') {
        summary.isPathCompleted = true;
        break;
      }
      if (after.status === 'failed' || after.status === 'abandoned') {
        summary.error = learnResult?.error || `学习被中止（${after.status}）`;
        break;
      }
      if (!continueOnTaskComplete) {
        break;
      }
      if (!learnResult.success) {
        // #154：解绑课堂可经 restart-learning 续课（与 batch/autopilot/advance-day 统一）。
        // 上限 3 次，达到后仍失败即如实报错收口，避免确定性卡死变成无界重启。
        if (
          unboundRecoveries < UNBOUND_RECOVERY_LIMIT
          && /learn_classroom_unbound/i.test(String(learnResult.error || ''))
        ) {
          unboundRecoveries += 1;
          try {
            const restarted = await ctx.restartLearningPhase(sessionId);
            if (restarted.success) continue;
          } catch (recoverError: unknown) {
            logger.warn('[simulation-coordinator] 一键全流程解绑续课失败', {
              sessionId,
              error: asErrorLike(recoverError).message
            });
          }
        }
        summary.error = learnResult.error || '自动学习失败';
        break;
      }

      // 无进展（0 回合）：区分暂停与真无进展，都显式说明
      if ((learnResult.totalSteps || 0) === 0) {
        const paused = parseStageResultsPayload(after.stageResults).teaching?.paused === true;
        summary.error = paused ? '学习已暂停，请先恢复再继续' : '自动学习无进展（0 回合），停止推进';
        break;
      }

      taskBoundaries += 1;
    }

    summary.learningSteps = totalLearningSteps;
    // 边界预算耗尽仍未完成：诚实报错（原实现 success=true 静默收工）
    if (!summary.isPathCompleted && !summary.error) {
      const doneTasks = lastAfter?.completedTasks ?? 0;
      const totalTasks = lastAfter?.totalTasks ?? totalTasksBudget;
      summary.error = `任务边界预算（${maxTaskBoundaries} 份任务）耗尽仍未完成路径（已完成 ${doneTasks}/${totalTasks}）`;
    }
    summary.success = !summary.error;
    return summary;
  } catch (error: unknown) {
    logger.error('[simulation-coordinator] 一键全流程失败', { sessionId, error });
    summary.error = asErrorLike(error).message || 'unknown';
    return summary;
  }
}

