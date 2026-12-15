/**
 * SimulatedDayService —— 虚拟学习者"日期模拟"只读聚合（P1）
 *
 * 契约：doc/virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md §一/§三。
 * 机制：**不 mock 时钟**，把"第 dayIndex 天"映射为日历 `baseDate + dayIndex`（**应用时区日界**，
 * 与自然衰减 / `getAggregatedState.dayLoad` / `ReviewQuotaService` 同口径），再以该日 **asOf** 读回——
 * 聚合、配额、记忆保留率、难度调整留痕全部来自已落地读写缝，**不新增实体、不自造口径**。
 *
 * 只读：本模块不写任何业务表；推进（写）属 P2，由系统层负责。
 *
 * 边界（#172-5b）：**黑盒轨不参与日期模拟**——`blackbox-runner` 不绑模拟钟、时间戳一律
 * 取真实墙钟；入口用 `assertDateSimulationAllowedForSession` 拒绝「黑盒会话 + 日期模拟」。
 */
import prisma from '../../../config/database';
import type { Prisma } from '@prisma/client';
import { safeJsonParse } from '../../../utils/safe-json';
import {
  getAppTimeZone,
  dayKeyOf,
  parseDayKeyStart,
  startOfDay,
  endOfDay,
  addDaysToDayKey,
  dayDiffInDays,
  normalizeTimeZone,
} from '../../../services/time/day-boundary';
import { getSimulatedAsOf } from './simulation-clock-context';
import { getVirtualSessionMode } from '../session-mode';
import learningStateService, { type AggregatedLearningState } from '../../../services/learning/learning-state.service';
import { derivePacing } from '../../../services/learner/LearnerSnapshotService';
import { classifyLoad } from '../../../services/learning/learning-load-verdict';
import {
  reviewQuotaService,
  type ReviewDailyState,
} from '../../../services/memory/review-quota.service';
import { memoryTraceService } from '../../../services/memory/memory-trace.service';
import {
  ADJUSTMENT_EVIDENCE_TYPE,
  parseAdjustment,
} from '../../../services/learner/TaskDifficultyAdjustmentLedger';
import {
  DEFAULT_VIRTUAL_LAB_SETTINGS,
  getVirtualLabSettings,
  type VirtualLabDateSimulationSettings,
} from './virtual-lab-settings.service';
import { recordDegradation, degradationCause, type DegradationTelemetry } from '../../../skills/degradation-telemetry';

const DAY_MS = 24 * 60 * 60 * 1000;

export type Pacing = 'slow' | 'moderate' | 'fast';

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

export interface SimulatedDayTask {
  taskId: string;
  title: string;
  estimatedMinutes: number | null;
  actualMinutes: number | null;
  cognitiveLoad: string | null;
  completedAt: string | null;
}

export interface SimulatedDayAdjustment {
  taskId: string;
  baseline: number;
  adjusted: number;
  direction: string;
  reasons: string[];
  applied: boolean;
  at: string;
}

export interface SimulatedDayEntry {
  dayIndex: number;
  simulatedDay: string;
  asOf: string;
  dayLoad: { lessons: number; minutes: number; fatigueBonus: number } | null;
  metrics: { lss: number; ktl: number; lf: number; lsb: number } | null;
  pacing: Pacing | null;
  perPath: Array<{ pathId: string; lss: number; ktl: number; lf: number; lsb: number }>;
  signals: string[];
  tasks: SimulatedDayTask[];
  difficultyAdjustments: SimulatedDayAdjustment[];
  reviewQuota: { limitLoad: number; usedLoad: number; remainingLoad: number; usedCount: number };
  memory: { traceCount: number; dueCount: number; fragileCount: number; stableCount: number; avgRetention: number | null };
  /** 非空表示本日聚合是**降级产物**（某路读取失败→保底值） */
  degraded?: DegradationTelemetry[];
}

export interface DayTimeline {
  baseDate: string;
  fromDay: number;
  toDay: number;
  days: SimulatedDayEntry[];
}

