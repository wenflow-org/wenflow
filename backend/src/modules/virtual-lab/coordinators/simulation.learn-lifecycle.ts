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
import simulatedDayService from '../../../services/virtual-lab/simulated-day.service';
import { safeJsonParse } from '../../../utils/safe-json';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { writeProfileConceptsAfterLesson } from '../../../modules/virtual-lab/learner-memory';
import { detectTeacherOverload } from '../../../modules/virtual-lab/cognitive-load';
import { buildClassroomArtifactsText } from '../../../modules/virtual-lab/teacher-visible-content';
import type { SimulationMilestone, StageResults, TeachingState } from '../../../modules/virtual-lab/vlab-types';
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


export async function startLearningPhase(ctx: SimulationOrchestrator, sessionId: string, options: { taskId?: string; mode?: 'tutor' | 'review' } = {}): Promise<{
  success: boolean;
  teachingSessionId?: string;
  welcomeMessage?: string;
  milestones?: SimulationMilestone[];
  selectedTaskId?: string;
  error?: string;
}> {
  try {
    const session = await ctx.getVirtualSession(sessionId);
    
    const sessionStageResults = parseStageResultsPayload(session.stageResults);
    // failed/abandoned 都是终态（abandoned 含僵尸回收，报告 #10）：不得再开课；
    // 显式复活走 restartLearningPhase（它先恢复为 running 再调本函数）
    if (session.status === 'failed' || session.status === 'abandoned' || sessionStageResults.teaching?.manualStop === true) {
      throw new Error('学习会话已停止或失败，请先重新开始学习（restartLearningPhase）');
    }

    if (!session.learningPathId) {
      throw new Error('学习路径不存在，请先生成路径');
    }

    // 评审是独立质量旁路，不作为 Learn 前置闸门：Path 存在且任务就绪即可启动。
    // Learn 产生进度后，路径变更保护会阻止重规划/删除，证据链不被破坏。
    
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
    
    if (!learningPath || !learningPath.milestones.length) {
      // 里程碑由「阶段设计」异步产出：刚生成完的 Path 常见"路径行已在、里程碑尚未落库"（跑数观察 #6）。
      // 这是**尚未就绪**（可重试），不是"不存在"——措辞要如实，避免误导运维排查。
      throw new Error('学习路径尚未就绪（里程碑生成中），请稍后重试');
    }

    let firstMilestone = learningPath.milestones[0];
    let firstMilestoneIdx = 0;
    let runnableTasks = getRunnableTasks(firstMilestone?.subtasks || []);
    let firstTask = runnableTasks[0];
    let firstTaskIdx = 0;

    if (options.taskId) {
      firstMilestoneIdx = learningPath.milestones.findIndex(m => Array.isArray(m.subtasks) && m.subtasks.some(task => task.id === options.taskId));
      const selectedMilestone = firstMilestoneIdx >= 0 ? learningPath.milestones[firstMilestoneIdx] : undefined;
      runnableTasks = getRunnableTasks(selectedMilestone?.subtasks || []);
      const selectedTask = selectedMilestone?.subtasks?.find((task) => task.id === options.taskId);

      if (!selectedMilestone || !selectedTask) {
        throw new Error('指定任务不存在');
      }

      if (String(selectedTask.status || '').toLowerCase() === 'completed') {
        throw new Error('指定任务已完成，不能重新启动');
      }

      firstMilestone = selectedMilestone;
      firstTask = selectedTask;
      firstTaskIdx = runnableTasks.findIndex(task => task.id === options.taskId);

      if (firstTaskIdx < 0) {
        throw new Error('指定任务当前不可启动');
      }
    }
    
    if (!firstTask) {
      // 子任务由「阶段设计」异步产出：generateLearningPath 里 stage-enrichment 走 runBackgroundTask
      // 且**不 await**——所以刚生成完的 Path 常见「里程碑已建、子任务尚未落库」。
      // 此处**不得删库重建**：restartPathPhase 会重启同一竞态，并在 learning_paths.delete 后留下
      // 孤儿里程碑（实测：3 条路径共 11 个零子任务里程碑）。应按生成状态处置——
      //   仍在生成 → 如实上报"未就绪"，让调用方稍后重试；
      //   确实失败/超时 → 触发官方阶段设计重试（同一个 Path 重跑 path-task-design，不删库）。
      let retryAccepted: { accepted?: boolean; retryCount?: number; mode?: string } | null = null;
      let notReadyReason: string | undefined;
      try {
        retryAccepted = await learningService.retryPathEnrichment(session.learningPathId, session.userId);
      } catch (error: unknown) {
        notReadyReason = asErrorLike(error).message;
      }

      await ctx.addSessionLog(sessionId, {
        timestamp: new Date().toISOString(),
        phase: 'path-enrichment-not-ready',
        details: {
          output: {
            reason: 'no-runnable-subtasks',
            learningPathId: learningPath.id,
            retryTriggered: retryAccepted?.accepted === true,
            retryCount: retryAccepted?.retryCount ?? null,
            notReadyReason: notReadyReason || null
          }
        }
      });

      logger.warn('[simulation-coordinator] 里程碑无可用任务：阶段设计未就绪（不删路径）', {
        sessionId,
        learningPathId: learningPath.id,
        retryTriggered: retryAccepted?.accepted === true,
        notReadyReason: notReadyReason || null
      });

      const retryLabel = retryAccepted?.mode === 'append' ? '追加空白阶段任务' : '阶段设计重试';
      throw new Error(retryAccepted?.accepted
        ? `第一个里程碑没有可用任务（阶段任务生成中：已触发${retryLabel} #${retryAccepted.retryCount ?? '?'}，请稍后重试）`
        : `第一个里程碑没有可用任务（阶段设计未就绪：${notReadyReason || '未知原因'}）`);
    }
    
    logger.info('[simulation-coordinator] 开始学习阶段', {
      sessionId,
      learningPathId: learningPath.id,
      firstTaskId: firstTask.id,
      firstMilestone: firstMilestone.title
    });
    
    await ctx.assertCurrentSessionLeaseOwned(sessionId);
    // 复习课（#104）：startSession 按 user+task 复用活跃课堂（resume），活跃的 tutor 课堂会让
    // mode=review 静默失效（实测返回同一 teachingSessionId、DB 里 mode 仍是 tutor）。
    // 开复习课前先把同任务的在跑课堂正常收掉，制造课间空窗。
    if (options.mode === 'review') {
      const activeClassroom = await prisma.teaching_sessions.findFirst({
        where: {
          userId: session.userId,
          taskId: firstTask.id,
          status: { in: ['active', 'paused', 'timeout'] },
          NOT: { mode: 'review' },
        },
        select: { id: true, mode: true, revision: true },
        orderBy: { createdAt: 'desc' },
      });
      if (activeClassroom) {
        try {
          // endSession 走乐观并发：不带 revision 会直接报「缺少有效的课堂 revision」
          await aiTeachingOrchestrator.endSession(activeClassroom.id, 'review-switch', activeClassroom.revision);
        } catch (error: unknown) {
          logger.warn('[simulation-coordinator] 开复习课前收束旧课堂失败', {
            sessionId,
            teachingSessionId: activeClassroom.id,
            error: asErrorLike(error).message
          });
        }
      }
    }
    const teachingSession = await ctx.retryLearnUpstream(
      sessionId,
      'start-learning-task',
      () => aiTeachingOrchestrator.startSession({
        userId: session.userId,
        taskId: firstTask.id,
        // 复习课（#104 取样）：到期复习点注入 knowledgeState；收束走 complete_review 且不结算任务
        ...(options.mode === 'review' ? { mode: 'review' as const } : {})
      })
    );
    // 复习课仍被旧课堂复用 → 明确报错，不要静默把教师课堂当复习课跑。
    // 例外：被复用的本来就是复习课堂（上一轮还没收束）→ 直接接着上，属于正常续课。
    if (options.mode === 'review' && teachingSession.mode === 'resumed') {
      const resumedClassroom = await prisma.teaching_sessions.findUnique({
        where: { id: teachingSession.sessionId },
        select: { mode: true },
      });
      if (resumedClassroom?.mode !== 'review') {
        throw new Error('复习课开课失败：同任务的旧课堂未能收束（会复用旧会话），请先结束当前课堂');
      }
    }
    
    await ctx.updateSessionStatus(
      sessionId,
      'running',
      'teaching',
      session.goalConversationId || undefined,
      session.learningPathId
    );
    
    await ctx.addSessionLog(sessionId, {
      timestamp: new Date().toISOString(),
      phase: 'teaching-start',
      details: {
        output: {
          teachingSessionId: teachingSession.sessionId,
          welcomeMessage: teachingSession.welcomeMessage,
          currentMilestone: firstMilestone.title,
          currentTask: firstTask.title
        }
      }
    });
    
    await ctx.updateStageResults(sessionId, 'teaching', {
      success: true,
      teachingSessionId: teachingSession.sessionId,
      teachingRevision: teachingSession.revision,
      classroomMode: options.mode === 'review' ? 'review' : 'tutor',
      // 开场白必须进入学习者可见历史：旧实现只写日志，学习者第一轮看不到老师开场，
      // 续跑/重开时还会继承上一课 conversationHistory（外部审计 P0-1）。
      conversationHistory: buildLessonOpeningHistory(teachingSession.welcomeMessage),
      // 新课堂不继承上一课的主观状态/收束判决/延迟计数
      learnerState: undefined,
      latestLearnerFeedback: null,
      closureDecision: null,
      closureTrace: null,
      completionDeferrals: 0,
      lessonKnowledgePoints: undefined,
      lessonDowngradedConcepts: undefined,
      ...buildLearningProgressSnapshot(learningPath.milestones, firstMilestoneIdx, firstTaskIdx)
    });

    await ctx.assertCurrentSessionLeaseOwned(sessionId);
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: {
        currentTaskId: firstTask.id,
        ...countTaskProgress(learningPath.milestones),
        updatedAt: new Date()
      }
    });
    
    return {
      success: true,
      teachingSessionId: teachingSession.sessionId,
      welcomeMessage: teachingSession.welcomeMessage,
      selectedTaskId: firstTask.id,
      milestones: learningPath.milestones.map(m => ({
        stageNumber: m.stageNumber,
        title: m.title,
        description: m.description,
        estimatedHours: m.estimatedHours,
        subtasksCount: m.subtasks?.length || 0
      }))
    };
  } catch (error: unknown) {
    logger.error('[simulation-coordinator] 学习阶段启动失败', {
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
 * 学习路径全部任务完成后的公共收口：写终态 + 生成 wrapup + 记录阶段日志。
 * executeLearningStep 的各完成分支共用，避免「已完成但会话仍 running/teaching」的悬挂状态。
 */
export async function finalizePathCompletion(ctx: SimulationOrchestrator, sessionId: string, logs: SimulationLogEntry[]) {
  await ctx.updateSessionStatus(sessionId, 'completed', 'teaching');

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

const STAGE_DESIGN_POLL_MS = 15_000;
const STAGE_DESIGN_MAX_WAIT_MS = 15 * 60_000;
/** 设计失败后仍给自动重试留窗口（实证：失败后 ~2 分钟由重试 run 补上，故连续 8 次 ×15s 才判死） */
const STAGE_DESIGN_FAILED_CHECKS = 8;

/**
 * 等下一阶段任务设计落地（渐进式阶段设计的完成判定配套，2026-12-01 虚拟学习者实证）。
 *
 * stage N 最后一个任务结算时，stage N+1 的里程碑只有骨架、任务由后台 stageDesign 异步生成。
 * 此期间**不能**判路径完成：旧实现只看已落库 subtask，提前把会话写成 completed，后续任务
 * 生成后再无人推进。本函数按与 path 阶段 waitForPathReady 同口径轮询：
 *  - 下一个应学阶段已有任务（或已无未完成里程碑）→ ready；
 *  - stageDesign 连续失败（含自动重试窗口）→ 带真实原因返回失败；
 *  - 超时 → stage_design_timeout。
 */
export async function waitForPendingStageTasks(
  learningPathId: string,
  sessionId: string,
  options: { maxWaitMs?: number; pollMs?: number } = {}
): Promise<{ ready: boolean; error?: string }> {
  const maxWaitMs = options.maxWaitMs ?? STAGE_DESIGN_MAX_WAIT_MS;
  const pollMs = options.pollMs ?? STAGE_DESIGN_POLL_MS;
  const deadline = Date.now() + maxWaitMs;
  let consecutiveFailures = 0;

  while (Date.now() < deadline) {
    const path = await prisma.learning_paths.findUnique({
      where: { id: learningPathId },
      include: {
        milestones: {
          orderBy: { stageNumber: 'asc' },
          include: { subtasks: { orderBy: { order: 'asc' } } }
        }
      }
    });
    const pending = findNextPendingMilestone((path?.milestones || []) as SimulationMilestone[]);
    if (!pending || pending.reason === 'tasks') return { ready: true };

    let stageRun: { status?: string | null; errorMessage?: string | null; errorCode?: string | null } | null = null;
    try {
      stageRun = await prisma.path_generation_runs.findFirst({
        where: { learningPathId, phase: 'stageDesign' },
        orderBy: { createdAt: 'desc' },
        select: { status: true, errorMessage: true, errorCode: true }
      });
    } catch {
      stageRun = null;
    }
    if (stageRun?.status === 'failed') {
      consecutiveFailures += 1;
      if (consecutiveFailures >= STAGE_DESIGN_FAILED_CHECKS) {
        return {
          ready: false,
          error: `stage_design_failed: 阶段 ${pending.milestone.stageNumber} 任务设计失败：${stageRun.errorMessage || stageRun.errorCode || '未知原因'}`
        };
      }
    } else {
      consecutiveFailures = 0;
    }

    logger.info('[simulation-coordinator] 等待阶段任务设计落地', {
      sessionId,
      learningPathId,
      stage: pending.milestone.stageNumber,
      consecutiveFailures
    });
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  return {
    ready: false,
    error: `stage_design_timeout: 阶段任务在 ${Math.round(maxWaitMs / 60000)} 分钟内未生成`
  };
}

/**
 * 执行一个学习回合：模拟学习者 → （可选）认知判决 → 教师回合 → 收束/任务结算。
 */

async function finalizeManualStopIfNeeded(
  ctx: SimulationOrchestrator,
  sessionId: string,
  latest?: { status: unknown; stageResults: string | null }
): Promise<string | null> {
  const session = latest ?? (await ctx.getVirtualSession(sessionId));
  const stageResults = parseStageResultsPayload(session.stageResults);
  const teaching = stageResults.teaching;
  if (teaching?.manualStop !== true) return null;
  const status = String(session.status);
  if (status === 'completed' || status === 'failed' || status === 'abandoned') return null;
  await ctx.updateSessionStatus(sessionId, 'abandoned').catch(() => {});
  await ctx.addSessionLog(sessionId, {
    timestamp: new Date().toISOString(),
    phase: 'error',
    details: { error: `EMERGENCY_STOP:${teaching.stoppedReason || 'admin-emergency-stop'}` }
  }).catch(() => {});
  return String(teaching.stoppedReason || 'admin-emergency-stop');
}

export async function executeAutoLearning(
  ctx: SimulationOrchestrator,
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
  const maxMilestones = options.maxMilestones || 10;
  
  try {
    let session = await ctx.getVirtualSession(sessionId);

    if (session.status === 'completed') {
      return { success: true, totalSteps: 0, completedMilestones: 0 };
    }

    const initialStageResults = parseStageResultsPayload(session.stageResults)
    if (initialStageResults.teaching?.manualStop || session.status === 'failed' || session.status === 'abandoned') {
      // F5：入口命中停止标志不能只返回错误——deferred 收口承诺在「停止落在最后一次迭代/
      // 两次调用之间」时不兑现，此处补终态化，任何后续学习尝试都能把悬挂态收口（幂等）。
      await finalizeManualStopIfNeeded(ctx, sessionId, session);
      return {
        success: false,
        error: initialStageResults.teaching?.stoppedReason ? `学习已停止: ${initialStageResults.teaching.stoppedReason}` : `学习已停止（${session.status}）`
      }
    }

    if (session.currentStage !== 'teaching') {
      const startResult = await ctx.startLearningPhase(sessionId);
      if (!startResult.success) {
        return { success: false, error: startResult.error };
      }
      session = await ctx.getVirtualSession(sessionId)
    }
    
    let steps = 0;
    const maxSteps = options.maxTurns || LEARN_AUTO_TURN_CAP;

    // 外层循环上限 = 课时闸门 + 1（2026-08-30 timebox 语义修复）：
    // 旧实现外层上限与闸门同为 40，导致「回合数达到闸门」的那一轮永远进不来，
    // executeLearningStep 内部的 timebox-skip（endSession + completeTask + 推进下一课）
    // 没有机会触发，外层先耗尽并返回 auto_turn_cap_exhausted 失败。
    // 多给 1 轮，保证闸门那一轮能进入循环并完成跳课。
    const loopLimit = resolveLearnTurnBudget(
      parseStageResultsPayload(session.stageResults),
      maxSteps
    ) + 1;

    for (let i = 0; i < loopLimit; i++) {
      const latestSession = await ctx.getVirtualSession(sessionId)
      const latestStageResults = parseStageResultsPayload(latestSession.stageResults)
      if (latestStageResults.teaching?.manualStop || latestSession.status === 'failed' || latestSession.status === 'abandoned') {
        // 旁路紧急停止（requestStopLearning deferred 路径）：循环退出时就地终态化——
        // 此刻仍持有会话租约，是安全的收口点；避免会话停留在 running + manualStop 的悬挂态。
        // 人为终止记 abandoned（拍板 2026-08-21），不计入系统失败率
        const stoppedReason = await finalizeManualStopIfNeeded(ctx, sessionId, latestSession);
        if (stoppedReason) {
          return {
            success: false,
            totalSteps: steps,
            error: `学习已停止: ${stoppedReason}`
          };
        }
        return {
          success: false,
          totalSteps: steps,
          error: latestStageResults.teaching?.stoppedReason ? `学习已停止: ${latestStageResults.teaching.stoppedReason}` : '学习已停止'
        };
      }
      // 自动驾驶停止请求（autopilot.stopRequested）：管理员在驾驶舱点了「停止自动驾驶」，
      // 与 teaching.manualStop 不同源（前者在 stageResults.autopilot，后者在 teaching），
      // 循环内需单独检测，否则僵死为「自动驾驶 · 0 步」悬挂态
      if ((latestStageResults.autopilot as Record<string, unknown> | undefined)?.stopRequested === true) {
        logger.info('[simulation-coordinator] 检测到自动驾驶停止请求，退出自动学习', { sessionId, steps });
        return { success: true, totalSteps: steps, completedMilestones: 0 };
      }
      // 暂停检查：管理员手动暂停时，停止自动循环（不标记失败，可恢复）
      if (latestStageResults.teaching?.paused === true) {
        logger.info('[simulation-coordinator] 检测到暂停标志，停止自动学习', { sessionId, steps });
        return { success: true, totalSteps: steps, completedMilestones: 0 };
      }

      const stepResult = await ctx.executeLearningStep(sessionId, { turnBudget: maxSteps });
      steps++;

      if (stepResult.isPathCompleted) {
        logger.info('[simulation-coordinator] 自动学习完成', {
          sessionId,
          totalSteps: steps
        });

        // 真实完成数：路径完成即全部里程碑完成，取学习态中的实际总数而非请求上限
        const doneSession = await ctx.getVirtualSession(sessionId);
        const doneTeaching = parseStageResultsPayload(doneSession.stageResults).teaching || {};
        const actualMilestones = Number((doneTeaching as Record<string, unknown>).totalMilestones) || maxMilestones;

        // F5：停止若落在最后一步内，路径已完成的成功出口也要收口（已 completed 时 helper 幂等零写）
        const pathStopReason = await finalizeManualStopIfNeeded(ctx, sessionId, doneSession);
        if (pathStopReason) {
          return {
            success: false,
            totalSteps: steps,
            error: `学习已停止: ${pathStopReason}`
          };
        }

        return {
          success: true,
          totalSteps: steps,
          completedMilestones: actualMilestones
        };
      }

      if (!stepResult.success) {
        const stepErr = stepResult.error || '学习步骤失败';
        // 本课已完成但下一课启动失败（如预算耗尽）：不是循环可重试的错误，
        // 直接返回带 taskCompleted 标记的结果——本课进度已保留，会话已由
        // executeLearningStep 终态化为 failed（可调高预算后重试续传）。
        if (stepResult.taskCompleted) {
          return {
            success: false,
            totalSteps: steps,
            completedMilestones: 1,
            taskCompleted: true,
            error: stepErr
          };
        }
        // Provider 不稳定时自动重试（最多 3 次，间隔递增），而非直接 throw
        if (isProviderRetryable(stepErr) && i < maxSteps - 1) {
          const retryDelay = 3000 * (i === 0 ? 1 : 2);
          logger.warn('[simulation-coordinator] 教学步骤失败，自动重试', {
            sessionId, step: i, error: stepErr.substring(0, 80), retryDelayMs: retryDelay
          });
          await new Promise(r => setTimeout(r, retryDelay));
          // 重试前检查是否需要 restart-learning（会话可能变成 failed）
          const retrySession = await ctx.getVirtualSession(sessionId);
          if (retrySession.status === 'failed') {
            try {
              await ctx.restartLearningPhase(sessionId);
              logger.info('[simulation-coordinator] restart-learning 成功，继续自动学习', { sessionId });
            } catch {
              return { success: false, totalSteps: steps, error: stepErr };
            }
          }
          continue; // 重试当前步骤
        }
        throw new Error(stepErr);
      }

      // “自动完成本课”以课界为终点：本课完成即返回；状态机已自动开下一课，但不代跑。
      if (stepResult.taskCompleted) {
        // F5：停止落在收尾步骤内时，成功出口同样收口（否则会话带着 manualStop 停在 running，
        // 直到下一次学习入口才被入口检查补收）
        const taskStopReason = await finalizeManualStopIfNeeded(ctx, sessionId);
        if (taskStopReason) {
          return {
            success: false,
            totalSteps: steps,
            error: `学习已停止: ${taskStopReason}`
          };
        }
        return {
          success: true,
          totalSteps: steps,
          completedMilestones: 1
        };
      }

      if (stepResult.currentTaskStopped) {
        logger.info('[simulation-coordinator] 当前学习任务已收束或需处理，停止自动学习', {
          sessionId,
          totalSteps: steps
        });

        const taskStopReason = await finalizeManualStopIfNeeded(ctx, sessionId);
        if (taskStopReason) {
          return {
            success: false,
            totalSteps: steps,
            error: `学习已停止: ${taskStopReason}`
          };
        }

        return {
          success: true,
          totalSteps: steps,
          completedMilestones: 0
        };
      }

      if (i % 5 === 0) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    
    // 回合上限耗尽 ≠ 完成：诚实返回失败，不再虚报 completedMilestones
    // 注意：会话仍为 running、本课教学对话仍 active——恢复动作是「调高上限后再次自动推进」或「手动推进对话」，
    // 不应引导「重试」（重试=重开本课教学会话，会丢本课已推进的对话轮次）
    // F5：停止若落在最后一次迭代的步骤内，循环顶不会再执行——此处补收口，避免悬挂在 running+manualStop
    const exhaustedStopReason = await finalizeManualStopIfNeeded(ctx, sessionId);
    if (exhaustedStopReason) {
      return {
        success: false,
        totalSteps: steps,
        completedMilestones: 0,
        error: `学习已停止: ${exhaustedStopReason}`
      };
    }
    return {
      success: false,
      totalSteps: steps,
      completedMilestones: 0,
      error: `auto_turn_cap_exhausted：已自动推进 ${steps} 回合，本课仍未收束。可先调高「回合上限」后再次自动推进，或改用手动单步推进`
    };
  } catch (error: unknown) {
    logger.error('[simulation-coordinator] 自动学习失败', {
      sessionId,
      error: asErrorLike(error).message
    });
    
    return {
      success: false,
      error: asErrorLike(error).message
    };
  }
}


export * from './simulation.learn-controls';
