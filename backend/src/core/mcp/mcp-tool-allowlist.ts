/**
 * MCP 工具级授权白名单（D5-01）。
 *
 * 平台 MCP server 的 `userAccessible` 只决定「这个 server 是否开放给普通用户」；
 * 普通用户实际能调用哪些工具必须由 `allowedTools` 逐个列出。
 * 未配置（undefined / 空数组）视为未授权任何工具（fail-closed），
 * 避免「开放 server 即暴露其全部工具（含写/删操作）」。
 *
 * 管理员/系统等特权调用方不经此判定（管理端工具发现与连通性测试仍需可用）。
 */
export function isMcpToolAllowed(
  server: { allowedTools?: unknown } | null | undefined,
  toolName: unknown
): boolean {
  const target = typeof toolName === 'string' ? toolName.trim() : '';
  if (!target) return false;
  const raw = server?.allowedTools;
  if (!Array.isArray(raw) || raw.length === 0) return false;
  return raw.some((name) => typeof name === 'string' && name.trim() === target);
}
