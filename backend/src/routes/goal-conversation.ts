import express, { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { authMiddleware } from '../middleware/auth.middleware';
import { logger } from '../utils/logger';
import { gatewayErrorHttpStatus } from '../utils/gateway-http-status';
import requirementOrchestrator from '../coordinators/requirement.coordinator';
import { isPathMutationConflictError } from '../services/learning/path-mutation-safety';
import { sanitizeMaterialIdsInput } from '../services/learning/goal-conversation.service';
import { reconcileGoalConversationOutput } from '../skills/goal-conversation/output-consistency';
import { resolveLearnerTopicPack } from '../services/topic-pack/topic-pack.service';
import { PromptStreamEvent, getRequestContext, runWithContext, setRequestContext, type RequestContext } from '../gateway/api-gateway/context';
import {
  readGoalIdempotencyKey,
  isGoalTaskInFlight,
  runIdempotentGoalTask
} from './goal-conversation.idempotency';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, NotFoundError, UnauthorizedError, isAppError } from '../core/app-error';
import type {
  SseEventName,
  SseDeltaEventPayload,
  SseRestartEventPayload,
  SseErrorEventPayload,
  SseDoneEventPayload,
  GoalConversationEnvelope,
} from '@wenflow/contracts';

const router = express.Router();

type JsonRecord = Record<string, unknown>;

/** 合成用户（全流程 VL）投影信封：与 agent-output-v1 并行、字段面更窄。 */
interface SyntheticGoalEnvelope {
  userVisible: string;
  control: {
    conversationId: string | null | undefined;
    stage: GoalConversationEnvelope['internal']['core']['stage'];
    isCompleted: boolean;
    learningPath: { id: string; status?: string } | null;
    terminalKind?: NonNullable<GoalConversationEnvelope['internal']['core']['terminalKind']>;
  };
  renderHints: GoalConversationEnvelope['renderHints'];
  schemaVersion: 'synthetic-user-v1';
}

type GoalResponseEnvelope = GoalConversationEnvelope | SyntheticGoalEnvelope;

interface ErrorLikeFields {
  status?: unknown;
  code?: unknown;
  message?: unknown;
  result?: unknown;
  details?: unknown;
}

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asRecord = (value: unknown): JsonRecord => (isRecord(value) ? value : {});

const errorFields = (error: unknown): ErrorLikeFields => (isRecord(error) ? error : {});

// ---- G5：LLM 计费端点按用户维度限速（额度可经环境变量调整）----
const parseRateLimitEnvValue = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};
const goalConversationUserLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: parseRateLimitEnvValue(process.env.GOAL_CONVERSATION_MAX_PER_HOUR, 60),
  message: { success: false, error: { message: '对话请求过于频繁，请稍后再试' } },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.userId || ipKeyGenerator(req.ip ?? '', 56),
});

// G5：LLM 输入长度上限（4KB），防止超长输入放大计费成本
const GOAL_INPUT_MAX_CHARS = 4096;

/**
 * 三个写入口的请求体 schema：input.text/adjustments 必填、trim 后非空且 ≤4KB
 * （与 handler 内校验同语义同文案）。其余字段只声明类型并透传：
 * materialIds 仍由 sanitizeMaterialIdsInput 清洗，meta 仍由 sanitizeMeta 清洗。
 */
const goalStartBodySchema = z.object({
  input: z.object({
    text: z.string({
      error: (iss) => (iss.input === undefined ? '学习目标不能为空' : '学习目标不能为空')
    }).trim()
      .min(1, '学习目标不能为空')
      .max(GOAL_INPUT_MAX_CHARS, `学习目标不能超过 ${GOAL_INPUT_MAX_CHARS} 字符`)
  }, {
    error: (iss) => (iss.input === undefined ? '学习目标不能为空' : '学习目标不能为空')
  }).passthrough(),
  contextMode: z.string().optional(),
  materialIds: z.array(z.unknown()).optional(),
  meta: z.unknown().optional()
}).passthrough();

