import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import aiTeachingCoordinator from '../services/ai-teaching/AITeachingCoordinator';
import learningStateService from '../services/learning/learning-state.service';
import { authMiddleware } from '../middleware/auth.middleware';
import { logger } from '../utils/logger';
import learningService from '../services/learning/learning.service';
import {
  isTeachingSessionConflictError,
  teachingSessionRepository
} from '../services/ai-teaching/TeachingSessionRepository';
import { sessionFinalizationService } from '../services/ai-teaching/SessionFinalizationService';
import { startWrapupRegeneration } from '../services/ai-teaching/teaching-wrapup-regen';
import { projectActiveSession } from '../services/ai-teaching/session-activity';
import { listSessionEvents, recordSessionEvent, type SessionEventKind } from '../services/ai-teaching/session-events.service';
import { buildTurnAnalysisView } from '../services/ai-teaching/teaching-session-views';
import { studentVisibleBoard } from '../services/ai-teaching/board-state';
import { stripCheckpointAnswerKeys } from '../services/ai-teaching/teaching-checkpoint';
import { reviewPlanService } from '../services/memory/review-plan.service';
import { learnerExitService } from '../services/learner/LearnerExitService';
import { retentionProbeService } from '../services/learner/retention-probe.service';
import { loadEvidenceTruthTable } from '../services/learner/evidence-truth-table';
import { listAnswerExposureLogs } from '../services/ai-teaching/transfer-evidence';
import {
  acceptLearnerEmergentCandidates,
  listLearnerAdoptableCandidates,
} from '../services/learner/learner-emergent-candidate-adoption.service';
import { PromptStreamEvent, setRequestContext, getRequestContext } from '../gateway/api-gateway/context';
import type { InteractionMetaRecord } from '../services/ai-teaching/TeachingContextBuilder';
import {
  completeTeachingOperation,
  failTeachingOperation,
  reserveTeachingOperation,
  teachingOperationRequestHash,
} from '../services/ai-teaching/TeachingMessageIdempotencyService';
import { dashboardGuidanceSnapshotService } from '../services/learner/DashboardGuidanceSnapshotService';
import {
  ADVISORY_RESPONSE_ACTIONS,
  type AdvisoryResponseAction,
} from '../services/ai-teaching/ReplanAdvisoryService';

import {
  TEACHING_MESSAGE_MAX_CHARS,
  teachingMessagesUserLimiter,
  requireExpectedRevision,
  sanitizeInteractionMeta,
  sanitizeLearnerImages,
  requireIdempotencyKey,
  resolveIdempotentReservation,
  settleIdempotentOperation,
  sendTeachingError,
  recordTurnFailed,
  sendUnauthorized,
  sendValidationError,
  safeParseJson,
  buildMessageResultData,
  handleStreamingSession,
} from './ai-teaching.routes.helpers';
import { validateBody } from '../core/validation';
import { AppError } from '../core/app-error';

/** 延迟保持探针作答：answer 必填且为字符串（空串由 handler 判定，文案一致）。 */
const retentionAnswerBodySchema = z.object({
  answer: z.string({
    error: (iss) => (iss.input === undefined ? '缺少 answer' : '缺少 answer')
  })
}).passthrough();

/** A10：学习者显式采纳课堂补充发现（pathId + ≤20 个 candidateId；归属/存在性仍由 service 校验）。 */
const learnerAcceptEmergentCandidatesBodySchema = z.object({
  pathId: z.string().trim().min(1),
  candidateIds: z.array(z.string().trim().min(1)).min(1).max(20),
}).passthrough();

/** 开始复习课：taskId 必填且为字符串（归属/任务状态校验仍在 handler/service）。 */
const reviewSessionBodySchema = z.object({
  taskId: z.string({
    error: (iss) => (iss.input === undefined ? '缺少 taskId' : '缺少 taskId')
  })
}).passthrough();

/** 伴学消息：message 必填且为字符串；纯空白判定仍在 handler（400 文案一致）。 */
const peerMessageBodySchema = z.object({
  message: z.string({
    error: (iss) => (iss.input === undefined ? '缺少消息内容' : '缺少消息内容')
  })
}).passthrough();

