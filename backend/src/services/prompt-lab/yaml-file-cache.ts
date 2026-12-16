/**
 * 兼容入口：实现已下沉 `src/core/yaml-file-cache`（消除
 * field-routing ↔ prompt-lab 双向域依赖）。共享同一份 core 缓存实例。
 */
export * from '../../core/yaml-file-cache';
