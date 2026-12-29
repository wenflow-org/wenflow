/**
 * 兼容 re-export：实现已下沉到 `core/concept-key.ts`（2026-12-29 结构治理）。
 * 跨域调用方请直接从 `core/concept-key` 引入，避免 `-> memory` 域耦合。
 */
export { isPlaceholderConceptKey, normalizeConceptKey } from '../../core/concept-key';
