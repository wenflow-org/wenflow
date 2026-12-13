import { createHash, randomUUID } from 'crypto';
import { logger } from '../../utils/logger';
import { redactLogValue } from '../../utils/secret-redaction';
import { ResolvedRoute, ChatRequest, ChatResponse, ExecutionContext, ChatMessageContent, messagesHaveImages } from './types';
import { getDefaultAIRequestTimeoutMs } from '../../services/agentRequestTimeout.service';
import { buildThinkingPolicy, type ReasoningEffort, type ThinkingMode } from './thinking-policy';
import { getModelDefinition, providerSupportsSystemRole, resolveModelRef, resolvePromptCacheMode, supportsVision } from '../../config/models.config';
import { getModelMaxParallelRequests, releaseSlot, tryAcquireSlot } from './model-concurrency';
import { safeHttpRequest, safeHttpStreamRequest, SafeHttpBodyLimitError, UnsafeUrlError } from '../../utils/safe-http';
import { isEncryptedSecret } from '../../utils/secret-crypto';
import { telemetryWriter } from '../../services/telemetry-writer.service';
import { GatewayExecutionError, parseRetryAfterMs } from './failure-classification';
import { consumeUpstreamAttempt, createRetryBudget, RETRY_BUDGET_HARD_LIMITS } from './retry-budget';
import { hoistLlmParamsFromContext } from '../../services/resolve-llm-call-params';
import { SseParser } from '../../utils/sse-parser';
import { applyAnthropicCacheBreakpoints, renderWireMessages, resolveSystemPromptFoldPolicy } from './wire-format';
import { applyThinkingPolicyToBody, resolveChatCompletionsUrl } from './chat-protocol-adapter';
export { foldSystemMessagesIntoUser, resolveSystemPromptFoldPolicy } from './wire-format';

/**
 * 单次上游 attempt 的超时硬上限。
 * 与平台可靠性配置（`RETRY_BUDGET_HARD_LIMITS.maxRequestTimeoutMs`）保持**单一来源**，
 * 避免出现「配置宣称 600s、执行器截断 300s」的口径矛盾（见 doc/MODEL_GATEWAY_DESIGN.md §4.5）。
 */
const MAX_SINGLE_ATTEMPT_TIMEOUT_MS = RETRY_BUDGET_HARD_LIMITS.maxRequestTimeoutMs;
/**
 * 流式响应的空闲超时：两次数据块间隔超过该值即判定超时（收到数据就重置）。
 *
 * 2026-12-09 由 60s 放宽到 120s。上游并不稳定：近 30 天 1873 次成功调用里 186 次首字 >30s、
 * 72 次 >60s（推理阶段时不时整段静默）。旧值会把这类「只是慢、没死」的流判成超时，
 * 白白重试一次；120s 仍能在 2 分钟无数据时认定连接已死。LLM_STREAM_IDLE_TIMEOUT_MS 可调。
 */
const STREAM_IDLE_TIMEOUT_MS = Math.min(
  Number(process.env.LLM_STREAM_IDLE_TIMEOUT_MS || 120_000),
  MAX_SINGLE_ATTEMPT_TIMEOUT_MS
);
// 流总时长看门狗（2026-10-03 引入）：ttft 只管首字节、idle 只管无数据间隙，3 t/s 的细水长流
// 两者都骗过，单槽位被钉 10 分钟以上（网关实测 12m18s/$0.70）。超限中断 → SafeHttpTimeoutError
// → 分类为可重试超时 → 既有重试链立即冲跑。
//
// 2026-12-09 由 300s 放宽到 480s：近 30 天 2020 次成功调用里有 3 次 >300s（最长 369.8s），
// 也就是说旧值会掐掉本来能成的长回复。上游不稳定时「宽容」比「早放」更划算——真正的僵尸流
// 由 idle（120s 无数据）先拦住，这里只兜「一直有数据但极慢」的那一类；
// 480s 仍是一条独立的上限（低于单次尝试硬上限 600s），不至于把槽位钉住十几分钟。
// LLM_STREAM_TOTAL_TIMEOUT_MS 可调。
const STREAM_TOTAL_TIMEOUT_MS = Math.min(
  Number(process.env.LLM_STREAM_TOTAL_TIMEOUT_MS || 480_000),
  MAX_SINGLE_ATTEMPT_TIMEOUT_MS
);
/** 流式响应累计字节上限 */
const STREAM_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

/**
 * 重试时关闭思考的错误码（2026-12-09 定稿的口径：不做任何正文启发式，靠「分层超时 + 重试」兜底）。
 *
 * 共同点：上游 200、状态码正常，但这一次的输出不可用——预算没花在正文上。
 * 重试时关思考是**定向调整**（把预算留给正文），不是翻倍 maxTokens：后者会把一次 186s 的失败
 * 放大成 2 倍甚至 5 倍（2026-12-08 实证：单节课 5 次 64000 token、共 1075s）。
 *
 * - `TRUNCATED_EMPTY_OUTPUT`：finish_reason=length 且正文为空；
 * - `TRUNCATED_OUTPUT`：finish_reason=length 且正文非空——截断的 JSON/半句话下游都用不了，
 *   当成功返回只会把「解析失败」的锅甩给业务层，错误码也丢失；
 * - `ATTEMPT_TIMEOUT`：首字/空闲/总时长任一超时。原地带思考重试最容易再撞一次同样的墙。
 */
const RETRY_DISABLE_THINKING_CODES: ReadonlySet<string> = new Set([
  'TRUNCATED_EMPTY_OUTPUT', 'TRUNCATED_OUTPUT', 'ATTEMPT_TIMEOUT'
]);

/**
 * 计算会话亲和键值（不依赖 env 开关，供 header 亲和与可选 prompt_cache_key 共用）。
 * 优先级：simulation 虚拟会话 `vlsess:<sessionId>` → conversationId → sessionId → path:<pathId> → agentId → 'wenflow-global'。
 */
export function resolveSessionAffinityValue(context: ExecutionContext): string {
  let key = context.conversationId
    || context.sessionId
    || (context.pathId ? `path:${context.pathId}` : '')
    || context.agentId
    || '';
  if (context.sourceEntry === 'simulation' && context.sessionId) {
    key = `vlsess:${context.sessionId}`;
  }
  return key || 'wenflow-global';
}

/**
 * 前缀缓存会话亲和键（与 executeRequest 注入的 AI_CACHE_SESSION_HEADER 头一致）。
 * 虚拟学习者（simulation）用虚拟会话 id（跨任务稳定）——2026-10-02 起；其余形态
 * conversationId → sessionId → pathId → agentId → 'wenflow-global'。遥测 metadata 落 cacheAffinityKey，
 * 供「会话首轮 vs 后续轮」命中率分析（此前均值口径把结构性冷启动误读成缓存缺陷）。
 */
export function resolveCacheSessionKey(context: ExecutionContext): string {
  if (!process.env.AI_CACHE_SESSION_HEADER) return '';
  return resolveSessionAffinityValue(context);
}

export interface WirePrefixFingerprint {
  /** 折叠前全部 role='system' 消息拼接内容的 sha256 前 16 位；无 system 时为 null */
  wireSystemHash: string | null;
  /** 实际发给上游的首条消息（role + 内容）sha256 前 16 位；用于观测同会话首条消息是否发生漂移 */
  wireHeadHash: string | null;
  /** 实际发给上游的首条消息角色（折叠时若 assistant 排在前面会暴露跨会话共享受阻） */
  wireHeadRole: string | null;
  /** 本次请求是否将 system 折叠进了 user */
  wireFolded: boolean;
}

function serializeMessageContentForHash(content: ChatMessageContent | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (part?.type === 'text') return `t:${part.text || ''}`;
      if (part?.type === 'image_url') {
        const url = String(part.image_url?.url || '');
        const imgHash = createHash('sha256').update(url).digest('hex').slice(0, 12);
        return `img:${imgHash}:${url.length}`;
      }
      return 'other';
    })
    .join('\n');
}