export interface SimulatedDayDeps {
  getAggregatedState: (userId: string, options: { asOf: Date }) => Promise<AggregatedLearningState | null>;
  getDailyQuota: (userId: string, options: { now: Date }) => Promise<ReviewDailyState>;
  getDueTraces: (userId: string, options: { now: Date; limit: number }) => Promise<Array<{ conceptKey: string }>>;
  getRetentionSnapshot: (userId: string, now: Date) => Promise<Array<{ stability: string; retention: number; lastSeenAt: Date | null }>>;
  findTasks: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  findSessions: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  findEvidence: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
}

const defaultDeps: SimulatedDayDeps = {
  getAggregatedState: (userId, options) => learningStateService.getAggregatedState(userId, options),
  getDailyQuota: (userId, options) => reviewQuotaService.getDailyState(userId, options),
  getDueTraces: (userId, options) => memoryTraceService.getDueTraces(userId, options),
  getRetentionSnapshot: (userId, now) => memoryTraceService.getRetentionSnapshot(userId, now),
  findTasks: (args) => prisma.subtasks.findMany(args as Prisma.subtasksFindManyArgs),
  findSessions: (args) => prisma.teaching_sessions.findMany(args as Prisma.teaching_sessionsFindManyArgs),
  findEvidence: (args) => prisma.learner_evidence.findMany(args as Prisma.learner_evidenceFindManyArgs),
};

/* ============ 纯函数（可单测） ============ */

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

/** 日期键加 N 个日历日（日历运算，不受 DST/时区影响）。 */
const pad2 = (n: number) => String(n).padStart(2, '0');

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

/** 是否为课表内的上课日（0=周日 … 6=周六）。星期由**日历日**决定，与时区无关。 */
export function isCourseDay(baseDate: string | Date, dayIndex: number, courseWeekdays: number[], tz: string = getAppTimeZone()): boolean {
  const weekdays = courseWeekdays.length ? courseWeekdays : [1, 2, 3, 4, 5];
  const baseKey = dayKeyOf(parseDateOnly(baseDate, tz), tz);
  const dayKey = addDaysToDayKey(baseKey, Math.max(0, Math.trunc(dayIndex)));
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dayKey);
  if (!m) return false;
  return weekdays.includes(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay());
}

/**
 * 距"上一次学习"的自然日数（课表口径）：当前 dayIndex 与最近一个上课日 dayIndex 的差。
 * - `dayIndex<=0`（尚未推进）→ null：没有"上一次学习"。
 * - 往前找最近的**上课日**（含起点日 0，因为起点日也可能是上课日）；本次推进之前若没有任何
 *   上课日 → null。
 * 说明：虚拟会话逐日推进，实际学习发生在课表内的上课日；跨周末会自然得到 2~3 天。
 */
export function previousCourseDayGap(baseDate: string, dayIndex: number, courseWeekdays: number[], tz: string = getAppTimeZone()): number | null {
  const day = Math.max(0, Math.trunc(dayIndex));
  if (day <= 0) return null;
  for (let cursor = day - 1; cursor >= 0; cursor -= 1) {
    if (isCourseDay(baseDate, cursor, courseWeekdays, tz)) return day - cursor;
  }
  return null;
}

/**
 * 从 fromDayIndex 之后，收集 count 个"上课日"的 dayIndex（按课表跳过非上课日）。
 * 用于手动/自动推进：推进 N 个上课日，而不是 N 个自然日。
 */
export function collectCourseDayIndexes(
  baseDate: string | Date,
  fromDayIndex: number,
  courseWeekdays: number[],
  count: number,
  tz: string = getAppTimeZone(),
): number[] {
  const total = Math.max(0, Math.trunc(count));
  const result: number[] = [];
  let cursor = Math.max(0, Math.trunc(fromDayIndex));
  // 最多向后找 total*7 + 7 天，防止课表为空时死循环
  const hardLimit = cursor + total * 7 + 7;
  while (result.length < total && cursor < hardLimit) {
    cursor += 1;
    if (isCourseDay(baseDate, cursor, courseWeekdays, tz)) result.push(cursor);
  }
  return result;
}

export interface TemporalContext {
  simulatedNow: string;
  simulatedDay: string;
  dayIndex: number;
  timezone: string;
  /** 距上一次学习几天（可选；缺省不注入，由调用方补） */
  sinceLastSessionDays?: number | null;
}

