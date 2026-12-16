/**
 * Judge Gateway：统一判定层的运行时入口。
 *
 * 调用方只写 `runJudge(judgeId, input, options)`：
 * 1. 从注册表取 JudgeDefinition（buildRequest / parse / policy）；
 * 2. 按 mode（off / observe / live）与 provider 链执行（默认只走已接入的决策模型 systemone；
 *    chat 作为可选兜底需通过 `JUDGE_PROVIDERS` 或判定 policy 显式开启，不隐式接管业务）；
 * 3. 统一处理超时、重试、降级、失败原因分类；
 * 4. 返回 JudgeOutcome（含 provider/model/latency/attempts/result）。
 *
 * 兼容策略：原 `decide()` 保留给尚未迁移的调用点；新迁移点直接走 runJudge。
 */

import {
  decide,
  isDecisionConfigured,
  isDecisionEnabled,
} from './decision.service';
import type {
  DecisionCallOptions,
  DecisionRequest,
  DecisionResponse,
} from './types';
import { getJudge } from './judge.registry';
import type {
  JudgeCallOptions,
  JudgeDefinition,
  JudgeFailMode,
  JudgeFailureReason,
  JudgeMode,
  JudgeOutcome,
  JudgePolicy,
  JudgeProviderId,
  JudgeResponseLike,
} from './judge.types';
import {
  decideByChatModel,
  isChatJudgeConfigured,
  isChatJudgeConfiguredSync,
} from './providers/chat-structured';
import { recordJudgeCall } from './judge-call-log.service';

const VALID_MODES = new Set<JudgeMode>(['off', 'observe', 'live']);
const VALID_PROVIDERS = new Set<JudgeProviderId>(['systemone', 'chat']);
/** 默认只认决策模型接入；平台 chat 模型兜底必须显式配置，避免未接决策模型时也被接管。 */
const DEFAULT_PROVIDERS: JudgeProviderId[] = ['systemone'];
const DEFAULT_TIMEOUT_MS = 8_000;

