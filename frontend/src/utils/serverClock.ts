/** 后端下发的应用时区（x-server-timezone，来自 getAppTimeZone()）：管理端所有绝对时间展示单一来源。 */
const DEFAULT_SERVER_TIME_ZONE = 'Asia/Shanghai'
let serverTimeZone = DEFAULT_SERVER_TIME_ZONE

export function normalizeIanaTimeZone(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const tz = value.trim()
  if (!tz) return null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return null
  }
}

/** axios 响应拦截器调用：不合法值忽略（保留上一个有效时区 / 默认上海）。 */
export function setServerTimeZone(value: unknown): void {
  const tz = normalizeIanaTimeZone(value)
  if (tz) serverTimeZone = tz
}
export function getServerTimeZone(): string {
  return serverTimeZone
}
/** 仅测试用：清掉跨用例共享状态。 */
export function resetServerTimeZoneForTest(): void {
  serverTimeZone = DEFAULT_SERVER_TIME_ZONE
}
