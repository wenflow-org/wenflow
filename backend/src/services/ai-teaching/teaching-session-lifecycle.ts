/**
 * 教学会话生命周期域（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：开课（startSession：场景构建 + 短租约 + 开场生成 + 首条消息/知识态落库）、
 * 结课（endSession：终局化租约 + wrapup LLM + 证据/复盘/收尾服务编排 + 会话证据落库）、
 * 任务难度锚点记录（recordTaskDifficultyAnchor）与 FSRS 可提取性提示读取
 * （loadRetrievabilityHints）；随迁会话域小工具（sessionId/请求幂等键/开场场景构建/
 * replan 归因证据）与 RECOVERY_WINDOW_MS 常量。自 AITeachingCoordinator 迁出，
 * 行为不变；coordinator re-export 维持既有 import 路径。
 */
import { createHash, randomUUID } from 'crypto';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { executeSkill, sessionWrapupAgentDefinition } from '../../skills';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import type { SessionWrapupArtifact } from '../../skills/teaching-wrapup';
import type { LearnerReplanProjection } from '../../agents/profile-learner-model-agent/types';
import { downgradeMasteredOnNegativeEvidence, capMasteredOnInsufficientEvidence, stripUnfoundedProblemAdvice } from '../../skills/teaching-wrapup';
import type { ReviewPlan } from '../memory/review-plan.service';
import { createDomainEvent } from '../../events/contracts';
import { enqueueDomainEvent } from '../../events/outbox.repository';
import { now } from '../../core/clock';
import { FinalizationLeaseGuard } from './FinalizationLeaseGuard';
import { classifyFinalizationError } from './FinalizationErrors';
import { hasReliableSessionEvaluation, getSessionFinalizationState, mergeFinalTeachingState } from './SessionFinalizationPolicy';
import { getPendingCheckpoint, recordCheckpointAttemptEvidence } from './teaching-checkpoint';
import { appendClosureFollowUp, buildClosureAudit } from './teaching-closure';
import {
  aggregateSessionEvaluationFromMessages,
  buildSessionEvaluationShadow,
  type SessionHardSignals,
} from '../learning/session-evaluation-aggregate';
import { isCalibratableDirection, replanAttributionService, type ReplanAttributionEvidence } from './ReplanAttributionService';
import { replanAdvisoryService, shouldBuildReplanAdvisory, toAttributionRecall, NO_ADVISORY, type ReplanAdvisory } from './ReplanAdvisoryService';
import { loadPathConceptNames } from './path-concept-names';
import { TeachingOperationLeaseGuard } from './TeachingOperationLeaseGuard';
import { teachingSessionRepository, TeachingSessionConflictError, type TeachingSessionRecord, type TeachingSessionMessage } from './TeachingSessionRepository';
import { runWithTeachingSession } from './teaching-session-context';
import { buildTeachingScenarioContext, type TeachingScenarioContext } from './TeachingContextBuilder';
import { flushPendingObservations } from './teaching-observer.service';
import { parseSessionArtifacts } from './checkpoint-shared';
import {
  buildClassroomEvent,
  buildLearnerStateContext,
  buildPathBackgroundContext,
  buildTeachingControlContext,
  buildTeachingStateWithArtifacts,
  deriveTeachingRuntimeSignals,
  initialClassroomStage,
} from './teaching-classroom-flow';
import {
  KnowledgePointStatus,
  cloneKnowledgePoints,
  computeKnowledgeDelta,
  normalizeFrozenKnowledgeState,
  normalizeKnowledgePoints,
} from './teaching-knowledge-state';
import {
  buildEndWrapupFallback,
  buildRecoveredOpening,
  commitSessionLoadMetric,
  composeWelcome,
  computeEffectiveDurationMinutes,
  computeSessionEvidence,
  hasLearnerTurn,
} from './teaching-session-views';
import { generateOpening } from './teaching-turn-engine';
import { resolvePredictionWaitMs, waitWithinBudget } from './prediction-budget';
import { buildLessonContract, type LessonContract, type LessonReport } from './lesson-contract';
import { AI_TEACHING_AGENT_ID, requireTeachingRevision } from './teaching-turn-shared';
import { conceptConsolidatorService } from '../learner/ConceptConsolidatorService';
import { lessonPrepService } from './lesson-prep.service';
import { resolveWrapupLearnerGoal } from './wrapup-learner-goal';
import { conceptLoadService } from '../memory/concept-load.service';
import { learningStateService, type LearningStateMetrics } from '../learning/learning-state.service';
import { insightCalibrationService } from '../learner/insight-calibration.service';
import { markMisconceptionsAddressed } from '../learner/misconception-ledger.service';
import { recordChurnRiskAtFinalize } from '../learner/churn-evidence.service';
import { recordDistressAbandonEvidence } from '../learner/distress-signal';
import { learnerExitService } from '../learner/LearnerExitService';
import { learnerProjectionService } from '../learner/LearnerProjectionService';
import { learnerSnapshotService } from '../learner/LearnerSnapshotService';
import { learnerStateReviewService } from '../learner/LearnerStateReviewService';
import { recordTaskDifficultyAdjustment } from '../learner/TaskDifficultyAdjustmentLedger';
import { retentionProbeService } from '../learner/retention-probe.service';
import { memoryTraceService } from '../memory/memory-trace.service';
import { reviewQuotaService } from '../memory/review-quota.service';
import { reviewPlanService } from '../memory/review-plan.service';
import { dashboardGuidanceSnapshotService } from '../learner/DashboardGuidanceSnapshotService';
import { runBackgroundTask } from '../jobs/background-task-tracker.service';
import type {
  SessionOpeningScene,
  SessionResumeMode,
  TeachingOpening,
  TeachingSessionStartInput,
} from './AITeachingCoordinator';