const goalReplyBodySchema = z.object({
  input: z.object({
    text: z.string({
      error: (iss) => (iss.input === undefined ? '回复内容不能为空' : '回复内容不能为空')
    }).trim()
      .min(1, '回复内容不能为空')
      .max(GOAL_INPUT_MAX_CHARS, `回复内容不能超过 ${GOAL_INPUT_MAX_CHARS} 字符`)
  }, {
    error: (iss) => (iss.input === undefined ? '回复内容不能为空' : '回复内容不能为空')
  }).passthrough(),
  contextMode: z.string().optional(),
  confirmProposal: z.boolean().optional(),
  materialIds: z.array(z.unknown()).optional(),
  meta: z.unknown().optional()
}).passthrough();

const goalRegenerateBodySchema = z.object({
  adjustments: z.string({
    error: (iss) => (iss.input === undefined ? '补充内容不能为空' : '补充内容不能为空')
  }).trim()
    .min(1, '补充内容不能为空')
    .max(GOAL_INPUT_MAX_CHARS, `调整说明不能超过 ${GOAL_INPUT_MAX_CHARS} 字符`),
  contextMode: z.string().optional(),
  meta: z.unknown().optional()
}).passthrough();

const META_KEYS = ['draftMs', 'idleMsBefore', 'lastIdleMs', 'editingCount', 'deleteCount', 'charsPerSentence'] as const;

/** 清洗前端交互特征（认知负荷量测 · 前端情报层）：只保留合法数值，缺失/非法返回 undefined（absent 降级） */
function sanitizeMeta(raw: unknown): Record<string, number> | null | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const meta: Record<string, number> = {};
  let valid = false;
  for (const key of META_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      meta[key] = value;
      valid = true;
    }
  }
  return valid ? meta : undefined;
}

