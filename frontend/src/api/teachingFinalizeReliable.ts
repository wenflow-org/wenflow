/**
 * 课堂结算「可靠收尾」：POST 与只读 GET 监视器并行（2026-12-20 r2 P0）。
 *
 * 旧实现（aiTeaching.finalizeSessionReliably）先 await 一次完整 POST（axios 超时 300s）——
 * 而 complete_task 正常就是「同一 POST 里先同步 endSession（wrapup LLM 数十秒~分钟）再 claim
 * completeTask」。只要这次长 POST 的响应丢失 / 被代理挂住，弹窗（finalizing=true）就会一直
 * 等它，期间一次 GET 都不发；后端其实早已 completed，用户只看到『正在完成课堂结算』。
 *
 * 现在：POST 发出后立刻并行轮询 GET /finalization（只读、无副作用）：
 *  - 任一时刻 GET 看到 action 对应步骤 completed（end_only: sessionClosure+session.status；
 *    complete_task: taskCompletion；complete_review: reviewCompletion）→ 立即收尾返回；
 *  - 顶层 status 与步骤可能短暂不一致（auto-end 后 session 已 completed、taskCompletion 仍
 *    not_started/processing）→ 以 action 步骤为准，步骤 processing 继续等；
 *  - POST 失败：不可行动 409（门禁/STALE 等）原样抛；其余（丢响应/超时/5xx）转入 GET 对账；
 *  - GET 瞬时失败不退场（退避重试，连续失败只兜底到 deadline / POST 已确定失败时才抛）；
 *  - 服务端明确「这个 action 没在推进」（步骤 not_started/skipped）且 POST 已结束 → 换新
 *    revision + 新 Idempotency-Key 补偿一次（保持既有幂等键规则，不重复跑模型）。
 */
import type { FinalizationResult, FinalizeAction, FinalizeSessionRequest } from '@wenflow/contracts';

export const FINALIZATION_RELIABLE_DEADLINE_MS = 660_000;

/** 「现在不可能成功、重试无意义」的服务端明确拒绝码（不做状态补偿，原样抛给用户看原文）。 */
export const FINALIZATION_UNACTIONABLE_ERROR_CODES = new Set([
  'FINALIZATION_PENDING_CHECKPOINT',
  'FINALIZATION_OPEN_QUESTION',
  'FINALIZATION_LAST_CHECKPOINT_FAILED',
  'FINALIZATION_SESSION_NOT_CLOSED',
  'TEACHING_SESSION_STALE',
  'LESSON_CONTRACT_NOT_MET',
]);

export function finalizationStepCompleted(result: FinalizationResult, action: FinalizeAction): boolean {
  if (action === 'end_only') {
    return result.session?.status === 'completed'
      && result.finalization?.sessionClosure === 'completed';
  }
  if (action === 'complete_task') return result.finalization?.taskCompletion === 'completed';
  return result.finalization?.reviewCompletion === 'completed';
}

/** action 专属步骤状态（不能只看顶层 status：auto-end 后 session.completed 先于 taskCompletion）。 */
export function finalizationStepState(result: FinalizationResult, action: FinalizeAction): string | undefined {
  if (action === 'end_only') {
    if (result.session?.status === 'completed' && result.finalization?.sessionClosure === 'completed') return 'completed';
    return result.finalization?.sessionClosure;
  }
  return action === 'complete_task' ? result.finalization?.taskCompletion : result.finalization?.reviewCompletion;
}

export interface FinalizeReliableClient {
  postFinalize: (sessionId: string, payload: FinalizeSessionRequest, key: string) => Promise<FinalizationResult>;
  getFinalization: (sessionId: string) => Promise<FinalizationResult>;
  createKey: () => string;
}

export function finalizationErrorCode(error: unknown): string {
  const e = error as { code?: string; response?: { data?: { error?: { code?: string } | string } } } | null;
  const fromBody = e?.response?.data?.error;
  return String(e?.code || (typeof fromBody === 'string' ? fromBody : fromBody?.code) || '');
}

