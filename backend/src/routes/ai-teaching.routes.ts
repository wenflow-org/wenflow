/**
 * AI Teaching Routes - AI 原生授课 API
 * 
 * 提供：
 * - 授课会话管理
 * - 消息处理（含认知分析和干预）
 * - 学习状态查询
 */

import { Router } from 'express';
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

const parseRateLimitEnvValue = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * 授课消息用户级限流（每消息触发 1-2 次 LLM 调用，按 userId 键控，未登录按 IP 兜底）
 */
const teachingMessagesUserLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: parseRateLimitEnvValue(process.env.TEACHING_MESSAGES_MAX_PER_HOUR, 60),
  message: { success: false, error: { message: '消息发送过于频繁，请稍后重试', code: 'RATE_LIMITED', status: 429 } },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => req.user?.userId || ipKeyGenerator(req.ip, 56),
});

/**
 * 学习者单条消息的应用级上限（#224）。
 * 口径与前端输入框一致：frontend/src/views/v2/V2LearningPage.vue 的编辑器与编辑态
 * textarea 均为 maxlength=800、计数显示 "x / 800"。前端拦的是产品层，这里拦 API 层，
 * 防止绕过前端直接打接口把整段文本送进模型并落库（每条消息会触发 1-2 次 LLM 调用）。
 * 注意这是业务上限，不是传输层上限（bootstrap/http-app.ts 的 express.json({ limit: '2mb' })）。
 */
const TEACHING_MESSAGE_MAX_CHARS = 800;

/**
 * 会话级归因单点：所有带 :sessionId 的路由在进入处理前把会话 id 注入请求上下文，
 * 使 prompt_call_logs / llm_execution_attempts / session_events 能按会话直接查询。
 * 此前只有流式分支手工注入，非流式回合的遥测行 sessionId 为空。
 */
router.param('sessionId', (_req, _res, next, sessionId: string) => {
  if (sessionId) setRequestContext({ sessionId });
  next();
});

/**
 * 课内温故计划（记忆层 · 认知负担动态调整）
 * GET /api/ai-teaching/review/plan
 * 与 /review/due 的分工：due 是「全部到期清单」（上限 20，供展示）；plan 是
 * 「本节该接哪几个 + 负担预算 + 积压计数」（供课内温故注入与首页诚实计数）。
 */
router.get('/review/plan', async (req: any, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const plan = await reviewPlanService.buildReviewPlan(userId);
    res.json({ success: true, data: plan });
  } catch (error: any) {
    logger.error('[review] 课内温故计划生成失败:', error);
    return sendTeachingError(res, error, '获取温故计划失败');
  }
});

/**
 * 到期复习清单（复习闭环 · learn agent 出口）
 * GET /api/ai-teaching/review/due
 */
router.get('/review/due', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('[review] 到期复习清单获取失败:', error);
    return sendTeachingError(res, error, '获取复习清单失败');
  }
});

/**
 * 延迟保持探针：到期清单（课后 24–72h）
 * GET /api/ai-teaching/retention/probes/due
 * 只下发题面与选项，答案键永远留在服务端。
 */
router.get('/retention/probes/due', async (req: any, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }
    const items = await retentionProbeService.listDue(userId, { limit: 3 });
    res.json({ success: true, data: { items } });
  } catch (error: any) {
    logger.error('[retention-probe] 到期探针获取失败:', error);
    return sendTeachingError(res, error, '获取延迟保持探针失败');
  }
});

/**
 * 延迟保持探针：作答
 * POST /api/ai-teaching/retention/probes/:probeId/answer  body: { answer }
 */
router.post('/retention/probes/:probeId/answer', async (req: any, res) => {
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
  } catch (error: any) {
    const code = typeof error?.message === 'string' ? error.message : '';
    if (code === 'RETENTION_PROBE_NOT_FOUND') {
      return res.status(404).json({ success: false, error: '探针不存在', code });
    }
    if (code === 'RETENTION_PROBE_NOT_PENDING' || code === 'RETENTION_PROBE_EXPIRED' || code === 'RETENTION_PROBE_NOT_DUE') {
      return res.status(409).json({
        success: false,
        error: code === 'RETENTION_PROBE_EXPIRED'
          ? '探针已过 72 小时窗口'
          : code === 'RETENTION_PROBE_NOT_DUE' ? '探针还未到 24 小时窗口' : '探针已作答',
        code,
      });
    }
    if (code === 'RETENTION_PROBE_QUESTION_NOT_READY' || code === 'RETENTION_PROBE_NOT_JUDGEABLE') {
      return res.status(503).json({ success: false, error: '探针题目尚未就绪，请稍后重试', code });
    }
    logger.error('[retention-probe] 作答失败:', error);
    return sendTeachingError(res, error, '提交延迟保持探针失败');
  }
});

/**
 * 开始复习课（复习闭环 · mode=review 会话，knowledgeState 注入到期复习点）
 * POST /api/ai-teaching/review/sessions  body: { taskId }
 */
router.post('/review/sessions', async (req: any, res) => {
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
  } catch (error: any) {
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
router.post('/tasks/:taskId/extension-session', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('[extension] 延伸课创建失败:', error);
    return sendTeachingError(res, error, '创建延伸课失败');
  }
});

const parseExpectedRevision = (value: unknown): number | undefined => {
  return Number.isInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
};

