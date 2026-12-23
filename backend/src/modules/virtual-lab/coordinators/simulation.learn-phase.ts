import { stopTaskForUnmetLessonContract, stopTaskForLearnerExit, finalizeLearningStepOutcome, handleTimeboxSkipIfReached } from './simulation.learn-phase.closure';
import { executeLearningSessionTurn } from './simulation.learn-phase.turn';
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
import { logger } from '../../../utils/logger';
import prisma from '../../../config/database';
import learningService from '../../../services/learning/learning.service';
import { assertPathMutationSafe } from '../../../services/learning/path-mutation-safety';
import aiTeachingOrchestrator from '../../../services/ai-teaching/AITeachingCoordinator';
import { teachingSessionRepository } from '../../../services/ai-teaching/TeachingSessionRepository';
import { evaluateLessonContractGate, type LessonContractGate } from '../../../services/ai-teaching/lesson-contract';
import { sessionFinalizationService } from '../../../services/ai-teaching/SessionFinalizationService';
import { executeSkill, virtualLearnerLearnTurnSimulatorDefinition, virtualLearnerEpistemicGroundingDefinition } from '../../../skills';
import type { HeldMisconception } from '../../../skills/simulation-learn-turn';
import { sessionWrapupAgent, type SessionWrapupInput } from '../../../skills/teaching-wrapup';
import simulatedDayService from '../services/simulated-day.service';
import { safeJsonParse } from '../../../utils/safe-json';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { writeProfileConceptsAfterLesson } from '../../../modules/virtual-lab/learner-memory';
import { detectTeacherOverload } from '../../../modules/virtual-lab/cognitive-load';
import { buildClassroomArtifactsText } from '../../../modules/virtual-lab/teacher-visible-content';
import type { SimulationMilestone, SimulatorSkillOutput, StageResults, TeachingState } from '../../../modules/virtual-lab/vlab-types';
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
import { decideControlledError } from '../../../skills/virtual-learner-shared/schemas';
import { findMisconceptionFor } from '../../../config/misconception-corpus';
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
  type JudgeGroundingLike,
  type LearningClosureDecision,
} from './simulation.learn.steps';
import { VirtualSessionLeaseBusyError } from './simulation.errors';
import { acquireSessionLease, releaseSessionLease } from './simulation.lease';
import {
  buildAssistedMemoryRecall,
  persistKnowledgeState,
  recordAssistedMemoryRecallOutcomes,
} from './simulation.memory';
import { now } from '../../../core/clock';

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

/** executeLearningStep 的返回形状（阶段边界恢复分支复用） */
type LearningStepResult = {
  success: boolean;
  userMessage?: string;
  aiResponse?: string;
  milestoneProgress?: Record<string, unknown>;
  isPathCompleted?: boolean;
  taskCompleted?: boolean;
  currentTaskStopped?: boolean;
  logs?: SimulationLogEntry[];
  error?: string;
};

/**
 * 阶段边界恢复（2026-12-10 实证）：指针越界（currentMilestone = 里程碑总数）或为空，
 * 但路径里仍有未完成里程碑时，不能直接 finalizePathCompletion——那会把只学完 1/3
 * 里程碑的会话写成 completed（实测：线代 3 个里程碑，ms1 学完即被收尾，ms2 的 4 个
 * 任务刚由后台设计落地却再无人推进）。
 *
 * 与「任务已完成但指针为空」分支（!currentTaskId）同口径：有待办任务就开下一课，
 * 下一阶段还在设计就等它落地；返回 null 表示**确实没有待办**，调用方才可以判完成。
 */