/** 写一条 SSE 事件。HTTP 200 已提交后无法再改状态码，业务失败统一以 event: error 带内下发。 */
const writeSseEvent = (res: Response, event: SseEventName, data: unknown) => {
  if (!res || res.destroyed || res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

/**
 * SSE 心跳：goal 规划回合（尤其首条消息触发全量规划）出首个字节可远超 90s，
 * 每 15s 写一条注释行喂客户端传输层空闲计时与上层停滞看门狗（#129——连接层
 * 此前对「已连接但整段无字节」与「真死连接」不可区分，慢回合被误判）。
 */
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const startSseHeartbeat = (res: Response) => {
  const timer = setInterval(() => {
    if (!res || res.destroyed || res.writableEnded) return;
    res.write(': hb\n\n');
  }, SSE_HEARTBEAT_INTERVAL_MS);
  return () => clearInterval(timer);
};

/**
 * 回合级硬上限（默认 180s；GOAL_TURN_TIMEOUT_MS >= 10s 时生效，超过 600s 截到 600s；低于 10s 或非法值回落 180s）：
 * 心跳只证明连接活着，不证明业务回合有进展；没有这道闸时模型/编排挂住会让 SSE 靠心跳
 * 永挂到客户端 10 分钟总闸（用户体感「卡在正在组织回复…」）。到点必须下发终态 error
 * 并结束响应，同时中止本回合的模型调用（幂等缓存随失败驱逐，重试是干净的新回合）。
 */
export const resolveGoalTurnTimeoutMs = (raw: string | undefined = process.env.GOAL_TURN_TIMEOUT_MS): number => {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 10_000 ? Math.min(parsed, 600_000) : 180_000;
};

const GOAL_TURN_TIMEOUT_MS = resolveGoalTurnTimeoutMs();

/** 统一错误映射（SSE 场景复用；422 恢复信封随 error 事件 data 下发） */
const resolveGoalError = (error: unknown, req: Request): { status: number; code: string; message: string; data?: unknown } => {
  const fields = errorFields(error);
  if (fields.status === 422 && fields.code === 'STRUCTURED_OUTPUT_INVALID' && fields.result) {
    return {
      status: 422,
      code: 'STRUCTURED_OUTPUT_INVALID',
      message: 'STRUCTURED_OUTPUT_INVALID',
      data: goalEnvelopeForRequest(req, fields.result)
    };
  }
  // 路径变更冲突：透传真实 code（如 PATH_MUTATION_HAS_LEARNING_PROGRESS / PATH_MUTATION_HAS_OPEN_SESSION）
  // 与挡路课堂清单 details。此前只在 `/regenerate` 透传，`/reply` + SSE 落到 500/INTERNAL_ERROR，
  // 用户看不到真实原因、无法按 code 自救（18 号报告 N4）。冲突文案是面向用户的，可安全回显。
  if (isPathMutationConflictError(error)) {
    return {
      status: 409,
      code: typeof error?.code === 'string' ? error.code : 'CONFLICT',
      message: error?.message || '路径变更冲突，请稍后再试',
      ...(error?.details ? { data: { details: error.details } } : {}),
    };
  }
  const raw = error instanceof Error ? error.message : String(error || '处理失败');
  // 安全加固：仅白名单消息可回显，其余一律脱敏为通用文案（防止内部错误/堆栈泄漏）
  const safe = raw === '对话会话不存在';
  return {
    status: safe ? 404 : 500,
    code: 'INTERNAL_ERROR',
    message: safe ? raw : '处理失败，请稍后重试'
  };
};

/**
 * 流式 Goal 请求处理：SSE 连接 + 注入 streamRequest（请求级流式意向）。
 * goal skill 为 JSON 输出，不产生 delta，final 事件携带完整 goal envelope。
 */
const handleStreamingGoal = async <TResult>(
  req: Request,
  res: Response,
  task: () => Promise<TResult>,
  envelope: (result: TResult) => GoalResponseEnvelope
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
        writeSseEvent(res, 'delta', { text: event.text } satisfies SseDeltaEventPayload);
      } else if (event.type === 'restart') {
        writeSseEvent(res, 'restart', { attempt: event.attempt } satisfies SseRestartEventPayload);
      } else if (event.type === 'error') {
        writeSseEvent(res, 'error', { code: event.code, message: event.message } satisfies SseErrorEventPayload);
      }
    },
  };
  setRequestContext({
    streamRequest,
    // 目标对话以 conversationId 作为会话标识，注入后执行日志/瀑布可归组追溯
    sessionId: req.params?.conversationId || undefined,
    conversationId: req.params?.conversationId || undefined,
    sourceEntry: 'platform',
  });
  // 回合级取消源：与客户端连接「解耦」——刷新/断网/离开页面导致 res close 时不再 abort 在途回合。
  // 旧行为下 acp-context 的 res.once('close') 会立刻取消模型调用并驱逐幂等缓存，前端回退/重连/
  // 刷新后只能重新调模型，已落库的尾随 user 也永远等不到回复。现在回合只在总超时或正常完成时结束，
  // 结果留在幂等缓存里供同一 key 的重放（不重复调模型）；连接仍在时 final/done 照常写出。
  const turnAbort = new AbortController();
  const turnContext: RequestContext = { ...getRequestContext(), abortSignal: turnAbort.signal, streamRequest };
  const stopHeartbeat = startSseHeartbeat(res);
  let turnTimedOut = false;
  let turnTimer: ReturnType<typeof setTimeout> | undefined;
  const taskPromise = runWithContext(turnContext, task);
  // 迟到的 rejection 不能变成 unhandledRejection（超时后 HTTP 已收尾，结果无人接收）。
  taskPromise.catch(() => undefined);
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    turnTimer = setTimeout(() => {
      turnTimedOut = true;
      turnAbort.abort();
      reject(new Error('目标规划回合超时'));
    }, GOAL_TURN_TIMEOUT_MS);
  });

  try {
    const result = await Promise.race([taskPromise, timeoutPromise]);
    writeSseEvent(res, 'final', envelope(result));
    writeSseEvent(res, 'done', {} satisfies SseDoneEventPayload);
  } catch (error) {
    if (turnTimedOut) {
      writeSseEvent(res, 'error', {
        status: 504,
        code: 'GOAL_TURN_TIMEOUT',
        message: '本轮回复超时，请重试。',
      } satisfies SseErrorEventPayload);
    } else {
      const { status, code, message, data } = resolveGoalError(error, req);
      writeSseEvent(res, 'error', {
        status,
        code,
        message,
        ...(data !== undefined ? { data } : {})
      } satisfies SseErrorEventPayload);
    }
  } finally {
    if (turnTimer) clearTimeout(turnTimer);
    stopHeartbeat();
    if (!res.destroyed && !res.writableEnded) res.end();
  }
};