const requireExpectedRevision = (value: unknown): number => {
  const revision = parseExpectedRevision(value);
  if (revision === undefined) {
    const error = new Error('缺少有效的课堂 revision');
    (error as any).code = 'TEACHING_REVISION_REQUIRED';
    throw error;
  }
  return revision;
};

const META_KEYS = ['draftMs', 'idleMsBefore', 'lastIdleMs', 'editingCount', 'deleteCount', 'charsPerSentence'] as const;

/**
 * 清洗前端交互特征（认知负荷量测 · 前端情报层）。
 * 只保留合法数值字段；meta 缺失/非法时返回 undefined（走 absent 降级路径）。
 */
function sanitizeInteractionMeta(raw: unknown): InteractionMetaRecord | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const meta: InteractionMetaRecord = {};
  let valid = false;
  for (const key of META_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      (meta as Record<string, number>)[key] = value;
      valid = true;
    }
  }
  return valid ? meta : undefined;
}

/**
 * 清洗学生消息携带的图片（2026-11-12 视觉输入）。
 * 只收 data:image（非 svg）与 http(s) URL；最多 4 张、单张 data URL ≤1.5M 字符、总量 ≤5M 字符
 * （payload 会整体 JSON 落库两处，超限图不收）。非法项丢弃并留痕，不让一张坏图卡死整条消息。
 */
const LEARNER_IMAGE_MAX_COUNT = 4;
const LEARNER_IMAGE_MAX_URL_CHARS = 1_500_000;
const LEARNER_IMAGE_MAX_TOTAL_CHARS = 5_000_000;
const LEARNER_IMAGE_URL_RE = /^(data:image\/(?!svg)[a-z0-9.+-]+;base64,|https?:\/\/)/i;

export interface LearnerTurnImage {
  url: string;
  caption?: string;
}

function sanitizeLearnerImages(raw: unknown): LearnerTurnImage[] {
  if (!Array.isArray(raw)) return [];
  const out: LearnerTurnImage[] = [];
  let totalChars = 0;
  for (const item of raw.slice(0, LEARNER_IMAGE_MAX_COUNT)) {
    if (!item || typeof item !== 'object') continue;
    const url = typeof (item as Record<string, unknown>).url === 'string'
      ? ((item as Record<string, unknown>).url as string).trim()
      : '';
    if (!url || url.length > LEARNER_IMAGE_MAX_URL_CHARS || !LEARNER_IMAGE_URL_RE.test(url)) {
      logger.warn('[ai-teaching] 学生消息图片被丢弃（非法 URL 或超限）', {
        reason: !url ? 'missing' : url.length > LEARNER_IMAGE_MAX_URL_CHARS ? 'too_large' : 'invalid_scheme',
        sample: url.slice(0, 32),
      });
      continue;
    }
    if (totalChars + url.length > LEARNER_IMAGE_MAX_TOTAL_CHARS) {
      logger.warn('[ai-teaching] 学生消息图片总量超限，停止接收', { kept: out.length });
      break;
    }
    totalChars += url.length;
    const captionRaw = (item as Record<string, unknown>).caption;
    const caption = typeof captionRaw === 'string' ? captionRaw.trim().slice(0, 200) : '';
    out.push(caption ? { url, caption } : { url });
  }
  return out;
}

const requireIdempotencyKey = (value: unknown): string => {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    // 2026-10-22（机械过滤审计 A 类）：格式拒绝补日志（旧客户端带中文/#/超长的 key 一眼可见）。
    logger.warn('[ai-teaching] Idempotency-Key 格式拒绝', {
      reason: !key ? 'missing' : key.length > 128 ? 'too_long' : 'invalid_chars',
      sample: typeof value === 'string' ? value.slice(0, 32) : typeof value,
    });
    const error = new Error('缺少有效的 Idempotency-Key');
    (error as any).code = 'FINALIZATION_IDEMPOTENCY_KEY_REQUIRED';
    throw error;
  }
  return key;
};

/**
 * 回合写入的幂等占位结果处理。返回 true 表示已经把响应写出去（重放或在途），
 * 调用方应立即 return；false 表示本次请求拿到了处理权，继续执行业务。
 */
const resolveIdempotentReservation = (
  res: any,
  reservation: Awaited<ReturnType<typeof reserveTeachingOperation>>,
  wantsStream: boolean,
  projectReplay?: (result: Record<string, any>) => Record<string, any>
): boolean => {
  if (reservation.kind === 'in_flight') {
    res.setHeader('Retry-After', '2');
    res.status(409).json({
      success: false,
      error: {
        code: 'TEACHING_MESSAGE_IN_FLIGHT',
        message: '该请求仍在处理中，请等待完成后重试同一 Idempotency-Key',
        status: 409,
        startedAt: reservation.startedAt.toISOString(),
      },
    });
    return true;
  }
  if (reservation.kind === 'replay') {
    // 回合类结果由引擎在提交事务内写入原始载荷（不含 synthetic 投影），重放时补齐一次
    // 对外白名单，保证虚拟学习者与真人的 replay 载荷与首次响应同形。
    const result = projectReplay ? projectReplay(reservation.result) : reservation.result;
    res.setHeader('Idempotency-Replayed', 'true');
    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      writeSseEvent(res, 'final', result);
      writeSseEvent(res, 'done', {});
      res.end();
    } else {
      res.json({ success: true, data: result });
    }
    return true;
  }
  return false;
};

