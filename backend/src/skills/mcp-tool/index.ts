import { mcpGateway } from '../../core/mcp/McpGateway';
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
};

const MCP_ERROR_MESSAGES: Record<string, string> = Object.fromEntries(
  Object.entries(MCP_EXECUTION_ERROR_MAP).map(([code, entry]) => [code, entry.message])
);

/** 解析 `<serverId>:<toolName>` 引用（与 McpGateway 同一寻址约定） */
function splitMcpToolRef(toolId: string): { serverId: string; toolName: string } | null {
  const index = toolId.indexOf(':');
  if (index <= 0 || index === toolId.length - 1) return null;
  return { serverId: toolId.slice(0, index), toolName: toolId.slice(index + 1) };
}

export async function executeMcpTool(input: McpToolInput): Promise<SkillExecutionResult<McpToolOutput>> {
  const startedAt = Date.now();
  const rawToolId = typeof input?.toolId === 'string' ? input.toolId.trim() : '';
  if (!rawToolId) {
    return {
      success: false,
      error: { code: 'MCP_TOOL_ID_REQUIRED', message: 'MCP toolId 不能为空' },
      duration: Date.now() - startedAt,
    };
  }
  const refRaw = splitMcpToolRef(rawToolId);
  const ref = refRaw
    ? { serverId: refRaw.serverId.toLowerCase(), toolName: refRaw.toolName }
    : null;
  const toolId = ref ? `${ref.serverId}:${ref.toolName}` : rawToolId.toLowerCase();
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
    const requestContext = getRequestContext();
    const userId = requestContext.userId;
    const privilegedCaller = requestContext.userRole === 'admin' || userId === 'system';

    if (userId && userId !== 'system') {
      const userConfig = await getUserMcpRuntimeConfig(userId);
      const userTool = userConfig?.tools.find((tool) => tool.id.toLowerCase() === lowerToolId);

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

    const platformTool = mcpGateway.getTool(rawToolId) || mcpGateway.getTool(lowerToolId);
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
        const resolvedRef = `${platformServer.id}:${ref.toolName}`;
        const result = privilegedCaller
          ? await mcpGateway.callTool(resolvedRef, input.params || {}, { signal: input.signal })
          : await mcpGateway.callConfiguredTool(platformServer, input.params || {}, {
              privateNetworkPolicy: 'public-only',
              mcpToolName: ref.toolName,
              signal: input.signal,
            });
        return {
          success: true,
          output: { toolId, source: 'platform', result },
          duration: Date.now() - startedAt,
        };
      }
    }

    throw Object.assign(new Error(`平台 MCP 配置中不存在工具 ${toolId}`), {
      code: 'MCP_TOOL_NOT_FOUND',
    });
  } catch (error: unknown) {
    const rawCode = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    const code = typeof rawCode === 'string' && MCP_ERROR_MESSAGES[rawCode]
      ? rawCode
      : 'MCP_TOOL_EXECUTION_FAILED';
    return {
      success: false,
      error: {
        code,
        message: MCP_ERROR_MESSAGES[code] || 'MCP 工具执行失败',
      },
      duration: Date.now() - startedAt,
    };
  }
}
