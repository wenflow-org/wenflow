/**
 * AI Teaching Routes - AI 原生授课 API
 * 
 * 提供：
 * - 授课会话管理
 * - 消息处理（含认知分析和干预）
 * - 学习状态查询
 */

import { Router, type Request } from 'express';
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
import { stripCheckpointAnswerKeys } from '../services/ai-teaching/teaching-checkpoint';
import { reviewPlanService } from '../services/memory/review-plan.service';
import { learnerExitService } from '../services/learner/LearnerExitService';
import { retentionProbeService } from '../services/learner/retention-probe.service';
import { PromptStreamEvent, setRequestContext, getRequestContext } from '../gateway/api-gateway/context';
import type { InteractionMetaRecord } from '../services/ai-teaching/TeachingContextBuilder';
import type {
  SseCheckpointJudgement,
  SseDeltaEventPayload,
  SseRestartEventPayload,
  SseErrorEventPayload,
  SseDoneEventPayload,
  SseFinalEventPayload,
} from '@wenflow/contracts';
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

const router = Router();

/** 错误对象上的 code 字段（保持旧有可选链读取语义，避免手写宽类型）。 */
const readErrorCode = (error: unknown, fallback: string): string => {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : fallback;
};

/** 从业务结果中安全读取数字 revision（缺失/非数字回落 null）。 */
const readRevision = (value: unknown): number | null => {
  const revision = (value as { revision?: unknown } | null | undefined)?.revision;
  return typeof revision === 'number' ? revision : null;
};

import {
  teachingMessagesUserLimiter,
  TEACHING_MESSAGE_MAX_CHARS,
  parseExpectedRevision,
  requireExpectedRevision,
  sanitizeInteractionMeta,
  sanitizeLearnerImages,
  requireIdempotencyKey,
  resolveIdempotentReservation,
  settleIdempotentOperation,
  resolveTeachingError,
  sendTeachingError,
  recordTurnFailed,
  sendUnauthorized,
  sendValidationError,
  writeSseEvent,
  buildMessageResultData,
  handleStreamingMessage,
  handleStreamingSession,
} from './ai-teaching.routes.helpers';
export type { LearnerTurnImage } from './ai-teaching.routes.helpers';
import { registerAiTeachingReviewRoutes, registerAiTeachingQueryRoutes } from './ai-teaching.secondary.routes';
import { validateBody } from '../core/validation';
import { AppError, ValidationError, isAppError } from '../core/app-error';

/**
 * 课堂写入请求体 schema（与 handler 内校验同语义同文案）：
 * - revision 恒为 Number.isInteger && >= 0（requireExpectedRevision 口径），除开课外必填；
 * - reason/message/selectedOptionIds 等只声明类型，业务判定（缺内容、skip 放行、action 白名单、
 *   actualMinutes 范围）仍留在 handler，避免改变既有错误码/文案。
 */
const teachingRevisionSchema = z.number({
  required_error: '缺少有效的课堂 revision',
  invalid_type_error: '缺少有效的课堂 revision'
}).int('缺少有效的课堂 revision').min(0, '缺少有效的课堂 revision');

const startTeachingSessionBodySchema = z.object({
  // 闭卷模式开关：仅显式 false 生效；缺省/其它值沿用「允许联网补充」
  allowWebSupplement: z.boolean().optional()
}).passthrough().default({});

const pauseTeachingSessionBodySchema = z.object({
  // 非 'pagehide' / 'hidden' 一律回落 'manual'
  reason: z.string().optional(),
  revision: teachingRevisionSchema
}).passthrough();

const resumeTeachingSessionBodySchema = z.object({
  revision: teachingRevisionSchema
}).passthrough();

const advisoryResponseBodySchema = z.object({
  // 白名单仍由 handler 用 ADVISORY_RESPONSE_ACTIONS 判定（INVALID_ADVISORY_ACTION）
  action: z.string({
    required_error: '无效的建议处置动作',
    invalid_type_error: '无效的建议处置动作'
  })
}).passthrough();

const resetTeachingSessionBodySchema = z.object({
  revision: teachingRevisionSchema
}).passthrough();

const teachingMessageBodySchema = z.object({
  // message 与 images 至少一项非空：联合判定与 400 文案仍由 handler 产出
  message: z.string({ invalid_type_error: '缺少消息内容' }).optional(),
  meta: z.unknown().optional(),
  images: z.array(z.unknown()).optional(),
  revision: teachingRevisionSchema
}).passthrough();