function envelopeGoalConversation(result: unknown, fallbackConversationId?: string): GoalConversationEnvelope {
  const root = asRecord(result);
  const internal = asRecord(root.internal);
  const core = asRecord(internal.core);
  const goalExt = asRecord(asRecord(internal.ext).goalConversation);
  type Core = GoalConversationEnvelope['internal']['core'];
  type GoalExt = GoalConversationEnvelope['internal']['ext']['goalConversation'];

  return {
    userVisible: (root.userVisible || '') as string,
    internal: {
      core: {
        conversationId: (core.conversationId || fallbackConversationId || null) as Core['conversationId'],
        stage: (core.stage || 'understanding') as Core['stage'],
        confidence: typeof core.confidence === 'number' ? core.confidence : 0,
        isCompleted: !!core.isCompleted,
        learningPath: (core.learningPath || null) as Core['learningPath'],
        // 硬阻断终局标记透传（2026-11-05 UX 审计 P0）：core 是白名单重建，不透传该字段
        // 前端永远收不到 true，「路径已创建」假成功弹层照旧。仅 true 时携带（缺席=falsy，
        // 普通信封的公开 DTO 形状不变，routes.contract 契约测试的 toEqual 不受影响）。
        ...(core.hardBlocked === true ? { hardBlocked: true as const } : {}),
        // 终局类型（path_bound / hard_blocked / answer_only / no_path）：显式、持久，
        // 前端恢复页据此区分「路径已创建」「阻断」「无路径可继续补充」。
        ...(typeof core.terminalKind === 'string' ? { terminalKind: core.terminalKind as NonNullable<Core['terminalKind']> } : {})
      },
      ext: {
        goalConversation: {
          understanding: (goalExt.understanding || {}) as GoalExt['understanding'],
          nextQuestions: (Array.isArray(goalExt.nextQuestions) ? goalExt.nextQuestions : []) as GoalExt['nextQuestions'],
          quickReplies: (Array.isArray(goalExt.quickReplies) ? goalExt.quickReplies : []) as GoalExt['quickReplies'],
          structuredData: goalExt.structuredData as GoalExt['structuredData'],
          confirmedProposal: goalExt.confirmedProposal as GoalExt['confirmedProposal'],
          confidenceScores: goalExt.confidenceScores as GoalExt['confidenceScores'],
          // #251③：分诊结论（triageGoalResponse 产物，服务层已落 collectedData.responseTriage）
          // 此前被这条白名单重建丢掉——信封只剩 7 个 ext 字段，前端与分诊命中率遥测拿不到本轮
          // mode。仅在服务层确实产出时携带（缺席 = 该分支不适用，公开 DTO 形状不变）。
          ...(goalExt.responseTriage ? { responseTriage: goalExt.responseTriage as NonNullable<GoalExt['responseTriage']> } : {}),
          collected: (goalExt.collected || {}) as GoalExt['collected']
        }
      }
    },
    // 统一运行契约 envelope（与 agent-output-v1 并存；不破坏现有前端）
    runtimeEnvelope: (root.runtimeEnvelope || null) as GoalConversationEnvelope['runtimeEnvelope'],
    renderHints: {
      quickReplies: (Array.isArray(goalExt.quickReplies) ? goalExt.quickReplies : []) as GoalConversationEnvelope['renderHints']['quickReplies']
    },
    schemaVersion: 'agent-output-v1',
    meta: {
      source: 'goal-conversation',
      timestamp: new Date().toISOString()
    }
  };
}

function syntheticGoalEnvelope(result: unknown, fallbackConversationId?: string): SyntheticGoalEnvelope {
  const envelope = envelopeGoalConversation(result, fallbackConversationId);
  const core = envelope.internal.core;
  return {
    userVisible: envelope.userVisible,
    control: {
      conversationId: core.conversationId,
      stage: core.stage,
      isCompleted: core.isCompleted,
      learningPath: core.learningPath ? { id: core.learningPath.id, status: core.learningPath.status } : null,
      ...(typeof core.terminalKind === 'string' ? { terminalKind: core.terminalKind } : {})
    },
    renderHints: envelope.renderHints,
    schemaVersion: 'synthetic-user-v1'
  };
}

function goalEnvelopeForRequest(req: Request, result: unknown, fallbackConversationId?: string): GoalResponseEnvelope {
  return req.user?.projection?.grantSource === 'synthetic'
    ? syntheticGoalEnvelope(result, fallbackConversationId)
    : envelopeGoalConversation(result, fallbackConversationId);
}

