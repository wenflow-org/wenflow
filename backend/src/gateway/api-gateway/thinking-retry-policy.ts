/**
 * 重试与思考降级策略（2026-12-14 从 executor.ts 迁出）。
 *
 * 职责边界：
 * - 语义失败（空输出/截断/超时）重试时关闭思考的定向调整；
 * - 重试预算判定（可重试性、attempt 上限、transport/upstream 预算耗尽归因）；
 * - 退避时长（指数上限 + 可选抖动 + Retry-After 下限）；
 * - 预算耗尽终止错误的构造（继承最后一次真实失败类别）。
 *
 * 不 import executor.ts；只依赖 GatewayExecutionError / RetryBudget 类型。
 */
import { GatewayExecutionError } from './failure-classification';
import type { RetryBudget } from './retry-budget';
import type { ChatRequest } from './types';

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

export function shouldDisableThinkingOnRetry(errorCode: string | null | undefined): boolean {
  return RETRY_DISABLE_THINKING_CODES.has(String(errorCode || ''));
}

/**
 * 语义失败定向重试：空内容 / 被截断 / 超时的重试都关思考（不翻倍 maxTokens）。
 * 见 doc/MODEL_GATEWAY_DESIGN.md §4.5。
 */
export function disableThinkingForRetry(request: ChatRequest): ChatRequest {
  return { ...request, thinking: { type: 'disabled' }, reasoning_effort: undefined };
}

export interface RetryDecision {
  retryEligible: boolean;
  willRetry: boolean;
  retryBudgetExhausted: boolean;
}

export interface RetryDecisionParams {
  error: GatewayExecutionError;
  attempt: number;
  maxAttempts: number;
  streamStarted: boolean;
  retryBudget: RetryBudget;
  transportMaxAttempts: number;
}

/**
 * 单次 attempt 失败后的重试判定（纯决策，副作用仅限给 retryBudget.exhaustedBy 归因）。
 *
 * 判定顺序与拆分前逐行一致：
 * 1) 可重试 = error.retryable 且 Retry-After 不超过自动等待上限；
 * 2) 内容已透传（streamStarted）不再重试；
 * 3) 预算已尽 → 记录 exhaustedBy（upstream-attempts 优先于 transport-retries）。
 */
export function decideRetry(params: RetryDecisionParams): RetryDecision {
  const { error, attempt, maxAttempts, streamStarted, retryBudget, transportMaxAttempts } = params;
  const retryEligible = error.retryable
    && (!error.retryAfterMs || error.retryAfterMs <= retryBudget.policy.maxRetryAfterMs);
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
  return { retryEligible, willRetry, retryBudgetExhausted };
}

export function resolveBackoffMs(
  attempt: number,
  baseDelayMs: number,
  jitterEnabled: boolean,
  retryAfterMs?: number
): number {
  const cap = Math.min(10_000, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const localDelay = jitterEnabled ? Math.floor(Math.random() * cap) : cap;
  return Math.max(localDelay, retryAfterMs || 0);
}

/** 退避等待；调用方取消时立即结束等待（错误码 CALLER_ABORTED，语义与拆分前一致） */
export function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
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

/**
 * 重试预算耗尽的终止错误。
 * 继承最后一次真实失败的 category（provider_http / provider_timeout …），避免把上游故障
 * 归因成平台 internal；code 仍保留 RETRY_BUDGET_EXHAUSTED 作为网关终止信号。
 */
export function buildRetryBudgetError(lastError: GatewayExecutionError | null): GatewayExecutionError {
  const inherited = lastError && lastError.category !== 'internal' ? lastError.category : 'internal';
  return new GatewayExecutionError('Provider request retry budget exhausted', {
    category: inherited,
    code: 'RETRY_BUDGET_EXHAUSTED',
    retryable: false,
    ...(lastError?.statusCode ? { statusCode: lastError.statusCode } : {}),
    ...(lastError?.requestUrl ? { requestUrl: lastError.requestUrl } : {})
  });
}
