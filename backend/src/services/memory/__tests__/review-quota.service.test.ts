import {
  DEFAULT_DAILY_LOAD_LIMIT,
  getDailyState,
  quotaDateKey,
  reserveDailyQuota,
  resolveDailyLoadLimit,
  reviewDailyQuotaKey,
  type ReviewQuotaDeps,
} from '../review-quota.service';
import { getSimulatedAsOf, runWithSimulatedClock } from '../../../core/clock';

function build(over: Partial<ReviewQuotaDeps> = {}) {
  const writes = { write: jest.fn().mockResolvedValue({}) };
  const base = {
    read: jest.fn().mockResolvedValue(null),
    write: writes.write,
    ...over,
  };
  const deps: ReviewQuotaDeps = {
    ...base,
    transaction: async (work) => work(base),
  };
  return { deps, writes };
}

const stored = (payload: unknown) => ({ payload: JSON.stringify(payload) });

describe('额度口径', () => {
  it('日期按**应用时区本地日**（day-boundary 单一真理源；UTC+8 下 16:00Z 已属次日）', () => {
    expect(quotaDateKey(new Date('2026-09-16T00:00:00Z'))).toBe('2026-09-16');   // 本地 08:00
    expect(quotaDateKey(new Date('2026-09-16T15:59:59Z'))).toBe('2026-09-16');   // 本地 23:59:59
    expect(quotaDateKey(new Date('2026-09-16T16:00:00Z'))).toBe('2026-09-17');   // 本地次日 00:00
    expect(reviewDailyQuotaKey('u1', '2026-09-16')).toBe('review-daily-quota-v1:u1:2026-09-16');
  });

  it('模拟时钟上下文内：日期键走模拟日（读侧与写侧同口径，回归"日期模拟下到期算错"）', () => {
    const asOf = new Date('2026-10-01T10:00:00Z'); // 本地 18:00
    runWithSimulatedClock(asOf, () => {
      expect(quotaDateKey()).toBe('2026-10-01');
    });
    // 上下文外仍等价墙钟（现网行为零变化）
    expect(getSimulatedAsOf()).toBeNull();
    expect(quotaDateKey(new Date('2026-09-16T15:59:59Z'))).toBe('2026-09-16');
  });

  it('上限默认 6.0（≈3 节课 × 会话基准预算 2.0），env 可覆盖、非法值回落', () => {
    const saved = process.env.REVIEW_DAILY_LOAD_LIMIT;
    delete process.env.REVIEW_DAILY_LOAD_LIMIT;
    expect(resolveDailyLoadLimit()).toBe(DEFAULT_DAILY_LOAD_LIMIT);
    process.env.REVIEW_DAILY_LOAD_LIMIT = '4.5';
    expect(resolveDailyLoadLimit()).toBe(4.5);
    process.env.REVIEW_DAILY_LOAD_LIMIT = 'abc';
    expect(resolveDailyLoadLimit()).toBe(DEFAULT_DAILY_LOAD_LIMIT);
    process.env.REVIEW_DAILY_LOAD_LIMIT = '-3';
    expect(resolveDailyLoadLimit()).toBe(DEFAULT_DAILY_LOAD_LIMIT);
    if (saved === undefined) delete process.env.REVIEW_DAILY_LOAD_LIMIT;
    else process.env.REVIEW_DAILY_LOAD_LIMIT = saved;
  });
});

describe('getDailyState', () => {
  it('没有账本 → 今天还没接过，额度全量', async () => {
    const { deps } = build();
    const state = await getDailyState('u1', { now: new Date('2026-09-16T10:00:00Z'), deps, limitLoad: 6 });
    expect(state).toMatchObject({ date: '2026-09-16', limitLoad: 6, usedLoad: 0, remainingLoad: 6, reservedKeys: [] });
  });

  it('有账本 → 汇总已用额度与已接概念（跨会话）', async () => {
    const { deps } = build({
      read: jest.fn().mockResolvedValue(stored({
        schemaVersion: 'review-daily-quota-v1',
        date: '2026-09-16',
        userId: 'u1',
        limitLoad: 6,
        usedLoad: 3.5,
        usedCount: 2,
        sessions: [
          { sessionId: 's1', load: 2, count: 1, keys: ['A'], at: '2026-09-16T01:00:00Z' },
          { sessionId: 's2', load: 1.5, count: 1, keys: ['B'], at: '2026-09-16T02:00:00Z' },
        ],
      })),
    });
    const state = await getDailyState('u1', { now: new Date('2026-09-16T10:00:00Z'), deps, limitLoad: 6 });
    expect(state).toMatchObject({ usedLoad: 3.5, usedCount: 2, remainingLoad: 2.5 });
    expect(state.reservedKeys.sort()).toEqual(['A', 'B']);
  });

  it('脏 payload / 读取抛错 → 当作"没接过"（不抛错）', async () => {
    expect(await getDailyState('u1', { deps: build({ read: jest.fn().mockResolvedValue({ payload: '{bad' }) }).deps }))
      .toMatchObject({ usedLoad: 0 });
    expect(await getDailyState('u1', { deps: build({ read: jest.fn().mockRejectedValue(new Error('down')) }).deps }))
      .toMatchObject({ usedLoad: 0, remainingLoad: DEFAULT_DAILY_LOAD_LIMIT });
  });
});