export function registerAiTeachingReviewRoutes(router: Router): void {
router.get('/review/plan', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const plan = await reviewPlanService.buildReviewPlan(userId);
    res.json({ success: true, data: plan });
  } catch (error) {
    logger.error('[review] 课内温故计划生成失败:', error);
    return sendTeachingError(res, error, '获取温故计划失败');
  }
});

/**
 * 到期复习清单（复习闭环 · learn agent 出口）
 * GET /api/ai-teaching/review/due
 */
router.get('/review/due', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const due = await learnerExitService.getDueReview(userId, 20);
    res.json({
      success: true,
      data: {
        items: due.map((item) => ({
          conceptKey: item.conceptKey,
          label: item.label || item.conceptKey,
          retention: item.retention,
          reason: item.reason,
          masteryScore: item.masteryScore,
          estimatedMinutes: Math.max(5, Math.round(item.retention * 20)),
        })),
      },
    });
  } catch (error) {
    logger.error('[review] 到期复习清单获取失败:', error);
    return sendTeachingError(res, error, '获取复习清单失败');
  }
});

/**
 * 延迟保持探针：到期清单（课后 24–72h）
 * GET /api/ai-teaching/retention/probes/due
 * 只下发题面与选项，答案键永远留在服务端。
 */
router.get('/retention/probes/due', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const items = await retentionProbeService.listDue(userId, { limit: 3 });
    res.json({ success: true, data: { items } });
  } catch (error) {
    logger.error('[retention-probe] 到期探针获取失败:', error);
    return sendTeachingError(res, error, '获取延迟保持探针失败');
  }
});

/**
 * 延迟保持探针：作答
 * POST /api/ai-teaching/retention/probes/:probeId/answer  body: { answer }
 */
router.post('/retention/probes/:probeId/answer', validateBody(retentionAnswerBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const probeId = typeof req.params?.probeId === 'string' ? req.params.probeId.trim() : '';
    const answer = typeof req.body?.answer === 'string' ? req.body.answer : '';
    if (!probeId) return sendValidationError(res, '缺少 probeId');
    if (!answer.trim()) return sendValidationError(res, '缺少 answer');
    const result = await retentionProbeService.answer(userId, probeId, answer);
    res.json({
      success: true,
      data: {
        probeId: result.probe.id,
        conceptKey: result.probe.conceptKey,
        label: result.probe.label,
        passed: result.passed,
        judgedBy: result.judgedBy,
        detail: result.detail,
        downgraded: result.downgraded,
        attempts: result.probe.attempts,
      },
    });
  } catch (error) {
    const errorMessage = (error as { message?: unknown } | null | undefined)?.message;
    const code = typeof errorMessage === 'string' ? errorMessage : '';
    if (code === 'RETENTION_PROBE_NOT_FOUND') {
      return next(new AppError('探针不存在', { status: 404, code }));
    }
    if (code === 'RETENTION_PROBE_NOT_PENDING' || code === 'RETENTION_PROBE_EXPIRED' || code === 'RETENTION_PROBE_NOT_DUE') {
      return next(new AppError(
        code === 'RETENTION_PROBE_EXPIRED'
          ? '探针已过 72 小时窗口'
          : code === 'RETENTION_PROBE_NOT_DUE' ? '探针还未到 24 小时窗口' : '探针已作答',
        { status: 409, code },
      ));
    }
    if (code === 'RETENTION_PROBE_QUESTION_NOT_READY' || code === 'RETENTION_PROBE_NOT_JUDGEABLE') {
      return next(new AppError('探针题目尚未就绪，请稍后重试', { status: 503, code, expose: true }));
    }
    logger.error('[retention-probe] 作答失败:', error);
    return sendTeachingError(res, error, '提交延迟保持探针失败');
  }
});

/**
 * 开始复习课（复习闭环 · mode=review 会话，knowledgeState 注入到期复习点）
 * POST /api/ai-teaching/review/sessions  body: { taskId }
 */
