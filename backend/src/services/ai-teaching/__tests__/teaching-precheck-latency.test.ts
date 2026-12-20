/**
 * 2026-12-20 r3：教学前置判定的等待预算与决策上游失败冷却。
 *
 * 现场（15:22 真课发送）：8s 决策判定超时「决策上游请求失败：HTTP 请求超时」→ 退避重试 → 约 15:22:15 才放行，
 * 主 LLM 15:22:16 才起跑、16.8s 后出全文 → 首轮 29–30s 才可见。判定本就 fail-open，
 * 但旧实现每轮都可能重新等满 8s×2+退避（16.6s）。这里钉住：
 *  - 总预算：首试耗尽后不再叠加长重试；
 *  - 冷却：上游刚失败后的冷却窗内直接按无信号处理（不等判定）；
 *  - 测试注入 decideImpl 的既有重试语义保持不变（默认不启用冷却）。
 */
import {
  isTeachingPrecheckCoolingDown,
  resetTeachingPrecheckCooldownForTest,
  runTeachingPrecheck,
} from '../teaching-precheck.service';

const timeoutError = () => Object.assign(new Error('HTTP 请求超时'), { category: 'timeout' });
const hangUntilAbort = (_request: unknown, options?: { signal?: AbortSignal }) =>
  new Promise<never>((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(timeoutError()), { once: true });
  });

describe('教学前置判定：等待预算与上游失败冷却（2026-12-20 r3）', () => {
  const prevBackoff = process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS;
  beforeEach(() => {
    resetTeachingPrecheckCooldownForTest();
    process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS = '5';
  });
  afterEach(() => {
    resetTeachingPrecheckCooldownForTest();
    if (prevBackoff === undefined) delete process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS;
    else process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS = prevBackoff;
  });

  it('首试耗尽总预算 → 不再叠加第二次长重试（只判 1 次，快速 fail-open）', async () => {
    const decideImpl = jest.fn(hangUntilAbort as never);
    const onMiss = jest.fn();
    const startedAt = Date.now();
    const value = await runTeachingPrecheck(
      { message: '我懂了' },
      { decideImpl, maxAttempts: 2, timeoutMs: 800, totalBudgetMs: 1000, onMiss }
    );
    expect(value).toBeNull();
    expect(decideImpl).toHaveBeenCalledTimes(1);
    expect(onMiss).toHaveBeenCalledWith('timeout');
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it('预算充足时保留一次重试（on 模式首轮可重试）', async () => {
    const decideImpl = jest.fn(hangUntilAbort as never);
    await runTeachingPrecheck(
      { message: '我懂了' },
      { decideImpl, maxAttempts: 2, timeoutMs: 20, totalBudgetMs: 9000 }
    );
    expect(decideImpl).toHaveBeenCalledTimes(2);
  });

  it('上游失败后进入冷却：冷却窗内直接按无信号处理，不再等判定', async () => {
    const decideImpl = jest.fn().mockRejectedValue(timeoutError());
    await runTeachingPrecheck(
      { message: '我懂了' },
      { decideImpl, maxAttempts: 1, timeoutMs: 20, applyCooldown: true }
    );
    expect(isTeachingPrecheckCoolingDown()).toBe(true);
    expect(isTeachingPrecheckCoolingDown(Date.now() + 61_000)).toBe(false);

    const second = jest.fn().mockResolvedValue({ answers: {}, model: 'm', provider: 'p' });
    const onMiss = jest.fn();
    const value = await runTeachingPrecheck(
      { message: '我懂了' },
      { decideImpl: second as never, maxAttempts: 1, applyCooldown: true, onMiss }
    );
    expect(value).toBeNull();
    expect(second).not.toHaveBeenCalled();
    expect(onMiss).toHaveBeenCalledWith('error');
    expect(decideImpl).toHaveBeenCalledTimes(1);
  });

  it('测试注入 decideImpl 默认不启用冷却（既有重试语义不受影响）', async () => {
    const decideImpl = jest.fn().mockRejectedValue(timeoutError());
    await runTeachingPrecheck({ message: '我懂了' }, { decideImpl, maxAttempts: 2, timeoutMs: 20 });
    expect(isTeachingPrecheckCoolingDown()).toBe(false);
    const again = jest.fn().mockRejectedValue(timeoutError());
    await runTeachingPrecheck({ message: '我懂了' }, { decideImpl: again, maxAttempts: 2, timeoutMs: 20 });
    expect(again).toHaveBeenCalledTimes(2);
  });
});