export interface TemporalContextOverride {
  /**
   * 本次执行所在的模拟时刻（通常是**已推进那一天**的日窗口末端 `dayWindow.asOf`）。
   * 给出时以它的应用时区日作为「今天」，覆盖库内 clock 的 dayIndex/simulatedNow。
   */
  asOf?: Date | string | null;
}

/** 把外来 asOf 规整成合法 Date（非法/缺省 → null，调用方回落库内 clock）。 */
function coerceAsOf(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * 仅为「已开启日期模拟」的会话产出 temporalContext；否则返回 null（输入里省略该键 = 现网不变）。
 *
 * `override.asOf`（#172-5）用于修「模拟日注入旧值」：advance-day 的当天学习在
 * `runWithSimulatedClock(dayWindow.asOf)` 内执行，但模拟时钟是在运行块**之后**才
 * mergeSessionStageResults 落库的——只读库内 clock 会把「推进前」的 dayIndex 注入课堂。
 * 给出 override 时按 asOf 所在日重算 dayIndex/simulatedDay/sinceLastSessionDays。
 * 只允许**向前**（derived < clock.dayIndex 时保持库内值），不注入比库内进度更早的一天。
 */
export function temporalContextFromClock(
  clock: SimulationClockView | null | undefined,
  override?: TemporalContextOverride | null,
): TemporalContext | null {
  if (!clock || !clock.enabled) return null;
  const asOf = coerceAsOf(override?.asOf);
  if (asOf) {
    const baseStart = parseDayKeyStart(clock.baseDate, clock.timezone);
    const simulatedDay = dayKeyOf(asOf, clock.timezone);
    const dayIndex = Math.max(0, dayDiffInDays(baseStart, asOf, clock.timezone));
    if (simulatedDay && dayIndex >= clock.dayIndex) {
      const sinceLastSessionDays = previousCourseDayGap(clock.baseDate, dayIndex, clock.courseWeekdays, clock.timezone);
      return {
        simulatedNow: asOf.toISOString(),
        simulatedDay,
        dayIndex,
        timezone: clock.timezone,
        // 无"上一次学习"时**省略该键**（而不是给 null）：prompt 规则以"键缺失=不得提及时间跨度"为准
        ...(sinceLastSessionDays !== null ? { sinceLastSessionDays } : {}),
      };
    }
  }
  const window = resolveDayWindow(clock.baseDate, clock.dayIndex, clock.timezone);
  const sinceLastSessionDays = previousCourseDayGap(clock.baseDate, clock.dayIndex, clock.courseWeekdays, clock.timezone);
  return {
    simulatedNow: clock.simulatedNow,
    simulatedDay: window.simulatedDay,
    dayIndex: clock.dayIndex,
    timezone: clock.timezone,
    // 无"上一次学习"时**省略该键**（而不是给 null）：prompt 规则以"键缺失=不得提及时间跨度"为准
    ...(sinceLastSessionDays !== null ? { sinceLastSessionDays } : {}),
  };
}

/* ============ 黑盒轨边界（#172-5b：日期模拟与黑盒轨互斥） ============ */

/**
 * 黑盒轨（`blackbox-api`，见 virtual-lab/blackbox-runner）**从不绑定模拟钟**：
 * 它的轨迹 / 结算 / 证据时间戳一律取真实墙钟（`new Date()`），也不经
 * `runWithSimulatedClock` / `simulatedNowOr()`。
 *
 * 因此「黑盒会话 + 日期模拟」是**明确禁止**的组合：一旦开启，同一会话会出现两套时间口径
 * （模拟钟说「第 N 天」、黑盒证据却落在真实当天），既不可复盘也不可比较。
 * 入口（`PUT /sessions/:id/simulation-config`、`POST /sessions/:id/advance-day`）用
 * `assertDateSimulationAllowedForSession` 显式拒绝，并给出可读错误。
 *
 * 将来若确实要给黑盒轨加日期模拟，必须先在 blackbox-runner 的写入点接入
 * `simulatedNowOr()` 并由调用方绑钟——只把时钟写进 stageResults 是不够的。
 */
export const BLACKBOX_DATE_SIMULATION_MESSAGE =
  '黑盒轨（blackbox-api）不支持日期模拟：blackbox-runner 的时间戳一律写真实墙钟（new Date()），'
  + '开启模拟日会让同一会话出现「模拟日 / 真实日」两套口径。请改用 assisted 会话做日期模拟。';

export class DateSimulationTrackError extends Error {
  readonly code = 'SIM_DATE_BLACKBOX_UNSUPPORTED';
  readonly statusCode = 409;
  readonly retryable = false;

  constructor(message: string = BLACKBOX_DATE_SIMULATION_MESSAGE) {
    super(message);
    this.name = 'DateSimulationTrackError';
  }
}

/** 会话是否属于黑盒实验轨（`stageResults.experiment.mode === 'blackbox-api'`）。 */
export function isBlackboxExperimentSession(stageResults: unknown): boolean {
  return getVirtualSessionMode(stageResults) === 'blackbox-api';
}

/** 日期模拟入口护栏：黑盒会话一律拒绝（抛可读错误，路由层映射为 409）。 */
export function assertDateSimulationAllowedForSession(stageResults: unknown): void {
  if (isBlackboxExperimentSession(stageResults)) throw new DateSimulationTrackError();
}

/** 单日聚合（注入 deps，便于单测）。 */
export async function buildDayEntry(
  userId: string,
  baseDate: string,
  dayIndex: number,
  deps: SimulatedDayDeps = defaultDeps,
  now: Date = new Date(),
  tz: string = getAppTimeZone(),
): Promise<SimulatedDayEntry> {
  const win = resolveDayWindow(baseDate, dayIndex, tz);
  // 模拟时间线独立于真实时钟：asOf 取该模拟日的窗口末端，**不**与真实 now 取小。
  // 未来日（相对真实现在）同样正常构建——其日窗口内的任务/会话/证据天然为空，
  // 累计类指标按 asOf 口径读取（= 截至该模拟日的状态），不会把真实历史错记成该日产出。
  // 原「未来日直接返回空且不读」护栏已按产品要求移除（2026-10-07）。
  const asOf = win.asOf;
  const degraded: DegradationTelemetry[] = [];
  const degradeTo = <T>(dimension: string, fallback: T, mitigation: string) => (error: unknown): T => {
    degraded.push(recordDegradation({
      source: 'virtual-lab/simulated-day',
      faultCategory: 'DB_READ_FAILED',
      severity: 'P2_DEGRADED',
      impactedDimensions: [dimension],
      mitigationApplied: mitigation,
      rootCauseMessage: degradationCause(error),
    }));
    return fallback;
  };
  const [state, quota, dueTraces, retention, tasks, sessions, evidence] = await Promise.all([
    deps.getAggregatedState(userId, { asOf }).catch(degradeTo('dayLoad', null, 'return-null-day-load')),
    deps.getDailyQuota(userId, { now: asOf }).catch(degradeTo('reviewQuota', {
      date: win.simulatedDay, limitLoad: 0, usedLoad: 0, usedCount: 0, remainingLoad: 0, reservedKeys: [],
    } as ReviewDailyState, 'return-zero-quota')),
    deps.getDueTraces(userId, { now: asOf, limit: 50 }).catch(degradeTo('dueTraces', [], 'return-empty-due')),
    // 降级用的空数组要带上元素类型（字面量 [] 会推成 never[]，联合之后 filter 的参数就成了 never）
    deps.getRetentionSnapshot(userId, asOf).catch(degradeTo('retention', [] as Awaited<ReturnType<typeof deps.getRetentionSnapshot>>, 'return-empty-retention')),
    deps.findTasks({
      where: { userId, status: 'completed', completedAt: { gte: win.dayStart, lte: asOf } },
      select: { id: true, title: true, estimatedMinutes: true, cognitiveLoad: true, completedAt: true },
    }).catch(degradeTo('tasks', [], 'return-empty-tasks')),
    deps.findSessions({
      where: { userId, startTime: { gte: win.dayStart, lte: asOf } },
      select: { taskId: true, duration: true },
    }).catch(degradeTo('sessions', [], 'return-empty-sessions')),
    deps.findEvidence({
      where: { userId, evidenceType: ADJUSTMENT_EVIDENCE_TYPE, occurredAt: { gte: win.dayStart, lte: asOf } },
      select: { taskId: true, payload: true, occurredAt: true },
    }).catch(degradeTo('difficultyAdjustments', [], 'return-empty-adjustments')),
  ]);

  const minutesByTask = new Map<string, number>();
  for (const session of sessions) {
    const taskId = typeof session.taskId === 'string' ? session.taskId : '';
    const duration = Number(session.duration);
    if (!taskId || !Number.isFinite(duration)) continue;
    minutesByTask.set(taskId, (minutesByTask.get(taskId) || 0) + duration);
  }

  const metrics = state?.metrics
    ? { lss: state.metrics.lss, ktl: state.metrics.ktl, lf: state.metrics.lf, lsb: state.metrics.lsb }
    : null;

  // 信号判据改**相对量**（ACWR/form）——绝对 lf≥6 在 PMC 日负荷口径下失效（量随课量放大）。
  // 与 LearnerSnapshotService / TaskDifficultyAdjustmentService 同源（classifyLoad），不各写一套。
  const signals: string[] = [];
  if (metrics) {
    const verdict = classifyLoad({ ktl: metrics.ktl, lf: metrics.lf });
    if (verdict.fatigueRisk === 'high') signals.push('fatigue_high');
    if (verdict.imbalanced) signals.push('lsb_negative');
  }

  const adjustments: SimulatedDayAdjustment[] = [];
  for (const row of evidence) {
    const parsed = parseAdjustment(typeof row.payload === 'string' ? row.payload : row.payload ? JSON.stringify(row.payload) : null);
    if (!parsed) continue;
    adjustments.push({
      taskId: String(row.taskId || ''),
      baseline: parsed.baseline,
      adjusted: parsed.adjusted,
      direction: parsed.direction,
      reasons: parsed.reasons,
      applied: parsed.applied,
      at: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : String(row.occurredAt || ''),
    });
  }

  // 记忆：仅统计"该模拟日当天已存在"的痕迹（lastSeenAt <= asOf），避免未来痕迹倒灌
  const inWindowTraces = retention.filter((trace) => !trace.lastSeenAt || trace.lastSeenAt.getTime() <= asOf.getTime());
  const avgRetention = inWindowTraces.length > 0
    ? Math.round((inWindowTraces.reduce((sum, trace) => sum + trace.retention, 0) / inWindowTraces.length) * 1000) / 1000
    : null;

  return {
    dayIndex,
    simulatedDay: win.simulatedDay,
    asOf: asOf.toISOString(),
    dayLoad: state?.dayLoad ?? null,
    metrics,
    pacing: metrics ? derivePacing(metrics.lf, metrics.ktl) : null,
    perPath: (state?.perPath ?? []).map((entry) => ({
      pathId: entry.pathId,
      lss: entry.metrics.lss,
      ktl: entry.metrics.ktl,
      lf: entry.metrics.lf,
      lsb: entry.metrics.lsb,
    })),
    signals,
    tasks: tasks.map((task) => ({
      taskId: String(task.id || ''),
      title: String(task.title || ''),
      estimatedMinutes: Number.isFinite(Number(task.estimatedMinutes)) ? Number(task.estimatedMinutes) : null,
      actualMinutes: minutesByTask.get(String(task.id || '')) ?? null,
      cognitiveLoad: typeof task.cognitiveLoad === 'string' ? task.cognitiveLoad : null,
      completedAt: task.completedAt instanceof Date ? task.completedAt.toISOString() : (task.completedAt ? String(task.completedAt) : null),
    })),
    difficultyAdjustments: adjustments,
    reviewQuota: {
      limitLoad: quota.limitLoad,
      usedLoad: quota.usedLoad,
      remainingLoad: quota.remainingLoad,
      usedCount: quota.usedCount,
    },
    memory: {
      traceCount: inWindowTraces.length,
      dueCount: dueTraces.length,
      fragileCount: inWindowTraces.filter((trace) => trace.stability === 'fragile').length,
      stableCount: inWindowTraces.filter((trace) => trace.stability === 'stable').length,
      avgRetention,
    },
    ...(degraded.length ? { degraded } : {}),
  };
}

export async function buildDayTimeline(
  input: { userId: string; baseDate: string; fromDay?: number; toDay: number; maxDays?: number },
  deps: SimulatedDayDeps = defaultDeps,
  now: Date = new Date(),
  tz: string = getAppTimeZone(),
): Promise<DayTimeline> {
  const maxDays = Math.max(0, Math.trunc(input.maxDays ?? 365));
  const fromDay = Math.max(0, Math.trunc(input.fromDay ?? 0));
  const toDay = Math.min(maxDays, Math.max(fromDay, Math.trunc(input.toDay)));
  const days: SimulatedDayEntry[] = [];
  for (let dayIndex = fromDay; dayIndex <= toDay; dayIndex += 1) {
    days.push(await buildDayEntry(input.userId, input.baseDate, dayIndex, deps, now, tz));
  }
  return { baseDate: dayKeyOf(parseDateOnly(input.baseDate, tz), tz), fromDay, toDay, days };
}

/* ============ DB 绑定入口 ============ */

/** 纯函数：按课表把时钟推进 days 个"上课日"（返回 null = 已到上限/课表为空）。 */
export function planClockAdvance(
  clock: SimulationClockView,
  rawClock: Record<string, unknown> | null | undefined,
  days: number,
  now: Date = new Date(),
): { indexes: number[]; nextClock: Record<string, unknown> } | null {
  const want = Math.max(1, Math.trunc(days) || 1);
  const indexes = collectCourseDayIndexes(clock.baseDate, clock.dayIndex, clock.courseWeekdays, want, clock.timezone)
    // 上限只受模拟自身的天数约束（maxSimulatedDays），**不受真实时钟约束**：
    // 虚拟学习者的时间线独立于物理世界（可跨日推进以便观察/校准），
    // 原「未来日」护栏（dayStart > 真实 now 即拒绝）已按产品要求移除（2026-10-07）。
    .filter((index) => index <= clock.maxSimulatedDays);
  if (!indexes.length) return null;

  const rawHistory = rawClock?.history;
  const history: unknown[] = Array.isArray(rawHistory) ? [...rawHistory] : [];
  for (const index of indexes) {
    const win = resolveDayWindow(clock.baseDate, index, clock.timezone);
    history.push({
      dayIndex: index,
      simulatedDay: win.simulatedDay,
      advancedAt: now.toISOString(),
      plannedLessons: clock.lessonsPerDay,
    });
  }
  const lastIndex = indexes[indexes.length - 1];
  const lastWindow = resolveDayWindow(clock.baseDate, lastIndex, clock.timezone);
  return {
    indexes,
    nextClock: {
      ...(rawClock || {}),
      dayIndex: lastIndex,
      simulatedNow: lastWindow.asOf.toISOString(),
      advancedTimes: (Number(rawClock?.advancedTimes) || 0) + indexes.length,
      history: history.slice(-200),
    },
  };
}

/**
 * 诊断 planClockAdvance 返回 null 的具体原因,给路由层产出精确报错。
 * 三种失败:empty_schedule(课表排不出上课日)/ day_limit(超上限)/ future_day(下一上课日未到,
 * P0 护栏禁止越过真实现在)。之前三者混成一句"已达上限或课表为空",误导排障。
 */
export function explainPlanFailure(
  clock: SimulationClockView,
  days: number,
  _now: Date = new Date(),
): { reason: 'empty_schedule' | 'day_limit' | 'future_day' | 'none'; message: string; nextCourseDay?: string } {
  const want = Math.max(1, Math.trunc(days) || 1);
  const candidates = collectCourseDayIndexes(clock.baseDate, clock.dayIndex, clock.courseWeekdays, want, clock.timezone);
  if (!candidates.length) {
    return {
      reason: 'empty_schedule',
      message: `课表为空:courseWeekdays=[${(clock.courseWeekdays || []).join(',')}] 在下一个自然周内排不出任何上课日`,
    };
  }
  const withinCap = candidates.filter((index) => index <= clock.maxSimulatedDays);
  if (!withinCap.length) {
    return {
      reason: 'day_limit',
      message: `已达模拟天数上限(${clock.maxSimulatedDays}),下一个上课日是第 ${candidates[0]} 天`,
    };
  }
  const next = resolveDayWindow(clock.baseDate, withinCap[0], clock.timezone);
  // 时间线独立于真实时钟：候选日是否"已按真实时间开始"不再影响可推进性，
  // 原 future_day 失败因已移除（2026-10-07，虚拟学习者可跨日推进）。此分支恒为 none。
  return {
    reason: 'none',
    nextCourseDay: next.simulatedDay,
    message: `未发现可解释的失败:下一个上课日(${next.simulatedDay})按当前口径应可推进`,
  };
}

/**
 * 评审结论是否**真正进入了 Learn**（teaching/learn 阶段）。
 *
 * `resolvePathReview({startLearning:true})` 在 `decision=modify` 且重规划成功时返回
 * `success:true` 但 `currentStage` 仍为 `path`——此时当天并没有上课。调用方（推进并上课）
 * 必须据此判定"这一天是否真的用掉了"，否则会 advance 成功却"烧掉"一个模拟日。
 */
export function resolutionEnteredLearn(
  resolution: { success?: boolean; currentStage?: string | null } | null | undefined,
): boolean {
  if (!resolution?.success) return false;
  const stage = String(resolution.currentStage ?? '');
  return stage === 'teaching' || stage === 'learn';
}

/**
 * 「推进并上课」当天成果汇总：**只有至少一节课成功**才算这天被真正用掉。
 *
 * 反例（实测）：会话已 failed/停止时 `executeAutoLearning` 立即返回失败，旧实现仍
 * `started:true, chunks:1` → 时钟照推、当天没有任何教学产物（白烧一个模拟日）。
 */
/**
 * 是否推进模拟时钟（跑数观察 #4）。
 *
 * 规则：`runTasks=false`（纯记账）→ 推进；`runTasks=true` → **只有当天确实上了课（started=true）才推进**。
 * 未推进时该模拟日不被消耗，调用方可重试同一天。
 *
 * 关键：不再"先推进再回滚"——回滚只回滚得了 `simulationClock` 一个字段，回滚不了当天已写入的
 * 课堂/记忆/难度锚点，会造成"日期被回滚、数据却留着"的口径分裂。
 */
export function shouldAdvanceSimulationClock(input: {
  runTasks: boolean;
  learning?: { started?: boolean } | null;
}): boolean {
  if (!input.runTasks) return true;
  return input.learning?.started === true;
}

/** 自动推进的真实时间节流判定（仅**自动**路径调用；手动 advance-day 跨日推进不受此限）：
 * 计划的最末模拟日是否已按真实时间开始。planClockAdvance 解除真实时钟约束后，
 * 自动路径靠它保留「每真实日最多推进一个模拟日」的节拍。 */
export function isAutoAdvancePaced(clock: SimulationClockView, indexes: number[], now: Date): boolean {
  const last = indexes[indexes.length - 1];
  if (last === undefined) return false;
  return resolveDayWindow(clock.baseDate, last, clock.timezone).dayStart.getTime() <= now.getTime();
}

export function summarizeDayLearning(
  attempts: Array<{ success?: boolean; error?: string | null } | null | undefined>,
): { started: boolean; chunks: number; error?: string } {
  const list = Array.isArray(attempts) ? attempts : [];
  const chunks = list.filter((item) => item?.success === true).length;
  if (chunks > 0) return { started: true, chunks };
  const reason = list.find((item) => item?.error)?.error || null;
  return { started: false, chunks: 0, error: reason || '当天未能完成任何一节课（未推进模拟日）' };
}

class SimulatedDayService {
  /** 会话模拟时钟（默认关；未配置时以会话创建日为 baseDate、dayIndex=0）。 */
  async getSimulationClock(sessionId: string): Promise<SimulationClockView | null> {
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      select: {
        id: true, userId: true, status: true, currentStage: true,
        stageResults: true, createdAt: true, virtualProfileId: true,
      },
    });
    if (!session) return null;
    const [settings, profile] = await Promise.all([
      getVirtualLabSettings().catch(() => ({ ...DEFAULT_VIRTUAL_LAB_SETTINGS })),
      prisma.virtual_learner_profiles.findUnique({
        where: { id: session.virtualProfileId },
        select: { profile: true },
      }).catch(() => null),
    ]);
    const stageResults = safeJsonParse<Record<string, unknown>>(session.stageResults, {});
    const profileData = safeJsonParse<Record<string, unknown>>(profile?.profile, {});
    return resolveSimulationClock({
      stageResultsClock: (stageResults?.simulationClock ?? null) as SimulationClockInput['stageResultsClock'],
      profileClock: (profileData?.simulationClock ?? null) as SimulationClockInput['profileClock'],
      settings: settings.dateSimulation,
      sessionCreatedAt: session.createdAt,
      sessionStatus: session.status,
      currentStage: session.currentStage,
    });
  }

  /**
   * 从"已加载的会话"派生 temporalContext（免二次查询；供虚拟学习者技能注入"第几天/已过几天"）。
   * 仅当日期模拟开启且被显式启用时返回；否则 null（技能输入里省略该键 = 现网不变）。
   *
   * `override.asOf` 显式给出"本次执行所在的模拟时刻"；缺省时取当前模拟钟上下文
   * （`runWithSimulatedClock` 绑定的 asOf，见 modules/virtual-lab/services/simulation-clock-context）。
   *
   * 为什么必须取运行时模拟钟（#172-5）：`advance-day` 的当天学习先跑、模拟时钟后落库，
   * 只读 `session.stageResults` 会注入**推进前**的 dayIndex（当天课堂被告知"昨天"）。
   * 绑定 asOf 的调用点（advance-day runTasks / autopilot / assisted 各入口）本就以该时刻
   * 作为写侧"now"，这里让读侧同钟；未绑定上下文时行为与之前完全一致。
   */
  async getTemporalContext(
    session: {
      stageResults: string | null;
      createdAt: Date;
      virtual_learner_profiles?: { profile?: string | null } | null;
    },
    override?: TemporalContextOverride | null,
  ): Promise<TemporalContext | null> {
    const settings = await getVirtualLabSettings().catch(() => ({ ...DEFAULT_VIRTUAL_LAB_SETTINGS }));
    const stageResults = safeJsonParse<Record<string, unknown>>(session.stageResults, {});
    const profileData = safeJsonParse<Record<string, unknown>>(session.virtual_learner_profiles?.profile, {});
    const clock = resolveSimulationClock({
      stageResultsClock: (stageResults?.simulationClock ?? null) as SimulationClockInput['stageResultsClock'],
      profileClock: (profileData?.simulationClock ?? null) as SimulationClockInput['profileClock'],
      settings: settings.dateSimulation,
      sessionCreatedAt: session.createdAt,
    });
    // 显式 override 优先；否则用当前执行块绑定的模拟钟（advance-day runTasks 绑的是"当天"）
    const asOf = override?.asOf ?? getSimulatedAsOf();
    return temporalContextFromClock(clock, asOf ? { asOf } : null);
  }

  /** 会话按天时间线（只读）。baseDate 缺省取时钟；范围用设置护栏夹紧。 */
  async getDayTimeline(input: {
    sessionId: string;
    baseDate?: string;
    fromDay?: number;
    toDay?: number;
  }): Promise<DayTimeline | null> {
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: input.sessionId },
      select: { id: true, userId: true, createdAt: true },
    });
    if (!session) return null;
    const clock = await this.getSimulationClock(input.sessionId);
    const baseDate = input.baseDate || clock?.baseDate || toDateOnly(session.createdAt, clock?.timezone);
    const maxDays = clock?.maxSimulatedDays ?? DEFAULT_VIRTUAL_LAB_SETTINGS.dateSimulation.maxSimulatedDays;
    const fromDay = input.fromDay ?? 0;
    const toDay = input.toDay ?? Math.min(maxDays, Math.max(fromDay, clock?.dayIndex ?? 0));
    return buildDayTimeline({ userId: session.userId, baseDate, fromDay, toDay, maxDays }, undefined, undefined, clock?.timezone);
  }
}

export const simulatedDayService = new SimulatedDayService();
export default simulatedDayService;