/** 幂等账本写失败不该把已完成的回合变成用户可见错误；记录后放行。 */
const settleIdempotentOperation = async (
  action: 'complete' | 'fail',
  args: { sessionId: string; idempotencyKey: string; result?: Record<string, any>; revision?: number | null; errorCode?: string }
): Promise<void> => {
  try {
    if (action === 'complete') {
      await completeTeachingOperation({
        sessionId: args.sessionId,
        idempotencyKey: args.idempotencyKey,
        result: args.result || {},
        revision: args.revision ?? null,
      });
    } else {
      await failTeachingOperation({
        sessionId: args.sessionId,
        idempotencyKey: args.idempotencyKey,
        errorCode: args.errorCode,
      });
    }
  } catch (error) {
    logger.error('[AITeaching] 幂等账本写入失败（业务结果不受影响）', {
      sessionId: args.sessionId,
      action,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

const resolveTeachingError = (error: any, fallbackMessage: string): { status: number; code: string; message: string } => {
  const message = error instanceof Error ? error.message : String(error || fallbackMessage);
  let status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500
    ? error.status
    : 500;
  let code = typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR';

  if (isTeachingSessionConflictError(error)) {
    status = 409;
  } else if (code === 'FINALIZATION_ACTION_UNSUPPORTED' || code === 'FINALIZATION_ACTION_MODE_MISMATCH') {
    status = 409;
  } else if (code === 'FINALIZATION_SESSION_NOT_CLOSED') {
    status = 409;
  } else if (code === 'LESSON_CONTRACT_NOT_MET') {
    /* 契约门（2026-11-20 课堂走查）：服务端消息含「缺少证据的 KC」，会被下方
       message.includes('缺少') 抢先改写成 400 VALIDATION_ERROR——前端收到的 code
       随之丢失，结算失败退化成「课堂结束处理尚未完成」的通用故障弹窗。
       显式 code 优先于文案启发式：保留契约门的 409 与原文，前端才能给逐条缺口。 */
    status = 409;
  } else if (message.includes('无权访问')) {
    status = 403;
    code = 'FORBIDDEN';
  } else if (message.includes('不存在')) {
    status = 404;
    code = 'NOT_FOUND';
  } else if (message.includes('缺少') || message.includes('无效') || message.includes('只能提交')) {
    status = 400;
    code = 'VALIDATION_ERROR';
  } else if (
    message.includes('已结束')
    || message.includes('无法')
    || message.includes('尚未解锁')
    || message.includes('还在生成')
    || message.includes('正在生成')
  ) {
    status = 409;
    code = 'TEACHING_SESSION_STATE_CHANGED';
  }

  return { status, code, message: status >= 500 ? fallbackMessage : message };
};

const sendTeachingError = (res: any, error: any, fallbackMessage: string) => {
  const { status, code, message } = resolveTeachingError(error, fallbackMessage);
  return res.status(status).json({
    success: false,
    error: {
      message,
      code,
      status
    }
  });
};

/** 回合失败留痕（174-2）：此前时间线上只有 turn.committed。失败不推进 revision → 记基线 revision；流式/非流式共用。 */
const recordTurnFailed = (sessionId: string, revision: number, error: any, streamed: boolean) => {
  const { code, message } = resolveTeachingError(error, '处理消息失败');
  return recordSessionEvent({ sessionId, kind: 'turn.failed', actor: 'system', status: 'failed', revision, payload: { code, message, streamed } });
};

const sendUnauthorized = (res: any) =>
  res.status(401).json({ success: false, error: { message: '未登录', code: 'UNAUTHORIZED', status: 401 } });

const sendValidationError = (res: any, message: string) =>
  res.status(400).json({ success: false, error: { message, code: 'VALIDATION_ERROR', status: 400 } });

/**
 * 写一条 SSE 事件。HTTP 200 已提交后无法再改状态码，
 * 业务失败统一以 event: error 带内下发。
 */
const writeSseEvent = (res: any, event: string, data: unknown) => {
  if (!res || res.destroyed || res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

/**
 * SSE 心跳：LLM 长生成期间（teaching-turn 为 JSON 输出，final 前可整段无字节，实测 2~3 分钟）
 * 每 15s 写一条注释行。SSE 注释对事件解析不可见，但任何字节都会喂客户端传输层空闲计时
 * 与上层停滞看门狗（#128：健康慢回合此前在 90s 被看门狗整段误杀，CALLER_ABORTED）。
 */
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const startSseHeartbeat = (res: any) => {
  const timer = setInterval(() => {
    if (!res || res.destroyed || res.writableEnded) return;
    res.write(': hb\n\n');
  }, SSE_HEARTBEAT_INTERVAL_MS);
  return () => clearInterval(timer);
};

/**
 * 是否随消息响应下发 prompt 调试信封（`promptDebug` / `peerDebug`，含完整 systemPrompt）。
 *
 * 默认**关**（18 号报告衍生观察项）：`/messages` 面向学习者，而 `promptDebug` 里是 ~18k 的教学提示词；
 * 前端只有类型声明、没有任何 UI 读取它（admin 视图也不走该端点；`/detail` 不含**新**写入的该字段，但存量消息行
 * 里仍有历史信封，由出口 `projectMessagesForClient` 整份剔除）→ 属"无消费者 + 提示词外泄"；调试时置 PROMPT_DEBUG_ENVELOPE=1。
 */
const promptDebugEnabled = (): boolean => process.env.PROMPT_DEBUG_ENVELOPE === '1';

/** 事件 payload 是 JSON 字符串；解析失败时原样返回文本，避免读侧因单行脏数据整体 500。 */
const safeParseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/** 消息端点统一响应载荷（流式 final 事件与非流式 JSON 共用） */
const buildMessageResultData = (result: any, synthetic: boolean): Record<string, unknown> => {
  // 幂等重放可能读到旧账本行（改造前存的是已投影载荷）：这里必须容忍缺字段，
  // 否则升级后第一次重放旧 key 就 500。
  const analysis = (result?.analysis && typeof result.analysis === 'object') ? result.analysis : {};
  if (synthetic) {
    /**
     * 合成用户（全流程 VL）载荷：只给**学生在教室里真的看得见/用得上**的东西。
     *
     * 2026-11-30 修：这里此前只回 aiResponse，导致黑盒 VL 既看不到白板/配图，
     * 也看不到检查点、课堂契约、知识看板与课末终检——行为上比真人少了半个教室。
     * 内部推理（analysis / strategies / promptDebug）仍然不下发；检查点/契约/终检
     * 统一走 `stripCheckpointAnswerKeys`，答案键不回流学习者。
     */
    const syntheticCheckpoint = result.checkpoint ? stripCheckpointAnswerKeys(result.checkpoint) : null
    const syntheticExitTicket = result.exitTicket ? stripCheckpointAnswerKeys(result.exitTicket) : null
    const syntheticLessonContract = result.lessonContract ? stripCheckpointAnswerKeys(result.lessonContract) : null
    const syntheticLessonReport = result.lessonReport ? stripCheckpointAnswerKeys(result.lessonReport) : null
    const syntheticBranch = result.branch ? stripCheckpointAnswerKeys(result.branch) : null
    return {
      aiResponse: result.aiResponse,
      shouldConfirmEnd: result.shouldConfirmEnd === true,
      endReason: result.endReason || null,
      recovered: result.recovered === true,
      // 同伴陪学（真人看得见另一位同学的消息）
      peerMessage: result.peerTriggered ? result.peerMessage || null : null,
      peerStrategy: result.peerTriggered ? result.peerStrategy || null : null,
      peerFollowUpQuestions: result.peerTriggered && Array.isArray(result.peerFollowUpQuestions) ? result.peerFollowUpQuestions : [],
      // 课堂白板：结构图 / 位置线图 / 配图（配图只给 url/caption/kind，不带生成 prompt 与服务商信息）
      images: Array.isArray(result.images)
        ? result.images.map((image: any) => ({
            url: image?.url,
            caption: image?.caption ?? null,
            kind: image?.kind ?? null,
          })).filter((image: any) => typeof image.url === 'string' && image.url)
        : [],
      diagrams: Array.isArray(result.diagrams)
        ? result.diagrams.map((diagram: any) => ({
            engine: diagram?.engine,
            code: diagram?.code,
            caption: diagram?.caption ?? null,
          })).filter((diagram: any) => typeof diagram.code === 'string' && diagram.code)
        : [],
      figures: Array.isArray(result.figures) ? result.figures : [],
      // 持久白板的学生可见面（本轮未重发 figure 时仍要告诉学习者「板上有什么」）
      board: result.board || null,
      // 知识看板（学生屏幕左侧/底部实时看到的概念与掌握度）
      knowledgePoints: Array.isArray(result.knowledgePoints) ? result.knowledgePoints : [],
      // 课堂契约 / 阶段 / 课末终检 / 支线：都是学生侧可见状态
      lessonContract: syntheticLessonContract,
      lessonReport: syntheticLessonReport,
      exitTicket: syntheticExitTicket,
      branch: syntheticBranch,
      lessonPhase: result.lessonPhase ?? null,
      supplementaryMaterial: result.supplementaryMaterial || null,
      advisory: result.advisory || null,
      checkpoint: syntheticCheckpoint,
      isCompletion: result.isCompletion === true,
      autoEnded: result.autoEnded === true,
      revision: result.revision,
      schemaVersion: 'synthetic-user-v1'
    };
  }
  return {
    aiResponse: result.aiResponse,
    analysis: buildTurnAnalysisView(analysis),
    state: {
      // 0-10 内部尺度 → 0-100 展示尺度（与 /api/state/current 一致）
      lss: Math.round((result.currentState?.lss ?? 0) * 10),
      ktl: Math.round((result.currentState?.ktl ?? 0) * 10),
      lf: Math.round((result.currentState?.lf ?? 0) * 10),
      lsb: Math.round((result.currentState?.lsb ?? 0) * 10),
    },
    strategies: Array.isArray(result.strategies) ? result.strategies : [],
    knowledgePoint: result.knowledgePoint ?? null,
    knowledgePoints: Array.isArray(result.knowledgePoints) ? result.knowledgePoints : [],
    isCompletion: result.isCompletion,
    shouldConfirmEnd: result.shouldConfirmEnd === true,
    endReason: result.endReason || null,
    recovered: result.recovered === true,
    advisory: result.advisory || null,
    peerTriggered: result.peerTriggered,
    peerMessage: result.peerMessage,
    peerStrategy: result.peerStrategy || null,
    peerFollowUpQuestions: Array.isArray(result.peerFollowUpQuestions) ? result.peerFollowUpQuestions : [],
    checkpoint: result.checkpoint || null,
    // 教学配图（owner 口径 2026-09-23：图片是一种特殊的文字）——本轮老师临场附的一张图，内联在回复里。
    // 注意：本函数是**白名单重建**，新增字段必须显式列出，否则会被静默吃掉。
    images: Array.isArray(result.images) ? result.images : [],
    // 课堂结构图（2026-09-27 双通道重构）——mermaid 源码下行，前端确定性渲染，内联在回复里。
    diagrams: Array.isArray(result.diagrams) ? result.diagrams : [],
    // 位置线图（Scope B）——结构化数值域下行，前端确定性渲染成 SVG，内联在回复里。
    figures: Array.isArray(result.figures) ? result.figures : [],
    // 教师补充材料卡片（活的 path 批次 E）——上一轮 control.supplement 的入库成果，本轮晋升下发。
    supplementaryMaterial: result.supplementaryMaterial || null,
    // 提示词调试信封默认不下发（见 promptDebugEnabled 注释）
    promptDebug: promptDebugEnabled() ? (result.promptDebug || null) : null,
    peerDebug: promptDebugEnabled() ? (result.peerDebug || null) : null,
    // 课堂契约/报告/终检/支线随回合下发（2026-11-22 走查实锤：前端本就读这四个字段更新
    // 契约卡与完成门，白名单漏列导致实时回合永远收不到，只能靠刷新后 /detail 补回）。
    // 答案键剥离与 /detail 的 teachingState 出口同一把深剥离，learners 侧不泄露裁决键。
    lessonContract: result.lessonContract ? stripCheckpointAnswerKeys(result.lessonContract) : null,
    lessonReport: result.lessonReport ? stripCheckpointAnswerKeys(result.lessonReport) : null,
    exitTicket: result.exitTicket ? stripCheckpointAnswerKeys(result.exitTicket) : null,
    branch: result.branch ? stripCheckpointAnswerKeys(result.branch) : null,
    // 课堂阶段摘要（课堂阶段协议，2026-11-26）：学生端顶部阶段条消费；协议未生效为 null
    lessonPhase: result.lessonPhase ?? null,
    revision: result.revision,
  };
};

/** 流式消息处理：SSE 逐字推送 aiResponse，final 事件带完整 MessageResult */
const handleStreamingMessage = async (
  req: any,
  res: any,
  sessionId: string,
  message: string,
  expectedRevision: number,
  interactionMeta?: InteractionMetaRecord,
  idempotencyKey?: string,
  images: LearnerTurnImage[] = []
) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  // 请求级流式意向：callPrompt 下沉层消费后按增量透传 delta/restart 事件
  const streamRequest = {
    enabled: true,
    onStream: (event: PromptStreamEvent) => {
      if (event.type === 'delta') {
        writeSseEvent(res, 'delta', { text: event.text });
      } else if (event.type === 'restart') {
        writeSseEvent(res, 'restart', { attempt: event.attempt });
      } else if (event.type === 'error') {
        writeSseEvent(res, 'error', { code: event.code, message: event.message });
      } else if (event.type === 'progress') {
        // 编排层阶段提示（2026-11-23 补充材料同轮复调）：前端「正在查阅外部资料：xxx」状态行
        writeSseEvent(res, 'progress', { stage: event.stage, topic: event.topic });
      }
    },
  };
  // 注入业务会话上下文：执行日志/瀑布按 sessionId 归组，链路可追溯
  setRequestContext({ streamRequest, sessionId, sourceEntry: 'platform' });
  const stopHeartbeat = startSseHeartbeat(res);

  try {
    const result = await aiTeachingCoordinator.processStudentMessage(sessionId, message, { expectedRevision, interactionMeta, idempotencyKey, images });
    const synthetic = req.user?.projection?.grantSource === 'synthetic';
    const data = buildMessageResultData(result, synthetic);
    // 先落幂等账本再推 final：客户端断开后重发同 key 应拿到同一结果，而不是再跑一轮。
    if (idempotencyKey) {
      await settleIdempotentOperation('complete', {
        sessionId,
        idempotencyKey,
        result: data,
        revision: typeof data.revision === 'number' ? data.revision : null,
      });
    }
    writeSseEvent(res, 'final', data);
    writeSseEvent(res, 'done', {});
  } catch (error: any) {
    const errorCode = typeof error?.code === 'string' ? error.code : 'TEACHING_MESSAGE_FAILED';
    if (idempotencyKey) {
      await settleIdempotentOperation('fail', {
        sessionId,
        idempotencyKey,
        errorCode,
      });
    }
    const { status, code, message: errorMessage } = resolveTeachingError(error, '处理消息失败');
    await recordTurnFailed(sessionId, expectedRevision, error, true);
    writeSseEvent(res, 'error', { status, code, message: errorMessage });
  } finally {
    stopHeartbeat();
    if (!res.destroyed && !res.writableEnded) res.end();
  }
};

/** 通用流式 Session 出口（开场白 / 伴学）：final 事件携带业务 data 整包 */
const handleStreamingSession = async (
  req: any,
  res: any,
  task: () => Promise<Record<string, unknown>>,
  sessionId?: string,
  /**
   * 可选前奏：在跑 task（含 LLM 回合）**之前**先推一个事件。
   * 用于"代码已经判定了对错、不必等模型讲解"的场景（走查 B-1）。
   */
  prelude?: (emit: (event: string, data: unknown) => void) => void | Promise<void>
) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const streamRequest = {
    enabled: true,
    onStream: (event: PromptStreamEvent) => {
      if (event.type === 'delta') {
        writeSseEvent(res, 'delta', { text: event.text });
      } else if (event.type === 'restart') {
        writeSseEvent(res, 'restart', { attempt: event.attempt });
      } else if (event.type === 'error') {
        writeSseEvent(res, 'error', { code: event.code, message: event.message });
      }
    },
  };
  // 注入业务会话上下文：执行日志/瀑布按 sessionId 归组，链路可追溯
  setRequestContext({ streamRequest, sessionId, sourceEntry: 'platform' });
  const stopHeartbeat = startSseHeartbeat(res);

  try {
    if (prelude) await prelude((event, data) => writeSseEvent(res, event, data));
    const data = await task();
    writeSseEvent(res, 'final', data);
    writeSseEvent(res, 'done', {});
  } catch (error: any) {
    const { status, code, message: errorMessage } = resolveTeachingError(error, '处理失败');
    writeSseEvent(res, 'error', { status, code, message: errorMessage });
  } finally {
    stopHeartbeat();
    if (!res.destroyed && !res.writableEnded) res.end();
  }
};

// 应用认证中间件
router.use(authMiddleware);

/**
 * 开始授课会话
 * POST /api/ai-teaching/tasks/:taskId/session
 */
router.post('/tasks/:taskId/session', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('开始授课会话失败:', error);
    return sendTeachingError(res, error, '开始会话失败');
  }
});

/**
 * 暂停授课会话
 * POST /api/ai-teaching/sessions/:sessionId/pause
 */
router.post('/sessions/:sessionId/pause', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('暂停授课会话失败:', error);
    return sendTeachingError(res, error, '暂停会话失败');
  }
});

