import { Clock, SystemClock, getClock, now, runWithClock } from '../clock';
import {
  getSimulatedAsOf,
  isSimulatedClockActive,
  runWithSimulatedClock,
  simulatedNowOr,
} from '../../modules/virtual-lab/services/simulation-clock-context';

function fixedClock(at: Date): Clock {
  return { now: () => new Date(at.getTime()) };
}

describe('core/clock（可注入时钟）', () => {
  it('SystemClock.now() 等价真墙钟', () => {
    const before = Date.now();
    const value = new SystemClock().now();
    expect(value).toBeInstanceOf(Date);
    expect(value.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(value.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('未注入：getClock()=null，now() 走真墙钟', () => {
    expect(getClock()).toBeNull();
    const before = Date.now();
    expect(now().getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('runWithClock：链内取注入时刻，跨 await 传播，退出后恢复真墙钟', async () => {
    const asOf = new Date('2026-09-01T12:00:00.000Z');
    await runWithClock(fixedClock(asOf), async () => {
      await Promise.resolve();
      expect(getClock()).not.toBeNull();
      expect(now().toISOString()).toBe('2026-09-01T12:00:00.000Z');
    });
    expect(getClock()).toBeNull();
    expect(now().getTime()).not.toBe(asOf.getTime());
  });

  it('嵌套：内层覆盖外层，退出内层恢复外层', () => {
    const outer = new Date('2026-01-01T00:00:00.000Z');
    const inner = new Date('2026-06-01T00:00:00.000Z');
    runWithClock(fixedClock(outer), () => {
      expect(now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
      runWithClock(fixedClock(inner), () => {
        expect(now().toISOString()).toBe('2026-06-01T00:00:00.000Z');
      });
      expect(now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
    });
  });

  it('并发隔离：不同异步链各自读取自己的时钟', async () => {
    const first = new Date('2026-03-01T00:00:00.000Z');
    const second = new Date('2026-04-01T00:00:00.000Z');
    const results = await Promise.all([
      runWithClock(fixedClock(first), async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return now().toISOString();
      }),
      runWithClock(fixedClock(second), async () => {
        await Promise.resolve();
        return now().toISOString();
      }),
    ]);
    expect(results).toEqual(['2026-03-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z']);
    expect(getClock()).toBeNull();
  });

  it('now() 返回拷贝：调用方原地修改不污染注入时钟', () => {
    const asOf = new Date('2026-09-01T12:00:00.000Z');
    runWithClock(fixedClock(asOf), () => {
      const mutated = now();
      mutated.setHours(0, 0, 0, 0);
      expect(now().toISOString()).toBe('2026-09-01T12:00:00.000Z');
    });
    expect(asOf.toISOString()).toBe('2026-09-01T12:00:00.000Z');
  });
});

describe('simulation-clock-context（兼容层委派 core/clock）', () => {
  it('runWithSimulatedClock 注入固定时钟：now()/getSimulatedAsOf()/simulatedNowOr() 同口径', () => {
    const asOf = new Date('2026-11-12T15:59:59.999Z');
    runWithSimulatedClock(asOf, () => {
      expect(isSimulatedClockActive()).toBe(true);
      expect(getSimulatedAsOf()?.toISOString()).toBe('2026-11-12T15:59:59.999Z');
      expect(now().toISOString()).toBe('2026-11-12T15:59:59.999Z');
      expect(simulatedNowOr().toISOString()).toBe('2026-11-12T15:59:59.999Z');
    });
    expect(isSimulatedClockActive()).toBe(false);
    expect(getSimulatedAsOf()).toBeNull();
  });

  it('simulatedNowOr(fallback)：无模拟上下文时返回 fallback', () => {
    const fallback = new Date('2026-02-02T02:02:02.000Z');
    expect(simulatedNowOr(fallback)).toBe(fallback);
  });

  it('simulatedNowOr 返回拷贝：原地修改不污染模拟时刻', () => {
    const asOf = new Date('2026-09-01T12:00:00.000Z');
    runWithSimulatedClock(asOf, () => {
      const mutated = simulatedNowOr();
      mutated.setDate(1);
      expect(simulatedNowOr().toISOString()).toBe('2026-09-01T12:00:00.000Z');
      expect(getSimulatedAsOf()?.toISOString()).toBe('2026-09-01T12:00:00.000Z');
    });
    expect(asOf.toISOString()).toBe('2026-09-01T12:00:00.000Z');
  });
});
