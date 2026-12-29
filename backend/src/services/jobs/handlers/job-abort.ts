import { setRequestContext } from '../../../core/request-context';

/**
 * D4-05：后台任务 handler 消费 BackgroundJobContext.signal 的公共工具。
 *
 * worker 在心跳 CAS 失败（或心跳连续失败超过整个租约窗）时 abort signal；
 * handler 在进入业务调用前检查 signal，并把 signal 挂到
 * RequestContext.abortSignal（handler 已在 runWithBackgroundJobContext 的 ALS 作用域内），
 * 这样下游 executeSkill / gateway 调用与 learner 服务可以透传取消并尽早中止。
 * 写库前的检查由 learner 服务内的 job-abort helper 负责（同一 RequestContext.abortSignal）。
 */

export function isJobSignalAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

/** 构造 name='AbortError' 的取消错误（透传 worker 给出的 reason 文本）。 */
export function createJobAbortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  const message = reason instanceof Error && reason.message
    ? reason.message
    : typeof reason === 'string' && reason.trim()
      ? reason
      : 'BACKGROUND_JOB_ABORTED';
  const error = new Error(message) as Error & { code?: string };
  error.name = 'AbortError';
  error.code = 'BACKGROUND_JOB_ABORTED';
  return error;
}

export function throwIfJobSignalAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createJobAbortError(signal);
}

export function isJobAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * 把租约丢失信号挂到当前后台任务的 RequestContext；仅在 runWithBackgroundJobContext
 * 创建的 ALS store 内生效（无 store 时 setRequestContext 为空操作）。
 */
export function attachJobAbortSignal(signal?: AbortSignal): void {
  if (signal) setRequestContext({ abortSignal: signal });
}
