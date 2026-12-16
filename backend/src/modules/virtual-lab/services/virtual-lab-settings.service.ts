/**
 * 虚拟学习者专属运行设置 — core/virtual-lab-settings 兼容层
 *
 * 2026-12-16 结构治理：实现已下沉到 `core/virtual-lab-settings`（services 可直接引用，
 * 不再反向依赖 modules/virtual-lab）；本文件仅保留旧路径 re-export，供既有模块/测试兼容。
 */
export * from '../../../core/virtual-lab-settings';