const continueTeachingSessionBodySchema = z.object({
  revision: teachingRevisionSchema
}).passthrough();

const checkpointSubmitBodySchema = z.object({
  skip: z.boolean().optional(),
  selectedOptionIds: z.array(z.unknown()).optional(),
  answerText: z.string().optional(),
  revision: teachingRevisionSchema
}).passthrough();

const checkpointSubmitStreamBodySchema = z.object({
  selectedOptionIds: z.array(z.unknown()).optional(),
  answerText: z.string().optional(),
  revision: teachingRevisionSchema
}).passthrough();

const endTeachingSessionBodySchema = z.object({
  reason: z.string().optional(),
  revision: teachingRevisionSchema
}).passthrough();

const finalizeTeachingSessionBodySchema = z.object({
  action: z.enum(['end_only', 'complete_task', 'complete_review'], {
    errorMap: () => ({ message: '缺少有效的 Finalization action' })
  }),
  actualMinutes: z.number({ invalid_type_error: 'actualMinutes 无效' })
    .finite('actualMinutes 无效').min(0, 'actualMinutes 无效').optional(),
  subjectiveDifficulty: z.number({ invalid_type_error: 'subjectiveDifficulty 无效' })
    .finite('subjectiveDifficulty 无效').min(1, 'subjectiveDifficulty 无效')
    .max(10, 'subjectiveDifficulty 无效').optional(),
  reason: z.string().optional(),
  revision: teachingRevisionSchema,
  confirmOpenQuestion: z.boolean().optional()
}).passthrough();

/**
 * 会话级归因单点：所有带 :sessionId 的路由在进入处理前把会话 id 注入请求上下文，
 * 使 prompt_call_logs / llm_execution_attempts / session_events 能按会话直接查询。
 * 此前只有流式分支手工注入，非流式回合的遥测行 sessionId 为空。
 */
router.param('sessionId', (_req, _res, next, sessionId: string) => {
  if (sessionId) setRequestContext({ sessionId });
  next();
});

registerAiTeachingReviewRoutes(router);
router.use(authMiddleware);

/**
 * 开始授课会话
 * POST /api/ai-teaching/tasks/:taskId/session
 */