async function resumePendingMilestone(
  ctx: SimulationOrchestrator,
  sessionId: string,
  learningPathId: string,
  milestones: SimulationMilestone[],
  options: { turnBudget?: number },
  logs: SimulationLogEntry[]
): Promise<LearningStepResult | null> {
  const pending = findNextPendingMilestone(milestones);
  if (!pending) return null;
  if (pending.reason === 'design') {
    const wait = await waitForPendingStageTasks(learningPathId, sessionId);
    if (!wait.ready) {
      return { success: false, currentTaskStopped: true, logs, error: wait.error || '阶段任务设计未就绪' };
    }
    return ctx.executeLearningStep(sessionId, options);
  }
  const nextTask = (pending.milestone.subtasks || []).find((task) => task.status !== 'completed');
  if (!nextTask) return null;
  const started = await ctx.startLearningPhase(sessionId, { taskId: nextTask.id });
  if (!started.success) {
    return { success: false, currentTaskStopped: true, logs, error: started.error || '恢复下一学习任务失败' };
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

export async function executeLearningStep(
  ctx: SimulationOrchestrator,
  sessionId: string,
  options: { turnBudget?: number } = {}
): Promise<LearningStepResult> {
  const startTime = Date.now();
  const logs: SimulationLogEntry[] = [];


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
      // 结算函数在任务查不到时返回 null；这里 runtimeTaskMatch 刚按同一份 milestones 命中，实际到不了那个分支，
      // 兜一个失败结果只为把返回类型对齐（本函数对外声明不返回 null）。
      const completed = await ctx.completeCheckpointedSimulationTask(
        sessionId,
        session,
        learningState,
        milestones,
        taskRuntime,
        logs
      );
      return completed ?? { success: false, logs, error: 'CHECKPOINT_TASK_NOT_FOUND' };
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
        // 同上：taskId 取自已命中的 runtimeTaskMatch，结算函数不会返回 null；兜底只为对齐返回类型
        const completed = await ctx.completeCheckpointedSimulationTask(
          sessionId,
          session,
          recoveredLearningState,
          milestones,
          recoveredRuntime,
          logs
        );
        return completed ?? { success: false, logs, error: 'CHECKPOINT_TASK_NOT_FOUND' };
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
      /* 指针已越界（结算时 currentMilestone 被写成里程碑总数）不代表路径走完了：
         下一阶段的骨架/任务可能已经落地却没人推进。先恢复待办，确认无待办才收尾。 */
      const resumed = await resumePendingMilestone(ctx, sessionId, String(session.learningPathId), milestones, options, logs);
      if (resumed) return resumed;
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
        const resumed = await resumePendingMilestone(ctx, sessionId, String(session.learningPathId), milestones, options, logs);
        if (resumed) return resumed;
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
    const timeboxResult = await handleTimeboxSkipIfReached(ctx, { sessionId, session, logs, learningPath, milestones, currentMilestone, currentTask, currentMilestoneIdx, currentTaskIdx, learningState, stageResults, profile, runtimeTurns, learnTurnBudget, experimentArm, advisoryResponse, taskRuntime });
    if (timeboxResult) return timeboxResult;
    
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
    let epistemicGrounding: JudgeGroundingLike = null;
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
      const groundingRaw = await executeSkill(virtualLearnerEpistemicGroundingDefinition, {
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
      }) as {
        output?: { epistemicGrounding?: JudgeGroundingLike } | null;
        epistemicGrounding?: JudgeGroundingLike;
      } | null | undefined;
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
        occurredAt: now(),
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
      currentPhase: simulationContext.learnerState?.phaseFocus,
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
    })) as SimulatorSkillOutput | null | undefined;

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
    
    const aiResponse = '';
    // 本轮写入学习者可见历史的用户消息：检查点提交时与 payload 对齐（P0-4），
    // 普通聊天就是模拟器原话。
    const learnerVisibleMessage = '';
    // 本课知识看板（随 learningState 传递，不写画像基线；课后统一回写）
    const lessonKnowledgePoints: Array<{ name: string; status: string; progress: number }> =
      Array.isArray(learningState.lessonKnowledgePoints)
        ? (learningState.lessonKnowledgePoints as Array<{ name: string; status: string; progress: number }>)
        : [];
    // 本课被判错降级的看板概念（mastered → learning）。必须在任务结算的画像回写里
    // 显式移除，否则 knownConcepts 的 union-only 语义会让降级在下一课被读回 mastered。
    const lessonDowngradedConcepts: Array<{ name: string; from: string; to: string }> =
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
    const learningStepError: string | null = null;
    // 中止类（客户端断开 / 进程重启取消 in-flight 上游）：**非终局**，保留 task 可续跑，
    // 不把会话打成 failed（见 isAbortLikeLearnError 注释 / 跑数观察 #3）。
    const learningStepInterrupted: string | null = null;
    // 教学回合「模型抖动」暂停（新发现问题 #3）：**非终局**，保留 task 可续跑，
    // 不把会话打成 failed，只落 runtimeStats.lastError 标记。
    const learningStepPaused: string | null = null;
    // 暂停原因码（分诊用：模型抖动 vs 上游突发不可用）
    const learningStepPauseCode: string | null = null;
    const closureDecision: LearningClosureDecision | null = null;
    const closureTrace: TeachingState['closureTrace'] = learningState.closureTrace || null;
    const shouldStopCurrentTask = false;

    const teachingRevision = teachingSessionId
      ? await ctx.resolveTeachingRevision(teachingSessionId, session.userId, learningState.teachingRevision)
      : undefined;
    
    const turnState: Record<string, unknown> = { taskRuntime, sessionId, session, logs, learningPath, milestones, currentMilestone, currentTask, currentMilestoneIdx, currentTaskIdx, nextMilestoneIdx, nextTaskIdx, teachingSessionId, teachingRevision, learningState, stageResults, profile, virtualReplyResult, virtualReplyOutput, pendingCheckpoint, experimentArm, learnTurnBudget, startTime, extensionProbe, advisoryResponse, mergedLearnerState, clampedLearnState, groundingCompliance, controlledError, heldMisconception, overloadSignal, epistemicGrounding, memoryRecall, temporalContext, aiResponse, learnerVisibleMessage, lessonKnowledgePoints, lessonDowngradedConcepts, teacherImages, teacherWhiteboard, learningStepError, learningStepInterrupted, learningStepPaused, learningStepPauseCode, closureDecision, closureTrace, shouldStopCurrentTask };
    const turnOutcome = await executeLearningSessionTurn(ctx, turnState);
    if (turnOutcome.earlyReturn) return turnOutcome.earlyReturn;
    return finalizeLearningStepOutcome(ctx, turnState);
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

