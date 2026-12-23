/**
 * 用户名规则单一事实源（个人资料更新与注册契约 auth.schema.js 对齐）。
 *
 * 规则：
 * - 先 trim 首尾空白，纯空白视为空；
 * - 长度 2–64 个字符（与注册 registerRequestSchema 的 .min(2).max(64) 一致）。
 *   个人资料更新此前用 min(1)，会放行单字符用户名（如 a），与注册口径矛盾；
 * - 仅允许 Unicode 字母、数字、下划线和连字符（禁止空格、控制字符与 HTML 注入面）。
 */
export const USERNAME_MIN_LENGTH = 2;
export const USERNAME_MAX_LENGTH = 64;
export const USERNAME_PATTERN = /^[\p{L}\p{N}_-]+$/u;

/** 返回用户可读的首条错误；通过校验返回 null。调用方负责先确保入参是字符串。 */
export function validateUsername(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return '用户名不能为空';
  if (trimmed.length < USERNAME_MIN_LENGTH) return '用户名至少 2 位';
  if (trimmed.length > USERNAME_MAX_LENGTH) return '用户名最长 64 位';
  if (!USERNAME_PATTERN.test(trimmed)) return '用户名仅支持字母、数字、下划线和连字符';
  return null;
}
