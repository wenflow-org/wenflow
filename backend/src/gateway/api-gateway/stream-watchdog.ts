/**
 * 流式看门狗与 SSE 降级决策（2026-12-14 从 executor.ts 迁出）。
 *
 * 职责边界：
 * - 三层超时阈值：单次 attempt 硬上限 / 流空闲超时 / 流总时长，以及超时文案；
 * - 中断信号与调用方取消的语义由 safe-http 承载，本模块只负责「阈值怎么落」；
 * - SSE 降级决策：缓冲 vs 预览、是否回退完整 JSON、provider 拒绝 stream_options 的重试判断；
 * - SSE 增量累加器（解析、内容拼接、TTFT、usage/finish_reason 汇总）。
 *
 * 本模块不 import executor.ts，也不感知重试预算；阈值与决策均为纯函数/工厂。
 */
import type { ChatResponse } from './types';
import { SseParser } from '../../utils/sse-parser';
import { RETRY_BUDGET_HARD_LIMITS } from './retry-budget';
import { GatewayExecutionError } from './failure-classification';
import { truncate } from './executor-types';

/**
 * 单次上游 attempt 的超时硬上限。
 * 与平台可靠性配置（`RETRY_BUDGET_HARD_LIMITS.maxRequestTimeoutMs`）保持**单一来源**，
 * 避免出现「配置宣称 600s、执行器截断 300s」的口径矛盾（见 doc/architecture/MODEL_GATEWAY_DESIGN.md §4.5）。
 */
export const MAX_SINGLE_ATTEMPT_TIMEOUT_MS = RETRY_BUDGET_HARD_LIMITS.maxRequestTimeoutMs;
/**
 * 流式响应的空闲超时：两次数据块间隔超过该值即判定超时（收到数据就重置）。
 *
 * 2026-12-09 由 60s 放宽到 120s。上游并不稳定：近 30 天 1873 次成功调用里 186 次首字 >30s、
 * 72 次 >60s（推理阶段时不时整段静默）。旧值会把这类「只是慢、没死」的流判成超时，
 * 白白重试一次；120s 仍能在 2 分钟无数据时认定连接已死。LLM_STREAM_IDLE_TIMEOUT_MS 可调。
 */
export const STREAM_IDLE_TIMEOUT_MS = Math.min(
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
export const STREAM_TOTAL_TIMEOUT_MS = Math.min(
  Number(process.env.LLM_STREAM_TOTAL_TIMEOUT_MS || 480_000),
  MAX_SINGLE_ATTEMPT_TIMEOUT_MS
);
/** 流式响应累计字节上限 */
export const STREAM_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

const PREVIEW_LIMIT_BYTES = 4096;

/** 流式 delta.content 归一（T6-03）：兼容 content-part 数组（[{type:'text',text}] / {text}），非文本部件忽略。 */
function extractDeltaText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const text = content.map((part: unknown) => {
    if (typeof part === 'string') return part;
    if (!part || typeof part !== 'object') return '';
    const record = part as { type?: unknown; text?: unknown };
    const type = typeof record.type === 'string' ? record.type.toLowerCase() : '';
    if (type && type !== 'text' && type !== 'output_text') return '';
    return typeof record.text === 'string' ? record.text : '';
  }).join('');
  return text;
}

export type TimeoutLimiter = 'per-attempt' | 'stream-watchdog';

export interface TimeoutOrigin {
  elapsedMs?: number;
  limiter?: TimeoutLimiter;
}

interface TimeoutRoute {
  timeoutMs?: number;
  timeoutSource?: 'skill-override' | 'agent-override' | 'route-override' | 'environment-default';
}

interface TimeoutContext {
  retryBudget?: {
    policy: {
      defaultRequestTimeoutMs: number;
    };
  };
}

/** 单次尝试真正生效的超时（路由/环境默认 → 单次硬上限收敛），缓冲与流式两条路径共用 */
export function resolveEffectiveTimeoutMs(
  route: TimeoutRoute,
  context: TimeoutContext,
  defaultTimeoutMs: number
): number {
  const configuredTimeoutMs = route.timeoutSource === 'environment-default'
    ? context.retryBudget?.policy.defaultRequestTimeoutMs ?? route.timeoutMs ?? defaultTimeoutMs
    : route.timeoutMs ?? defaultTimeoutMs;
  return Math.min(configuredTimeoutMs, MAX_SINGLE_ATTEMPT_TIMEOUT_MS);
}

/** 流式看门狗的两层阈值（idle / total），均不得越过本次 attempt 的有效超时 */
export function resolveStreamWatchdogTimeouts(effectiveTimeoutMs: number): {
  idleTimeoutMs: number;
  totalTimeoutMs: number;
} {
  return {
    idleTimeoutMs: Math.min(STREAM_IDLE_TIMEOUT_MS, effectiveTimeoutMs),
    totalTimeoutMs: Math.min(STREAM_TOTAL_TIMEOUT_MS, effectiveTimeoutMs),
  };
}

