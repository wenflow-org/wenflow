import { randomUUID } from 'crypto';
import { logger } from '../../utils/logger';
import { ResolvedRoute, ChatRequest, ChatResponse, ExecutionContext } from './types';
import { getDefaultAIRequestTimeoutMs } from '../../services/agents/agent-request-timeout.service';
import { getModelMaxParallelRequests, releaseSlot, tryAcquireSlot } from './model-concurrency';
import { safeHttpRequest, safeHttpStreamRequest } from '../../utils/safe-http';
import { isEncryptedSecret } from '../../utils/secret-crypto';
import { GatewayExecutionError, parseRetryAfterMs } from './failure-classification';
import { consumeUpstreamAttempt, createRetryBudget } from './retry-budget';
import { resolveChatCompletionsUrl } from './chat-protocol-adapter';
import {
  classifyTransportError,
  isJsonContentType,
  normalizeExecutionError,
  parseChatResponseBody,
  throwHttpStatusError,
  throwNonJsonResponseError
} from './provider-error-classifier';
import { computeWirePrefixFingerprint } from './prefix-cache-policy';
import {
  STREAM_MAX_RESPONSE_BYTES,
  buildSseChatResponse,
  createStreamAccumulator,
  isSseContentType,
  resolveEffectiveTimeoutMs,
  resolveStreamWatchdogTimeouts,
  shouldBufferFullBody,
  shouldRetryWithoutStreamOptions,
  throwUnsupportedStreamContentTypeError
} from './stream-watchdog';
import {
  buildRetryBudgetError,
  decideRetry,
  delayWithAbort,
  planThinkingRetryRequest,
  resolveBackoffMs
} from './thinking-retry-policy';
import {
  attachGatewayMetadata,
  buildFailedAttemptRecord,
  buildSuccessAttemptRecord,
  logExecution,
  persistAttempt,
  resolveProviderRequestId
} from './attempt-telemetry';
import {
  buildRequestBody,
  buildUpstreamHeaders,
  resolveConcurrencyKey,
  resolvePrivateNetworkPolicy,
  shouldFoldSystemPromptForRoute
} from './request-body-builder';
import { generateGatewayTraceId } from './executor-types';
import type { AttemptRecord, RequestResult } from './executor-types';

type ChatResponseWithRouteMeta = ChatResponse & {
  _routeThinkingMode?: string;
  ttftMs?: number;
};

export { foldSystemMessagesIntoUser, resolveSystemPromptFoldPolicy } from './wire-format';
export type { WirePrefixFingerprint } from './executor-types';
export { computeWirePrefixFingerprint, resolveCacheSessionKey, resolveSessionAffinityValue } from './prefix-cache-policy';
export { summarizeContentForLog } from './attempt-telemetry';
export { resolveConcurrencyKey, shouldFoldSystemPromptForRoute } from './request-body-builder';
// 带图请求的 supportsVision 能力闸门已迁至 request-body-builder.assertVisionAllowed（本文件仅保留编排）。

export class APIExecutor {
  private readonly defaultTimeoutMs = getDefaultAIRequestTimeoutMs();

  async execute(route: ResolvedRoute, request: ChatRequest, context: ExecutionContext): Promise<ChatResponse> {
    const startTime = Date.now();
    const traceId = context.traceId || generateGatewayTraceId();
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
          if (context.onStreamChunk) {
            streamStarted = true;
            context.onStreamChunk(delta);
          }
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
      await logExecution({
        route, request, context: normalizedContext, llmRequestId,
        startTime, attemptsMade: 0, success: false, errorMessage: error.message,
        attempts, finalError: error, attemptTelemetryComplete: true, maxAttempts
      });
      throw error;
    }