router.post('/tasks/:taskId/session', validateBody(startTeachingSessionBodySchema), async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { taskId } = req.params;

    try {
      await learningService.assertTaskReadyForLearning(taskId, userId, { requireTaskIncomplete: true });
    } catch (error) {
      // P3 补强：已完成任务直接拒绝开新课；返回 mode=completed + 最近一次已完成会话，
      // 前端 boot() 会跳转学习反馈页，避免「直接访问 /learn/<taskId>」又新建一节课。
      if ((error as { code?: string })?.code === 'TASK_ALREADY_COMPLETED') {
        const last = await teachingSessionRepository.findLatestCompletedLessonSession(userId, taskId);
        if (last) {
          return res.json({
            success: true,
            data: {
              sessionId: last.id,
              subject: last.subject,
              topic: last.topic,
              startTime: last.startTime,
              welcomeMessage: last.messages?.[0]?.content || '',
              mode: 'completed',
              revision: last.revision,
              knowledgePoints: [],
              scene: null,
              ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
            },
          });
        }
      }
      throw error;
    }

    if (String(req.headers?.accept || '').includes('text/event-stream')) {
      return handleStreamingSession(req, res, async () => {
        const session = await aiTeachingCoordinator.startSession({ userId, taskId });
        // 会话创建后补注入：本次请求后续的 LLM 调用都带上 sessionId，链路可追溯
        setRequestContext({ ...getRequestContext(), sessionId: session.sessionId });
        return {
          sessionId: session.sessionId,
          subject: session.subject,
          topic: session.topic,
          startTime: session.startTime,
          welcomeMessage: session.welcomeMessage,
          opening: req.user?.projection?.grantSource === 'synthetic' ? undefined : session.opening,
          mode: session.mode,
          revision: session.revision,
          knowledgePoints: session.knowledgePoints,
          scene: session.scene,
          ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
        };
      });
    }

    // 完课死锁自愈（2026-10-02）：会话卡在 finalizing 且 finalization op 租约已过期
    // （收尾链侧技能挂起/调用方断开导致回写永不落地，用户重进课堂原本永久卡「正在准备」）。
    // 此处重驱结算：claimFinalization 对过期租约放行 supersede，wrapup 与任务完成由此落地。
    const stuckFinalizing = await teachingSessionRepository.findStuckFinalizingSession(userId, taskId);
    if (stuckFinalizing) {
      try {
        const healed = await sessionFinalizationService.finalize({
          sessionId: stuckFinalizing.id,
          userId,
          action: 'complete_task',
          revision: stuckFinalizing.revision,
          endReason: 'task-completed'
        });
        return res.json({
          success: true,
          data: {
            sessionId: stuckFinalizing.id,
            subject: stuckFinalizing.subject,
            topic: stuckFinalizing.topic,
            startTime: stuckFinalizing.startTime,
            welcomeMessage: stuckFinalizing.messages?.[0]?.content || '',
            mode: 'completed',
            revision: healed.revision ?? stuckFinalizing.revision,
            knowledgePoints: [],
            scene: null,
            ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
          },
        });
      } catch (error) {
        logger.warn('卡死 finalizing 补结算未完成，回退为正常开课', {
          sessionId: stuckFinalizing.id,
          taskId,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    // P3：该任务上次是「完成结算」自动关课、但 complete_task 没落地（endReason=task-completed
    // 且 taskCompletion≠completed）时，先补结算，避免重进又新建一节课、任务永远卡在 in_progress。
    // 仅对明确标记生效，用户主动「结束学习（不计入完成）」不受影响。
    const completionPending = await teachingSessionRepository.findCompletionPendingSession(userId, taskId);
    if (completionPending) {
      try {
        const healed = await sessionFinalizationService.finalize({
          sessionId: completionPending.id,
          userId,
          action: 'complete_task',
          revision: completionPending.revision,
          endReason: 'task-completed'
        });
        return res.json({
          success: true,
          data: {
            sessionId: completionPending.id,
            subject: completionPending.subject,
            topic: completionPending.topic,
            startTime: completionPending.startTime,
            welcomeMessage: completionPending.messages?.[0]?.content || '',
            mode: 'completed',
            revision: healed.revision ?? completionPending.revision,
            knowledgePoints: [],
            scene: null,
            ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
          },
        });
      } catch (error) {
        logger.warn('重进补结算未完成，回退为正常开课', {
          sessionId: completionPending.id,
          taskId,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    const session = await aiTeachingCoordinator.startSession({
      userId,
      taskId,
      // 闭卷模式开关（2026-11-23）：仅显式 false 时生效（缺省允许联网补充）
      ...(req.body?.allowWebSupplement === false ? { allowWebSupplement: false as const } : {}),
    });

    res.json({
      success: true,
      data: {
        sessionId: session.sessionId,
        subject: session.subject,
        topic: session.topic,
        startTime: session.startTime,
        welcomeMessage: session.welcomeMessage,
        opening: req.user?.projection?.grantSource === 'synthetic' ? undefined : session.opening,
        mode: session.mode,
        revision: session.revision,
        knowledgePoints: session.knowledgePoints,
        scene: session.scene,
        ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
      },
    });
  } catch (error) {
    logger.error('开始授课会话失败:', error);
    return sendTeachingError(res, error, '开始会话失败');
  }
});

/**
 * 暂停授课会话
 * POST /api/ai-teaching/sessions/:sessionId/pause
 */
router.post('/sessions/:sessionId/pause', validateBody(pauseTeachingSessionBodySchema), async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;
    // 'hidden'（标签页隐藏）与 'manual' 分开记录，保留前端可见性归因
    const reason = req.body?.reason === 'pagehide' || req.body?.reason === 'hidden' ? req.body.reason : 'manual';

    await teachingSessionRepository.assertOwnership(sessionId, userId);
    const revision = await aiTeachingCoordinator.pauseSession(
      sessionId,
      userId,
      reason,
      requireExpectedRevision(req.body?.revision)
    );

    res.json({ success: true, data: { sessionId, status: 'paused', revision } });
  } catch (error) {
    logger.error('暂停授课会话失败:', error);
    return sendTeachingError(res, error, '暂停会话失败');
  }
});

/**
 * 恢复暂停的授课会话（页面切回可见时调用）
 * POST /api/ai-teaching/sessions/:sessionId/resume
 */
router.post('/sessions/:sessionId/resume', validateBody(resumeTeachingSessionBodySchema), async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;

    await teachingSessionRepository.assertOwnership(sessionId, userId);
    const revision = await aiTeachingCoordinator.resumeSession(
      sessionId,
      userId,
      requireExpectedRevision(req.body?.revision)
    );

    res.json({ success: true, data: { sessionId, status: 'active', revision } });
  } catch (error) {
    logger.error('恢复授课会话失败:', error);
    return sendTeachingError(res, error, '恢复会话失败');
  }
});

/**
 * 调整建议处置埋点（保留 / 稍后再看 / 预览 / 确认调整…）
 * POST /api/ai-teaching/sessions/:sessionId/advisory-response
 * 轻量记账：只写 advisory.learnerResponse{action,at}，不触发任何调整执行（真动作走 replan 链）。
 */
router.post('/sessions/:sessionId/advisory-response', validateBody(advisoryResponseBodySchema), async (req: Request, res, next) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;
    const action = String(req.body?.action || '');
    // #251：可接受动作由建议服务下发的选项键派生（ADVISORY_RESPONSE_ACTIONS）——
    // 此前是另一张手写白名单 ['keep','later','preview','adopt']，漏掉 confirm/accelerate/
    // reinforce/resequence，于是界面自己渲染的按钮点下去恒 400「无效的建议处置动作」。
    if (!(ADVISORY_RESPONSE_ACTIONS as readonly string[]).includes(action)) {
      return next(new AppError('无效的建议处置动作', { status: 400, code: 'INVALID_ADVISORY_ACTION' }));
    }

    const result = await teachingSessionRepository.recordAdvisoryResponse(sessionId, userId, action as AdvisoryResponseAction);
    if (result.status === 'not_found') {
      return next(new AppError('会话不存在', { status: 404, code: 'SESSION_NOT_FOUND' }));
    }
    if (result.status === 'no_advisory') {
      return next(new AppError('当前会话没有待处置的调整建议', { status: 409, code: 'ADVISORY_NOT_FOUND' }));
    }

    // 处置即刷新仪表盘快照：决策流按 learnerResponse 消账（快照无 TTL，不触发则旧卡挂到下一个无关事件）
    dashboardGuidanceSnapshotService.refreshInBackground(userId, 'manual');

    res.json({ success: true, data: { sessionId, action, advisory: result.advisory } });
  } catch (error) {
    logger.error('记录调整建议处置失败:', error);
    return sendTeachingError(res, error, '记录调整建议处置失败');
  }
});

