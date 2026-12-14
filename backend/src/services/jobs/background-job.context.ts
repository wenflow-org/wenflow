import {
  getRequestContext,
  runWithContext,
  type RequestContext,
  type SourceEntry,
} from '../../gateway/api-gateway/context';

/**
 * 后台任务的可序列化追踪上下文（Phase 2.4）。
 *
 * `runBackgroundTask` 在入队时把当前 AsyncLocalStorage 里的请求上下文带进后台任务
 * （`background-task-tracker.service.ts`），进程重启后这些上下文会随内存一起丢失。
 * 迁到 durable 队列后必须把**写日志/归属限流真正依赖的标量字段**随 payload 落库，
 * handler 执行前再用 `runWithBackgroundJobContext` 还原。
 *
 * 只收标量白名单：`abortSignal`（AbortSignal）、`streamRequest`（含回调）等不可序列化，
 * 且后台任务本来就必须脱离请求级 abortSignal（见 runBackgroundTask 头注）。
 */
export interface BackgroundJobTraceContext {
  userId?: string;
  pathId?: string;
  sessionId?: string;
  taskId?: string;
  conversationId?: string;
  traceId?: string;
  sourceEntry?: SourceEntry;
}

const TRACE_CONTEXT_KEYS = [
  'userId',
  'pathId',
  'sessionId',
  'taskId',
  'conversationId',
  'traceId',
  'sourceEntry',
] as const;

/**
 * 捕获入队时刻的追踪上下文；`override` 优先（对齐 runBackgroundTask 的
 * `{ ...detachedContext, ...contextOverride }` 合并顺序，用于补 `sourceEntry:'simulation'`）。
 */
export function captureBackgroundJobContext(
  override: Record<string, unknown> = {}
): BackgroundJobTraceContext {
  const merged: Record<string, unknown> = { ...getRequestContext(), ...override };
  const captured: BackgroundJobTraceContext = {};
  for (const key of TRACE_CONTEXT_KEYS) {
    const value = merged[key];
    if (typeof value === 'string' && value.trim()) {
      (captured as Record<string, string>)[key] = value;
    }
  }
  return captured;
}

/** 在落库的追踪上下文里执行 handler；无上下文时也显式运行在空 store 中，不继承任何残留。 */
export function runWithBackgroundJobContext<T>(
  context: BackgroundJobTraceContext | null | undefined,
  fn: () => Promise<T>
): Promise<T> {
  return runWithContext({ ...(context || {}) } as RequestContext, fn);
}