export function buildSessionOpeningScene(opts: {
  mode: SessionResumeMode;
  review?: boolean;
  context: TeachingScenarioContext;
}): SessionOpeningScene {
  const { mode, review, context } = opts;
  const prior = context.priorLearningContext;
  const recap = context.lastLessonRecap;
  if (review) {
    return {
      kind: 'review',
      title: '今日复习 · 回捞快忘的知识点',
      recap: recap ? {
        topic: recap.sourceTopic,
        summary: recap.topicSummary,
        retrievalCue: recap.retrievalCue,
        unresolved: recap.unresolvedPoints,
        relation: recap.relation,
        sourceStage: recap.sourceStageNumber ?? null,
        sourceTitle: recap.sourceTaskTitle ?? recap.sourceMilestoneTitle ?? null,
      } : null,
      mastery: prior?.priorMilestoneMastery?.map((m) => ({ stage: m.stageNumber, title: m.title, state: m.masteryState, completedTasks: m.completedTasks, totalTasks: m.totalTasks })) || [],
    };
  }
  if (mode === 'resumed') {
    return {
      kind: 'resume',
      title: '从上次离开的地方接着学',
      recap: recap ? {
        topic: recap.sourceTopic,
        summary: recap.topicSummary,
        retrievalCue: recap.retrievalCue,
        unresolved: recap.unresolvedPoints,
        relation: recap.relation,
        sourceStage: recap.sourceStageNumber ?? null,
        sourceTitle: recap.sourceTaskTitle ?? recap.sourceMilestoneTitle ?? null,
      } : null,
      mastery: prior?.priorMilestoneMastery?.map((m) => ({ stage: m.stageNumber, title: m.title, state: m.masteryState, completedTasks: m.completedTasks, totalTasks: m.totalTasks })) || [],
    };
  }
  // mode === 'new'：区分首课 / 接着上一课（2026-11-27：取消「重新学」常驻横幅——
  // 用户主动点「重新开始」就是要一张白纸，是否二刷由老师在开场白里半句带过）。
  const hasAdjacent = recap && (recap.relation === 'same-milestone-prev-task' || recap.relation === 'prev-milestone');
  if (hasAdjacent) {
    return {
      kind: 'continuation',
      title: '接着上一课往下学',
      recap: {
        topic: recap.sourceTopic,
        summary: recap.topicSummary,
        retrievalCue: recap.retrievalCue,
        unresolved: recap.unresolvedPoints,
        relation: recap.relation,
        sourceStage: recap.sourceStageNumber ?? null,
        sourceTitle: recap.sourceTaskTitle ?? recap.sourceMilestoneTitle ?? null,
      },
      mastery: prior?.priorMilestoneMastery?.map((m) => ({ stage: m.stageNumber, title: m.title, state: m.masteryState, completedTasks: m.completedTasks, totalTasks: m.totalTasks })) || [],
    };
  }
  return { kind: 'first', title: '开始这节课', mastery: prior?.priorMilestoneMastery?.map((m) => ({ stage: m.stageNumber, title: m.title, state: m.masteryState, completedTasks: m.completedTasks, totalTasks: m.totalTasks })) || [] };
}

