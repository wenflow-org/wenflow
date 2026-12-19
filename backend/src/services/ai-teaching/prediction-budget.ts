/** 学习表现预测只是语气软提示，不得让首轮/任意回合为了它白等 15s。
 * 回合内只软等一个预算；预算到就继续开场，预测 Promise 仍在后台跑（完成可写下轮复用记录）。
 * 模型调用自身仍保留 15s 硬超时与 10min 冷却，不改变预测器语义。 */
export const DEFAULT_PREDICTION_WAIT_MS = 4000;

export function resolvePredictionWaitMs(value = process.env.PREDICTION_SOFT_WAIT_MS): number {
  const n = value == null || value === '' ? NaN : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_PREDICTION_WAIT_MS;
}

/** true=预测在预算内已就绪；false=预算耗尽（或预算为 0），调用方继续且不取消后台预测。 */
export async function waitWithinBudget(promise: Promise<unknown>, budgetMs: number): Promise<boolean> {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), budgetMs);
  });
  try {
    return await Promise.race([promise.then(() => true as const, () => true as const), budget]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
