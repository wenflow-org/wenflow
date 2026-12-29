/**
 * MCP 工具执行错误码到 HTTP 状态与默认文案的映射（路由与 Skill 共享契约）。
 *
 * 2026-12-29 结构治理：从 `skills/mcp-tool/index.ts` 下沉到 `core/mcp/mcp-error-map.ts`，
 * 消除 `routes/user-mcp.ts -> skills/mcp-tool` 的路由直引 Skill 耦合。
 * `skills/mcp-tool/index.ts` 保留 re-export 兼容既有调用方与单测。
 */
export const MCP_EXECUTION_ERROR_MAP: Record<string, { status: number; message: string }> = {
  MCP_TOOL_ID_REQUIRED: { status: 400, message: 'MCP toolId 不能为空' },
  MCP_TOOL_PARAMS_INVALID: { status: 400, message: 'MCP params 必须是对象' },
  MCP_TOOL_NOT_FOUND: { status: 404, message: 'MCP 工具不存在' },
  MCP_TOOL_DISABLED: { status: 403, message: 'MCP 工具已禁用' },
  MCP_USER_LOCAL_TOOL_FORBIDDEN: { status: 403, message: '用户 MCP 配置不允许声明服务器本地工具' },
  MCP_LOCAL_TOOL_RETIRED: { status: 403, message: '本机 MCP 文件读取通道已下线' },
  MCP_TOOL_ENDPOINT_FORBIDDEN: { status: 403, message: 'MCP 工具地址不允许访问' },
  MCP_TOOL_CONFIG_INVALID: { status: 400, message: 'MCP 工具配置无效' },
  MCP_UPSTREAM_HTTP_ERROR: { status: 502, message: 'MCP 上游工具返回错误' },
  MCP_UPSTREAM_UNAVAILABLE: { status: 502, message: 'MCP 上游工具暂时不可用' },
  MCP_UPSTREAM_TIMEOUT: { status: 504, message: 'MCP 上游工具响应超时' },
  // 真 MCP server（transport='mcp'）
  MCP_SERVER_NOT_FOUND: { status: 404, message: 'MCP server 不存在或未启用' },
  MCP_SERVER_TRANSPORT_MISMATCH: { status: 400, message: '该配置不是 MCP server' },
  MCP_TOOL_NAME_REQUIRED: { status: 400, message: '调用 MCP server 需指定工具名（形如 serverId:toolName）' },
  MCP_UPSTREAM_TOOL_ERROR: { status: 502, message: 'MCP 工具返回错误' },
  MCP_JSONRPC_ERROR: { status: 502, message: 'MCP 协议错误' },
  MCP_TRANSPORT_ERROR: { status: 502, message: 'MCP 传输失败' },
  MCP_UNAUTHORIZED: { status: 502, message: 'MCP server 鉴权失败' },
  MCP_EMPTY_RESPONSE: { status: 502, message: 'MCP server 返回空响应' },
  MCP_ENDPOINT_REQUIRED: { status: 400, message: 'MCP endpoint 不能为空' },
  // D5-07：传输/鉴权扩展类型
  MCP_TRANSPORT_UNSUPPORTED: { status: 400, message: 'MCP 传输类型暂不支持' },
  MCP_AUTH_UNSUPPORTED: { status: 400, message: 'MCP OAuth 鉴权暂未实现' },
  MCP_AUTH_HEADER_INVALID: { status: 400, message: 'MCP 自定义鉴权 header 名无效' },
};