function getInputText(body: unknown): string {
  const input = asRecord(asRecord(body).input);
  return String(input.text || '').trim();
}

function getContextMode(body: unknown): 'recent' | 'full' {
  return asRecord(body).contextMode === 'full' ? 'full' : 'recent';
}

function getConfirmProposal(body: unknown): boolean {
  return asRecord(body).confirmProposal === true;
}

/**
 * 显式挂载资料（资料跟路径生成走）：body.materialIds 净化后透传。
 * undefined=调用方未声明（存量/VL 语义）；数组（含 []）=显式口径，整包覆盖会话挂载列表。
 */
function getMaterialIds(body: unknown): string[] | undefined {
  return sanitizeMaterialIdsInput(asRecord(body).materialIds);
}

/**
 * 专题引用（学习者对专题无感，2026-12-13）：三个字段都只做形态清洗，归属由
 * `resolveLearnerTopicPack` 判定——显式 topicPackId（包设了口令也须带对 topicCode）→
 * 入口链接的 topicSlug + topicCode → 部署默认专题，取第一个成立的。
 * 非法形态按未提供处理，不让脏参数把会话变成 500。
 */
function getTopicPackId(body: unknown): string | undefined {
  const raw = asRecord(body).topicPackId;
  const id = typeof raw === 'string' ? raw.trim() : '';
  return id && id.length <= 64 ? id : undefined;
}

function getTopicSlug(body: unknown): string | undefined {
  const raw = asRecord(body).topicSlug;
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 64) : undefined;
}

function getTopicCode(body: unknown): string | undefined {
  const raw = asRecord(body).topicCode;
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 64) : undefined;
}

