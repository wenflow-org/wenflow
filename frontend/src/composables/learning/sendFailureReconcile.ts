/**
 * 课堂回合「流异常/超时后」的持续只读对账（2026-12-20 r2 P0）。
 *
 * 旧实现只在异常后做 0/900/1500ms 三次 getSessionDetail：看门狗 90s 掐流（或连接半开、final/done
 * 丢失）时后端可能还要几十秒~数分钟才 commit（实测回合 169–269s + 板书 90s），三次对账落空就
 * 弹失败气泡，用户只能刷新才看到回复。
 *
 * 现在：异常/超时后保持「同步中」（typing 仍为 true，由页面展示三点/本回合仍在生成），每 2.5s 只读
 * 拉一次 getSessionDetail，窗口 300s；服务端已落库（对账重建成功）立即收尾；用户点停止/换会话则
 * 立刻退出。期间**不发任何写请求**（不重发消息、不重复调模型），幂等键与在途留痕原样保留。
 */
export const SEND_RECONCILE_INTERVAL_MS = 2_500;
/** 覆盖后端长回合 + 板书上限的 commit 尾延迟（看门狗触发后再等 5 分钟） */
export const SEND_RECONCILE_WINDOW_MS = 300_000;

export type SendReconcileOutcome = 'synced' | 'cancelled' | 'exhausted';

export async function awaitServerReconcile(opts: {
  /** 以数据库为准的对账：对上了会重建消息区并返回 true */
  reconcile: () => Promise<boolean>;
  /** 用户停止 / 会话被替换 → 结束同步（不展示失败气泡） */
  cancelled: () => boolean;
  /** 是否属于「服务端可能仍在生成」的异常（超时/断流/5xx/幂等 in-flight） */
  transient: boolean;
}): Promise<SendReconcileOutcome> {
  const { reconcile, cancelled, transient } = opts;
  if (await reconcile()) return 'synced';
  if (!transient) return 'exhausted';
  const until = Date.now() + SEND_RECONCILE_WINDOW_MS;
  while (Date.now() < until) {
    if (cancelled()) return 'cancelled';
    await new Promise<void>((resolve) => window.setTimeout(resolve, SEND_RECONCILE_INTERVAL_MS));
    if (cancelled()) return 'cancelled';
    if (await reconcile()) return 'synced';
  }
  return 'exhausted';
}