export const RECOVERY_WINDOW_MS = 48 * 60 * 60 * 1000;


export function buildSessionId(userId: string) {
  return `teaching_${userId}_${randomUUID()}`;
}

export function buildEndSessionRequestIdentity(endReason: string) {
  const requestJson = JSON.stringify({ action: 'end_only', endReason });
  return {
    requestJson,
    requestHash: createHash('sha256').update(requestJson).digest('hex')
  };
}

/** 收束口径谓词已独立成模块（2026-11-03 超大文件棘轮：本文件只许缩短）。导出签名不变。 */
import { ABNORMAL_CLOSURE_STATUSES, GHOST_SESSION_MAX_SECONDS, GHOST_SESSION_MAX_USER_TURNS, isAbnormalSessionClosure } from './session-closure-predicates';
export { ABNORMAL_CLOSURE_STATUSES, GHOST_SESSION_MAX_SECONDS, GHOST_SESSION_MAX_USER_TURNS, isAbnormalSessionClosure } from './session-closure-predicates';

/**
 * 非正常终态的唯一留痕：一条审计日志（不写 learner_evidence / learning_metrics / 记忆回写 / 温故回写）。
 * 事件侧留痕见 endSession 里 lesson:completed 事件带 `userId: null`（所有学习者消费者都会早退），
 * 该 outbox 行只作审计，不进任何投影。
 */
export function logAbnormalSessionClosure(input: {
  sessionId: string;
  userId?: string | null;
  endReason?: string | null;
  status?: string | null;
  suppressed: string[];
}): void {
  logger.warn('[AITeaching] 非正常终态收束：跳过正式轨写入，仅落审计留痕', {
    sessionId: input.sessionId,
    userId: input.userId ?? null,
    endReason: input.endReason ?? null,
    status: input.status ?? null,
    suppressed: input.suppressed,
  });
}

/**
 * 归因证据（有界、带稳定 id 供模型引用）：本课复盘要点 + 状态信号 + 不稳定概念名单。
 * 只给"事实"，不给结论——结论是归因层要产出的东西。
 */
