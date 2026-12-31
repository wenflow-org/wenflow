/**
 * 提供商错误分类（2026-12-14 从 executor.ts 迁出）。
 *
 * 职责边界：
 * - HTTP 状态码 → 失败类别/错误码/可重试性（含 domestic relay 的 403/410/422 特判）；
 * - 传输层异常归一化（超时、取消、DNS/TLS、SSRF、响应体超限）；
 * - Chat Completion 信封校验（非 JSON、缺 choices、截断语义）；
 * - 统一错误构造：日志文案、错误码、HTTP 行为保持不变。
 *
 * 不 import executor.ts；超时文案依赖 stream-watchdog（单向依赖）。
 */
import { GatewayExecutionError } from './failure-classification';
import { SafeHttpBodyLimitError, UnsafeUrlError } from '../../utils/safe-http';
import { describeTimeout, type TimeoutOrigin } from './stream-watchdog';
import { truncate } from './executor-types';
import type { ChatResponse } from './types';
export { truncate } from './executor-types';

export function isJsonContentType(contentType: string): boolean {
  return /application\/json/i.test(contentType) || /application\/problem\+json/i.test(contentType);
}

export interface HttpFailureParams {
  statusCode: number;
  body: string;
  requestUrl: string;
  contentType: string;
  retryAfterMs?: number;
}

/**
 * 403 也可能是上游的**临时访问限制**（AgnesAI 等中转在并发/长会话下会回
 * `unusual activity` / `temporarily restricted`）。这类 403 与真正的 key 失效
 * 语义相反：key 仍有效，稍后重试即可。若按 authentication 处理，会跳过 composer
 * 重试并直接把课堂打进 failed（2026-12-13 长测 paper 实测）。
 */
