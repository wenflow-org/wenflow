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
import { getModelDefinition } from '../../config/models.config';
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
 * - `REASONING_ONLY_EMPTY_OUTPUT`：finish_reason=stop 但只返回推理字段、正文为空（如 buffered
 *   模式下小判官被思考吞空正文）——原样带思考重试会连续 3 次撞同一堵墙（实测 92s），重试应关思考；
 * - `ATTEMPT_TIMEOUT`：首字/空闲/总时长任一超时。原地带思考重试最容易再撞一次同样的墙。
 */
const RETRY_DISABLE_THINKING_CODES: ReadonlySet<string> = new Set([
  'TRUNCATED_EMPTY_OUTPUT', 'TRUNCATED_OUTPUT', 'REASONING_ONLY_EMPTY_OUTPUT', 'ATTEMPT_TIMEOUT'
]);

/**
 * 只有「预算被推理吃光 / 只吐推理无正文」的失败，在模型关不掉思考时才值得加预算重试。
 * ATTEMPT_TIMEOUT 加预算只会让一次慢请求可能跑更久，保持原样重试（不关思考、不抬预算）。
 */
const RETRY_RAISE_BUDGET_CODES: ReadonlySet<string> = new Set([
  'TRUNCATED_EMPTY_OUTPUT', 'TRUNCATED_OUTPUT', 'REASONING_ONLY_EMPTY_OUTPUT'
]);

/**
 * 模型是否真的能靠 `thinking:{type:'disabled'}` 关掉思考。
 * 未登记 / 未声明该字段 → true（保持历史行为：重试可关思考）；
 * 声明 `canDisableThinking:false` → false（2026-12-15 实测 newapi 上 agnes-2.5-flash /
 * muse-ember-1.1 接受 disabled 但仍返回 reasoning tokens，正文照样被吃空）。
 */
export function canDisableThinking(modelId: string | null | undefined): boolean {
  const id = String(modelId || '').trim();
  if (!id) return true;
  return getModelDefinition(id)?.canDisableThinking !== false;
}

export function shouldDisableThinkingOnRetry(
  errorCode: string | null | undefined,
  modelId?: string | null
): boolean {
  return RETRY_DISABLE_THINKING_CODES.has(String(errorCode || '')) && canDisableThinking(modelId);
}

/**
 * 模型关不掉思考、且失败是截断/正文为空 → 重试不再发无效的 disabled，改为追加推理预算。
 */
export function shouldRaiseThinkingBudgetOnRetry(
  errorCode: string | null | undefined,
  modelId?: string | null
): boolean {
  return RETRY_RAISE_BUDGET_CODES.has(String(errorCode || '')) && !canDisableThinking(modelId);
}

/**
 * 语义失败定向重试：空内容 / 被截断 / 超时的重试都关思考（不翻倍 maxTokens）。
 * 见 doc/architecture/MODEL_GATEWAY_DESIGN.md §4.5。
 */
export function disableThinkingForRetry(request: ChatRequest): ChatRequest {
  return { ...request, thinking: { type: 'disabled' }, reasoning_effort: undefined };
}

/**
 * 关不掉思考的模型（canDisableThinking:false）的定向重试：**不**发 disabled，改为把
 * 调用方声明的输出预算抬高一个 reasoningReserveTokens。真正上线时 thinking-policy 还会
 * 再叠一次推理预留并以 maxOutputTokens 封顶，所以一次重试的 wire 预算 = 原预算 + 2×reserve
 * （受硬上限约束）；每次重试最多 +1 个 reserve，不做无上限翻倍。
 *
 * 例：muse-ember-1.1（reserve=8192）max_tokens=32 首趟实际发 8224，仍 TRUNCATED_EMPTY_OUTPUT
 * 时重试改发 16416（不再发 thinking:{type:'disabled'}）。
 */
export function raiseThinkingBudgetForRetry(
  request: ChatRequest,
  modelId?: string | null,
  fallbackMaxTokens?: number
): ChatRequest {
  const id = String(modelId || request.model || '').trim();
  const model = id ? getModelDefinition(id) : undefined;
  const reserve = model?.reasoningReserveTokens ?? 0;
  if (!model?.supportsThinking || reserve <= 0) return request;
  const baseline = typeof request.max_tokens === 'number' && Number.isFinite(request.max_tokens)
    ? request.max_tokens
    : fallbackMaxTokens;
  if (typeof baseline !== 'number' || !Number.isFinite(baseline) || baseline <= 0) return request;
  // wire 预算 = 声明预算 + reserve（由 thinking-policy 叠加）→ 声明预算最多抬到 hardCap - reserve
  const declaredCap = typeof model.maxOutputTokens === 'number'
    ? Math.max(baseline, model.maxOutputTokens - reserve)
    : Infinity;
  const next = Math.min(baseline + reserve, declaredCap);
  if (next <= baseline) return request;
  return { ...request, max_tokens: next };
}

/**
 * 语义失败重试时的请求调整入口（executor 用）：
 * - 能关思考的模型 → 关思考（历史行为）；
 * - 关不掉思考的模型 → 截断类错误加预算；超时类错误不动（原样再试）。
 */
export function planThinkingRetryRequest(
  errorCode: string | null | undefined,
  request: ChatRequest,
  options: { modelId?: string | null; fallbackMaxTokens?: number } = {}
): ChatRequest {
  const modelId = options.modelId || request.model;
  if (shouldDisableThinkingOnRetry(errorCode, modelId)) return disableThinkingForRetry(request);
  if (shouldRaiseThinkingBudgetOnRetry(errorCode, modelId)) {
    return raiseThinkingBudgetForRetry(request, modelId, options.fallbackMaxTokens);
  }
  return request;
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
