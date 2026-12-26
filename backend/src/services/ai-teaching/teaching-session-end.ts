import { createHash, randomUUID } from 'crypto';
import prisma from '../../config/database';
import { isVirtualLabEnabled } from '../../config/virtual-lab';
import { logger } from '../../utils/logger';
import { executeSkill, sessionWrapupAgentDefinition } from '../../skills';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import type { SessionWrapupArtifact, SessionWrapupResult } from '../../skills/teaching-wrapup';
import { downgradeMasteredOnNegativeEvidence, capMasteredOnInsufficientEvidence, stripUnfoundedProblemAdvice, alignKnowledgeSummaryToPlatformState } from '../../skills/teaching-wrapup';
import type { ReviewPlan } from '../memory/review-plan.service';
import { createDomainEvent } from '../../events/contracts';
import { enqueueDomainEvent } from '../../events/outbox.repository';
import { now } from '../../core/clock';
import { getRequestContext, runWithContext } from '../../core/request-context';
import { resolveEvidenceV2Assignment } from '../../core/evidence-v2';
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
import { loadTeachingMessagesWithIds } from './teaching-session-message-store';
import { emitTransferEvidenceForSession } from './transfer-evidence';
import { captureEmergentKcCandidatesForSession } from './emergent-kc-candidates';
import { countTeachingAssistantTurns } from './teaching-main-transcript';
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
import { buildLessonContract, type LessonContract, type LessonReport } from './lesson-contract';
import { AI_TEACHING_AGENT_ID, requireTeachingRevision } from './teaching-turn-shared';
import { conceptConsolidatorService } from '../learner/ConceptConsolidatorService';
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
import { memoryTraceService } from '../memory/memory-trace.service';
import { reviewQuotaService } from '../memory/review-quota.service';
import { reviewPlanService } from '../memory/review-plan.service';
import { dashboardGuidanceSnapshotService } from '../learner/DashboardGuidanceSnapshotService';
import { enqueueLessonPrepNextLessonJob, enqueueRetentionProbeScheduleJob, enqueueStoryChapterJob } from '../jobs/followup-tasks';
import type {
  SessionOpeningScene,
  SessionResumeMode,
  TeachingOpening,
  TeachingSessionStartInput,
} from './AITeachingCoordinator';
import {
  buildEndSessionRequestIdentity,
  buildReplanAttributionEvidence,
  logAbnormalSessionClosure,
  isAbnormalSessionClosure,
  loadRetrievabilityHints,
} from './teaching-session-lifecycle';

type EndSessionWrapup = SessionWrapupArtifact & {
  stateUpdate: LearningStateMetrics | null;
  duration: number;
  summarySource: 'model' | 'fallback';
  evaluationSource: 'model' | 'ai-fallback' | 'failed' | 'unavailable';
};

interface WrapupSkillOutput {
  internal?: {
    ext?: {
      sessionWrapup?: {
        result: SessionWrapupResult;
        artifact: SessionWrapupArtifact;
      };
    } | null;
  } | null;
  runtimeEnvelope?: SessionWrapupResult['runtimeEnvelope'];
}

/**
 * 收束 wrapup 的硬预算（2026-12-22 R19 结算卡死修复）。
 *
 * 背景：complete_task 在会话未关闭时会先同步跑完整条 endSession（含 wrapup LLM），
 * 之后才 claim 任务结算。旧实现首试 480s + 重试 240s + 归因 90s = 最坏 810s，而
 * 前端 reliable deadline 只有 660s、finalize POST 的 axios 超时只有 300s——
 * 前者会先判「结算未完成」而服务端还在跑；后者更糟：POST 超时断开触发 acp-context
 * 的 res.close → abortSignal，把正在跑的 wrapup 中止，随后的重试也继承同一个已中止
 * 的上下文立即失败 → 总结被降级为 fallback。
 *
 * 这里把首试/重试/归因三段时间统一收紧到可预期预算内：
 *   360s + 120s + 60s = 540s，加上收束前后的常规开销仍 < 前端 finalize POST 超时
 *   （600s）与 reliable deadline（720s），保证最坏情况下也是服务端先落 fallback、
 *   前端仍能收到 taskCompletion=completed，而不是两边各说各话。
 */
export const WRAPUP_FIRST_ATTEMPT_TIMEOUT_MS = 360_000;
export const WRAPUP_RETRY_TIMEOUT_MS = 120_000;
export const REPLAN_ATTRIBUTION_TIMEOUT_MS = 60_000;
export const END_SESSION_WRAPUP_BUDGET_MS = WRAPUP_FIRST_ATTEMPT_TIMEOUT_MS + WRAPUP_RETRY_TIMEOUT_MS;
export const END_SESSION_WORST_CASE_MS = END_SESSION_WRAPUP_BUDGET_MS + REPLAN_ATTRIBUTION_TIMEOUT_MS;

export function buildShadowHardSignals(report: unknown): SessionHardSignals | null {
  if (!report || typeof report !== 'object') return null;
  const record = report as { evidence?: unknown; met?: unknown };
  const evidence = Array.isArray(record.evidence) ? record.evidence : [];
  const checkpoint = evidence.filter((item): item is Record<string, unknown> => {
    if (!item || typeof item !== 'object') return false;
    const kind = (item as { kind?: unknown }).kind;
    return kind === 'checkpoint' || kind === 'exit-ticket';
  });
  if (checkpoint.length === 0) return null;
  const independentPasses = checkpoint.filter((item) => item.independent === true && item.correct === true).length;
  const firstAttemptPasses = checkpoint.filter((item) => item.firstAttempt === true && item.correct === true).length;
  const attempts = checkpoint.reduce((sum, item) => {
    const value = Number(item.attempts);
    return sum + (Number.isFinite(value) && value > 0 ? Math.floor(value) : 1);
  }, 0);
  return {
    checkpointSamples: checkpoint.length,
    independentPasses,
    firstAttemptPasses,
    attempts,
    ...(typeof record.met === 'boolean' ? { contractMet: record.met } : {}),
  };
}

