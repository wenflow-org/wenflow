import { Router, type Request, type Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import aiTeachingCoordinator from '../services/ai-teaching/AITeachingCoordinator';
import learningStateService from '../services/learning/learning-state.service';
import { authMiddleware } from '../middleware/auth.middleware';
import { logger } from '../utils/logger';
import { AppError, UnauthorizedError, ValidationError } from '../core/app-error';
import { gatewayErrorHttpStatus } from '../utils/gateway-http-status';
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
import { PromptStreamEvent, type StreamRequest, setRequestContext, getRequestContext } from '../gateway/api-gateway/context';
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
import type {
  SseEventName,
  SseDeltaEventPayload,
  SseRestartEventPayload,
  SseProgressEventPayload,
  SseErrorEventPayload,
  SseDoneEventPayload,
  SseFinalEventPayload,
} from '@wenflow/contracts';


export const parseRateLimitEnvValue = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * 授课消息用户级限流（每消息触发 1-2 次 LLM 调用，按 userId 键控，未登录按 IP 兜底）
 */
export const teachingMessagesUserLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: parseRateLimitEnvValue(process.env.TEACHING_MESSAGES_MAX_PER_HOUR, 60),
  message: { success: false, error: { message: '消息发送过于频繁，请稍后重试', code: 'RATE_LIMITED', status: 429 } },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.userId || ipKeyGenerator(req.ip ?? '', 56),
});

/**
 * 学习者单条消息的应用级上限（#224）。
 * 口径与前端输入框一致：frontend/src/views/learner/V2LearningPage.vue 的编辑器与编辑态
 * textarea 均为 maxlength=800、计数显示 "x / 800"。前端拦的是产品层，这里拦 API 层，
 * 防止绕过前端直接打接口把整段文本送进模型并落库（每条消息会触发 1-2 次 LLM 调用）。
 * 注意这是业务上限，不是传输层上限（bootstrap/http-app.ts 的 express.json({ limit: '2mb' })）。
 */
export const TEACHING_MESSAGE_MAX_CHARS = 800;

export const parseExpectedRevision = (value: unknown): number | undefined => {
  return Number.isInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
};

export const requireExpectedRevision = (value: unknown): number => {
  const revision = parseExpectedRevision(value);
  if (revision === undefined) {
    const error = new Error('缺少有效的课堂 revision');
    (error as { code?: string }).code = 'TEACHING_REVISION_REQUIRED';
    throw error;
  }
  return revision;
};

const META_KEYS = ['draftMs', 'idleMsBefore', 'lastIdleMs', 'editingCount', 'deleteCount', 'charsPerSentence'] as const;

/**
 * 清洗前端交互特征（认知负荷量测 · 前端情报层）。
 * 只保留合法数值字段；meta 缺失/非法时返回 undefined（走 absent 降级路径）。
 */