/** 超时文案：报实测耗时 + 命中的限流器类别；stream-watchdog 分支打印本次实际生效（可能被 effectiveTimeoutMs 收紧）的 idle/total，per-attempt 分支打印 effectiveTimeoutMs */
export function describeTimeout(
  origin: TimeoutOrigin | undefined,
  effectiveTimeoutMs: number
): string {
  const elapsedMs = typeof origin?.elapsedMs === 'number' && Number.isFinite(origin.elapsedMs)
    ? Math.max(0, Math.round(origin.elapsedMs))
    : undefined;
  const elapsed = elapsedMs === undefined ? '' : ` after ${elapsedMs}ms`;
  if (origin?.limiter === 'stream-watchdog') {
    const { idleTimeoutMs, totalTimeoutMs } = resolveStreamWatchdogTimeouts(effectiveTimeoutMs);
    return `API request timed out${elapsed} (stream watchdog: idle ${idleTimeoutMs}ms / total ${totalTimeoutMs}ms)`;
  }
  return `API request timed out${elapsed} (per-attempt cap ${effectiveTimeoutMs}ms)`;
}

export function isSseContentType(contentType: string): boolean {
  return /text\/event-stream/i.test(contentType);
}

/**
 * 缓冲决策：非 2xx 或非 SSE 时必须保留完整响应体（错误体/JSON 需要整体解析）。
 * SSE 正常流只保留 4KB 预览，避免把整段长文本留在内存里。
 */
export function shouldBufferFullBody(statusCode: number, contentType: string): boolean {
  return statusCode < 200 || statusCode >= 300 || !isSseContentType(contentType);
}

/**
 * provider 拒绝 stream_options（400 + unknown parameter/field）时，去该参数重试一次。
 * 该重试不消耗上游重试预算（pass 内循环），与传输重试是两件事。
 */