/**
 * 重置授课会话
 * POST /api/ai-teaching/sessions/:sessionId/reset
 */
router.post('/sessions/:sessionId/reset', validateBody(resetTeachingSessionBodySchema), async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;

    await teachingSessionRepository.assertOwnership(sessionId, userId);
    const revision = await aiTeachingCoordinator.resetSession(
      sessionId,
      userId,
      requireExpectedRevision(req.body?.revision)
    );

    res.json({ success: true, data: { sessionId, status: 'discarded', revision } });
  } catch (error) {
    logger.error('重置授课会话失败:', error);
    return sendTeachingError(res, error, '重置会话失败');
  }
});

/**
 * 处理学生消息（核心 API）
 * POST /api/ai-teaching/sessions/:sessionId/messages
 */
router.post('/sessions/:sessionId/messages', validateBody(teachingMessageBodySchema), async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;
    
    await teachingSessionRepository.assertOwnership(sessionId, userId);

    const { message } = req.body;
    const interactionMeta = sanitizeInteractionMeta(req.body?.meta);
    const images = sanitizeLearnerImages(req.body?.images);

    // 2026-11-12 视觉输入：允许「只发图不打字」——message 与 images 至少一项非空
    if ((typeof message !== 'string' || message.trim().length === 0) && images.length === 0) {
      return sendValidationError(res, '缺少消息内容');
    }

    // #224：应用级长度上限（传输层 2mb 不是业务上限）。必须在幂等受理/落库/模型调用之前拒绝。
    if (message.length > TEACHING_MESSAGE_MAX_CHARS) {
      return sendValidationError(res, `消息内容不能超过 ${TEACHING_MESSAGE_MAX_CHARS} 字符`);
    }

    const expectedRevision = requireExpectedRevision(req.body?.revision);
    const wantsStream = String(req.headers?.accept || '').includes('text/event-stream');
    // 回合写入幂等（2026-10-20）：丢响应后重发同一 Idempotency-Key 只重放结果，不再追加消息/再跑模型。
    const idempotencyKey = requireIdempotencyKey(req.headers['idempotency-key']);
    const reservation = await reserveTeachingOperation({
      sessionId,
      idempotencyKey,
      kind: 'message',
      requestHash: teachingOperationRequestHash('message', {
        message,
        revision: expectedRevision,
        images,
        /* interactionMeta 不进幂等身份（2026-11-23 真人测试实锤）：它是 collect 后即 reset 的
           时变遥测（draftMs/idleMs…），同 key 重试重 collect 必然得到不同值——留在 hash 里
           会让「丢响应后重试」永远撞 TEACHING_IDEMPOTENCY_KEY_REUSED，重放机制整个失效。 */
      }),
    });
    const attemptToken = reservation.kind === 'reserved' ? reservation.attemptToken : undefined;
    const synthetic = req.user?.projection?.grantSource === 'synthetic';
    if (resolveIdempotentReservation(res, reservation, wantsStream, (r) => buildMessageResultData(r, synthetic))) return;

    if (wantsStream) {
      return handleStreamingMessage(
        req,
        res,
        sessionId,
        message,
        expectedRevision,
        interactionMeta,
        idempotencyKey,
        images,
        attemptToken,
      );
    }

    try {
      const result = await aiTeachingCoordinator.processStudentMessage(
        sessionId,
        message,
        { expectedRevision, interactionMeta, idempotencyKey, idempotencyAttemptToken: attemptToken, images }
      );

      const data = buildMessageResultData(result, synthetic);
      await settleIdempotentOperation('complete', {
        sessionId,
        idempotencyKey,
        attemptToken,
        result: data,
        revision: typeof data.revision === 'number' ? data.revision : null,
      });
      return res.json({ success: true, data });
    } catch (error) {
      const errorCode = readErrorCode(error, 'TEACHING_MESSAGE_FAILED');
      await settleIdempotentOperation('fail', {
        sessionId,
        idempotencyKey,
        attemptToken,
        errorCode,
      });
      // 失败留痕：与流式出口同口径——非流式失败的回合也必须在会话时间线上可查（174-2）
      await recordTurnFailed(sessionId, expectedRevision, error, false);
      throw error;
    }
  } catch (error) {
    logger.error('处理消息失败:', error);
    return sendTeachingError(res, error, '处理消息失败');
  }
});

