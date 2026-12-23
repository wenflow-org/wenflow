/**
 * 管理端列表的绝对日期文本（2026-12-21 R10 从 Announcements / Notifications 抽出）。
 *
 * 统一走应用时区（appClock.formatAppDateTime），不再用浏览器本地 getFullYear/getHours：
 * 后者在 PST 等时区下会把北京时间凌晨的发布时刻显示成前一天，日期列与正文对不上。
 */
import { appTimeZoneLabel, formatAppDateTime } from './appClock'

/** 空值/非法值回退占位符（默认「—」），与列表列口径一致。 */
export function fmtAppDate(iso: string | null | undefined, empty = '—'): string {
  if (!iso) return empty
  if (Number.isNaN(new Date(iso).getTime())) return empty
  return formatAppDateTime(iso) || empty
}

/** 悬停完整时间：精确到秒 + 应用时区（列表主口径只到分钟，title 给可核对的完整时刻）。 */
export function fmtAppDateFull(iso: string | null | undefined, empty = '—'): string {
  if (!iso) return empty
  if (Number.isNaN(new Date(iso).getTime())) return empty
  const base = formatAppDateTime(iso, { seconds: true })
  return base ? `${base} ${appTimeZoneLabel()}` : empty
}
