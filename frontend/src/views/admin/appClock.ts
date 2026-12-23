/**
 * 管理端统一时钟：概览/成本此前已按应用时区（后端 generatedAt + timeZone）显示；
 * 2026-12-21：执行日志/系统安全/共享时间格式仍按浏览器本地，PST 浏览器下与总览差 8 小时且无标注。
 * 现在统一用后端响应头 x-server-timezone（默认 Asia/Shanghai）格式化并显式标注时区。
 */
import { getServerTimeZone } from '@/utils/serverClock'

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

function zonedParts(d: Date, tz: string): Record<string, string> {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const out: Record<string, string> = {}
  for (const p of fmt.formatToParts(d)) if (p.type !== 'literal') out[p.type] = p.value
  return out
}

/** 统一绝对时间：`YYYY-MM-DD HH:mm`（日志/安全页要秒时传 seconds:true）。 */
export function formatAppDateTime(
  value: string | number | Date | null | undefined,
  opts: { seconds?: boolean; timeZone?: string } = {}
): string {
  if (value === null || value === undefined || value === '') return ''
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return typeof value === 'string' ? value : ''
  const tz = opts.timeZone || getServerTimeZone()
  try {
    const p = zonedParts(d, tz)
    const base = `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`
    return opts.seconds ? `${base}:${p.second}` : base
  } catch {
    return d.toLocaleString('zh-CN', { hour12: false })
  }
}

/** 时区短标：`北京时间（UTC+8）` / `UTC（UTC+0）` / `America/Los_Angeles（UTC-8）`。 */
export function appTimeZoneLabel(tz: string = getServerTimeZone(), at: Date = new Date()): string {
  const zone = tz || getServerTimeZone()
  let offset = ''
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(at)
      .find((x) => x.type === 'timeZoneName')?.value || ''
    offset = part.replace('GMT', 'UTC').replace(/^UTC$/, 'UTC+0')
    if (offset && !/[+-]\d/.test(offset)) offset = `${offset}+0`
  } catch {
    offset = ''
  }
  const name = zone === 'Asia/Shanghai' ? '北京时间' : zone
  return offset ? `${name}（${offset}）` : name
}

/** 页头/表头可见标注：`时间口径：北京时间（UTC+8）`。 */
export function appTimeZoneNote(tz: string = getServerTimeZone(), at: Date = new Date()): string {
  return `时间口径：${appTimeZoneLabel(tz, at)}`
}