/**
 * 恢复续讲（resume-continue）：断线恢复后由前端「继续上课」触发，
 * 无学生新输入，后端直接跑一个纯续讲回合并返回 AI 接续开场白（SSE 流式）。
 * POST /api/ai-teaching/sessions/:sessionId/continue  body: { revision }
 */
router.post('/sessions/:sessionId/continue', validateBody(continueTeachingSessionBodySchema), async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;
    await teachingSessionRepository.assertOwnership(sessionId, userId);

    const expectedRevision = requireExpectedRevision(req.body?.revision);
    const wantsStream = String(req.headers?.accept || '').includes('text/event-stream');
    const idempotencyKey = requireIdempotencyKey(req.headers['idempotency-key']);
    const reservation = await reserveTeachingOperation({
      sessionId,
      idempotencyKey,
      kind: 'resume-continue',
      requestHash: teachingOperationRequestHash('resume-continue', { revision: expectedRevision }),
    });
    const attemptToken = reservation.kind === 'reserved' ? reservation.attemptToken : undefined;
    const synthetic = req.user?.projection?.grantSource === 'synthetic';
    if (resolveIdempotentReservation(res, reservation, wantsStream, (r) => buildMessageResultData(r, synthetic))) return;

    if (wantsStream) {
      // 复用流式通道，但走 resume-continue 无输入模式
      const resumeStreamRequest = {
        enabled: true,
        onStream: (event: PromptStreamEvent) => {
          if (event.type === 'delta') {
            writeSseEvent(res, 'delta', { text: event.text } satisfies SseDeltaEventPayload);
          } else if (event.type === 'restart') {
            writeSseEvent(res, 'restart', { attempt: event.attempt } satisfies SseRestartEventPayload);
          } else if (event.type === 'error') {
            writeSseEvent(res, 'error', { code: event.code, message: event.message } satisfies SseErrorEventPayload);
          }
        },
      };
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      setRequestContext({ streamRequest: resumeStreamRequest, sessionId, sourceEntry: 'platform' });
      try {
        const result = await aiTeachingCoordinator.processStudentMessage(sessionId, '', {
          expectedRevision,
          kind: 'resume-continue',
          idempotencyKey,
          idempotencyAttemptToken: attemptToken,
        });
        const synthetic = req.user?.projection?.grantSource === 'synthetic';
        const data = buildMessageResultData(result, synthetic);
        await settleIdempotentOperation('complete', {
          sessionId,
          idempotencyKey,
          attemptToken,
          result: data,
          revision: typeof data.revision === 'number' ? data.revision : null,
        });
        writeSseEvent(res, 'final', data satisfies SseFinalEventPayload);
        writeSseEvent(res, 'done', {} satisfies SseDoneEventPayload);
      } catch (error) {
        await settleIdempotentOperation('fail', {
          sessionId,
          idempotencyKey,
          attemptToken,
          errorCode: readErrorCode(error, 'RESUME_CONTINUE_FAILED'),
        });
        const { status, code, message: errorMessage } = resolveTeachingError(error, '恢复续讲失败');
        writeSseEvent(res, 'error', { status, code, message: errorMessage } satisfies SseErrorEventPayload);
      } finally {
        if (!res.destroyed && !res.writableEnded) res.end();
      }
      return;
    }

    try {
      const result = await aiTeachingCoordinator.processStudentMessage(sessionId, '', {
        expectedRevision,
        kind: 'resume-continue',
        idempotencyKey,
        idempotencyAttemptToken: attemptToken,
      });
      const synthetic = req.user?.projection?.grantSource === 'synthetic';
      const data = buildMessageResultData(result, synthetic);
      await settleIdempotentOperation('complete', {
        sessionId,
        idempotencyKey,
        attemptToken,
        result: data,
        revision: typeof data.revision === 'number' ? data.revision : null,
      });
      return res.json({ success: true, data });
    } catch (error) {
      await settleIdempotentOperation('fail', {
        sessionId,
        idempotencyKey,
        attemptToken,
        errorCode: readErrorCode(error, 'RESUME_CONTINUE_FAILED'),
      });
      throw error;
    }
  } catch (error) {
    logger.error('恢复续讲失败:', error);
    return sendTeachingError(res, error, '恢复续讲失败');
  }
});

