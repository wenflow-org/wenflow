/**
 * day-boundary 性质测试（fast-check）
 *
 * 日界模块是全站「按天归组 / 近 N 天窗口 / 日期范围过滤」的单一真理源。
 * 历史事故：UTC 切日导致 UTC+8 凌晨学习被记入前一天；startOfDay - (N-1)*86400000
 * 在夏令时切换日（23h / 25h）会把窗口起点漂移到 01:00 或前一日 23:00。
 *
 * 这里跨多时区（含夏令时时区 America/New_York、Europe/London）验证：
 *  - dayKeyOf(parseDayKeyStart(k, tz), tz) === k（往返一致）；
 *  - startOfDay <= t <= endOfDay，且 endOfDay + 1ms === 次日零点；
 *  - recentDaysStart(n, now, tz) 严格落在目标本地日 00:00（跨 DST 不漂移）；
 *  - parseDayKeyRange 严格拒绝脏日期键（如 2026-02-30、2026-13-40），不静默滚月；
 *  - dayDiffInDays 非负、同日为 0、关于终点单调不减。
 */
import fc from 'fast-check';
import {
  addDaysToDayKey,
  dayDiffInDays,
  dayKeyOf,
  endOfDay,
  parseDayKeyRange,
  parseDayKeyStart,
  recentDaysStart,
  startOfDay,
} from '../day-boundary';

const TIMEZONES = ['Asia/Shanghai', 'UTC', 'America/New_York', 'Europe/London'] as const;
const tzArb = fc.constantFrom(...TIMEZONES);

// 覆盖 2020-01-01 ~ 2030-12-31（含全部年度与 DST 切换窗口）
const instantArb = fc
  .integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 11, 31, 23, 59, 59) })
  .map((ms) => new Date(ms));

const pad2 = (n: number) => String(n).padStart(2, '0');

// 仅生成真实合法公历日键
const validDayKeyArb = fc
  .integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 11, 31) })
  .map((ms) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  });

describe('day-boundary · 性质', () => {
  it('parseDayKeyStart 与 dayKeyOf 互为逆映射（跨时区与 DST）', () => {
    fc.assert(
      fc.property(validDayKeyArb, tzArb, (dayKey, tz) => {
        const start = parseDayKeyStart(dayKey, tz);
        expect(Number.isNaN(start.getTime())).toBe(false);
        expect(dayKeyOf(start, tz)).toBe(dayKey);
      }),
      { numRuns: 200 },
    );
  });

  it('startOfDay <= t <= endOfDay 且 endOfDay + 1ms === 次日零点', () => {
    fc.assert(
      fc.property(instantArb, tzArb, (instant, tz) => {
        const start = startOfDay(instant, tz);
        const end = endOfDay(instant, tz);
        expect(start.getTime()).toBeLessThanOrEqual(instant.getTime());
        expect(instant.getTime()).toBeLessThanOrEqual(end.getTime());

        const nextKey = addDaysToDayKey(dayKeyOf(instant, tz), 1);
        const nextStart = parseDayKeyStart(nextKey, tz);
        expect(end.getTime() + 1).toBe(nextStart.getTime());
      }),
      { numRuns: 200 },
    );
  });

  it('recentDaysStart(n, now, tz) 严格落在目标本地日 00:00，N=1 等同 startOfDay', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 365 }),
        instantArb,
        tzArb,
        (days, now, tz) => {
          const res = recentDaysStart(days, now, tz);
          const expectedKey = addDaysToDayKey(dayKeyOf(now, tz), -(days - 1));
          expect(dayKeyOf(res, tz)).toBe(expectedKey);
          expect(startOfDay(res, tz).getTime()).toBe(res.getTime());

          const todayStart = recentDaysStart(1, now, tz);
          expect(todayStart.getTime()).toBe(startOfDay(now, tz).getTime());
        },
      ),
      { numRuns: 250 },
    );
  });

  it('parseDayKeyRange 对合法日键返回精确闭区间；对脏/溢出日键严格返回 null', () => {
    fc.assert(
      fc.property(validDayKeyArb, validDayKeyArb, tzArb, (a, b, tz) => {
        const range = parseDayKeyRange(a, b, tz);
        expect(range.from?.getTime()).toBe(parseDayKeyStart(a, tz).getTime());
        expect(range.to?.getTime()).toBe(endOfDay(parseDayKeyStart(b, tz), tz).getTime());
      }),
      { numRuns: 200 },
    );

    const dirtyKeyArb = fc.oneof(
      fc.constant('2026-02-29'),
      fc.constant('2026-02-30'),
      fc.constant('2026-04-31'),
      fc.constant('2026-13-01'),
      fc.constant('2026-00-10'),
      fc.constant('not-a-date'),
      fc.constant(''),
    );

    fc.assert(
      fc.property(dirtyKeyArb, dirtyKeyArb, tzArb, (a, b, tz) => {
        const range = parseDayKeyRange(a, b, tz);
        expect(range.from).toBeNull();
        expect(range.to).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('dayDiffInDays 非负、同日为 0、且关于终点时间单调不减', () => {
    fc.assert(
      fc.property(
        instantArb,
        fc.integer({ min: 0, max: 365 * 24 * 3600 * 1000 }),
        fc.integer({ min: 0, max: 365 * 24 * 3600 * 1000 }),
        tzArb,
        (from, delta1, delta2, tz) => {
          const mid = new Date(from.getTime() + delta1);
          const far = new Date(mid.getTime() + delta2);
          expect(dayDiffInDays(from, from, tz)).toBe(0);
          expect(dayDiffInDays(mid, from, tz)).toBeGreaterThanOrEqual(0);
          const d1 = dayDiffInDays(from, mid, tz);
          const d2 = dayDiffInDays(from, far, tz);
          expect(d2).toBeGreaterThanOrEqual(d1);
        },
      ),
      { numRuns: 200 },
    );
  });
});
