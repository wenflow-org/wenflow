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

/**
 * 前端等待整条结算链的上限。必须**严格大于**后端 wrapup 最坏预算
 * （teaching-session-end.ts：首试 360s + 重试 120s + 归因 60s = 540s）再加常规开销；
 * 旧值 660s 会把 480+240+90=810s 的旧后端截断（前端先判失败、服务端仍在跑）。
 * 2026-12-22 R19：后端预算收紧到 540s，POST 超时放到 600s，deadline 放到 720s。
 */
export const FINALIZATION_RELIABLE_DEADLINE_MS = 720_000;
/**
 * POST /finalize 自身的 axios 超时。旧实现复用 AI_REQUEST_TIMEOUT=300s：超时会
 * **断开连接** → acp-context 的 res.close 触发 abortSignal → 正在跑的 wrapup LLM 被中止，
 * 重试还继承同一个已中止上下文立即失败 → 总结被降级 fallback。必须覆盖后端 wrapup 预算（540s）。
 */
export const FINALIZATION_REQUEST_TIMEOUT_MS = 600_000;

/** 「现在不可能成功、重试无意义」的服务端明确拒绝码（不做状态补偿，原样抛给用户看原文）。 */
export const FINALIZATION_UNACTIONABLE_ERROR_CODES = new Set([
  'FINALIZATION_PENDING_CHECKPOINT',
  'FINALIZATION_OPEN_QUESTION',
  'FINALIZATION_LAST_CHECKPOINT_FAILED',
  'LESSON_CONTRACT_NOT_MET',
]);
// 2026-12-22 R19：FINALIZATION_SESSION_NOT_CLOSED / TEACHING_SESSION_STALE 不再视为「不可行动」。
// 二者都是并发竞态（收束/课堂状态刚被别的请求推进），旧实现直接整单失败；现在交给下方
// 已有的「GET 对账 → 用服务端最新 revision + 新 Idempotency-Key 补偿一次」自愈，
// 补偿一次仍失败才把原始错误抛给调用方。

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

/**
 * 结算失败时给用户看的人话（2026-12-22 R19）。
 *
 * 旧实现直接把后端内部码当错误文案（`课堂结算未完成：TASK_COMPLETION_FAILED`），
 * 或只给一句「课堂结算遇到问题」。失败必须**看得懂**才知道要不要重试。
 */
export const FINALIZATION_FAILURE_COPY: Record<string, string> = {
  TASK_COMPLETION_FAILED: '任务完成状态没有写成功',
  FINALIZATION_TERMINAL_INCONSISTENCY: '任务完成状态核对未通过，需要人工核查',
  FINALIZATION_LEASE_EXPIRED: '结算处理超时，服务端已释放本次操作',
  FINALIZATION_LEASE_LOST: '结算操作被并发请求接管或超时',
  FINALIZATION_PREVIOUSLY_FAILED: '同一结算请求此前已失败且不可重试',
  FINALIZATION_IDEMPOTENCY_KEY_REUSED: '结算请求与已有请求不一致',
  FINALIZATION_PERSISTENCE_FAILED: '结算结果保存失败',
  FINALIZATION_PROVIDER_TIMEOUT: '生成学习总结超时',
  FINALIZATION_PROVIDER_RATE_LIMITED: '生成学习总结被限流',
  FINALIZATION_PROVIDER_UNAVAILABLE: '生成学习总结的上游服务暂时不可用',
  FINALIZATION_PROVIDER_AUTH_INVALID: '生成学习总结的上游鉴权失败',
  TEACHING_SESSION_STALE: '课堂状态刚刚更新过',
  FINALIZATION_SESSION_NOT_CLOSED: '课堂还没有完成收束',
  SESSION_FINALIZATION_FAILED: '课堂收束失败',
};

/** 明确重试也不会变好的失败码（重试只会重复同一笔错账/同一份冲突请求）。 */
export const FINALIZATION_NON_RETRYABLE_CODES = new Set([
  'FINALIZATION_TERMINAL_INCONSISTENCY',
  'FINALIZATION_PREVIOUSLY_FAILED',
  'FINALIZATION_IDEMPOTENCY_KEY_REUSED',
  'FINALIZATION_ACTION_MODE_MISMATCH',
]);

/** 把错误码/原始 message 翻成可读失败原因；已带业务中文文案时原样保留。 */
export function finalizationFailureCopy(code: string, fallback?: string): string {
  const key = String(code || '').trim();
  if (key && FINALIZATION_FAILURE_COPY[key]) return FINALIZATION_FAILURE_COPY[key];
  const raw = String(fallback || '').trim();
  if (raw && FINALIZATION_FAILURE_COPY[raw]) return FINALIZATION_FAILURE_COPY[raw];
  if (raw) return raw;
  return '课堂结束处理尚未完成';
}

export function isRetryableFinalizationFailure(code: string): boolean {
  return !FINALIZATION_NON_RETRYABLE_CODES.has(String(code || '').trim());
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