/**
 * 提交理解检查
 * POST /api/ai-teaching/sessions/:sessionId/checkpoints/:checkpointId/submit
 */
router.post('/sessions/:sessionId/checkpoints/:checkpointId/submit', validateBody(checkpointSubmitBodySchema), async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId, checkpointId } = req.params;
    const skip = req.body?.skip === true;
    const selectedOptionIds = Array.isArray(req.body?.selectedOptionIds)
      ? req.body.selectedOptionIds.filter((value: unknown) => typeof value === 'string' && value.trim())
      : undefined;
    const answerText = typeof req.body?.answerText === 'string' ? req.body.answerText.trim() : undefined;

    // 「跳过」请求只带 skip 标志、没有作答内容；放行给协调器（由它按 checkpoint.allowSkip 裁定）。
    // 此前这里无条件要求作答内容，导致 skip 必然 400，而协调器里的 skip 分支成了死代码。
    if (!skip && (!selectedOptionIds || selectedOptionIds.length === 0) && !answerText) {
      return sendValidationError(res, '缺少作答内容');
    }

    await teachingSessionRepository.assertOwnership(sessionId, userId);
    const revision = requireExpectedRevision(req.body?.revision);
    const idempotencyKey = requireIdempotencyKey(req.headers['idempotency-key']);
    const reservation = await reserveTeachingOperation({
      sessionId,
      idempotencyKey,
      kind: `checkpoint:${checkpointId}`,
      requestHash: teachingOperationRequestHash(`checkpoint:${checkpointId}`, {
        selectedOptionIds: selectedOptionIds ?? null,
        answerText: answerText ?? null,
        skip,
        revision,
      }),
    });
    const attemptToken = reservation.kind === 'reserved' ? reservation.attemptToken : undefined;
    if (resolveIdempotentReservation(res, reservation, false)) return;

    try {
      const submitArgs: [number, string, undefined?, string?] = [revision, idempotencyKey];
      if (attemptToken) submitArgs.push(undefined, attemptToken);
      const result = await aiTeachingCoordinator.submitCheckpoint(sessionId, checkpointId, {
        selectedOptionIds,
        answerText,
        ...(skip ? { skip: true } : {}),
      }, ...submitArgs);
      await settleIdempotentOperation('complete', {
        sessionId,
        idempotencyKey,
        attemptToken,
        result: result as unknown as Record<string, unknown>,
        revision: readRevision(result),
      });
      return res.json({ success: true, data: result });
    } catch (error) {
      await settleIdempotentOperation('fail', {
        sessionId,
        idempotencyKey,
        attemptToken,
        errorCode: readErrorCode(error, 'CHECKPOINT_SUBMIT_FAILED'),
      });
      throw error;
    }
  } catch (error) {
    logger.error('提交理解检查失败:', error);
    return sendTeachingError(res, error, '提交理解检查失败');
  }
});

