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
import type { SimulationMilestone, SimulationTask, StageResults, TeachingState, VirtualSessionWithProfile } from '../../../modules/virtual-lab/vlab-types';
import type { SimulationContext, SimulationLogEntry, ConversationHistoryItem, VirtualLearnerProfile } from './simulation.types';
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
  type LearningClosureDecision,
} from './simulation.learn.steps';
import { VirtualSessionLeaseBusyError } from './simulation.errors';
import { acquireSessionLease, releaseSessionLease } from './simulation.lease';
import {
  buildAssistedMemoryRecall,
  persistKnowledgeState,
  recordAssistedMemoryRecallOutcomes,
} from './simulation.memory';

/**
 * 学习者视角的单节软时间预算（回合数）：只用于模拟器判断「今天是不是该下课了」，
 * 不是教学硬闸门（硬闸门仍是 LEARN_AUTO_TURN_CAP / turnBudget）。18 轮约等于
 * 一次 20 分钟微课的真实话轮量；有未解卡点时允许再留 1-2 轮。
 */
const LEARN_LEARNER_SOFT_TURN_BUDGET = 18;
import type { PendingTeachingCheckpoint } from './simulation.coordinator';
import type { SimulationOrchestrator } from './simulation.coordinator';


type ClosureStepResult = {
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

type HandleTimeboxState = {
  sessionId: string;
  session: VirtualSessionWithProfile;
  logs: SimulationLogEntry[];
  learningPath?: unknown;
  milestones: SimulationMilestone[];
  currentMilestone?: unknown;
  currentTask: SimulationTask;
  currentMilestoneIdx?: unknown;
  currentTaskIdx?: unknown;
  learningState: TeachingState;
  stageResults?: unknown;
  profile?: unknown;
  runtimeTurns: number;
  learnTurnBudget: number;
  experimentArm?: unknown;
  advisoryResponse?: unknown;
  taskRuntime: Record<string, unknown>;
};

type HandleUnboundState = {
  sessionId: string;
  logs: SimulationLogEntry[];
  learningState?: unknown;
  currentTask: SimulationTask;
  currentMilestone: SimulationMilestone;
  virtualReplyResult: { userVisible?: string };
  aiResponse: string;
};

type FinalizeState = {
  sessionId: string;
  session?: unknown;
  logs: SimulationLogEntry[];
  learningPath?: unknown;
  milestones: SimulationMilestone[];
  currentMilestone?: unknown;
  currentTask: SimulationTask;
  nextMilestoneIdx: number;
  nextTaskIdx: number;
  teachingSessionId: string | null | undefined;
  teachingRevision: number | undefined;
  learningState: TeachingState;
  stageResults: StageResults;
  profile: VirtualLearnerProfile;
  virtualReplyResult: {
    userVisible: string;
    learnerState?: Record<string, unknown> | null;
    learnerFeedback?: Record<string, unknown> | null;
    internal?: {
      learnerState?: Record<string, unknown> | null;
      learnerFeedback?: Record<string, unknown> | null;
    };
  };
  aiResponse: string;
  learnerVisibleMessage: string | null | undefined;
  lessonKnowledgePoints: Array<{ name: string; status: string; progress: number }>;
  lessonDowngradedConcepts: Array<{ name: string; from: string; to: string }>;
  teacherImages: ConversationHistoryItem['images'];
  teacherWhiteboard: string | undefined;
  learningStepError: string | null;
  learningStepInterrupted: string | null;
  learningStepPaused: string | null;
  learningStepPauseCode: string | null;
  closureDecision: LearningClosureDecision | null;
  closureTrace: TeachingState['closureTrace'];
  shouldStopCurrentTask: boolean;
  startTime?: unknown;
  taskRuntime?: unknown;
  heldMisconception?: unknown;
  controlledError?: unknown;
  overloadSignal?: unknown;
  epistemicGrounding?: unknown;
  groundingCompliance?: unknown;
};

export const stopTaskForUnmetLessonContract = async (ctx: SimulationOrchestrator, sessionId: string, logs: SimulationLogEntry[], input: {
    teachingSessionId: string;
    gateSession: { revision?: number | null; teachingState?: Record<string, unknown> | null } | null;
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
export const stopTaskForLearnerExit = async (ctx: SimulationOrchestrator, sessionId: string, logs: SimulationLogEntry[], input: {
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

export async function handleTimeboxSkipIfReached(ctx: SimulationOrchestrator, state: Record<string, unknown>): Promise<ClosureStepResult | null> {
  const { sessionId, session, logs, learningPath, milestones, currentMilestone, currentTask, currentMilestoneIdx, currentTaskIdx, learningState, stageResults, profile, runtimeTurns, learnTurnBudget, experimentArm, advisoryResponse, taskRuntime } = state as unknown as HandleTimeboxState;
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
          return await stopTaskForUnmetLessonContract(ctx, sessionId, logs, {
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
  return null;
}

export async function handleUnboundTeachingSession(ctx: SimulationOrchestrator, state: Record<string, unknown>): Promise<ClosureStepResult> {
  const { sessionId, logs, learningState, currentTask, currentMilestone, virtualReplyResult } = state as unknown as HandleUnboundState;
  let { aiResponse } = state as unknown as HandleUnboundState;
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

export async function finalizeLearningStepOutcome(ctx: SimulationOrchestrator, state: Record<string, unknown>): Promise<ClosureStepResult> {
  const { sessionId, session, logs, learningPath, milestones, currentMilestone, currentTask, nextMilestoneIdx, nextTaskIdx, teachingSessionId, teachingRevision, learningState, stageResults, profile, virtualReplyResult, aiResponse, learnerVisibleMessage, lessonKnowledgePoints, lessonDowngradedConcepts, teacherImages, teacherWhiteboard, learningStepError, learningStepInterrupted, learningStepPaused, learningStepPauseCode, closureDecision, closureTrace, shouldStopCurrentTask, startTime, taskRuntime, heldMisconception, controlledError, overloadSignal, epistemicGrounding, groundingCompliance } = state as unknown as FinalizeState;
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
}
