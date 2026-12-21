/**
 * 开课撞上 409 TEACHING_SESSION_BUSY 的等待与只读探测（2026-12-20 P0）。
 *
 * 现场：课堂第 2/2 段发完回复后刷新，后端回合仍在生成（正文已早发、板书设计最长 90s，
 * 合计实测 60–170s），startSession 会因会话 operation 租约未释放 / 状态 initializing·finalizing
 * 抛 409 TEACHING_SESSION_BUSY。旧实现只把 409 退避重试 8 次（约 34s）就丢到错误页，而且
 * 把 STALE / PATH_NOT_STARTABLE 等**非 BUSY**的 409 也当 BUSY 循环重试。
 *
 * 现在：
 *  - 只有 TEACHING_SESSION_BUSY（或无 code 的 409）进入等待；其余 409 立即失败；
 *  - 等待窗口覆盖一整轮教学回合 + 结算（6 分钟），期间用只读接口轮询：
 *    getActiveSessions(taskId) 找到本任务在途会话 → getSessionDetail 记下基线 revision →
 *    轮询到 revision 前进（回合已提交）立刻重试 startSession（走 resumed 同一条历史回填）；
 *    取不到可探测会话（如 finalizing 中）时按 1.5s→5s 退避重试；
 *  - 窗口用尽由 onGiveUp 给出明确错误，不再无限空转。
 * 只读探测失败/接口缺失（旧后端、单测 mock）一律静默退回定时重试。
 */
import { aiTeachingAPI } from '@/api/aiTeaching';

/** 等待一整轮上游生成（实测 60–170s；结算轮询最长可到数分钟）的硬上限 */
export const BOOT_BUSY_WAIT_MAX_MS = 6 * 60_000;
export const BOOT_BUSY_RETRY_BASE_MS = 1500;
export const BOOT_BUSY_RETRY_MAX_MS = 5000;
/** 有可探测会话时的只读轮询间隔；每 6 次（约 9s）兜底真发一次 startSession */
const BOOT_BUSY_PROBE_INTERVAL_MS = 1500;
const BOOT_BUSY_PROBE_FORCE_RETRY_EVERY = 6;

export interface BootBusyWaiterDeps {
  taskId: () => string;
  /** 页面仍停留在开课 loading（用户没有离开/没有进入正文）才继续轮询 */
  isIniting: () => boolean;
  onRetry: () => void;
  onGiveUp: (message: string) => void;
}

export interface BootBusyWaiter {
  /** 本次错误是否该等待；true = 已排期下一次重试 */
  schedule: () => Promise<boolean>;
  /**
   * 用户点「重新尝试」（≥90s 出口）：清本轮基线后只读重新探测在途生成，接回既有任务；
   * 不立刻重打 startSession（探测不到才由 onRetry 退避后换一次新尝试）。
   */
  reconnect: () => Promise<boolean>;
  /** 开课成功/失败/用户手动重开：清定时器与探测基线 */
  reset: () => void;
}

/**
 * 仅把「课堂正在处理另一项操作 / 正在启动或结束」当可等待的 BUSY。
 * 409 里的 TEACHING_SESSION_STALE、TEACHING_SESSION_STATE_CHANGED、PATH_NOT_STARTABLE、
 * TASK_ALREADY_COMPLETED 等必须原样失败——按旧逻辑把任何 409 都重试会把它们拖成 34s 假重试。
 */
export function isBootBusyError(error: unknown, code = ''): boolean {
  const e = error as { response?: { status?: number }; status?: number } | null | undefined;
  const status = Number(e?.response?.status ?? e?.status ?? 0);
  if (status !== 409) return false;
  return code.includes('TEACHING_SESSION_BUSY') || code === '';
}

