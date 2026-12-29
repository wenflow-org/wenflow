export {}

const getUserMcpRuntimeConfig = jest.fn()
const callConfiguredTool = jest.fn()
const callTool = jest.fn()
const getTool = jest.fn()
const getConfig = jest.fn()
const getCachedMcpServerTools = jest.fn()

jest.mock('../../../services/mcp/user-mcp-config.service', () => ({
  getUserMcpRuntimeConfig,
  isLocalMcpTool: (tool: { endpoint?: string }) => (
    typeof tool?.endpoint === 'string' && tool.endpoint.trim().toLowerCase() === 'local'
  )
}))

jest.mock('../../../core/mcp/McpGateway', () => ({
  mcpGateway: { callConfiguredTool, callTool, getTool, getConfig, getCachedMcpServerTools }
}))

import { runWithContext } from '../../../gateway/api-gateway/context'
import {
  executeMcpTool,
  mcpToolDefinition,
  MCP_EXECUTION_ERROR_MAP,
  refreshMcpToolDiscovery,
} from '../index'

describe('mcp-tool capability', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    getUserMcpRuntimeConfig.mockResolvedValue(null)
    getConfig.mockReturnValue({ tools: [] })
    getCachedMcpServerTools.mockReturnValue([])
    callConfiguredTool.mockResolvedValue({ remote: true })
    callTool.mockResolvedValue({ platform: true })
    getTool.mockReturnValue({
      id: 'platform-search',
      endpoint: 'https://platform.example/search',
      userAccessible: true,
      enabled: true
    })
  })

  it('用户配置工具优先于平台静态工具', async () => {
    const tool = {
      id: 'search',
      name: 'search',
      description: 'search',
      type: 'search',
      endpoint: 'https://tools.example/search',
      apiKey: 'secret',
      enabled: true
    }
    getUserMcpRuntimeConfig.mockResolvedValue({
      tools: [tool],
      servers: [],
      routingStrategy: 'priority',
      fallbackEnabled: true,
      healthCheck: null
    })

    const result = await runWithContext({ userId: 'user-1' }, () => executeMcpTool({
      toolId: 'search',
      params: { query: 'test' }
    }))

    expect(result).toEqual(expect.objectContaining({
      success: true,
      output: { toolId: 'search', source: 'user', result: { remote: true } }
    }))
    expect(callConfiguredTool).toHaveBeenCalledWith(tool, { query: 'test' }, {
      privateNetworkPolicy: 'public-only'
    })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('拒绝用户声明服务器本地工具', async () => {
    getUserMcpRuntimeConfig.mockResolvedValue({
      tools: [{ id: 'file-reader', endpoint: ' LOCAL ', enabled: true }],
      servers: [],
      routingStrategy: 'priority',
      fallbackEnabled: true,
      healthCheck: null
    })

    const result = await runWithContext({ userId: 'user-1' }, () => executeMcpTool({
      toolId: 'file-reader',
      params: { path: 'secret.txt' }
    }))

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: expect.objectContaining({ code: 'MCP_USER_LOCAL_TOOL_FORBIDDEN' })
    }))
    expect(callConfiguredTool).not.toHaveBeenCalled()
    expect(callTool).not.toHaveBeenCalled()
  })

  it('无用户工具且允许 fallback 时调用平台静态工具', async () => {
    getTool.mockReturnValue({
      id: 'platform-search',
      endpoint: 'https://platform.example/search',
      userAccessible: true,
      enabled: true
    })
    getUserMcpRuntimeConfig.mockResolvedValue({
      tools: [],
      servers: [],
      routingStrategy: 'priority',
      fallbackEnabled: true,
      healthCheck: null
    })
    callConfiguredTool.mockResolvedValueOnce({ platform: true })

    const result = await runWithContext({ userId: 'user-1' }, () => executeMcpTool({
      toolId: 'platform-search',
      params: { query: 'lesson' }
    }))

    expect(result).toEqual(expect.objectContaining({
      success: true,
      output: { toolId: 'platform-search', source: 'platform', result: { platform: true } }
    }))
    expect(callConfiguredTool).toHaveBeenCalledWith(expect.objectContaining({
      id: 'platform-search'
    }), { query: 'lesson' }, {
      privateNetworkPolicy: 'public-only'
    })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('普通用户不能通过 fallback 调用平台服务器本地工具', async () => {
    getUserMcpRuntimeConfig.mockResolvedValue(null)
    getTool.mockReturnValue({ id: 'file-reader', endpoint: 'local', enabled: true })

    const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
      toolId: 'file-reader',
      params: { path: './uploads/lesson.txt' }
    }))

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: expect.objectContaining({ code: 'MCP_TOOL_NOT_FOUND' })
    }))
    expect(callTool).not.toHaveBeenCalled()
  })

  it('平台远程工具未显式开放时普通用户不能调用', async () => {
    getUserMcpRuntimeConfig.mockResolvedValue(null)
    getTool.mockReturnValue({
      id: 'platform-search',
      endpoint: 'https://platform.example/search',
      userAccessible: false,
      enabled: true
    })

    const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
      toolId: 'platform-search',
      params: { query: 'lesson' }
    }))

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: expect.objectContaining({ code: 'MCP_TOOL_NOT_FOUND' })
    }))
    expect(callTool).not.toHaveBeenCalled()
  })

  it('管理员上下文可以调用未公开的平台本地工具', async () => {
    getTool.mockReturnValue({ id: 'file-reader', endpoint: 'local', enabled: true })
    callTool.mockResolvedValueOnce({ content: 'ok' })

    const result = await runWithContext({ userId: 'admin-1', userRole: 'admin' }, () => executeMcpTool({
      toolId: 'file-reader',
      params: { path: './uploads/lesson.txt' }
    }))

    expect(result).toEqual(expect.objectContaining({
      success: true,
      output: { toolId: 'file-reader', source: 'platform', result: { content: 'ok' } }
    }))
    expect(callTool).toHaveBeenCalledWith('file-reader', {
      path: './uploads/lesson.txt'
    }, { signal: undefined })
  })

  it('用户关闭 fallback 后不访问平台静态工具', async () => {
    getUserMcpRuntimeConfig.mockResolvedValue({
      tools: [],
      servers: [],
      routingStrategy: 'priority',
      fallbackEnabled: false,
      healthCheck: null
    })

    const result = await runWithContext({ userId: 'user-1' }, () => executeMcpTool({ toolId: 'missing' }))

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: expect.objectContaining({ code: 'MCP_TOOL_NOT_FOUND' })
    }))
    expect(callTool).not.toHaveBeenCalled()
  })

  it('无效历史用户工具阻止静默 fallback 到平台同名工具', async () => {
    getUserMcpRuntimeConfig.mockResolvedValue({
      tools: [],
      invalidToolIds: ['platform-search'],
      servers: [],
      routingStrategy: 'priority',
      fallbackEnabled: true,
      healthCheck: null
    })
    const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
      toolId: 'platform-search',
      params: { query: 'lesson' }
    }))

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: { code: 'MCP_TOOL_CONFIG_INVALID', message: 'MCP 工具配置无效' }
    }))
    expect(getTool).not.toHaveBeenCalled()
    expect(callConfiguredTool).not.toHaveBeenCalled()
  })

  it('损坏的整个 tools 配置阻止所有平台 fallback', async () => {
    getUserMcpRuntimeConfig.mockResolvedValue({
      tools: [],
      toolsConfigInvalid: true,
      servers: [],
      routingStrategy: 'priority',
      fallbackEnabled: true,
      healthCheck: null
    })

    const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
      toolId: 'platform-search',
      params: { query: 'lesson' }
    }))

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: { code: 'MCP_TOOL_CONFIG_INVALID', message: 'MCP 工具配置无效' }
    }))
    expect(getTool).not.toHaveBeenCalled()
  })

  it('拒绝非对象工具参数', async () => {
    const result = await executeMcpTool({ toolId: 'search', params: [] as unknown as Record<string, unknown> })

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: { code: 'MCP_TOOL_PARAMS_INVALID', message: 'MCP params 必须是对象' }
    }))
    expect(getUserMcpRuntimeConfig).not.toHaveBeenCalled()
  })

  it('拒绝 null 工具参数', async () => {
    const result = await executeMcpTool({ toolId: 'search', params: null as unknown as Record<string, unknown> })

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: { code: 'MCP_TOOL_PARAMS_INVALID', message: 'MCP params 必须是对象' }
    }))
    expect(getUserMcpRuntimeConfig).not.toHaveBeenCalled()
  })

  describe('真 MCP server 的 <serverId>:<toolName> 寻址', () => {
    const mcpServer = {
      id: 'tavily',
      name: 'Tavily MCP',
      description: '',
      type: 'mcp',
      transport: 'mcp' as const,
      endpoint: 'https://tavily.example/mcp',
      enabled: true,
      allowedTools: ['tavily_search'],
    }

    it('用户侧 MCP server：解析出 toolName 并透传', async () => {
      getUserMcpRuntimeConfig.mockResolvedValue({
        tools: [mcpServer],
        servers: [],
        routingStrategy: 'priority',
        fallbackEnabled: true,
        healthCheck: null
      })

      const result = await runWithContext({ userId: 'user-1' }, () => executeMcpTool({
        toolId: 'tavily:tavily_search',
        params: { query: 'x' }
      }))

      expect(result).toEqual(expect.objectContaining({
        success: true,
        output: { toolId: 'tavily:tavily_search', source: 'user', result: { remote: true } }
      }))
      expect(callConfiguredTool).toHaveBeenCalledWith(mcpServer, { query: 'x' }, {
        privateNetworkPolicy: 'public-only',
        mcpToolName: 'tavily_search'
      })
      expect(callTool).not.toHaveBeenCalled()
    })

    it('平台侧 MCP server：普通用户在 userAccessible 下以 mcpToolName 调用', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'tavily' ? { ...mcpServer, userAccessible: true } : undefined
      ))
      getUserMcpRuntimeConfig.mockResolvedValue(null)

      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
        toolId: 'tavily:tavily_search',
        params: { query: 'lesson' }
      }))

      expect(result).toEqual(expect.objectContaining({
        success: true,
        output: { toolId: 'tavily:tavily_search', source: 'platform', result: { remote: true } }
      }))
      expect(callConfiguredTool).toHaveBeenCalledWith(expect.objectContaining({ id: 'tavily' }), { query: 'lesson' }, {
        privateNetworkPolicy: 'public-only',
        mcpToolName: 'tavily_search',
        enforceToolAllowlist: true
      })
    })

    it('平台侧 MCP server 未配置 allowedTools：普通用户调用 fail-closed（不触达网关）', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'tavily'
          ? {
              id: 'tavily', name: 'Tavily MCP', description: '', type: 'mcp', transport: 'mcp' as const,
              endpoint: 'https://tavily.example/mcp', enabled: true, userAccessible: true,
            }
          : undefined
      ))
      getUserMcpRuntimeConfig.mockResolvedValue(null)

      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
        toolId: 'tavily:tavily_search',
        params: { query: 'lesson' },
      }))

      expect(result).toEqual(expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: 'MCP_TOOL_NOT_FOUND' }),
      }))
      expect(callConfiguredTool).not.toHaveBeenCalled()
      expect(callTool).not.toHaveBeenCalled()
    })

    it('平台侧 MCP server 的 allowedTools 不含目标工具：普通用户被拒', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'tavily' ? { ...mcpServer, userAccessible: true, allowedTools: ['tavily_map'] } : undefined
      ))
      getUserMcpRuntimeConfig.mockResolvedValue(null)

      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
        toolId: 'tavily:tavily_search',
        params: { query: 'lesson' },
      }))

      expect(result).toEqual(expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: 'MCP_TOOL_NOT_FOUND' }),
      }))
      expect(callConfiguredTool).not.toHaveBeenCalled()
    })

    it('管理员调用平台 MCP server 不受 allowedTools 限制', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'tavily' ? { ...mcpServer, userAccessible: true, allowedTools: [] } : undefined
      ))
      callTool.mockResolvedValue({ content: 'ok' })

      const result = await runWithContext({ userId: 'admin-1', userRole: 'admin' }, () => executeMcpTool({
        toolId: 'tavily:tavily_search',
        params: {},
      }))

      expect(result).toEqual(expect.objectContaining({
        success: true,
        output: { toolId: 'tavily:tavily_search', source: 'platform', result: { content: 'ok' } },
      }))
      expect(callTool).toHaveBeenCalledWith('tavily:tavily_search', {}, { signal: undefined })
      expect(callConfiguredTool).not.toHaveBeenCalled()
    })

    it('平台侧 MCP server 未对普通用户开放时不解析引用', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'tavily' ? { ...mcpServer, userAccessible: false } : undefined
      ))
      getUserMcpRuntimeConfig.mockResolvedValue(null)

      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
        toolId: 'tavily:tavily_search',
        params: {}
      }))

      expect(result).toEqual(expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: 'MCP_TOOL_NOT_FOUND' })
      }))
      expect(callConfiguredTool).not.toHaveBeenCalled()
      expect(callTool).not.toHaveBeenCalled()
    })

    it('前缀不是 MCP server 时，不做引用解析（回退为未找到）', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'plain' ? { ...mcpServer, id: 'plain', transport: 'http' } : undefined
      ))
      getUserMcpRuntimeConfig.mockResolvedValue(null)

      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
        toolId: 'plain:something',
        params: {}
      }))

      expect(result).toEqual(expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: 'MCP_TOOL_NOT_FOUND' })
      }))
    })
  })

  describe('D5-05 mcp: 前缀引用', () => {
    const mcpServer = {
      id: 'tavily',
      name: 'Tavily MCP',
      description: '',
      type: 'mcp',
      transport: 'mcp' as const,
      endpoint: 'https://tavily.example/mcp',
      enabled: true,
      allowedTools: ['tavily_search'],
    }

    it('mcp: 前缀同样解析到平台 MCP server 并透传 toolName', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'tavily' ? { ...mcpServer, userAccessible: true } : undefined
      ))
      getUserMcpRuntimeConfig.mockResolvedValue(null)

      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
        toolId: 'mcp:tavily:tavily_search',
        params: { query: 'lesson' },
      }))

      expect(result).toEqual(expect.objectContaining({
        success: true,
        output: { toolId: 'mcp:tavily:tavily_search', source: 'platform', result: { remote: true } },
      }))
      expect(callConfiguredTool).toHaveBeenCalledWith(expect.objectContaining({ id: 'tavily' }), { query: 'lesson' }, {
        privateNetworkPolicy: 'public-only',
        mcpToolName: 'tavily_search',
        enforceToolAllowlist: true,
      })
    })

    it('管理员用 mcp: 前缀调用平台 MCP server 时走 callTool 并保留前缀', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'tavily' ? { ...mcpServer, userAccessible: true, allowedTools: [] } : undefined
      ))
      callTool.mockResolvedValue({ content: 'ok' })

      const result = await runWithContext({ userId: 'admin-1', userRole: 'admin' }, () => executeMcpTool({
        toolId: 'mcp:tavily:tavily_search',
        params: {},
      }))

      expect(result).toEqual(expect.objectContaining({
        success: true,
        output: { toolId: 'mcp:tavily:tavily_search', source: 'platform', result: { content: 'ok' } },
      }))
      expect(callTool).toHaveBeenCalledWith('mcp:tavily:tavily_search', {}, { signal: undefined })
    })
  })

  describe('D5-08 发现结果进入 Skill 协议', () => {
    const mcpServerDef = {
      id: 'tavily', name: 'Tavily MCP', description: '', type: 'mcp', transport: 'mcp' as const,
      endpoint: 'https://tavily.example/mcp', enabled: true, userAccessible: true,
      allowedTools: ['tavily_search'],
    }

    beforeEach(() => {
      getConfig.mockReturnValue({ tools: [mcpServerDef] })
      getCachedMcpServerTools.mockReturnValue([
        { name: 'tavily_search', description: 'search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
        { name: 'tavily_map' },
      ])
    })

    it('toolId 缺失时返回可用工具清单（仅含授权工具）与提示', async () => {
      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({ toolId: '   ' }))

      expect(result.success).toBe(false)
      expect(result.error?.code).toBe('MCP_TOOL_ID_REQUIRED')
      expect(result.error?.message).toContain('tavily:tavily_search')
      expect(result.error?.message).not.toContain('tavily_map')
      expect(result.error?.details).toEqual({
        availableTools: [{
          toolId: 'tavily:tavily_search',
          serverId: 'tavily',
          name: 'tavily_search',
          description: 'search',
          inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
        }],
      })
    })

    it('toolId 解析失败/不存在时返回可用工具清单', async () => {
      getTool.mockReturnValue(undefined)
      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
        toolId: 'ghost:tool',
        params: {},
      }))

      expect(result.success).toBe(false)
      expect(result.error?.code).toBe('MCP_TOOL_NOT_FOUND')
      expect(result.error?.message).toContain('tavily:tavily_search')
      const details = result.error?.details as { availableTools: Array<{ toolId: string }> }
      expect(details.availableTools.map((tool) => tool.toolId)).toEqual(['tavily:tavily_search'])
    })

    it('管理员缺失 toolId 时可见全部已发现工具；发现结果投影到 inputSchema.toolId.enum', async () => {
      const result = await runWithContext({ userId: 'admin-1', userRole: 'admin' }, () => executeMcpTool({ toolId: '' }))

      expect((result.error?.details as { availableTools: Array<{ toolId: string }> }).availableTools.map((tool) => tool.toolId))
        .toEqual(['tavily:tavily_search', 'tavily:tavily_map'])
      expect(mcpToolDefinition.inputSchema.properties.toolId.enum)
        .toEqual(['tavily:tavily_search', 'tavily:tavily_map'])
    })

    it('无发现结果时清除 enum，回退为自由字符串', () => {
      getCachedMcpServerTools.mockReturnValue([])
      refreshMcpToolDiscovery()
      expect(mcpToolDefinition.inputSchema.properties.toolId.enum).toBeUndefined()
    })
  })

  describe('D5-04 鉴权失败语义', () => {
    it('上游 401 透传 MCP_UNAUTHORIZED，错误表映射 502 鉴权失败', async () => {
      getTool.mockImplementation((id: string) => (
        id === 'tavily'
          ? {
              id: 'tavily', name: 'Tavily MCP', description: '', type: 'mcp', transport: 'mcp' as const,
              endpoint: 'https://tavily.example/mcp', enabled: true, userAccessible: true,
              allowedTools: ['tavily_search'],
            }
          : undefined
      ))
      getUserMcpRuntimeConfig.mockResolvedValue(null)
      callConfiguredTool.mockRejectedValue(
        Object.assign(new Error('MCP 鉴权失败（HTTP 401）'), { code: 'MCP_UNAUTHORIZED' })
      )

      const result = await runWithContext({ userId: 'user-1', userRole: 'user' }, () => executeMcpTool({
        toolId: 'tavily:tavily_search',
        params: {},
      }))

      expect(result.success).toBe(false)
      expect(result.error?.code).toBe('MCP_UNAUTHORIZED')
      expect(result.error?.message).toBe('MCP server 鉴权失败')
      expect(MCP_EXECUTION_ERROR_MAP.MCP_UNAUTHORIZED).toMatchObject({ status: 502 })
    })
  })
})
