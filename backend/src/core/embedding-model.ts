/**
 * 向量化默认模型与当前运行时模型 id（跨域共享纯原语）。
 *
 * 2026-12-29 结构治理：从 `services/embedding/providers/index.ts` 下沉到 `core/embedding-model.ts`，
 * 消除 `topic-pack -> embedding` 与 `materials -> embedding` 仅因读取模型 id 产生的域耦合。
 * `services/embedding/infra-config.service.ts` 在每一次 `runtimeCache` 变更时同步调用
 * `setRuntimeEmbeddingModelId`，确保数据库配置与环境变量口径完全同源。
 */
export const DEFAULT_EMBEDDING_MODEL = 'BAAI/bge-m3';

let runtimeEmbeddingModel: string | null = null;

/** 同步进程内已水合的 embedding 模型 id；传 null/空串时清空并回落环境变量/默认值。 */
export function setRuntimeEmbeddingModelId(model: string | null | undefined): void {
  const normalized = String(model ?? '').trim();
  runtimeEmbeddingModel = normalized || null;
}

/**
 * 解析当前主 provider 的向量模型 id。
 * 优先级：运行时快照（platform_settings.infraModels）→ EMBEDDING_MODEL 环境变量 → DEFAULT_EMBEDDING_MODEL。
 */
export function resolveEmbeddingModelId(env: NodeJS.ProcessEnv = process.env): string {
  return runtimeEmbeddingModel || (env.EMBEDDING_MODEL || '').trim() || DEFAULT_EMBEDDING_MODEL;
}