/**
 * 恢复暂停的授课会话（页面切回可见时调用）
 * POST /api/ai-teaching/sessions/:sessionId/resume
 */
router.post('/sessions/:sessionId/resume', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('恢复授课会话失败:', error);
    return sendTeachingError(res, error, '恢复会话失败');
  }
});

/**
 * 调整建议处置埋点（保留 / 稍后再看 / 预览 / 确认调整…）
 * POST /api/ai-teaching/sessions/:sessionId/advisory-response
 * 轻量记账：只写 advisory.learnerResponse{action,at}，不触发任何调整执行（真动作走 replan 链）。
 */
router.post('/sessions/:sessionId/advisory-response', async (req: any, res) => {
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
      return res.status(400).json({
        success: false,
        error: { message: '无效的建议处置动作', code: 'INVALID_ADVISORY_ACTION' },
      });
    }

    const result = await teachingSessionRepository.recordAdvisoryResponse(sessionId, userId, action as AdvisoryResponseAction);
    if (result.status === 'not_found') {
      return res.status(404).json({
        success: false,
        error: { message: '会话不存在', code: 'SESSION_NOT_FOUND' },
      });
    }
    if (result.status === 'no_advisory') {
      return res.status(409).json({
        success: false,
        error: { message: '当前会话没有待处置的调整建议', code: 'ADVISORY_NOT_FOUND' },
      });
    }

    // 处置即刷新仪表盘快照：决策流按 learnerResponse 消账（快照无 TTL，不触发则旧卡挂到下一个无关事件）
    dashboardGuidanceSnapshotService.refreshInBackground(userId, 'manual');

    res.json({ success: true, data: { sessionId, action, advisory: result.advisory } });
  } catch (error: any) {
    logger.error('记录调整建议处置失败:', error);
    return sendTeachingError(res, error, '记录调整建议处置失败');
  }
});

