/**
 * KV 前缀缓存策略（2026-12-14 从 executor.ts 迁出）。
 *
 * 职责边界：
 * - 会话亲和键（header 亲和与可选 prompt_cache_key 共用同一份取值链）；
 * - prompt_cache_key / Anthropic 显式缓存断点的请求体注入（按通道能力声明，默认 implicit）；
 * - wire 前缀指纹（system/首条消息 hash，观测前缀漂移）；
 * - 缓存命中/未命中 token 的遥测口径（上游缺 miss 时用 prompt_tokens - cached 推导）。
 *
 * 不 import executor.ts；不做网络/DB 访问，输入输出均为纯数据（env 仅读开关）。
 */
import { createHash } from 'crypto';
import { resolvePromptCacheMode } from '../../config/models.config';
import { applyAnthropicCacheBreakpoints } from './wire-format';
import { resolveExecutionChannel } from './execution-channel';
import type { WirePrefixFingerprint } from './executor-types';
import type {
  ChatMessageContent,
  ChatRequest,
  ChatResponse,
  ExecutionContext,
  ResolvedRoute,
} from './types';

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
  if (resolveExecutionChannel(context).kind === 'simulation' && context.sessionId) {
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

/**
 * 前缀缓存会话亲和（2026-09-28）：上游（如 opencode 类通道）支持按会话头粘实例时，
 * 设置 AI_CACHE_SESSION_HEADER=<头名> 即注入。同时覆盖缓冲与流式请求。
 */
export function buildCacheAffinityHeaders(context: ExecutionContext): Record<string, string> {
  const cacheSessionHeader = process.env.AI_CACHE_SESSION_HEADER;
  return cacheSessionHeader ? { [cacheSessionHeader]: resolveCacheSessionKey(context) } : {};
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

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

/**
 * 推导前缀缓存未命中 token 数（2026-11-08）。
 *
 * 上游（DeepSeek 新版）常只回 prompt_tokens_details.cached_tokens，**不回** uncached_tokens，
 * 也不回 OpenAI 旧版的 prompt_cache_miss_tokens——实测 2305/3675 行 miss 为 NULL。
 * 若只依赖上游的 miss 值，measure-prompt-cache-rate.ts 用 hit/(hit+miss) 会把 NULL 当 0，
 * 命中率虚报成 100%。故当上游缺 miss 时，用 promptTokens - cached 推导，保证分母恒成立。
 */
export function deriveCacheMissTokens(response: unknown): number | null {
  const record = asRecord(response);
  const rawUsage = record.usage;
  if (!rawUsage) return null;
  const usage = asRecord(rawUsage);
  const details = asRecord(usage.prompt_tokens_details);
  const missDirect =
    details.uncached_tokens ?? usage.prompt_cache_miss_tokens;
  if (missDirect != null) return Number(missDirect);
  const prompt = usage.prompt_tokens;
  const hit = details.cached_tokens ?? usage.prompt_cache_hit_tokens;
  if (typeof prompt === 'number' && typeof hit === 'number' && prompt >= hit) {
    return prompt - hit;
  }
  return null;
}

export interface PromptCacheUsageTelemetry {
  ttftMs: number | null;
  promptCacheHitTokens: number | null;
  promptCacheMissTokens: number | null;
  reasoningTokens: number | null;
}

/**
 * 前缀缓存遥测字段（attempt 落库与 agent_call_logs metadata 共用）。
 * 兼容两种 usage 形态：DeepSeek 新版 prompt_tokens_details.cached_tokens / OpenAI 旧版 prompt_cache_hit_tokens。
 */
export function resolvePromptCacheUsageTelemetry(response: ChatResponse | undefined): PromptCacheUsageTelemetry {
  const record = asRecord(response);
  const usage = asRecord(record.usage);
  const promptDetails = asRecord(usage.prompt_tokens_details);
  const completionDetails = asRecord(usage.completion_tokens_details);
  return {
    ttftMs: (record.ttftMs ?? null) as number | null,
    promptCacheHitTokens: (promptDetails.cached_tokens ?? usage.prompt_cache_hit_tokens ?? null) as number | null,
    promptCacheMissTokens: deriveCacheMissTokens(response),
    reasoningTokens: (completionDetails.reasoning_tokens ?? usage.reasoning_tokens ?? null) as number | null,
  };
}

/**
 * 前缀缓存请求体注入（仅按通道/模型能力声明，默认 implicit 零变化）：
 *
 * - OpenAI 标准 prompt_cache_key（通道声明 promptCacheMode='openai_key' 或全局开关 AI_CACHE_PROMPT_CACHE_KEY=1）；
 * - Anthropic/Claude 显式缓存断点（通道/模型声明 promptCacheMode='anthropic_breakpoints' 时注入）。
 *
 * `typeof resolvePromptCacheMode === 'function'` 保留为运行时防御：测试会以子集 mock models.config，
 * 缺失该导出时必须退化为 implicit，而不是抛错。
 */
export function applyPromptCachePolicy(
  requestBody: ChatRequest,
  route: Pick<ResolvedRoute, 'model' | 'providerId'>,
  context: ExecutionContext
): void {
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
}
