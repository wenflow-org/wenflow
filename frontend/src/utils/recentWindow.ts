/**
 * 「近 7 天」唯一口径（2026-12-01 全项目审计 P2）。
 *
 * 此前学习台叫「本周」并按自然周（周一→周日）切；学习状态与运营看板的
 * 「近 7 天」是含今天的滚动窗口。同一份学习记录在两个页面因此会出现
 * 不同分母：周一早上学习台「本周」几乎从 0 开始，学习状态仍显示完整 7 天。
 *
 * 现统一为**滚动 7 天：今天 + 前 6 个本地日**（含今天，不按自然周重置）。
 * 学习台、学习状态、运营看板都从这里取窗口长度与文案；运营看板后端同样是
 * `now - 7 * 86400000` 的滚动窗口。
 */
import { localDateKey } from './date';

export const RECENT_WINDOW_DAYS = 7;
export const RECENT_WINDOW_LABEL = '近 7 天';

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'] as const;

export interface RecentDay {
  /** 本地日期键 YYYY-MM-DD */
  date: string;
  /** 周几：一 / 二 / … / 日 */
  weekday: string;
  /** 日号 */
  dayNum: number;
  /** 图表横轴标签：10月7日 */
  label: string;
  /** 相对今天的天数：0 = 今天，6 = 六天前 */
  offset: number;
  isToday: boolean;
}

/**
 * 生成最近 N 个本地日，按时间正序（最旧 → 今天）。
 * `now` 仅用于测试注入；生产不传。
 */
export function recentDays(days = RECENT_WINDOW_DAYS, now = new Date()): RecentDay[] {
  const out: RecentDay[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const d = new Date(now);
    d.setDate(now.getDate() - offset);
    out.push({
      date: localDateKey(d),
      weekday: WEEKDAY[d.getDay()],
      dayNum: d.getDate(),
      label: `${d.getMonth() + 1}月${d.getDate()}日`,
      offset,
      isToday: offset === 0
    });
  }
  return out;
}
