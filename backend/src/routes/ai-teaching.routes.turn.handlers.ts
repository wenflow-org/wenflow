/**
 * AI Teaching 消息/回合类 handler（P2 #8 路由减薄：从 ai-teaching.routes.ts 拆出）。
 * 覆盖：学生消息 / 恢复续讲 / 理解检查提交（非流式与流式）。
 * 本模块只承载 handler 实现；路由注册与 validateBody 挂载仍在 ai-teaching.routes.ts。
 */
import type { Request, Response } from 'express';
import aiTeachingCoordinator from '../services/ai-teaching/AITeachingCoordinator';
import { logger } from '../utils/logger';
import { teachingSessionRepository } from '../services/ai-teaching/TeachingSessionRepository';
import { PromptStreamEvent, setRequestContext } from '../gateway/api-gateway/context';
import type {
  SseCheckpointJudgement,
  SseDeltaEventPayload,
  SseRestartEventPayload,
  SseErrorEventPayload,
  SseDoneEventPayload,
  SseFinalEventPayload,
} from '@wenflow/contracts';
import {
  reserveTeachingOperation,
  teachingOperationRequestHash,
} from '../services/ai-teaching/TeachingMessageIdempotencyService';
import {
  TEACHING_MESSAGE_MAX_CHARS,
  sanitizeInteractionMeta,
  sanitizeLearnerImages,
  requireExpectedRevision,
  requireIdempotencyKey,
  resolveIdempotentReservation,
  settleIdempotentOperation,
  resolveTeachingError,
  sendTeachingError,
  sendUnauthorized,
  sendValidationError,
  writeSseEvent,
  readErrorCode,
  readRevision,
  buildMessageResultData,
  recordTurnFailed,
  handleStreamingMessage,
  handleStreamingSession,
} from './ai-teaching.routes.helpers';

/**
 * 处理学生消息（核心 API）
 * POST /api/ai-teaching/sessions/:sessionId/messages
 */
export async function processTeachingMessage(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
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
      res.json({ success: true, data });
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
    sendTeachingError(res, error, '处理消息失败');
  }
}

/**
 * 恢复续讲（resume-continue）：断线恢复后由前端「继续上课」触发，
 * 无学生新输入，后端直接跑一个纯续讲回合并返回 AI 接续开场白（SSE 流式）。
 * POST /api/ai-teaching/sessions/:sessionId/continue  body: { revision }
 */
export async function continueTeachingSession(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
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
      res.json({ success: true, data });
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
    sendTeachingError(res, error, '恢复续讲失败');
  }
}

/**
 * 提交理解检查
 * POST /api/ai-teaching/sessions/:sessionId/checkpoints/:checkpointId/submit
 */
export async function submitTeachingCheckpoint(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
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
      res.json({ success: true, data: result });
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
    sendTeachingError(res, error, '提交理解检查失败');
  }
}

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
export async function streamTeachingCheckpointSubmission(req: Request, res: Response): Promise<void> {
  const userId = req.user?.userId;
  if (!userId) {
    sendUnauthorized(res);
    return;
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
    sendTeachingError(res, error, '无权访问该会话');
    return;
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
}