    const requestBytes = Buffer.byteLength(JSON.stringify(request), 'utf8');
    /** 定向重试时替换的请求体（如关闭思考）；默认即调用方请求 */
    let currentRequest: ChatRequest = request;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // 本地 per-模型 并发闸门先于 RetryBudget 扣减：
      // 并发满槽属于本地限流，退避重试不应提前烧光上游重试预算（2026-12-29）。
      const concurrencyKey = resolveConcurrencyKey(route, currentRequest.model);
      const concurrencyLimit = getModelMaxParallelRequests(currentRequest.model || route.model);
      const slotAcquired = tryAcquireSlot(concurrencyKey, concurrencyLimit);
      if (slotAcquired && !consumeUpstreamAttempt(retryBudget, attempt > 1)) {
        releaseSlot(concurrencyKey);
        lastError = buildRetryBudgetError(lastError as GatewayExecutionError | null);
        break;
      }
      attemptsMade = attempt;
      const attemptStartedAt = new Date();
      try {
        if (!slotAcquired) {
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
        const record = buildSuccessAttemptRecord({
          attempt,
          startedAt: attemptStartedAt,
          completedAt,
          result,
          executionMode: streamRequested ? 'stream' : 'buffered'
        });
        attempts.push(record);
        attemptTelemetryComplete = await persistAttempt({
          route, request, context: normalizedContext, llmRequestId, attempt: record,
          maxAttempts, requestBytes, defaultTimeoutMs: this.defaultTimeoutMs
        }) && attemptTelemetryComplete;
        attachGatewayMetadata(result.response, route, request, llmRequestId, attempt, streamRequested);
        await logExecution({
          route, request, response: result.response, context: normalizedContext,
          llmRequestId, startTime, attemptsMade: attempt, success: true,
          statusCode: lastStatusCode, attempts, attemptTelemetryComplete, maxAttempts
        });
        return result.response;
      } catch (error) {
        lastError = normalizeExecutionError(error);
        const executionError = lastError as GatewayExecutionError;
        lastStatusCode = executionError.statusCode || lastStatusCode;
        const decision = decideRetry({
          error: executionError,
          attempt,
          maxAttempts,
          streamStarted,
          retryBudget,
          transportMaxAttempts
        });
        if (decision.willRetry) {
          // 能关思考的模型：重试关思考（历史行为）；关不掉思考的模型（canDisableThinking:false）：
          // 不再发无效的 disabled，截断类错误改为追加推理预算（见 thinking-retry-policy）。
          currentRequest = planThinkingRetryRequest(executionError.code, currentRequest, {
            modelId: currentRequest.model || route.model,
            fallbackMaxTokens: route.maxTokens
          });
        }
        const completedAt = new Date();
        const backoffMs = decision.willRetry
          ? resolveBackoffMs(
              attempt,
              retryBudget.policy.retryBaseDelayMs,
              retryBudget.policy.jitterEnabled,
              executionError.retryAfterMs
            )
          : undefined;
        const record = buildFailedAttemptRecord({
          attempt,
          startedAt: attemptStartedAt,
          completedAt,
          error: executionError,
          willRetry: decision.willRetry,
          backoffMs,
          resolvedModel: request.model || route.model,
          executionMode: streamRequested ? 'stream' : 'buffered'
        });
        attempts.push(record);
        attemptTelemetryComplete = await persistAttempt({
          route, request, context: normalizedContext, llmRequestId, attempt: record,
          maxAttempts, requestBytes, defaultTimeoutMs: this.defaultTimeoutMs
        }) && attemptTelemetryComplete;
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
          willRetry: decision.willRetry,
          backoffMs,
          errorMessage: executionError.message
        });

