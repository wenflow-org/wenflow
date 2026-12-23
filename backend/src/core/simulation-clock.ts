/**
 * 模拟时钟纯函数（日期模拟）：parseDateOnly / toDateOnly / resolveDayWindow /
 * resolveSimulationClock（session > profile > global 优先级；默认关）。
 *
 * 2026-12-16 结构治理：纯时钟解析从 `modules/virtual-lab/services/simulated-day.service`
 * 下沉到 core，供 `core/simulation-clock-resolver` 与 virtual-lab 共用。
 * 原 `simulated-day.service` 保留同名 re-export，既有调用点/测试行为不变。
 */
import {
  getAppTimeZone,
  dayKeyOf,
  parseDayKeyStart,
  startOfDay,
  endOfDay,
  addDaysToDayKey,
  normalizeTimeZone,
} from '../services/time/day-boundary';
import type { VirtualLabDateSimulationSettings } from './virtual-lab-settings';

export interface SimulationClockView {
  enabled: boolean;
  status: 'disabled' | 'ready' | 'in_progress';
  timezone: string;
  baseDate: string;        // 'YYYY-MM-DD'
  dayIndex: number;        // 1-based 语义：已推进的天数（0=尚未推进）
  simulatedNow: string;    // ISO
  /** 护栏：单会话最多模拟天数（来自设置） */
  maxSimulatedDays: number;
  /** 会话级自动推进开关（落在 stageResults.simulationClock.autoAdvance） */
  autoAdvance: boolean;
  /** 课表：一周中上课的星期（0=周日 … 6=周六） */
  courseWeekdays: number[];
  /** 课表：每天安排几节 */
  lessonsPerDay: number;
}

/** 解析 'YYYY-MM-DD' 或 Date → 该**应用时区**日历日的 00:00（绝对时刻）。 */
export function parseDateOnly(value: string | Date, tz: string = getAppTimeZone()): Date {
  if (value instanceof Date) {
    return startOfDay(value, tz);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || '').trim());
  if (!match) return parseDayKeyStart('1970-01-01', tz);
  return parseDayKeyStart(`${match[1]}-${match[2]}-${match[3]}`, tz);
}

/** 绝对时刻 → 该应用时区下的日期键 'YYYY-MM-DD'。 */
export function toDateOnly(value: Date, tz: string = getAppTimeZone()): string {
  return dayKeyOf(value, tz);
}

/**
 * 第 dayIndex 天的窗口（**应用时区日界**，与自然衰减 / getAggregatedState.dayLoad /
 * ReviewQuotaService 同口径）。asOf 取当天 23:59:59.999，使 `[dayStart, asOf]` 覆盖整日。
 */
export function resolveDayWindow(baseDate: string | Date, dayIndex: number, tz: string = getAppTimeZone()): {
  dayStart: Date;
  dayEnd: Date;
  asOf: Date;
  simulatedDay: string;
} {
  const baseKey = dayKeyOf(parseDateOnly(baseDate, tz), tz);
  const dayKey = addDaysToDayKey(baseKey, Math.max(0, Math.trunc(dayIndex)));
  const dayStart = parseDayKeyStart(dayKey, tz);
  // endOfDay 用"次日本地零点 - 1ms"（DST 安全），与 day-boundary 同口径
  const dayEnd = endOfDay(dayStart, tz);
  return { dayStart, dayEnd, asOf: dayEnd, simulatedDay: dayKey };
}

export interface SimulationClockInput {
  stageResultsClock?: {
    baseDate?: string | null;
    simulatedNow?: string | null;
    dayIndex?: number | null;
    timezone?: string | null;
    autoAdvance?: boolean | null;
    enabled?: boolean | null;
  } | null;
  profileClock?: { enabled?: boolean | null; startDate?: string | null } | null;
  settings: VirtualLabDateSimulationSettings;
  sessionCreatedAt: Date;
  sessionStatus?: string | null;
  currentStage?: string | null;
}

/** 解析会话的模拟时钟（session > profile > global 优先级；默认关）。 */
export function resolveSimulationClock(input: SimulationClockInput): SimulationClockView {
  const enabled = input.stageResultsClock?.enabled ?? input.profileClock?.enabled ?? input.settings.enabled;
  // 时区先定：会话级 > 日期模拟设置 > 应用时区（日窗口与 baseDate 都按它切日）
  const timezone = normalizeTimeZone(input.stageResultsClock?.timezone)
    || normalizeTimeZone(input.settings.timezone)
    || getAppTimeZone();
  // baseDate 与 enabled 同口径：session > profile > 会话创建日。
  // （18 号报告观察项：此前写成 profile 优先，与注释相反 → 画像一旦配了 startDate，
  //   管理端在会话上设的 baseDate 会被静默忽略。）
  const baseDateRaw = input.stageResultsClock?.baseDate
    || input.profileClock?.startDate
    || toDateOnly(input.sessionCreatedAt, timezone);
  const baseDate = dayKeyOf(parseDateOnly(baseDateRaw, timezone), timezone);
  const dayIndex = Math.max(0, Math.trunc(Number(input.stageResultsClock?.dayIndex) || 0));
  const window = resolveDayWindow(baseDate, dayIndex, timezone);
  const simulatedNow = input.stageResultsClock?.simulatedNow || window.asOf.toISOString();

  return {
    enabled,
    status: !enabled ? 'disabled' : dayIndex > 0 ? 'in_progress' : 'ready',
    timezone,
    baseDate,
    dayIndex,
    simulatedNow,
    maxSimulatedDays: input.settings.maxSimulatedDays,
    autoAdvance: input.stageResultsClock?.autoAdvance === true,
    courseWeekdays: [...input.settings.courseWeekdays],
    lessonsPerDay: input.settings.lessonsPerDay,
  };
}