export function sanitizeInteractionMeta(raw: unknown): InteractionMetaRecord | undefined {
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

export function sanitizeLearnerImages(raw: unknown): LearnerTurnImage[] {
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

export const requireIdempotencyKey = (value: unknown): string => {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    // 2026-10-22（机械过滤审计 A 类）：格式拒绝补日志（旧客户端带中文/#/超长的 key 一眼可见）。
    logger.warn('[ai-teaching] Idempotency-Key 格式拒绝', {
      reason: !key ? 'missing' : key.length > 128 ? 'too_long' : 'invalid_chars',
      sample: typeof value === 'string' ? value.slice(0, 32) : typeof value,
    });
    const error = new Error('缺少有效的 Idempotency-Key');
    (error as { code?: string }).code = 'FINALIZATION_IDEMPOTENCY_KEY_REQUIRED';
    throw error;
  }
  return key;
};

/**
 * 回合写入的幂等占位结果处理。返回 true 表示已经把响应写出去（重放或在途），
 * 调用方应立即 return；false 表示本次请求拿到了处理权，继续执行业务。
 */
export const resolveIdempotentReservation = (
  res: Response,
  reservation: Awaited<ReturnType<typeof reserveTeachingOperation>>,
  wantsStream: boolean,
  projectReplay?: (result: Record<string, unknown>) => Record<string, unknown>
): boolean => {
  if (reservation.kind === 'in_flight') {
    res.setHeader('Retry-After', '2');
    throw new AppError('该请求仍在处理中，请等待完成后重试同一 Idempotency-Key', {
      status: 409,
      code: 'TEACHING_MESSAGE_IN_FLIGHT',
      details: { startedAt: reservation.startedAt.toISOString() },
    });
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
export const settleIdempotentOperation = async (
  action: 'complete' | 'fail',
  args: {
    sessionId: string;
    idempotencyKey: string;
    /** reserve/takeover 返回的 fencing token；旧 attempt 的迟到结算写 0 行 */
    attemptToken?: string;
    result?: Record<string, unknown>;
    revision?: number | null;
    errorCode?: string;
  }
): Promise<void> => {
  try {
    if (action === 'complete') {
      await completeTeachingOperation({
        sessionId: args.sessionId,
        idempotencyKey: args.idempotencyKey,
        attemptToken: args.attemptToken,
        result: args.result || {},
        revision: args.revision ?? null,
      });
    } else {
      await failTeachingOperation({
        sessionId: args.sessionId,
        idempotencyKey: args.idempotencyKey,
        attemptToken: args.attemptToken,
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

export const resolveTeachingError = (error: unknown, fallbackMessage: string): { status: number; code: string; message: string } => {
  const errorRecord = error && typeof error === 'object'
    ? error as { status?: unknown; code?: unknown }
    : null;
  const message = error instanceof Error ? error.message : String(error || fallbackMessage);
  const hasExplicitClientStatus = typeof errorRecord?.status === 'number'
    && Number.isInteger(errorRecord.status)
    && errorRecord.status >= 400
    && errorRecord.status < 500;
  let status = hasExplicitClientStatus ? errorRecord.status as number : 500;
  const rawCode = errorRecord?.code;
  let code = typeof rawCode === 'string' && rawCode.trim().length > 0 ? rawCode : 'INTERNAL_ERROR';

  // 类型化错误码优先于中文文案启发式，避免修改错误提示语意外改变 HTTP 状态码契约
  if (hasExplicitClientStatus && code !== 'INTERNAL_ERROR') {
    return { status, code, message };
  }

  // 网关已分类错误（429/配额/鉴权/地址配置/超时/非 JSON）：按语义状态码与可操作文案透出，
  // 不能被下方中文文案启发式吞成 500 + 通用 fallback。仅「未识别」的错误继续回落 500。
  const gateway = gatewayErrorHttpStatus(error);
  if (gateway) {
    return gateway;
  }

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

export const sendTeachingError = (res: Response, error: unknown, fallbackMessage: string) => {
  const { status, code, message } = resolveTeachingError(error, fallbackMessage);
  const details = error instanceof AppError
    && error.details
    && typeof error.details === 'object'
    && !Array.isArray(error.details)
    ? error.details as Record<string, unknown>
    : {};
  return res.status(status).json({
    success: false,
    error: {
      ...details,
      message,
      code,
      status
    }
  });
};

/** 回合失败留痕（174-2）：此前时间线上只有 turn.committed。失败不推进 revision → 记基线 revision；流式/非流式共用。 */
export const recordTurnFailed = (sessionId: string, revision: number, error: unknown, streamed: boolean) => {
  const { code, message } = resolveTeachingError(error, '处理消息失败');
  return recordSessionEvent({ sessionId, kind: 'turn.failed', actor: 'system', status: 'failed', revision, payload: { code, message, streamed } });
};

export const sendUnauthorized = (_res: unknown) => {
  throw new UnauthorizedError('未登录');
};

export const sendValidationError = (_res: unknown, message: string) => {
  throw new ValidationError(message);
};

/**
 * 写一条 SSE 事件。HTTP 200 已提交后无法再改状态码，
 * 业务失败统一以 event: error 带内下发。
 * 事件名/载荷以 `@wenflow/contracts` 的 SSE DTO 为准（运行时不引入契约模块）。
 */
export const writeSseEvent = (res: Response, event: SseEventName, data: unknown) => {
  if (!res || res.destroyed || res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

/**
 * SSE 心跳：LLM 长生成期间（teaching-turn 为 JSON 输出，final 前可整段无字节，实测 2~3 分钟）
 * 每 15s 写一条注释行。SSE 注释对事件解析不可见，但任何字节都会喂客户端传输层空闲计时
 * 与上层停滞看门狗（#128：健康慢回合此前在 90s 被看门狗整段误杀，CALLER_ABORTED）。
 */
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
export const startSseHeartbeat = (res: Response) => {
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
export const promptDebugEnabled = (): boolean => process.env.PROMPT_DEBUG_ENVELOPE === '1';

/** 事件 payload 是 JSON 字符串；解析失败时原样返回文本，避免读侧因单行脏数据整体 500。 */
export const safeParseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/** 消息端点统一响应载荷（流式 final 事件与非流式 JSON 共用） */
export const buildMessageResultData = (result: Record<string, unknown>, synthetic: boolean): Record<string, unknown> => {
  // 幂等重放可能读到旧账本行（改造前存的是已投影载荷）：这里必须容忍缺字段，
  // 否则升级后第一次重放旧 key 就 500。
  const analysis = (result?.analysis && typeof result.analysis === 'object')
    ? result.analysis as Record<string, unknown>
    : {};
  if (synthetic) {
    /**
     * 合成用户（全流程 VL）载荷：只给**学生在教室里真的看得见/用得上**的东西。
     *
     * 2026-11-30 修：这里此前只回 aiResponse，导致黑盒 VL 既看不到白板/配图，
     * 也看不到检查点、课堂契约、知识看板与课末终检——行为上比真人少了半个教室。
     * 内部推理（analysis / strategies / promptDebug）仍然不下发；检查点/契约/终检
     * 统一走 `stripCheckpointAnswerKeys`，答案键不回流学习者。
     */
    const syntheticCheckpoint = result.checkpoint ? stripCheckpointAnswerKeys(result.checkpoint as object) : null
    const syntheticExitTicket = result.exitTicket ? stripCheckpointAnswerKeys(result.exitTicket as object) : null
    const syntheticLessonContract = result.lessonContract ? stripCheckpointAnswerKeys(result.lessonContract as object) : null
    const syntheticLessonReport = result.lessonReport ? stripCheckpointAnswerKeys(result.lessonReport as object) : null
    const syntheticBranch = result.branch ? stripCheckpointAnswerKeys(result.branch as object) : null
    /**
     * 收束确认面板（2026-12-10）：合成用户和真人看到的是同一张卡。
     * 此前白名单漏了这一项，虚拟学习者整局都收不到面板，runner 只能退回
     * 「自评做完 + 别问了」结算——等于没看卡就被扣成完成（走查实锤）。
     */
    const closureProposal = result.closureProposal as Record<string, unknown> | null | undefined
    const syntheticClosureProposal = result.closureProposal
      ? {
          kind: closureProposal?.kind,
          title: closureProposal?.title,
          lines: Array.isArray(closureProposal?.lines) ? closureProposal.lines : [],
          revision: closureProposal?.revision,
        }
      : null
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
        ? result.images.map((rawImage: unknown) => {
            const image = (rawImage && typeof rawImage === 'object' ? rawImage : {}) as Record<string, unknown>;
            return {
              url: image.url,
              caption: image.caption ?? null,
              kind: image.kind ?? null,
            };
          }).filter((image) => typeof image.url === 'string' && image.url)
        : [],
      diagrams: Array.isArray(result.diagrams)
        ? result.diagrams.map((rawDiagram: unknown) => {
            const diagram = (rawDiagram && typeof rawDiagram === 'object' ? rawDiagram : {}) as Record<string, unknown>;
            return {
              engine: diagram.engine,
              code: diagram.code,
              caption: diagram.caption ?? null,
            };
          }).filter((diagram) => typeof diagram.code === 'string' && diagram.code)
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
      closureProposal: syntheticClosureProposal,
      isCompletion: result.isCompletion === true,
      autoEnded: result.autoEnded === true,
      revision: result.revision,
      schemaVersion: 'synthetic-user-v1'
    };
  }
  const currentState = result.currentState as {
    lss?: number;
    ktl?: number;
    lf?: number;
    lsb?: number;
  } | null | undefined;
  return {
    aiResponse: result.aiResponse,
    analysis: buildTurnAnalysisView(analysis),
    state: {
      // 0-10 内部尺度 → 0-100 展示尺度（与 /api/state/current 一致）
      lss: Math.round((currentState?.lss ?? 0) * 10),
      ktl: Math.round((currentState?.ktl ?? 0) * 10),
      lf: Math.round((currentState?.lf ?? 0) * 10),
      lsb: Math.round((currentState?.lsb ?? 0) * 10),
    },
    strategies: Array.isArray(result.strategies) ? result.strategies : [],
    knowledgePoint: result.knowledgePoint ?? null,
    knowledgePoints: Array.isArray(result.knowledgePoints) ? result.knowledgePoints : [],
    isCompletion: result.isCompletion,
    closureProposal: result.closureProposal ?? null,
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
    // 持久白板的学生可见面（2026-12-03：与虚拟学习者同口径下发一等 board 状态，前端不再倒翻历史消息）
    board: result.board || null,
    // 教师补充材料卡片（活的 path 批次 E）——上一轮 control.supplement 的入库成果，本轮晋升下发。
    supplementaryMaterial: result.supplementaryMaterial || null,
    // 提示词调试信封默认不下发（见 promptDebugEnabled 注释）
    promptDebug: promptDebugEnabled() ? (result.promptDebug || null) : null,
    peerDebug: promptDebugEnabled() ? (result.peerDebug || null) : null,
    // 课堂契约/报告/终检/支线随回合下发（2026-11-22 走查实锤：前端本就读这四个字段更新
    // 契约卡与完成门，白名单漏列导致实时回合永远收不到，只能靠刷新后 /detail 补回）。
    // 答案键剥离与 /detail 的 teachingState 出口同一把深剥离，learners 侧不泄露裁决键。
    lessonContract: result.lessonContract ? stripCheckpointAnswerKeys(result.lessonContract as object) : null,
    lessonReport: result.lessonReport ? stripCheckpointAnswerKeys(result.lessonReport as object) : null,
    exitTicket: result.exitTicket ? stripCheckpointAnswerKeys(result.exitTicket as object) : null,
    branch: result.branch ? stripCheckpointAnswerKeys(result.branch as object) : null,
    // 课堂阶段摘要（课堂阶段协议，2026-11-26）：学生端顶部阶段条消费；协议未生效为 null
    lessonPhase: result.lessonPhase ?? null,
    revision: result.revision,
  };
};

/** 流式消息处理：SSE 逐字推送 aiResponse，final 事件带完整 MessageResult */
export const handleStreamingMessage = async (
  req: Request,
  res: Response,
  sessionId: string,
  message: string,
  expectedRevision: number,
  interactionMeta?: InteractionMetaRecord,
  idempotencyKey?: string,
  images: LearnerTurnImage[] = [],
  idempotencyAttemptToken?: string
) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  // 请求级流式意向：callPrompt 下沉层消费后按增量透传 delta/restart 事件
  const streamRequest: {
    enabled: boolean;
    onStream: (event: PromptStreamEvent) => void;
    consumed?: boolean;
    replyStreamed?: boolean;
    pendingBackgroundTasks?: Array<Promise<unknown>>;
  } = {
    enabled: true,
    onStream: (event: PromptStreamEvent) => {
      if (event.type === 'delta') {
        writeSseEvent(res, 'delta', { text: event.text } satisfies SseDeltaEventPayload);
      } else if (event.type === 'restart') {
        writeSseEvent(res, 'restart', { attempt: event.attempt } satisfies SseRestartEventPayload);
      } else if (event.type === 'error') {
        writeSseEvent(res, 'error', { code: event.code, message: event.message } satisfies SseErrorEventPayload);
      } else if (event.type === 'progress') {
        // 编排层阶段提示（2026-11-23 补充材料同轮复调）：前端「正在查阅外部资料：xxx」状态行
        writeSseEvent(res, 'progress', { stage: event.stage, topic: event.topic } satisfies SseProgressEventPayload);
      } else if (event.type === 'board') {
        // 异步生成式白板就绪事件（在 final 解锁输入框后通过同一 SSE 通道推送）
        writeSseEvent(res, 'board', { board: event.board, sessionId: event.sessionId, taskId: event.taskId });
      }
    },
  };
  // 注入业务会话上下文：执行日志/瀑布按 sessionId 归组，链路可追溯
  setRequestContext({ streamRequest, sessionId, sourceEntry: 'platform' });
  const stopHeartbeat = startSseHeartbeat(res);

  try {
    const result = await aiTeachingCoordinator.processStudentMessage(sessionId, message, {
      expectedRevision,
      interactionMeta,
      idempotencyKey,
      idempotencyAttemptToken,
      images,
    });
    const synthetic = req.user?.projection?.grantSource === 'synthetic';
    const data = buildMessageResultData(result, synthetic);
    // 先落幂等账本再推 final：客户端断开后重发同 key 应拿到同一结果，而不是再跑一轮。
    if (idempotencyKey) {
      await settleIdempotentOperation('complete', {
        sessionId,
        idempotencyKey,
        attemptToken: idempotencyAttemptToken,
        result: data,
        revision: typeof data.revision === 'number' ? data.revision : null,
      });
    }
    writeSseEvent(res, 'final', data satisfies SseFinalEventPayload);
    // 若本轮触发了异步生成式白板（visual-canvas），先推 final 让前端立刻解锁输入框，
    // 再保持 SSE 静默等待异步白板推送 `event: board`，全部收尾后写出 `done`。
    if (Array.isArray(streamRequest.pendingBackgroundTasks) && streamRequest.pendingBackgroundTasks.length > 0 && !res.destroyed && !res.writableEnded) {
      await Promise.allSettled(streamRequest.pendingBackgroundTasks);
    }
    writeSseEvent(res, 'done', {} satisfies SseDoneEventPayload);
  } catch (error) {
    const errorCode = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : 'TEACHING_MESSAGE_FAILED';
    if (idempotencyKey) {
      await settleIdempotentOperation('fail', {
        sessionId,
        idempotencyKey,
        attemptToken: idempotencyAttemptToken,
        errorCode,
      });
    }
    const { status, code, message: errorMessage } = resolveTeachingError(error, '处理消息失败');
    await recordTurnFailed(sessionId, expectedRevision, error, true);
    writeSseEvent(res, 'error', { status, code, message: errorMessage } satisfies SseErrorEventPayload);
  } finally {
    stopHeartbeat();
    if (!res.destroyed && !res.writableEnded) res.end();
  }
};

/** 通用流式 Session 出口（开场白 / 伴学）：final 事件携带业务 data 整包 */
export const handleStreamingSession = async (
  req: Request,
  res: Response,
  task: () => Promise<Record<string, unknown>>,
  sessionId?: string,
  /**
   * 可选前奏：在跑 task（含 LLM 回合）**之前**先推一个事件。
   * 用于"代码已经判定了对错、不必等模型讲解"的场景（走查 B-1）。
   */
  prelude?: (emit: (event: SseEventName, data: unknown) => void) => void | Promise<void>
) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const streamRequest: StreamRequest = {
    enabled: true,
    onStream: (event: PromptStreamEvent) => {
      if (event.type === 'delta') {
        writeSseEvent(res, 'delta', { text: event.text } satisfies SseDeltaEventPayload);
      } else if (event.type === 'restart') {
        writeSseEvent(res, 'restart', { attempt: event.attempt } satisfies SseRestartEventPayload);
      } else if (event.type === 'error') {
        writeSseEvent(res, 'error', { code: event.code, message: event.message } satisfies SseErrorEventPayload);
      } else if (event.type === 'board') {
        writeSseEvent(res, 'board', { board: event.board, sessionId: event.sessionId, taskId: event.taskId });
      }
    },
  };
  // 注入业务会话上下文：执行日志/瀑布按 sessionId 归组，链路可追溯
  setRequestContext({ streamRequest, sessionId, sourceEntry: 'platform' });
  const stopHeartbeat = startSseHeartbeat(res);

  try {
    if (prelude) await prelude((event, data) => writeSseEvent(res, event, data));
    const data = await task();
    writeSseEvent(res, 'final', data satisfies SseFinalEventPayload);
    // 若本轮触发了异步生成式白板（visual-canvas），先推 final 让前端立刻解锁输入框，
    // 再保持 SSE 静默等待异步白板推送 `event: board`，全部收尾后写出 `done`。
    if (Array.isArray(streamRequest.pendingBackgroundTasks) && streamRequest.pendingBackgroundTasks.length > 0 && !res.destroyed && !res.writableEnded) {
      await Promise.allSettled(streamRequest.pendingBackgroundTasks);
    }
    writeSseEvent(res, 'done', {} satisfies SseDoneEventPayload);
  } catch (error) {
    const { status, code, message: errorMessage } = resolveTeachingError(error, '处理失败');
    writeSseEvent(res, 'error', { status, code, message: errorMessage } satisfies SseErrorEventPayload);
  } finally {
    stopHeartbeat();
    if (!res.destroyed && !res.writableEnded) res.end();
  }
};

/** 错误对象上的 code 字段（保持旧有可选链读取语义，避免手写宽类型）。 */
export const readErrorCode = (error: unknown, fallback: string): string => {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : fallback;
};

/** 从业务结果中安全读取数字 revision（缺失/非数字回落 null）。 */
export const readRevision = (value: unknown): number | null => {
  const revision = (value as { revision?: unknown } | null | undefined)?.revision;
  return typeof revision === 'number' ? revision : null;
};

// 应用认证中间件
