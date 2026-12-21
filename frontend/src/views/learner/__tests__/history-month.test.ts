/**
 * 学习历史整月节奏纯函数：月区间、本地时区、按本地日聚合。
 * 锁住「月卡/列表/streak 同一套本地日口径」与「进行中会话按已学分钟计入」的边界。
 */
import { describe, expect, it } from 'vitest';
import { localDateKeyFromIso } from '@/utils/date';
import { browserTimeZone, hasLearningActivity, learningSessionsOf, minutesByLocalDate, monthDateRange, monthKeyOf, monthTotalsOf } from '../historyMonth';

describe('historyMonth：月区间', () => {
  it('月份补零与真实月末（12/31、闰年 2/29、平年 2/28）', () => {
    expect(monthKeyOf({ year: 2026, month: 11 })).toBe('2026-12');
    expect(monthKeyOf({ year: 2026, month: 0 })).toBe('2026-01');
    expect(monthDateRange({ year: 2026, month: 11 })).toEqual({ startDate: '2026-12-01', endDate: '2026-12-31' });
    expect(monthDateRange({ year: 2028, month: 1 })).toEqual({ startDate: '2028-02-01', endDate: '2028-02-29' });
    expect(monthDateRange({ year: 2026, month: 1 })).toEqual({ startDate: '2026-02-01', endDate: '2026-02-28' });
  });

  it('浏览器时区取自 Intl（与 localDateKey 的本地日同源）', () => {
    expect(browserTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('historyMonth：按本地日聚合（与列表/streak 同口径）', () => {
  it('本地日界线两侧分属两天，且不用 UTC slice 切日', () => {
    const late = new Date(2026, 11, 1, 23, 50).toISOString(); // 本地 12-01 23:50
    const early = new Date(2026, 11, 2, 0, 10).toISOString(); // 本地 12-02 00:10
    const map = minutesByLocalDate([
      { startTime: late, durationMinutes: 20 },
      { startTime: early, durationMinutes: 30 },
    ]);
    expect([...map.entries()]).toEqual([['2026-12-01', 20], ['2026-12-02', 30]]);
    // 与列表 groupSessions / streak 的 key 完全一致
    expect(map.has(localDateKeyFromIso(late))).toBe(true);
    expect(map.has(localDateKeyFromIso(early))).toBe(true);
  });

  it('进行中会话（endTime 为空）按 durationMinutes 计入；0 分钟既不算学习日也不计会话', () => {
    const day = new Date(2026, 11, 19, 10, 0).toISOString();
    const sessions = [
      { startTime: day, endTime: null, durationMinutes: 30 },
      { startTime: day, endTime: null, durationMinutes: 0 },
      { startTime: null, endTime: null, durationMinutes: 99 },
    ];
    const map = minutesByLocalDate(sessions);
    expect(map.get('2026-12-19')).toBe(30);
    expect(monthTotalsOf(map, sessions)).toEqual({ minutes: 30, days: 1, sessions: 1 });
  });

  it('多会话同日累加；全 0 分钟不造学习日也不计会话（0 分钟 / 0 天 / 0 次）', () => {
    const a = new Date(2026, 11, 19, 9, 0).toISOString();
    const b = new Date(2026, 11, 19, 11, 0).toISOString();
    const sessions = [
      { startTime: a, durationMinutes: 12 },
      { startTime: b, durationMinutes: 18 },
    ];
    const map = minutesByLocalDate(sessions);
    expect(monthTotalsOf(map, sessions)).toEqual({ minutes: 30, days: 1, sessions: 2 });
    const zeroSessions = [
      { startTime: a, durationMinutes: 0 },
      { startTime: b, durationMinutes: 0 },
    ];
    const zero = minutesByLocalDate(zeroSessions);
    expect(monthTotalsOf(zero, zeroSessions)).toEqual({ minutes: 0, days: 0, sessions: 0 });
    expect(monthTotalsOf(map, [...sessions, ...zeroSessions])).toEqual({ minutes: 30, days: 1, sessions: 2 });
  });

  it('只打开开场未学（durationMinutes=0）不算学习会话：与 >0 的会话分开', () => {
    const a = new Date(2026, 11, 19, 9, 0).toISOString();
    const list = [
      { id: 'opened', startTime: a, durationMinutes: 0 },
      { id: 'opened-null', startTime: a, durationMinutes: null },
      { id: 'learned', startTime: a, durationMinutes: 5 },
    ];
    expect(list.map(hasLearningActivity)).toEqual([false, false, true]);
    expect(learningSessionsOf(list).map((s) => s.id)).toEqual(['learned']);
  });
});