router.post('/review/sessions', validateBody(reviewSessionBodySchema), async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const taskId = req.body?.taskId;
    if (!taskId || typeof taskId !== 'string') {
      return sendValidationError(res, '缺少 taskId');
    }
    await learningService.assertTaskReadyForLearning(taskId, userId);
    const session = await aiTeachingCoordinator.startSession({ userId, taskId, mode: 'review' });
    res.json({
      success: true,
      data: {
        sessionId: session.sessionId,
        subject: session.subject,
        topic: session.topic,
        startTime: session.startTime,
        welcomeMessage: session.welcomeMessage,
        opening: session.opening,
        mode: session.mode,
        revision: session.revision,
        knowledgePoints: session.knowledgePoints,
        scene: session.scene,
      },
    });
  } catch (error) {
    logger.error('[review] 复习课创建失败:', error);
    return sendTeachingError(res, error, '创建复习课失败');
  }
});

/**
 * 开始延伸课（延伸学一期 · mode=extension，#124）
 * POST /api/ai-teaching/tasks/:taskId/extension-session
 *
 * 语义（2026-10-19 拍板）：基于**已完成**的本课做额外学习——
 * - 只允许在任务完成过一节常规课堂后开（复习课/延伸课不算「本课」）；
 * - 不结算任务：finalize 仅允许 end_only（complete_task 会被 409 拒绝）；
 * - 学到的新概念照常进记忆/画像与负载指标，wrapup 内留 extensionObservability；
 * - 一期只观测：不产生路径调整建议（与后续路径的比对待观测样本积累后另开）。
 */
router.post('/tasks/:taskId/extension-session', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const { taskId } = req.params;
    let completedLessons = await teachingSessionRepository.countCompletedLessonSessions(userId, taskId);
    if (completedLessons === 0) {
      // 跨任务回退（修复批 17-②）：当前任务尚无完成课但同路径已有完成课时放行——延伸意图
      // 指向前序任务案例是合法延伸（u17 EXTENSION_STATE_CONFLICT 实证）。计数失败按严格
      // 规则拒绝（fail-closed），不 500。
      try {
        completedLessons = await teachingSessionRepository.countCompletedLessonSessionsOnPath(userId, taskId);
      } catch (pathCountError) {
        logger.warn('[ai-teaching] 延伸回退计数失败，按本任务严格规则拒绝', {
          taskId,
          error: pathCountError instanceof Error ? pathCountError.message : String(pathCountError),
        });
        completedLessons = 0;
      }
    }
    if (completedLessons === 0) {
      return sendValidationError(res, '该任务还没有完成过课堂，先完成本课再来延伸学习');
    }
    // 路径可能已因最后一个任务完成而变为 completed —— 延伸学据此放行（归属/阶段锁仍校验）
    await learningService.assertTaskReadyForLearning(taskId, userId, { allowCompletedPath: true });
    const session = await aiTeachingCoordinator.startSession({ userId, taskId, mode: 'extension' });
    res.json({
      success: true,
      data: {
        sessionId: session.sessionId,
        subject: session.subject,
        topic: session.topic,
        startTime: session.startTime,
        welcomeMessage: session.welcomeMessage,
        opening: session.opening,
        mode: 'extension',
        revision: session.revision,
        knowledgePoints: session.knowledgePoints,
        scene: session.scene,
      },
    });
  } catch (error) {
    logger.error('[extension] 延伸课创建失败:', error);
    return sendTeachingError(res, error, '创建延伸课失败');
  }
});

}

