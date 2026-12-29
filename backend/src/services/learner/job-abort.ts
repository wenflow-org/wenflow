import { getRequestContext } from '../../core/request-context';

/**
 * D4-05：learner 服务侧消费后台任务租约信号。
 *
 * handler 通过 `setRequestContext({ abortSignal: jobSignal })` 把 worker 的取消信号放进
 * 当前后台任务的 RequestContext；服务在 LLM/长循环前与写库前调用 `throwIfJobAborted()`
 * 即可在租约丢失时尽早抛 AbortError，避免与二次领取的执行双写。
 * 非后台任务请求（如 HTTP 请求中断）同样会冻结 abortSignal，属于已有取消语义。
 */

export function getActiveJobAbortSignal(): AbortSignal | undefined {
  return getRequestContext().abortSignal;
}

export function isJobAborted(): boolean {
  return getActiveJobAbortSignal()?.aborted === true;
}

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

export function throwIfJobAborted(): void {
  const signal = getActiveJobAbortSignal();
  if (signal?.aborted) throw createJobAbortError(signal);
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function isJobAbortedOrError(error: unknown): boolean {
  return isJobAborted() || isAbortError(error);
}