/** 不把「已确认终态」的结果回退成较旧快照（POST 返回 completed 后 GET 偶发旧 body）。 */
function mergeLatest(prev: FinalizationResult | null, next: FinalizationResult | null, action: FinalizeAction): FinalizationResult | null {
  if (!next) return prev;
  if (!prev) return next;
  if (finalizationStepCompleted(prev, action) && !finalizationStepCompleted(next, action)) return prev;
  return next;
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export async function runFinalizeSessionReliably(
  client: FinalizeReliableClient,
  sessionId: string,
  payload: FinalizeSessionRequest,
  onProgress?: (result: FinalizationResult) => void,
): Promise<FinalizationResult> {
  const deadline = Date.now() + FINALIZATION_RELIABLE_DEADLINE_MS;
  const report = (state: FinalizationResult) => {
    // 进度回调只服务于展示，不能反过来打断结算（回调里抛错就吞掉继续轮询）
    try { onProgress?.(state); } catch { /* ignore */ }
  };

  let postDone = false;
  let postValue: FinalizationResult | null = null;
  let postError: unknown = null;
  let postHandled = false;
  let wake: (() => void) | null = null;
  let postSettled = new Promise<void>((resolve) => { wake = resolve; });
  const startPost = (request: FinalizeSessionRequest) => {
    postDone = false; postValue = null; postError = null; postHandled = false;
    postSettled = new Promise<void>((resolve) => { wake = resolve; });
    client.postFinalize(sessionId, request, client.createKey()).then(
      (value) => { postDone = true; postValue = value; wake?.(); },
      (error) => { postDone = true; postError = error; wake?.(); },
    );
  };

  let latest: FinalizationResult | null = null;
  let getErrors = 0;
  let phase: 'initial' | 'compensated' = 'initial';

  const actionDone = () => !!latest && finalizationStepCompleted(latest, payload.action);
  const actionFailed = () => !!latest
    && (latest.status === 'failed' || finalizationStepState(latest, payload.action) === 'failed');
  /** 服务端明确没在推进这个 action（顶层非 processing、步骤也非 processing/completed/failed） */
  const actionIdle = () => !!latest && latest.status !== 'processing'
    && finalizationStepState(latest, payload.action) !== 'processing'
    && !actionDone() && !actionFailed();

  startPost({ ...payload });

  while (Date.now() < deadline) {
    // 1) 消费 POST 结果：成功并入最新快照；不可行动的明确拒绝立即原样抛（不查、不补偿）
    if (postDone && !postHandled) {
      postHandled = true;
      if (postError) {
        if (FINALIZATION_UNACTIONABLE_ERROR_CODES.has(finalizationErrorCode(postError))) throw postError;
      } else if (postValue) {
        latest = mergeLatest(latest, postValue, payload.action);
        if (latest) report(latest);
      }
    }
    if (actionDone()) return latest as FinalizationResult;
    if (actionFailed()) break;
    // 2) POST 已结束且服务端明确没在推进 → 换新 revision/新 key 补偿一次（保持旧语义）
    if (postHandled && actionIdle()) {
      if (phase === 'initial') {
        phase = 'compensated';
        startPost({ ...payload, revision: latest?.revision ?? payload.revision });
        continue;
      }
      break;
    }
    // 3) 等待下一轮：POST 未结束时与「POST 落定」赛跑（一落定立刻处理）；已结束（或 POST 刚失败且
    //    还没有任何快照）时不必干等，立刻读一次 GET。
    const pollAfter = Math.min(3000, Math.max(1, Number(latest?.pollAfterMs) || 1500));
    if (!postHandled) {
      await Promise.race([sleep(pollAfter), postSettled]);
      // POST 刚好落定 → 立刻回循环顶部消费它的结果（避免在 POST 已返回后还多读一次 GET）
      if (postDone) continue;
    } else if (latest) {
      await sleep(pollAfter);
    }
    if (actionDone()) return latest as FinalizationResult;
    if (actionFailed()) break;
    // 4) 只读 GET 对账（POST 在途 / 丢响应 / 已失败时都持续；无副作用、不重复调模型）
    try {
      const got = await client.getFinalization(sessionId);
      getErrors = 0;
      latest = mergeLatest(latest, got, payload.action);
      if (latest) report(latest);
    } catch (error) {
      getErrors += 1;
      // POST 已确定失败 + GET 连续失败（约 18s）→ 把原始错误抛给调用方；POST 仍在途则继续等
      if (postHandled && postError && getErrors >= 12) throw postError;
      if (getErrors >= 40) throw error;
      await sleep(Math.min(2000, 300 * getErrors));
    }
  }

  if (actionDone()) return latest as FinalizationResult;
  if (latest && actionFailed()) {
    const error = new Error(latest.finalization?.lastErrorCode || '课堂结束处理尚未完成');
    (error as Error & { finalization?: FinalizationResult }).finalization = latest;
    throw error;
  }
  if (!latest && postError) throw postError;
  const error = new Error(latest?.finalization?.lastErrorCode || '课堂结束处理尚未完成');
  (error as Error & { finalization?: FinalizationResult }).finalization = latest ?? undefined;
  throw error;
}
