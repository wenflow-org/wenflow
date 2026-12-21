/**
 * 「最近活动」列的口径单点（R11 2026-12-21）。
 *
 * 排序与展示必须同源：都取后端 lastActivityAt（缺失回落 updatedAt，旧响应/单测 fixture）。
 * 相对文案只使用「真实经过时长」档位（刚刚 / N 分钟前 / N 小时前 / N 天前），
 * 不再出现容易被读成日历日的「昨天」——admin live.timeAgo 的 昨天 = 24–48h 时长档，
 * 例如 23:00 时 47 小时前实为前天 00:00，却写成「昨天」；同一列里和「N 小时前」混排时
 * 读者会把它当日历日，从而误以为倒序。绝对时刻统一进 title（YYYY-MM-DD HH:mm）。
 */
export interface ActivityRowLike {
  lastActivityAt?: string | null
  updatedAt?: string | null
}

/** 真墙钟「最近活动」：优先 lastActivityAt，缺失时回落 updatedAt。 */
export function activityAt(p: ActivityRowLike): string | null {
  return p.lastActivityAt || p.updatedAt || null
}

/** 纯时长相对文案：与 activityAt 排序单调一致（>=24h 一律「N 天前」，不用「昨天」）。 */
export function activityAgo(iso?: string | null, now: number = Date.now()): string {
  if (!iso) return '从未'
  const t = new Date(iso).getTime()
  if (!t || Number.isNaN(t)) return '从未'
  const diff = now - t
  if (diff < 0) {
    const ahead = -diff
    if (ahead < 5 * 60000) return '刚刚'
    const ah = Math.floor(ahead / 3600000)
    return ah < 24 ? `${ah} 小时后` : `${Math.floor(ah / 24)} 天后`
  }
  const m = Math.floor(diff / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d} 天前`
  return absoluteDay(t)
}

/** 绝对时间（本地时区 YYYY-MM-DD HH:mm）——title 悬停与超 30 天回落共用。 */
export function formatActivityAt(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

function absoluteDay(t: number): string {
  const dt = new Date(t)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}`
}