function shortSha256(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/**
 * 计算本次实际发出（wire 形态）的前缀指纹：
 * - 不落明文，只落 16 位 hex hash，零存储膨胀；
 * - 可在离线遥测中直接区分「同会话 system/首条消息发生漂移」与「上游多节点/逐出导致全 miss」。
 */
export function computeWirePrefixFingerprint(
  preFoldMessages: ChatRequest['messages'] | undefined,
  wireMessages: ChatRequest['messages'] | undefined,
  wireFolded: boolean
): WirePrefixFingerprint {
  const preList = Array.isArray(preFoldMessages) ? preFoldMessages : [];
  const wireList = Array.isArray(wireMessages) ? wireMessages : [];
  const sysParts = preList
    .filter((m) => m?.role === 'system')
    .map((m) => serializeMessageContentForHash(m.content));
  const wireSystemHash = sysParts.length > 0 ? shortSha256(sysParts.join('\n\n')) : null;
  const head = wireList[0];
  const wireHeadRole = head?.role ?? null;
  const wireHeadHash = head
    ? shortSha256(`${head.role}\0${serializeMessageContentForHash(head.content)}`)
    : null;
  return { wireSystemHash, wireHeadHash, wireHeadRole, wireFolded };
}

export function resolveConcurrencyKey(
  route: Pick<ResolvedRoute, 'providerId' | 'endpoint' | 'model'>,
  model?: string | null
): string {
  const targetModel = String(model || route.model || '');
  const canonicalProvider = (targetModel ? resolveModelRef(targetModel)?.providerId : undefined) || route.providerId || '-';
  return `${canonicalProvider}|${route.endpoint || '-'}|${targetModel || '-'}`;
}

/**
 * 推导前缀缓存未命中 token 数（2026-11-08）。
 *
 * 上游（DeepSeek 新版）常只回 prompt_tokens_details.cached_tokens，**不回** uncached_tokens，
 * 也不回 OpenAI 旧版的 prompt_cache_miss_tokens——实测 2305/3675 行 miss 为 NULL。
 * 若只依赖上游的 miss 值，measure-prompt-cache-rate.ts 用 hit/(hit+miss) 会把 NULL 当 0，
 * 命中率虚报成 100%。故当上游缺 miss 时，用 promptTokens - cached 推导，保证分母恒成立。
 */
function deriveCacheMissTokens(response: unknown): number | null {
  const usage: any = (response as any)?.usage;
  if (!usage) return null;
  const missDirect =
    usage?.prompt_tokens_details?.uncached_tokens ?? usage?.prompt_cache_miss_tokens;
  if (missDirect != null) return Number(missDirect);
  const prompt = usage?.prompt_tokens;
  const hit = usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens;
  if (typeof prompt === 'number' && typeof hit === 'number' && prompt >= hit) {
    return prompt - hit;
  }
  return null;
}
interface RequestResult {
  response: ChatResponse;
  statusCode: number;
  providerRequestId?: string;
  responseBytes: number;
  resolvedModel: string;
  wirePrefix?: WirePrefixFingerprint;
}

interface AttemptRecord {
  attempt: number;
  startedAt: Date;
  completedAt: Date;
  durationMs: number;
  statusCode?: number;
  success: boolean;
  retryable?: boolean;
  willRetry: boolean;
  errorCategory?: string;
  errorCode?: string;
  errorMessage?: string;
  response?: ChatResponse;
  providerRequestId?: string;
  responseBytes?: number;
  resolvedModel: string;
  backoffMs?: number;
  retryAfterMs?: number;
  /** 本次尝试的传输模式：流式（上游 SSE）或缓冲（完整 JSON） */
  executionMode: 'stream' | 'buffered';
  /** 实际发出请求的 wire 前缀指纹（用于前缀漂移追踪） */
  wirePrefix?: WirePrefixFingerprint;
}

export class APIExecutor {
  private readonly defaultTimeoutMs = getDefaultAIRequestTimeoutMs();

  private isQuotaOrBalanceError(status: number, body: string): boolean {
    const normalized = body.toLowerCase();
    if (status === 429) {
      return normalized.includes('quota')
        || normalized.includes('exceeded today')
        || normalized.includes('try again tomorrow');
    }
    if (status === 402 || status === 403) {
      return normalized.includes('insufficient balance')
        || normalized.includes('account balance')
        || normalized.includes('余额')
        || normalized.includes('quota');
    }
    return false;
  }

  /**
   * 403 也可能是上游的**临时访问限制**（AgnesAI 等中转在并发/长会话下会回
   * `unusual activity` / `temporarily restricted`）。这类 403 与真正的 key 失效
   * 语义相反：key 仍有效，稍后重试即可。若按 authentication 处理，会跳过 composer
   * 重试并直接把课堂打进 failed（2026-12-13 长测 paper 实测）。
   */
  private isTransientProviderRestriction(status: number, body: string): boolean {
    if (status !== 403) return false;
    const normalized = String(body || '').toLowerCase();
    return normalized.includes('unusual activity')
      || normalized.includes('temporarily restricted')
      || normalized.includes('temporarily blocked')
      || normalized.includes('temporarily unavailable')
      || normalized.includes('try again later')
      || normalized.includes('rate limit')
      || normalized.includes('too many requests')
      || normalized.includes('请求过于频繁')
      || normalized.includes('访问受限')
      || normalized.includes('临时限制');
  }

  async execute(
    route: ResolvedRoute,
    request: ChatRequest,
    context: ExecutionContext
  ): Promise<ChatResponse> {
    const startTime = Date.now();
    const traceId = context.traceId || this.generateTraceId();
    const llmRequestId = `gw_${randomUUID()}`;
    const retryBudget = context.retryBudget || createRetryBudget();
    const normalizedContext: ExecutionContext = {
      ...context,
      traceId,
      parentExecutionId: context.parentExecutionId || context.executionLogId,
      rootExecutionId: context.rootExecutionId || context.executionLogId || llmRequestId,
      retryBudget
    };
    const transportMaxAttempts = Math.max(1, retryBudget.limits.maxTransportRetries + 1);
    const remainingUpstreamAttempts = Math.max(
      0,
      retryBudget.limits.maxUpstreamAttempts - retryBudget.used.upstreamAttempts
    );
    const maxAttempts = Math.max(
      1,
      Math.min(transportMaxAttempts, remainingUpstreamAttempts || 1)
    );
    let lastError: Error | null = null;
    let lastStatusCode: number | undefined;
    let attemptsMade = 0;
    let attemptTelemetryComplete = true;
    const attempts: AttemptRecord[] = [];
    // 流式路径：仅「首字节（首个内容增量）之前」允许重试；
    // 一旦内容已透传，连接不可重试（否则客户端收到两段拼接内容，且 HTTP 200 已提交）。
    // request.stream 即触发流式（上游 SSE）；onStreamChunk 可选——未提供时仅流式请求，
    // 不逐字透传（JSON 类输出在流结束时合成完整响应，由调用方整体解析校验）。
    const streamRequested = request.stream === true;
    let streamStarted = false;
    const streamDeltaHandler = streamRequested
      ? (delta: string) => {
          streamStarted = true;
          context.onStreamChunk?.(delta);
        }
      : undefined;

    if (isEncryptedSecret(route.apiKey)) {
      const error = new GatewayExecutionError('API Key 解密边界缺失，已阻止发送数据库密文', {
        category: 'configuration', code: 'CREDENTIAL_DECRYPTION_REQUIRED', retryable: false
      }).attachExecutionMetadata({
        llmRequestId,
        attemptCount: 0,
        providerId: route.providerId,
        model: request.model || route.model
      });
      await this.logExecution(
        route, request, undefined, normalizedContext, llmRequestId,
        startTime, 0, false, error.message, undefined, attempts, error, true, maxAttempts
      );
      throw error;
    }

    const primaryModel = String(request.model || route.model || '');
    const requestBytes = Buffer.byteLength(JSON.stringify(request), 'utf8');
    /** 定向重试时替换的请求体（如关闭思考）；默认即调用方请求 */
    let currentRequest: ChatRequest = request;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (!consumeUpstreamAttempt(retryBudget, attempt > 1)) {
        lastError = this.buildRetryBudgetError(lastError as GatewayExecutionError | null);
        break;
      }
      attemptsMade = attempt;
      const attemptStartedAt = new Date();
      try {
        // 本地 per-模型 并发闸门（未配置上限时不生效，零行为变化）：
        // 超限与上游 429 同构，交回统一退避链路（见 doc/MODEL_GATEWAY_DESIGN.md §4.6）。
        // 按模型真实归属的 canonical provider 拼键，避免 skill:<id> 覆盖导致每技能各占一份并发额。
        const concurrencyKey = resolveConcurrencyKey(route, currentRequest.model);
        const concurrencyLimit = getModelMaxParallelRequests(currentRequest.model || route.model);
        if (!tryAcquireSlot(concurrencyKey, concurrencyLimit)) {
          throw new GatewayExecutionError(
            `本地并发已达上限（${concurrencyLimit}），暂缓发起上游请求`,
            {
              category: 'rate_limit',
              code: 'LOCAL_CONCURRENCY_LIMIT',
              statusCode: 429,
              retryable: true
            }
          );
        }
        let result: RequestResult;
        try {
          result = await this.executeRequest(route, currentRequest, normalizedContext, streamDeltaHandler);
        } finally {
          releaseSlot(concurrencyKey);
        }
        lastStatusCode = result.statusCode;
        const completedAt = new Date();
        const record: AttemptRecord = {
          attempt,
          startedAt: attemptStartedAt,
          completedAt,
          durationMs: completedAt.getTime() - attemptStartedAt.getTime(),
          statusCode: result.statusCode,
          success: true,
          retryable: false,
          willRetry: false,
          response: result.response,
          providerRequestId: result.providerRequestId,
          responseBytes: result.responseBytes,
          resolvedModel: result.resolvedModel,
          executionMode: streamRequested ? 'stream' : 'buffered',
          wirePrefix: result.wirePrefix
        };
        attempts.push(record);
        attemptTelemetryComplete = await this.persistAttempt(
          route, request, normalizedContext, llmRequestId, record, maxAttempts, requestBytes
        ) && attemptTelemetryComplete;
        this.attachGatewayMetadata(result.response, route, request, llmRequestId, attempt, streamRequested);
        await this.logExecution(
          route,
          request,
          result.response,
          normalizedContext,
          llmRequestId,
          startTime,
          attempt,
          true,
          undefined,
          lastStatusCode,
          attempts,
          undefined,
          attemptTelemetryComplete,
          maxAttempts
        );
        return result.response;
      } catch (error) {
        lastError = this.normalizeExecutionError(error);
        const executionError = lastError as GatewayExecutionError;
        lastStatusCode = executionError.statusCode || lastStatusCode;
        const retryEligible = executionError.retryable
          && (!executionError.retryAfterMs || executionError.retryAfterMs <= retryBudget.policy.maxRetryAfterMs);
        let willRetry = retryEligible && attempt < maxAttempts && !streamStarted;
        let retryBudgetExhausted = false;
        if (
          retryEligible
          && !willRetry
          && retryBudget.used.upstreamAttempts >= retryBudget.limits.maxUpstreamAttempts
        ) {
          retryBudget.exhaustedBy = 'upstream-attempts';
          retryBudgetExhausted = true;
        } else if (
          retryEligible
          && !willRetry
          && attempt >= transportMaxAttempts
        ) {
          retryBudget.exhaustedBy = 'transport-retries';
          retryBudgetExhausted = true;
        }
        if (willRetry) {
          if (retryBudget.used.upstreamAttempts >= retryBudget.limits.maxUpstreamAttempts) {
            retryBudget.exhaustedBy = 'upstream-attempts';
            retryBudgetExhausted = true;
            willRetry = false;
          } else if (retryBudget.used.transportRetries >= retryBudget.limits.maxTransportRetries) {
            retryBudget.exhaustedBy = 'transport-retries';
            retryBudgetExhausted = true;
            willRetry = false;
          }
        }
        if (willRetry && RETRY_DISABLE_THINKING_CODES.has(String(executionError.code || ''))) {
          // 语义失败定向重试：空内容 / 被截断 / 超时的重试都关思考（不翻倍 maxTokens）。
          // 见 doc/MODEL_GATEWAY_DESIGN.md §4.5。
          currentRequest = { ...currentRequest, thinking: { type: 'disabled' }, reasoning_effort: undefined };
        }
        const completedAt = new Date();
        const backoffMs = willRetry
          ? this.resolveBackoffMs(
              attempt,
              retryBudget.policy.retryBaseDelayMs,
              retryBudget.policy.jitterEnabled,
              executionError.retryAfterMs
            )
          : undefined;
        const record: AttemptRecord = {
          attempt,
          startedAt: attemptStartedAt,
          completedAt,
          durationMs: completedAt.getTime() - attemptStartedAt.getTime(),
          statusCode: executionError.statusCode,
          success: false,
          retryable: executionError.retryable,
          willRetry,
          errorCategory: executionError.category,
          errorCode: executionError.code,
          errorMessage: executionError.message,
          resolvedModel: request.model || route.model,
          backoffMs,
          retryAfterMs: executionError.retryAfterMs,
          executionMode: streamRequested ? 'stream' : 'buffered'
        };
        attempts.push(record);
        attemptTelemetryComplete = await this.persistAttempt(
          route, request, normalizedContext, llmRequestId, record, maxAttempts, requestBytes
        ) && attemptTelemetryComplete;
        logger.warn('[api-gateway] execution attempt failed', {
          traceId,
          llmRequestId,
          attempt,
          maxAttempts,
          source: route.source,
          providerId: route.providerId,
          model: request.model || route.model,
          statusCode: executionError.statusCode,
          requestUrl: executionError.requestUrl,
          contentType: executionError.contentType,
          errorCategory: executionError.category,
          errorCode: executionError.code,
          retryable: executionError.retryable,
          willRetry,
          backoffMs,
          errorMessage: executionError.message
        });

        if (retryBudgetExhausted) {
          lastError = this.buildRetryBudgetError(lastError as GatewayExecutionError | null);
          break;
        }
        if (!willRetry) break;
        try {
          await this.delay(backoffMs || retryBudget.policy.retryBaseDelayMs, normalizedContext.abortSignal);
        } catch (delayError) {
          lastError = this.normalizeExecutionError(delayError);
          break;
        }
      }
    }

    const finalError = this.normalizeExecutionError(lastError || new Error('API execution failed'))
      .attachExecutionMetadata({
        llmRequestId,
        attemptCount: attemptsMade,
        providerId: route.providerId,
        model: request.model || route.model
      });
    await this.logExecution(
      route,
      request,
      undefined,
      normalizedContext,
      llmRequestId,
      startTime,
      attemptsMade,
      false,
      finalError.message,
      lastStatusCode,
      attempts,
      finalError,
      attemptTelemetryComplete,
      maxAttempts
    );
    throw finalError;
  }

  private async executeRequest(
    route: ResolvedRoute,
    request: ChatRequest,
    context: ExecutionContext,
    onStreamChunk?: (delta: string) => void
  ): Promise<RequestResult> {
    if (request.stream === true) {
      return this.executeStreamRequest(route, request, context, onStreamChunk);
    }

    const configuredTimeoutMs = route.timeoutSource === 'environment-default'
      ? context.retryBudget?.policy.defaultRequestTimeoutMs ?? route.timeoutMs ?? this.defaultTimeoutMs
      : route.timeoutMs ?? this.defaultTimeoutMs;
    const effectiveTimeoutMs = Math.min(configuredTimeoutMs, MAX_SINGLE_ATTEMPT_TIMEOUT_MS);
    const requestUrl = this.resolveChatCompletionsUrl(route.endpoint);
    // 兼容历史误把 temperature/maxTokens/model 放进 ExecutionContext 的调用点
    const foldSystem = shouldFoldSystemPromptForRoute(route);
    const requestBody = this.buildRequestBody(route, request, context);
    const wirePrefix = computeWirePrefixFingerprint(request.messages, requestBody.messages, foldSystem);
    // 非流式路径不得携带流式参数（部分 provider 收到 stream:true 会返回 SSE 而破坏缓冲解析）
    if (requestBody.stream === true || requestBody.stream_options) {
      delete requestBody.stream;
      delete requestBody.stream_options;
    }

    const requestStartAt = Date.now();
    try {
      logger.debug('[api-gateway] request payload resolved', {
        providerId: route.providerId,
        source: route.source,
        requestUrl,
        routeModel: route.model,
        requestModel: request.model || null,
        finalModel: requestBody.model,
        thinkingMode: route.thinkingMode || 'default',
        reasoningEffort: route.reasoningEffort || 'default'
      });

      const response = await safeHttpRequest<string>(requestUrl, {
        method: 'POST',
        headers: this.buildUpstreamHeaders(route, context),
        body: requestBody,
        timeoutMs: effectiveTimeoutMs,
        maxResponseBytes: 10 * 1024 * 1024,
        maxRedirects: 0,
        responseType: 'text',
        privateNetworkPolicy: route.privateNetworkPolicy
          || (route.source === 'user-provider' || route.source === 'user-agent-override'
            ? 'public-only'
            : 'runtime'),
        signal: context.abortSignal
      });

      const contentType = response.headers['content-type'] || '';
      const responseText = response.data;
      const retryAfterMs = parseRetryAfterMs(response.headers['retry-after']);

      if (response.status < 200 || response.status >= 300) {
        const quota = this.isQuotaOrBalanceError(response.status, responseText);
        const transientForbidden = this.isTransientProviderRestriction(response.status, responseText);
        const authentication = response.status === 401 || (response.status === 403 && !quota && !transientForbidden);
        // 410 归瞬态（修复批 11-①，u04 批 J critical 实证）：中转网关（newapi）回 410
        // "openai_error" 是上游渠道池路由抖动——同一分钟内同 skill 其他调用全部成功、
        // 数分钟后同调用也成功。按「4xx=永久」的旧分类它会跳过 composer 重试，
        // 直接把路径生成打进终态 failed（学习者看到 generating→failed，整课缺失）。
        // 422 内容安全筛查抖动（修复批 11-① 追加，u07 批 K critical 实证）：良性学习目标
        // 被上游筛查间歇性拒绝（同内容重试即过、同分钟内多 skill 同时中招）——同样按瞬态
        // 处理，composer 在 maxAttempts 内立即重试一次。
        const contentScreeningFlake = /content safety screening/i.test(String(responseText ?? ''));
        const retryable = !quota && !authentication
          && (response.status >= 500 || response.status === 429 || response.status === 408 || response.status === 425 || response.status === 410 || contentScreeningFlake || transientForbidden);
        throw new GatewayExecutionError(
          `API request failed with status ${response.status}: ${this.truncate(responseText, 500)}`,
          {
            category: quota ? 'quota' : authentication ? 'authentication' : (response.status === 429 || transientForbidden) ? 'rate_limit' : 'provider_http',
            code: quota ? 'QUOTA_EXHAUSTED' : authentication ? 'AUTH_INVALID' : (response.status === 429 || transientForbidden) ? 'RATE_LIMITED' : `UPSTREAM_${response.status}`,
            statusCode: response.status,
            requestUrl,
            contentType,
            retryable,
            retryAfterMs
          }
        );
      }

      if (!this.isJsonContentType(contentType)) {
        throw new GatewayExecutionError(
          `API returned non-JSON response (content-type: ${contentType || 'unknown'}) from ${requestUrl}. Body preview: ${this.truncate(responseText, 300)}`,
          {
            category: 'protocol', code: 'NON_JSON_RESPONSE', statusCode: response.status,
            requestUrl, contentType, retryable: false
          }
        );
      }

      const parsedResponse = this.parseChatResponseBody(responseText, requestUrl, contentType, response.status);
      (parsedResponse as any)._routeThinkingMode = route.thinkingMode || 'default';

      return {
        response: parsedResponse,
        statusCode: response.status,
        providerRequestId: this.resolveProviderRequestId(response.headers),
        responseBytes: Buffer.byteLength(responseText || '', 'utf8'),
        resolvedModel: String(requestBody.model || route.model),
        wirePrefix
      };
    } catch (error: any) {
      throw this.classifyTransportError(error, requestUrl, effectiveTimeoutMs, {
        elapsedMs: Date.now() - requestStartAt,
        limiter: 'per-attempt'
      });
    }
  }

  /**
   * 流式执行：请求上游 stream:true，逐段解析 SSE 并透传内容增量；
   * 流结束时合成与缓冲路径一致的 ChatResponse（id/model/content/usage/finish_reason），
   * 使 persistAttempt/logExecution 等遥测路径原样复用。
   */
  private async executeStreamRequest(
    route: ResolvedRoute,
    request: ChatRequest,
    context: ExecutionContext,
    onStreamChunk?: (delta: string) => void
  ): Promise<RequestResult> {
    const configuredTimeoutMs = route.timeoutSource === 'environment-default'
      ? context.retryBudget?.policy.defaultRequestTimeoutMs ?? route.timeoutMs ?? this.defaultTimeoutMs
      : route.timeoutMs ?? this.defaultTimeoutMs;
    const effectiveTimeoutMs = Math.min(configuredTimeoutMs, MAX_SINGLE_ATTEMPT_TIMEOUT_MS);
    const requestUrl = this.resolveChatCompletionsUrl(route.endpoint);
    const foldSystem = shouldFoldSystemPromptForRoute(route);
    const baseBody = this.buildRequestBody(route, request, context);
    const wirePrefix = computeWirePrefixFingerprint(request.messages, baseBody.messages, foldSystem);
    logger.info('[api-gateway] streaming request started', {
      traceId: context.traceId,
      providerId: route.providerId,
      model: request.model || route.model,
      requestUrl,
      requestPath: context.requestPath
    });
    const headers = this.buildUpstreamHeaders(route, context);
    const privateNetworkPolicy = route.privateNetworkPolicy
      || (route.source === 'user-provider' || route.source === 'user-agent-override'
        ? 'public-only'
        : 'runtime');

    // 极少数 provider 不识别 stream_options 会报 400：去该参数重试一次（不消耗重试预算）
    for (let pass = 0; pass < 2; pass++) {
      const withUsage = pass === 0;
      const state = {
        chunks: [] as Buffer[],
        previewChunks: [] as Buffer[],
        previewBytes: 0,
        responseBytes: 0,
        isSse: false,
        isJson: false,
        bufferFullBody: true,
        parser: new SseParser(),
        id: '',
        model: '',
        content: '',
        usage: undefined as ChatResponse['usage'] | undefined,
        finishReason: '',
        sawSseEvent: false,
        ttftMs: undefined as number | undefined,
      };
      const streamStartAt = Date.now();
      let statusCode = 0;
      let contentType = '';
      let responseHeaders: Record<string, string> = {};
      const processSseEvent = (event: { data: string }) => {
        state.sawSseEvent = true;
        if (event.data === '[DONE]') return;
        let parsed: any;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          return;
        }
        const choice = parsed?.choices?.[0];
        const delta = typeof choice?.delta?.content === 'string' ? choice.delta.content : undefined;
        if (delta !== undefined) {
          if (state.ttftMs === undefined) state.ttftMs = Date.now() - streamStartAt;
          state.content += delta;
          if (delta) onStreamChunk?.(delta);
        }
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
          state.finishReason = choice.finish_reason;
        }
        if (parsed?.usage && typeof parsed.usage === 'object') {
          state.usage = parsed.usage;
        }
        if (!state.id && typeof parsed?.id === 'string') state.id = parsed.id;
        if (!state.model && typeof parsed?.model === 'string') state.model = parsed.model;
      };
      const requestBody: ChatRequest = {
        ...baseBody,
        stream: true,
        ...(withUsage ? { stream_options: { include_usage: true } } : {})
      };
      try {
        await safeHttpStreamRequest(requestUrl, {
          method: 'POST',
          headers,
          body: requestBody,
          timeoutMs: effectiveTimeoutMs,
          // 2026-12-01：单次尝试的总时长不得超过技能级超时。此前 total 恒 300s、
          // 与 KC 映射 120s 的单次预算脱节，一个慢流仍可占满 5 分钟。
          idleTimeoutMs: Math.min(STREAM_IDLE_TIMEOUT_MS, effectiveTimeoutMs),
          totalTimeoutMs: Math.min(STREAM_TOTAL_TIMEOUT_MS, effectiveTimeoutMs),
          maxResponseBytes: STREAM_MAX_RESPONSE_BYTES,
          privateNetworkPolicy,
          signal: context.abortSignal,
          onHeaders: (status, responseHeadersValue) => {
            statusCode = status;
            contentType = responseHeadersValue['content-type'] || '';
            responseHeaders = responseHeadersValue;
            state.isSse = /text\/event-stream/i.test(contentType);
            state.isJson = this.isJsonContentType(contentType);
            state.bufferFullBody = statusCode < 200 || statusCode >= 300 || !state.isSse;
          },
          onChunk: (chunk) => {
            state.responseBytes += chunk.length;
            if (state.bufferFullBody) {
              state.chunks.push(chunk);
            } else if (state.previewBytes < 4096) {
              const remaining = 4096 - state.previewBytes;
              const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
              state.previewChunks.push(slice);
              state.previewBytes += slice.length;
            }
            for (const event of state.parser.push(chunk)) {
              processSseEvent(event);
            }
          }
        });
        for (const event of state.parser.finish()) {
          processSseEvent(event);
        }
        const retryAfterMs = parseRetryAfterMs(responseHeaders['retry-after']);
        const fullText = state.bufferFullBody
          ? Buffer.concat(state.chunks).toString('utf8')
          : Buffer.concat(state.previewChunks).toString('utf8');

        if (statusCode < 200 || statusCode >= 300) {
          const quota = this.isQuotaOrBalanceError(statusCode, fullText);
          const transientForbidden = this.isTransientProviderRestriction(statusCode, fullText);
          const authentication = statusCode === 401 || (statusCode === 403 && !quota && !transientForbidden);
          // 410 / 422 内容筛查抖动归瞬态（修复批 11-①）——与上方缓冲路径同款分类，见其注释
          const contentScreeningFlake = /content safety screening/i.test(String(fullText ?? ''));
          const retryable = !quota && !authentication
            && (statusCode >= 500 || statusCode === 429 || statusCode === 408 || statusCode === 425 || statusCode === 410 || contentScreeningFlake || transientForbidden);
          throw new GatewayExecutionError(
            `API request failed with status ${statusCode}: ${this.truncate(fullText, 500)}`,
            {
              category: quota ? 'quota' : authentication ? 'authentication' : (statusCode === 429 || transientForbidden) ? 'rate_limit' : 'provider_http',
              code: quota ? 'QUOTA_EXHAUSTED' : authentication ? 'AUTH_INVALID' : (statusCode === 429 || transientForbidden) ? 'RATE_LIMITED' : `UPSTREAM_${statusCode}`,
              statusCode,
              requestUrl,
              contentType,
              retryable,
              retryAfterMs
            }
          );
        }

        const isSse = /text\/event-stream/i.test(contentType);
        const isJson = this.isJsonContentType(contentType);
        if (!isSse && !isJson) {
          throw new GatewayExecutionError(
            `API returned non-SSE/non-JSON response (content-type: ${contentType || 'unknown'}) from ${requestUrl}. Body preview: ${this.truncate(fullText, 300)}`,
            {
              category: 'protocol', code: 'NON_JSON_RESPONSE', statusCode,
              requestUrl, contentType, retryable: false
            }
          );
        }

        let parsedResponse: ChatResponse;
        if (isJson) {
          // provider 忽略了 stream 参数并返回完整 JSON：回退缓冲解析
          parsedResponse = this.parseChatResponseBody(fullText, requestUrl, contentType, statusCode);
          (parsedResponse as any)._routeThinkingMode = route.thinkingMode || 'default';
        } else {
          if (!state.sawSseEvent) {
            throw new GatewayExecutionError(
              `API returned event-stream content-type without SSE events from ${requestUrl}. Body preview: ${this.truncate(fullText, 300)}`,
              {
                category: 'protocol', code: 'INVALID_STREAM_RESPONSE', statusCode,
                requestUrl, contentType, retryable: false
              }
            );
          }
          if (!String(state.content || '').trim()) {
            // D3（2026-10-22 拍板 A）：流式 200 但一个内容增量都没有（实测 99.4s、completion_tokens=0）
            // 不能当成功返回——下游会拿到空 userVisible，用户体感是「等了很久没回复」。
            // 归为 TRUNCATED_EMPTY_OUTPUT：走既有重试链，并在重试时关闭思考
            // （reasoning 吃掉输出预算是最常见成因）；失败文案带 finish_reason 与用量便于排查。
            throw new GatewayExecutionError(
              `API returned empty stream content (no assistant text) from ${requestUrl}. finish_reason=${state.finishReason || 'unknown'}, completion_tokens=${state.usage?.completion_tokens ?? 0}. Body preview: ${this.truncate(fullText, 300)}`,
              {
                category: 'protocol', code: 'TRUNCATED_EMPTY_OUTPUT', statusCode,
                requestUrl, contentType, retryable: true
              }
            );
          }
          if (state.finishReason === 'length') {
            // 200 + 有内容但 finish_reason=length：内容是被 max_tokens 硬截断的半成品。
            // 2026-12-09 之前这里当成功返回，于是「64000 token 的复读垃圾」一路流到业务层，
            // 业务层 JSON 解析失败后又变成一个看不出原因的空回复。截断就是截断，判失败并
            // 带上真实用量，让失败看得见（重试预算/降载由上游策略决定，不在这里原样重发）。
            throw new GatewayExecutionError(
              `API stream output truncated at max_tokens (finish_reason=length) from ${requestUrl}: ${state.content.length} chars, completion_tokens=${state.usage?.completion_tokens ?? 'unknown'}. Tail: ${this.truncate(state.content.slice(-240), 240)}`,
              {
                category: 'protocol', code: 'TRUNCATED_OUTPUT', statusCode,
                requestUrl, contentType, retryable: true
              }
            );
          }
          parsedResponse = {
            id: state.id || 'stream',
            model: state.model || String(requestBody.model || route.model),
            choices: [{
              index: 0,
              message: { role: 'assistant', content: state.content },
              finish_reason: state.finishReason || 'stop'
            }],
            ...(state.usage ? { usage: state.usage } : {})
          } as ChatResponse;
          (parsedResponse as any)._routeThinkingMode = route.thinkingMode || 'default';
          if (state.ttftMs !== undefined) (parsedResponse as any).ttftMs = state.ttftMs;
        }

        return {
          response: parsedResponse,
          statusCode,
          providerRequestId: this.resolveProviderRequestId(responseHeaders),
          responseBytes: state.responseBytes,
          resolvedModel: String(requestBody.model || route.model),
          wirePrefix
        };
      } catch (error: any) {
        const mapped = this.classifyTransportError(error, requestUrl, effectiveTimeoutMs, {
          elapsedMs: Date.now() - streamStartAt,
          limiter: 'stream-watchdog'
        });
        if (
          pass === 0
          && mapped.statusCode === 400
          && /stream_options|unknown parameter|unknown field|invalid.*parameter/i.test(mapped.message)
        ) {
          logger.debug('[api-gateway] provider rejected stream_options, retrying without include_usage', {
            traceId: context.traceId,
            providerId: route.providerId,
            model: request.model || route.model,
            requestUrl,
            errorMessage: mapped.message
          });
          continue;
        }
        throw mapped;
      }
    }
    throw this.classifyTransportError(new Error('Stream execution exhausted'), requestUrl, effectiveTimeoutMs);
  }

  /** 构造上游请求体（合并调用参数、路由兜底与 thinking 模式） */
  private buildRequestBody(route: ResolvedRoute, request: ChatRequest, context: ExecutionContext): ChatRequest {
    const hoisted = hoistLlmParamsFromContext(request, context);
    const requestBody: ChatRequest = {
      ...request,
      model: hoisted.model || route.model,
      temperature: hoisted.temperature ?? route.temperature,
      top_p: hoisted.top_p,
      max_tokens: hoisted.max_tokens ?? route.maxTokens
    };
    // 上游兼容：部分聚合网关会**静默丢弃 role:'system'**（2026-09-22 实测 zijian 网关
    // 带/不带 system 的 prompt_tokens 完全相同，且 system 里的 JSON 约束毫无反应）。
    // 折叠与否由**通道路由的能力声明**决定（llm-providers.json provider.supportsSystemRole），
    // 而不是全局环境变量：标准上游按官方格式发 system，只有声明 false 的通道才折叠。
    // 紧急开关：LLM_SYSTEM_PROMPT_FOLD=0 全局禁用折叠 / =1 全局强制折叠（排查用）。
    if (shouldFoldSystemPromptForRoute(route)) {
      requestBody.messages = renderWireMessages(requestBody.messages, { foldSystem: true });
    }
    const promptCacheMode = typeof resolvePromptCacheMode === 'function'
      ? resolvePromptCacheMode(String(requestBody.model || route.model || ''), route.providerId)
      : 'implicit';
    // OpenAI 标准 prompt_cache_key（通道声明 promptCacheMode='openai_key' 或全局开关 AI_CACHE_PROMPT_CACHE_KEY=1）
    if ((promptCacheMode === 'openai_key' || process.env.AI_CACHE_PROMPT_CACHE_KEY === '1') && !requestBody.prompt_cache_key) {
      requestBody.prompt_cache_key = resolveSessionAffinityValue(context);
    }
    // Anthropic/Claude 显式缓存断点（通道/模型声明 promptCacheMode='anthropic_breakpoints' 时注入）
    if (promptCacheMode === 'anthropic_breakpoints') {
      requestBody.messages = applyAnthropicCacheBreakpoints(requestBody.messages);
    }
    // 视觉把关（2026-10-18 #123）：请求里含图片内容块时，**最终生效模型**必须声明 vision，
    // 否则明确拒绝（而不是把图发给不认识图的模型：上游要么 400，要么当没看见，两种都难排查）。
    // 放在这里而不是路由层：定向重试会替换请求体，最终生效模型都得按自己的能力声明受检。
    this.assertVisionAllowed(String(requestBody.model || ''), requestBody.messages);
    // 调用方**显式**声明 thinking 时以调用方为准（定向重试：截断空输出 → 关闭思考重试），
    // 否则按路由档位 + 模型能力推导。
    const explicitThinking = requestBody.thinking;
    this.applyThinkingMode(route, requestBody);
    if (explicitThinking) {
      requestBody.thinking = explicitThinking;
      if (explicitThinking.type === 'disabled') delete requestBody.reasoning_effort;
    }
    // 测试缝：把「最终请求体」交给调用方（仅内存回调）。放在所有改写之后、发送之前，
    // 保证断言的是真正上线的那一份，而不是中间态。
    context?.onWireRequest?.(requestBody);
    return requestBody;
  }

  /**
   * 带图请求的模型能力闸门（2026-10-18 #123）。
   *
   * 网关端点不提供能力声明（`GET /v1/models` 只有 supported_endpoint_types），
   * 因此能力以本仓模型注册表（llm-providers.json `vision: true`）为唯一事实源。
   * 未声明即拒绝：自定义端点要用视觉模型，需先在 llm-providers.json 声明并实测
   * （`npm run vision:probe -- --model=<id>`）。
   */
  private assertVisionAllowed(model: string, messages: ChatRequest['messages']): void {
    if (!messagesHaveImages(messages)) return;
    if (supportsVision(model)) return;
    throw new GatewayExecutionError(
      `模型「${model || 'unknown'}」未声明视觉能力（llm-providers.json 缺 \`"vision": true\`），`
      + '但本次请求包含图片内容块，已拒绝发送。'
      + `如确认该模型支持图片输入，请先在 llm-providers.json 为其声明 vision 并用 \`npm run vision:probe -- --model=${model}\` 实测把关；`
      + '否则请改走纯文本请求或把该技能路由到已声明视觉的模型。',
      {
        category: 'configuration',
        code: 'MODEL_VISION_UNSUPPORTED',
        statusCode: 400,
        retryable: false
      }
    );
  }

  /** 解析并校验完整 JSON chat completion 信封（缓冲路径与流式 JSON 回退共用） */
  private parseChatResponseBody(
    responseText: string,
    requestUrl: string,
    contentType: string,
    statusCode: number
  ): ChatResponse {
    try {
      const rawResponse = JSON.parse(responseText) as any;
      const parsedResponse = (!Array.isArray(rawResponse?.choices) && Array.isArray(rawResponse?.data?.choices)
        ? {
            ...rawResponse,
            ...rawResponse.data,
            model: rawResponse.data.model || rawResponse.model,
            usage: rawResponse.data.usage || rawResponse.usage
          }
        : rawResponse) as ChatResponse;
      if (!parsedResponse || typeof parsedResponse !== 'object'
        || !Array.isArray(parsedResponse.choices)
        || parsedResponse.choices.length === 0) {
        throw new GatewayExecutionError(
          `API returned an invalid chat completion envelope from ${requestUrl}. Body preview: ${this.truncate(responseText, 300)}`,
          {
            category: 'protocol', code: 'INVALID_RESPONSE_SCHEMA', statusCode,
            requestUrl, contentType, retryable: false
          }
        );
      }
      const firstChoice: any = parsedResponse.choices[0];
      const content = firstChoice?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        // 语义失败单列：思考/输出预算耗尽导致 content 为空（finish_reason=length）。
        // 可重试，且重试时关闭思考（定向调整，而非整包翻倍 maxTokens）。
        const truncated = String(firstChoice?.finish_reason || '') === 'length';
        throw new GatewayExecutionError(
          truncated
            ? `API returned empty content with finish_reason=length (reasoning consumed the output budget) from ${requestUrl}. Body preview: ${this.truncate(responseText, 300)}`
            : `API returned an invalid chat completion envelope from ${requestUrl}. Body preview: ${this.truncate(responseText, 300)}`,
          {
            category: 'protocol',
            code: truncated ? 'TRUNCATED_EMPTY_OUTPUT' : 'INVALID_RESPONSE_SCHEMA',
            statusCode, requestUrl, contentType,
            retryable: truncated
          }
        );
      }
      if (String(firstChoice?.finish_reason || '') === 'length') {
        // 缓冲路径同款判定（见流式路径注释）：200 + 有内容 + finish_reason=length 是被
        // max_tokens 硬截断的半成品，当成功返回只会让业务层拿到无法解析的 JSON。
        throw new GatewayExecutionError(
          `API returned truncated content (finish_reason=length) from ${requestUrl}: ${content.length} chars. Tail: ${this.truncate(content.slice(-240), 240)}`,
          {
            category: 'protocol', code: 'TRUNCATED_OUTPUT', statusCode,
            requestUrl, contentType, retryable: true
          }
        );
      }
      return parsedResponse;
    } catch (error) {
      if (error instanceof GatewayExecutionError) throw error;
      throw new GatewayExecutionError(
        `API returned invalid JSON from ${requestUrl}. Body preview: ${this.truncate(responseText, 300)}`,
        {
          category: 'protocol', code: 'INVALID_JSON_RESPONSE', statusCode,
          requestUrl, contentType, retryable: false
        }
      );
    }
  }

  /** 传输层错误归一化（缓冲路径与流式路径共用）
   *
   *  `origin` 由调用点补上本次尝试的实测耗时与真正生效的限流器：超时文案必须报实际事实，
   *  不能报配置上限——流式路径有三个限流器（空闲 / 总时长 / 单次上限），先触发的往往不是
   *  上限，写上限会把排查方向带偏（评审 F21）。 */
  private classifyTransportError(
    error: any,
    requestUrl: string,
    effectiveTimeoutMs: number,
    origin?: { elapsedMs?: number; limiter?: 'per-attempt' | 'stream-watchdog' }
  ): GatewayExecutionError {
    if (error instanceof GatewayExecutionError) return error;
    if (error instanceof UnsafeUrlError) {
      return new GatewayExecutionError(error.message, {
        category: 'security', code: 'NETWORK_POLICY_BLOCKED', retryable: false, requestUrl
      });
    }
    if (error instanceof SafeHttpBodyLimitError) {
      return new GatewayExecutionError(error.message, {
        category: 'protocol', code: 'RESPONSE_BODY_LIMIT_EXCEEDED', retryable: false, requestUrl
      });
    }
    if (error?.code === 'ERR_CANCELED') {
      return new GatewayExecutionError('API request canceled', {
        category: 'caller_abort', code: 'CALLER_ABORTED', retryable: false, requestUrl
      });
    }
    if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT' || /timeout|超时/i.test(error?.message || '')) {
      return new GatewayExecutionError(this.describeTimeout(origin, effectiveTimeoutMs), {
        category: 'provider_timeout', code: 'ATTEMPT_TIMEOUT', retryable: true, requestUrl
      });
    }
    if (['ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ECONNREFUSED'].includes(String(error?.code || ''))) {
      return new GatewayExecutionError(error?.message || 'Transient network error', {
        category: 'network', code: 'NETWORK_TRANSIENT', retryable: true, requestUrl
      });
    }
    if (['ENOTFOUND', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(String(error?.code || ''))) {
      return new GatewayExecutionError(error?.message || 'Provider configuration error', {
        category: 'configuration', code: 'PROVIDER_CONFIGURATION_ERROR', retryable: false, requestUrl
      });
    }
    return new GatewayExecutionError(error?.message || 'Internal API gateway error', {
      category: 'internal', code: 'API_GATEWAY_INTERNAL_ERROR', retryable: false, requestUrl
    });
  }

  /** 超时文案：报实测耗时 + 真正生效的限流器（三者互不相等，混为一谈即误导排查） */
  private describeTimeout(
    origin: { elapsedMs?: number; limiter?: 'per-attempt' | 'stream-watchdog' } | undefined,
    effectiveTimeoutMs: number
  ): string {
    const elapsedMs = typeof origin?.elapsedMs === 'number' && Number.isFinite(origin.elapsedMs)
      ? Math.max(0, Math.round(origin.elapsedMs))
      : undefined;
    const elapsed = elapsedMs === undefined ? '' : ` after ${elapsedMs}ms`;
    if (origin?.limiter === 'stream-watchdog') {
      return `API request timed out${elapsed} (stream watchdog: idle ${STREAM_IDLE_TIMEOUT_MS}ms / total ${STREAM_TOTAL_TIMEOUT_MS}ms)`;
    }
    return `API request timed out${elapsed} (per-attempt cap ${effectiveTimeoutMs}ms)`;
  }

  private attachGatewayMetadata(
    response: ChatResponse,
    route: ResolvedRoute,
    request: ChatRequest,
    llmRequestId: string,
    attemptCount: number,
    streamed: boolean
  ): void {
    Object.defineProperty(response, '_gatewayMetadata', {
      enumerable: false,
      configurable: true,
      value: {
        llmRequestId,
        providerId: route.providerId,
        routeSource: route.source,
        requestedModel: request.model,
        resolvedModel: request.model || route.model,
        responseModel: response.model,
        attemptCount,
        streamed
      }
    });
  }

  private buildUpstreamHeaders(route: ResolvedRoute, context: ExecutionContext): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${route.apiKey}`
    };
    // 前缀缓存会话亲和（2026-09-28）：上游（如 opencode 类通道）支持按会话头粘实例时，
    // 设置 AI_CACHE_SESSION_HEADER=<头名> 即注入。同时覆盖缓冲与流式请求。
    const cacheSessionHeader = process.env.AI_CACHE_SESSION_HEADER;
    if (cacheSessionHeader) {
      headers[cacheSessionHeader] = resolveCacheSessionKey(context);
    }
    return headers;
  }

  private async persistAttempt(
    route: ResolvedRoute,
    request: ChatRequest,
    context: ExecutionContext,
    llmRequestId: string,
    attempt: AttemptRecord,
    maxAttempts: number,
    requestBytes?: number
  ): Promise<boolean> {
    const response = attempt.response;
    const configuredTimeoutMs = route.timeoutSource === 'environment-default'
      ? context.retryBudget?.policy.defaultRequestTimeoutMs ?? route.timeoutMs ?? this.defaultTimeoutMs
      : route.timeoutMs ?? this.defaultTimeoutMs;
    return telemetryWriter.createLlmAttempt({
      id: `lla_${randomUUID()}`,
      llmRequestId,
      parentExecutionId: context.parentExecutionId || context.executionLogId || null,
      promptCallId: context.promptCallId || null,
      rootExecutionId: context.rootExecutionId || llmRequestId,
      traceId: context.traceId || null,
      userId: context.userId || null,
      sessionId: context.sessionId || null,
      sourceEntry: context.sourceEntry || 'platform',
      promptAttemptNo: context.promptAttemptNo || 1,
      transportAttemptNo: attempt.attempt,
      maxAttempts,
      providerId: route.providerId,
      providerType: route.providerType,
      routeSource: route.source,
      requestedModel: request.model || null,
      resolvedModel: attempt.resolvedModel,
      responseModel: response?.model || null,
      endpointHost: this.resolveEndpointHost(route.endpoint),
      success: attempt.success,
      retryable: attempt.retryable ?? null,
      willRetry: attempt.willRetry,
      statusCode: attempt.statusCode || null,
      errorCategory: attempt.errorCategory || null,
      errorCode: attempt.errorCode || null,
      errorMessage: attempt.errorMessage ? this.truncate(String(redactLogValue(attempt.errorMessage)), 512) : null,
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt,
      durationMs: attempt.durationMs,
      backoffMs: attempt.backoffMs || null,
      retryAfterMs: attempt.retryAfterMs || null,
      configuredTimeoutMs,
      effectiveTimeoutMs: Math.min(configuredTimeoutMs, MAX_SINGLE_ATTEMPT_TIMEOUT_MS),
      promptTokens: response?.usage?.prompt_tokens || null,
      completionTokens: response?.usage?.completion_tokens || null,
      totalTokens: response?.usage?.total_tokens || null,
      finishReason: response?.choices?.[0]?.finish_reason || null,
      completionId: response?.id || null,
      providerRequestId: attempt.providerRequestId || null,
      messageCount: request.messages?.length || 0,
      requestBytes: requestBytes ?? Buffer.byteLength(JSON.stringify(request), 'utf8'),
      responseBytes: attempt.responseBytes || null,
      // KV 前缀缓存可观测列（2026-08）：TTFT 与缓存命中
      // 兼容两种 usage 形态：DeepSeek 新版 prompt_tokens_details.cached_tokens / OpenAI 旧版 prompt_cache_hit_tokens
      ttftMs: (response as any)?.ttftMs ?? null,
      promptCacheHitTokens: (response as any)?.usage?.prompt_tokens_details?.cached_tokens
        ?? (response as any)?.usage?.prompt_cache_hit_tokens
        ?? null,
      // 2026-11-07：provider 普遍只回 cached_tokens、不回 uncached_tokens（实测 2305/3675 行 miss 为 NULL），
      // 用 hit+miss 当分母的脚本会把 miss 缺失当 0，命中率直接虚报成 100%。
      // 上游没给 miss 时用 prompt_tokens - cached 推导，让命中率的分母恒成立。
      promptCacheMissTokens: deriveCacheMissTokens(response),
      expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      metadata: JSON.stringify({
        temperature: request.temperature ?? null,
        max_tokens: request.max_tokens ?? null,
        model: request.model ?? null,
        thinkingMode: route.thinkingMode ?? null,
        reasoningEffort: route.reasoningEffort ?? null,
        executionMode: attempt.executionMode ?? null,
        // 缓存亲和键（2026-10-02）：与 AI_CACHE_SESSION_HEADER 头一致；
        // 按 key+createdAt 分组即可离线区分「会话首轮冷启动」与「轮间前缀质量」
        cacheAffinityKey: resolveCacheSessionKey(context) || null,
        // Wire 前缀指纹（2026-12-13）：同会话比对 wireSystemHash/wireHeadHash 即可直接定位前缀漂移
        wireSystemHash: attempt.wirePrefix?.wireSystemHash ?? null,
        wireHeadHash: attempt.wirePrefix?.wireHeadHash ?? null,
        wireHeadRole: attempt.wirePrefix?.wireHeadRole ?? null,
        wireFolded: attempt.wirePrefix?.wireFolded ?? null,
        // 可观测增量（2026-08）：TTFT 与缓存命中（列已落、此处保留 JSON 冗余）
        ttftMs: (response as any)?.ttftMs ?? null,
        // 思考 token（2026-12-01）：与 TTFT 并排落 metadata，排查慢调用时可直接区分
        // 「上游排队/首字慢」与「思考预算爆掉」；该列不做 schema 变更，避免运行中库迁移。
        reasoningTokens: (response as any)?.usage?.completion_tokens_details?.reasoning_tokens
          ?? (response as any)?.usage?.reasoning_tokens
          ?? null,
        promptCacheHitTokens: (response as any)?.usage?.prompt_tokens_details?.cached_tokens
          ?? (response as any)?.usage?.prompt_cache_hit_tokens
          ?? null,
        promptCacheMissTokens: deriveCacheMissTokens(response),
      })
    });
  }

  private async logExecution(
    route: ResolvedRoute,
    request: ChatRequest,
    response: ChatResponse | undefined,
    context: ExecutionContext,
    llmRequestId: string,
    startTime: number,
    attemptsMade: number,
    success: boolean,
    errorMessage?: string,
    statusCode?: number,
    attempts: AttemptRecord[] = [],
    finalError?: GatewayExecutionError,
    attemptTelemetryComplete = true,
    maxAttempts = 1
  ): Promise<void> {
    const durationMs = Date.now() - startTime;
    const contentPreview = response?.choices?.[0]?.message?.content?.slice(0, 120);
    const executionMode = attempts[0]?.executionMode || 'buffered';
    const logData = {
      traceId: context.traceId, llmRequestId,
      userId: context.userId, sessionId: context.sessionId, callerAgent: context.callerAgent,
      sourceEntry: context.sourceEntry, model: request.model || route.model, source: route.source,
      providerId: route.providerId, providerType: route.providerType, statusCode,
      requestPath: context.requestPath, durationMs, attempts: attemptsMade, success,
      usage: response?.usage, finishReason: response?.choices?.[0]?.finish_reason,
      contentPreview, errorCategory: finalError?.category, errorCode: finalError?.code, errorMessage,
      executionMode
    };
    if (success) {
      logger.info('[api-gateway] execution succeeded', logData);
    } else {
      logger.error('[api-gateway] execution failed', logData);
    }

    const promptTokens = attempts.reduce((sum, item) => sum + (item.response?.usage?.prompt_tokens || 0), 0);
    const completionTokens = attempts.reduce((sum, item) => sum + (item.response?.usage?.completion_tokens || 0), 0);
    await telemetryWriter.createAgentCall({
      id: llmRequestId,
      agentId: 'api-gateway',
      userId: context.userId || 'system',
      sourceEntry: context.sourceEntry || 'platform',
      traceId: context.traceId || null,
      // 会话归因（2026-09-17）：从 metadata JSON 升为真列，供"按会话核算 token/成本"聚合
      sessionId: context.sessionId || null,
      callerAgent: context.callerAgent || null,
      userRole: context.userRole || 'user',
      input: JSON.stringify(this.sanitizeRequest(request)).slice(0, 1000),
      output: contentPreview ? JSON.stringify({ content: contentPreview }) : null,
      success,
      durationMs,
      tokensUsed: promptTokens + completionTokens || null,
      error: errorMessage || null,
      errorCode: success ? null : (finalError?.code || 'API_GATEWAY_EXECUTION_FAILED'),
      executionLayer: 'api-gateway',
      actorType: context.skillId ? 'skill' : context.agentId ? 'agent' : 'system',
      actorId: context.skillId || context.agentId || context.callerAgent || 'api-gateway',
      parentExecutionId: context.parentExecutionId || context.executionLogId || null,
      rootExecutionId: context.rootExecutionId || llmRequestId,
      promptCallId: context.promptCallId || null,
      providerId: route.providerId,
      providerType: route.providerType,
      routeSource: route.source,
      model: request.model || route.model,
      statusCode: statusCode || null,
      attemptCount: attemptsMade,
      maxAttempts,
      promptTokens: promptTokens || null,
      completionTokens: completionTokens || null,
      finishReason: response?.choices?.[0]?.finish_reason || null,
      completionId: response?.id || null,
      errorCategory: success ? null : (finalError?.category || 'internal'),
      metadata: JSON.stringify({
        layer: 'api-gateway-v2', executionLayer: 'api-gateway',
        executionMode,
        skillId: context.skillId || null, agentId: context.agentId || null,
        sessionId: context.sessionId || null,
        conversationId: context.conversationId || null,
        pathId: context.pathId || null,
        taskId: context.taskId || null,
        language: context.locale?.language || null,
        timeZone: context.locale?.timeZone || null,
        providerId: route.providerId, providerType: route.providerType,
        routeSource: route.source, model: request.model || route.model,
        statusCode, attempts: attemptsMade, maxAttempts,
        requestPath: context.requestPath, messageCount: request.messages?.length || 0,
        requestParams: {
          temperature: request.temperature ?? null,
          max_tokens: request.max_tokens ?? null,
          model: request.model ?? null,
        },
        finishReason: response?.choices?.[0]?.finish_reason, completionId: response?.id,
        promptCallId: context.promptCallId || null,
        recoveredByRetry: success && attemptsMade > 1,
        retryBudget: {
          id: context.retryBudget?.id || null,
          limits: context.retryBudget?.limits || null,
          used: context.retryBudget?.used || null,
          policy: context.retryBudget?.policy || null,
          exhaustedBy: context.retryBudget?.exhaustedBy || null
        },
        attemptTelemetryComplete,
        experimentId: context.experimentId || null, runId: context.runId || null
      })
    });
  }

  /**
   * 按**模型能力**构造思考相关字段（见 doc/MODEL_GATEWAY_DESIGN.md §4.4）。
   * 具体策略在纯函数 `buildThinkingPolicy` 内，便于单测与预览复用。
   */
  private applyThinkingMode(route: ResolvedRoute, requestBody: ChatRequest): void {
    const policy = buildThinkingPolicy({
      modelId: String(requestBody.model || route.model || ''),
      thinkingMode: route.thinkingMode as ThinkingMode,
      reasoningEffort: route.reasoningEffort as ReasoningEffort,
      maxTokens: typeof requestBody.max_tokens === 'number' ? requestBody.max_tokens : undefined,
    });
    applyThinkingPolicyToBody(requestBody, policy);
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (!signal) return new Promise(resolve => setTimeout(resolve, ms));
    if (signal.aborted) {
      return Promise.reject(new GatewayExecutionError('API request canceled', {
        category: 'caller_abort', code: 'CALLER_ABORTED', retryable: false
      }));
    }
    return new Promise((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(new GatewayExecutionError('API request canceled', {
          category: 'caller_abort', code: 'CALLER_ABORTED', retryable: false
        }));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, ms);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  private normalizeExecutionError(error: unknown): GatewayExecutionError {
    if (error instanceof GatewayExecutionError) return error;
    return new GatewayExecutionError(error instanceof Error ? error.message : String(error), {
      category: 'internal', code: 'API_GATEWAY_INTERNAL_ERROR', retryable: false
    });
  }

  /**
   * 重试预算耗尽的终止错误。
   * 继承最后一次真实失败的 category（provider_http / provider_timeout …），避免把上游故障
   * 归因成平台 internal；code 仍保留 RETRY_BUDGET_EXHAUSTED 作为网关终止信号。
   */
  private buildRetryBudgetError(lastError: GatewayExecutionError | null): GatewayExecutionError {
    const inherited = lastError && lastError.category !== 'internal' ? lastError.category : 'internal';
    return new GatewayExecutionError('Provider request retry budget exhausted', {
      category: inherited,
      code: 'RETRY_BUDGET_EXHAUSTED',
      retryable: false,
      ...(lastError?.statusCode ? { statusCode: lastError.statusCode } : {}),
      ...(lastError?.requestUrl ? { requestUrl: lastError.requestUrl } : {})
    });
  }

  private resolveBackoffMs(
    attempt: number,
    baseDelayMs: number,
    jitterEnabled: boolean,
    retryAfterMs?: number
  ): number {
    const cap = Math.min(10_000, baseDelayMs * 2 ** Math.max(0, attempt - 1));
    const localDelay = jitterEnabled ? Math.floor(Math.random() * cap) : cap;
    return Math.max(localDelay, retryAfterMs || 0);
  }

  private resolveProviderRequestId(headers: Record<string, string>): string | undefined {
    return headers['x-request-id'] || headers['openai-request-id'] || headers['request-id'] || headers['cf-ray'];
  }

  private resolveEndpointHost(endpoint: string): string | null {
    try { return new URL(endpoint).host; } catch { return null; }
  }

  private sanitizeRequest(request: ChatRequest): Record<string, unknown> {
    return redactLogValue({
      model: request.model,
      temperature: request.temperature,
      max_tokens: request.max_tokens,
      messageCount: request.messages?.length || 0,
      messages: (request.messages || []).map(message => ({
        role: message.role,
        content: summarizeContentForLog(message.content)
      }))
    }) as Record<string, unknown>;
  }

  private isJsonContentType(contentType: string): boolean {
    return /application\/json/i.test(contentType) || /application\/problem\+json/i.test(contentType);
  }

  private truncate(value: string, max: number): string {
    const normalized = (value || '').replace(/\s+/g, ' ').trim();
    return normalized.length <= max ? normalized : `${normalized.slice(0, max)}...`;
  }

  private resolveChatCompletionsUrl(endpoint: string): string {
    return resolveChatCompletionsUrl(endpoint);
  }

  private generateTraceId(): string {
    return `gw-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
  }
}

/**
 * 本次路由是否需要把 system 折叠进 user（见 resolveSystemPromptFoldPolicy）。
 *
 * 能力按**模型实际归属的供应商**解析：skill 级端点覆盖会把 route.providerId 改成
 * `skill:<id>`，直接按 route.providerId 查表会落到「未登记=支持 system」而漏折叠。
 * 模型不在注册表（用户自有模型）时回落到 route.providerId 的声明。
 */
export function shouldFoldSystemPromptForRoute(route: Pick<ResolvedRoute, 'providerId' | 'model'>): boolean {
  const declaredProvider = resolveModelRef(String(route.model || ''))?.providerId;
  return resolveSystemPromptFoldPolicy(providerSupportsSystemRole(declaredProvider || route.providerId));
}

/**
 * 日志摘要：文本截断，图片块只留类型与 data URL 体积（base64 明文不进日志）。
 */
export function summarizeContentForLog(content: ChatMessageContent | undefined | null): string {
  if (typeof content === 'string') return content.slice(0, 500);
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (part?.type === 'text') return part.text || '';
      if (part?.type === 'image_url') return `[image ${String(part.image_url?.url || '').length} chars]`;
      return '[unknown block]';
    })
    .join(' ')
    .slice(0, 500);
}