export function buildReplanAttributionEvidence(input: {
  wrapup: SessionWrapupArtifact;
  learnerReplanProjection: LearnerReplanProjection | null;
  nextMilestoneTitle?: string | null;
}): ReplanAttributionEvidence[] {
  const { wrapup, learnerReplanProjection, nextMilestoneTitle } = input;
  const evidence: ReplanAttributionEvidence[] = [];
  const push = (id: string, kind: string, text: string) => {
    const trimmed = String(text || '').trim();
    if (trimmed) evidence.push({ id, kind, text: trimmed.slice(0, 120) });
  };

  const topicSummary = wrapup.summary?.topicSummary
    ?? (wrapup as unknown as { topicSummary?: unknown }).topicSummary;
  push('wrapup:summary', 'session_summary', String(topicSummary || ''));
  const unresolved = Array.isArray(wrapup.progress?.stillLearning)
    ? wrapup.progress.stillLearning
    : [];
  push('wrapup:still-learning', 'still_learning', unresolved.slice(0, 4).join('、'));
  // 本节已学会名单（2026-11-08 外评 #3）：归因只看不稳一路时，会产出与评估数据
  // 「2/2 已学会」当面打架的文案（「几个关键点还没稳」vs「全部学会」）。把已学会
  // 一起给到归因器，理由必须写清这种张力（哪几个是本课新学会、哪些旧点仍挂着）。
  const newlyMastered = Array.isArray(wrapup.progress?.newlyMastered)
    ? wrapup.progress.newlyMastered
    : [];
  push('wrapup:mastered', 'newly_mastered', newlyMastered.slice(0, 4).join('、'));
  const confusions = Array.isArray(wrapup.evidence?.topConfusionPoints)
    ? wrapup.evidence.topConfusionPoints
    : [];
  push('wrapup:confusions', 'confusions', confusions.slice(0, 4).join('、'));
  const movedToReview = Array.isArray(wrapup.progress?.movedToReview)
    ? wrapup.progress.movedToReview
    : [];
  push('wrapup:moved-to-review', 'moved_to_review', movedToReview.slice(0, 4).join('、'));

  const evaluation = wrapup.evaluation;
  if (evaluation) {
    push('signal:metrics', 'session_metrics',
      `sessionKtl=${evaluation.sessionKtl ?? '—'} sessionLss=${evaluation.sessionLss ?? '—'} sessionLf=${evaluation.sessionLf ?? '—'}`);
  }
  // 2026-11-09 画像链路核查：`LearnerReplanProjection` 没有 dynamicState 段，趋势在 `risk.recentTrend`
  // （见 LearnerProjectionService.toReplanProjection）。旧路径恒 undefined → 这里永远推入一条空证据。
  push('signal:trend', 'recent_trend', String(learnerReplanProjection?.risk?.recentTrend || ''));
  push('signal:fragile', 'fragile_concepts',
    (learnerReplanProjection?.mastery?.fragileConcepts ?? []).slice(0, 6).join('、'));
  push('signal:struggling', 'struggling_concepts',
    (learnerReplanProjection?.mastery?.strugglingConcepts ?? []).slice(0, 6).join('、'));
  push('signal:gaps', 'prerequisite_gaps',
    (learnerReplanProjection?.risk?.prerequisiteGaps ?? []).slice(0, 4).map((gap) => `${gap.label}( ${gap.severity} )`).join('、'));
  push('path:next-milestone', 'next_milestone', String(nextMilestoneTitle || ''));
  return evidence;
}