export function registerAiTeachingQueryRoutes(router: Router): void {
  /**
   * 证据派生真值表（只读投影，advisory）：GET /api/ai-teaching/evidence-truth-table?pathId=&sessionId=
   * 只读 learner_evidence(transfer:evidence) + 路径 taskKcLinks/truthCard 状态；不读 lessonReport、
   * 不写任何账、不参与 met 硬门（met 仍为 advisory）。
   */
  router.get('/evidence-truth-table', async (req: Request, res: Response) => {
    try {
      const userId = req.user?.userId;
      if (!userId) return sendUnauthorized(res);
      const pathId = typeof req.query.pathId === 'string' ? req.query.pathId.trim() : '';
      const rawSession = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
      if (!pathId) sendValidationError(res, '缺少 pathId');
      const loaded = await loadEvidenceTruthTable({ userId, pathId, sessionId: rawSession || null });
      if (!loaded) throw new AppError('学习路径或课堂不存在', { status: 404, code: 'EVIDENCE_TRUTH_TABLE_NOT_FOUND', expose: true });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, data: { ...loaded.table, pathTitle: loaded.pathTitle } });
    } catch (error) {
      logger.error('读取证据真值表失败:', error);
      return sendTeachingError(res, error, '读取证据真值表失败');
    }
  });

  /**
   * C7 答案暴露日志只读查询（独立 answer_exposure_log；仅元数据/hash/diagnostics，不含学习者原文）。
   * 归属由 service 的 userId where 强制；pathId/sessionId 仅过滤。limit 默认 50，夹在 1..200。
   */
  router.get('/answer-exposure-logs', async (req: Request, res: Response) => {
    try {
      const userId = req.user?.userId;
      if (!userId) return sendUnauthorized(res);
      const pathId = typeof req.query.pathId === 'string' ? req.query.pathId.trim() : '';
      const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
      const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
      const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 50;
      const items = await listAnswerExposureLogs({ userId, pathId: pathId || null, sessionId: sessionId || null, limit });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, data: { items, count: items.length } });
    } catch (error) {
      logger.error('读取答案暴露日志失败:', error);
      return sendTeachingError(res, error, '读取答案暴露日志失败');
    }
  });

  /**
   * A10（学习者决定版）：课后/路径调整可展示的课堂补充发现。
   * 只返回当前用户/路径候选；未审校/待学习者确认/已由学习者采纳；拒绝/暂缓不展示。
   */
  router.get('/emergent-candidates/adoptable', async (req: Request, res: Response) => {
    try {
      const userId = req.user?.userId;
      if (!userId) return sendUnauthorized(res);
      const pathId = typeof req.query.pathId === 'string' ? req.query.pathId.trim() : '';
      if (!pathId) return sendValidationError(res, '缺少 pathId');
      const items = await listLearnerAdoptableCandidates(userId, pathId);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, data: { items, count: items.length } });
    } catch (error) {
      logger.error('读取可采纳课堂补充发现失败:', error);
      return sendTeachingError(res, error, '读取课堂补充发现失败');
    }
  });

  /**
   * A10（学习者决定版）：学习者显式采纳候选（reviewerId=登录用户、reviewerRole='learner'）。
   * 采纳后下一次路径调整/replan 自动把这些候选带进 kcMapper；不改当前课快照。
   */
  router.post('/emergent-candidates/learner-accept', validateBody(learnerAcceptEmergentCandidatesBodySchema), async (req: Request, res: Response) => {
    try {
      const userId = req.user?.userId;
      if (!userId) return sendUnauthorized(res);
      const pathId = typeof req.body?.pathId === 'string' ? req.body.pathId.trim() : '';
      const rawIds = Array.isArray(req.body?.candidateIds) ? req.body.candidateIds : [];
      const candidateIds = rawIds.map((id: unknown) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean);
      if (!pathId) return sendValidationError(res, '缺少 pathId');
      if (candidateIds.length === 0) return sendValidationError(res, '缺少 candidateIds');
      if (candidateIds.length > 20) return sendValidationError(res, 'candidateIds 过多');
      const result = await acceptLearnerEmergentCandidates({ userId, pathId, candidateIds });
      return res.json({ success: true, data: result });
    } catch (error) {
      logger.error('学习者采纳课堂补充发现失败:', error);
      return sendTeachingError(res, error, '采纳课堂补充发现失败');
    }
  });
router.post('/sessions/:sessionId/wrapup/regenerate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendUnauthorized(res);

    const { sessionId } = req.params;
    await teachingSessionRepository.assertOwnership(sessionId, userId);

    const result = await startWrapupRegeneration(sessionId, { adminId: null, adminName: `learner:${userId}` });
    if (result.error) {
      return next(new AppError(result.error, { status: 409 }));
    }
    return res.json({ success: true, data: result });
  } catch (error) {
    logger.error('触发 wrapup 重生成失败:', error);
    return sendTeachingError(res, error, '触发总结重生成失败');
  }
});

/**
 * 获取当前学习状态
 * GET /api/ai-teaching/state
 */
router.get('/state', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const state = await learningStateService.getCurrentState(userId);

    if (!state) {
      return res.json({
        success: true,
        data: null,
        message: '暂无学习状态数据',
      });
    }

    // 生成建议
    const suggestion = learningStateService.generateSuggestion(state);
    // 统一输出 0-100 展示尺度（与 /api/state/current 一致）
    const displayState = learningStateService.toDisplayMetrics(state);

    res.json({
      success: true,
      data: {
        lss: displayState.lss,
        ktl: displayState.ktl,
        lf: displayState.lf,
        lsb: displayState.lsb,
        suggestion,
      },
    });
  } catch (error) {
    logger.error('获取学习状态失败:', error);
    return sendTeachingError(res, error, '获取状态失败');
  }
});

