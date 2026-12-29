/**
 * 执行遥测与日志（2026-12-14 从 executor.ts 迁出）。
 *
 * 职责边界：
 * - 单次 attempt 落库（llm_execution_attempts）与 agent_call_logs 汇总；
 * - 请求/响应内容的日志摘要与脱敏（base64 图片不进日志）；
 * - 响应对象上的网关元数据（_gatewayMetadata）。
 *
 * 不 import executor.ts；不决定重试策略，只消费调用方给出的 AttemptRecord 快照。
 * 日志文案、字段名、脱敏口径与拆分前逐字节一致。
 */
import { randomUUID } from 'crypto';
import { logger } from '../../utils/logger';
import { redactLogValue, redactSecretText } from '../../utils/secret-redaction';
import { telemetryWriter } from '../../services/metrics/telemetry-writer.service';
import { MAX_SINGLE_ATTEMPT_TIMEOUT_MS } from './stream-watchdog';
import { truncate } from './provider-error-classifier';
import { resolveCacheSessionKey, resolvePromptCacheUsageTelemetry } from './prefix-cache-policy';
import type { AttemptExecutionMode, AttemptRecord, RequestResult } from './executor-types';
import type { ChatMessageContent, ChatRequest, ChatResponse, ExecutionContext, ResolvedRoute } from './types';
import type { GatewayExecutionError } from './failure-classification';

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

export function resolveProviderRequestId(headers: Record<string, string>): string | undefined {
  return headers['x-request-id'] || headers['openai-request-id'] || headers['request-id'] || headers['cf-ray'];
}

function resolveEndpointHost(endpoint: string): string | null {
  try { return new URL(endpoint).host; } catch { return null; }
}

function sanitizeRequest(request: ChatRequest): Record<string, unknown> {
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

export function attachGatewayMetadata(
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

export interface SuccessAttemptRecordParams {
  attempt: number;
  startedAt: Date;
  completedAt: Date;
  result: RequestResult;
  executionMode: AttemptExecutionMode;
}

/** 成功 attempt 的落库快照（字段与拆分前逐项一致） */
export function buildSuccessAttemptRecord(params: SuccessAttemptRecordParams): AttemptRecord {
  const { attempt, startedAt, completedAt, result, executionMode } = params;
  return {
    attempt,
    startedAt,
    completedAt,
    durationMs: completedAt.getTime() - startedAt.getTime(),
    statusCode: result.statusCode,
    success: true,
    retryable: false,
    willRetry: false,
    response: result.response,
    providerRequestId: result.providerRequestId,
    responseBytes: result.responseBytes,
    resolvedModel: result.resolvedModel,
    executionMode,
    wirePrefix: result.wirePrefix
  };
}

export interface FailedAttemptRecordParams {
  attempt: number;
  startedAt: Date;
  completedAt: Date;
  error: GatewayExecutionError;
  willRetry: boolean;
  backoffMs?: number;
  resolvedModel: string;
  executionMode: AttemptExecutionMode;
}

/** 失败 attempt 的落库快照（errorCategory/errorCode/retryAfterMs 原样保留） */
export function buildFailedAttemptRecord(params: FailedAttemptRecordParams): AttemptRecord {
  const { attempt, startedAt, completedAt, error, willRetry, backoffMs, resolvedModel, executionMode } = params;
  return {
    attempt,
    startedAt,
    completedAt,
    durationMs: completedAt.getTime() - startedAt.getTime(),
    statusCode: error.statusCode,
    success: false,
    retryable: error.retryable,
    willRetry,
    errorCategory: error.category,
    errorCode: error.code,
    errorMessage: error.message,
    resolvedModel,
    backoffMs,
    retryAfterMs: error.retryAfterMs,
    executionMode
  };
}

export interface PersistAttemptParams {
  route: ResolvedRoute;
  request: ChatRequest;
  context: ExecutionContext;
  llmRequestId: string;
  attempt: AttemptRecord;
  maxAttempts: number;
  requestBytes?: number;
  defaultTimeoutMs: number;
}

export async function persistAttempt(params: PersistAttemptParams): Promise<boolean> {
  const { route, request, context, llmRequestId, attempt, maxAttempts, defaultTimeoutMs } = params;
  const response = attempt.response;
  const configuredTimeoutMs = route.timeoutSource === 'environment-default'
    ? context.retryBudget?.policy.defaultRequestTimeoutMs ?? route.timeoutMs ?? defaultTimeoutMs
    : route.timeoutMs ?? defaultTimeoutMs;
  const cacheUsage = resolvePromptCacheUsageTelemetry(response);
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
    endpointHost: resolveEndpointHost(route.endpoint),
    success: attempt.success,
    retryable: attempt.retryable ?? null,
    willRetry: attempt.willRetry,
    statusCode: attempt.statusCode || null,
    errorCategory: attempt.errorCategory || null,
    errorCode: attempt.errorCode || null,
    errorMessage: attempt.errorMessage ? truncate(String(redactLogValue(attempt.errorMessage)), 512) : null,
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
    requestBytes: params.requestBytes ?? Buffer.byteLength(JSON.stringify(request), 'utf8'),
    responseBytes: attempt.responseBytes || null,
    // KV 前缀缓存可观测列（2026-08）：TTFT 与缓存命中
    // 兼容两种 usage 形态：DeepSeek 新版 prompt_tokens_details.cached_tokens / OpenAI 旧版 prompt_cache_hit_tokens
    ttftMs: cacheUsage.ttftMs,
    promptCacheHitTokens: cacheUsage.promptCacheHitTokens,
    // 2026-11-07：provider 普遍只回 cached_tokens、不回 uncached_tokens（实测 2305/3675 行 miss 为 NULL），
    // 用 hit+miss 当分母的脚本会把 miss 缺失当 0，命中率直接虚报成 100%。
    // 上游没给 miss 时用 prompt_tokens - cached 推导，让命中率的分母恒成立。
    promptCacheMissTokens: cacheUsage.promptCacheMissTokens,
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
      ttftMs: cacheUsage.ttftMs,
      // 思考 token（2026-12-01）：与 TTFT 并排落 metadata，排查慢调用时可直接区分
      // 「上游排队/首字慢」与「思考预算爆掉」；该列不做 schema 变更，避免运行中库迁移。
      reasoningTokens: cacheUsage.reasoningTokens,
      promptCacheHitTokens: cacheUsage.promptCacheHitTokens,
      promptCacheMissTokens: cacheUsage.promptCacheMissTokens,
    })
  });
}

export interface LogExecutionParams {
  route: ResolvedRoute;
  request: ChatRequest;
  response?: ChatResponse;
  context: ExecutionContext;
  llmRequestId: string;
  startTime: number;
  attemptsMade: number;
  success: boolean;
  errorMessage?: string;
  statusCode?: number;
  attempts?: AttemptRecord[];
  finalError?: GatewayExecutionError;
  attemptTelemetryComplete?: boolean;
  maxAttempts?: number;
}

export async function logExecution(params: LogExecutionParams): Promise<void> {
  const {
    route, request, response, context, llmRequestId, startTime,
    attemptsMade, success, errorMessage, statusCode, finalError,
    attempts = [], attemptTelemetryComplete = true, maxAttempts = 1
  } = params;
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
    input: JSON.stringify(sanitizeRequest(request)).slice(0, 1000),
    output: contentPreview ? JSON.stringify({ content: contentPreview }) : null,
    success,
    durationMs,
    tokensUsed: (promptTokens + completionTokens) || null,
    error: errorMessage ? redactSecretText(errorMessage) : null,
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
