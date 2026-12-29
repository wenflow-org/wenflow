/**
 * MCP 工具引用解析（D5-05 的单一实现，Gateway 与 mcp-tool Skill 共用）。
 *
 * 两种写法：
 * - 显式前缀 `mcp:<serverId>:<toolName>`（推荐）：与扁平工具 id 命名空间隔离，不会被同名 http 工具遮蔽；
 * - 兼容旧写法 `<serverId>:<toolName>`：serverId 取首个冒号前（MCP server id 已在管理端禁止含冒号）。
 * toolName 允许保留其后的冒号。
 */

export const MCP_TOOL_REF_SEPARATOR = ':';
/** 显式 MCP 引用前缀 */
export const MCP_TOOL_REF_PREFIX = 'mcp:';

export interface ParsedMcpToolRef {
  serverId: string;
  toolName: string;
}

export function parseMcpToolRef(toolId: string): ParsedMcpToolRef | null {
  const raw = String(toolId ?? '').trim();
  const body = raw.startsWith(MCP_TOOL_REF_PREFIX) ? raw.slice(MCP_TOOL_REF_PREFIX.length) : raw;
  const index = body.indexOf(MCP_TOOL_REF_SEPARATOR);
  if (index <= 0 || index === body.length - 1) return null;
  return { serverId: body.slice(0, index), toolName: body.slice(index + 1) };
}

/** 是否带显式 `mcp:` 引用前缀 */
export function isPrefixedMcpToolRef(toolId: string): boolean {
  return String(toolId ?? '').trim().startsWith(MCP_TOOL_REF_PREFIX);
}
