/**
 * 虚拟仿真 Learn 阶段流程（架构审计 §5 行动 #2：simulation.coordinator 按生命周期阶段拆分）
 *
 * 职责：开课（startLearningPhase）、单步学习回合（executeLearningStep：教学回合 + 任务推进 +
 * 检查点消费 + KC/画像回写）、自动学习循环（executeAutoLearning）、停止（requestStop/emergency）、
 * 阶段重跑（restartPathPhase/restartLearningPhase）与课后 wrapup（generateWrapupForSession）。
 *
 * 跨方法调用一律经 ctx（orchestrator 实例）转发，保证测试对实例方法的覆写缝隙不变
 * （full-session-honesty 覆写 executeAutoLearning / waitForPathReady 即依赖此约定）。
 * 行为与拆分前 simulation.coordinator 同名方法逐一等价。
 */
import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../utils/logger';
import prisma from '../config/database';
import learningService from '../services/learning/learning.service';
import { assertPathMutationSafe } from '../services/learning/path-mutation-safety';
import aiTeachingOrchestrator from '../services/ai-teaching/AITeachingCoordinator';
import { teachingSessionRepository } from '../services/ai-teaching/TeachingSessionRepository';
import { evaluateLessonContractGate, type LessonContractGate } from '../services/ai-teaching/lesson-contract';
import { sessionFinalizationService } from '../services/ai-teaching/SessionFinalizationService';
import { executeSkill, virtualLearnerLearnTurnSimulatorDefinition, virtualLearnerEpistemicGroundingDefinition } from '../skills';
import type { HeldMisconception } from '../skills/simulation-learn-turn';
import { sessionWrapupAgent, type SessionWrapupInput } from '../skills/teaching-wrapup';
import simulatedDayService from '../services/virtual-lab/simulated-day.service';
import { safeJsonParse } from '../utils/safe-json';
import { asErrorLike } from '../virtual-lab/vlab-types';
import { writeProfileConceptsAfterLesson } from '../virtual-lab/learner-memory';
import { detectTeacherOverload } from '../virtual-lab/cognitive-load';
import { buildClassroomArtifactsText } from '../virtual-lab/teacher-visible-content';
import type { SimulationMilestone, StageResults, TeachingState } from '../virtual-lab/vlab-types';
import type { SimulationContext, SimulationLogEntry, ConversationHistoryItem } from './simulation.types';
import { LEARN_AUTO_TURN_CAP } from './simulation.constants';
import {
  buildLearningProgressSnapshot,
  buildLessonOpeningHistory,
  buildProgressAfterTaskCompletion,
  countTaskProgress,
  findTaskInPath,
  getRunnableTasks,
  resolveLearnTurnBudget,
  isAbortLikeLearnError,
  isTransientUpstreamLearnError,
  isProviderRetryable,
  resolveSimLearnerState,
  getSessionFrictionBudget,
  parseProfileData,
  parseStageResultsPayload,
  parseStoryContextFromStageResults,
  mergeLearnerState,
  resolveStaleTaskRecovery,
  findNextPendingMilestone,
} from './simulation.helpers';
import { decideControlledError } from '../skills/virtual-learner-shared/schemas';
import { findMisconceptionFor } from '../config/misconception-corpus';
import {
  locateLearningTask,
  buildTeachingTurnContext,
  loadTeachTurnKnowledgeAssets,
  computeClosureDecision,
  advanceLearnerDoneStreak,
  shouldBreakClosureLoop,
  LEARN_CLOSURE_LOOP_BREAK_TURNS,
  isExtensionActive,
  shouldCompleteExtension,
  LEARN_EXTENSION_MAX_TURNS,
  LEARN_REVIEW_TURN_CAP,
  appendClosureTrace,
  evaluateStuckClosure,
  buildNextLearningState,
  buildTeacherWhiteboardText,
  buildTeacherVisibleContent,
  auditGroundingCompliance,
  clampLearnerStateToJudgment,
  reconcileKnowledgeBoardWithJudgment,
  type LearningClosureDecision,
} from './simulation.learn.steps';
import { VirtualSessionLeaseBusyError } from './simulation.errors';
import { acquireSessionLease, releaseSessionLease } from './simulation.lease';
import {
  buildAssistedMemoryRecall,
  persistKnowledgeState,
  recordAssistedMemoryRecallOutcomes,
} from './simulation.memory';
import { simulatedNowOr } from '../services/virtual-lab/simulation-clock-context';

/**
 * 学习者视角的单节软时间预算（回合数）：只用于模拟器判断「今天是不是该下课了」，
 * 不是教学硬闸门（硬闸门仍是 LEARN_AUTO_TURN_CAP / turnBudget）。18 轮约等于
 * 一次 20 分钟微课的真实话轮量；有未解卡点时允许再留 1-2 轮。
 */
const LEARN_LEARNER_SOFT_TURN_BUDGET = 18;
import type { PendingTeachingCheckpoint } from './simulation.coordinator';
import type { SimulationOrchestrator } from './simulation.coordinator';

/** 教学回合「模型抖动」类结构化错误（详见 simulation.coordinator 历史说明；迁入本模块并自 coordinator re-export）
 *  2026-10-04 并入「非 JSON 输出」：上游偶发 200+纯散文（无截断、token 富余，实测约 3%/步），
 *  prompt-composer 的 JSON 提取拒绝即抛此文案。不归类时直通终局把会话判死→整课重来（死亡螺旋，
 *  实测 24 工位被压到 ~2 课/小时）；归类后走步骤级有界重试，耗尽也只是可续跑暂停。 */
export function isTeachingTurnHiccupError(error: unknown): boolean {
  const message = String(asErrorLike(error).message || error || '');
  if (/TEACHING_TURN_(REPLY_MISSING|REQUIRED_BLOCK_MISSING|REPLY_COMPLETION_MISMATCH|OUTPUT_NOT_OBJECT|OUTPUT_INVALID)/i.test(message)) return true;
  return /response does not contain valid JSON/i.test(message);
}


import { waitForPendingStageTasks } from './simulation.learn-lifecycle';
export * from './simulation.learn-lifecycle';