router.post('/start', authMiddleware, goalConversationUserLimiter, validateBody(goalStartBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    const goal = getInputText(req.body);

    if (!userId) {
      throw new UnauthorizedError('用户未认证');
    }

    if (!goal || goal.trim().length === 0) {
      throw new BadRequestError('学习目标不能为空');
    }

    if (goal.length > GOAL_INPUT_MAX_CHARS) {
      throw new BadRequestError(`学习目标不能超过 ${GOAL_INPUT_MAX_CHARS} 字符`);
    }

    const idempotencyKey = readGoalIdempotencyKey(req.headers?.['idempotency-key']);
    // 专题归属由服务端决定（学习者对专题无感）：前端只原样透传 URL 上的 ?topic=/?code=，
    // 解析不出专题 = 普通会话，不向学习者报错。
    // 合成用户（验课/黑盒）由 synthetic-projection.middleware 从 DB virtual_sessions 校验注入
    // syntheticTopicPackId，绕过发布态/口令校验以支持草稿包验课。
    const syntheticTopicPackId = req.user?.projection?.grantSource === 'synthetic'
      ? (req as Request & { syntheticTopicPackId?: string }).syntheticTopicPackId
      : undefined;
    const topicRef = {
      topicPackId: getTopicPackId(req.body),
      topicSlug: getTopicSlug(req.body),
      topicCode: getTopicCode(req.body),
    };
    const runStart = () => runIdempotentGoalTask(
      { userId, action: 'start', idempotencyKey },
      async () => {
        const effectiveTopicPackId = syntheticTopicPackId || (await resolveLearnerTopicPack(topicRef))?.scope.id;
        return requirementOrchestrator.start(userId, goal, {
          contextMode: getContextMode(req.body),
          materialIds: getMaterialIds(req.body),
          topicPackId: effectiveTopicPackId,
          // 验课通道（D1-P1-02）：合成身份注入的 topicPackId 可能是草稿/未开入口包，
          // 必须带 topicPackValidation 透传到 startConversation，否则 resolveEntryTopicPack
          // 会把包挡掉，验课跑成无专题普通会话却仍报 completed/path_ready（最坏假阳性）。
          ...(syntheticTopicPackId ? { topicPackValidation: true } : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
          // start 在落完用户消息后立刻回推会话 id：前端拿到即写 URL，刷新/断网也能回到
          // 本会话（随后 GET 快照识别 pending 回合提供「继续回复」），不再停在无 URL 的入口态。
          ...(String(req.headers?.accept || '').includes('text/event-stream')
            ? {
                onConversation: (conversationId: string) => {
                  writeSseEvent(res, 'conversation', { conversationId });
                }
              }
            : {})
        });
      }
    );

    if (String(req.headers?.accept || '').includes('text/event-stream')) {
      return handleStreamingGoal(
        req,
        res,
        runStart,
        (result) => goalEnvelopeForRequest(req, result)
      );
    }

    const result = await runStart();
    return res.json({
      success: true,
      data: goalEnvelopeForRequest(req, result)
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('开始对话失败:', error);
    const fields = errorFields(error);
    if (fields.status === 422 && fields.code === 'STRUCTURED_OUTPUT_INVALID' && fields.result) {
      next(new AppError('STRUCTURED_OUTPUT_INVALID', {
        status: 422,
        code: 'STRUCTURED_OUTPUT_INVALID',
        details: goalEnvelopeForRequest(req, fields.result)
      }));
      return;
    }
    const gateway = gatewayErrorHttpStatus(error);
    if (gateway) {
      next(new AppError(gateway.message, { status: gateway.status, code: gateway.code }));
      return;
    }
    next(new AppError('开始对话失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.post('/:conversationId/reply', authMiddleware, goalConversationUserLimiter, validateBody(goalReplyBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    const { conversationId } = req.params;
    const reply = getInputText(req.body);

    if (!userId) {
      throw new UnauthorizedError('用户未认证');
    }

    if (!reply || reply.trim().length === 0) {
      throw new BadRequestError('回复内容不能为空');
    }

    if (reply.length > GOAL_INPUT_MAX_CHARS) {
      throw new BadRequestError(`回复内容不能超过 ${GOAL_INPUT_MAX_CHARS} 字符`);
    }

    const idempotencyKey = readGoalIdempotencyKey(req.headers?.['idempotency-key']);
    const runReply = () => runIdempotentGoalTask(
      { userId, action: 'reply', conversationId, idempotencyKey },
      () => requirementOrchestrator.step(conversationId, reply, userId, {
        contextMode: getContextMode(req.body),
        confirmProposal: getConfirmProposal(req.body),
        materialIds: getMaterialIds(req.body),
        meta: sanitizeMeta(req.body?.meta),
        ...(idempotencyKey ? { idempotencyKey, idempotencyAction: 'reply' as const } : {})
      })
    );

    if (String(req.headers?.accept || '').includes('text/event-stream')) {
      return handleStreamingGoal(
        req,
        res,
        runReply,
        (result) => goalEnvelopeForRequest(req, result, conversationId)
      );
    }

    const result = await runReply();
    return res.json({
      success: true,
      data: goalEnvelopeForRequest(req, result, conversationId)
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('继续对话失败:', error);
    const fields = errorFields(error);
    if (fields.status === 422 && fields.code === 'STRUCTURED_OUTPUT_INVALID' && fields.result) {
      next(new AppError('STRUCTURED_OUTPUT_INVALID', {
        status: 422,
        code: 'STRUCTURED_OUTPUT_INVALID',
        details: goalEnvelopeForRequest(req, fields.result, req.params.conversationId)
      }));
      return;
    }
    // 路径变更冲突：与 `/regenerate` 一致地透传真实 code/details（18 号报告 N4）。
    // 前端"确认"走本端点且默认 SSE；后端若把它降级为 500/INTERNAL_ERROR，用户看不到真实冲突与挡路课堂。
    if (isPathMutationConflictError(error)) {
      next(new AppError(error?.message || '路径变更冲突，请稍后再试', {
        status: 409,
        code: typeof error?.code === 'string' ? error.code : 'CONFLICT',
        ...(error?.details ? { details: error.details } : {})
      }));
      return;
    }
    const gateway = gatewayErrorHttpStatus(error);
    if (gateway) {
      next(new AppError(gateway.message, { status: gateway.status, code: gateway.code }));
      return;
    }
    if (fields.message === '对话会话不存在') {
      next(new NotFoundError(fields.message));
      return;
    }
    next(new AppError('继续对话失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.post('/:conversationId/regenerate', authMiddleware, goalConversationUserLimiter, validateBody(goalRegenerateBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    const { conversationId } = req.params;
    const adjustments = typeof req.body?.adjustments === 'string' ? req.body.adjustments.trim() : undefined;

    if (!userId) {
      throw new UnauthorizedError('用户未认证');
    }

    if (!adjustments) {
      throw new BadRequestError('补充内容不能为空');
    }

    if (adjustments.length > GOAL_INPUT_MAX_CHARS) {
      throw new BadRequestError(`调整说明不能超过 ${GOAL_INPUT_MAX_CHARS} 字符`);
    }

    // 用户侧「再补充点信息」= 一次**普通回合**：只更新方案（understanding / confirmedProposal）、
    // 停在 proposing，等用户显式确认后才生成路径（见 README.md 的「先问清问题，再生成路径」与「目标澄清」说明）。**本入口不再同步生成路径**。
    // 说明（审计 §1.1）：`regeneratePath` 有两个消费方——真实用户（本入口）与虚拟学习者的
    // path-review→replan（`simulation.coordinator` 直调 service）。同步生成是**虚拟侧**所需
    // （它紧接着要读 learningPath.id），因此按**入口分流**：本入口走 step()，虚拟侧保持直调不变。
    const idempotencyKey = readGoalIdempotencyKey(req.headers?.['idempotency-key']);
    const runRegenerate = () => runIdempotentGoalTask(
      { userId, action: 'regenerate', conversationId, idempotencyKey },
      () => requirementOrchestrator.step(conversationId, adjustments, userId, {
        contextMode: getContextMode(req.body),
        meta: sanitizeMeta(req.body?.meta),
        ...(idempotencyKey ? { idempotencyKey, idempotencyAction: 'regenerate' as const } : {})
      })
    );

    if (String(req.headers?.accept || '').includes('text/event-stream')) {
      return handleStreamingGoal(
        req,
        res,
        runRegenerate,
        (result) => goalEnvelopeForRequest(req, result, conversationId)
      );
    }

    const result = await runRegenerate();
    return res.json({
      success: true,
      data: goalEnvelopeForRequest(req, result, conversationId)
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('补充方案失败:', error);
    const fields = errorFields(error);
    // 409 必须**透传真实 code**（与 learning.ts 的 sendPathMutationConflict 一致）。
    // 旧实现把所有 409 一律改写成 PATH_GENERATION_RUN_CHANGED「路径正在生成中」，
    // 于是 PATH_MUTATION_HAS_LEARNING_PROGRESS 等真实冲突被误报，用户反复重试且监控按错 code 分支（审计 §1.2）。
    if (isPathMutationConflictError(error) || fields.code === 'PATH_GENERATION_RUN_CHANGED' || fields.status === 409) {
      const code = typeof fields.code === 'string' && fields.code ? fields.code : 'CONFLICT';
      const errorMessage = typeof fields.message === 'string' && fields.message ? fields.message : undefined;
      const message = code === 'PATH_GENERATION_RUN_CHANGED'
        ? '路径正在生成中，请稍后再试'
        : (errorMessage || '路径变更冲突，请稍后再试');
      next(new AppError(message, {
        status: 409,
        code,
        ...(fields.details ? { details: fields.details } : {})
      }));
      return;
    }
    const gateway = gatewayErrorHttpStatus(error);
    if (gateway) {
      next(new AppError(gateway.message, { status: gateway.status, code: gateway.code }));
      return;
    }
    if (fields.message === '对话会话不存在') {
      next(new NotFoundError(fields.message));
      return;
    }
    next(new AppError('重新生成路径失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.delete('/:conversationId', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    const { conversationId } = req.params;

    if (!userId) {
      throw new UnauthorizedError('用户未认证');
    }

    await requirementOrchestrator.reset(conversationId, userId);
    return res.json({ success: true, message: '目标对话已删除，已生成的学习路径会保留' });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('重置对话失败:', error);
    const fields = errorFields(error);
    if (fields.message === '对话会话不存在') {
      next(new NotFoundError(fields.message));
      return;
    }
    next(new AppError('重置对话失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.get('/:conversationId', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    const { conversationId } = req.params;

    if (!userId) {
      throw new UnauthorizedError('用户未认证');
    }

    const conversation = await requirementOrchestrator.getConversation(conversationId, userId);
    // 可恢复回合的实时态：同进程幂等缓存里仍有 in-flight 任务 = 仍在生成；否则 = 已失败待重试。
    if (conversation?.pendingTurn) {
      const pending = conversation.pendingTurn as { idempotencyKey?: string; action?: string; status?: string };
      const action = pending.action === 'start' ? 'start' : pending.action === 'regenerate' ? 'regenerate' : 'reply';
      pending.status = isGoalTaskInFlight({
        userId,
        action,
        conversationId: action === 'start' ? null : conversationId,
        idempotencyKey: pending.idempotencyKey
      }) ? 'generating' : 'failed';
    }
    if (req.user?.projection?.grantSource === 'synthetic') {
      return res.json({
        success: true,
        data: {
          // #213/#221：userVisible 是「用户可见的结果」，由 getConversation 按状态重建
          // （进行中 = 最后一条 AI 回复；已完成 = 路径文案或硬阻断拒绝文案；无文案为 null）。
          // 不再用「会话详情获取成功」这类 HTTP 占位串兜底。
          userVisible: conversation.userVisible,
          control: {
            conversationId,
            stage: conversation.stage,
            isCompleted: conversation.status === 'completed',
            learningPath: conversation.learningPath
              ? { id: conversation.learningPath.id, status: conversation.learningPath.status }
              : null,
            terminalKind: conversation.terminalKind || null
          },
          visibleMessages: conversation.messages || [],
          renderHints: {},
          schemaVersion: 'synthetic-user-v1'
        }
      });
    }
    // 读侧一致性收敛（2026-11-26）：存量快照里模型当年写出的「五站」/默认时间，
    // 不再原样透出——结构（key_stages）与「来源是 default」才是真值。
    const restored = reconcileGoalConversationOutput({
      reply: conversation.userVisible || '',
      quickReplies: [],
      understanding: conversation.understanding || {},
      confirmedProposal: conversation.confirmedProposal || null,
      stage: 'ready',
    });
    return res.json({
      success: true,
      data: {
        // 同上：占位串不再进入 data.userVisible（null = 本次快照没有可展示的终局文案）。
        userVisible: conversation.userVisible ? restored.reply : conversation.userVisible,
        internal: {
          core: {
            conversationId,
            stage: conversation.stage,
            confidence: conversation.confidence,
            isCompleted: conversation.status === 'completed',
            learningPath: conversation.learningPath || null,
            // 硬阻断终局标记透传（2026-11-05 UX 审计 P0）：重进已完成会话的恢复信封
            // 与确认回合的 final 信封同口径，缺省一律 false
            hardBlocked: conversation.hardBlocked === true,
            // 显式终局类型（持久化在 collectedData）：恢复页据此决定展示成功/阻断/可继续补充
            terminalKind: conversation.terminalKind || null
          },
          ext: {
            goalConversation: {
              understanding: restored.understanding,
              nextQuestions: conversation.nextQuestions || [],
              quickReplies: [],
              structuredData: conversation.structuredData || null,
              confirmedProposal: conversation.confirmedProposal || null,
              confidenceScores: conversation.confidenceScores || null,
              // #251③：恢复信封同样透出分诊结论（与 POST /reply 的 final 信封同口径），
              // 否则用户重进已完成会话时前端拿不到本轮 responseTriage.mode。
              ...(conversation.responseTriage ? { responseTriage: conversation.responseTriage } : {}),
              // 显式挂载口径与专题归属（恢复信封）：前端据此还原挂载状态与专题入口条，
              // 缺此两者会把有挂载的会话读成「未声明」，重进后挂载状态被静默重置。
              materialIds: conversation.materialIds ?? null,
              topicPackId: conversation.topicPackId ?? null,
              collected: conversation.collected || {}
            }
          }
        },
        renderHints: {},
        schemaVersion: 'agent-output-v1',
        meta: {
          source: 'goal-conversation',
          timestamp: new Date().toISOString(),
          messages: conversation.messages || [],
          // 尾随 user 且没有 AI 回复的可恢复回合（用户消息已落库、回复未完成/仍在生成）：
          // 前端据此展示「继续回复/重试」出口，并复用同一幂等键，不重复落用户消息/不重复调模型。
          pendingTurn: conversation.pendingTurn || null
        }
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('获取对话会话失败:', error);
    const fields = errorFields(error);
    if (fields.message === '对话会话不存在') {
      next(new NotFoundError(fields.message));
      return;
    }
    next(new AppError('获取对话会话失败，请稍后重试', { status: 500, expose: true }));
  }
});

export default router;