/**
 * 获取学习状态趋势
 * GET /api/ai-teaching/trends
 */
router.get('/trends', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const days = parseInt(req.query.days as string) || 7;
    const trends = await learningStateService.getTrends(userId, days);

    res.json({
      success: true,
      data: trends.map(t => ({
        timestamp: t.timestamp,
        lss: Number((t.lss * 10).toFixed(2)),
        ktl: Number((t.ktl * 10).toFixed(2)),
        lf: Number((t.lf * 10).toFixed(2)),
        lsb: Number((t.lsb * 10).toFixed(2)),
      })),
    });
  } catch (error) {
    logger.error('获取趋势失败:', error);
    return sendTeachingError(res, error, '获取趋势失败');
  }
});

/**
 * 处理学习伙伴消息
 * POST /api/ai-teaching/sessions/:sessionId/peer/messages
 */
router.post('/sessions/:sessionId/peer/messages', validateBody(peerMessageBodySchema), async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;
    
    await teachingSessionRepository.assertOwnership(sessionId, userId);

    const { message } = req.body;

    // #210：伴学端点与主消息端点同口径——纯空白不是一次真实回合，
    // 裸判空会让 '' / '   ' / '\n\t ' 落库空消息并触发一次付费模型调用。
    if (typeof message !== 'string' || message.trim().length === 0) {
      return sendValidationError(res, '缺少消息内容');
    }

    if (String(req.headers?.accept || '').includes('text/event-stream')) {
      return handleStreamingSession(req, res, async () => {
        const result = await aiTeachingCoordinator.processPeerMessage(sessionId, message);
        return {
          peerResponse: result.peerResponse,
          peerStrategy: result.strategy || null,
          peerFollowUpQuestions: Array.isArray(result.followUpQuestions) ? result.followUpQuestions : [],
        };
      }, sessionId);
    }

    const result = await aiTeachingCoordinator.processPeerMessage(
      sessionId,
      message
    );

    res.json({
      success: true,
      data: {
        peerResponse: result.peerResponse,
        peerStrategy: result.strategy || null,
        peerFollowUpQuestions: Array.isArray(result.followUpQuestions) ? result.followUpQuestions : [],
      },
    });
  } catch (error) {
    logger.error('处理学习伙伴消息失败:', error);
    return sendTeachingError(res, error, '伴学消息处理失败，请稍后重试');
  }
});

/**
 * 获取活跃会话列表
 * GET /api/ai-teaching/sessions/active
 * 支持查询参数：taskId（可选）
 */
router.get('/sessions/active', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    res.setHeader('Cache-Control', 'no-store');

    const { taskId } = req.query;

    // 2026-11-04：可继续的课堂不止 active——离开课堂即 paused、超时待恢复为 timeout。
    // 2026-12-16 性能：在查询层按状态过滤，避免为了取活跃课堂把最近 50 节历史课全部水合消息。
    const activeSessions = (await aiTeachingCoordinator.getSessionHistory(userId, ['active', 'paused', 'timeout']))
      .filter(s => ['active', 'paused', 'timeout'].includes(s.status));

    // 活跃度分档（2026-11-03）：lastActiveAt = 每会话最近一条消息时间；activity 与断线恢复窗口同源。
    // 投影逻辑在 session-activity.ts（本文件受超大文件棘轮约束，只许缩短）。
    if (taskId) {
      const filtered = activeSessions
        .filter(s => s.taskId === taskId)
        .map(s => projectActiveSession(s));
      return res.json({ success: true, data: filtered });
    }

    res.json({
      success: true,
      data: activeSessions.map(s => projectActiveSession(s)),
    });
  } catch (error) {
    logger.error('获取活跃会话失败:', error);
    return sendTeachingError(res, error, '获取会话失败');
  }
});

/**
 * 获取历史授课会话列表
 * GET /api/ai-teaching/sessions/history
 */