export async function endSession(
  sessionId: string,
  endReason = 'manual-end',
  expectedRevision?: number,
  requestedOperationId: string = randomUUID(),
  requestedRequestHash?: string,
  requestedRequestJson?: string
): Promise<{
  status: 'completed' | 'processing';
  operationId: string;
  wrapup?: EndSessionWrapup;
  advisory?: ReplanAdvisory;
  revision: number;
}> {
  const fallbackIdentity = buildEndSessionRequestIdentity(endReason);
  const requestHash = requestedRequestHash || fallbackIdentity.requestHash;
  const requestJson = requestedRequestJson || fallbackIdentity.requestJson;
  const finalization = await teachingSessionRepository.claimFinalization(
    sessionId,
    'end_only',
    requestedOperationId,
    requestHash,
    requestJson,
    requireTeachingRevision(expectedRevision)
  );
  if (finalization.status === 'completed') {
    return {
      status: 'completed',
      operationId: finalization.operationId,
      wrapup: finalization.session.wrapup as unknown as EndSessionWrapup,
      advisory: finalization.session.advisory as unknown as ReplanAdvisory,
      revision: finalization.session.revision,
    };
  }
  if (finalization.status === 'processing') {
    return {
      status: 'processing',
      operationId: finalization.operationId,
      revision: finalization.session.revision
    };
  }
  const { session, operationId, leaseOwner } = finalization;
  // 幽灵课 / 弃跑状态泄漏拦截（2026-10-06）：非正常终态只闭合状态机，不写正式轨。
  // 注：claim 已把 end_only 的 status 改成 'finalizing'，所以这里能看到的运行态信号只有 endReason；
  // status 分支是防御性的（discarded/superseded/failed 正常到不了这里，见谓词注释）。
  // #69：正常收束理由也可能对应「40 秒只说了两句话就点完成」的空课，必须靠结构信号识别——
  // 学生回合数取真实 user 消息（排除检查点合成消息），时长取收束时刻与 startTime 之差。
  const closureMessages = Array.isArray(session.messages) ? session.messages : [];
  const closureUserTurns = closureMessages.filter((message: TeachingSessionMessage) => message.role === 'user' && !message.checkpoint).length;
  const closureEndedAt = session.endTime instanceof Date ? session.endTime : now();
  const closureDurationSeconds = Math.max(0, (closureEndedAt.getTime() - new Date(session.startTime).getTime()) / 1000);
  const abnormalClosure = isAbnormalSessionClosure({
    endReason,
    status: session.status,
    userTurnCount: closureUserTurns,
    durationSeconds: closureDurationSeconds,
  });
  if (abnormalClosure) {
    logAbnormalSessionClosure({
      sessionId,
      userId: session.userId,
      endReason,
      status: session.status,
      suppressed: [
        'learner_evidence(lesson:completed)',
        'learning_metrics(teaching-wrapup/session_load)',
        'memory_traces(FSRS 回写)',
        'misconception_ledger / churn_evidence',
        'checkpoint_attempt_evidence',
        'insight_calibration',
        'aux 课后刷新链',
      ],
    });
  }
  const leaseGuard = new FinalizationLeaseGuard(sessionId, operationId, leaseOwner);
  leaseGuard.start();
  try {
  // 无学生回合（空会话/只有开场白/超时收束）= 没有学习证据：写 0，避免学习台/成就按
  // 「当日时长 > 0」把它算成学习日（2026-12-02 连续记录修复）。
  const durationMinutes = hasLearnerTurn(session) ? computeEffectiveDurationMinutes(session) : 0;
  const sessionArtifacts = {
    ...parseSessionArtifacts(session.teachingState),
    endReason,
  };
  const classroomEventHistory = Array.isArray(session.teachingState?.classroomEventHistory)
    ? session.teachingState?.classroomEventHistory
    : [];
  const finalClassroomContext = session.teachingState?.classroomContext || null;
  const stageHistory = Array.isArray(session.teachingState?.stageHistory)
    ? session.teachingState?.stageHistory
    : [];
  const initialKnowledgeState = Array.isArray(sessionArtifacts.initialKnowledgeState)
    ? sessionArtifacts.initialKnowledgeState
    : [];
  const knowledgeDelta = computeKnowledgeDelta(initialKnowledgeState, session.knowledgeState);
  // 回合旁路观测（teaching-observer shadow）：收束取数前先等在途观测落地（上限内，超时不抛）——
  // 最后一轮的解法尝试恰恰是整合期最需要的；mode=off 时没有在途任务，零等待。
  await flushPendingObservations(sessionId);
  const sessionEvidence = computeSessionEvidence(session);
  // evidence-v2 试点：以下三处都是代码对 wrapup LLM 语义的二次改写（负证据降档 /
  // 证据不足降档 / 剥离「无据」建议）；v2 按用户口径不走这些守卫，保留 LLM 原文，
  // 把审计留给 evidence ledger / 人工复核。baseline 仍按旧路径。
  const evidenceV2 = resolveEvidenceV2Assignment({ userId: session.userId, pathId: session.learningPathId }).enabled;
  // #52 P-26 ①：终评必须在收束时刻重算学习快照，不能复用本轮「判是否可完成」时读到的缓存
  // （getLatest 有 5 分钟内存 + 10 分钟投影陈旧窗口）。终评写回的掌握度与判完成看到的必须是同一时点。
  const context = await buildTeachingScenarioContext(session.userId, session.taskId, session, null, {
    forceLearnerSnapshotRefresh: true,
  });
  const reviewHints = await loadRetrievabilityHints(session.userId);

  const userMessageCount = session.messages.filter((message: TeachingSessionMessage) => message.role === 'user').length;
  let wrapupOutput: WrapupSkillOutput | null = null;
  let wrapupLearnerGoal: string | null = null;
  try {
    wrapupLearnerGoal = await resolveWrapupLearnerGoal({
      userId: session.userId,
      learningPathId: session.learningPathId,
      personaGoal: context.learnerPersona?.surfaceGoal,
      query: (sql, ...params) => prisma.$queryRawUnsafe<Array<{ collectedData?: string | null }>>(sql, ...params),
    });
  } catch {
    // 目标读取失败不阻断收束
  }

  // M1 兜底原因：用于 summary-only 降级打标（允许降级，不允许未打标的降级）。
  let wrapupFallbackReason: string | null = null;
  if (userMessageCount < 2) {
    wrapupFallbackReason = `insufficient-user-messages:${userMessageCount}`;
    // 零证据门（2026-10-03 完结课堂裸审计）：学员消息 0-1 条的会话禁止调 LLM 写总结——
    // 实测 0 学员消息的会话被写成带主题词与量化结论的完整总结（编造），提示词零证据分支压不住，
    // 改为代码确定性兜底（summary-only），并保持收束流程照常继续。
    logger.info('[AITeaching] 学员消息不足 2 条，跳过 wrapup LLM，直接走 summary-only 兜底', {
      sessionId,
      userMessageCount,
    });
  } else {
    // wrapup LLM 硬帽（2026-10-02 完课死锁修复）：调用方断开后流式请求可能永不 settle、
    // await 悬空且 catch 无法 rescue（实测 wrapup 跑了 6.5 分钟后整链冻结）。
    // 失败先重试一次再降级（2026-10-10 评审）：网关瞬时 5xx/抖动打中的是单次调用，
    // 直接 fallback 会把一节真课的总结退化成占位文案（实测 2026-10-09 两节 completed 课中招）。
    // 首试 480s、重试 240s；超时后旧 promise 不再 await（悬挂侧由 executeSkill 自身的流生命周期收尾）。
    const runWrapupAttempt = (timeoutMs: number): Promise<WrapupSkillOutput | null> => Promise.race([
      executeSkill(sessionWrapupAgentDefinition, {
    input: {
      messages: session.messages.map((message: TeachingSessionMessage) => ({
        role: message.role,
        content: message.content,
        timestamp: new Date(message.timestamp),
        analysis: message.analysis,
      })),
      knowledgePoints: session.knowledgeState,
      sessionInfo: {
        subject: session.subject,
        topic: session.topic,
        durationMinutes,
        userMessageCount: session.messages.filter((message: TeachingSessionMessage) => message.role === 'user').length,
        assistantMessageCount: countTeachingAssistantTurns(session.messages),
        taskType: session.taskType,
        taskTitle: context.taskTitle,
        taskDescription: context.taskDescription,
        pathTitle: context.pathContext.pathTitle || null,
        pathSummary: context.pathContext.pathSummary || null,
        // 覆盖边界诚实（修复批 32-①）：wrapup 需要学习目标做范围对照，
        // 否则任务/目标要求 > 课堂覆盖时无法声明「本次未覆盖 X」（reeval27 F_001×5 实证）
        learnerGoal: wrapupLearnerGoal,
        ...(evidenceV2 ? { evidenceMode: 'v2' as const } : {}),
      },
      learningState: context.learningState ? {
        ...context.learningState,
        ...deriveTeachingRuntimeSignals(context),
      } : undefined,
      knowledgeContext: {
        initialPoints: initialKnowledgeState,
        delta: knowledgeDelta,
        reviewHints,
      },
      sessionEvidence,
      sessionStructure: {
        pathBackground: sessionArtifacts.pathBackgroundContext || null,
        finalClassroomContext,
        classroomEventHistory,
        stageHistory,
        // 课堂契约报告（2026-11-19）：主线覆盖/独立证据/支线/停车区；wrapup 必须如实引用
        lessonReport: sessionArtifacts.lessonReport || null,
        endReason: sessionArtifacts.endReason || endReason,
      },
    },
    context: {
      userId: session.userId,
      sessionId,
    },
  }, {
    contextEnvelope: {
      schemaVersion: 'context-envelope/v1',
      principal: { userId: session.userId },
      session: { sessionId: session.id, conversationId: session.id, taskId: session.taskId },
    },
      }) as Promise<WrapupSkillOutput | null>,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`SESSION_WRAPUP_TIMEOUT_${Math.round(timeoutMs / 1000)}S`)), timeoutMs);
        if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref();
      }),
    ]);
    try {
      try {
        wrapupOutput = await runWrapupAttempt(WRAPUP_FIRST_ATTEMPT_TIMEOUT_MS);
      } catch (firstError) {
        logger.warn('[AITeaching] 课后产出生成异常，重试一次后再降级', {
          sessionId,
          firstAttemptError: firstError instanceof Error ? firstError.message : String(firstError),
        });
        wrapupOutput = await runWrapupAttempt(WRAPUP_RETRY_TIMEOUT_MS);
      }
  } catch (error) {
    wrapupFallbackReason = degradationCause(error);
    logger.warn('[AITeaching] 课后产出生成异常，改用 summary-only 兜底继续收束', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  }

  // M1 兜底：executeSkill 抛错或返回 success:false（internal.ext.sessionWrapup 缺失）时，
  // 用 summary-only 对象顶替，保证收束流程继续，避免整次收束失败为 finalization_failed。
  const endWrapupFallback = buildEndWrapupFallback(session, durationMinutes);
  const sessionWrapupExt = wrapupOutput?.internal?.ext?.sessionWrapup;
  if (!sessionWrapupExt) {
    recordDegradation({
      source: 'ai-teaching/teaching-session-lifecycle',
      faultCategory: 'UPSTREAM_EMPTY',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['wrapup.summary', 'wrapup.evaluation'],
      mitigationApplied: 'summary-only-fallback',
      rootCauseMessage: wrapupFallbackReason || 'sessionWrapup missing from skill output',
    });
  }
  const wrapupResult = sessionWrapupExt?.result || endWrapupFallback.result;
  const wrapupArtifact: SessionWrapupArtifact = sessionWrapupExt?.artifact || (endWrapupFallback.artifact as unknown as SessionWrapupArtifact);
  // 课内负证据核对（修复批 6，WRAPUP_MASTERY_OVERCLAIM 课堂聚类 major×8）：收束标 mastered
  // 的点必须核对课内客观反面记录——该概念的检查点未通过/跳过（其后无更晚通过）或有误解记录
  // → 降档（mastered→learning，封顶 79）。证据回链闸只看「学员说过点什么」，拦不住
  // 「说过但被纠过错」（病历单：收束标 mastered/100，同一收束自认工时判断一度混档）。
  let wrapupNegativeDowngraded: string[] = [];
  if (!evidenceV2) {
    // 误解台账（修复批 6 补强；2026-12-26 补时间戳与课末终检）：
    // 带上 lastSeenAt 与课末终检（exitTicket + exitTicketHistory），使「早期误解后经独立终检/
    // 首答检查点通过」能按时间顺序正确化解，不再一票否决降档。
    const sessionExitTickets = [
      ...(sessionArtifacts.exitTicket ? [sessionArtifacts.exitTicket] : []),
      ...(Array.isArray(sessionArtifacts.exitTicketHistory) ? sessionArtifacts.exitTicketHistory : []),
    ];
    let sessionMisconceptions: Array<{ conceptKey: string; lastSeenAt: Date | null }> = [];
    try {
      const ledgerRows = await prisma.misconception_ledger.findMany({
        where: { lastSessionId: session.id, status: { not: 'addressed' } },
        select: { conceptKey: true, lastSeenAt: true },
        take: 40,
      });
      sessionMisconceptions = ledgerRows.map((row) => ({ conceptKey: row.conceptKey, lastSeenAt: row.lastSeenAt }));
    } catch (ledgerError) {
      logger.warn('[AITeaching] 误解台账读取失败，负证据核对仅用检查点历史（fail-open）', {
        sessionId,
        error: ledgerError instanceof Error ? ledgerError.message : String(ledgerError),
      });
    }
    const sessionMisconceptionNames = [...new Set(sessionMisconceptions.map((row) => row.conceptKey))];
    const negativeAdjusted = downgradeMasteredOnNegativeEvidence(wrapupResult.summary, {
      checkpointHistory: session.teachingState?.checkpointHistory,
      exitTickets: sessionExitTickets,
      misconceptions: sessionMisconceptions,
    });
    wrapupNegativeDowngraded = negativeAdjusted.downgraded;
    if (negativeAdjusted.downgraded.length > 0) {
      wrapupResult.summary = negativeAdjusted.summary;
      if (wrapupArtifact.summary) wrapupArtifact.summary = negativeAdjusted.summary;
      // progress 桶同步：被降档的点不能留在 newlyMastered/unchangedMastered 里
      const downgradedNames = new Set(negativeAdjusted.downgraded);
      const buckets = wrapupArtifact.progress;
      if (buckets) {
        buckets.newlyMastered = (buckets.newlyMastered || []).filter((name: string) => !downgradedNames.has(name));
        buckets.unchangedMastered = (buckets.unchangedMastered || []).filter((name: string) => !downgradedNames.has(name));
        buckets.stillLearning = [
          ...(buckets.stillLearning || []),
          ...negativeAdjusted.downgraded.filter((name: string) => !(buckets.stillLearning || []).includes(name)),
        ];
      }
      logger.warn('[AITeaching] 收束 mastery 与课内负证据相悖，已降档', {
        sessionId,
        downgraded: negativeAdjusted.downgraded,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-session-lifecycle',
        faultCategory: 'WRAPUP_MASTERY_CONTRADICTED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['wrapup.summary.knowledgeItems'],
        mitigationApplied: 'downgrade-mastered-on-negative-evidence',
        // 2026-12-05：台账必须能追溯到具体哪次判定/哪条误解。此前只记概念名，
        // 复盘只能看到「这个点被降了」，看不到「因为哪一行」，也无法核对是不是误降。
        rootCauseMessage: negativeAdjusted.traces
          .map((trace) => {
            const detail = trace.evidence.length > 0
              ? trace.evidence
                .map((row) => `${row.conceptName}${row.submittedAt ? `@${row.submittedAt}` : ''}=${row.skipped ? 'skipped' : row.passed === false ? 'failed' : 'passed'}`)
                .join(', ')
              : 'misconception-ledger-hit';
            return `${trace.name}[${trace.cause}: ${detail}]${trace.lastPositiveAt ? ` (last pass ${trace.lastPositiveAt})` : ''}`;
          })
          .join(' ｜ ')
          .slice(0, 480),
      });
    }
    // 掌握证据强度门（修复批 10-D2，交流体验评审 §19.2#2）：批 6 闸拦反面，这闸拦「零/弱
    // 正面证据也标 mastered」——全复述行降档、零行零证据降档、单例通过 progress 封顶 89。
    const evidenceAdjusted = capMasteredOnInsufficientEvidence(wrapupResult.summary, {
      checkpointHistory: session.teachingState?.checkpointHistory,
      exitTickets: sessionExitTickets,
    });
    const demotedNames = [...evidenceAdjusted.recallDowngraded, ...evidenceAdjusted.unverifiedDowngraded];
    if (demotedNames.length > 0 || evidenceAdjusted.singlePassCapped.length > 0) {
      wrapupResult.summary = evidenceAdjusted.summary;
      if (wrapupArtifact.summary) wrapupArtifact.summary = evidenceAdjusted.summary;
      if (demotedNames.length > 0) {
        const buckets = wrapupArtifact.progress;
        if (buckets) {
          const demoted = new Set(demotedNames);
          buckets.newlyMastered = (buckets.newlyMastered || []).filter((name: string) => !demoted.has(name));
          buckets.unchangedMastered = (buckets.unchangedMastered || []).filter((name: string) => !demoted.has(name));
          buckets.stillLearning = [
            ...(buckets.stillLearning || []),
            ...demotedNames.filter((name: string) => !(buckets.stillLearning || []).includes(name)),
          ];
        }
      }
      logger.warn('[AITeaching] 收束 mastery 正面证据不足，已降档/封顶', {
        sessionId,
        recallDowngraded: evidenceAdjusted.recallDowngraded,
        unverifiedDowngraded: evidenceAdjusted.unverifiedDowngraded,
        singlePassCapped: evidenceAdjusted.singlePassCapped,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-session-lifecycle',
        faultCategory: 'WRAPUP_MASTERY_UNSUPPORTED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['wrapup.summary.knowledgeItems'],
        mitigationApplied: 'cap-mastered-on-insufficient-evidence',
        rootCauseMessage: evidenceAdjusted.traces.length > 0
          ? evidenceAdjusted.traces
            .map((trace) => `${trace.name}[${trace.cause}: ${trace.detail}]`)
            .join(' ｜ ')
            .slice(0, 480)
          : `mastered claims lack independent lesson evidence: recall-only=[${evidenceAdjusted.recallDowngraded.join('、').slice(0, 100)}] no-evidence=[${evidenceAdjusted.unverifiedDowngraded.join('、').slice(0, 100)}] single-pass-capped=[${evidenceAdjusted.singlePassCapped.join('、').slice(0, 100)}]`,
      });
    }
    // 无据问题指控剥离（修复批 15-①，wrapup 归因偏差 agnes 形态）：零负证据课的改进建议/
    // 行动计划里带问题指控措辞的条目无据可挂 → 剥离（学员读到假批评 = 体验伤害 + 记录污染）。
    const adviceAdjusted = stripUnfoundedProblemAdvice(wrapupResult.summary, {
      checkpointHistory: session.teachingState?.checkpointHistory,
      misconceptionConceptNames: sessionMisconceptionNames,
    });
    if (adviceAdjusted.stripped.length > 0) {
      wrapupResult.summary = adviceAdjusted.summary;
      if (wrapupArtifact.summary) wrapupArtifact.summary = adviceAdjusted.summary;
      logger.warn('[AITeaching] 零负证据课的改进建议含无据问题指控，已剥离', {
        sessionId,
        stripped: adviceAdjusted.stripped,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-session-lifecycle',
        faultCategory: 'WRAPUP_ADVICE_UNFOUNDED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['wrapup.summary.advice'],
        mitigationApplied: 'strip-unfounded-problem-advice',
        rootCauseMessage: `problem-framing advice without any lesson negative evidence: ${adviceAdjusted.stripped.join(' ｜ ').slice(0, 200)}`,
      });
    }
  }
  // LLM-CLASS-02（2026-12-19）：wrapup.summary.knowledgeItems 与平台知识看板（session.knowledgeState）统一口径。
  // 平台看板是「x/y 已学会」、wrapup.progress 与后续课堂的单一事实源；模型自报 mastered 而平台仍 learning
  // （如 88% 未达晋升阈值）时，页面会同屏出现「0/1 已学会」与「已学会」。落库前把条目按平台状态/进度对齐
  // （同名保留模型证据，看板外的幽灵点移出列表），knowledgeSummary 由对齐后的条目重建。
  const knowledgeAligned = alignKnowledgeSummaryToPlatformState(wrapupResult.summary, session.knowledgeState);
  if (knowledgeAligned.changed) {
    wrapupResult.summary = knowledgeAligned.summary;
    if (wrapupArtifact.summary) wrapupArtifact.summary = knowledgeAligned.summary;
    logger.warn('[AITeaching] wrapup 知识点口径与平台看板不一致，已按平台对齐', {
      sessionId,
      corrected: knowledgeAligned.corrected,
      dropped: knowledgeAligned.dropped,
    });
  }
  const wrapupRuntimeEnvelope = wrapupOutput?.runtimeEnvelope
    || wrapupResult?.runtimeEnvelope
    || null;

  const evaluationResult = hasReliableSessionEvaluation(
    wrapupResult.evaluation,
    wrapupResult.evaluationSource
  )
    ? {
        source: wrapupResult.evaluationSource,
        evaluation: wrapupResult.evaluation!,
      }
    : null;

  // 影子双写（2026-09-22）：确定性聚合与 LLM 档位判定并存记录，供后续比对分布。
  // **不改变任何现有消费方**：learning-state.service / ReplanAdvisoryService /
  // LearnerKnowledgeMemoryService 仍读 LLM 值（evaluationResult）。这里只额外留痕。
  // 落点 = teaching_sessions.wrapup.shadowDeterministic（JSON 列，无需迁移）+ 一条 info 日志。
  const deterministicEvaluation = aggregateSessionEvaluationFromMessages(
    session.messages,
    buildShadowHardSignals(sessionArtifacts.lessonReport),
  );
  const shadowDeterministic = buildSessionEvaluationShadow({
    llm: evaluationResult?.evaluation ?? null,
    deterministic: deterministicEvaluation,
    recordedAt: new Date().toISOString(),
  });
  logger.info('[AITeaching] 会话评估影子双写（确定性聚合 vs LLM）', {
    sessionId,
    formulaVersion: shadowDeterministic.formulaVersion,
    basis: shadowDeterministic.deterministic.basis,
    turnCount: shadowDeterministic.deterministic.turnCount,
    deterministic: {
      lss: shadowDeterministic.deterministic.lss,
      ktl: shadowDeterministic.deterministic.ktl,
      lf: shadowDeterministic.deterministic.lf,
      confidence: shadowDeterministic.deterministic.confidence,
    },
    llm: shadowDeterministic.llm,
    delta: shadowDeterministic.delta,
  });

  const lastAnalyzedMessage = [...session.messages].reverse().find((message) => !!message.analysis);
  // 2026-11-23 P0-1 守卫：零证据会话（没有任何真实学生回合）不写状态行。
  // 此前这类会话会以 low 档 + confidence=0.1 落一条"假课"，部分池化后虽回到中性，
  // 但仍是一条不存在的学习事件——直接不写，保持 PMC 序列干净。
  const hasRealStudentTurn = session.messages.some(
    (message: TeachingSessionMessage) => message.role === 'user' && !message.checkpoint && !message.peer,
  );
  const zeroEvidenceEvaluation = Boolean(evaluationResult)
    && !hasRealStudentTurn
    && (evaluationResult!.evaluation.confidence ?? 0) <= 0.15;
  if (zeroEvidenceEvaluation && !abnormalClosure) {
    logger.info('[AITeaching] 零证据会话：跳过 learning_metrics 写入', { sessionId });
  }
  const scoreInput = evaluationResult && !zeroEvidenceEvaluation ? {
    sessionLss: evaluationResult.evaluation.sessionLss,
    sessionKtl: evaluationResult.evaluation.sessionKtl,
    sessionLf: evaluationResult.evaluation.sessionLf,
    durationMinutes,
    confidence: evaluationResult.evaluation.confidence,
    pathId: session.learningPathId || null,
    taskId: session.taskId,
    sessionId,
  } : null;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    // 非正常终态：metricCommit 置 null —— completeWithEvent 不写 learning_metrics（teaching-wrapup:<id>），
    // finalState 随之 null → wrapup.stateUpdate 也为空，读侧（getSessionStateTimeline 的 wrapup 兜底）
    // 不会把弃跑课读成一次有效收束（R2 §3-a3 追问二 泄漏④）。
    const metricCommit = scoreInput && !abnormalClosure
      ? await learningStateService.prepareSessionScoreCommit(session.userId, scoreInput)
      : null;
    const finalState = metricCommit?.metrics || null;
    const persistedEvaluation = {
      ...(evaluationResult ? evaluationResult.evaluation : {}),
      lss: finalState?.lss ?? 0,
      ktl: finalState?.ktl ?? 0,
      lf: finalState?.lf ?? 0,
      lsb: finalState?.lsb ?? 0,
      evaluationSource: (evaluationResult?.source || 'unavailable') as 'model' | 'ai-fallback' | 'failed' | 'unavailable',
      messageCount: session.messages.filter((message: TeachingSessionMessage) => message.role === 'user').length,
      avgUnderstanding: sessionEvidence.avgUnderstanding ?? 0,
      avgCognitiveLevel: lastAnalyzedMessage?.analysis?.cognitiveLevel || 'understand',
      duration: durationMinutes,
    };
    // 收口审计（2026-10-24）：end_only/复习课可以带着未答问题收束，但必须把「待验证」写进
    // wrapup，避免把「会话结束」读成「任务完成/学员已掌握」。不改变任何收束判定。
    const closureAudit = buildClosureAudit({
      messages: session.messages,
      teachingState: session.teachingState,
      endReason: sessionArtifacts.endReason || endReason,
    });
    const finalizationAction = getSessionFinalizationState(session.teachingState)?.lastAction ?? null;
    const persistedWrapup = {
      ...wrapupArtifact,
      summary: closureAudit.openQuestion
        ? appendClosureFollowUp(wrapupArtifact.summary as unknown as Record<string, unknown>, closureAudit) as unknown as SessionWrapupArtifact['summary']
        : wrapupArtifact.summary,
      duration: durationMinutes,
      stateUpdate: finalState,
      summarySource: wrapupResult.summarySource,
      evaluationSource: wrapupResult.evaluationSource,
      runtimeEnvelope: wrapupRuntimeEnvelope,
      // 收口事实（离线评审/前端据此区分「诚实收口」与「假完成」）
      finalizationAction,
      ...(closureAudit.openQuestion ? { closureAudit } : {}),
      // 影子双写：确定性聚合 vs LLM，仅供比对，不被任何消费方读取
      shadowDeterministic,
      // 延伸学一期（#124）：只观测——延伸段学了什么、有多重（负荷/回合），
      // 供后续「与后续路径比对」使用；本期不进任何重排判据。
      ...(session.mode === 'extension' ? {
        extensionObservability: {
          kind: 'extension' as const,
          phase: 'observation' as const,
          sourceTaskId: session.taskId,
          sourcePathId: session.learningPathId || null,
          observedAt: new Date().toISOString(),
          turnCount: countTeachingAssistantTurns(session.messages),
          sessionLss: evaluationResult?.evaluation?.sessionLss ?? null,
          sessionLf: evaluationResult?.evaluation?.sessionLf ?? null,
          // 本课已掌握的知识点（延伸段学到的内容也在此状态里），供后续与路径比对
          learnedConcepts: (Array.isArray(session.knowledgeState) ? session.knowledgeState : [])
            .filter((point) => point?.status === 'mastered')
            .map((point) => String(point?.name || ''))
            .filter(Boolean)
            .slice(0, 12),
        },
      } : {}),
    };
    const snapshotInput = {
      userId: session.userId,
      learningPathId: session.learningPathId || undefined,
      milestoneId: session.milestoneId || undefined,
      taskId: session.taskId,
      mode: 'teaching' as const,
    };
    const learnerSnapshot = finalState
      ? await learnerSnapshotService.previewSnapshotFromMetrics({
          ...snapshotInput,
          metrics: finalState,
          generatedAt: finalState.timestamp,
          // D2：advisory 在 completeWithEvent 写 endTime 之前生成，这里把本次收束时刻
          // 作为当前会话的业务结束时间，避免本课 85/90 的看板信号因无 seenAt 被旧 0.35 痕迹压掉。
          currentSessionId: session.id,
          sessionEndTimeOverride: closureEndedAt,
        })
      : await learnerSnapshotService.getSnapshot(snapshotInput);
    // 2026-11-24 运营可见性：把本节收束时生效的控制态快照一并写进 wrapup。
    // 此前 paceMode/challengeLevelCap 只在 learner 当前页可见，历史会话无法回看「这节课系统是怎么控的」。
    if (learnerSnapshot?.learningControlState) {
      (persistedWrapup as Record<string, unknown>).controlStateSnapshot = learnerSnapshot.learningControlState;
    }
    const learnerReplanProjection = learnerProjectionService.toReplanProjection(learnerSnapshot);
    const currentPath = learnerSnapshot.knowledgeMemory.currentPath;
    const currentStageNumber = currentPath?.currentPosition.stageNumber || 1;
    const nextMilestone = currentPath?.milestoneProgress.find((item) => item.stageNumber === currentStageNumber + 1) || null;
    // 延伸学一期（#124）：只观测，不产生路径调整建议——延伸课不是任务完成课，
    // 其信号也不该在样本积累前推动重排（2026-10-19 拍板「先不进入，先观测」）。
    // 复习课同理（2026-10-21）：看板是跨路径到期点，建议却会挂到借用的那条路径上，对象错配。
    const thresholdAdvisory = !shouldBuildReplanAdvisory(session.mode)
      ? NO_ADVISORY
      : replanAdvisoryService.build({
      wrapup: persistedWrapup,
      learnerReplanProjection,
      // 点名收窄（2026-11-03 真人走查根因修复）：投影里的卡点来自**全学习者**，不按路径切，
      // 会把别的路径的概念点名到这节课的评估页上；这里把本条路径的概念名交给建议层收窄。
      pathConceptNames: await loadPathConceptNames(session.learningPathId),
      // 课堂契约回流（2026-11-19）：未达成 KC / 终检未过直接进入结课建议，
      // 与下一阶段设计消费同一份 lessonReport。
      lessonReport: (sessionArtifacts.lessonReport as LessonReport | undefined) || null,
      nextMilestone: nextMilestone ? {
        milestoneId: nextMilestone.milestoneId,
        title: nextMilestone.title,
        goal: nextMilestone.goal,
        totalTasks: nextMilestone.totalTasks,
        // #58：建议所指的阶段随建议落库，确认执行时不再靠「当前活动阶段」兜底
        stageNumber: nextMilestone.stageNumber,
      } : null,
    });
    // 归因层（阈值召回 + LLM 归因）：只在建议已成立时补"为什么"，失败/超时保留阈值版。
    // 硬边界（2026-10-02 完课死锁修复）：归因 LLM 此前内联阻塞在 wrapup 落库之前，且流式请求
    // 在调用方断开（用户刷新/关页）后可能永不 settle（CALLER_ABORTED 只记日志、await 悬空），
    // 整条收束随之冻结——op 卡 processing、租约过期、会话卡 finalizing、wrapup 永不落库
    // （实测样本 traceId 1790901531990-zbr7hrfnc）。因此这里给归因加 90s 硬超时 + 兜底捕获，
    // 超时/失败一律降级为阈值版建议，绝不让"为什么"阻塞"是什么"的落库。
    let advisory = thresholdAdvisory;
    if (thresholdAdvisory.shouldSuggest) {
      const attributeWithScope = () => runWithTeachingSession(session.id, () => replanAttributionService.attribute({
        // 召回与动作**同源**（都来自最终 advisory）：此前取信号层 signal，与 allowedRecommendations
        // 属两套阈值，会导致"允许的动作没有对应原因码"（§3.19 P1⑦）
        recall: toAttributionRecall(thresholdAdvisory),
        allowedRecommendations: thresholdAdvisory.ui.options
          .map((option) => option.key)
          .filter((key) => ['keep', 'reinforce', 'slow_down', 'resequence', 'accelerate'].includes(key)),
        evidence: buildReplanAttributionEvidence({
          wrapup: persistedWrapup,
          learnerReplanProjection,
          nextMilestoneTitle: nextMilestone?.title ?? null,
        }),
        pathContext: {
          milestoneTitle: learnerReplanProjection?.path?.currentPosition?.milestoneTitle ?? null,
          stageNumber: currentStageNumber,
        },
      }));
      const attribution = await Promise.race([
        attributeWithScope(),
        new Promise<null>((resolve) => {
          const timer = setTimeout(() => resolve(null), REPLAN_ATTRIBUTION_TIMEOUT_MS);
          if (typeof timer === 'object' && timer && 'unref' in timer) timer.unref();
        }),
      ]).catch((error) => {
        logger.warn('[AITeaching] 归因失败（best-effort，保留阈值版建议）', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      });
      advisory = attribution
        ? replanAdvisoryService.applyAttribution(thresholdAdvisory, attribution)
        : thresholdAdvisory;
      if (advisory.attribution?.claim && isCalibratableDirection(advisory.recommendation) && !abnormalClosure) {
        // 可证伪断言单独成列（insightType=replan_attribution），不与状态评审的可靠性混算
        await insightCalibrationService.recordInsights(session.userId, session.learningPathId || null, [{
          claim: advisory.attribution.claim,
          insightType: 'replan_attribution',
          conceptKeys: [
            ...(learnerReplanProjection?.mastery?.fragileConcepts ?? []).slice(0, 2),
            ...(learnerReplanProjection?.mastery?.strugglingConcepts ?? []).slice(0, 2),
          ],
          predictedAt: new Date().toISOString(),
        }]).catch(() => []);
      }
    }
    const finalWrapup = {
      ...persistedWrapup,
      learner: {
        recentTrend: learnerSnapshot.dynamicState.recentTrend,
        fatigueRisk: learnerSnapshot.dynamicState.fatigueRisk,
        recommendedPacing: learnerSnapshot.dynamicState.recommendedPacing,
      },
    };
    const lessonEvent = createDomainEvent({
      id: `evt_lesson_completed_${session.id}`,
      type: 'lesson:completed',
      aggregateType: 'lesson',
      aggregateId: session.id,
      // 非正常终态：事件**不带 userId**——LearnerEvidenceProjector / LessonKnowledgeEnrichmentConsumer
      // / 画像快照刷新都会在 `!event.userId` 处早退，于是 learner_evidence 与投影零写入；
      // 这条 outbox 行只作审计留痕（R2 §3-a3 追问二 泄漏①②）。
      userId: abnormalClosure ? null : session.userId,
      source: AI_TEACHING_AGENT_ID,
      data: {
        lessonId: session.id,
        sessionId: session.id,
        taskId: session.taskId,
        pathId: session.learningPathId,
        milestoneId: session.milestoneId,
        duration: durationMinutes,
        // 断链修复 P0-5：任务的可迁移目标（task.transferable 派生），供课后知识增强
        // （profile-lesson-enrich）判断"迁移意图是否达成"，闭环 transferGoal 信号
        transferGoal: context?.cognitiveFrame?.transferGoal || null,
        performance: evaluationResult ? persistedEvaluation : null,
        knowledgeState: session.knowledgeState,
        // 课堂契约报告（2026-11-19）：主线覆盖/独立证据/支线/停车区随事件下行，
        // 供课后增强/路径重排消费「未达成 KC 与停车问题」，不再只存在于会话内部。
        lessonReport: sessionArtifacts.lessonReport || null,
        // 只带 role/content：下游唯一消费者是 profile-lesson-enrich，其输入类型
        // （skills/profile-lesson-enrich/index.ts:66）只有这两键；曾额外带 analysis，
        // 抽取后无人读取，只是把每回合的判读块重复塞进事件的持久化载荷（#200 清理）。
        visibleDialogueContext: session.messages.slice(-16).map((message: TeachingSessionMessage) => ({
          role: message.role,
          content: message.content,
        })),
        classroomEventHistory,
        wrapup: finalWrapup,
        advisory
      }
    });


    // 误解结算（G-R-R 三态补全，2026-09-26；2026-12-26 补本课掌握与独立证据概念）：
    // 本课已展示掌握（wrapup mastered + 未被负证据推翻的独立证据 KC + 画像稳定掌握）的活跃误解 → addressed。
    // 非正常终态：误解台账属正式轨（R2 §3-a3 追问二 泄漏⑤），弃跑课不结算。
    const downgradedKeySet = new Set(wrapupNegativeDowngraded.map((name) => name.trim().toLowerCase()));
    const lessonReportSnapshot = sessionArtifacts.lessonReport as LessonReport | undefined;
    const lessonIndependentMastered = (lessonReportSnapshot?.independentKcs ?? [])
      .filter((name) => !downgradedKeySet.has(String(name || '').trim().toLowerCase()));
    const wrapupMastered = (wrapupResult.summary?.knowledgeItems ?? [])
      .filter((item) => item?.status === 'mastered' && typeof item.name === 'string' && item.name.trim())
      .map((item) => item.name.trim());
    const masteredConcepts: string[] = [...new Set([
      ...(learnerReplanProjection?.mastery?.stableConcepts ?? []),
      ...wrapupMastered,
      ...lessonIndependentMastered,
    ])];
    if (masteredConcepts.length > 0 && !abnormalClosure) {
      void markMisconceptionsAddressed(session.userId, masteredConcepts, { source: 'lesson:mastery' });
    }

    // 休眠信号（疲劳→干预闭环第一刀，2026-09-26）：结算「开课时距上次活跃」的档位——
    // 非 active 写证据、cooling/dormant 发站内轻提醒（详见 churn-evidence.service）；fail-open
    // 非正常终态：写证据/发提醒都在正式轨之外，弃跑课不结算。
    if (!abnormalClosure) {
      void recordChurnRiskAtFinalize({
        userId: session.userId,
        sessionId: session.id,
        sessionStartAt: session.startTime,
      });
    }

    // H1 失败留痕：收尾时仍挂起的检查点＝「被聊天绕过」的未作答收场（下面的 mergeFinalTeachingState
    // 会静默清掉 pending）。在只读态先捕获，收尾成功后再写证据（幂等键防收尾重试重复计数）。
    const pendingCheckpointAtClose = getPendingCheckpoint(session.teachingState);

    try {
      await leaseGuard.assertOwned();
      await teachingSessionRepository.completeWithEvent(sessionId, operationId, leaseOwner, {
        messages: session.messages,
        knowledgeState: session.knowledgeState,
        teachingState: mergeFinalTeachingState(session.teachingState, finalState, sessionArtifacts),
        // 非正常终态：**不落正式 wrapup**（保持 NULL）——幽灵课若带 wrapup，三个正式消费者会把它
        // 当有效收束读：achievement.service.ts:257-263（连课 streak 计入）、
        // TeachingContextBuilder.ts:741-745/795-803（把弃跑课当「上一课 recap / 同任务历史」注入下节）、
        // path-mutation-safety.ts:331-336（PATH_MUTATION_HAS_COMPLETED_TEACHING_EVIDENCE 拦截重排）。
        // 审计留痕走 lessonEvent（userId=null，无消费者读取），汇总不丢。
        wrapup: abnormalClosure ? null : finalWrapup,
        advisory: advisory as unknown as Record<string, unknown>,
        duration: durationMinutes
      }, lessonEvent, metricCommit ? {
        userId: metricCommit.userId,
        expectedRevision: metricCommit.expectedRevision,
        sourceKey: metricCommit.sourceKey,
        data: metricCommit.data,
      } : null);
    } catch (error) {
      if (
        error instanceof TeachingSessionConflictError
        && error.code === 'TEACHING_LEARNING_STATE_STALE'
        && attempt < 4
      ) {
        continue;
      }
      throw error;
    }

    // 非正常终态：session_load 也是 learning_metrics 正式轨，弃跑课不写。
    // 2026-10-22 审计 P2：放到 completeWithEvent 成功之后——此前先写指标再收束，
    // 事务失败会留下「未完结课已有正式轨读数」。
    if (!abnormalClosure) {
      await commitSessionLoadMetric(session).catch((error) => {
        logger.warn('[AITeaching] session_load 指标写入失败（不影响收束）', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }

    // H1 失败留痕：收尾成功且检查点仍未作答 → 落一条 checkpoint:attempt（unresolved）。只留痕、不改写。
    // 非正常终态：该留痕写 learner_evidence，弃跑课不写。
    if (pendingCheckpointAtClose && !abnormalClosure) {
      await recordCheckpointAttemptEvidence(session, pendingCheckpointAtClose, { outcome: 'unresolved' });
    }

    // 非正常终态：到此为止——aux 课后刷新链（快照/状态评审/概念归并/备课）会写正式轨读数，跳过。
    // 返回值也保持 wrapup=null，与落库语义一致（调用方按 status 判定收束完成，不依赖 wrapup）。
    if (abnormalClosure) {
      // 2026-11-23 P0-2：弃课不写学习指标（数据卫生），但必须留一条**控制面**信号——
      // 否则"崩着走"的学习者下一节课仍会按 steady/push 加码。只认主动弃课；
      // 路径调整前的「一键清场」也复用 learner-abandoned，但 operationId 前缀是 abandon:，
      // 属管理员动作而非学习者情绪，必须排除，避免误锁 recover。
      const administrativeClearance = typeof operationId === 'string' && operationId.startsWith('abandon:');
      if (endReason === 'learner-abandoned' && !administrativeClearance) {
        await recordDistressAbandonEvidence({
          userId: session.userId,
          sessionId: session.id,
          pathId: session.learningPathId,
          taskId: session.taskId,
          endReason,
          occurredAt: closureEndedAt,
        });
      }
      return {
        status: 'completed',
        operationId,
        wrapup: undefined,
        advisory,
        revision: session.revision + 1,
      };
    }

    // 课后刷新统一包进「当前教学会话」作用域：这些 aux skill 的 LLM 调用据此可归到本节
    // （此前不传 sessionId，成本落在 agent_call_logs 的"(无会话)"栏——审计 §5.2 P2 尾巴）
    runWithTeachingSession(session.id, () => dashboardGuidanceSnapshotService.refreshInBackground(session.userId, 'lesson-wrapup'));
    // P2 首切片（2026-12-20）：收束后先尝试产 quote 锚定的 transfer:evidence（同源 lesson 上下文/带 id 消息），
    // 再刷新状态评审，让 evidence-v2 的 review digest 能读到本次行。
    // 只在 EVIDENCE_V2 命中的 tutor 课触发；writer 幂等、超时/解析失败 fail-open（0 行）；
    // 不 await 收束返回，不改变 met/收束/任务完成；judge 失败也不回落 dialogueEvidence/ktEstimate。
    runWithTeachingSession(session.id, () => {
      // 课后 judge 是 fire-and-forget：必须脱离这次 /end 请求的 abortSignal，否则 HTTP 返回即
      // CALLER_ABORTED（2026-12-20 真实 ACWR 开课实测：judge 在 10:26:03 被取消）。只清掉请求级
      // 信号/流式意向，保留 userId/sessionId/traceId 等追溯；judge 仍有自己的 20s 预算。
      const detachedRequestContext = { ...getRequestContext(), abortSignal: undefined, streamRequest: undefined };
      void runWithContext(detachedRequestContext, async () => {
        let sessionMessagesWithIds: Awaited<ReturnType<typeof loadTeachingMessagesWithIds>> | null = null;
        try {
          if (session.mode === 'tutor' && (evidenceV2 || process.env.KC_EMERGENT_CANDIDATES !== '0')) {
            sessionMessagesWithIds = await loadTeachingMessagesWithIds(session.id);
          }
          if (evidenceV2 && session.mode === 'tutor' && session.learningPathId && session.taskId) {
            const evidenceOutcome = await emitTransferEvidenceForSession({
              session: {
                id: session.id,
                userId: session.userId,
                learningPathId: session.learningPathId,
                taskId: session.taskId,
                mode: session.mode,
              },
              context,
              messages: sessionMessagesWithIds ?? [],
              enabled: evidenceV2,
              // P2 双 judge 影子：默认随 evidence-v2 开启（可用 TRANSFER_EVIDENCE_SHADOW=0 关闭）；
              // B 用网关已登记模型（默认 agnes-2.5-flash，可用 TRANSFER_EVIDENCE_SHADOW_MODEL 覆盖）。
              shadow: process.env.TRANSFER_EVIDENCE_SHADOW !== '0',
              shadowModel: process.env.TRANSFER_EVIDENCE_SHADOW_MODEL || undefined,
            });
            if (evidenceOutcome.written > 0) {
              logger.info('[transfer-evidence] 收束后写入 transfer:evidence（pilot）', {
                sessionId: session.id,
                written: evidenceOutcome.written,
                active: evidenceOutcome.active,
                needsReview: evidenceOutcome.needsReview,
                skipped: evidenceOutcome.skipped,
                capped: evidenceOutcome.capped,
                exposed: evidenceOutcome.exposed,
                ...(evidenceOutcome.shadow ? { shadow: evidenceOutcome.shadow } : {}),
              });
            }
          }
        } catch (error) {
          logger.warn('[transfer-evidence] 收束后取证失败（fail-open，不影响收束）', {
            sessionId: session.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        // 涌现知识点候选（P0，2026-12-20）：只写 kc:emergent-candidate 候选账本，不改本课 coreKcs/gate；
        // 与 evidence writer 同一条 detached 链，失败只告警。
        try {
          if (session.mode === 'tutor' && session.learningPathId && session.taskId && process.env.KC_EMERGENT_CANDIDATES !== '0') {
            const candidateMessages = sessionMessagesWithIds ?? await loadTeachingMessagesWithIds(session.id);
            const candidateOutcome = await captureEmergentKcCandidatesForSession({
              session: {
                id: session.id,
                userId: session.userId,
                learningPathId: session.learningPathId,
                taskId: session.taskId,
                mode: session.mode,
              },
              context,
              lessonContract: sessionArtifacts.lessonContract,
              knowledgeState: session.knowledgeState,
              wrapup: finalWrapup,
              parkingLot: sessionArtifacts.lessonReport?.parkingLot,
              messages: candidateMessages,
            });
            if (candidateOutcome.extractionMethod !== 'unavailable') {
              logger.info('[emergent-kc] 课后候选语义判决（只读候选层，不影响课堂 gate）', {
                sessionId: session.id,
                candidates: candidateOutcome.candidates,
                written: candidateOutcome.written,
                sources: candidateOutcome.sources,
                extractionMethod: candidateOutcome.extractionMethod,
                model: candidateOutcome.model,
                extractionRunId: candidateOutcome.extractionRunId,
                extractionStatus: candidateOutcome.extractionStatus,
                rawCandidateCount: candidateOutcome.rawCandidateCount,
                droppedCandidateCount: candidateOutcome.droppedCandidateCount,
                dropReasons: candidateOutcome.dropReasons,
              });
            }
          }
        } catch (error) {
          logger.warn('[emergent-kc] 收束后候选抽取失败（fail-open，不影响收束）', {
            sessionId: session.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        await learnerStateReviewService.refreshInBackground(session.userId, session.learningPathId);
      });
    });
    // 概念身份归并（记忆层维护 · 默认观察模式）：课后顺带看一眼是否有同义重复知识点
    runWithTeachingSession(session.id, () => conceptConsolidatorService.refreshInBackground(session.userId));
    // 概念负担档位预热：把 LLM 判定挪出开课关键路径（下节课直接命中缓存）
    runWithTeachingSession(session.id, () => conceptLoadService.warmInBackground(session.userId));
    // 记忆引擎 M2：课后按知识看板状态确定性回写内化强度（best-effort，失败不阻断课堂完成）
    const calibrationBias = learnerSnapshot?.profile?.cognitive?.selfAssessmentAccuracy ?? 'accurate';
    memoryTraceService.recordSessionOutcome(
      session.userId,
      session.knowledgeState,
      'derived',
      calibrationBias,
      // 记忆条目的来源路径：用于温故解释"这是你在《X》里学过的"，以及按路径看待办
      session.learningPathId ?? null,
      // B2 证据补齐（收尾批 C6）：session:outcome 证据挂会话，测量面可追溯直写来源
      sessionId,
    ).catch((error) => {
      logger.warn('[AITeaching] 记忆痕迹回写失败', {
        sessionId,
        userId: session.userId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    // 延迟保持探针（2026-11-19）：课后 24–72h 对已有独立证据的核心 KC 排单点提取题。
    // 只对正课排期：复习课/延伸课不产生新的保持窗口（否则复习本身会再排一轮探针）。
    // best-effort 且不阻塞收束；排期只读本节契约/看板，不依赖上面的记忆回写完成。
    if (session.mode !== 'review' && session.mode !== 'extension') {
      void enqueueRetentionProbeScheduleJob({
        userId: session.userId,
        sessionId,
        pathId: session.learningPathId ?? null,
        taskId: session.taskId ?? null,
        subject: session.subject,
        topic: session.topic,
        taskTitle: context?.taskTitle || session.topic,
        lessonReport: sessionArtifacts.lessonReport || null,
        knowledgeState: session.knowledgeState,
        // 背景任务不继承模拟时钟 ALS：在收束请求内先取时刻，避免把窗口算到墙钟上
        lessonAt: now(),
      }).catch((error) => {
        logger.warn('[AITeaching] 保持探针排期入队失败（fail-open）', {
          sessionId,
          userId: session.userId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    // n+1 备课·资料腿（活的 path 批次 C）：下一任务引用的联网来源定向补采入库。
    // 认知腿（概念负荷预热/快照刷新/insights）已由上方 refreshInBackground 链承担，不重复触发。
    // 迁移前是裸调用（无 tracker/drain，重启即丢）；现在随 payload 落库，由课后跟进泳道执行。
    void enqueueLessonPrepNextLessonJob({
      userId: session.userId,
      pathId: session.learningPathId ?? undefined,
      completedTaskId: session.taskId ?? undefined,
      sessionId,
    }).catch((error) => {
      logger.warn('[AITeaching] n+1 备课入队失败（fail-open）', {
        sessionId,
        userId: session.userId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    // 多故事续章（2026-10-11 人物立体化接线）：本节真课完课 → 为当前故事生成下一章；best-effort：
    // 动态 import 避环依赖，非虚拟学习者/无可靠 wrapup 由钩子内部静默跳过（story-chapter.service）。
    // M-18：续章是课后跟进语义，迁入 durability 队列的独立泳道（followup worker）——
    // 不再继承请求 abortSignal（acp-context 把 res('close') 接到 abort，HTTP 响应一结束还在跑的
    // scenario-designer LLM 调用就被连带取消），重启后 pending 行可继续恢复。
    // P1-9：ENABLE_VIRTUAL_LAB=false 时 virtual-lab 域整体不可用，连入队都不做——
    // 否则每节真课都会写一行永远不会执行的 story-chapter（关闭态下也不该产生 VL 域数据）。
    if (isVirtualLabEnabled()) {
      const wrapupReliable = finalWrapup.summarySource === 'model';
      void enqueueStoryChapterJob({
        userId: session.userId,
        learningPathId: session.learningPathId ?? null,
        wrapupReliable,
        sessionId,
      }).catch((error) => {
        logger.warn('[AITeaching] 故事续章入队失败（fail-open）', {
          sessionId,
          userId: session.userId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    return {
      status: 'completed',
      operationId,
      wrapup: finalWrapup,
      advisory,
      revision: session.revision + 1,
    };
  }

  throw new TeachingSessionConflictError('学习状态持续变化，请稍后重试', 'TEACHING_LEARNING_STATE_STALE');
  } catch (error) {
    const info = classifyFinalizationError(error);
    try {
      await teachingSessionRepository.failFinalization(
        sessionId,
        operationId,
        leaseOwner,
        'end_only',
        info.code === 'FINALIZATION_PERSISTENCE_FAILED' ? 'SESSION_FINALIZATION_FAILED' : info.code,
        info.retryable
      );
    } catch (markError) {
      logger.error('[AITeaching] 课堂结束失败状态持久化失败', {
        sessionId,
        operationId,
        error: markError instanceof Error ? markError.message : String(markError)
      });
    }
    throw error;
  } finally {
    await leaseGuard.stop();
  }
}

// 2026-11-21 抽出到独立模块 retention-hints.ts（TeachingContextBuilder 的预测硬证据注入也要用，
// 直接放本文件会与 context builder 形成 import 环）；此处 re-export 保持既有导入路径兼容。