export function createBootBusyWaiter(deps: BootBusyWaiterDeps): BootBusyWaiter {
  let timer: number | null = null;
  let startedAt = 0;
  let retryCount = 0;
  let ticks = 0;
  let probe: { sessionId: string; baselineRevision: number; waitedForInit: boolean } | null = null;

  function clearTimer() {
    if (timer !== null) { window.clearTimeout(timer); timer = null; }
  }

  function reset() {
    clearTimer();
    startedAt = 0;
    retryCount = 0;
    ticks = 0;
    probe = null;
  }

  function arm(delayMs: number, run: () => void | Promise<void>) {
    clearTimer();
    timer = window.setTimeout(() => { timer = null; void run(); }, delayMs);
  }

  /** 只读探测：本任务最近一节在途课堂 + 当前已提交的 revision 基线（失败静默） */
  async function discoverProbe(): Promise<void> {
    if (probe) return;
    try {
      const list = typeof aiTeachingAPI.getActiveSessions === 'function'
        ? await aiTeachingAPI.getActiveSessions(deps.taskId())
        : [];
      // 列表按开课时间排（模拟日下 startTime 可能不是真实先后）——在途课堂取「最近活跃」那节：
      // 同一 taskId 下通常只有一节在带，但历史 paused/timeout 也可能同列，不能盲取第一条。
      const actionable = Array.isArray(list) ? list.filter((s) => s?.activity !== 'idle') : [];
      const candidate = [...(actionable.length ? actionable : (Array.isArray(list) ? list : []))]
        .sort((a, b) => (Date.parse(String(b?.lastActiveAt || '')) || 0) - (Date.parse(String(a?.lastActiveAt || '')) || 0))[0] ?? null;
      let sessionId: string | null = candidate?.sessionId ?? null;
      let detail = sessionId ? await aiTeachingAPI.getSessionDetail(sessionId) : null;
      if (!sessionId && typeof aiTeachingAPI.getHistory === 'function') {
        /* 新开课首开（2026-12-20 r3）：startSession 的开场 LLM 还在跑时会话 status='initializing'，
           active 端点（active/paused/timeout）看不到它——用户点「重新尝试」/自动重试撞 409 时这里找不到
           可探测会话就只能盲退避。用 history 找仍在初始化的最新一节，只读等它 active 后再 resume。 */
        const hist = await aiTeachingAPI.getHistory();
        for (const item of Array.isArray(hist) ? hist.slice(0, 3) : []) {
          if (!item?.id || item.status !== 'initializing') continue;
          const d = await aiTeachingAPI.getSessionDetail(item.id);
          if (!d) continue;
          if (d.taskId && d.taskId !== deps.taskId()) continue;
          sessionId = item.id;
          detail = d;
          break;
        }
      }
      if (!sessionId || !detail) return;
      probe = {
        sessionId,
        baselineRevision: Number(detail.revision) || 0,
        waitedForInit: detail.status === 'initializing',
      };
    } catch { /* 只读探测失败：退回定时重试 */ }
  }

  function giveUp() {
    reset();
    // 首课开场生成也在同一等待口径里：措辞不限定「上一轮回复」，避免首开被说成另有回合在跑
    deps.onGiveUp('本节内容仍在生成，请稍后重新尝试');
  }

  async function poll() {
    if (!deps.isIniting()) { reset(); return; }
    if (Date.now() - startedAt >= BOOT_BUSY_WAIT_MAX_MS) { giveUp(); return; }
    let committed = false;
    if (probe) {
      try {
        const detail = await aiTeachingAPI.getSessionDetail(probe.sessionId);
        const revision = Number(detail?.revision);
        // initializing → active（开场生成完）也算就绪：此时 revision 一般也 +1，status 变化是双保险
        const readyAfterInit = probe.waitedForInit && Boolean(detail) && String(detail?.status || '') !== 'initializing';
        if (detail && ((Number.isFinite(revision) && revision > probe.baselineRevision) || readyAfterInit)) {
          // 回合已提交（revision 前进）：更新基线后立刻 re-boot，走 resumed 历史回填完整回复
          probe.baselineRevision = revision;
          probe.waitedForInit = false;
          committed = true;
        }
      } catch { /* 单次读失败：继续下一次轮询 */ }
    }
    ticks += 1;
    if (committed || !probe || ticks % BOOT_BUSY_PROBE_FORCE_RETRY_EVERY === 0) {
      ticks = 0;
      deps.onRetry();
      return;
    }
    arm(BOOT_BUSY_PROBE_INTERVAL_MS, poll);
  }

  async function schedule(): Promise<boolean> {
    if (!startedAt) startedAt = Date.now();
    if (Date.now() - startedAt >= BOOT_BUSY_WAIT_MAX_MS) return false;
    retryCount += 1;
    await discoverProbe();
    if (probe) {
      arm(BOOT_BUSY_PROBE_INTERVAL_MS, poll);
    } else {
      arm(
        Math.min(BOOT_BUSY_RETRY_MAX_MS, BOOT_BUSY_RETRY_BASE_MS * retryCount),
        () => { deps.onRetry(); }
      );
    }
    return true;
  }

  async function reconnect(): Promise<boolean> {
    reset();
    return schedule();
  }

  return { schedule, reconnect, reset };
}