export async function recordTaskDifficultyAnchor(
  context: TeachingScenarioContext,
  sessionId: string,
): Promise<void> {
  const decision = context.learnerProjection?.taskDifficulty;
  if (!decision || !Array.isArray(decision.reasons) || decision.reasons.length === 0) return;
  try {
    await recordTaskDifficultyAdjustment({
      userId: context.userId,
      taskId: context.taskId,
      pathId: context.learningPathId ?? null,
      milestoneId: context.milestoneId ?? null,
      sessionId,
      occurredAt: now(),
      baseline: decision.baseline,
      adjusted: decision.adjusted,
      direction: decision.direction,
      reasons: decision.reasons,
      applied: decision.adjusted !== decision.baseline,
      evidence: {
        ...decision.evidence,
        delta: decision.delta,
        cap: decision.cap,
        capSource: decision.capSource,
        // 投影层不带 capApplied，这里按同一口径复算（是否被上限封住）
        capBound: decision.adjusted === decision.cap,
        deliveryMode: 'prompt-injection',
        hasRandomizedControl: false,
      } as unknown as Record<string, unknown>,
    });
  } catch (error) {
    logger.warn('[AITeaching] 难度锚点留痕失败（不阻断开课）', {
      userId: context.userId,
      taskId: context.taskId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function startSession(input: TeachingSessionStartInput): Promise<{
  sessionId: string;
  subject: string;
  topic: string;
  startTime: Date;
  welcomeMessage: string;
  /** 本课真实预计学习时长（分钟，subtasks.estimatedMinutes；缺失为 null，不编造） */
  estimatedMinutes?: number | null;
  opening: TeachingOpening;
  knowledgePoints: KnowledgePointStatus[];
  mode: SessionResumeMode;
  revision: number;
  /** 课内温故计划（记忆层）：日常课开场回捞的到期旧知；无到期点或复习课为 null */
  memoryWarmup?: ReviewPlan | null;
  /** 课堂契约（最低必须完成集）：前端开课卡展示核心 KC/证据门槛/支线额度 */
  lessonContract?: LessonContract | null;
  scene?: SessionOpeningScene;
}> {
  // 预测只是开场软提示：不再在 startSession 里同步等满 15s；只给一个软预算，超时照常开场。
  const context = await buildTeachingScenarioContext(input.userId, input.taskId, null, undefined, { deferPrediction: true });
  const predictionWithinBudget = waitWithinBudget(
    (context as typeof context & { pendingLearnerPrediction?: Promise<void> }).pendingLearnerPrediction ?? Promise.resolve(),
    resolvePredictionWaitMs(),
  );
  const seededKnowledgeState = cloneKnowledgePoints(context.taskKnowledgeSeeds);
  // 课堂契约（2026-11-19）：建课时冻结「最低必须完成集」，模型之后不能改。
  const lessonContract: LessonContract = buildLessonContract(context);
  // 复习课模式：knowledgeState 种子 = 任务种子 + 到期复习点（全部注入，非 limit 2）
  if (input.mode === 'review') {
    try {
      const dueTraces = await learnerExitService.getDueReview(input.userId, 20);
      const existingKeys = new Set(seededKnowledgeState.map((point) => point.name));
      for (const trace of dueTraces) {
        if (existingKeys.has(trace.conceptKey)) continue;
        seededKnowledgeState.push({
          name: trace.conceptKey,
          status: 'review',
          progress: Math.round(trace.retention * 100),
        });
        existingKeys.add(trace.conceptKey);
      }
    } catch (error) {
      logger.warn('[AITeaching] 复习课到期点注入失败，使用任务种子', {
        userId: input.userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // 分层边界：到期旧知属「记忆层」（用户级、天然跨 path），只在该课复习模式（上方 mode==='review'）
  // 或 GET /ai-teaching/review/due「今日复习」出口呈现；不再注入日常课的「本节知识点」看板，
  // 否则别的 path 的到期点会串进本节清单，并被前端误显示为「进行中 · x%」。
  const sessionId = buildSessionId(input.userId);
  // 课内温故（记忆层 · 认知负担动态调整）：日常课在**本节开头**花 1–2 分钟回捞到期旧知，
  // 而不是让用户额外开一节复习课（依从性：复习不该需要用户做决定）。
  // 配额按负担预算动态裁剪（由课内检索成功率回校准）；复习课模式已在上面走到期点注入，不叠加。
  let memoryWarmup: ReviewPlan | null = null;
  if (input.mode !== 'review') {
    try {
      // 范围口径（只当前路径）：温故只回捞本节所属路径的旧知（历史行无来源路径时仍可复习）
      const plan = await reviewPlanService.buildReviewPlan(input.userId, {
        pathId: context.learningPathId ?? null,
      });
      if (plan.items.length > 0) {
        memoryWarmup = plan;
        context.memoryWarmup = plan;
      }
    } catch (error) {
      logger.warn('[AITeaching] 课内温故计划生成失败，本节不温故（不阻断开课）', {
        userId: input.userId,
        taskId: input.taskId,
        error: error instanceof Error ? error.message : String(error),
      });
      memoryWarmup = null;
    }
  }
  const reservation = await teachingSessionRepository.reserve({
    id: sessionId,
    userId: input.userId,
    taskId: context.taskId,
    learningPathId: context.learningPathId,
    milestoneId: context.milestoneId,
    subject: context.subject,
    topic: context.topic,
    taskType: context.taskType,
    mode: input.mode || 'tutor',
    messages: [],
    knowledgeState: seededKnowledgeState,
    // 契约随 reserve 先落一份：即使开场生成失败/进程重启，恢复时也能拿到同一份必须集。
    teachingState: {
      sessionArtifacts: {
        ...(memoryWarmup ? { memoryWarmup } : {}),
        lessonContract,
        // 闭卷模式（2026-11-23 同轮复调配套）：仅在显式 false 时落盘（缺省=允许联网补充）
        ...(input.allowWebSupplement === false ? { allowWebSupplement: false } : {}),
      },
    },
  }, RECOVERY_WINDOW_MS);

  // 当日温故额度记账（跨会话共享：一天多节课不会把温故量放大；超额部分顺延到明天）。
  // fire-and-forget：记账失败只 warn，不阻断开课。
  if (reservation.created && memoryWarmup && memoryWarmup.items.length > 0) {
    void reviewQuotaService
      .reserveDailyQuota(input.userId, {
        sessionId: reservation.session.id,
        load: memoryWarmup.usedLoad,
        keys: memoryWarmup.items.map((item) => item.conceptKey),
      })
      .catch(() => null);
  }

  if (!reservation.created) {
    if (reservation.session.status === 'initializing' || reservation.session.status === 'finalizing') {
      throw new TeachingSessionConflictError('课堂正在启动或结束，请稍后重试', 'TEACHING_SESSION_BUSY');
    }

    const claim = await teachingSessionRepository.claimOperation(
      reservation.session.id,
      'resume',
      ['active', 'paused', 'timeout']
    );
    // P2：恢复分支同样要跑 LLM 上下文构建，短租期内必须续租
    const resumeLeaseGuard = new TeachingOperationLeaseGuard(reservation.session.id, claim.operationId);
    resumeLeaseGuard.start();
    let committed = false;
    try {
      const previousSession = claim.session;
      const sessionArtifacts = parseSessionArtifacts(previousSession.teachingState);
      const resumedContext = await buildTeachingScenarioContext(input.userId, input.taskId, previousSession, undefined, { deferPrediction: true });
      const effectiveInitialKnowledgeState = cloneKnowledgePoints(
        Array.isArray(sessionArtifacts.initialKnowledgeState) && sessionArtifacts.initialKnowledgeState.length > 0
          ? sessionArtifacts.initialKnowledgeState
          : resumedContext.taskKnowledgeSeeds
      );
      const resumedKnowledgeState = normalizeFrozenKnowledgeState(
        effectiveInitialKnowledgeState,
        previousSession.knowledgeState,
      );
      const wasPausedAt = typeof sessionArtifacts.pausedAt === 'string'
        ? new Date(sessionArtifacts.pausedAt).getTime()
        : null;
      const additionalPausedMs = wasPausedAt ? Math.max(0, Date.now() - wasPausedAt) : 0;
      // 旧会话没有契约：恢复时补建一份并写回，保证同一节课后续回合走同一份必须集。
      const resumedContract = (sessionArtifacts.lessonContract as LessonContract | undefined)
        || buildLessonContract(resumedContext);
      const resumedTeachingState = buildTeachingStateWithArtifacts(previousSession.teachingState, {
        ...sessionArtifacts,
        lessonContract: resumedContract,
        initialKnowledgeState: effectiveInitialKnowledgeState,
        pathBackgroundContext: sessionArtifacts.pathBackgroundContext || buildPathBackgroundContext(resumedContext),
        pausedAt: null,
        pauseReason: null,
        pausedDurationMs: Math.max(0, Number(sessionArtifacts.pausedDurationMs || 0)) + additionalPausedMs,
        resumedAt: new Date().toISOString(),
      });

      await teachingSessionRepository.commitTurnState(previousSession.id, claim.operationId, {
        messages: previousSession.messages,
        messagesBaseCount: claim.messagesBaseCount,
        knowledgeState: resumedKnowledgeState,
        teachingState: resumedTeachingState,
        allowedStatuses: ['active', 'paused', 'timeout'],
        // #216：复用开课不产生新回合——不推进 revision、事件记 session.resumed。
        // 否则每次重开课堂都会让 revision 空转 +1（客户端乐观锁持有的 revision 与真实状态脱节），
        // 事件流还会出现「turn.committed 但 revision=null」的账实不符行。
        eventKind: 'session.resumed',
      });
      committed = true;

      const opening = buildRecoveredOpening(previousSession);
      return {
        sessionId: previousSession.id,
        subject: previousSession.subject,
        topic: previousSession.topic,
        startTime: previousSession.startTime,
        estimatedMinutes: resumedContext.taskEstimatedMinutes ?? null,
        welcomeMessage: previousSession.messages[0]?.content || composeWelcome(opening),
        opening,
        knowledgePoints: normalizeKnowledgePoints(resumedKnowledgeState),
        mode: 'resumed',
        revision: previousSession.revision,
        memoryWarmup: (sessionArtifacts.memoryWarmup as ReviewPlan | undefined) ?? null,
        lessonContract: resumedContract,
        scene: buildSessionOpeningScene({ mode: 'resumed', context: resumedContext }),
      };
    } finally {
      resumeLeaseGuard.stop();
      if (!committed) {
        await teachingSessionRepository.releaseOperation(claim.session.id, claim.operationId);
      }
    }
  }

  const operationId = reservation.operationId as string;
  // P2：开课初始化含 opening LLM 调用，短租期内必须续租
  const initLeaseGuard = new TeachingOperationLeaseGuard(sessionId, operationId);
  initLeaseGuard.start();
  try {
    await predictionWithinBudget;
    const opening = await generateOpening(context);
    const welcomeMessage = composeWelcome(opening);
    /* 开场白落库**只存 message 正文，不再把 question 拼进去**（2026-11-02 走查实锤）：
       question 是动作选项上方的一行可选引导，直播时由面板单独渲染；拼进 message 后同一句话
       有了两种存在形态——刷新/重进时它变成气泡里的一句，页面重开时又会和面板那行同时出现，
       看起来就是「同一节课有两个一样的问题」。question 与 quickReplies 一起存进 analysis，
       恢复渲染时按同一套规则摆回面板（见前端 boot 的恢复分支）。message 为空时才退回拼装稿，
       否则那句话会彻底丢失。 */
    const openingContent = String(opening.message || '').trim() || welcomeMessage;
    /* 2026-12-07（开场割裂修复）：message 为空、正文回退成 composeWelcome（已含 question）时，
       analysis 里不再重复存 question——否则前端恢复分支会把同一句再推成一条气泡，
       「气泡 + 面板各一次」正是用户看到的两句一样的问题。 */
    const questionAlreadyInBody = !String(opening.message || '').trim() && !!String(opening.question || '').trim();
    const openingQuestionForPanel = questionAlreadyInBody ? '' : String(opening.question || '').trim();
    const messages: TeachingSessionMessage[] = [
      {
        role: 'assistant',
        content: openingContent,
        timestamp: new Date().toISOString(),
        analysis: {
          openingMode: opening.mode,
          quickReplies: opening.quickReplies,
          ...(openingQuestionForPanel ? { question: opening.question } : {}),
          ...(opening.material ? { openingMaterial: opening.material } : {}),
        },
        ...(opening.figure ? { figures: [opening.figure] } : {}),
      }
    ];
    const teachingState = {
      ...(context.learningState || {}),
      learnerStateContext: buildLearnerStateContext(context, null, {
        cognitiveLevel: null,
        understanding: null,
        confusionPoints: [],
        emotionalState: null,
        engagement: null,
      }),
      classroomContext: {
        stage: {
          current: initialClassroomStage(),
          goal: '完成本节课切入点定位',
          reason: '新课堂启动，进入开场定位',
        },
        focus: {
          currentKnowledgePoint: null,
          linkedTaskGoal: context.cognitiveFrame.targetRelation,
          latestLearnerMessage: '',
        },
        progress: {
          progressedKnowledgePoints: [],
          pendingKnowledgePoints: [],
          recoveringKnowledgePoints: [],
          initiallyMasteredKnowledgePoints: [],
        },
        risk: {
          confusionPoints: [],
          emotionalState: null,
          engagement: null,
          struggleDetected: false,
          peerSupportActive: false,
        },
        nextStep: {
          suggestedAction: '通过开场交互确认学生切入点',
        },
      },
      classroomEventHistory: [
        buildClassroomEvent('session-started', '课堂已开始，进入开场定位', {
          openingMode: opening.mode,
          taskTitle: context.taskTitle,
        }),
      ],
      stageHistory: [
        {
          stage: initialClassroomStage(),
          reason: '新课堂启动，进入开场定位',
          enteredAt: new Date().toISOString(),
        },
      ],
      teachingControlContext: buildTeachingControlContext(
        initialClassroomStage(),
        context,
        buildLearnerStateContext(context, null),
        {},
      ),
      sessionArtifacts: {
        // 计划在 reserve 时建立；这里必须保留（此前整段重写把计划抹掉，导致首个回合就没有温故）
        ...(memoryWarmup ? { memoryWarmup } : {}),
        // 课堂契约（最低必须完成集）：跨回合稳定，模型每轮只读不改。
        lessonContract,
        initialKnowledgeState: seededKnowledgeState,
        pathBackgroundContext: buildPathBackgroundContext(context),
        endReason: null,
      },
    };
    const session = await teachingSessionRepository.completeInitialization(sessionId, operationId, {
      messages,
      knowledgeState: seededKnowledgeState,
      teachingState
    });

    logger.info('[AITeaching] 新教学会话已创建', {
      sessionId: session.id,
      userId: input.userId,
      taskId: input.taskId,
    });

    // 难度调整锚点：开课时留痕一次（幂等键 = taskId），使效果度量能在真实课上运行
    await recordTaskDifficultyAnchor(context, session.id);

    return {
      sessionId: session.id,
      subject: session.subject,
      topic: session.topic,
      startTime: session.startTime,
      estimatedMinutes: context.taskEstimatedMinutes ?? null,
      welcomeMessage,
      opening,
      knowledgePoints: normalizeKnowledgePoints(seededKnowledgeState),
      mode: 'new',
      revision: session.revision,
      memoryWarmup,
      lessonContract,
      scene: buildSessionOpeningScene({
        mode: 'new',
        context,
        ...(input.mode === 'review' ? { review: true } : {}),
      }),
    };
  } catch (error) {
    await teachingSessionRepository.failInitialization(sessionId, operationId);
    throw error;
  } finally {
    initLeaseGuard.stop();
  }
}

/**
 * 从 lessonReport 提取影子层的代码裁决硬事件（P1-1）。
 * 只认 checkpoint / exit-ticket 证据行；没有证据则返回 null（影子退回纯逐轮聚合）。
 */

export { endSession } from './teaching-session-end';

import { loadRetrievabilityHints } from './retention-hints';
export { loadRetrievabilityHints };