/**
 * 重置授课会话
 * POST /api/ai-teaching/sessions/:sessionId/reset
 */
router.post('/sessions/:sessionId/reset', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('重置授课会话失败:', error);
    return sendTeachingError(res, error, '重置会话失败');
  }
});

/**
 * 处理学生消息（核心 API）
 * POST /api/ai-teaching/sessions/:sessionId/messages
 */
router.post('/sessions/:sessionId/messages', async (req: any, res) => {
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
    const synthetic = req.user?.projection?.grantSource === 'synthetic';
    if (resolveIdempotentReservation(res, reservation, wantsStream, (r) => buildMessageResultData(r, synthetic))) return;

    if (wantsStream) {
      return handleStreamingMessage(req, res, sessionId, message, expectedRevision, interactionMeta, idempotencyKey, images);
    }

    try {
      const result = await aiTeachingCoordinator.processStudentMessage(
        sessionId,
        message,
        { expectedRevision, interactionMeta, idempotencyKey, images }
      );

      const data = buildMessageResultData(result, synthetic);
      await settleIdempotentOperation('complete', {
        sessionId,
        idempotencyKey,
        result: data,
        revision: typeof data.revision === 'number' ? data.revision : null,
      });
      return res.json({ success: true, data });
    } catch (error: any) {
      const errorCode = typeof error?.code === 'string' ? error.code : 'TEACHING_MESSAGE_FAILED';
      await settleIdempotentOperation('fail', {
        sessionId,
        idempotencyKey,
        errorCode,
      });
      // 失败留痕：与流式出口同口径——非流式失败的回合也必须在会话时间线上可查（174-2）
      await recordTurnFailed(sessionId, expectedRevision, error, false);
      throw error;
    }
  } catch (error: any) {
    logger.error('处理消息失败:', error);
    return sendTeachingError(res, error, '处理消息失败');
  }
});

