/**
 * R11（2026-12-21）「最近活动」口径回归。
 *
 * 病根：后端列表 orderBy createdAt（lastActivityAt 为派生列下推不了 SQL），前端 useTableSort
 * 未设 defaultKey → 默认保持 createdAt 序；于是「最近活动」列出现「昨天」在「8 小时前」之上。
 * 另有口径隐患：全局 timeAgo 的「昨天」= 24–48h 时长档，23:00 时 47h 前实为前天却读成昨天。
 * 这里锁：activityAt 取 lastActivityAt（缺失回落 updatedAt）；activityAgo 只用纯时长档位
 * （>=24h 一律「N 天前」，不出现「昨天」），与 activityAt 降序单调一致；绝对时刻进 title。
 */
import { describe, expect, it } from 'vitest';
import { activityAt, activityAgo, formatActivityAt } from '../learning-paths/activity';

const NOW = new Date(2026, 11, 21, 23, 0, 0).getTime() // 本地 2026-12-21 23:00
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

describe('learning-paths/activity · 最近活动口径单点', () => {
  it('activityAt：优先 lastActivityAt（真墙钟），缺失/为空回落 updatedAt', () => {
    expect(activityAt({ lastActivityAt: ago(HOUR), updatedAt: ago(10 * DAY) })).toBe(ago(HOUR))
    expect(activityAt({ lastActivityAt: null, updatedAt: ago(10 * DAY) })).toBe(ago(10 * DAY))
    expect(activityAt({ updatedAt: ago(10 * DAY) })).toBe(ago(10 * DAY))
    expect(activityAt({ lastActivityAt: '', updatedAt: '' })).toBeNull()
    expect(activityAt({})).toBeNull()
  });

  it('activityAgo：纯时长档位；>=24h 写「N 天前」而非「昨天」', () => {
    expect(activityAgo(ago(0), NOW)).toBe('刚刚')
    expect(activityAgo(ago(59 * 1000), NOW)).toBe('刚刚')
    expect(activityAgo(ago(MIN), NOW)).toBe('1 分钟前')
    expect(activityAgo(ago(59 * MIN), NOW)).toBe('59 分钟前')
    expect(activityAgo(ago(60 * MIN), NOW)).toBe('1 小时前')
    expect(activityAgo(ago(23 * HOUR + 59 * MIN), NOW)).toBe('23 小时前')
    expect(activityAgo(ago(24 * HOUR), NOW)).toBe('1 天前')
    expect(activityAgo(ago(47 * HOUR), NOW)).toBe('1 天前')
    expect(activityAgo(ago(48 * HOUR), NOW)).toBe('2 天前')
    expect(activityAgo(ago(29 * DAY + 23 * HOUR), NOW)).toBe('29 天前')
    expect(activityAgo(ago(30 * DAY), NOW)).toBe('2026-11-21')
  });

  it('旧的「昨天/21 小时前」歧义消失：24h 内是小时、24–48h 是 1 天前，按 age 单调', () => {
    const ages = [5 * MIN, 2 * HOUR, 23 * HOUR, 24 * HOUR, 30 * HOUR, 3 * DAY, 10 * DAY]
    const labels = ages.map((ms) => activityAgo(ago(ms), NOW))
    expect(labels).toEqual(['5 分钟前', '2 小时前', '23 小时前', '1 天前', '1 天前', '3 天前', '10 天前'])
    expect(labels.join(' ')).not.toContain('昨天')
    // 用户原描述「前两行昨天、第 3 行 21 小时前」的两档：21h 是小时档，30h 归到 1 天前，
    // 文案档位随时长单调，默认按 activityAt 倒序后 21 小时前 必排在 1 天前 之前。
    expect(activityAgo(ago(21 * HOUR), NOW)).toBe('21 小时前')
    expect(activityAgo(ago(30 * HOUR), NOW)).toBe('1 天前')
  });

  it('未来时间（时钟偏差/旧响应模拟钟）不谎报刚刚；空值→从未', () => {
    expect(activityAgo(new Date(NOW + 2 * MIN).toISOString(), NOW)).toBe('刚刚')
    expect(activityAgo(new Date(NOW + 3 * HOUR).toISOString(), NOW)).toBe('3 小时后')
    expect(activityAgo(new Date(NOW + 3 * DAY).toISOString(), NOW)).toBe('3 天后')
    expect(activityAgo(null, NOW)).toBe('从未')
    expect(activityAgo('not-a-date', NOW)).toBe('从未')
  });

  it('formatActivityAt：绝对 YYYY-MM-DD HH:mm 进 title（本地时区），空/非法→—', () => {
    expect(formatActivityAt(new Date(2026, 11, 20, 15, 52, 58).toISOString())).toBe('2026-12-20 15:52')
    expect(formatActivityAt(null)).toBe('—')
    expect(formatActivityAt('bad')).toBe('—')
  });
});