        if (decision.retryBudgetExhausted) {
          lastError = buildRetryBudgetError(lastError as GatewayExecutionError | null);
          break;
        }
        if (!decision.willRetry) break;
        try {
          await this.delay(backoffMs || retryBudget.policy.retryBaseDelayMs, normalizedContext.abortSignal);
        } catch (delayError) {
          lastError = normalizeExecutionError(delayError);
          break;
        }
      }
    }

    const finalError = normalizeExecutionError(lastError || new Error('API execution failed'))
      .attachExecutionMetadata({
        llmRequestId,
        attemptCount: attemptsMade,
        providerId: route.providerId,
        model: request.model || route.model
      });
    await logExecution({
      route, request, context: normalizedContext, llmRequestId,
      startTime, attemptsMade, success: false, errorMessage: finalError.message,
      statusCode: lastStatusCode, attempts, finalError, attemptTelemetryComplete, maxAttempts
    });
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

    const effectiveTimeoutMs = resolveEffectiveTimeoutMs(route, context, this.defaultTimeoutMs);
    const requestUrl = resolveChatCompletionsUrl(route.endpoint);
    // 兼容历史误把 temperature/maxTokens/model 放进 ExecutionContext 的调用点
    const foldSystem = shouldFoldSystemPromptForRoute(route);
    const requestBody = buildRequestBody(route, request, context);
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
        headers: buildUpstreamHeaders(route, context),
        body: requestBody,
        timeoutMs: effectiveTimeoutMs,
        maxResponseBytes: 10 * 1024 * 1024,
        maxRedirects: 0,
        responseType: 'text',
        privateNetworkPolicy: resolvePrivateNetworkPolicy(route),
        signal: context.abortSignal
      });

      const contentType = response.headers['content-type'] || '';
      const responseText = response.data;
      const retryAfterMs = parseRetryAfterMs(response.headers['retry-after']);

      if (response.status < 200 || response.status >= 300) {
        throwHttpStatusError({
          statusCode: response.status,
          body: responseText,
          requestUrl,
          contentType,
          retryAfterMs
        });
      }

      if (!isJsonContentType(contentType)) {
        throwNonJsonResponseError({
          statusCode: response.status,
          responseText,
          requestUrl,
          contentType
        });
      }

      const parsedResponse = this.parseChatResponseBody(responseText, requestUrl, contentType, response.status);
      (parsedResponse as ChatResponseWithRouteMeta)._routeThinkingMode = route.thinkingMode || 'default';

      return {
        response: parsedResponse,
        statusCode: response.status,
        providerRequestId: resolveProviderRequestId(response.headers),
        responseBytes: Buffer.byteLength(responseText || '', 'utf8'),
        resolvedModel: String(requestBody.model || route.model),
        wirePrefix
      };
    } catch (error) {
      throw classifyTransportError(error, requestUrl, effectiveTimeoutMs, {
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
    const effectiveTimeoutMs = resolveEffectiveTimeoutMs(route, context, this.defaultTimeoutMs);
    const requestUrl = resolveChatCompletionsUrl(route.endpoint);
    const foldSystem = shouldFoldSystemPromptForRoute(route);
    const baseBody = buildRequestBody(route, request, context);
    const wirePrefix = computeWirePrefixFingerprint(request.messages, baseBody.messages, foldSystem);
    logger.info('[api-gateway] streaming request started', {
      traceId: context.traceId,
      providerId: route.providerId,
      model: request.model || route.model,
      requestUrl,
      requestPath: context.requestPath
    });
    const headers = buildUpstreamHeaders(route, context);
    const privateNetworkPolicy = resolvePrivateNetworkPolicy(route);
    const watchdogTimeouts = resolveStreamWatchdogTimeouts(effectiveTimeoutMs);

    // 极少数 provider 不识别 stream_options 会报 400：去该参数重试一次（不消耗重试预算）
    for (let pass = 0; pass < 2; pass++) {
      const withUsage = pass === 0;
      const streamStartAt = Date.now();
      const accumulator = createStreamAccumulator({ startAt: streamStartAt, onDelta: onStreamChunk });
      let statusCode = 0;
      let contentType = '';
      let responseHeaders: Record<string, string> = {};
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
          idleTimeoutMs: watchdogTimeouts.idleTimeoutMs,
          totalTimeoutMs: watchdogTimeouts.totalTimeoutMs,
          maxResponseBytes: STREAM_MAX_RESPONSE_BYTES,
          privateNetworkPolicy,
          signal: context.abortSignal,
          onHeaders: (status, responseHeadersValue) => {
            statusCode = status;
            contentType = responseHeadersValue['content-type'] || '';
            responseHeaders = responseHeadersValue;
            accumulator.configureBuffering(shouldBufferFullBody(statusCode, contentType));
          },
          onChunk: (chunk) => {
            accumulator.push(chunk);
          }
        });
        accumulator.finish();
        const snapshot = accumulator.snapshot();
        const retryAfterMs = parseRetryAfterMs(responseHeaders['retry-after']);
        const fullText = snapshot.fullText;

        if (statusCode < 200 || statusCode >= 300) {
          throwHttpStatusError({
            statusCode,
            body: fullText,
            requestUrl,
            contentType,
            retryAfterMs
          });
        }

        const isSse = isSseContentType(contentType);
        const isJson = isJsonContentType(contentType);
        if (!isSse && !isJson) {
          throwUnsupportedStreamContentTypeError({
            statusCode,
            fullText,
            requestUrl,
            contentType
          });
        }

        let parsedResponse: ChatResponse;
        if (isJson) {
          // provider 忽略了 stream 参数并返回完整 JSON：回退缓冲解析
          parsedResponse = this.parseChatResponseBody(fullText, requestUrl, contentType, statusCode);
          (parsedResponse as ChatResponseWithRouteMeta)._routeThinkingMode = route.thinkingMode || 'default';
        } else {
          parsedResponse = buildSseChatResponse({
            snapshot,
            requestUrl,
            contentType,
            statusCode,
            routeModel: route.model,
            requestModel: requestBody.model
          });
          (parsedResponse as ChatResponseWithRouteMeta)._routeThinkingMode = route.thinkingMode || 'default';
          if (snapshot.ttftMs !== undefined) (parsedResponse as ChatResponseWithRouteMeta).ttftMs = snapshot.ttftMs;
        }

        return {
          response: parsedResponse,
          statusCode,
          providerRequestId: resolveProviderRequestId(responseHeaders),
          responseBytes: snapshot.responseBytes,
          resolvedModel: String(requestBody.model || route.model),
          wirePrefix
        };
      } catch (error) {
        const mapped = classifyTransportError(error, requestUrl, effectiveTimeoutMs, {
          elapsedMs: Date.now() - streamStartAt,
          limiter: 'stream-watchdog'
        });
        if (shouldRetryWithoutStreamOptions(pass, mapped)) {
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
    throw classifyTransportError(new Error('Stream execution exhausted'), requestUrl, effectiveTimeoutMs);
  }

  /** 解析并校验完整 JSON chat completion 信封（缓冲路径与流式 JSON 回退共用） */
  private parseChatResponseBody(responseText: string, requestUrl: string, contentType: string, statusCode: number): ChatResponse {
    return parseChatResponseBody(responseText, requestUrl, contentType, statusCode);
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> { return delayWithAbort(ms, signal); }
}
