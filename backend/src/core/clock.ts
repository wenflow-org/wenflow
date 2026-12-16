/**
 * 可注入时钟（Phase 4.2）
 *
 * 目的：把「业务当前时间」从散落的 `new Date()` / `simulatedNowOr()` 收敛到一个抽象，
 * 让生产链路默认走真墙钟，虚拟学习者模拟日链路通过 `runWithClock` 注入固定时钟，
 * 调用方无需感知模拟钟上下文。
 *
 * 语义：
 * - 未注入 Clock → SystemClock（`new Date()`），现网行为零变化；
 * - `runWithClock(clock, fn)` 只在当前异步调用链（AsyncLocalStorage）内生效，
 *   退出后自动恢复外层/真实时钟；并发链路互相隔离。
 * - `now()` 返回**新 Date**（按毫秒复制），调用方 `setHours/setDate` 等原地修改
 *   不会污染注入时钟的共享时刻。
 *
 * 虚拟学习者兼容层见 `modules/virtual-lab/services/simulation-clock-context.ts`（仅转出本文件）。
 * 2026-12-16 结构治理：模拟钟 helper（runWithSimulatedClock / getSimulatedAsOf / simulatedNowOr）
 * 一并收口到 core/clock，业务 services 不再反向依赖 modules/virtual-lab。
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** 业务时钟契约：每次 `now()` 返回一个 Date（可共享，`now()` 会复制）。 */
export interface Clock {
  now(): Date;
}

/** 真墙钟：默认实现，等价于 `new Date()`。 */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

const systemClock: Clock = new SystemClock();
const storage = new AsyncLocalStorage<Clock>();

/**
 * 在指定时钟下执行 `fn`。
 * - 支持嵌套：内层覆盖外层，退出内层后恢复外层；
 * - 支持 async：上下文随 Promise/await 传播；
 * - 并发隔离：不同调用链各自持有自己的 Clock。
 */
export function runWithClock<T>(clock: Clock, fn: () => T): T {
  return storage.run(clock, fn);
}

/** 取当前调用链注入的时钟；未注入返回 null。 */
export function getClock(): Clock | null {
  return storage.getStore() ?? null;
}

/**
 * 统一取「当前业务时间」：有注入 Clock 用其 `now()`，否则用系统时钟。
 * 始终返回新 Date，避免调用方原地修改污染共享时刻。
 */
export function now(): Date {
  const clock = storage.getStore() ?? systemClock;
  return new Date(clock.now().getTime());
}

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