describe('reserveDailyQuota', () => {
  it('首次记账：写入 usedLoad/usedCount/sessions', async () => {
    const { deps, writes } = build();
    const state = await reserveDailyQuota('u1', {
      sessionId: 's1', load: 2.5, keys: ['A', 'B'],
    }, { now: new Date('2026-09-16T10:00:00Z'), deps, limitLoad: 6 });
    expect(state).toMatchObject({ usedLoad: 2.5, usedCount: 2, remainingLoad: 3.5 });
    const written = JSON.parse(writes.write.mock.calls[0][0].create.payload);
    expect(written.sessions).toHaveLength(1);
    expect(written.sessions[0]).toMatchObject({ sessionId: 's1', load: 2.5, count: 2, keys: ['A', 'B'] });
  });

  it('同一会话重复记账 → 幂等（重试/重复开课不重复计数）', async () => {
    const existing = {
      schemaVersion: 'review-daily-quota-v1', date: '2026-09-16', userId: 'u1', limitLoad: 6,
      usedLoad: 2.5, usedCount: 2,
      sessions: [{ sessionId: 's1', load: 2.5, count: 2, keys: ['A', 'B'], at: '2026-09-16T09:00:00Z' }],
    };
    const { deps, writes } = build({ read: jest.fn().mockResolvedValue(stored(existing)) });
    const state = await reserveDailyQuota('u1', { sessionId: 's1', load: 2.5, keys: ['A', 'B'] }, { deps, limitLoad: 6 });
    expect(state?.usedLoad).toBe(2.5);
    expect(writes.write).not.toHaveBeenCalled();
  });

  it('多节课累加：第二节课把当日额度吃掉（这就是"顺延"的来源）', async () => {
    const existing = {
      schemaVersion: 'review-daily-quota-v1', date: '2026-09-16', userId: 'u1', limitLoad: 6,
      usedLoad: 5, usedCount: 3,
      sessions: [{ sessionId: 's1', load: 5, count: 3, keys: ['A', 'B', 'C'], at: '2026-09-16T09:00:00Z' }],
    };
    const { deps } = build({ read: jest.fn().mockResolvedValue(stored(existing)) });
    const state = await reserveDailyQuota('u1', { sessionId: 's2', load: 1, keys: ['D'] }, { deps, limitLoad: 6 });
    expect(state).toMatchObject({ usedLoad: 6, usedCount: 4, remainingLoad: 0 });
  });

  it('跨日互不影响：新的一天读到的是空账本', async () => {
    const { deps } = build({
      read: jest.fn().mockImplementation(async (key: string) => (key.endsWith('2026-09-16') ? stored({
        schemaVersion: 'review-daily-quota-v1', date: '2026-09-16', userId: 'u1', limitLoad: 6,
        usedLoad: 6, usedCount: 4, sessions: [],
      }) : null)),
    });
    expect((await getDailyState('u1', { now: new Date('2026-09-16T15:00:00Z'), deps }))?.remainingLoad).toBe(0); // 上海 23:00，仍属 09-16
    expect((await getDailyState('u1', { now: new Date('2026-09-16T23:00:00Z'), deps }))?.remainingLoad).toBe(6); // 上海次日 07:00，新账本
  });

  it('空 keys 或 load<=0 → 不记账（只回读状态）', async () => {
    const { deps, writes } = build();
    await reserveDailyQuota('u1', { sessionId: 's1', load: 0, keys: ['A'] }, { deps });
    await reserveDailyQuota('u1', { sessionId: 's2', load: 2, keys: [] }, { deps });
    expect(writes.write).not.toHaveBeenCalled();
  });

  it('写入失败 → 返回 null、不抛错（记账不该阻断开课）', async () => {
    const { deps } = build({ write: jest.fn().mockRejectedValue(new Error('db down')) });
    await expect(reserveDailyQuota('u1', { sessionId: 's1', load: 2, keys: ['A'] }, { deps })).resolves.toBeNull();
  });

  it('模拟时钟上下文内：记账落在模拟日（daily.date / 投影键 / generatedAt 同一模拟钟）', async () => {
    // 回归：温故额度记账此前用墙钟日（"date":"2026-10-06" 出现在模拟日 10-01/10-05 的课里，
    // ROUND2-REVIEW-2026-10-06.md:202）。记账的三处日期口径必须一致走 simulatedNowOr()。
    const asOf = new Date('2026-10-01T10:00:00Z'); // 本地 18:00 → 模拟日 2026-10-01
    const { deps, writes } = build();
    const state = await runWithSimulatedClock(asOf, () =>
      reserveDailyQuota('u1', { sessionId: 's1', load: 1.5, keys: ['A'] }, { deps, limitLoad: 6 }),
    );
    expect(state?.date).toBe('2026-10-01');
    const writeArg = writes.write.mock.calls[0][0];
    expect(writeArg.where.projectionKey).toBe('review-daily-quota-v1:u1:2026-10-01');
    expect(JSON.parse(writeArg.create.payload).date).toBe('2026-10-01');
    // generatedAt 也落模拟时刻（不能是墙钟 now）
    expect(new Date(writeArg.create.generatedAt).toISOString()).toBe(asOf.toISOString());
  });

  it('模拟时钟上下文外：记账仍走墙钟日（现网行为零变化）', async () => {
    // 固定墙钟为一天 ≠ 上一用例的模拟日（2026-10-01），避免套件恰在 2026-10-01 运行时的假红
    jest.useFakeTimers({ now: new Date('2026-09-16T10:00:00Z') });
    try {
      const { deps, writes } = build();
      const state = await reserveDailyQuota('u1', { sessionId: 's9', load: 1, keys: ['A'] }, { deps, limitLoad: 6 });
      expect(state?.date).toBe('2026-09-16'); // 本地 18:00
      expect(state?.date).not.toBe('2026-10-01');
      expect(writes.write.mock.calls[0][0].where.projectionKey).toBe('review-daily-quota-v1:u1:2026-09-16');
    } finally {
      jest.useRealTimers();
    }
  });

  it('读-改-写发生在同一交互式事务内（非事务路径不再直接读旧账本）', async () => {
    const read = jest.fn().mockResolvedValue(null);
    const write = jest.fn().mockResolvedValue({});
    const transactionSpy = jest.fn();
    const transaction: ReviewQuotaDeps['transaction'] = async (work) => {
      transactionSpy();
      return work({ read, write });
    };
    const deps: ReviewQuotaDeps = {
      read: jest.fn().mockRejectedValue(new Error('must not read outside tx')),
      write: jest.fn().mockRejectedValue(new Error('must not write outside tx')),
      transaction,
    };
    const state = await reserveDailyQuota('u1', { sessionId: 's-tx', load: 1, keys: ['A'] }, { deps, limitLoad: 6 });
    expect(state?.usedLoad).toBe(1);
    expect(transactionSpy).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('凌晨不得继承 UTC 旧键的用量（2026-12-08 审计）', () => {
  it('本地日键缺失时不再回退 UTC 键：02:00 CST 的当天额度不被昨天用量吃掉', async () => {
    const read = jest.fn(async (key: string) => {
      // 只有 UTC 旧键（09-16）有账本；应用时区本地日键（09-17）没有
      if (key.endsWith(':2026-09-16')) {
        return stored({
          schemaVersion: 'review-daily-quota-v1',
          date: '2026-09-16',
          userId: 'u1',
          limitLoad: 6,
          usedLoad: 5.5,
          usedCount: 3,
          sessions: [{ sessionId: 's-old', load: 5.5, count: 3, keys: ['A', 'B', 'C'], at: '2026-09-16T10:00:00Z' }],
        })
      }
      return null
    })
    const { deps } = build({ read })

    // 2026-09-16T18:00Z = 上海 2026-09-17 02:00（本地日 09-17，UTC 日 09-16）
    const state = await getDailyState('u1', { now: new Date('2026-09-16T18:00:00Z'), deps, limitLoad: 6 })

    expect(state).toMatchObject({ date: '2026-09-17', usedLoad: 0, usedCount: 0, remainingLoad: 6 })
    expect(read).toHaveBeenCalledWith('review-daily-quota-v1:u1:2026-09-17')
    expect(read).not.toHaveBeenCalledWith('review-daily-quota-v1:u1:2026-09-16')
  })
})
