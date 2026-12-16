/**
 * 兼容层：实现已下沉 `core/simulation-clock-resolver`（2026-12-16 结构治理）。
 * 既有模块/测试仍可从本路径引用；services 侧应直接引用 core。
 */
export * from '../../../core/simulation-clock-resolver';
