import {
  mcpGateway,
  type IMcpToolConfig,
} from '../../core/mcp/McpGateway';
import { parseMcpToolRef, isPrefixedMcpToolRef } from '../../core/mcp/mcp-tool-ref';
import { isMcpToolAllowed } from '../../core/mcp/mcp-tool-allowlist';
import { getRequestContext } from '../../gateway/api-gateway/context';
import { getUserMcpRuntimeConfig, isLocalMcpTool } from '../../services/mcp/user-mcp-config.service';
import { SkillDefinition, SkillExecutionResult } from '../protocol';

export interface McpToolInput {
  toolId: string;
  params?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface McpToolOutput {
  toolId: string;
  source: 'user' | 'platform';
  result: unknown;
}

export const mcpToolDefinition: SkillDefinition = {
  name: 'mcp-tool',
  displayName: 'MCP 工具调用',
  version: '1.0.0',
  category: 'computation',
  description: '在统一 Capability Runtime 中调用用户或平台配置的 MCP 工具',
  status: 'working',
  inputSchema: {
    type: 'object',
    properties: {
      toolId: { type: 'string', description: 'MCP 工具 ID', required: true },
      params: { type: 'object', description: '工具参数' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      toolId: { type: 'string' },
      source: { type: 'string' },
      result: { type: 'unknown' },
    },
  },
  capabilities: ['mcp-tool-invocation', 'external-tool', 'user-configured-tool'],
  stats: { callCount: 0, successRate: 1, avgLatency: 0 },
};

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

const MCP_ERROR_MESSAGES: Record<string, string> = Object.fromEntries(
  Object.entries(MCP_EXECUTION_ERROR_MAP).map(([code, entry]) => [code, entry.message])
);

export interface McpAvailableTool {
  /** 可直接回填给 mcp-tool 的 toolId（`serverId:toolName`） */
  toolId: string;
  serverId: string;
  name: string;
  description?: string;
  inputSchema?: unknown;
}

const MCP_TOOL_ID_DESCRIPTION = 'MCP 工具 ID（形如 serverId:toolName 或 mcp:serverId:toolName）';

function readPlatformMcpServers(): IMcpToolConfig[] {
  try {
    const config = typeof mcpGateway.getConfig === 'function' ? mcpGateway.getConfig() : null;
    return Array.isArray(config?.tools) ? config.tools : [];
  } catch {
    return [];
  }
}

function readCachedServerTools(serverId: string): Array<{ name?: string; description?: string; inputSchema?: unknown }> {
  try {
    return typeof mcpGateway.getCachedMcpServerTools === 'function'
      ? mcpGateway.getCachedMcpServerTools(serverId) || []
      : [];
  } catch {
    return [];
  }
}

/**
 * 可用 MCP 工具清单（D5-08，只读）：来自 tools/list 缓存，不触发网络发现。
 * 非特权调用方只看到 userAccessible 且 allowedTools 命中的工具；管理员可见全部已发现工具。
 */
export function getMcpAvailableTools(options: { includeRestricted?: boolean } = {}): McpAvailableTool[] {
  const privileged = options.includeRestricted === true;
  const out: McpAvailableTool[] = [];
  for (const server of readPlatformMcpServers()) {
    if (!server || !server.enabled || server.transport !== 'mcp') continue;
    if (!privileged && server.userAccessible !== true) continue;
    for (const tool of readCachedServerTools(server.id)) {
      const name = typeof tool?.name === 'string' ? tool.name.trim() : '';
      if (!name) continue;
      if (!privileged && !isMcpToolAllowed(server, name)) continue;
      out.push({
        toolId: `${server.id}:${name}`,
        serverId: server.id,
        name,
        ...(typeof tool.description === 'string' && tool.description ? { description: tool.description } : {}),
        ...(tool.inputSchema !== undefined ? { inputSchema: tool.inputSchema } : {}),
      });
    }
  }
  return out;
}

/**
 * 把 tools/list 发现结果投影到 mcp-tool Skill 的 inputSchema（D5-08，只读动态清单）：
 * 有缓存工具时写 `toolId.enum` 与描述，无缓存时清除 enum 回退为自由字符串。
 */
export function refreshMcpToolDiscovery(): McpAvailableTool[] {
  const tools = getMcpAvailableTools({ includeRestricted: true });
  const property = mcpToolDefinition.inputSchema.properties.toolId;
  const refs = tools.map((tool) => tool.toolId);
  if (refs.length > 0) {
    property.enum = refs;
    const preview = refs.slice(0, 20).join(', ');
    property.description = `${MCP_TOOL_ID_DESCRIPTION}；可用工具：${preview}${refs.length > 20 ? ` 等 ${refs.length} 个` : ''}`;
  } else {
    delete property.enum;
    property.description = MCP_TOOL_ID_DESCRIPTION;
  }
  return tools;
}

function buildToolListHint(tools: McpAvailableTool[]): string {
  if (tools.length === 0) return '当前没有已发现的可用 MCP 工具（请管理员先执行工具发现）';
  const preview = tools.slice(0, 20).map((tool) => tool.toolId).join(', ');
  return `可用工具：${preview}${tools.length > 20 ? ` 等 ${tools.length} 个` : ''}`;
}

export async function executeMcpTool(input: McpToolInput): Promise<SkillExecutionResult<McpToolOutput>> {
  const startedAt = Date.now();
  const requestContext = getRequestContext();
  const userId = requestContext.userId;
  const privilegedCaller = requestContext.userRole === 'admin' || userId === 'system';
  // 每次调用把缓存中的发现结果投影到 Skill inputSchema（只读；失败不影响调用）
  try {
    refreshMcpToolDiscovery();
  } catch {
    // 投影失败不影响工具调用
  }
  const rawToolId = typeof input?.toolId === 'string' ? input.toolId.trim() : '';
  if (!rawToolId) {
    const availableTools = getMcpAvailableTools({ includeRestricted: privilegedCaller });
    return {
      success: false,
      error: {
        code: 'MCP_TOOL_ID_REQUIRED',
        message: `MCP toolId 不能为空；${buildToolListHint(availableTools)}`,
        details: { availableTools },
      },
      duration: Date.now() - startedAt,
    };
  }
  const prefixed = isPrefixedMcpToolRef(rawToolId);
  const refRaw = parseMcpToolRef(rawToolId);
  const ref = refRaw
    ? { serverId: refRaw.serverId.toLowerCase(), toolName: refRaw.toolName }
    : null;
  // 只有「带 mcp: 前缀且能解析成引用」时才跳过扁平工具精确匹配（避免被同名 id 遮蔽）
  const isMcpRef = prefixed && ref !== null;
  const toolId = ref
    ? (isMcpRef ? `mcp:${ref.serverId}:${ref.toolName}` : `${ref.serverId}:${ref.toolName}`)
    : rawToolId.toLowerCase();
  const lowerToolId = rawToolId.toLowerCase();
  if (input.params !== undefined
    && (!input.params || typeof input.params !== 'object' || Array.isArray(input.params))) {
    return {
      success: false,
      error: { code: 'MCP_TOOL_PARAMS_INVALID', message: 'MCP params 必须是对象' },
      duration: Date.now() - startedAt,
    };
  }

  try {
    if (userId && userId !== 'system') {
      const userConfig = await getUserMcpRuntimeConfig(userId);
      const userTool = isMcpRef
        ? undefined
        : userConfig?.tools.find((tool) => tool.id.toLowerCase() === lowerToolId);

      if (userTool) {
        if (!userTool.enabled) {
          throw Object.assign(new Error(`MCP 工具 ${toolId} 已被用户禁用`), {
            code: 'MCP_TOOL_DISABLED',
          });
        }
        if (isLocalMcpTool(userTool)) {
          throw Object.assign(new Error('用户 MCP 配置不允许声明服务器本地工具'), {
            code: 'MCP_USER_LOCAL_TOOL_FORBIDDEN',
          });
        }

        const result = await mcpGateway.callConfiguredTool(userTool, input.params || {}, {
          privateNetworkPolicy: 'public-only',
          signal: input.signal,
        });
        return {
          success: true,
          output: { toolId, source: 'user', result },
          duration: Date.now() - startedAt,
        };
      }

      // 用户侧 MCP server 的 `<serverId>:<toolName>` 引用
      if (ref) {
        const userServer = userConfig?.tools.find(
          (tool) => tool.id.toLowerCase() === ref.serverId && tool.transport === 'mcp'
        );
        if (userServer) {
          if (!userServer.enabled) {
            throw Object.assign(new Error(`MCP server ${ref.serverId} 已被用户禁用`), {
              code: 'MCP_TOOL_DISABLED',
            });
          }
          if (isLocalMcpTool(userServer)) {
            throw Object.assign(new Error('用户 MCP 配置不允许声明服务器本地工具'), {
              code: 'MCP_USER_LOCAL_TOOL_FORBIDDEN',
            });
          }
          const result = await mcpGateway.callConfiguredTool(userServer, input.params || {}, {
            privateNetworkPolicy: 'public-only',
            mcpToolName: ref.toolName,
            signal: input.signal,
          });
          return {
            success: true,
            output: { toolId, source: 'user', result },
            duration: Date.now() - startedAt,
          };
        }
      }

      if (userConfig?.invalidToolIds?.includes(lowerToolId) || (ref && userConfig?.invalidToolIds?.includes(ref.serverId))) {
        throw Object.assign(new Error(`用户 MCP 工具 ${toolId} 配置无效`), {
          code: 'MCP_TOOL_CONFIG_INVALID',
        });
      }

      if (userConfig?.toolsConfigInvalid) {
        throw Object.assign(new Error('用户 MCP tools 配置无效'), {
          code: 'MCP_TOOL_CONFIG_INVALID',
        });
      }

      if (userConfig?.fallbackEnabled === false) {
        throw Object.assign(new Error(`用户 MCP 配置中不存在工具 ${toolId}`), {
          code: 'MCP_TOOL_NOT_FOUND',
        });
      }
    }

    const platformTool = isMcpRef
      ? undefined
      : (mcpGateway.getTool(rawToolId) || mcpGateway.getTool(lowerToolId));
    if (platformTool) {
      if (!privilegedCaller && (platformTool.userAccessible !== true || isLocalMcpTool(platformTool))) {
        throw Object.assign(new Error(`平台 MCP 配置中不存在工具 ${toolId}`), {
          code: 'MCP_TOOL_NOT_FOUND',
        });
      }

      const result = privilegedCaller
        ? await mcpGateway.callTool(platformTool.id, input.params || {}, { signal: input.signal })
        : await mcpGateway.callConfiguredTool(platformTool, input.params || {}, {
            privateNetworkPolicy: 'public-only',
            signal: input.signal,
          });
      return {
        success: true,
        output: { toolId, source: 'platform', result },
        duration: Date.now() - startedAt,
      };
    }

    // 平台侧 MCP server 的 `<serverId>:<toolName>` 引用
    if (ref && refRaw) {
      const platformServer = mcpGateway.getTool(refRaw.serverId) || mcpGateway.getTool(ref.serverId);
      if (platformServer && platformServer.transport === 'mcp') {
        if (!privilegedCaller && platformServer.userAccessible !== true) {
          throw Object.assign(new Error(`平台 MCP 配置中不存在工具 ${toolId}`), {
            code: 'MCP_TOOL_NOT_FOUND',
          });
        }
        // 工具级授权（D5-01）：server 开放 ≠ 全部工具开放；非特权调用方必须命中 allowedTools，
        // 未配置白名单时 fail-closed（与 McpGateway 内的同名校验形成双层防线）。
        if (!privilegedCaller && !isMcpToolAllowed(platformServer, ref.toolName)) {
          throw Object.assign(new Error(`平台 MCP server ${platformServer.id} 未开放工具 ${ref.toolName}`), {
            code: 'MCP_TOOL_NOT_FOUND',
          });
        }
        const resolvedRef = isMcpRef
          ? `mcp:${platformServer.id}:${ref.toolName}`
          : `${platformServer.id}:${ref.toolName}`;
        const result = privilegedCaller
          ? await mcpGateway.callTool(resolvedRef, input.params || {}, { signal: input.signal })
          : await mcpGateway.callConfiguredTool(platformServer, input.params || {}, {
              privateNetworkPolicy: 'public-only',
              mcpToolName: ref.toolName,
              enforceToolAllowlist: true,
              signal: input.signal,
            });
        return {
          success: true,
          output: { toolId, source: 'platform', result },
          duration: Date.now() - startedAt,
        };
      }
    }

    const availableTools = getMcpAvailableTools({ includeRestricted: privilegedCaller });
    throw Object.assign(new Error(`平台 MCP 配置中不存在工具 ${toolId}；${buildToolListHint(availableTools)}`), {
      code: 'MCP_TOOL_NOT_FOUND',
      details: { availableTools },
    });
  } catch (error: unknown) {
    const rawCode = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    const code = typeof rawCode === 'string' && MCP_ERROR_MESSAGES[rawCode]
      ? rawCode
      : 'MCP_TOOL_EXECUTION_FAILED';
    const rawDetails = error && typeof error === 'object' ? (error as { details?: unknown }).details : undefined;
    const rawMessage = error instanceof Error ? error.message : '';
    return {
      success: false,
      error: {
        code,
        message: rawDetails !== undefined && rawMessage
          ? rawMessage
          : (MCP_ERROR_MESSAGES[code] || 'MCP 工具执行失败'),
        ...(rawDetails !== undefined ? { details: rawDetails } : {}),
      },
      duration: Date.now() - startedAt,
    };
  }
}
