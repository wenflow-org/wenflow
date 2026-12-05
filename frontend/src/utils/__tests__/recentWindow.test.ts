// @vitest-environment node
/**
 * 「近 7 天」共享窗口（2026-12-01 P2）：
 * 学习台 / 学习状态 / 运营看板统一为「含今天的滚动 7 天」，不按自然周重置。
 */
import { describe, expect, it } from 'vitest';
import { RECENT_WINDOW_DAYS, RECENT_WINDOW_LABEL, recentDays } from '../recentWindow';

describe('recentDays', () => {
  it('默认 7 天：含今天，按时间正序，offset 6→0', () => {
    const days = recentDays(RECENT_WINDOW_DAYS, new Date(2026, 11, 1, 12, 0, 0));
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.date)).toEqual([
      '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28',
      '2026-11-29', '2026-11-30', '2026-12-01',
    ]);
    expect(days.map((d) => d.offset)).toEqual([6, 5, 4, 3, 2, 1, 0]);
    expect(days[6].isToday).toBe(true);
    expect(days[6].weekday).toBe('二'); // 2026-12-01 周二
    expect(days[6].label).toBe('12月1日');
  });

  it('跨年不断档', () => {
    const days = recentDays(7, new Date(2026, 0, 2, 12));
    expect(days[0].date).toBe('2025-12-27');
    expect(days[6].date).toBe('2026-01-02');
  });

  it('30 天档同样以今天结尾', () => {
    const days = recentDays(30, new Date(2026, 10, 2, 12));
    expect(days).toHaveLength(30);
    expect(days[29].date).toBe('2026-11-02');
    expect(days[0].date).toBe('2026-10-04');
  });

  it('文案与天数来自同一处', () => {
    expect(RECENT_WINDOW_DAYS).toBe(7);
    expect(RECENT_WINDOW_LABEL).toBe('近 7 天');
  });
});
