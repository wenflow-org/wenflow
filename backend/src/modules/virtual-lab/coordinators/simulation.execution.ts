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
import { logger } from '../../../utils/logger';
import prisma from '../../../config/database';
import learningService from '../../../services/learning/learning.service';
import goalConversationService from '../../../services/learning/goal-conversation.service';
import { getSimulationAgentConfig } from '../../../services/agents/agent-config.service';
import { safeJsonParse } from '../../../utils/safe-json';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { isSimulatedClockActive } from '../../../services/virtual-lab/simulation-clock-context';
import { now } from '../../../core/clock';
import type { SimulationMilestone, StageResults, VirtualSessionWithProfile } from '../../../modules/virtual-lab/vlab-types';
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
import aiTeachingOrchestrator from '../../../services/ai-teaching/AITeachingCoordinator';
import { teachingSessionRepository } from '../../../services/ai-teaching/TeachingSessionRepository';
import { applyWarmupExtractionForSession } from '../../../services/ai-teaching/warmup-writeback';
import { resolveStorySessionDemand } from '../../../modules/virtual-lab/story-demand';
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
      ...(isSimulatedClockActive() ? { asOf: now() } : {}),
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


export { executeSingleStep } from './simulation.execution.step';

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