router.get('/sessions/history', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const sessions = await aiTeachingCoordinator.getSessionHistory(userId);

    res.json({
      success: true,
      data: sessions,
    });
  } catch (error) {
    logger.error('获取历史会话失败:', error);
    return sendTeachingError(res, error, '获取历史会话失败');
  }
});

/**
 * 获取授课会话详情
 * GET /api/ai-teaching/sessions/:sessionId/detail
 */
router.get('/sessions/:sessionId/detail', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    // 轮询对账/刷新恢复的实时读数：不允许缓存旧 revision 快照
    res.setHeader('Cache-Control', 'no-store');

    const { sessionId } = req.params;
    
    await teachingSessionRepository.assertOwnership(sessionId, userId);
    
    const session = await aiTeachingCoordinator.getSessionDetail(sessionId, userId);

    if (!session) {
      return sendTeachingError(res, new Error('会话不存在'), '获取会话详情失败');
    }

    const sessionRecord = session as typeof session & { board?: Parameters<typeof studentVisibleBoard>[0] };
    const sessionArtifacts = sessionRecord.state?.sessionArtifacts;
    const internalBoard = sessionArtifacts && typeof sessionArtifacts === 'object'
      ? (sessionArtifacts as { board?: Parameters<typeof studentVisibleBoard>[0] }).board
      : undefined;
    const kcCore = (sessionArtifacts as { lessonContract?: { coreKcs?: Array<{ kcId?: string; name?: string }> } } | undefined)?.lessonContract?.coreKcs;
    const kcNameById: Record<string, string> = {};
    for (const kc of Array.isArray(kcCore) ? kcCore : []) {
      if (kc && typeof kc.kcId === 'string' && typeof kc.name === 'string') kcNameById[kc.kcId] = kc.name;
    }
    const board = sessionRecord.board
      ?? studentVisibleBoard(internalBoard ?? null, Object.keys(kcNameById).length ? { kcNameById } : {});

    res.json({
      success: true,
      data: {
        ...session,
        board,
      },
    });
  } catch (error) {
    logger.error('获取会话详情失败:', error);
    return sendTeachingError(res, error, '获取会话详情失败');
  }
});

/**
 * 会话事件时间线（2026-10-21）
 * GET /api/ai-teaching/sessions/:sessionId/events?limit=&sinceId=
 *
 * 统一事件日志的读侧：开课 / 回合提交 / 暂停 / 完成 / 检查点 / 工具 / 错误。
 * 旧的 `teachingState.classroomEventHistory` 只保留最近 40 条且只服务课堂 UI，
 * 本端点面向排障与审计（支持增量拉取：传上次最后一条的 id 作 sinceId）。
 */
router.get('/sessions/:sessionId/events', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const { sessionId } = req.params;
    await teachingSessionRepository.assertOwnership(sessionId, userId);

    const limit = Number.parseInt(String(req.query?.limit ?? ''), 10);
    const sinceId = Number.parseInt(String(req.query?.sinceId ?? ''), 10);
    const kinds = String(req.query?.kinds ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean) as SessionEventKind[];

    const events = await listSessionEvents(sessionId, {
      limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
      sinceId: Number.isFinite(sinceId) && sinceId > 0 ? sinceId : undefined,
      kinds: kinds.length > 0 ? kinds : undefined,
    });

    res.json({
      success: true,
      data: {
        events: events.map((event) => ({
          ...event,
          payload: event.payload ? safeParseJson(event.payload) : null,
        })),
        nextSinceId: events.length > 0 ? events[events.length - 1].id : null,
      },
    });
  } catch (error) {
    logger.error('获取会话事件失败:', error);
    return sendTeachingError(res, error, '获取会话事件失败');
  }
});

/**
 * 获取指定任务最近一次授课评估
 * GET /api/ai-teaching/tasks/:taskId/evaluation/latest
 */
router.get('/tasks/:taskId/evaluation/latest', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { taskId } = req.params;
    const evaluation = await aiTeachingCoordinator.getLatestTaskEvaluation(taskId, userId);

    if (!evaluation) {
      return res.json({ success: true, data: null, message: '暂无当堂评估记录' });
    }

    res.json({
      success: true,
      data: evaluation,
    });
  } catch (error) {
    logger.error('获取任务评估失败:', error);
    return sendTeachingError(res, error, '获取任务评估失败');
  }
});

}