export async function executeLearningStep(ctx: SimulationOrchestrator, sessionId: string, options: { turnBudget?: number } = {}): Promise<{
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
  const startTime = Date.now();
  const logs: SimulationLogEntry[] = [];

  /**
   * 课堂契约未达成时的 VL 停课（2026-11-19）——「学员想结束/课时用尽」不等于「学会了」：
   * 关闭课堂（end_only，wrapup 与契约报告照常产出），但**不结算任务**，并解除 task 与课堂绑定，
   * 下一次进入同一 task 时重新开课（新契约/新回合预算）。这样契约门在 VL 链路上不会被
   * 收束循环熔断或 timebox-skip 旁路，也不会把任务永久卡在 pending。
   */
  const stopTaskForUnmetLessonContract = async (input: {
    teachingSessionId: string;
    gateSession: { revision?: number | null; teachingState?: Record<string, any> | null } | null;
    gate: LessonContractGate;
    trigger: 'learner-loop-break' | 'timebox' | 'stuck';
    taskRuntime: Record<string, unknown>;
    currentTask: { id: string; title?: string };
    learningState: TeachingState;
    teachingRevision?: number;
  }) => {
    const stoppedAt = new Date().toISOString();
    const triggerText = input.trigger === 'timebox'
      ? '课时用尽'
      : input.trigger === 'stuck' ? '连续无进展' : '学员要求结束';
    const reason = `课堂契约未达成：${input.gate.reasons.join('；') || '缺少独立证据'}（${triggerText}，停课不结算）`;
    const revision = typeof input.gateSession?.revision === 'number'
      ? input.gateSession.revision
      : input.teachingRevision;
    try {
      await aiTeachingOrchestrator.endSession(input.teachingSessionId, 'contract-not-met', revision);
    } catch (error: unknown) {
      logger.warn('[simulation-coordinator] 契约未达成停课：课堂收束失败（留待对账）', {
        sessionId,
        teachingSessionId: input.teachingSessionId,
        error: asErrorLike(error).message || String(error),
      });
    }
    const stoppedState: Record<string, unknown> = {
      ...input.learningState,
      teachingSessionId: null,
      ...(typeof revision === 'number' ? { teachingRevision: revision } : {}),
      taskRuntime: {
        ...input.taskRuntime,
        status: 'contract-blocked',
        reason,
        taskId: input.currentTask.id,
        taskTitle: input.currentTask.title,
        teachingSessionId: null,
        // 下一课重新开课时给足新的课时预算与收束计数，否则第二天一进来就再撞 timebox/熔断。
        turns: 0,
        learnerDoneStreak: 0,
        closureDecision: null,
        finalizedAt: stoppedAt,
        completionSource: 'contract-not-met',
        error: null,
        updatedAt: stoppedAt,
      },
    };
    await ctx.updateTeachingStatePreservingControlFlags(sessionId, stoppedState);
    logs.push({
      timestamp: stoppedAt,
      phase: 'stage-transition',
      details: {
        output: {
          action: 'contract-not-met-stop',
          trigger: input.trigger,
          reason,
          contractReasons: input.gate.reasons,
          currentTask: input.currentTask.title,
        },
      },
    });
    await ctx.addSessionLogs(sessionId, logs).catch((logError: unknown) => {
      logger.warn('[simulation-coordinator] 记录契约未达成停课日志失败', {
        sessionId,
        error: asErrorLike(logError).message || String(logError),
      });
    });
    return {
      // 停课是「今天这节课上过了，只是没达标」，不是链路失败：success=true + currentTaskStopped
      // 让当天模拟日正常消耗（否则会被判 reverted、同日反复重开课堂）。
      success: true,
      taskCompleted: false,
      currentTaskStopped: true,
      logs,
      error: `LESSON_CONTRACT_NOT_MET: ${reason}`,
    };
  };

  /**
   * 学习者主动离场（2026-11-19，D1）：关课但不结算任务，任务保持可续跑暂停态。
   * 与「契约未达成」区分：这不是缺证据，而是人走了——不能记失败，也不能标完成。
   */
  const stopTaskForLearnerExit = async (input: {
    teachingSessionId: string;
    reason: string;
    taskRuntime: Record<string, unknown>;
    currentTask: { id: string; title?: string };
    learningState: TeachingState;
    teachingRevision?: number;
  }) => {
    const stoppedAt = new Date().toISOString();
    const reasonText = `学习者主动离场（${input.reason}），停课不结算`;
    try {
      await aiTeachingOrchestrator.endSession(input.teachingSessionId, 'learner-exited', input.teachingRevision);
    } catch (error: unknown) {
      logger.warn('[simulation-coordinator] 学员离场停课：课堂收束失败（留待对账）', {
        sessionId,
        teachingSessionId: input.teachingSessionId,
        error: asErrorLike(error).message || String(error),
      });
    }
    const stoppedState: Record<string, unknown> = {
      ...input.learningState,
      teachingSessionId: null,
      taskRuntime: {
        ...input.taskRuntime,
        status: 'learner-exited',
        reason: reasonText,
        taskId: input.currentTask.id,
        taskTitle: input.currentTask.title,
        teachingSessionId: null,
        // 下一次进入同一 task 重新开课，给足新预算，避免第二天一进来就撞旧计数。
        turns: 0,
        learnerDoneStreak: 0,
        closureDecision: null,
        finalizedAt: stoppedAt,
        completionSource: 'learner-exited',
        error: null,
        updatedAt: stoppedAt,
      },
    };
    await ctx.updateTeachingStatePreservingControlFlags(sessionId, stoppedState);
    logs.push({
      timestamp: stoppedAt,
      phase: 'stage-transition',
      details: {
        output: {
          action: 'learner-exited-stop',
          reason: reasonText,
          currentTask: input.currentTask.title,
        },
      },
    });
    await ctx.addSessionLogs(sessionId, logs).catch((logError: unknown) => {
      logger.warn('[simulation-coordinator] 记录学员离场日志失败', {
        sessionId,
        error: asErrorLike(logError).message || String(logError),
      });
    });
    return {
      // 当天这节课上过了，只是学员提前离开：success=true + currentTaskStopped 让模拟日正常消耗。
      success: true,
      taskCompleted: false,
      currentTaskStopped: true,
      logs,
      error: `LEARNER_EXITED: ${reasonText}`,
    };
  };

  try {
    const session = await ctx.getVirtualSession(sessionId);
    const profile = parseProfileData(session.virtual_learner_profiles);
    
    if (!session.learningPathId) {
      throw new Error('学习路径不存在');
    }

    // 清除上一次教学暂停留下的可重试标记（仅当存在时写库；无标记 → 零写入，成功路径不变）。
    // 若本回合再次抖动，稍后会重新写入。
    await ctx.clearTeachingPauseMarker(sessionId);

    const stageResults: StageResults = parseStageResultsPayload(session.stageResults)
    const simulationConfig = (stageResults.simulationConfig as Record<string, unknown> | undefined) || {}
    // 冻结考卷双臂协议（#85）：A 臂 = 护栏前口径（关闭 #84 后续回合肯定语护栏），B/缺省 = 现行口径。
    // 臂标签只影响对照实验，不改变任何默认行为。
    const experimentArm = String(simulationConfig.experimentArm || '').toUpperCase()
    // 延伸学探针（2026-10-21）：模拟器的 learnerFeedback.wantsExtension 实测 5017/5017 全为 false，
    // assisted 轨的延伸课因此从未开出来（0 节）——功能有通路却没有任何样本可验证。
    // 打开本开关后，本会话**第一次**正课收束时强制开一节延伸课（不论模型是否表达意愿），
    // 用来验证链路与采样；默认关，不改变常规批跑语义。
    const extensionProbe = simulationConfig.extensionProbe === true
    // 建议处置采样（2026-10-21）：VL 产出的重排建议此前 learnerResponse 恒空（无处置通道）。
    // 显式配置处置动作后，收束带回的建议走与真人同一端点的记账语义（只留痕，不执行重排）。
    const advisoryResponse = String(simulationConfig.advisoryResponse || '').toLowerCase()

    const learningState = (stageResults.teaching || {}) as TeachingState;
    if (learningState.manualStop || session.status === 'failed' || session.status === 'abandoned') {
      return {
        success: false,
        error: learningState.stoppedReason ? `学习已停止: ${learningState.stoppedReason}` : `学习已停止（${session.status}）`
      }
    }
    // 冻结语义：暂停期间手动单步同样拒绝（拍板 2026-08-21）——
    // 「暂停」的管理员预期是会话完全静止，而非仅停自动驾驶
    if (learningState.paused === true) {
      return {
        success: false,
        error: '会话已暂停：先恢复（▶ 继续）再执行学习步骤'
      }
    }

    const learningPath = await prisma.learning_paths.findUnique({
      where: { id: session.learningPathId },
      include: {
        milestones: {
          orderBy: { stageNumber: 'asc' },
          include: {
            subtasks: {
              orderBy: { order: 'asc' }
            }
          }
        }
      }
    });
    
    if (!learningPath) {
      throw new Error('学习路径不存在');
    }
    
    const milestones = (Array.isArray(learningPath.milestones) ? learningPath.milestones : []) as SimulationMilestone[];
    const taskRuntime = (learningState.taskRuntime || {}) as Record<string, unknown>;
    const runtimeTaskMatch = findTaskInPath(milestones, typeof taskRuntime.taskId === 'string' ? taskRuntime.taskId : undefined);

    if (taskRuntime.status === 'task_completion_pending' && runtimeTaskMatch) {
      return await ctx.completeCheckpointedSimulationTask(
        sessionId,
        session,
        learningState,
        milestones,
        taskRuntime,
        logs
      );
    }

    // 路径重排会替换/删除下游任务，而会话仍可能拿着旧 currentTaskId。
    // 不先对账就会在 startLearningPhase 撞「指定任务不存在」，并被 harness 误判为路径未就绪。
    const stalePointer = resolveStaleTaskRecovery(
      milestones,
      typeof learningState.currentTaskId === 'string' ? learningState.currentTaskId : null
    );
    if (stalePointer.stale) {
      if (!stalePointer.taskId) {
        await ctx.finalizePathCompletion(sessionId, logs);
        return {
          success: true,
          isPathCompleted: true,
          milestoneProgress: { completed: milestones.length, total: milestones.length },
          logs
        };
      }
      const recoveredTask = findTaskInPath(milestones, stalePointer.taskId);
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'stage-transition',
        details: {
          output: {
            reason: 'stale-current-task-after-replan',
            previousTaskId: learningState.currentTaskId,
            recoveredTaskId: stalePointer.taskId,
            recoveredTask: recoveredTask?.task.title || null
          }
        }
      });
      const recoveredStart = await ctx.startLearningPhase(sessionId, { taskId: stalePointer.taskId });
      if (!recoveredStart.success) {
        return {
          success: false,
          logs,
          error: recoveredStart.error || '路径重排后恢复下一学习任务失败'
        };
      }
      return {
        success: true,
        taskCompleted: false,
        currentTaskStopped: false,
        milestoneProgress: {
          currentMilestone: recoveredTask ? recoveredTask.milestoneIdx + 1 : null,
          totalMilestones: milestones.length,
          currentTask: recoveredTask?.task.title || null
        },
        logs
      };
    }

    // 上一节课的失败态（abort/timeout/stale-revision）可能残留在 taskRuntime，
    // 但 currentTaskId 已被推进到下一课。此时继续复用旧课堂只会反复撞同一错误，
    // 应先清掉旧课堂绑定，再按新任务开课。
    const runtimeTaskId = typeof taskRuntime.taskId === 'string' ? taskRuntime.taskId : null;
    const runtimeStatus = String(taskRuntime.status || '');
    if (
      runtimeTaskId
      && learningState.currentTaskId
      && runtimeTaskId !== learningState.currentTaskId
      && ['error', 'timeout'].includes(runtimeStatus)
    ) {
      const nextTask = findTaskInPath(milestones, learningState.currentTaskId);
      if (nextTask) {
        logs.push({
          timestamp: new Date().toISOString(),
          phase: 'stage-transition',
          details: {
            output: {
              reason: 'stale-task-runtime-after-failure',
              previousTaskId: runtimeTaskId,
              nextTaskId: learningState.currentTaskId,
              nextTask: nextTask.task.title
            }
          }
        });
        await ctx.updateTeachingStatePreservingControlFlags(sessionId, {
          ...learningState,
          teachingSessionId: null,
          taskRuntime: undefined,
        });
        const restarted = await ctx.startLearningPhase(sessionId, { taskId: learningState.currentTaskId });
        if (!restarted.success) {
          return { success: false, logs, error: restarted.error || '恢复下一学习任务失败' };
        }
        return {
          success: true,
          taskCompleted: false,
          currentTaskStopped: false,
          milestoneProgress: {
            currentMilestone: nextTask.milestoneIdx + 1,
            totalMilestones: milestones.length,
            currentTask: nextTask.task.title
          },
          logs
        };
      }
    }

    if (
      runtimeTaskMatch
      && taskRuntime.status !== 'task_completion_pending'
      && taskRuntime.status !== 'completed'
      && taskRuntime.teachingSessionId
    ) {
      const teachingDetail = await aiTeachingOrchestrator.getSessionDetail(
        taskRuntime.teachingSessionId as string,
        session.userId
      );
      if (
        teachingDetail?.id === taskRuntime.teachingSessionId
        && teachingDetail.status === 'completed'
        && teachingDetail.taskId === taskRuntime.taskId
      ) {
        const finalizedAt = taskRuntime.finalizedAt
          || (teachingDetail.endTime ? new Date(teachingDetail.endTime).toISOString() : new Date().toISOString());
        const recoveredRuntime = {
          ...taskRuntime,
          status: 'task_completion_pending',
          taskId: runtimeTaskMatch.task.id,
          taskTitle: runtimeTaskMatch.task.title,
          teachingSessionId: teachingDetail.id,
          teachingRevision: teachingDetail.revision,
          closureDecision: taskRuntime.closureDecision || learningState.closureDecision || null,
          finalizedAt,
          error: null,
          updatedAt: new Date().toISOString()
        };
        const recoveredLearningState = {
          ...learningState,
          teachingRevision: teachingDetail.revision,
          taskRuntime: recoveredRuntime
        };
        await ctx.updateStageResults(sessionId, 'teaching', recoveredLearningState);
        return await ctx.completeCheckpointedSimulationTask(
          sessionId,
          session,
          recoveredLearningState,
          milestones,
          recoveredRuntime,
          logs
        );
      }
    }

    if (taskRuntime.status === 'completed') {
      // 已完成任务与当前指针不同，说明在“完成 → 下一课开课”之间中断；恢复下一课。
      if (
        learningState.currentTaskId
        && taskRuntime.taskId
        && learningState.currentTaskId !== taskRuntime.taskId
      ) {
        const recoveredStart = await ctx.startLearningPhase(sessionId, {
          taskId: learningState.currentTaskId || undefined
        });
        if (!recoveredStart.success) {
          return {
            success: false,
            currentTaskStopped: true,
            logs,
            error: recoveredStart.error || '恢复下一学习任务失败'
          };
        }
        return {
          success: true,
          isPathCompleted: false,
          taskCompleted: false,
          currentTaskStopped: false,
          milestoneProgress: {
            currentMilestone: typeof learningState.currentMilestone === 'number'
              ? learningState.currentMilestone + 1
              : null,
            totalMilestones: milestones.length,
            currentTask: learningState.currentTaskTitle || null
          },
          logs
        };
      }
      // 任务已完成但指针为空（旧版阶段边界提前判完成留下的状态 / 结算后开课中断）：
      // 必须自己接着开下一课。旧实现直接返回 taskCompleted=true，autopilot 每 1.5s 空转一轮
      // （2026-12-01 实证：2 分钟推进 89 步、无任何课堂），无进展看门狗也拦不住。
      if (!learningState.currentTaskId) {
        const pending = findNextPendingMilestone(milestones);
        if (pending?.reason === 'tasks') {
          const nextTask = (pending.milestone.subtasks || []).find((task) => task.status !== 'completed');
          if (nextTask) {
            const recoveredStart = await ctx.startLearningPhase(sessionId, { taskId: nextTask.id });
            if (!recoveredStart.success) {
              return {
                success: false,
                currentTaskStopped: true,
                logs,
                error: recoveredStart.error || '恢复下一学习任务失败'
              };
            }
            return {
              success: true,
              isPathCompleted: false,
              taskCompleted: false,
              currentTaskStopped: false,
              milestoneProgress: {
                currentMilestone: milestones.findIndex((m) => m.id === pending.milestone.id) + 1,
                totalMilestones: milestones.length,
                currentTask: nextTask.title || null
              },
              logs
            };
          }
        }
        if (pending?.reason === 'design') {
          const wait = await waitForPendingStageTasks(String(session.learningPathId), sessionId);
          if (!wait.ready) {
            return { success: false, currentTaskStopped: true, logs, error: wait.error || '阶段任务设计未就绪' };
          }
          return await ctx.executeLearningStep(sessionId, options);
        }
      }
      const completedProgress = taskRuntime.taskId
        ? buildProgressAfterTaskCompletion(milestones, taskRuntime.taskId as string)
        : null;
      return {
        success: true,
        isPathCompleted: completedProgress?.isPathCompleted || false,
        taskCompleted: true,
        currentTaskStopped: true,
        milestoneProgress: {
          currentMilestone: completedProgress?.isPathCompleted
            ? milestones.length
            : typeof learningState.currentMilestone === 'number' ? learningState.currentMilestone + 1 : null,
          totalMilestones: milestones.length,
          currentTask: learningState.currentTaskTitle || null
        },
        logs
      };
    }

    const { currentMilestoneIdx, currentTaskIdx, currentMilestone, currentTask } = locateLearningTask(milestones, learningState);
    
    if (!currentMilestone) {
      await ctx.finalizePathCompletion(sessionId, logs);
      await ctx.addSessionLogs(sessionId, logs).catch((logError: unknown) => {
        logger.warn('[simulation-coordinator] 记录学习完成日志失败', {
          sessionId,
          error: asErrorLike(logError).message || String(logError)
        });
      });
      return {
        success: true,
        isPathCompleted: true,
        milestoneProgress: {
          completed: milestones.length,
          total: milestones.length
        },
        logs
      };
    }
    
    if (!currentTask) {
      const nextMilestoneIdx = currentMilestoneIdx + 1;
      if (nextMilestoneIdx >= milestones.length) {
        // 最后一个里程碑的当前任务为空：可能是任务全做完，也可能是下一阶段任务还在后台设计。
        // 未落地的阶段不能判完成（2026-12-01 实证：提前 completed 后阶段任务再也无人上）。
        const pending = findNextPendingMilestone(milestones);
        if (pending?.reason === 'design') {
          const wait = await waitForPendingStageTasks(String(session.learningPathId), sessionId);
          if (!wait.ready) {
            return { success: false, logs, error: wait.error || '阶段任务设计未就绪' };
          }
          return await ctx.executeLearningStep(sessionId, options);
        }
        await ctx.finalizePathCompletion(sessionId, logs);
        await ctx.addSessionLogs(sessionId, logs).catch((logError: unknown) => {
          logger.warn('[simulation-coordinator] 记录学习完成日志失败', {
            sessionId,
            error: asErrorLike(logError).message || String(logError)
          });
        });
        return {
          success: true,
          isPathCompleted: true,
          logs
        };
      }
      
      await ctx.updateTeachingStatePreservingControlFlags(sessionId, {
        ...learningState,
        ...buildLearningProgressSnapshot(milestones, nextMilestoneIdx, 0)
      });

      return await ctx.executeLearningStep(sessionId, options);
    }

    // 课时预算（时间盒）：同一 task 回合数超限仍未双方收束 → 按「超时跳课」处理：
    // 标记本课完成（timebox skip），自动推进到下一课，而不是卡住本课等待人工干预。
    // 闸门取三者的最大值：默认 40 / 本次授权回合数（executeAutoLearning 透传）/ 会话生效回合上限。
    // 用户诉求（2026-08-30）：单课程上限轮次超了还没结束，就跳下一节课，不让进度卡死。
    const learnTurnBudget = resolveLearnTurnBudget(stageResults, options.turnBudget);
    const runtimeTurns = taskRuntime.taskId === currentTask.id ? Number(taskRuntime.turns || 0) : 0;
    if (runtimeTurns >= learnTurnBudget) {
      // 课堂契约完成门（2026-11-19 真课实证的旁路）：timebox-skip 原先无条件结算任务，
      // 契约未达成也会把 task 标完成。契约未达成时改为「停课不结算」，下一次进入同一 task
      // 重新开课；「讲不完/验不出」应作为真实问题暴露，而不是刷成完成率。
      const timeboxTeachingSessionId = typeof taskRuntime.teachingSessionId === 'string'
        ? taskRuntime.teachingSessionId
        : null;
      if (timeboxTeachingSessionId) {
        const gateSession = await teachingSessionRepository
          .getById(timeboxTeachingSessionId)
          .catch(() => null);
        const gate = evaluateLessonContractGate(gateSession?.teachingState);
        if (gate.enforced && !gate.met) {
          return await stopTaskForUnmetLessonContract({
            teachingSessionId: timeboxTeachingSessionId,
            gateSession,
            gate,
            trigger: 'timebox',
            taskRuntime,
            currentTask,
            learningState,
          });
        }
      }
      const skipReason = `当前 task 已达 ${learnTurnBudget} 回合课时上限仍未收束，自动跳过本课，进入下一课（timebox-skip）`;
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'teaching-response',
        details: {
          output: {
            currentTask: currentTask.title,
            action: 'turn-budget-skip',
            turns: runtimeTurns,
            budget: learnTurnBudget
          }
        }
      });
      // 构造 timebox 跳过的 pending 完成态，走完整完成链路（completeTask 落库 + 推进下一课）
      const skipFinalizedAt = new Date().toISOString();
      const skipTaskRuntime = {
        status: 'task_completion_pending',
        reason: skipReason,
        taskId: currentTask.id,
        taskTitle: currentTask.title,
        teachingSessionId: taskRuntime.teachingSessionId ?? null,
        teachingRevision: taskRuntime.teachingRevision ?? learningState.teachingRevision,
        closureDecision: {
          canCompleteTask: true,
          reason: 'timebox-skip',
          autoEnded: true
        },
        finalizedAt: skipFinalizedAt,
        completionSource: 'timebox-skip',
        error: null,
        updatedAt: skipFinalizedAt,
        timeboxSkip: true
      };
      const skipLearningState = {
        ...learningState,
        teachingRevision: taskRuntime.teachingRevision ?? learningState.teachingRevision,
        // 延伸段属于被跳过的这一课：不在这里关掉，结算快照会带着 active=true 进入下一课，
        // 新课第一回合就被当成延伸段收尾并挂到旧课堂结算（独立评审 P0）。
        ...(learningState.extensionRuntime
          ? {
              extensionRuntime: {
                ...(learningState.extensionRuntime as NonNullable<TeachingState['extensionRuntime']>),
                active: false,
              },
            }
          : {}),
        taskRuntime: skipTaskRuntime
      };
      await ctx.updateTeachingStatePreservingControlFlags(sessionId, skipLearningState);
      // 复用完成链路：endSession（若教学会话在跑）+ completeTask + 推进下一课
      try {
        await ctx.assertCurrentSessionLeaseOwned(sessionId);
        const teachingSessionId = typeof taskRuntime.teachingSessionId === 'string' ? taskRuntime.teachingSessionId : null;
        const teachingRevision = typeof taskRuntime.teachingRevision === 'number'
          ? taskRuntime.teachingRevision
          : (typeof learningState.teachingRevision === 'number' ? learningState.teachingRevision : undefined);
        if (teachingSessionId) {
          await aiTeachingOrchestrator.endSession(teachingSessionId, 'task-completed', teachingRevision).catch(async (endError: unknown) => {
            // #46：旧实现静默吞掉——教学会话收束失败时任务已 completed，留下永久 active 的孤儿会话
            // （wrapup / 证据 / FSRS 全缺）。这里留痕并重试一次，但必须**先现读 revision**：
            // endSession 的 revision 是必填乐观锁（缺省即抛 TEACHING_REVISION_REQUIRED），
            // 旧「去除 revision 重试」实测恒抛、是死代码，永远修不好并发回合推进导致的 STALE。
            logger.warn('[simulation-coordinator] timebox-skip endSession 失败，现读 revision 后重试', {
              sessionId,
              teachingSessionId,
              error: asErrorLike(endError).message || String(endError),
            });
            try {
              const freshTeachingRevision = await ctx.resolveTeachingRevision(teachingSessionId, session.userId);
              await aiTeachingOrchestrator.endSession(teachingSessionId, 'task-completed', freshTeachingRevision);
            } catch (retryError: unknown) {
              logger.warn('[simulation-coordinator] timebox-skip endSession 重试仍失败（孤儿会话待对账）', {
                sessionId,
                teachingSessionId,
                error: asErrorLike(retryError).message || String(retryError),
              });
            }
          });
        }
      } catch (error: unknown) {
        logger.warn('[simulation-coordinator] timebox-skip endSession 失败（不阻断跳课）', {
          sessionId,
          error: asErrorLike(error).message || String(error)
        });
      }
      const skipResult = await ctx.completeCheckpointedSimulationTask(
        sessionId,
        session,
        skipLearningState,
        milestones,
        skipTaskRuntime,
        logs
      );
      if (!skipResult) {
        throw new Error('待跳过的任务不在当前学习路径中');
      }
      if (!skipResult.success && skipResult.currentTaskStopped) {
        // completeTask 失败：保留 pending checkpoint（会话 running，可恢复续传）
        return {
          success: false,
          taskCompleted: false,
          currentTaskStopped: true,
          logs,
          error: skipResult.error || '跳过本课失败（完成结算未落库）'
        };
      }
      await ctx.addSessionLogs(sessionId, logs).catch(() => {});
      return {
        success: true,
        taskCompleted: true,
        isPathCompleted: skipResult.isPathCompleted === true,
        milestoneProgress: skipResult.milestoneProgress,
        logs,
        error: undefined
      };
    }
    
    const {
      trimmedConversationHistory,
      lastAssistantMessage,
      mergedLearnerState,
      simulationContext
    } = buildTeachingTurnContext({
      profile,
      learningState,
      stageResults,
      currentMilestone,
      currentTask,
      currentMilestoneIdx,
      milestones
    });
    
    const virtualReplyStart = Date.now();
    const { knowledgeSnapshot, learnerMemoryForSimulator } = await loadTeachTurnKnowledgeAssets(
      session.userId,
      currentTask,
      currentMilestone,
      Array.isArray(learningState.lessonKnowledgePoints)
        ? (learningState.lessonKnowledgePoints as Array<{ name: string; status: string; progress: number }>)
        : []
    );
    // 教学检查点消费（assisted 链路）：先取当前课堂（答案键已被 getSessionDetail 剥离）。
    // 判决器与模拟器必须看到同一份题面；教师 reply 正文不再打印选项（2026-10-28），
    // 因此这里必须在判决之前取到 pendingCheckpoint。
    const teachingSessionId = learningState.teachingSessionId;
    let pendingCheckpoint: PendingTeachingCheckpoint | null = null;
    if (teachingSessionId) {
      try {
        const teachingDetail = await aiTeachingOrchestrator.getSessionDetail(teachingSessionId, session.userId);
        pendingCheckpoint = (teachingDetail?.pendingCheckpoint as unknown as PendingTeachingCheckpoint | null) || null;
      } catch (checkpointDetailError) {
        logger.warn('[simulation-coordinator] 读取待答理解检查点失败（按无检查点继续）', {
          sessionId,
          teachingSessionId,
          error: asErrorLike(checkpointDetailError).message || String(checkpointDetailError),
        });
      }
    }

    // 阶段1：认知判决（BEAGLE 物理两阶段第一段；失败降级 null，不阻断叙事）
    // 受控错误（2026-10-02 小陈案例 P1-3）：概率在编排层采样（与 friction 同范式），
    // 命中时把硬指令传给判决器 + 判决器失败时直接合成判错判决——
    // 修复「判决概率交 LLM 自由把握 ⇒ 19 连对零失手」的扮演失真。
    const controlledError = decideControlledError({
      frictionBudget: getSessionFrictionBudget(session),
      struggleConcepts: profile.struggleConcepts,
      // 受控错误必须落在本轮正在教的概念上：旧实现只要 struggle 列表非空就按轮转取，
      // 会把别的技能/上节课的卡点硬塞进本轮（外部审计 P1-5）。
      currentTaskConcepts: [
        currentTask.title,
        currentTask.linkedConcept,
        currentTask.coreConcept,
        currentTask.acceptanceCriteria,
        currentMilestone.title,
        // 只用本课看板（learningState 传递），不要用 knowledgeSnapshot：
        // 后者含画像 mastered/struggling/dueReview，会把旧课卡点重新算进"本轮概念域"，
        // 使 P1-5 的域过滤在 assisted/blackbox 两条链路都失效（独立评审）。
        ...(Array.isArray(learningState.lessonKnowledgePoints)
          ? (learningState.lessonKnowledgePoints as Array<{ name?: unknown }>)
              .map((point) => point?.name)
              .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
          : []),
      ].filter((item): item is string => typeof item === 'string' && item.trim().length > 0),
      turnIndex: Number(taskRuntime.turns) || 0,
      // 真人误区语料库（2026-10-21）：命中就按有出处的具体误区演，没命中回退即兴卡点
      resolveMisconception: (concept) => {
        const hit = findMisconceptionFor(concept);
        return hit ? { statement: hit.statement, why: hit.why ?? null, source: hit.source ?? null } : null;
      },
    });
    // 稳定误区（2026-11-21）：受控错误命中真人误区时写入跨轮持有项；最多持有 3 轮，
    // 防止模型把「一个错误直觉」拖成整节课都无法收束。老师在反例轮说服后，模型显式输出
    // heldMisconception=null 即修正。
    const lessonTurn = Number(taskRuntime.turns) || 0;
    const previousHeld = mergedLearnerState?.heldMisconception || null;
    const heldMisconception: HeldMisconception | null =
      controlledError.forced && controlledError.targetMisconception && controlledError.targetConcept
        ? {
            concept: controlledError.targetConcept,
            statement: controlledError.targetMisconception.statement,
            why: controlledError.targetMisconception.why ?? null,
            source: controlledError.targetMisconception.source ?? null,
            createdTurn: lessonTurn,
          }
        : previousHeld && lessonTurn - Number(previousHeld.createdTurn ?? 0) < 3
          ? previousHeld
          : null;
    // 工作记忆超载（2026-11-21）：判决与叙事共用同一份代码信号，避免判决说"会"、演员说"乱"。
    const overloadSignal = detectTeacherOverload({
      message: lastAssistantMessage,
      tolerance: profile.profile?.cognitiveLoadTolerance ?? null,
    });
    let epistemicGrounding: any = null;
    try {
      // P1-7：判决器内容失明——此前 payload 只有画像/任务/看板，判决器看不到"老师本轮讲了什么"，
      // 却要对"本轮能否做对当前这一步"下判决，模拟器又必须服从（simulator yaml:91）。
      // 这里把执行器已经拿到的可见上下文（对话切片 + 教师最新消息）注入判决 payload 尾部。
      const judgeVisibleContext = {
        history: trimmedConversationHistory.map((item) => ({
          role: item.role === 'assistant' ? 'teacher' : 'learner',
          content: item.content,
          // 判决器与模拟器看到同一份可见上下文（#123）：配图一并带上
          ...(Array.isArray(item.images) && item.images.length > 0 ? { images: item.images } : {}),
        })),
        lastTeacherMessage: lastAssistantMessage,
      };
      const groundingRaw: any = await executeSkill(virtualLearnerEpistemicGroundingDefinition, {
        // 路由身份（2026-10-04）：扮演类技能以 VL 本人 userId 解析——user_api_configs 的
        // agnes 绑定（独立 RPM 桶）只在「调用链从用户自有 provider 起步」时生效，批跑以
        // admin 身份调用会永远回落平台 ds。技能内透传给 callPrompt 的 context.userId。
        routingUserId: simulationContext.profile.userId,
        learner: {
          profile: profile.profile || {},
          learningGoal: profile.learningGoal,
          knownConcepts: profile.knownConcepts || [],
          struggleConcepts: profile.struggleConcepts || [],
          personalityTraits: profile.personalityTraits || {},
        },
        currentTask: {
          title: currentTask.title,
          milestoneTitle: currentMilestone.title,
          acceptanceCriteria: currentTask.acceptanceCriteria || null,
          description: currentTask.description || null,
        },
        knowledgeSnapshot,
        overloadSignal,
        ...(heldMisconception ? { heldMisconception } : {}),
        visibleContext: judgeVisibleContext,
        ...(pendingCheckpoint ? { pendingCheckpoint } : {}),
        previousLearnerState: mergedLearnerState,
        ...(controlledError.forced ? { forcedCorrectness: controlledError } : {}),
      });
      epistemicGrounding = groundingRaw?.output?.epistemicGrounding || groundingRaw?.epistemicGrounding || null;
      // 判决器忽略编排层指令（比如旧版本 prompt 未同步）时兜底覆写，保证采样语义可测量。
      // targetConcept 为空时保留判决器自己定位的卡点/错误模式，别把具体性抹掉。
      if (controlledError.forced && epistemicGrounding?.sampledCorrectness !== false) {
        epistemicGrounding = {
          ...(epistemicGrounding || {}),
          sampledCorrectness: false,
          blockedConcept: controlledError.targetConcept ?? epistemicGrounding?.blockedConcept ?? null,
          errorPattern: controlledError.targetMisconception?.statement
            ?? epistemicGrounding?.errorPattern
            ?? (controlledError.targetConcept ? `卡在「${controlledError.targetConcept}」` : null),
          masteryProb: 0.15,
        };
      }
      // 工作记忆超载：判决器若仍判对，按代码信号兜底覆写（与 blackbox 同口径）。
      if (overloadSignal.overloaded && epistemicGrounding?.sampledCorrectness !== false) {
        const overloadConcept = (currentTask as { linkedConcept?: string | null }).linkedConcept
          || currentTask.title
          || null;
        const rawMastery = Number(epistemicGrounding?.masteryProb);
        epistemicGrounding = {
          ...(epistemicGrounding || {}),
          sampledCorrectness: false,
          blockedConcept: overloadConcept,
          errorPattern: '单轮信息量过载，没接住',
          masteryProb: Number.isFinite(rawMastery) ? Math.min(rawMastery, 0.3) : 0.3,
        };
      }
    } catch (groundingError) {
      logger.warn('[simulation-coordinator] 认知判决失败（降级为无硬约束叙事）', {
        sessionId,
        error: groundingError instanceof Error ? groundingError.message : String(groundingError),
      });
      // 降级路径同样执行编排层采样指令：否则「判决失败」会退化成无约束流畅答对
      if (controlledError.forced) {
        epistemicGrounding = {
          sampledCorrectness: false,
          blockedConcept: controlledError.targetConcept,
          errorPattern: controlledError.targetMisconception?.statement
            ?? (controlledError.targetConcept ? `卡在「${controlledError.targetConcept}」` : null),
          masteryProb: 0.15,
        };
      }
    }

    // 日期模拟：把"第几天/已过几天"作为可选输入注入（未开启则为 null，输入里省略 = 现网不变）
    const temporalContext = await simulatedDayService.getTemporalContext(session).catch(() => null);
    // Q4：到期旧知的概率化提取判定（代码裁决，确定性可回放；按模拟日作为步进种子，同一天内稳定）
    const memoryRecall = await buildAssistedMemoryRecall(
      session.userId,
      session.id,
      Number(temporalContext?.dayIndex) || 0
    ).catch(() => []);
    // 提取四态回写 FSRS（2026-11-19）：代码裁决的 CLEAR/VAGUE/CONFUSED/FAILED 不再只是
    // 模拟器提示；按 review:completed canonical 口径更新掌握度/稳定性/到期，驱动后续复习。
    if (memoryRecall.length > 0 && teachingSessionId) {
      await recordAssistedMemoryRecallOutcomes({
        userId: session.userId,
        teachingSessionId,
        pathId: session.learningPathId ?? null,
        dayIndex: Number(temporalContext?.dayIndex) || 0,
        hints: memoryRecall,
        occurredAt: simulatedNowOr(),
      });
    }

    // 教学检查点消费（assisted 链路）：已在判决前取到 pendingCheckpoint，这里直接复用。

    const virtualReplyOutput = await ctx.retryLearnUpstream(sessionId, 'simulate-teaching-turn', () => executeSkill(virtualLearnerLearnTurnSimulatorDefinition, {
      // 同上：扮演身份 = VL 本人（接通 agnes 独立 RPM 桶）
      routingUserId: simulationContext.profile.userId,
      learner: {
        profile: profile.profile || {},
        learningGoal: profile.learningGoal,
        knownConcepts: profile.knownConcepts || [],
        struggleConcepts: profile.struggleConcepts || [],
        personalityTraits: profile.personalityTraits || {},
      },
      story: parseStoryContextFromStageResults(stageResults),
      visibleContext: {
        history: trimmedConversationHistory.map((item) => ({
          role: item.role === 'assistant' ? 'teacher' : 'learner',
          content: item.content,
          ...(Array.isArray(item.images) && item.images.length > 0 ? { images: item.images } : {}),
        })),
        lastTeacherMessage: lastAssistantMessage,
      },
      currentPhase: simulationContext.learnerState.phaseFocus,
      previousLearnerState: mergedLearnerState,
      currentTask: {
        title: currentTask.title,
        milestoneTitle: currentMilestone.title,
        // 学习者自评“是否达成”要与教师侧用同一判据（subtasks 表已有该字段）
        acceptanceCriteria: currentTask.acceptanceCriteria || null,
        description: currentTask.description || null,
      },
      knowledgeSnapshot,
      overloadSignal,
      ...(heldMisconception ? { heldMisconception } : {}),
      learnerMemory: learnerMemoryForSimulator,
      ...(memoryRecall.length ? { memoryRecall } : {}),
      ...(pendingCheckpoint ? { pendingCheckpoint } : {}),
      epistemicGrounding,
      ...(temporalContext ? { temporalContext } : {}),
      turnIndex: runtimeTurns,
      turnBudget: LEARN_LEARNER_SOFT_TURN_BUDGET,
      frictionBudget: getSessionFrictionBudget(session),
    }));

    const resolvedLearnState = resolveSimLearnerState(virtualReplyOutput);
    // P1-4：判决服从核验——virtualReplyResult 组装时对 blockedConcept 与 reply 做一致性检查。
    // 判错轮 reply 未暴露卡点 / 却宣称"已会" / 自评掌握度越过 masteryProb 上界 → 记 drift，
    // 随会话日志落证据链（区分「判决→服从→答错」与「判决→翻案→答对」，供 VL-1 受控错误锚点甄别）。
    const rawGroundingCompliance = auditGroundingCompliance({
      grounding: epistemicGrounding,
      reply: virtualReplyOutput?.reply || '',
      learnerState: resolvedLearnState as { conceptualMastery?: number; proceduralMastery?: number } | null,
    });
    // P1-4 最低验收：判错轮把自评掌握度钳制到 masteryProb 上界（判决缺失/判对原样）。
    const masteryClamp = clampLearnerStateToJudgment(
      resolvedLearnState as Record<string, unknown>,
      epistemicGrounding
    );
    const clampedLearnState = masteryClamp.learnerState;
    const groundingCompliance = masteryClamp.clampedFields.length
      ? {
          ...auditGroundingCompliance({
            grounding: epistemicGrounding,
            reply: virtualReplyOutput?.reply || '',
            learnerState: clampedLearnState as { conceptualMastery?: number; proceduralMastery?: number } | null,
          }),
          masteryClampedFields: masteryClamp.clampedFields,
          preClampDrift: rawGroundingCompliance.drift,
        }
      : rawGroundingCompliance;
    const virtualReplyResult = {
      success: !!virtualReplyOutput?.reply,
      userVisible: virtualReplyOutput?.reply || '',
      learnerState: clampedLearnState,
      learnerFeedback: virtualReplyOutput?.learnerFeedback,
      runtimeEnvelope: virtualReplyOutput?.runtimeEnvelope || null,
      internal: {
        emotion: virtualReplyOutput?.emotion,
        learnerState: clampedLearnState,
        learnerFeedback: virtualReplyOutput?.learnerFeedback,
        // 判决 + 服从核验：随 internal 一并透出，供日志证据与后续消费方核对
        epistemicGrounding: epistemicGrounding || null,
        groundingCompliance
      }
    };
    
    if (!virtualReplyResult.success || !virtualReplyResult.userVisible) {
      const errorMsg = !virtualReplyOutput?.reply ? '学习者回复生成失败' : '学习者回复为空';
      throw new Error(errorMsg);
    }
    
    logs.push({
      timestamp: new Date().toISOString(),
      phase: 'teaching-reply',
      durationMs: Date.now() - virtualReplyStart,
      details: {
        output: {
          reply: virtualReplyResult.userVisible,
          currentTask: currentTask.title,
          currentMilestone: currentMilestone.title,
          learnerState: virtualReplyResult.learnerState || virtualReplyResult.internal?.learnerState,
          runtimeEnvelope: virtualReplyResult.runtimeEnvelope,
          learnerFeedback: virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
          emotion: virtualReplyResult.internal?.emotion,
          // P1-4：主链路判决结构化落证据（session 日志）——判决字段 + 服从核验结果
          epistemicGrounding: epistemicGrounding || null,
          groundingCompliance
        }
      }
    });
    
    let aiResponse = '';
    // 本轮写入学习者可见历史的用户消息：检查点提交时与 payload 对齐（P0-4），
    // 普通聊天就是模拟器原话。
    let learnerVisibleMessage = '';
    // 本课知识看板（随 learningState 传递，不写画像基线；课后统一回写）
    let lessonKnowledgePoints: Array<{ name: string; status: string; progress: number }> =
      Array.isArray(learningState.lessonKnowledgePoints)
        ? (learningState.lessonKnowledgePoints as Array<{ name: string; status: string; progress: number }>)
        : [];
    // 本课被判错降级的看板概念（mastered → learning）。必须在任务结算的画像回写里
    // 显式移除，否则 knownConcepts 的 union-only 语义会让降级在下一课被读回 mastered。
    let lessonDowngradedConcepts: Array<{ name: string; from: string; to: string }> =
      Array.isArray(learningState.lessonDowngradedConcepts)
        ? (learningState.lessonDowngradedConcepts as Array<{ name: string; from: string; to: string }>)
            .filter((item) => item && typeof item.name === 'string' && item.name.trim())
            .map((item) => ({ name: String(item.name).trim(), from: String(item.from || 'mastered'), to: String(item.to || 'learning') }))
        : [];
    // 本轮教师配图（#123）：教学回合产出后随教师消息进学习者可见上下文（模拟学习者"看得见图"）
    let teacherImages: ConversationHistoryItem['images'] | undefined;
    // 本轮课堂白板/结构图的文本化（2026-11-11 外部评审隐患 3）：与配图同口径，让学习者"看得见图"
    let teacherWhiteboard: string | undefined;
    const nextTaskIdx = currentTaskIdx;
    const nextMilestoneIdx = currentMilestoneIdx;
    let learningStepError: string | null = null;
    // 中止类（客户端断开 / 进程重启取消 in-flight 上游）：**非终局**，保留 task 可续跑，
    // 不把会话打成 failed（见 isAbortLikeLearnError 注释 / 跑数观察 #3）。
    let learningStepInterrupted: string | null = null;
    // 教学回合「模型抖动」暂停（新发现问题 #3）：**非终局**，保留 task 可续跑，
    // 不把会话打成 failed，只落 runtimeStats.lastError 标记。
    let learningStepPaused: string | null = null;
    // 暂停原因码（分诊用：模型抖动 vs 上游突发不可用）
    let learningStepPauseCode: string | null = null;
    let closureDecision: LearningClosureDecision | null = null;
    let closureTrace: TeachingState['closureTrace'] = learningState.closureTrace || null;
    let shouldStopCurrentTask = false;

    let teachingRevision = teachingSessionId
      ? await ctx.resolveTeachingRevision(teachingSessionId, session.userId, learningState.teachingRevision)
      : undefined;
    
    if (teachingSessionId) {
      try {
        const aiResponseStart = Date.now();
        await ctx.assertCurrentSessionLeaseOwned(sessionId);
        const aiResult = await ctx.runTeachingTurnWithStepRetry({
          sessionId,
          userId: session.userId,
          teachingSessionId,
          learnerMessage: virtualReplyResult.userVisible,
          teachingRevision,
          pendingCheckpoint,
          checkpointAnswer: virtualReplyOutput?.checkpointAnswer || null,
          failedConceptFollowupGuard: experimentArm !== 'A',
        });
        teachingRevision = aiResult.revision;
        
        aiResponse = aiResult.aiResponse || '';
        learnerVisibleMessage = aiResult.learnerVisibleMessage || virtualReplyResult.userVisible;
        teacherImages = Array.isArray(aiResult.images) && aiResult.images.length > 0
          ? aiResult.images.map((image) => ({ url: image.url, caption: image.caption ?? null }))
          : undefined;
        // 课堂可见内容（2026-11-30 全流程对齐）：白板之外，真人还能看到知识看板、
        // 课堂契约/进度、课末终检、同伴发言与补充材料；assisted 与 blackbox 同源序列化。
        teacherWhiteboard = `${buildTeacherWhiteboardText(aiResult)}${buildClassroomArtifactsText(aiResult)}` || undefined;
        
        // P1-6：看板 × 判决对账——判错轮里被 blockedConcept 命中的教师侧看板项若仍标 mastered，
        // 落库前降级为 learning（progress ≤40），避免教师看板与判决器自相矛盾（audit n=12 中 6 条）。
        // 判决缺失/非判错轮 → 原样（宁松勿误伤）。
        const boardReconciliation = reconcileKnowledgeBoardWithJudgment(
          aiResult.knowledgePoints,
          epistemicGrounding
        );
        // 记忆引擎：教学回合后增量写 memory_traces（知识看板状态 → 内化强度）
        persistKnowledgeState(session.userId, boardReconciliation.points as Array<{ name: string; status: string; progress: number }>, sessionId);
        // 画像基线隔离（外部审计 P2-9）：旧实现在每个教学回合把看板 union 进画像
        // knownConcepts/struggleConcepts，人设的"先验掌握/易卡"被本课进度污染，
        // 下一课甚至同一课后续轮次的判决器/受控错误都读到被改写过的先验。
        // 本课看板改为随 learningState 传递（lessonKnowledgePoints），
        // 画像只在课后由 persistAssistedLearnerMemory + curator 统一回写。
        // 检查点提交回合的 knowledgePoints 恒为空（submit 结果不携带看板），
        // 此时必须保留上一回合看板，否则下一回合的判决/受控错误退回画像先验。
        if (Array.isArray(aiResult.knowledgePoints) && aiResult.knowledgePoints.length > 0) {
          lessonKnowledgePoints = boardReconciliation.points
            .filter((point) => point && typeof point.name === 'string' && point.name.trim())
            .map((point) => ({
              name: String(point.name),
              status: String(point.status),
              progress: Number.isFinite(Number(point.progress)) ? Number(point.progress) : 0,
            }));
        }
        // 降级跨回合累积：同一概念最终被重新掌握时，画像回写里 mastered 会把它重新并回去，
        // 因此这里只记录"本课发生过降级"，不在这里判定最终状态。
        if (boardReconciliation.downgraded.length > 0) {
          const merged = new Map(lessonDowngradedConcepts.map((item) => [item.name, item]));
          for (const item of boardReconciliation.downgraded) merged.set(item.name, item);
          lessonDowngradedConcepts = Array.from(merged.values());
        }
        
        closureDecision = computeClosureDecision(
          aiResult.closureSignal,
          virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
          // P1-5：#46 拍板后判决降级为观测信号（judgeBlocked 留痕），不再否决教师权威结课。
          epistemicGrounding
        );

        logs.push({
          timestamp: new Date().toISOString(),
          phase: 'teaching-response',
          durationMs: Date.now() - aiResponseStart,
          details: {
            output: {
              aiResponse,
              isCompletion: aiResult.isCompletion,
              autoEnded: aiResult.autoEnded || false,
              cognitiveLevel: aiResult.cognitiveLevel,
              knowledgePoint: aiResult.knowledgePoint || null,
              knowledgePoints: aiResult.knowledgePoints,
              strategies: aiResult.strategies,
              peerTriggered: aiResult.peerTriggered,
              peerMessage: aiResult.peerMessage || null,
              currentState: aiResult.currentState || null,
              promptDebug: aiResult.promptDebug || null,
              closureDecision,
              // P1-6：对账降级留痕（哪些看板项因判决被判错而降级）
              knowledgeBoardReconciliation: boardReconciliation.downgraded.length
                ? boardReconciliation.downgraded
                : null,
              // P1-6：实际 profile knownConcepts 移除留痕（下一轮 mastered 不再读回）
              profileKnownConceptsDemotion: boardReconciliation.downgraded.length
                ? boardReconciliation.downgraded
                : null
            }
          }
        });
        
        // 收束循环熔断（2026-10-10 逐字稿评审）：学员连续 N 轮自评完成而教学系统不给收束信号
        // → 按学员意愿结课。连击计数与 buildNextLearningState 的 taskRuntime.learnerDoneStreak 同口径。
        // 延伸学（#124）：延伸段是有界陪学，收尾由 shouldCompleteExtension 判，不走正常课界的熔断。
        const extensionActive = isExtensionActive(learningState.extensionRuntime);
        const currentLearnerFeedback = virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null;
        const learnerDoneStreak = advanceLearnerDoneStreak(
          taskRuntime.taskId === currentTask.id ? Number(taskRuntime.learnerDoneStreak) || 0 : 0,
          closureDecision
        );
        const closureLoopBreak = !extensionActive && shouldBreakClosureLoop(learnerDoneStreak);
        if (closureLoopBreak) {
          // 课堂契约完成门（2026-11-19 真课实证）：熔断的语义是「尊重学员结束意愿」，
          // 不是「认定这节课学会了」。契约未达成时降级为停课不结算（学员仍能下课，
          // 但 task 不标完成），否则契约门会被「学员连说三次学完了」直接旁路。
          const loopBreakTeachingSessionId = teachingSessionId
            || (typeof taskRuntime.teachingSessionId === 'string' ? taskRuntime.teachingSessionId : null);
          if (loopBreakTeachingSessionId) {
            const gateSession = await teachingSessionRepository
              .getById(loopBreakTeachingSessionId)
              .catch(() => null);
            const gate = evaluateLessonContractGate(gateSession?.teachingState);
            if (gate.enforced && !gate.met) {
              return await stopTaskForUnmetLessonContract({
                teachingSessionId: loopBreakTeachingSessionId,
                gateSession,
                gate,
                trigger: 'learner-loop-break',
                taskRuntime,
                currentTask,
                learningState,
                teachingRevision,
              });
            }
          }
          closureDecision = {
            ...closureDecision,
            canCompleteTask: true,
            closureAuthority: 'learner-loop-break',
            reason: `连续 ${learnerDoneStreak} 轮学员自评完成而教学系统未给收束信号，触发收束循环熔断，按学员意愿结课`,
          };
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'stage-transition',
            details: {
              output: {
                action: 'closure-loop-break',
                learnerDoneStreak,
                threshold: LEARN_CLOSURE_LOOP_BREAK_TURNS,
                currentTask: currentTask.title,
                message: closureDecision.reason
              }
            }
          });
        }

        // 学习者主动离场（D1，2026-11-19）：学员说「今天先到这/我跟不动了」时，
        // 不能继续让教师追问到 40 回合上限。尊重离场，但任务不结算（下次可续）。
        // 教师已经明确可结课时不走本分支，交给正常完成链路。
        const learnerExitRequested = !extensionActive && virtualReplyOutput?.shouldEnd === true;
        if (learnerExitRequested && !closureDecision.canCompleteTask) {
          const exitTeachingSessionId = teachingSessionId
            || (typeof taskRuntime.teachingSessionId === 'string' ? taskRuntime.teachingSessionId : null);
          const exitReason = typeof virtualReplyOutput?.endReason === 'string'
            ? virtualReplyOutput.endReason
            : 'other';
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'stage-transition',
            details: {
              output: {
                action: 'learner-exit-requested',
                reason: exitReason,
                currentTask: currentTask.title,
              },
            },
          });
          if (exitTeachingSessionId) {
            return await stopTaskForLearnerExit({
              teachingSessionId: exitTeachingSessionId,
              reason: exitReason,
              taskRuntime,
              currentTask,
              learningState,
              teachingRevision,
            });
          }
          return { success: true, taskCompleted: false, currentTaskStopped: true, logs };
        }

        // 延伸学（#124 assisted 轨）：extension 模式下教学引擎不产生完成信号（延伸课不结算任务），
        // 收尾由本层判——跑满回合上限或学员表示学够了，就合成收束信号回到正常任务结算链路。
        if (extensionActive) {
          const extensionRuntime = learningState.extensionRuntime as NonNullable<TeachingState['extensionRuntime']>;
          if (shouldCompleteExtension({ runtime: extensionRuntime, learnerFeedback: currentLearnerFeedback })) {
            const extensionTurns = (Number(extensionRuntime.turns) || 0) + 1;
            closureDecision = {
              ...closureDecision,
              teacherReady: true,
              canCompleteTask: true,
              closureAuthority: 'extension-complete',
              reason: `延伸学已进行 ${extensionTurns} 回合（上限 ${extensionRuntime.maxTurns}），收束延伸课并结算本任务`,
            };
            logs.push({
              timestamp: new Date().toISOString(),
              phase: 'stage-transition',
              details: {
                output: {
                  action: 'extension-complete',
                  extensionTurns,
                  maxTurns: extensionRuntime.maxTurns,
                  currentTask: currentTask.title,
                  message: closureDecision.reason
                }
              }
            });
          }
        }

        // 复习课有界收束（#104）：到期点可能很多（注入上限 20），教师会围绕任务目标持续发问；
        // 跑满回合上限即收束（复习课不结算任务，见下方 classroomMode==='review' 分支）。
        if (learningState.classroomMode === 'review' && !closureDecision.canCompleteTask) {
          const reviewTurns = (taskRuntime.taskId === currentTask.id ? Number(taskRuntime.turns) || 0 : 0) + 1;
          if (reviewTurns >= LEARN_REVIEW_TURN_CAP) {
            closureDecision = {
              ...closureDecision,
              teacherReady: true,
              canCompleteTask: true,
              closureAuthority: 'review-turn-cap',
              reason: `复习课已进行 ${reviewTurns} 回合（上限 ${LEARN_REVIEW_TURN_CAP}），收束并回写复习结果`,
            };
            logs.push({
              timestamp: new Date().toISOString(),
              phase: 'stage-transition',
              details: {
                output: {
                  action: 'review-turn-cap',
                  reviewTurns,
                  cap: LEARN_REVIEW_TURN_CAP,
                  currentTask: currentTask.title,
                  message: closureDecision.reason
                }
              }
            });
          }
        }

        // 课堂探针（2026-10-21）：逐回合记录收束轨迹；连续无进展即提前收课，不再烧满回合上限。
        // 复习课/延伸课各有自己的有界收束口径，不参与卡死判定。
        const closureTurn = (taskRuntime.taskId === currentTask.id ? Number(taskRuntime.turns) || 0 : 0) + 1;
        closureTrace = appendClosureTrace(learningState.closureTrace, {
          turn: closureTurn,
          teacherReady: closureDecision.teacherReady === true,
          judgeFalse: closureDecision.judgeBlocked === true,
          mastery: typeof (clampedLearnState as { conceptualMastery?: unknown } | null)?.conceptualMastery === 'number'
            ? Number((clampedLearnState as { conceptualMastery?: number }).conceptualMastery)
            : null,
        });
        const stuckVerdict = learningState.classroomMode === 'review' || extensionActive
          ? { stuck: false, reason: null as string | null, masteryDelta: null as number | null, judgeFalseCount: 0 }
          : evaluateStuckClosure({ trace: closureTrace, totalTurns: closureTurn });

        if (stuckVerdict.stuck && !closureDecision.canCompleteTask) {
          await ctx.assertCurrentSessionLeaseOwned(sessionId);
          // 课堂契约完成门（2026-11-19 真课实证的旁路）：卡死收课原先只 endSession，
          // 但 taskRuntime 仍带着已 closed 的 teachingSessionId；下一次调用命中
          // 「会话已 completed → 补结算」恢复分支，契约未达成的任务被直接标完成
          // （实测 u05 task2：lessonReport.met=false 仍结算）。契约未达成时改为停课不结算，
          // 清掉课堂绑定，下一次进入同一 task 重新开课。
          const stuckGateSession = await teachingSessionRepository
            .getById(teachingSessionId)
            .catch(() => null);
          const stuckGate = evaluateLessonContractGate(stuckGateSession?.teachingState);
          if (stuckGate.enforced && !stuckGate.met) {
            const contractStuckLearningState: TeachingState = {
              ...learningState,
              teachingSessionId: null,
              closureTrace,
              lessonKnowledgePoints,
              lessonDowngradedConcepts,
              // 本轮也是本课最后一回合：对话与主观状态必须落库（同下方卡死分支）。
              latestLearnerFeedback: virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
              closureDecision,
              conversationHistory: [
                ...(learningState.conversationHistory || []),
                { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
                {
                  role: 'assistant',
                  content: buildTeacherVisibleContent(aiResponse, aiResult),
                  ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
                }
              ],
            };
            return await stopTaskForUnmetLessonContract({
              teachingSessionId,
              gateSession: stuckGateSession,
              gate: stuckGate,
              trigger: 'stuck',
              taskRuntime,
              currentTask,
              learningState: contractStuckLearningState,
              teachingRevision,
            });
          }
          const attribution = {
            taskId: currentTask.id,
            taskTitle: currentTask.title,
            turns: closureTurn,
            reason: stuckVerdict.reason,
            masteryDelta: stuckVerdict.masteryDelta,
            judgeFalseCount: stuckVerdict.judgeFalseCount,
            trace: closureTrace,
            lastClosureReason: closureDecision.reason || null,
            lastTeacherMessage: String(aiResponse || '').slice(0, 600),
          };
          await aiTeachingOrchestrator
            .endSession(teachingSessionId, 'non-convergence', teachingRevision)
            .catch((error: unknown) => {
              logger.warn('[simulation-coordinator] 卡死收课 endSession 失败（继续收口）', {
                sessionId,
                teachingSessionId,
                error: asErrorLike(error).message
              });
            });
          const stuckLearningState: TeachingState = {
            ...learningState,
            teachingSessionId: null,
            closureTrace,
            lessonKnowledgePoints,
            lessonDowngradedConcepts,
            // 卡死也是本课的最后一回合：对话与主观状态必须落库，否则离线评审/逐字稿
            // 会看到少一轮的课堂（学员最后一问、老师最后一答都不在）。
            latestLearnerFeedback: virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
            closureDecision,
            conversationHistory: [
              ...(learningState.conversationHistory || []),
              { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
              {
                role: 'assistant',
                content: buildTeacherVisibleContent(aiResponse, aiResult),
                ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
              }
            ],
            taskRuntime: {
              ...(taskRuntime as Record<string, unknown>),
              status: 'timeout',
              taskId: currentTask.id,
              taskTitle: currentTask.title,
              turns: closureTurn,
              closureAttribution: attribution,
            },
          };
          await ctx.updateTeachingStatePreservingControlFlags(sessionId, stuckLearningState);
          // 归因留痕（append-only）：teaching 会被下一次 restart 整包重写，
          // 只写 taskRuntime 的话当晚就会丢（实测 8 次非收敛只剩 endReason）。
          try {
            await ctx.appendStuckAttribution(sessionId, {
              at: new Date().toISOString(),
              ...attribution,
            });
          } catch (error: unknown) {
            logger.warn('[simulation-coordinator] 卡死归因留痕失败（不影响收口）', {
              sessionId,
              error: asErrorLike(error).message
            });
          }
          logger.warn('[simulation-coordinator] 卡死判定收课', {
            sessionId,
            ...attribution
          });
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'closure-attribution',
            details: {
              output: {
                action: 'stuck-unclosed',
                ...attribution,
                message: `连续 ${closureTrace.length} 回合无收束信号且掌握度不再变化，判定卡死并提前收课（未结算任务）`,
              }
            }
          });
          await ctx.addSessionLogs(sessionId, logs);
          return {
            success: true,
            userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
            aiResponse,
            milestoneProgress: {
              currentMilestone: nextMilestoneIdx + 1,
              totalMilestones: milestones.length,
              currentTask: currentTask.title
            },
            isPathCompleted: false,
            taskCompleted: false,
            currentTaskStopped: true,
            logs
          };
        }

        if (closureDecision.canCompleteTask) {
          await ctx.assertCurrentSessionLeaseOwned(sessionId);
          // 复习课（#104 校准取样）：收束走 complete_review（wrapup + 复习结果回写记忆引擎），
          // **不结算任务**——复习不是任务完成课。一课一停，下一次复习由调用方重新 start-learning。
          if (learningState.classroomMode === 'review') {
            const reviewFinalizedAt = new Date().toISOString();
            let reviewFinalizeError: string | null = null;
            try {
              await sessionFinalizationService.finalize({
                sessionId: teachingSessionId,
                userId: session.userId,
                action: 'complete_review',
                operationId: `review:${teachingSessionId}:${teachingRevision}`,
                revision: teachingRevision,
              });
            } catch (reviewError: unknown) {
              reviewFinalizeError = asErrorLike(reviewError).message || 'review finalize failed';
              logger.warn('[simulation-coordinator] 复习课 complete_review 失败，降级为 end_only 收束', {
                sessionId,
                teachingSessionId,
                error: reviewFinalizeError
              });
              await aiTeachingOrchestrator
                .endSession(teachingSessionId, 'review-completed', teachingRevision)
                .catch(() => undefined);
            }
            const reviewConversationHistory = [
              ...(learningState.conversationHistory || []),
              { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
              {
                role: 'assistant',
                content: buildTeacherVisibleContent(aiResponse, aiResult),
                ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
              }
            ];
            const reviewLearningState = {
              ...learningState,
              ...learningState,lessonKnowledgePoints,lessonDowngradedConcepts,
              // 课堂已结束：清掉绑定，避免下一次误在已完结课堂里继续推回合
              teachingSessionId: null,
              teachingRevision: null,
              latestLearnerFeedback: currentLearnerFeedback,
              closureDecision,
              taskRuntime: {
                ...taskRuntime,
                status: 'review_completed',
                taskId: currentTask.id,
                taskTitle: currentTask.title,
                reviewCompletedAt: reviewFinalizedAt,
                error: reviewFinalizeError,
                updatedAt: reviewFinalizedAt
              },
              conversationHistory: reviewConversationHistory
            };
            await ctx.updateTeachingStatePreservingControlFlags(sessionId, reviewLearningState);
            // 复习课不结算任务，因此不会走 completeCheckpointedSimulationTask 的记忆回写；
            // 判决降级必须在这里单独落画像，否则复习课里判错的概念永远停留在 mastered。
            if (lessonDowngradedConcepts.length > 0) {
              await writeProfileConceptsAfterLesson(session.userId, [], {
                source: 'assisted-review',
                downgraded: lessonDowngradedConcepts,
              });
            }
            logs.push({
              timestamp: reviewFinalizedAt,
              phase: 'stage-transition',
              details: {
                output: {
                  action: 'review-class-complete',
                  taskId: currentTask.id,
                  taskTitle: currentTask.title,
                  teachingSessionId,
                  reviewFinalizeError,
                  message: '复习课已收束（不结算任务）'
                }
              }
            });
            await ctx.addSessionLogs(sessionId, logs);
            return {
              success: true,
              userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
              aiResponse,
              milestoneProgress: {
                currentMilestone: nextMilestoneIdx + 1,
                totalMilestones: milestones.length,
                currentTask: currentTask.title
              },
              isPathCompleted: false,
              taskCompleted: false,
              currentTaskStopped: true,
              logs
            };
          }
          const endResult = await aiTeachingOrchestrator.endSession(
            teachingSessionId,
            'task-completed',
            teachingRevision
          );
          teachingRevision = endResult.revision;

          // 建议处置采样（2026-10-21）：收束带回的重排建议会挂在本节课堂的 advisory 上，
          // 真人侧由前端「保留/稍后再看/预览/已采用」调用同一 repository 方法记账；VL 此前没有通道，
          // 336 条建议的 learnerResponse 全空。显式配置后才记录；keep/later/preview 只留痕，
          // adopt 走与真人相同的 replan 成功后才记账（否则执行档永远是 0，无法评估漏斗）。
          if (endResult.advisory?.shouldSuggest === true && advisoryResponse) {
            try {
              if (['keep', 'later', 'preview'].includes(advisoryResponse)) {
                await teachingSessionRepository.recordAdvisoryResponse(
                  teachingSessionId,
                  session.userId,
                  advisoryResponse as 'keep' | 'later' | 'preview'
                );
              } else if (advisoryResponse === 'adopt') {
                const advisory = endResult.advisory as Record<string, any>;
                const recommendation = String(advisory.recommendation || 'reinforce');
                const targetStage = Number(advisory.targetStageNumber);
                const stageParams = Number.isFinite(targetStage) && targetStage > 0
                  ? (advisory.scope === 'downstream_path'
                    ? { fromStageNumber: targetStage }
                    : { stageNumber: targetStage })
                  : {};
                // 同一路径已有后台重排在跑时，再发一次只会撞 PATH_REPLAN_SNAPSHOT_CHANGED
                // （跑批实测 4 次），并把正在学习的任务指针一起改乱。此时只记处置，
                // 让在途重排覆盖这次建议；等它结束后的下一次收束再按新路径判断。
                //
                // 注意不能看 learning_paths.activeGenerationRunId：它在成功收尾时不会清空，
                // 跑批实测三条路径都残留着已 succeeded 的 run，导致 adopt 全被跳过、
                // replanReason 恒 null。以运行表中真正 queued/processing 且租约未过期的行为准。
                const activeReplan = await prisma.path_generation_runs.findFirst({
                  where: {
                    learningPathId: session.learningPathId,
                    status: { in: ['queued', 'processing'] },
                    OR: [
                      { leaseExpiresAt: null },
                      { leaseExpiresAt: { gt: new Date() } },
                    ],
                  },
                  select: { id: true },
                }).catch(() => null);
                if (activeReplan) {
                  await teachingSessionRepository.recordAdvisoryResponse(
                    teachingSessionId,
                    session.userId,
                    'adopt'
                  );
                } else {
                  const replanResult = await learningService.requestPathReplan({
                    pathId: session.learningPathId,
                    userId: session.userId,
                    triggerSource: 'ai-teaching',
                    reason: `虚拟学习者按建议调整后续阶段（${recommendation}）`,
                    mode: recommendation === 'accelerate' ? 'compress' : 'overwrite',
                    requireConfirmation: false,
                    ...stageParams,
                    evidence: { advisoryAction: recommendation, advisory }
                  });
                  // 与前端同口径：只有真正执行（未被转成待确认）才记 adopt。
                  if (replanResult?.status !== 'awaiting-confirmation' && replanResult?.enabled !== false) {
                    await teachingSessionRepository.recordAdvisoryResponse(
                      teachingSessionId,
                      session.userId,
                      'adopt'
                    );
                  }
                }
              }
            } catch (error: unknown) {
              logger.warn('[simulation-coordinator] 建议处置留痕/执行失败（不影响收束）', {
                sessionId,
                teachingSessionId,
                action: advisoryResponse,
                error: asErrorLike(error).message || String(error)
              });
            }
          }

          // 延伸学（#124 assisted 轨）：正课收束时学员明确表达过延伸意愿 → 本任务暂不结算，
          // 先另起一节 extension 课堂陪学一段（有界回合），跑满后再回到这里的结算链路。
          // 每个任务只尝试一次（sourceTaskId 兼作已延伸标记）；开课失败 fail-open，不阻塞任务结算。
          // 2026-10-21：模型从不表达延伸意愿（5017/5017 false），加 extensionProbe —— 每会话一次强制开课。
          const extensionAlreadyForTask = learningState.extensionRuntime?.sourceTaskId === currentTask.id;
          const extensionProbePending = extensionProbe && learningState.extensionProbeUsed !== true;
          const wantsExtensionForTask = currentLearnerFeedback?.wantsExtension === true;
          if (!extensionActive && !extensionAlreadyForTask && (wantsExtensionForTask || extensionProbePending)) {
            try {
              const extensionSession = await aiTeachingOrchestrator.startSession({
                userId: session.userId,
                taskId: currentTask.id,
                mode: 'extension',
              });
              const extensionStartedAt = new Date().toISOString();
              const extensionLearningState = {
                ...learningState,
                ...learningState,lessonKnowledgePoints,lessonDowngradedConcepts,
                teachingSessionId: extensionSession.sessionId,
                teachingRevision: extensionSession.revision,
                latestLearnerFeedback: currentLearnerFeedback,
                ...(extensionProbePending ? { extensionProbeUsed: true } : {}),
                extensionRuntime: {
                  active: true,
                  extensionSessionId: extensionSession.sessionId,
                  sourceSessionId: teachingSessionId,
                  sourceTaskId: currentTask.id,
                  turns: 0,
                  maxTurns: LEARN_EXTENSION_MAX_TURNS,
                  startedAt: extensionStartedAt,
                },
                teachingSessionHistory: [
                  ...(Array.isArray(learningState.teachingSessionHistory) ? learningState.teachingSessionHistory : []),
                  {
                    teachingSessionId: extensionSession.sessionId,
                    taskId: currentTask.id,
                    taskTitle: currentTask.title,
                    status: 'extension',
                    startedAt: extensionStartedAt,
                  },
                ],
                taskRuntime: {
                  ...taskRuntime,
                  status: 'extension_running',
                  taskId: currentTask.id,
                  taskTitle: currentTask.title,
                  teachingSessionId: extensionSession.sessionId,
                  lessonSessionId: teachingSessionId,
                  updatedAt: extensionStartedAt,
                },
                conversationHistory: [
                  ...(learningState.conversationHistory || []),
                  { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
                  {
                    role: 'assistant',
                    content: buildTeacherVisibleContent(aiResponse, aiResult),
                    ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
                  }
                ],
              };
              await ctx.updateTeachingStatePreservingControlFlags(sessionId, extensionLearningState);
              logs.push({
                timestamp: extensionStartedAt,
                phase: 'stage-transition',
                details: {
                  output: {
                    action: 'extension-session-start',
                    taskId: currentTask.id,
                    lessonSessionId: teachingSessionId,
                    extensionSessionId: extensionSession.sessionId,
                    maxTurns: LEARN_EXTENSION_MAX_TURNS,
                    probe: extensionProbePending && !wantsExtensionForTask,
                    message: extensionProbePending && !wantsExtensionForTask
                      ? '延伸学探针：正课收束后强制进入延伸陪学（本任务暂不结算）'
                      : '学员表达延伸意愿，正课收束后进入延伸陪学（本任务暂不结算）',
                  }
                }
              });
              await ctx.addSessionLogs(sessionId, logs);
              return {
                success: true,
                userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
                aiResponse,
                milestoneProgress: {
                  currentMilestone: nextMilestoneIdx + 1,
                  totalMilestones: milestones.length,
                  currentTask: currentTask.title
                },
                isPathCompleted: false,
                taskCompleted: false,
                logs
              };
            } catch (extensionError: unknown) {
              logger.warn('[simulation-coordinator] 延伸课堂启动失败，按正常收束继续（不阻塞任务结算）', {
                sessionId,
                taskId: currentTask.id,
                error: asErrorLike(extensionError).message || String(extensionError)
              });
              logs.push({
                timestamp: new Date().toISOString(),
                phase: 'error',
                details: {
                  error: asErrorLike(extensionError).message || 'extension session start failed',
                  output: {
                    action: 'extension-session-start-failed',
                    taskId: currentTask.id,
                    fallback: 'complete-task'
                  }
                }
              });
            }
          }

          const taskFinalizedAt = new Date().toISOString();
          const checkpointLearnerState = mergeLearnerState(
            profile,
            virtualReplyResult.learnerState || virtualReplyResult.internal?.learnerState,
            'teaching',
            parseStoryContextFromStageResults(stageResults)
          );
          const checkpointConversationHistory = [
            ...(learningState.conversationHistory || []),
            { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
            // 教师配图同上（#123）：结课检查点快照也保住配图
            {
              role: 'assistant',
              content: aiResponse,
              ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
            }
          ];
          const pendingTaskRuntime = {
            status: 'task_completion_pending',
            reason: closureDecision.reason,
            taskId: currentTask.id,
            taskTitle: currentTask.title,
            // 延伸段收尾时，任务结算仍归属**正课会话**（延伸课是额外陪学，不是结算课）；
            // 正课已在开延伸课时 endSession 完毕，此处对它的二次 endSession 走 completed 幂等分支。
            teachingSessionId: extensionActive
              ? ((learningState.extensionRuntime?.sourceSessionId as string | null | undefined) || teachingSessionId)
              : teachingSessionId,
            teachingRevision,
            closureDecision,
            finalizedAt: taskFinalizedAt,
            completionSource: closureDecision.closureAuthority === 'extension-complete'
              ? 'extension-completed'
              : closureLoopBreak
                ? 'learner-done-streak-break'
                : 'teacher-and-learner-feedback',
            error: null,
            updatedAt: taskFinalizedAt
          };
          const checkpointLearningState = {
            ...learningState,
            ...learningState,lessonKnowledgePoints,lessonDowngradedConcepts,
            teachingRevision,
            learnerState: checkpointLearnerState,
            latestLearnerFeedback: virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
            closureDecision,
            // 延伸课收尾：保留 sourceTaskId（本任务已延伸过），关闭 active 防重复开延伸段
            ...(learningState.extensionRuntime
              ? {
                  extensionRuntime: {
                    ...(learningState.extensionRuntime as NonNullable<TeachingState['extensionRuntime']>),
                    active: false,
                  }
                }
              : {}),
            taskRuntime: pendingTaskRuntime,
            conversationHistory: checkpointConversationHistory
          };
          await ctx.updateTeachingStatePreservingControlFlags(sessionId, checkpointLearningState);
          const taskCompletionResult = await ctx.completeCheckpointedSimulationTask(
            sessionId,
            session,
            checkpointLearningState,
            milestones,
            pendingTaskRuntime,
            logs
          );
          if (!taskCompletionResult) {
            throw new Error('待完成任务不在当前学习路径中');
          }

          if (taskCompletionResult.success) {
            if (taskCompletionResult.isPathCompleted) {
              logs.push({
                timestamp: new Date().toISOString(),
                phase: 'stage-transition',
                details: {
                  output: {
                    from: 'teaching',
                    to: 'completed',
                    message: '学习路径已完成'
                  }
                }
              });

              try {
                await ctx.generateWrapupForSession(sessionId);
                logs.push({
                  timestamp: new Date().toISOString(),
                  phase: 'stage-transition',
                  details: {
                    output: { message: '已生成学习总结' }
                  }
                });
              } catch (err: unknown) {
                logger.warn('[simulation-coordinator] 生成 wrapup 失败', { sessionId, error: asErrorLike(err).message });
                logs.push({
                  timestamp: new Date().toISOString(),
                  phase: 'error',
                  details: {
                    error: asErrorLike(err).message || 'wrapup generation failed'
                  }
                });
              }
            }

            await ctx.addSessionLogs(sessionId, logs).catch((logError: unknown) => {
              logger.warn('[simulation-coordinator] 记录任务完成日志失败', {
                sessionId,
                error: asErrorLike(logError).message || String(logError)
              });
            });
          }

          return {
            ...taskCompletionResult,
            userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
            aiResponse,
            logs
          };
        } else if (closureDecision.teacherReady) {
          shouldStopCurrentTask = true;
        }
      } catch (err: unknown) {
        const failureMessage = asErrorLike(err).message || '教学响应失败';
        if (isAbortLikeLearnError(err)) {
          // 中止（客户端断开 / 进程重启取消 in-flight 调用）：**非终局**——不把会话打成 failed，
          // 保留当前 task 供续跑；当天按"未开始"回滚，下一次 advance 可重试。
          learningStepInterrupted = failureMessage;
          logger.warn('[simulation-coordinator] Learn 被中止（非终局，可续跑）', {
            sessionId,
            error: failureMessage
          });
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'teaching-interrupted',
            details: {
              error: failureMessage,
              output: {
                currentTask: currentTask.title,
                currentMilestone: currentMilestone.title,
                action: 'teaching-step-interrupted'
              }
            }
          });
        } else if (isTeachingTurnHiccupError(err)) {
          // 新发现问题 #3：模型抖动（如 TEACHING_TURN_REPLY_MISSING）在 prompt 级 2 次 +
          // 步骤级额外重试后仍失败 → **非终局暂停**，不把会话打成 failed。
          // 边界（禁止伪造教师回复）：这里不合成任何兜底 reply/教师话术，只落可重试标记，
          // 保留同一 task 与课堂 revision，下一次 advance-day 重新推进同一回合。
          learningStepPaused = failureMessage;
          logger.warn('[simulation-coordinator] 教学回合模型抖动，暂停本回合（非终局，可续跑）', {
            sessionId,
            error: failureMessage
          });
          logs.push({
            timestamp: new Date().toISOString(),
            // 复用既有的「非终局中断」phase（类型白名单无 paused），以 action 区分暂停语义
            phase: 'teaching-interrupted',
            details: {
              error: failureMessage,
              output: {
                currentTask: currentTask.title,
                currentMilestone: currentMilestone.title,
                action: 'teaching-step-paused',
                retryable: true
              }
            }
          });
        } else if (isTransientUpstreamLearnError(err)) {
          // I-1（2026-09-23 四学段测试）：上游突发（5xx/超时/限流）把**单次调用**的重试预算耗尽——
          // 那是"这次上游没给到"，不是"这节课坏了"。与模型抖动同款处理：非终局暂停、保留同一 task
          // 与课堂 revision，下一次 advance-day 重新推进；避免一次突发就把会话打成终态 failed。
          learningStepPaused = failureMessage;
          learningStepPauseCode = 'LEARN_UPSTREAM_TRANSIENT_PAUSED';
          logger.warn('[simulation-coordinator] Learn 上游突发不可用，暂停本回合（非终局，可续跑）', {
            sessionId,
            error: failureMessage
          });
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'teaching-interrupted',
            details: {
              error: failureMessage,
              output: {
                currentTask: currentTask.title,
                currentMilestone: currentMilestone.title,
                action: 'teaching-step-upstream-paused',
                retryable: true
              }
            }
          });
        } else {
          logger.warn('[simulation-coordinator] AI教学响应失败，已停止当前学习步骤', {
            sessionId,
            error: failureMessage
          });
          learningStepError = failureMessage;
          aiResponse = `当前教学会话不可继续：${learningStepError}。请重新开始当前 task 或人工检查。`;
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'error',
            details: {
              error: failureMessage,
              output: {
                currentTask: currentTask.title,
                currentMilestone: currentMilestone.title,
                action: 'teaching-step-stopped'
              }
            }
          });
        }
      }
    } else {
      // H-3（夜间审计）：本步没有可驱动的教学会话。典型场景：并行的上一步刚按 non-convergence
      // 收课（endSession + teachingSessionId=null，设计内保留现场等 restart-learning），本步随后
      // 进来。「无绑定教学会话」是收课后的正常中间态，不是上游失败——不能像下方 learningStepError
      // 那样把整个虚拟会话终态化为 failed（F07 实锤：会话被并发步误判终态 → autopilot 同步
      // 终态化、首轮 wrapup 缺失，只能人工 restart-learning）。处理：跳过本步干净返回
      // （对齐本文件「恢复下一学习任务失败」同款 success:false + currentTaskStopped 信号形态），
      // 零会话状态写入；error 保留「没有绑定教学会话」字样——batch 驱动
      // （batch-experiment.service）靠它命中既有 regex 重置 learningStarted 走重启恢复。
      const unboundSessionMessage = '当前 Learn 没有绑定教学会话';
      // #154：卡死收课（`taskRuntime.status === 'timeout'`，见上方非收敛分支）与其它收课解绑都会把
      // 顶层 teachingSessionId 置空，本步因此拿不到可驱动的课堂。旧实现三驱动（batch / autopilot /
      // advance-day）里只有 batch 认识「没有绑定教学会话」会自动重启，autopilot 与 advance-day 不认识
      // → 会话被终态化为 failed 或每天空转（无出口）。
      // 这里不动协调层语义（仍按 H-3 干净跳过、零会话状态写入），只把返回的 error 前置一个稳定 code
      // `LEARN_CLASSROOM_UNBOUND`：让 autopilot / advance-day 能像 batch 一样把它识别成「可恢复、
      // 重启本课续跑」，三驱动口径统一。重启走各驱动既有的 restart-learning 入口与恢复上限，
      // 确定性卡死不会变成无界重启打转（达到恢复上限即按各自策略收口）。
      aiResponse = '当前 Learn 没有绑定教学会话：上一课堂已收束解绑（保留现场等待 restart-learning 续课），本步已跳过，不影响会话状态。';
      logger.warn('[simulation-coordinator] Learn 无绑定教学会话，跳过本步（非终局，不写 failed）', {
        sessionId,
        currentTask: currentTask.title
      });
      logs.push({
        timestamp: new Date().toISOString(),
        // 复用「非终局中断」phase（类型白名单），以 action 区分跳过语义
        phase: 'teaching-interrupted',
        details: {
          error: unboundSessionMessage,
          output: {
            currentTask: currentTask.title,
            currentMilestone: currentMilestone.title,
            action: 'teaching-step-skipped-unbound-classroom',
            retryable: true
          }
        }
      });
      await ctx.addSessionLogs(sessionId, logs);
      return {
        success: false,
        userMessage: virtualReplyResult.userVisible,
        aiResponse,
        logs,
        // error 前置 LEARN_CLASSROOM_UNBOUND 供 autopilot / advance-day 与 batch 统一识别为可恢复态；
        // 保留「没有绑定教学会话」原文，batch 既有 regex 仍能命中。
        error: `LEARN_CLASSROOM_UNBOUND: ${unboundSessionMessage}`,
        currentTaskStopped: true
      };
    }

    // 新发现问题 #3：教学回合模型抖动 → 非终局暂停。此处**提前返回**，不进入
    // buildNextLearningState / 终局写库：既不追加任何 assistant 消息（杜绝伪教师回复），
    // 也不把会话打成 failed；只落可重试标记并保留同一 task 供下一次 advance-day 重试。
    if (learningStepPaused) {
      await ctx.persistTeachingPauseMarker(sessionId, learningStepPaused, { code: learningStepPauseCode || undefined });
      await ctx.addSessionLogs(sessionId, logs);
      return {
        success: false,
        aiResponse: '教学回合暂时未能生成，已暂停本回合（可续跑）。',
        logs,
        error: learningStepPaused
      };
    }
    
    const isPathCompleted = nextMilestoneIdx >= milestones.length;
    
    const nextLearningState = buildNextLearningState({
      learningState,
      teachingRevision,
      isPathCompleted,
      milestones,
      nextMilestoneIdx,
      nextTaskIdx,
      virtualReply: virtualReplyResult,
      profile,
      stageResults,
      closureDecision,
      learningStepError,
      currentTask,
      teachingSessionId,
      aiResponse,
      teacherImages,
      teacherWhiteboard,
      learnerVisibleMessage,
      lessonKnowledgePoints,
      lessonDowngradedConcepts,
      // 延伸段回合计数：本步已完成一个延伸回合（未收尾时），下次进来按新计数判上限
      extensionRuntime: isExtensionActive(learningState.extensionRuntime)
        ? {
            ...(learningState.extensionRuntime as NonNullable<TeachingState['extensionRuntime']>),
            turns: (Number(learningState.extensionRuntime?.turns) || 0) + 1,
          }
        : learningState.extensionRuntime
    });

    nextLearningState.closureTrace = closureTrace;

    await ctx.updateTeachingStatePreservingControlFlags(sessionId, nextLearningState);
    await ctx.assertCurrentSessionLeaseOwned(sessionId);
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: {
        currentTaskId: isPathCompleted ? null : currentTask.id,
        status: learningStepError ? 'failed' : undefined,
        currentStage: learningStepError ? 'teaching' : undefined,
        updatedAt: new Date()
      }
    });

    if (learningStepError) {
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'stage-transition',
        details: {
          output: {
            from: 'teaching',
            to: 'failed',
            // 文案修正（H-3 审计）：能走到这里的只剩「教学回合抛错且不属于中止/模型抖动/
            // 上游突发」的不可恢复类失败——旧文案「上游调用重试耗尽」与实际分诊不符
            // （可重试的上游突发早已在上方走非终局暂停分支）。
            message: 'Learn 教学回合失败（不可恢复类错误），会话终态化为 failed，保留当前 task 供重启 Learn 恢复',
            currentTaskId: currentTask.id
          }
        }
      });
    }
    
    if (isPathCompleted) {
      await ctx.finalizePathCompletion(sessionId, logs);
    }

    await ctx.addSessionLogs(sessionId, logs);
    
    return {
      success: !learningStepError && !learningStepInterrupted,
      userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
      aiResponse,
      milestoneProgress: {
        currentMilestone: isPathCompleted
          ? milestones.length
          : nextMilestoneIdx + 1,
        totalMilestones: milestones.length,
        currentTask: isPathCompleted
          ? null
          : (buildLearningProgressSnapshot(milestones, nextMilestoneIdx, nextTaskIdx).currentTaskTitle || null)
      },
      isPathCompleted,
      taskCompleted: false,
      ...(shouldStopCurrentTask ? { currentTaskStopped: true } : {}),
      logs,
      error: learningStepError || learningStepInterrupted || undefined
    };
  } catch (error: unknown) {
    const durationMs = Date.now() - startTime;
    const outerFailureMessage = asErrorLike(error).message || '学习步骤执行失败';

    // 非终局防线（2026-10-13 夜跑）：内层教学回合 catch 管不到的 LLM 调用点（真凶=785 行「模拟学员
    // 回复」）此前任何失败都直落 persistLearningFailure 判终局——一次池轮换 404（账号池暂无可用账号
    // 服务该模型）就让整节课不可续（两轨 33 次全断于此）。此处与内层 1113/1133/1157 分支同语义：
    // 中止 / 模型抖动 / 上游突发一律**非终局暂停**，保留同一 task 与课堂，下一轮重新推进。
    const abortLikeFailure = isAbortLikeLearnError(error);
    const transientFailure = !abortLikeFailure
      && (isTransientUpstreamLearnError(error) || isTeachingTurnHiccupError(error));
    if (abortLikeFailure || transientFailure) {
      logger.warn('[simulation-coordinator] Learn 步骤被非终局中断（可续跑）', {
        sessionId,
        error: outerFailureMessage,
        abortLike: abortLikeFailure
      });
      await ctx.persistTeachingPauseMarker(
        sessionId,
        outerFailureMessage,
        // 中止类与上游突发共用「非终局暂停」，但分诊码不同（#137：abort 单独可数）
        { code: abortLikeFailure ? 'LEARN_REQUEST_ABORTED_PAUSED' : 'LEARN_UPSTREAM_TRANSIENT_PAUSED' }
      );
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'teaching-interrupted',
        durationMs,
        details: {
          error: outerFailureMessage,
          output: {
            action: transientFailure ? 'teaching-step-upstream-paused' : 'teaching-step-interrupted',
            retryable: true
          }
        }
      });
      await ctx.addSessionLogs(sessionId, logs);
      return {
        success: false,
        aiResponse: '教学回合暂时未能生成，已暂停本回合（可续跑）。',
        logs,
        error: outerFailureMessage
      };
    }
    
    logger.error('[simulation-coordinator] 学习步骤执行失败', {
      sessionId,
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

    await ctx.persistLearningFailure(sessionId, error, logs);
    
    return {
      success: false,
      logs,
      error: asErrorLike(error).message
    };
  }
}

/**
 * F5：manualStop 收口——凡检测到停止标志且会话尚未终态（completed/failed/abandoned），
 * 就地终态化为 abandoned（人为终止拍板 2026-08-21，不计入系统失败率）并补一条停止日志。
 * 幂等：非悬挂态调用一律零写入；返回停止原因（未触发返回 null）。
 *
 * 背景：requestStopLearning 的 deferred 路径把收口承诺交给「运行中的学习循环」，但
 * executeAutoLearning 旧实现只在循环顶兑现——停止落在最后一次迭代的步骤内、或两次
 * executeAutoLearning 调用之间（advance-day 一日多课）时，会话带着 manualStop 永久停在
 * running（runDayLearning 见「已停止」即回滚该日，不再有任何人收口）。收口点因此下沉为
 * 本函数，并在入口与全部出口调用。
 */