export function isTransientProviderRestriction(status: number, body: string): boolean {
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

export function isQuotaOrBalanceError(status: number, body: string): boolean {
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
 * 非 2xx 状态码 → 统一失败错误（缓冲与流式两条路径共用同一分类口径）。
 *
 * 410 归瞬态（修复批 11-①，u04 批 J critical 实证）：中转网关（newapi）回 410
 * "openai_error" 是上游渠道池路由抖动——同一分钟内同 skill 其他调用全部成功、
 * 数分钟后同调用也成功。按「4xx=永久」的旧分类它会跳过 composer 重试，
 * 直接把路径生成打进终态 failed（学习者看到 generating→failed，整课缺失）。
 * 422 内容安全筛查抖动（修复批 11-① 追加，u07 批 K critical 实证）：良性学习目标
 * 被上游筛查间歇性拒绝（同内容重试即过、同分钟内多 skill 同时中招）——同样按瞬态
 * 处理，composer 在 maxAttempts 内立即重试一次。
 */
/**
 * 模型不存在 / 上游无可用渠道：属于确定性配置错误（不是瞬时故障），
 * 重试不会成功，必须 0 重试立刻返回给调用方暴露配置问题。
 */
export function isModelNotFoundError(status: number, body: string): boolean {
  if (status !== 400 && status !== 404 && status !== 503) return false;
  const normalized = String(body || '').toLowerCase();
  return normalized.includes('model_not_found')
    || normalized.includes('model does not exist')
    || normalized.includes('no available channel')
    || normalized.includes('无可用渠道')
    || (status === 404 && normalized.includes('model'));
}

export function throwHttpStatusError(params: HttpFailureParams): never {
  const { statusCode, body, requestUrl, contentType, retryAfterMs } = params;
  const quota = isQuotaOrBalanceError(statusCode, body);
  const transientForbidden = isTransientProviderRestriction(statusCode, body);
  const authentication = statusCode === 401 || (statusCode === 403 && !quota && !transientForbidden);
  const modelNotFound = isModelNotFoundError(statusCode, body);
  const contentScreeningFlake = /content safety screening/i.test(String(body ?? ''));
  const retryable = !quota && !authentication && !modelNotFound
    && (statusCode >= 500 || statusCode === 429 || statusCode === 408 || statusCode === 425 || statusCode === 410 || contentScreeningFlake || transientForbidden);
  throw new GatewayExecutionError(
    `API request failed with status ${statusCode}: ${truncate(body, 500)}`,
    {
      category: quota ? 'quota' : authentication ? 'authentication' : modelNotFound ? 'configuration' : (statusCode === 429 || transientForbidden) ? 'rate_limit' : 'provider_http',
      code: quota ? 'QUOTA_EXHAUSTED' : authentication ? 'AUTH_INVALID' : modelNotFound ? 'MODEL_NOT_FOUND' : (statusCode === 429 || transientForbidden) ? 'RATE_LIMITED' : `UPSTREAM_${statusCode}`,
      statusCode,
      requestUrl,
      contentType,
      retryable,
      retryAfterMs
    }
  );
}

export interface NonJsonResponseParams {
  statusCode: number;
  responseText: string;
  requestUrl: string;
  contentType: string;
}

/** 缓冲路径：200 但 content-type 不是 JSON（无法解析成 chat completion 信封） */
export function throwNonJsonResponseError(params: NonJsonResponseParams): never {
  const { statusCode, responseText, requestUrl, contentType } = params;
  throw new GatewayExecutionError(
    `API returned non-JSON response (content-type: ${contentType || 'unknown'}) from ${requestUrl}. Body preview: ${truncate(responseText, 300)}`,
    {
      category: 'protocol', code: 'NON_JSON_RESPONSE', statusCode,
      requestUrl, contentType, retryable: false
    }
  );
}

function readErrorField(error: unknown, field: 'code' | 'message'): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  return (error as Record<string, unknown>)[field];
}

/**
 * 传输层错误归一化（缓冲路径与流式路径共用）
 *
 * `origin` 由调用点补上本次尝试的实测耗时与真正生效的限流器：超时文案必须报实际事实，
 * 不能报配置上限——流式路径有三个限流器（空闲 / 总时长 / 单次上限），先触发的往往不是
 * 上限，写上限会把排查方向带偏（评审 F21）。
 */
export function classifyTransportError(
  error: unknown,
  requestUrl: string,
  effectiveTimeoutMs: number,
  origin?: TimeoutOrigin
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
  const code = readErrorField(error, 'code');
  const message = readErrorField(error, 'message');
  if (code === 'ERR_CANCELED') {
    return new GatewayExecutionError('API request canceled', {
      category: 'caller_abort', code: 'CALLER_ABORTED', retryable: false, requestUrl
    });
  }
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout|超时/i.test(String(message || ''))) {
    return new GatewayExecutionError(describeTimeout(origin, effectiveTimeoutMs), {
      category: 'provider_timeout', code: 'ATTEMPT_TIMEOUT', retryable: true, requestUrl
    });
  }
  if (['ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ECONNREFUSED'].includes(String(code || ''))) {
    return new GatewayExecutionError((message || 'Transient network error') as string, {
      category: 'network', code: 'NETWORK_TRANSIENT', retryable: true, requestUrl
    });
  }
  if (['ENOTFOUND', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(String(code || ''))) {
    return new GatewayExecutionError((message || 'Provider configuration error') as string, {
      category: 'configuration', code: 'PROVIDER_CONFIGURATION_ERROR', retryable: false, requestUrl
    });
  }
  return new GatewayExecutionError((message || 'Internal API gateway error') as string, {
    category: 'internal', code: 'API_GATEWAY_INTERNAL_ERROR', retryable: false, requestUrl
  });
}

export function normalizeExecutionError(error: unknown): GatewayExecutionError {
  if (error instanceof GatewayExecutionError) return error;
  return new GatewayExecutionError(error instanceof Error ? error.message : String(error), {
    category: 'internal', code: 'API_GATEWAY_INTERNAL_ERROR', retryable: false
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

/**
 * 把 assistant message.content 归一为纯文本（T6-03）。
 * OpenAI 兼容实现可能回 content-part 数组（[{ type:'text', text }] 或 { text }），
 * 直接按 string 判会把合法响应打成非重试 INVALID_RESPONSE_SCHEMA。
 * 兼容 type: text / output_text 以及仅带 text 的部件；图片/工具等非文本部件忽略。
 */
export function extractAssistantContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part: unknown) => {
    if (typeof part === 'string') return part;
    const record = asRecord(part);
    const type = typeof record.type === 'string' ? record.type.toLowerCase() : '';
    if (type && type !== 'text' && type !== 'output_text') return '';
    return typeof record.text === 'string' ? record.text : '';
  }).join('');
}

/** 响应是否带了 reasoning 字段（OpenRouter 的 reasoning / reasoning_details、DeepSeek 的 reasoning_content）。 */
function hasReasoningOutput(message: Record<string, unknown>): boolean {
  return (typeof message.reasoning_content === 'string' && message.reasoning_content.trim() !== '')
    || (typeof message.reasoning === 'string' && message.reasoning.trim() !== '')
    || (Array.isArray(message.reasoning_details) && message.reasoning_details.length > 0);
}

/** 解析并校验完整 JSON chat completion 信封（缓冲路径与流式 JSON 回退共用） */
export function parseChatResponseBody(
  responseText: string,
  requestUrl: string,
  contentType: string,
  statusCode: number
): ChatResponse {
  try {
    const rawResponse = JSON.parse(responseText) as unknown;
    const rawRecord = asRecord(rawResponse);
    const dataRecord = asRecord(rawRecord.data);
    const parsedResponse = (
      !Array.isArray(rawRecord.choices) && Array.isArray(dataRecord.choices)
        ? {
            ...rawRecord,
            ...dataRecord,
            model: dataRecord.model || rawRecord.model,
            usage: dataRecord.usage || rawRecord.usage
          }
        : rawResponse
    ) as ChatResponse;
    if (!parsedResponse || typeof parsedResponse !== 'object'
      || !Array.isArray(parsedResponse.choices)
      || parsedResponse.choices.length === 0) {
      throw new GatewayExecutionError(
        `API returned an invalid chat completion envelope from ${requestUrl}. Body preview: ${truncate(responseText, 300)}`,
        {
          category: 'protocol', code: 'INVALID_RESPONSE_SCHEMA', statusCode,
          requestUrl, contentType, retryable: false
        }
      );
    }
    const firstChoice = asRecord(parsedResponse.choices[0]);
    const message = asRecord(firstChoice.message);
    const content = extractAssistantContentText(message.content);
    if (!content.trim()) {
      // 语义失败单列：思考/输出预算耗尽导致 content 为空（finish_reason=length）。
      // 可重试，且重试时关闭思考（定向调整，而非整包翻倍 maxTokens）。
      const finishReason = String(firstChoice.finish_reason || '');
      const truncated = finishReason === 'length';
      // T6-03：finish_reason 非 length 但正文为空、只有 reasoning 字段（content:null + reasoning），
      // 不能当非重试协议错误晾给用户；单独归类为可重试的“只有思考没有正文”，让重试预算兜一层。
      const reasoningOnly = !truncated && hasReasoningOutput(message);
      throw new GatewayExecutionError(
        truncated
          ? `API returned empty content with finish_reason=length (reasoning consumed the output budget) from ${requestUrl}. Body preview: ${truncate(responseText, 300)}`
          : reasoningOnly
            ? `API returned reasoning-only output without assistant content (finish_reason=${finishReason || 'unknown'}); upstream may have omitted final text from ${requestUrl}. Body preview: ${truncate(responseText, 300)}`
          : `API returned an invalid chat completion envelope from ${requestUrl}. Body preview: ${truncate(responseText, 300)}`,
        {
          category: 'protocol',
          code: truncated ? 'TRUNCATED_EMPTY_OUTPUT' : reasoningOnly ? 'REASONING_ONLY_EMPTY_OUTPUT' : 'INVALID_RESPONSE_SCHEMA',
          statusCode, requestUrl, contentType,
          retryable: truncated || reasoningOnly
        }
      );
    }
    // 数组形态归一出 string，下游（usage/日志/业务层）统一按 string 读取。
    if (typeof message.content !== 'string') {
      (parsedResponse.choices[0] as { message?: { content?: unknown } }).message = {
        ...message,
        content
      };
    }
    if (String(firstChoice.finish_reason || '') === 'length') {
      // 缓冲路径同款判定（见流式路径注释）：200 + 有内容 + finish_reason=length 是被
      // max_tokens 硬截断的半成品，当成功返回只会让业务层拿到无法解析的 JSON。
      throw new GatewayExecutionError(
        `API returned truncated content (finish_reason=length) from ${requestUrl}: ${content.length} chars. Tail: ${truncate(content.slice(-240), 240)}`,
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
      `API returned invalid JSON from ${requestUrl}. Body preview: ${truncate(responseText, 300)}`,
      {
        category: 'protocol', code: 'INVALID_JSON_RESPONSE', statusCode,
        requestUrl, contentType, retryable: false
      }
    );
  }
}
