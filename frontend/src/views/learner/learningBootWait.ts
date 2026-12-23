/**
 * 2026-12-20 r3 / 2026-12-22 r15：课堂开课等待的计时与看门狗（从 useLearningPageSession 抽出，主文件只许下降）。
 *
 * 现场：intro/开场 LLM 实测 4–46s（极少数更久）。r3 在 20s 就把「重新尝试」和「加载时间超出预期」
 * 当失败墙亮出来；点重试/刷新后 boot 又重开计时，新 startSession 撞 409 BUSY 时立刻「正在重试」，
 * 20s 后再撞一次墙——后台其实一直在生成。60s 看门狗还会抛弃原请求自动再开一次（再重置等待）。
 *
 * 现在（r15）：
 *  - 1s tick 的真实「已等待 N 秒」（不编造阶段/进度）；
 *  - 20s 起只给温和说明「首次准备可能需要 40–60 秒，还在生成，会自动继续…」，不当失败；
 *  - 90s 才亮「重新尝试」出口；它只重新探测/接回在途生成（不重开计时、不取消后台生成）；
 *  - 单次开课等待硬上限 5 分钟（与 startSession 的 axios 超时同窗）：到点只放开本次等待，
 *    不 abort 请求（服务端开场生成仍会落库），由错误页给出重新尝试入口。
 */
export const BOOT_SLOW_NOTE_SECONDS = 20;
export const BOOT_LONG_WAIT_SECONDS = 90;
/** 单次开课等待硬上限：与 AI_REQUEST_TIMEOUT（startSession 的 300s）同窗 */
export const BOOT_WAIT_MAX_MS = 5 * 60_000;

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
  timeoutMs = BOOT_WAIT_MAX_MS,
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

export interface BootRetryContext {
  initing: { value: boolean };
  initRetrying: { value: boolean };
  initError: { value: string };
  /** busy waiter 的 reconnect：清基线后只读重新探测在途生成 */
  reconnect: () => Promise<boolean>;
  boot: () => unknown;
}

/**
 * 开课 loading 里的「重新尝试」（≥90s 出口）：不重开已等待计时、不取消后台生成；
 * 只读重新探测在途 initializing 会话并接回（就绪后 busy waiter 自动 resume）；
 * 探测不到才经 onRetry 换一次新 startSession。错误页的「重新尝试」仍走全新 boot()。
 */
export async function reconnectBoot(ctx: BootRetryContext): Promise<void> {
  if (!ctx.initing.value) { void ctx.boot(); return; }
  ctx.initRetrying.value = true;
  ctx.initError.value = '';
  if (!(await ctx.reconnect())) ctx.initRetrying.value = false;
}