/**
 * 浏览器本地 IANA 时区（与 localDateKey / streak.ts 的本地日口径同源）。
 *
 * 按日聚合的服务端接口（如 /achievements/all 的连续学习天数、/users/me/sessions 的日期区间）
 * 需要它来按「用户看到的本地日」切分；拿不到或后端不识别时，后端保留应用时区默认值。
 */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** 给按日统计接口的可选 `tz` 参数；拿不到浏览器时区时返回空对象（后端回落应用时区）。 */
export function clientTimeZoneParams(): { tz?: string } {
  const tz = browserTimeZone();
  return tz ? { tz } : {};
}
