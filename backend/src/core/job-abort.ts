import { getRequestContext, setRequestContext } from './request-context';

/**
 * D4-05：后台任务取消信号（RequestContext.abortSignal）共享原语。
 *
 * 由 services/jobs/handlers/job-abort.ts 与 services/learner/job-abort.ts 合并下沉到 core，
 * 行为逐字保持；旧文件已删除，调用方统一从 core 导入。
 *
 * - worker 在心跳 CAS 失败（或心跳连续失败超过整个租约窗）时 abort signal；handler 在进入业务
 *   调用前检查 signal，并把 signal 挂到 RequestContext.abortSignal（handler 已在
 *   runWithBackgroundJobContext 的 ALS 作用域内），这样下游 executeSkill / gateway 调用与 learner
 *   服务可以透传取消并尽早中止。
 * - learner 服务在 LLM/长循环前与写库前调用 `throwIfJobAborted()` 即可在租约丢失时尽早抛
 *   AbortError，避免与二次领取的执行双写。非后台任务请求（如 HTTP 请求中断）同样会冻结
 *   abortSignal，属于已有取消语义。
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

export function getActiveJobAbortSignal(): AbortSignal | undefined {
  return getRequestContext().abortSignal;
}

export function isJobAborted(): boolean {
  return getActiveJobAbortSignal()?.aborted === true;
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