function envKey(judgeId: string): string {
  return String(judgeId || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

function parseMode(raw: unknown): JudgeMode | undefined {
  const value = String(raw || '').trim().toLowerCase() as JudgeMode;
  return VALID_MODES.has(value) ? value : undefined;
}

function parseProviders(raw: unknown): JudgeProviderId[] | undefined {
  if (Array.isArray(raw)) {
    const ids = raw
      .map((item) => String(item || '').trim().toLowerCase() as JudgeProviderId)
      .filter((id) => VALID_PROVIDERS.has(id));
    return ids.length ? Array.from(new Set(ids)) : undefined;
  }
  if (typeof raw === 'string' && raw.trim()) {
    return parseProviders(raw.split(','));
  }
  return undefined;
}

function positiveInt(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

export interface ResolvedJudgePolicy {
  mode: JudgeMode;
  providers: JudgeProviderId[];
  timeoutMs: number;
  retries: number;
  failMode: JudgeFailMode;
}

export function resolveJudgePolicy(
  definition: JudgeDefinition,
  overrides: { mode?: JudgeMode; providers?: JudgeProviderId[]; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}
): ResolvedJudgePolicy {
  const env = overrides.env ?? process.env;
  const key = envKey(definition.id);
  const policy: JudgePolicy = definition.policy ?? {};
  const mode = overrides.mode
    ?? parseMode(env[`JUDGE_${key}_MODE`])
    ?? policy.mode
    ?? 'live';
  const providers = parseProviders(overrides.providers)
    ?? parseProviders(env[`JUDGE_${key}_PROVIDERS`])
    ?? parseProviders(env.JUDGE_PROVIDERS)
    ?? parseProviders(policy.providers)
    ?? DEFAULT_PROVIDERS;
  const timeoutMs = overrides.timeoutMs
    ?? positiveInt(env[`JUDGE_${key}_TIMEOUT_MS`])
    ?? policy.timeoutMs
    ?? DEFAULT_TIMEOUT_MS;
  const retries = positiveInt(env[`JUDGE_${key}_RETRIES`])
    ?? policy.retries
    ?? 0;
  const failMode: JudgeFailMode = policy.failMode ?? 'open';
  return {
    mode,
    providers,
    timeoutMs: timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
    retries: Math.max(0, Math.min(5, retries)),
    failMode,
  };
}

interface ProviderCallResult {
  response: JudgeResponseLike;
  provider: string;
  model: string;
}

async function callSystemone(
  request: DecisionRequest,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<ProviderCallResult> {
  const response: DecisionResponse = await decide(request, { timeoutMs, signal });
  return {
    response: {
      answers: response.answers,
      model: response.model,
      provider: response.provider,
      usage: response.usage,
    },
    provider: response.provider || 'systemone',
    model: response.model || '',
  };
}

async function callChat(
  request: DecisionRequest,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<ProviderCallResult> {
  const response: JudgeResponseLike = await decideByChatModel(request, { timeoutMs, signal });
  return {
    response,
    provider: response.provider || 'chat',
    model: response.model || '',
  };
}

async function runWithTimeout<T>(
  fn: (signal: AbortSignal | undefined) => Promise<T>,
  timeoutMs: number,
  externalSignal?: AbortSignal,
  disableTimeout?: boolean
): Promise<T> {
  if (disableTimeout) return fn(externalSignal);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  // 调用方已取消时仍交给 provider 一次自行判定（真实 provider 会立即按 aborted signal 失败；
  // 测试注入实现也保持「首次调用发生一次」的旧语义），不再在此提前抛错跳过首调。
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', onAbort, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const error = new Error(`JUDGE_TIMEOUT:${timeoutMs}ms`);
      (error as { code?: string }).code = 'ETIMEDOUT';
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([fn(controller.signal), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

/** 根据异常分类失败原因（与 gates telemetry fallbackOf 同口径，但此处不反向依赖 gates）。 */
export function classifyJudgeFailure(error: unknown): JudgeFailureReason {
  const err = error as { code?: unknown; name?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } } | null | undefined;
  const code = String(err?.code ?? '').trim().toUpperCase();
  const causeCode = String(err?.cause?.code ?? '').trim().toUpperCase();
  const name = String(err?.name ?? '');
  if (code === 'DECISION_DISABLED') return 'disabled';
  if (code === 'DECISION_PROVIDER_NOT_CONFIGURED') return 'not-configured';
  if (
    name === 'AbortError'
    || code === 'ETIMEDOUT'
    || code === 'ECONNABORTED'
    || code === 'ABORT_ERR'
    || code.includes('TIMEOUT')
    || causeCode === 'ETIMEDOUT'
    || causeCode === 'ECONNABORTED'
    || causeCode === 'ABORT_ERR'
  ) {
    return 'timeout';
  }
  const text = `${String(err?.message ?? error ?? '')} ${String(err?.cause?.message ?? '')}`;
  if (/timeout|timed out|超时|abort|JUDGE_TIMEOUT/i.test(text)) return 'timeout';
  if (/not.?configured|未配置|没有可用/i.test(text)) return 'not-configured';
  if (/disabled|停用/i.test(text)) return 'disabled';
  return 'error';
}

function failedOutcome<TOutput>(
  definition: JudgeDefinition,
  policy: ResolvedJudgePolicy,
  startedAt: number,
  reason: JudgeFailureReason,
  attempts: string[],
  error?: unknown,
  modeOverride?: JudgeMode
): JudgeOutcome<TOutput> {
  return {
    judgeId: definition.id,
    ok: false,
    reason,
    ...(error !== undefined ? { error } : {}),
    latencyMs: Date.now() - startedAt,
    attempts,
    mode: modeOverride ?? policy.mode,
    failMode: policy.failMode,
  };
}

async function executeJudgeInternal<TInput, TOutput>(
  definition: JudgeDefinition<TInput, TOutput>,
  input: TInput,
  options: JudgeCallOptions = {}
): Promise<JudgeOutcome<TOutput>> {
  const startedAt = Date.now();
  const policy = resolveJudgePolicy(definition, {
    mode: options.mode,
    providers: options.providers,
    timeoutMs: options.timeoutMs,
  });

  if (policy.mode === 'off') {
    return failedOutcome(definition, policy, startedAt, 'off', []);
  }

  // 测试注入：直接走单一注入实现，绕过 provider 配置检查（保留旧单测注入语义）。
  if (options.decideImpl) {
    const attempts: string[] = [];
    try {
      const request = definition.buildRequest(input);
      const response = await runWithTimeout(
        (signal) => options.decideImpl!(request, { timeoutMs: policy.timeoutMs, signal }),
        policy.timeoutMs,
        options.signal,
        options.disableTimeout
      );
      const value = definition.parse(response, input);
      attempts.push('injected');
      const base: JudgeOutcome<TOutput> = {
        judgeId: definition.id,
        ok: policy.mode === 'live',
        ...(policy.mode === 'live' ? { value } : { observedValue: value }),
        ...(policy.mode === 'observe' ? { reason: 'observe' as const } : {}),
        provider: response.provider || 'injected',
        model: response.model || '',
        latencyMs: Date.now() - startedAt,
        attempts,
        mode: policy.mode,
        failMode: policy.failMode,
      };
      return base;
    } catch (error) {
      return failedOutcome(
        definition,
        policy,
        startedAt,
        classifyJudgeFailure(error),
        attempts.length ? attempts : ['injected'],
        error
      );
    }
  }

  if (!isDecisionEnabled()) {
    return failedOutcome(definition, policy, startedAt, 'disabled', []);
  }

  let request: DecisionRequest;
  try {
    request = definition.buildRequest(input);
  } catch (error) {
    return failedOutcome(definition, policy, startedAt, 'error', [], error);
  }

  const attempts: string[] = [];
  let lastError: unknown;
  let lastReason: JudgeFailureReason | undefined;
  const configured: JudgeProviderId[] = [];
  for (const id of policy.providers) {
    if (id === 'systemone') {
      if (isDecisionEnabled() && isDecisionConfigured()) configured.push(id);
    } else if (id === 'chat') {
      try {
        if (await isChatJudgeConfigured()) configured.push(id);
      } catch {
        // chat 配置探测失败按未配置处理，继续尝试下一个 provider
      }
    }
  }

  if (configured.length === 0) {
    return failedOutcome(definition, policy, startedAt, 'not-configured', []);
  }

  for (const providerId of configured) {
    const maxAttempts = 1 + policy.retries;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const label = `${providerId}#${attempt}`;
      attempts.push(label);
      try {
        const result = await runWithTimeout(
          (signal) => providerId === 'systemone'
            ? callSystemone(request, policy.timeoutMs, signal)
            : callChat(request, policy.timeoutMs, signal),
          policy.timeoutMs,
          options.signal,
          options.disableTimeout
        );
        const value = definition.parse(result.response, input);
        if (policy.mode === 'observe') {
          return {
            judgeId: definition.id,
            ok: false,
            observedValue: value,
            reason: 'observe',
            provider: result.provider,
            model: result.model,
            latencyMs: Date.now() - startedAt,
            attempts,
            mode: policy.mode,
            failMode: policy.failMode,
          };
        }
        return {
          judgeId: definition.id,
          ok: true,
          value,
          provider: result.provider,
          model: result.model,
          latencyMs: Date.now() - startedAt,
          attempts,
          mode: policy.mode,
          failMode: policy.failMode,
        };
      } catch (error) {
        lastError = error;
        lastReason = classifyJudgeFailure(error);
        // 外部取消不再重试/降级
        if (options.signal?.aborted) break;
      }
    }
    if (options.signal?.aborted) break;
  }

  return failedOutcome(
    definition,
    policy,
    startedAt,
    lastReason ?? 'error',
    attempts,
    lastError
  );
}

async function executeJudge<TInput, TOutput>(
  definition: JudgeDefinition<TInput, TOutput>,
  input: TInput,
  options: JudgeCallOptions = {}
): Promise<JudgeOutcome<TOutput>> {
  const outcome = await executeJudgeInternal(definition, input, options);
  recordJudgeCall(outcome, options.trace);
  return outcome;
}

/** 按注册 id 执行判定。未登记会抛错（编程错误，不应静默 fail-open）。 */
export async function runJudge<TInput = unknown, TOutput = unknown>(
  judgeId: string,
  input: TInput,
  options: JudgeCallOptions = {}
): Promise<JudgeOutcome<TOutput>> {
  const definition = getJudge(judgeId);
  if (!definition) {
    throw new Error(`JUDGE_NOT_REGISTERED:${judgeId}`);
  }
  return executeJudge(definition as JudgeDefinition<TInput, TOutput>, input, options);
}

/** 直接按定义执行（测试/无需登记的一次性判定）。 */
export async function runJudgeDefinition<TInput, TOutput>(
  definition: JudgeDefinition<TInput, TOutput>,
  input: TInput,
  options: JudgeCallOptions = {}
): Promise<JudgeOutcome<TOutput>> {
  return executeJudge(definition, input, options);
}

/** 同步判断统一判定层配置是否可用（默认只认已接入的决策模型；chat 仅在显式 provider 链里才探测）。 */
export function isJudgeGatewayConfiguredSync(judgeId?: string): boolean {
  if (!isDecisionEnabled()) return false;
  if (isDecisionConfigured()) return true;
  const key = judgeId ? envKey(judgeId) : '';
  const providers = (key ? parseProviders(process.env[`JUDGE_${key}_PROVIDERS`]) : undefined)
    ?? parseProviders(process.env.JUDGE_PROVIDERS)
    ?? DEFAULT_PROVIDERS;
  if (!providers.includes('chat')) return false;
  return isChatJudgeConfiguredSync();
}

/**
 * 异步判断某个已登记 judge 是否有可用 provider（systemone 看决策基建；chat 读平台 DB/env 配置）。
 * 路径门在真正调用 runJudge 前用它区分「没配 → 跳过」与「配了但单条失败 → fail-closed」。
 */
export async function isJudgeGatewayConfigured(judgeId: string): Promise<boolean> {
  const definition = getJudge(judgeId);
  if (!definition) return false;
  if (!isDecisionEnabled()) return false;
  const policy = resolveJudgePolicy(definition);
  for (const provider of policy.providers) {
    if (provider === 'systemone' && isDecisionConfigured()) return true;
    if (provider === 'chat') {
      try {
        if (await isChatJudgeConfigured()) return true;
      } catch {
        // 探测失败继续看下一个 provider
      }
    }
  }
  return false;
}
