/**
 * 兼容入口：实现已下沉 `src/core/agent-manifest`（共享常量 + 纯查找函数；
 * 消除 field-dispatcher / field-routing ↔ agents 反向依赖）。
 */
export * from '../../core/agent-manifest';
