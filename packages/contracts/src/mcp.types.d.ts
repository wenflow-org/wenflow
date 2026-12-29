/**
 * 平台 MCP 工具管理共享 DTO（类型层，运行时零依赖）。
 *
 * 后端真源：
 * - backend/src/routes/admin/mcp.ts（GET/POST/PUT/DELETE /admin/mcp/tools；POST /admin/mcp/tools/:id/test）
 * - backend/src/core/mcp/McpTransportTypes.ts、McpAuth.ts（传输与鉴权语义）
 *
 * 与 frontend/src/api/admin/ops.ts（adminMcpApi）及
 * frontend/src/views/admin/McpServersSection.vue 的消费字段同构。
 * 注意：响应不回显 apiKey 与 OAuth 密钥，仅返回 hasApiKey / hasClientSecret 等布尔标记。
 */

/** 顶层传输：http=普通 HTTP 工具；mcp=MCP Server */
export type McpToolTransport = 'http' | 'mcp';

/** MCP 线协议（仅 transport=mcp 时有效；stdio 需要 config.command，其余需要合法 endpoint） */
export type McpWireTransport = 'streamable-http' | 'sse' | 'stdio';

/** 鉴权方式（仅 transport=mcp 时有效；stdio 运行时忽略鉴权） */
export type McpAuthType = 'bearer' | 'header' | 'none' | 'oauth';

/** GET /admin/mcp 返回的运行时配置（env 只回显键名 envKeys，不回显值） */
export interface McpToolRuntimeConfig {
  timeout?: number;
  toolsTtlMs?: number;
  mcpTransport?: McpWireTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  envKeys?: string[];
}

/**
 * 写入 config 的补丁语义（POST/PUT）：
 * - 字段省略 = 保留原值（create 不写）；
 * - 字段为 null = 清空；
 * - env 为键值均为字符串的对象时整体替换；env 省略 = 保留已保存的 env。
 */
export interface McpToolRuntimeConfigInput {
  timeout?: number | null;
  toolsTtlMs?: number | null;
  mcpTransport?: McpWireTransport | null;
  command?: string | null;
  args?: string[] | null;
  cwd?: string | null;
  env?: Record<string, string> | null;
}

/** GET 返回的鉴权配置（OAuth 密钥不回显，仅 has* 标记） */
export interface McpToolAuthConfig {
  type: McpAuthType;
  headerName?: string;
  tokenUrl?: string;
  clientId?: string;
  scope?: string;
  audience?: string;
  refreshSkewSeconds?: number;
  hasClientSecret?: boolean;
  hasRefreshToken?: boolean;
  hasAccessToken?: boolean;
}

/**
 * 写入 auth 的载荷：
 * - type 为 bearer/header/none/oauth；
 * - header 用 headerName（缺省 X-API-Key）；
 * - oauth 必填 tokenUrl/clientId，且 clientSecret/refreshToken/accessToken 至少一个可用；
 * - 编辑时 OAuth 密钥省略 = 保留，空串 = 清空；refreshSkewSeconds 为 null = 清空。
 */
export interface McpToolAuthInput {
  type: McpAuthType;
  headerName?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  accessToken?: string;
  scope?: string;
  audience?: string;
  refreshSkewSeconds?: number | null;
}

/** 管理台表单共用的写入字段（创建/更新载荷核心） */
export interface McpToolWritePayload {
  name: string;
  type?: string;
  transport: McpToolTransport;
  /** stdio 时可为空字符串 */
  endpoint: string;
  description?: string;
  enabled?: boolean;
  userAccessible?: boolean;
  /** 工具级白名单；空数组 = fail-closed，不向用户暴露任何工具 */
  allowedTools?: string[];
  config?: McpToolRuntimeConfigInput;
  auth?: McpToolAuthInput | null;
  /** 非空 = 设置；空串 = 清空（更新语义） */
  apiKey?: string;
}

/** 平台 MCP 工具（GET /admin/mcp tools[] / 创建与更新响应） */
export interface McpToolItem {
  id: string;
  name: string;
  description?: string;
  type?: string;
  transport: McpToolTransport;
  /** stdio 时可为空字符串 */
  endpoint: string;
  enabled: boolean;
  userAccessible: boolean;
  /** 工具级白名单；空数组 = fail-closed，不向用户暴露任何工具 */
  allowedTools: string[];
  config?: McpToolRuntimeConfig;
  auth?: McpToolAuthConfig;
  /** 响应不回显 apiKey，仅标记是否已配置 */
  hasApiKey: boolean;
}

/** 创建（POST /admin/mcp/tools）载荷；id 仅创建时提交 */
export interface McpToolCreateRequest extends McpToolWritePayload {
  id: string;
}

/**
 * 更新（PUT /admin/mcp/tools/:id）载荷；字段均可选：
 * - apiKey 非空 = 设置，'' = 清空，省略 = 保留（改 endpoint 且未给新 key 时后端也会清空）；
 * - allowedTools [] = 清空，省略 = 保留；
 * - config/auth 字段语义见 McpToolRuntimeConfigInput / McpToolAuthInput；
 * - auth: null = 清空鉴权；transport 切到 http 时后端自动清空 auth。
 */
export type McpToolUpdateRequest = Partial<McpToolWritePayload>;

/** 连通性测试 data（POST /admin/mcp/tools/:id/test；失败也返回 HTTP 200） */
export interface McpToolTestData {
  ok: boolean;
  latencyMs?: number;
  /** ok=true 时返回：MCP 为发现工具预览，HTTP 为调用结果预览 */
  preview?: string;
  /** ok=false 时返回 */
  error?: string;
}

export interface McpToolTestResponse {
  success: boolean;
  data: McpToolTestData;
}

/** 发现的 MCP 工具（GET /admin/mcp/tools/:id/mcp-tools） */
export interface McpDiscoveredTool {
  name: string;
  description?: string;
}

export interface McpToolListData {
  tools: McpToolItem[];
  providers?: unknown[];
  toolStatus?: unknown[];
}

export interface McpToolListResponse {
  success: boolean;
  data: McpToolListData;
}

export interface McpToolMutationResponse {
  success: boolean;
  data: McpToolItem;
}

export interface McpDiscoveredToolsResponse {
  success: boolean;
  data: { tools: McpDiscoveredTool[] };
}