/**
 * 恢复续讲（resume-continue）：断线恢复后由前端「继续上课」触发，
 * 无学生新输入，后端直接跑一个纯续讲回合并返回 AI 接续开场白（SSE 流式）。
 * POST /api/ai-teaching/sessions/:sessionId/continue  body: { revision }
 */
router.post('/sessions/:sessionId/continue', async (req: any, res) => {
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
    const synthetic = req.user?.projection?.grantSource === 'synthetic';
    if (resolveIdempotentReservation(res, reservation, wantsStream, (r) => buildMessageResultData(r, synthetic))) return;

    if (wantsStream) {
      // 复用流式通道，但走 resume-continue 无输入模式
      const resumeStreamRequest = {
        enabled: true,
        onStream: (event: PromptStreamEvent) => {
          if (event.type === 'delta') {
            writeSseEvent(res, 'delta', { text: event.text });
          } else if (event.type === 'restart') {
            writeSseEvent(res, 'restart', { attempt: event.attempt });
          } else if (event.type === 'error') {
            writeSseEvent(res, 'error', { code: event.code, message: event.message });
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
        });
        const synthetic = req.user?.projection?.grantSource === 'synthetic';
        const data = buildMessageResultData(result, synthetic);
        await settleIdempotentOperation('complete', {
          sessionId,
          idempotencyKey,
          result: data,
          revision: typeof data.revision === 'number' ? data.revision : null,
        });
        writeSseEvent(res, 'final', data);
        writeSseEvent(res, 'done', {});
      } catch (error: any) {
        await settleIdempotentOperation('fail', {
          sessionId,
          idempotencyKey,
          errorCode: typeof error?.code === 'string' ? error.code : 'RESUME_CONTINUE_FAILED',
        });
        const { status, code, message: errorMessage } = resolveTeachingError(error, '恢复续讲失败');
        writeSseEvent(res, 'error', { status, code, message: errorMessage });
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
      });
      const synthetic = req.user?.projection?.grantSource === 'synthetic';
      const data = buildMessageResultData(result, synthetic);
      await settleIdempotentOperation('complete', {
        sessionId,
        idempotencyKey,
        result: data,
        revision: typeof data.revision === 'number' ? data.revision : null,
      });
      return res.json({ success: true, data });
    } catch (error: any) {
      await settleIdempotentOperation('fail', {
        sessionId,
        idempotencyKey,
        errorCode: typeof error?.code === 'string' ? error.code : 'RESUME_CONTINUE_FAILED',
      });
      throw error;
    }
  } catch (error: any) {
    logger.error('恢复续讲失败:', error);
    return sendTeachingError(res, error, '恢复续讲失败');
  }
});