/**
 * 流式提交理解检查（走查 B-1）
 *
 * 与上面非流式版的差别：**先把代码裁决的对错推给客户端**（`judgement` 事件，
 * 纯计算、立即可得），再跑教学回合并把导师讲解流式推给客户端（`delta` → `final`）。
 * 动因：检查点的对错由答案键算出，此前却要等一整个教学回合（实测 60–80s）才知道。
 * 非流式版保留：不支持的客户端与兜底路径继续可用。
 *
 * POST /api/ai-teaching/sessions/:sessionId/checkpoints/:checkpointId/submit/stream
 */
router.post('/sessions/:sessionId/checkpoints/:checkpointId/submit/stream', validateBody(checkpointSubmitStreamBodySchema), async (req: Request, res) => {
  const userId = req.user?.userId;
  if (!userId) {
    return sendUnauthorized(res);
  }

  const { sessionId, checkpointId } = req.params;
  const selectedOptionIds = Array.isArray(req.body?.selectedOptionIds)
    ? req.body.selectedOptionIds.filter((value: unknown) => typeof value === 'string' && value.trim())
    : undefined;
  const answerText = typeof req.body?.answerText === 'string' ? req.body.answerText.trim() : undefined;

  if ((!selectedOptionIds || selectedOptionIds.length === 0) && !answerText) {
    return sendValidationError(res, '缺少作答内容');
  }
  const revision = requireExpectedRevision(req.body?.revision);

  try {
    await teachingSessionRepository.assertOwnership(sessionId, userId);
  } catch (error) {
    // 鉴权/归属失败要在 SSE 头之前返回 JSON，客户端才能按普通错误处理
    return sendTeachingError(res, error, '无权访问该会话');
  }

  const idempotencyKey = requireIdempotencyKey(req.headers['idempotency-key']);
  const reservation = await reserveTeachingOperation({
    sessionId,
    idempotencyKey,
    kind: `checkpoint:${checkpointId}`,
    requestHash: teachingOperationRequestHash(`checkpoint:${checkpointId}`, {
      selectedOptionIds: selectedOptionIds ?? null,
      answerText: answerText ?? null,
      // 流式端点不支持 skip；固定写 false 与非流式普通作答的 hash 口径对齐。
      // 此前流式缺该字段，同 key 从非流式切到流式重试会被判「同 key 不同请求」必 409。
      skip: false,
      revision,
    }),
  });
  const attemptToken = reservation.kind === 'reserved' ? reservation.attemptToken : undefined;
  if (resolveIdempotentReservation(res, reservation, true)) return;

  await handleStreamingSession(
    req,
    res,
    async () => {
      try {
        const submitArgs: [number, string, undefined?, string?] = [revision, idempotencyKey];
        if (attemptToken) submitArgs.push(undefined, attemptToken);
        const data = await aiTeachingCoordinator.submitCheckpoint(
          sessionId,
          checkpointId,
          { selectedOptionIds, answerText },
          ...submitArgs,
        ) as unknown as Record<string, unknown>;
        await settleIdempotentOperation('complete', {
          sessionId,
          idempotencyKey,
          attemptToken,
          result: data,
          revision: readRevision(data),
        });
        return data;
      } catch (error) {
        await settleIdempotentOperation('fail', {
          sessionId,
          idempotencyKey,
          attemptToken,
          errorCode: readErrorCode(error, 'CHECKPOINT_SUBMIT_FAILED'),
        });
        throw error;
      }
    },
    sessionId,
    async (emit) => {
      const early = await aiTeachingCoordinator.judgeCheckpointSubmission(sessionId, checkpointId, { selectedOptionIds, answerText });
      if (early) emit('judgement', early satisfies SseCheckpointJudgement);
    }
  );
});

