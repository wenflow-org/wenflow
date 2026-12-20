/**
 * 2026-12-20 r3：课堂开课等待的计时与看门狗（从 useLearningPageSession 抽出，主文件只许下降）。
 *
 * 现场：intro/开场 LLM 实测 4–46s（极少数更久）。旧实现准备卡只说「正在准备本节内容…」，
 * 60s 才给「重新尝试」，且 startSession 的 axios 超时是 300s——请求真的挂住时用户干等 5 分钟。
 * 这里提供：
 *  - 1s tick 的真实「已等待 N 秒」（不编造阶段/进度）；
 *  - 20s 就亮「重新尝试」出口（慢但没死也能手动再试一次，旧 60s 太晚）；
 *  - 单次 startSession 等待上限 60s：到点不取消服务端开场生成（它仍会落库），只放开本次等待
 *    换一次新尝试（新尝试撞 409 BUSY 时由 learningBootBusy 只读等 initializing 就绪再 resume）。
 */
export const BOOT_SLOW_HINT_SECONDS = 20;
export const BOOT_ATTEMPT_TIMEOUT_MS = 60_000;
/** 单次等待 60s 超时后自动再试 1 次（共 2 次等待 ≈ 2 分钟）；仍不成则给错误页 + 用户手动重试 */
export const BOOT_MAX_AUTO_ATTEMPTS = 1;

/** 启动「已等待 N 秒」计时（interval id 复用 runtime.initStuckTimer，卸载/收尾用 clearTimeout 清）。 */
export function startBootWaitClock(onTick: (seconds: number) => void): number {
  const startedAt = Date.now();
  let timer = 0;
  timer = window.setInterval(() => {
    const sec = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
    onTick(sec);
  }, 1000);
  return timer;
}

/**
 * 给一次 startSession 等待加看门狗：超时抛 { bootTimedOut: true }（请求本身不 abort：
 * 服务端开场生成可能正在正常推进并落库，abort 只会白费这次生成）。
 */
export async function withBootAttemptDeadline<T>(
  request: Promise<T>,
  timeoutMs = BOOT_ATTEMPT_TIMEOUT_MS,
): Promise<T> {
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(
      () => reject(Object.assign(new Error('开课等待超时'), { bootTimedOut: true })),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([request, timeout]);
  } finally {
    window.clearTimeout(timer);
  }
}

export function isBootTimeoutError(error: unknown): boolean {
  return Boolean((error as { bootTimedOut?: boolean } | null | undefined)?.bootTimedOut);
}
