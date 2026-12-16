/**
 * 兼容层：仿真 Agent 定义已下沉 `core/simulation.definition`（2026-12-16 结构治理）。
 * 既有模块/测试仍可从本路径引用；services 侧应直接引用 core。
 */
export * from '../../../core/simulation.definition';
