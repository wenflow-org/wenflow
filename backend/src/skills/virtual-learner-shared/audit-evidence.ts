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

/** Resolve a citation against the exact payload supplied to the evaluator. */
export function hasAuditEvidenceValue(source: string, root: unknown, path: string): boolean {
  const parts = normalizeAuditEvidencePath(source, path).replace(/\[(\d+)\]/g, '.$1').split('.');
  let value = root;
  for (const key of parts) {
    if (!key || !value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) return false;
    value = (value as Record<string, unknown>)[key];
  }
  if (typeof value === 'string') return !!value.trim();
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}