/**
 * 提交理解检查
 * POST /api/ai-teaching/sessions/:sessionId/checkpoints/:checkpointId/submit
 */
router.post('/sessions/:sessionId/checkpoints/:checkpointId/submit', async (req: any, res) => {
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
    if (resolveIdempotentReservation(res, reservation, false)) return;

    try {
      const result = await aiTeachingCoordinator.submitCheckpoint(sessionId, checkpointId, {
        selectedOptionIds,
        answerText,
        ...(skip ? { skip: true } : {}),
      }, revision, idempotencyKey);
      await settleIdempotentOperation('complete', {
        sessionId,
        idempotencyKey,
        result,
        revision: typeof (result as any)?.revision === 'number' ? (result as any).revision : null,
      });
      return res.json({ success: true, data: result });
    } catch (error: any) {
      await settleIdempotentOperation('fail', {
        sessionId,
        idempotencyKey,
        errorCode: typeof error?.code === 'string' ? error.code : 'CHECKPOINT_SUBMIT_FAILED',
      });
      throw error;
    }
  } catch (error: any) {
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
router.post('/sessions/:sessionId/checkpoints/:checkpointId/submit/stream', async (req: any, res) => {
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
  } catch (error: any) {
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
  if (resolveIdempotentReservation(res, reservation, true)) return;

  await handleStreamingSession(
    req,
    res,
    async () => {
      try {
        const data = await aiTeachingCoordinator.submitCheckpoint(sessionId, checkpointId, { selectedOptionIds, answerText }, revision, idempotencyKey) as unknown as Record<string, unknown>;
        await settleIdempotentOperation('complete', {
          sessionId,
          idempotencyKey,
          result: data,
          revision: typeof (data as any)?.revision === 'number' ? (data as any).revision : null,
        });
        return data;
      } catch (error: any) {
        await settleIdempotentOperation('fail', {
          sessionId,
          idempotencyKey,
          errorCode: typeof error?.code === 'string' ? error.code : 'CHECKPOINT_SUBMIT_FAILED',
        });
        throw error;
      }
    },
    sessionId,
    async (emit) => {
      const early = await aiTeachingCoordinator.judgeCheckpointSubmission(sessionId, checkpointId, { selectedOptionIds, answerText });
      if (early) emit('judgement', early);
    }
  );
});

/**
 * 结束授课会话
 * POST /api/ai-teaching/sessions/:sessionId/end
 * 收敛为 /finalize(end_only) 的薄封装：稳定幂等 key + 统一 202 轮询契约
 */
router.post('/sessions/:sessionId/end', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('结束会话失败:', error);
    return sendTeachingError(res, error, '结束会话失败');
  }
});

