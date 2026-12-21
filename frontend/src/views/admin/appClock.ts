/**
 * 管理端「数据截至 / 统计截至」的时钟必须跟后端日键同一时区。
 * 后端在 overview / token-cost 摘要里下发 generatedAt(ISO) + timeZone，
 * 这里只负责把同一时刻按同一时区格式化成 HH:mm（不回退到浏览器对后端日键的比较）。
 */
export interface AppClockMeta {
  generatedAt?: string
  timeZone?: string
}

export function appClockLabel(meta: AppClockMeta | null | undefined, fallback: Date = new Date()): string {
  const raw = meta?.generatedAt
  const d = raw ? new Date(raw) : fallback
  const date = Number.isNaN(d.getTime()) ? fallback : d
  const tz = meta?.timeZone || undefined
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: tz,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  } catch {
    return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
  }
}
