/**
 * LLM-F1 回归：visual-canvas 等待上限与 fail-open 竞速。
 *
 * 全站验收里 7 次 `skill:teaching-board-design` 有 6 次停在 15.03s（CALLER_ABORTED），
 * 2/3 课堂 `sessionArtifacts.board=null`。这里锁定两件事：
 *  ① 新默认上限（90s）能让 > 旧 15s / 旧 45s、< 90s 的正常设计拿到结果（不再被 fail-open 丢掉）；
 *  ② 到点仍 fail-open，返回 skip + 明确的毫秒级 reason；env 覆盖可配且夹在 [1s, 180s]。
 */
import {
  DEFAULT_VISUAL_CANVAS_TIMEOUT_MS,
  MAX_VISUAL_CANVAS_TIMEOUT_MS,
  MIN_VISUAL_CANVAS_TIMEOUT_MS,
  awaitVisualCanvasDesign,
  resolveVisualCanvasTimeoutMs,
} from '../visual-canvas-timeout';

describe('visual-canvas 等待上限配置（LLM-F1）', () => {
  it('默认 90s：旧 15s 的 6 倍（45s 时真实长课仍有 3/5 次超时，用户允许适当放宽）', () => {
    expect(DEFAULT_VISUAL_CANVAS_TIMEOUT_MS).toBe(90_000);
    expect(resolveVisualCanvasTimeoutMs(undefined)).toBe(90_000);
    expect(resolveVisualCanvasTimeoutMs('')).toBe(90_000);
    expect(resolveVisualCanvasTimeoutMs('   ')).toBe(90_000);
  });

  it('env 覆盖：合法正数生效，越界夹到 [1s, 180s]，非法/非正回退默认', () => {
    expect(resolveVisualCanvasTimeoutMs('30000')).toBe(30_000);
    expect(resolveVisualCanvasTimeoutMs(' 60000 ')).toBe(60_000);
    expect(resolveVisualCanvasTimeoutMs('60000.9')).toBe(60_000);
    expect(resolveVisualCanvasTimeoutMs('500')).toBe(MIN_VISUAL_CANVAS_TIMEOUT_MS);
    expect(resolveVisualCanvasTimeoutMs('999999')).toBe(MAX_VISUAL_CANVAS_TIMEOUT_MS);
    expect(resolveVisualCanvasTimeoutMs('abc')).toBe(DEFAULT_VISUAL_CANVAS_TIMEOUT_MS);
    expect(resolveVisualCanvasTimeoutMs('0')).toBe(DEFAULT_VISUAL_CANVAS_TIMEOUT_MS);
    expect(resolveVisualCanvasTimeoutMs('-1')).toBe(DEFAULT_VISUAL_CANVAS_TIMEOUT_MS);
    expect(resolveVisualCanvasTimeoutMs('Infinity')).toBe(DEFAULT_VISUAL_CANVAS_TIMEOUT_MS);
  });

  it('不传参数时读取 process.env.BOARD_VISUAL_CANVAS_TIMEOUT_MS', () => {
    const previous = process.env.BOARD_VISUAL_CANVAS_TIMEOUT_MS;
    try {
      process.env.BOARD_VISUAL_CANVAS_TIMEOUT_MS = '30000';
      expect(resolveVisualCanvasTimeoutMs()).toBe(30_000);
      delete process.env.BOARD_VISUAL_CANVAS_TIMEOUT_MS;
      expect(resolveVisualCanvasTimeoutMs()).toBe(DEFAULT_VISUAL_CANVAS_TIMEOUT_MS);
    } finally {
      if (previous === undefined) delete process.env.BOARD_VISUAL_CANVAS_TIMEOUT_MS;
      else process.env.BOARD_VISUAL_CANVAS_TIMEOUT_MS = previous;
    }
  });
});

describe('awaitVisualCanvasDesign：fail-open 竞速（LLM-F1 回归）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('设计耗时 65s（> 旧 15s 与 45s 上限）但 < 90s 新上限 → 正常拿到结果，不 fail-open', async () => {
    const figureResult = { outcome: 'figure' as const, action: 'replace' as const, reason: 'ok' as const };
    let designSettled = false;
    const design = new Promise<typeof figureResult>((resolve) => {
      setTimeout(() => {
        designSettled = true;
        resolve(figureResult);
      }, 65_000);
    });
    const pending = awaitVisualCanvasDesign(design, DEFAULT_VISUAL_CANVAS_TIMEOUT_MS);

    await jest.advanceTimersByTimeAsync(64_999);
    // 旧实现这里早已 fail-open（15s/45s）；新实现必须还在等正常设计。
    expect(designSettled).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual(figureResult);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('超过新上限仍 fail-open：90s 到点返回 skip，reason 带超时毫秒值', async () => {
    const design = new Promise<{ outcome: 'figure' }>(() => undefined);
    const pending = awaitVisualCanvasDesign(design, DEFAULT_VISUAL_CANVAS_TIMEOUT_MS);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });

    await jest.advanceTimersByTimeAsync(89_999);
    expect(settled).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({
      outcome: 'skip',
      reason: 'visual-canvas-timeout-90000ms',
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('可配 timeoutMs 被实际采用：800ms 到点即 fail-open，不等 900ms 才完成的设计', async () => {
    let designSettled = false;
    const design = new Promise<{ outcome: 'figure' }>((resolve) => {
      setTimeout(() => {
        designSettled = true;
        resolve({ outcome: 'figure' });
      }, 900);
    });
    const pending = awaitVisualCanvasDesign(design, 800);

    await jest.advanceTimersByTimeAsync(800);
    await expect(pending).resolves.toEqual({ outcome: 'skip', reason: 'visual-canvas-timeout-800ms' });
    expect(designSettled).toBe(false);

    // 设计随后完成也不改变已经 fail-open 的结果（也不会留下未处理拒绝）。
    await jest.advanceTimersByTimeAsync(100);
    expect(designSettled).toBe(true);
  });

  it('设计 promise 拒绝时照常抛出，不会被竞速吞掉', async () => {
    await expect(awaitVisualCanvasDesign(Promise.reject(new Error('design exploded')), 90_000))
      .rejects.toThrow('design exploded');
  });
});
