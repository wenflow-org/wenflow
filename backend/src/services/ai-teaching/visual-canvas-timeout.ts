/**
 * visual-canvas（生成式知识可视化白板）等待上限与 fail-open 竞速（2026-12-18 LLM-F1 修复）。
 *
 * 旧实现把上限写死 15s（teaching-turn-engine.visuals.ts）。全站验收的真实链里 7 次
 * `skill:teaching-board-design` 有 6 次停在 15.03s（CALLER_ABORTED），2/3 课堂
 * `sessionArtifacts.board = null`。链路是：15s 到点 Promise.race 返回 skip → 回合提交、
 * SSE final/done 发出、res.end() → acp-context 中间件在 res.close 时 abort 请求级
 * abortSignal → 仍在途的 board-design 调用被取消。即 15s 不只是「不再等」，它实际把
 * 合法但稍慢的设计直接掐死；而板书又只在设计结果返回后才会随本轮落库，于是整节课无板
 * （无板时下回合还会重试，再次 15s 被掐）。
 *
 * 实测正常设计耗时：长课第一课 6.68s 成功；失败调用全部 = 超时值 + ~30ms 收尾；
 * 旧版整课同步板设计在正文后额外阻塞 10s～47s。
 *
 * 2026-12-18 晚：45s 默认下真实长课 5 次设计仍有 3 次打满 45s（随后回合成功、两节最终有板）。
 * 用户确认「板书是 LLM 生成时间问题，可适当放宽」→ 默认再抬到 90s（旧 15s 的 6 倍，仍低于
 * 网关默认 600s 请求超时与 env 上限 180s）；到点仍 fail-open，绝不卡死回合。
 * 可用 BOARD_VISUAL_CANVAS_TIMEOUT_MS 覆盖（1s–180s），测试可缩短。
 */
export const DEFAULT_VISUAL_CANVAS_TIMEOUT_MS = 90_000;
export const MIN_VISUAL_CANVAS_TIMEOUT_MS = 1_000;
export const MAX_VISUAL_CANVAS_TIMEOUT_MS = 180_000;

/** 解析 `BOARD_VISUAL_CANVAS_TIMEOUT_MS`：空/非法/非正数回退默认；越界夹到 [1s, 180s]。 */
export function resolveVisualCanvasTimeoutMs(
  raw: string | undefined = process.env.BOARD_VISUAL_CANVAS_TIMEOUT_MS,
): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_VISUAL_CANVAS_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_VISUAL_CANVAS_TIMEOUT_MS;
  return Math.min(MAX_VISUAL_CANVAS_TIMEOUT_MS, Math.max(MIN_VISUAL_CANVAS_TIMEOUT_MS, Math.floor(parsed)));
}

export type VisualCanvasTimeoutSkip = { outcome: 'skip'; reason: string };

/**
 * 等板书设计完成，至多 timeoutMs；到点返回 `{ outcome: 'skip', reason: 'visual-canvas-timeout-<ms>ms' }`
 * （调用方按 fail-open 保持原板/无板）。设计 promise 本身不会被取消：回合结束、响应关闭后
 * 请求级 abortSignal 才会中止仍未完成的底层调用——所以上限必须高于正常设计耗时。
 */
export async function awaitVisualCanvasDesign<T extends { outcome: string }>(
  design: Promise<T>,
  timeoutMs: number,
): Promise<T | VisualCanvasTimeoutSkip> {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      design,
      new Promise<VisualCanvasTimeoutSkip>((resolve) => {
        timeoutHandle = setTimeout(
          () => resolve({ outcome: 'skip', reason: `visual-canvas-timeout-${timeoutMs}ms` }),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
