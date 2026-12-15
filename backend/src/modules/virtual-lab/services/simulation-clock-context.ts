/**
 * 模拟时钟上下文（虚拟学习者 · 日期模拟）— core/clock 兼容层
 *
 * 目的：让"推进到第 N 天"时真实跑一遍学习链，而**写入的业务时间戳落在模拟日**。
 * 机制自 Phase 4.2 起下沉到 `core/clock`（AsyncLocalStorage<Clock>）；本模块保留原有导出，
 * 供既有调用点/测试继续使用：
 * - `runWithSimulatedClock(asOf, fn)` 注入一个固定时钟（每次 `now()` 返回 asOf 的拷贝）；
 * - `simulatedNowOr(fallback)` 等价 `getClock()?.now() ?? fallback`（无上下文时正是 `new Date()`，
 *   现网行为零变化）；
 * - `getSimulatedAsOf()` / `isSimulatedClockActive()` 基于当前注入的 Clock。
 *
 * 只在 `POST /sessions/:id/advance-day` 的 `runTasks` 分支等模拟链路内启用。
 * 契约：doc/virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md §四（asOf 注入）。
 */
import { getClock, runWithClock, type Clock } from '../../../core/clock';

export interface SimulatedClockStore {
  asOf: Date;
}

/** 固定时钟：每次 `now()` 都返回 asOf 的拷贝，调用方原地修改不会污染共享时刻。 */
function fixedClock(asOf: Date): Clock {
  return {
    now: () => new Date(asOf.getTime()),
  };
}

/** 在"模拟当前时刻"下执行（仅本调用链可见；不影响真实用户）。 */
export function runWithSimulatedClock<T>(asOf: Date, fn: () => T): T {
  return runWithClock(fixedClock(asOf), fn);
}

/** 取当前模拟时刻；不在模拟上下文内返回 null。 */
export function getSimulatedAsOf(): Date | null {
  const clock = getClock();
  return clock ? new Date(clock.now().getTime()) : null;
}

/** 写入/读取统一入口：优先模拟时刻，否则 fallback（默认真墙钟，行为不变）。 */
export function simulatedNowOr(fallback: Date = new Date()): Date {
  const clock = getClock();
  return clock ? new Date(clock.now().getTime()) : fallback;
}

export function isSimulatedClockActive(): boolean {
  return getClock() !== null;
}
