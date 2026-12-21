/**
 * 学习历史「整月节奏」纯函数：月区间 / 浏览器本地时区 / 按本地日汇总。
 * 与列表 groupSessions、streak.ts 的 minutesByDate、账户/成就的连续天数共用同一套
 * 本地日 key（localDateKeyFromIso）——月卡、列表、streak 不再各算一套日期归属。
 */
import { localDateKeyFromIso } from '@/utils/date';

export interface MonthCursor {
  year: number;
  month: number;
}

export function monthKeyOf(cursor: MonthCursor): string {
  return `${cursor.year}-${String(cursor.month + 1).padStart(2, '0')}`;
}

/** 游标 → startDate/endDate（本地日历月首末日，月末 31 天按真实月份取）。 */
export function monthDateRange(cursor: MonthCursor): { startDate: string; endDate: string } {
  const ym = monthKeyOf(cursor);
  const lastDate = new Date(cursor.year, cursor.month + 1, 0).getDate();
  return { startDate: `${ym}-01`, endDate: `${ym}-${String(lastDate).padStart(2, '0')}` };
}

/** 浏览器本地 IANA 时区（与 localDateKey 的本地日同源）；取不到时返回 undefined 交给后端应用时区。 */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export interface MonthSessionLike {
  startTime?: string | null;
  endTime?: string | null;
  durationMinutes?: number | null;
}

/** R15：只有产生实际学习时长（durationMinutes > 0）的会话才算学习会话；只打开开场未学（0 分钟）不计。 */
export function hasLearningActivity(session: MonthSessionLike): boolean {
  return Number(session.durationMinutes) > 0;
}

export function learningSessionsOf<T extends MonthSessionLike>(sessions: T[]): T[] {
  return sessions.filter(hasLearningActivity);
}

/** 按浏览器本地日汇总分钟数（无效/缺失时间跳过；0 分钟会话不产生学习日）。 */
export function minutesByLocalDate(sessions: MonthSessionLike[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const s of sessions) {
    if (!hasLearningActivity(s)) continue;
    const key = localDateKeyFromIso(s.startTime || s.endTime);
    if (!key) continue;
    map.set(key, (map.get(key) ?? 0) + Number(s.durationMinutes));
  }
  return map;
}

/**
 * 月卡三统计：仅「分钟 > 0」的本地日算学习日；会话数只计产生了实际学习时长的会话
 * （R15：只打开开场未学的 0 分钟行不再计 1 次会话，避免「0 分钟 / 0 天有学习 / 1 次会话」）。
 */
export function monthTotalsOf(
  map: Map<string, number>,
  sessions: MonthSessionLike[]
): { minutes: number; days: number; sessions: number } {
  let minutes = 0;
  let days = 0;
  for (const [, m] of map) {
    if (m > 0) { minutes += m; days += 1; }
  }
  // 与 minutesByLocalDate 同口径：无有效时间戳的会话无法归入本月，不计会话数
  const count = sessions.filter((s) => hasLearningActivity(s) && !!localDateKeyFromIso(s.startTime || s.endTime)).length;
  return { minutes, days, sessions: count };
}