/**
 * 结束授课会话
 * POST /api/ai-teaching/sessions/:sessionId/end
 * 收敛为 /finalize(end_only) 的薄封装：稳定幂等 key + 统一 202 轮询契约
 */
router.post('/sessions/:sessionId/end', validateBody(endTeachingSessionBodySchema), async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;
    
    await teachingSessionRepository.assertOwnership(sessionId, userId);

    const endReason = req.body?.reason === 'learner-abandoned'
      ? 'learner-abandoned'
      : req.body?.reason === 'task-completed' ? 'task-completed' : 'manual-end';
    const revision = requireExpectedRevision(req.body?.revision);
    const result = await sessionFinalizationService.finalize({
      sessionId,
      userId,
      action: 'end_only',
      // 稳定幂等 key（而非每次随机 UUID）：重复调用复用同一次最终化，避免孤儿操作行
      operationId: `end:${sessionId}:${revision}`,
      revision,
      endReason,
    });

    res.status(result.status === 'processing' ? 202 : 200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    logger.error('结束会话失败:', error);
    return sendTeachingError(res, error, '结束会话失败');
  }
});

/**
 * 可靠课堂结束与任务完成
 * POST /api/ai-teaching/sessions/:sessionId/finalize
 */
router.post('/sessions/:sessionId/finalize', validateBody(finalizeTeachingSessionBodySchema), async (req: Request, res, next) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendUnauthorized(res);

    const action = req.body?.action;
    if (!['end_only', 'complete_task', 'complete_review'].includes(action)) {
      throw new AppError('缺少有效的 Finalization action', {
        status: 400,
        code: 'FINALIZATION_ACTION_INVALID',
      });
    }
    const actualMinutes = req.body?.actualMinutes;
    const subjectiveDifficulty = req.body?.subjectiveDifficulty;
    if (actualMinutes !== undefined && (!Number.isFinite(actualMinutes) || actualMinutes < 0)) {
      throw new ValidationError('actualMinutes 无效');
    }
    if (
      subjectiveDifficulty !== undefined
      && (!Number.isFinite(subjectiveDifficulty) || subjectiveDifficulty < 1 || subjectiveDifficulty > 10)
    ) {
      throw new ValidationError('subjectiveDifficulty 无效');
    }

    const result = await sessionFinalizationService.finalize({
      sessionId: req.params.sessionId,
      userId,
      action,
      operationId: requireIdempotencyKey(req.headers['idempotency-key']),
      revision: requireExpectedRevision(req.body?.revision),
      actualMinutes,
      subjectiveDifficulty,
      endReason: req.body?.reason === 'learner-abandoned'
        ? 'learner-abandoned'
        : req.body?.reason === 'task-completed' ? 'task-completed' : 'manual-end',
      // 学员在门禁提示后明确确认「末问没答也结算」（2026-11-03）：只放行末问，未答小测仍拦。
      // 只在确认时带该字段——常规结算的入参形状保持不变（既有契约与测试不受影响）。
      ...(req.body?.confirmOpenQuestion === true ? { confirmOpenQuestion: true } : {})
    });
    return res.status(result.status === 'processing' ? 202 : 200).json({ success: true, data: result });
  } catch (error) {
    logger.error('Finalization 失败:', error);
    if (isAppError(error)) return next(error);
    return sendTeachingError(res, error, '课堂结束处理失败');
  }
});

/**
 * 查询当前 Finalization 状态
 * GET /api/ai-teaching/sessions/:sessionId/finalization
 */
router.get('/sessions/:sessionId/finalization', async (req: Request, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendUnauthorized(res);
    const result = await sessionFinalizationService.getStatus(req.params.sessionId, userId);
    return res.json({ success: true, data: result });
  } catch (error) {
    logger.error('查询 Finalization 状态失败:', error);
    return sendTeachingError(res, error, '查询课堂结束状态失败');
  }
});

/**
 * 降级 wrapup 手动重生成（学习者侧，2026-10-12）：总结页对降级产物（summary-only/fallback/
 * evaluation unavailable）开放「重新生成总结」。守卫与管理端口同源（仅完结+已退化+2 分钟冷却），
 * 重活后台执行立即应答（重生成硬帽 480s+240s，不能挂 HTTP），前端轮询 detail 收结果。
 * POST /api/ai-teaching/sessions/:sessionId/wrapup/regenerate
 */
registerAiTeachingQueryRoutes(router);
export default router;