export function shouldRetryWithoutStreamOptions(
  pass: number,
  mapped: { statusCode?: number; message: string }
): boolean {
  return pass === 0
    && mapped.statusCode === 400
    && /stream_options|unknown parameter|unknown field|invalid.*parameter/i.test(mapped.message);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

/** 复刻 `value?.[0]` 的属性访问语义（含字符串/对象，便于 SSE 帧容错） */
function firstElement(value: unknown): unknown {
  if (Array.isArray(value)) return value[0];
  if (typeof value === 'string') return value[0];
  if (typeof value === 'object' && value !== null) return (value as Record<string, unknown>)['0'];
  return undefined;
}

export interface StreamSnapshot {
  id: string;
  model: string;
  content: string;
  usage?: ChatResponse['usage'];
  finishReason: string;
  sawSseEvent: boolean;
  responseBytes: number;
  ttftMs?: number;
  fullText: string;
}

export interface UnsupportedStreamContentTypeParams {
  statusCode: number;
  fullText: string;
  requestUrl: string;
  contentType: string;
}

/** 流式路径：既不是 SSE 也不是 JSON（无法按任一协议解析） */
export function throwUnsupportedStreamContentTypeError(params: UnsupportedStreamContentTypeParams): never {
  const { statusCode, fullText, requestUrl, contentType } = params;
  throw new GatewayExecutionError(
    `API returned non-SSE/non-JSON response (content-type: ${contentType || 'unknown'}) from ${requestUrl}. Body preview: ${truncate(fullText, 300)}`,
    {
      category: 'protocol', code: 'NON_JSON_RESPONSE', statusCode,
      requestUrl, contentType, retryable: false
    }
  );
}

export interface SseChatResponseParams {
  snapshot: StreamSnapshot;
  requestUrl: string;
  contentType: string;
  statusCode: number;
  routeModel: string;
  requestModel?: string;
}

/**
 * SSE 流结束后的响应合成与语义失败判定（200 但无事件 / 空内容 / 被 max_tokens 截断）。
 * 只处理 SSE 帧；provider 忽略 stream 参数返回完整 JSON 的回退由调用方走缓冲解析。
 */
export function buildSseChatResponse(params: SseChatResponseParams): ChatResponse {
  const { snapshot, requestUrl, contentType, statusCode, routeModel, requestModel } = params;
  const fullText = snapshot.fullText;
  if (!snapshot.sawSseEvent) {
    throw new GatewayExecutionError(
      `API returned event-stream content-type without SSE events from ${requestUrl}. Body preview: ${truncate(fullText, 300)}`,
      {
        category: 'protocol', code: 'INVALID_STREAM_RESPONSE', statusCode,
        requestUrl, contentType, retryable: false
      }
    );
  }
  if (!String(snapshot.content || '').trim()) {
    // D3（2026-10-22 拍板 A）：流式 200 但一个内容增量都没有（实测 99.4s、completion_tokens=0）
    // 不能当成功返回——下游会拿到空 userVisible，用户体感是「等了很久没回复」。
    // 归为 TRUNCATED_EMPTY_OUTPUT：走既有重试链，并在重试时关闭思考
    // （reasoning 吃掉输出预算是最常见成因）；失败文案带 finish_reason 与用量便于排查。
    throw new GatewayExecutionError(
      `API returned empty stream content (no assistant text) from ${requestUrl}. finish_reason=${snapshot.finishReason || 'unknown'}, completion_tokens=${snapshot.usage?.completion_tokens ?? 0}. Body preview: ${truncate(fullText, 300)}`,
      {
        category: 'protocol', code: 'TRUNCATED_EMPTY_OUTPUT', statusCode,
        requestUrl, contentType, retryable: true
      }
    );
  }
  if (snapshot.finishReason === 'length') {
    // 200 + 有内容但 finish_reason=length：内容是被 max_tokens 硬截断的半成品。
    // 2026-12-09 之前这里当成功返回，于是「64000 token 的复读垃圾」一路流到业务层，
    // 业务层 JSON 解析失败后又变成一个看不出原因的空回复。截断就是截断，判失败并
    // 带上真实用量，让失败看得见（重试预算/降载由上游策略决定，不在这里原样重发）。
    throw new GatewayExecutionError(
      `API stream output truncated at max_tokens (finish_reason=length) from ${requestUrl}: ${snapshot.content.length} chars, completion_tokens=${snapshot.usage?.completion_tokens ?? 'unknown'}. Tail: ${truncate(snapshot.content.slice(-240), 240)}`,
      {
        category: 'protocol', code: 'TRUNCATED_OUTPUT', statusCode,
        requestUrl, contentType, retryable: true
      }
    );
  }
  return {
    id: snapshot.id || 'stream',
    model: snapshot.model || String(requestModel || routeModel),
    choices: [{
      index: 0,
      message: { role: 'assistant', content: snapshot.content },
      finish_reason: snapshot.finishReason || 'stop'
    }],
    ...(snapshot.usage ? { usage: snapshot.usage } : {})
  } as ChatResponse;
}

export interface StreamAccumulator {
  /** onHeaders 后告知本趟是否保留完整响应体 */
  configureBuffering(bufferFullBody: boolean): void;
  push(chunk: Buffer): void;
  finish(): void;
  snapshot(): StreamSnapshot;
}

/**
 * SSE 增量累加器：把「原始 chunk → 事件 → 内容/usage/finish_reason」的解析状态集中在此。
 *
 * 行为契约（拆分前后逐字节一致）：
 * - 首个 content 增量到达时记录 TTFT（相对 startAt）；
 * - onDelta 只在增量非空字符串时回调（空串不触发「已透传」信号）；
 * - 缓冲模式下 preview 最多保留 4KB；完整模式累积全部 chunk；
 * - SSE 解析器始终消费所有 chunk（与是否缓冲无关）。
 */
export function createStreamAccumulator(options: {
  startAt: number;
  onDelta?: (delta: string) => void;
}): StreamAccumulator {
  const parser = new SseParser();
  const state = {
    chunks: [] as Buffer[],
    previewChunks: [] as Buffer[],
    previewBytes: 0,
    responseBytes: 0,
    bufferFullBody: true,
    id: '',
    model: '',
    content: '',
    usage: undefined as ChatResponse['usage'] | undefined,
    finishReason: '',
    sawSseEvent: false,
    ttftMs: undefined as number | undefined,
  };

  const processSseEvent = (event: { data: string }) => {
    state.sawSseEvent = true;
    if (event.data === '[DONE]') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return;
    }
    const envelope = asRecord(parsed);
    const choice = asRecord(firstElement(envelope.choices));
    const deltaBody = asRecord(choice.delta);
    const delta = extractDeltaText(deltaBody.content);
    if (delta !== undefined) {
      if (state.ttftMs === undefined) state.ttftMs = Date.now() - options.startAt;
      state.content += delta;
      if (delta) options.onDelta?.(delta);
    }
    if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
      state.finishReason = choice.finish_reason;
    }
    if (envelope.usage && typeof envelope.usage === 'object') {
      state.usage = envelope.usage as ChatResponse['usage'];
    }
    if (!state.id && typeof envelope.id === 'string') state.id = envelope.id;
    if (!state.model && typeof envelope.model === 'string') state.model = envelope.model;
  };

  return {
    configureBuffering(bufferFullBody: boolean) {
      state.bufferFullBody = bufferFullBody;
    },
    push(chunk: Buffer) {
      state.responseBytes += chunk.length;
      if (state.bufferFullBody) {
        state.chunks.push(chunk);
      } else if (state.previewBytes < PREVIEW_LIMIT_BYTES) {
        const remaining = PREVIEW_LIMIT_BYTES - state.previewBytes;
        const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
        state.previewChunks.push(slice);
        state.previewBytes += slice.length;
      }
      for (const event of parser.push(chunk)) {
        processSseEvent(event);
      }
    },
    finish() {
      for (const event of parser.finish()) {
        processSseEvent(event);
      }
    },
    snapshot(): StreamSnapshot {
      return {
        id: state.id,
        model: state.model,
        content: state.content,
        usage: state.usage,
        finishReason: state.finishReason,
        sawSseEvent: state.sawSseEvent,
        responseBytes: state.responseBytes,
        ttftMs: state.ttftMs,
        fullText: (state.bufferFullBody
          ? Buffer.concat(state.chunks)
          : Buffer.concat(state.previewChunks)).toString('utf8'),
      };
    },
  };
}
