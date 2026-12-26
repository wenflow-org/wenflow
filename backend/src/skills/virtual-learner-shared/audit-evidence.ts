/**
 * 模型引用路径的规范化：root 传的是「已定位到的那一行」（如 publicTrace[3] 这一条），
 * 但模型常照公开示例把来源与下标也写进 path（`publicTrace[3].observation...`、
 * `story.disclosurePlan`）。去掉这两段前缀后再解析，既避免把 "3" 当成根对象的键，
 * 也让落库路径统一成 `observation...` 口径（逐维证据门按此前缀判阶段）。
 */
export function normalizeAuditEvidencePath(source: string, path: string): string {
  const trimmed = path.trim();
  return trimmed.replace(new RegExp(`^${source}(?:\\[\\d+\\]|\\.\\d+)?\\.`), '');
}

/**
 * 当模型把下标写进 path（如 `publicTrace[2].observation...`）却忘了填 `index` 字段时，
 * 提取出内嵌零基下标以减少不必要的校验重试；仍须满足边界校验。
 */
export function extractIndexedSourceFromPath(source: string, path: string): number | null {
  const match = path.trim().match(new RegExp(`^${source}(?:\\[(\\d+)\\]|\\.(\\d+))\\.`));
  if (!match) return null;
  const raw = match[1] ?? match[2];
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

/** Resolve a citation against the exact payload supplied to the evaluator. */
export function hasAuditEvidenceValue(source: string, root: unknown, path: string): boolean {
  const parts = normalizeAuditEvidencePath(source, path).replace(/\[(\d+)\]/g, '.$1').split('.');
  let value = root;
  for (const key of parts) {
    if (!key || !value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) return false;
    value = (value as Record<string, unknown>)[key];
  }
  if (typeof value === 'string') return !!value.trim();
  // 空数组 [] 是输入中真实存在的有效事实（如 remainingBlockers=[]、availableActions=[]），不得误杀。
  if (Array.isArray(value)) return true;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

/** 供重试反馈诊断：列举对象可用顶层键，避免模型盲猜不存在的字段名。 */
export function describeAvailableKeys(root: unknown, maxKeys = 10): string {
  if (!root || typeof root !== 'object' || Array.isArray(root)) return '';
  const keys = Object.keys(root as Record<string, unknown>).slice(0, maxKeys);
  return keys.length ? keys.join(', ') : '';
}
