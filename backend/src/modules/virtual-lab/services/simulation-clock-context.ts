/**
 * 模拟时钟上下文（虚拟学习者 · 日期模拟）— core/clock 兼容层
 *
 * 2026-12-16 结构治理：实现已整体收口到 `core/clock`（业务 services 直接 import core/clock，
 * 不再反向依赖 modules/virtual-lab）；本文件仅保留旧路径 re-export，供既有模块/测试兼容。
 *
 * 契约：doc/virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md §四（asOf 注入）。
 */
export {
  runWithSimulatedClock,
  getSimulatedAsOf,
  simulatedNowOr,
  isSimulatedClockActive,
  type SimulatedClockStore,
} from '../../../core/clock';
