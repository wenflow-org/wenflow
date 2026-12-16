/**
 * 兼容入口：纯词表实现已下沉 `src/core/yaml-vocabulary`（消除
 * field-routing ↔ prompt-lab 双向域依赖）。既有 import 路径保持可用。
 */
export * from '../../core/yaml-vocabulary';
