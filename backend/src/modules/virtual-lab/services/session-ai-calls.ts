/**
 * 兼容转发：共享实现已迁至中性层 `core/session-ai-calls`（虚拟会话与专题验课共用）。
 * 此处仅保留旧路径 re-export，避免 services 层反向引用 modules。
 */
export * from '../../../core/session-ai-calls'