/**
 * 可靠课堂结束与任务完成
 * POST /api/ai-teaching/sessions/:sessionId/finalize
 */
router.post('/sessions/:sessionId/finalize', async (req: any, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendUnauthorized(res);

    const action = req.body?.action;
    if (!['end_only', 'complete_task', 'complete_review'].includes(action)) {
      const error = new Error('缺少有效的 Finalization action');
      (error as any).code = 'FINALIZATION_ACTION_INVALID';
      throw error;
    }
    const actualMinutes = req.body?.actualMinutes;
    const subjectiveDifficulty = req.body?.subjectiveDifficulty;
    if (actualMinutes !== undefined && (!Number.isFinite(actualMinutes) || actualMinutes < 0)) {
      throw new Error('actualMinutes 无效');
    }
    if (
      subjectiveDifficulty !== undefined
      && (!Number.isFinite(subjectiveDifficulty) || subjectiveDifficulty < 1 || subjectiveDifficulty > 10)
    ) {
      throw new Error('subjectiveDifficulty 无效');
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
  } catch (error: any) {
    logger.error('Finalization 失败:', error);
    return sendTeachingError(res, error, '课堂结束处理失败');
  }
});

/**
 * 查询当前 Finalization 状态
 * GET /api/ai-teaching/sessions/:sessionId/finalization
 */
router.get('/sessions/:sessionId/finalization', async (req: any, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendUnauthorized(res);
    const result = await sessionFinalizationService.getStatus(req.params.sessionId, userId);
    return res.json({ success: true, data: result });
  } catch (error: any) {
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
router.post('/sessions/:sessionId/wrapup/regenerate', async (req: any, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return sendUnauthorized(res);

    const { sessionId } = req.params;
    await teachingSessionRepository.assertOwnership(sessionId, userId);

    const result = await startWrapupRegeneration(sessionId, { adminId: null, adminName: `learner:${userId}` });
    if (result.error) {
      return res.status(409).json({ success: false, error: result.error });
    }
    return res.json({ success: true, data: result });
  } catch (error: any) {
    logger.error('触发 wrapup 重生成失败:', error);
    return sendTeachingError(res, error, '触发总结重生成失败');
  }
});

/**
 * 获取当前学习状态
 * GET /api/ai-teaching/state
 */
router.get('/state', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('获取学习状态失败:', error);
    return sendTeachingError(res, error, '获取状态失败');
  }
});

/**
 * 获取学习状态趋势
 * GET /api/ai-teaching/trends
 */
router.get('/trends', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('获取趋势失败:', error);
    return sendTeachingError(res, error, '获取趋势失败');
  }
});

/**
 * 处理学习伙伴消息
 * POST /api/ai-teaching/sessions/:sessionId/peer/messages
 */
router.post('/sessions/:sessionId/peer/messages', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('处理学习伙伴消息失败:', error);
    return sendTeachingError(res, error, '伴学消息处理失败，请稍后重试');
  }
});

/**
 * 获取活跃会话列表
 * GET /api/ai-teaching/sessions/active
 * 支持查询参数：taskId（可选）
 */
router.get('/sessions/active', async (req: any, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { taskId } = req.query;

    const sessions = await aiTeachingCoordinator.getSessionHistory(userId);
    // 2026-11-04：可继续的课堂不止 active——离开课堂即 paused、超时待恢复为 timeout，
    // 三者都是 startSession 可恢复的状态；只认 active 会让「继续当前任务」进入的课堂在面板两档整体缺席。
    const activeSessions = sessions.filter(s => ['active', 'paused', 'timeout'].includes(s.status));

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
  } catch (error: any) {
    logger.error('获取活跃会话失败:', error);
    return sendTeachingError(res, error, '获取会话失败');
  }
});

/**
 * 获取历史授课会话列表
 * GET /api/ai-teaching/sessions/history
 */
router.get('/sessions/history', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('获取历史会话失败:', error);
    return sendTeachingError(res, error, '获取历史会话失败');
  }
});

/**
 * 获取授课会话详情
 * GET /api/ai-teaching/sessions/:sessionId/detail
 */
router.get('/sessions/:sessionId/detail', async (req: any, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return sendUnauthorized(res);
    }

    const { sessionId } = req.params;
    
    await teachingSessionRepository.assertOwnership(sessionId, userId);
    
    const session = await aiTeachingCoordinator.getSessionDetail(sessionId, userId);

    if (!session) {
      return sendTeachingError(res, new Error('会话不存在'), '获取会话详情失败');
    }

    res.json({
      success: true,
      data: session,
    });
  } catch (error: any) {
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
router.get('/sessions/:sessionId/events', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('获取会话事件失败:', error);
    return sendTeachingError(res, error, '获取会话事件失败');
  }
});

/**
 * 获取指定任务最近一次授课评估
 * GET /api/ai-teaching/tasks/:taskId/evaluation/latest
 */
router.get('/tasks/:taskId/evaluation/latest', async (req: any, res) => {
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
  } catch (error: any) {
    logger.error('获取任务评估失败:', error);
    return sendTeachingError(res, error, '获取任务评估失败');
  }
});

export default router;
