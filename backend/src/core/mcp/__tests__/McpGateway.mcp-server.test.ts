import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

jest.mock('../../../utils/safe-http', () => {
  const actual = jest.requireActual('../../../utils/safe-http')
  return { ...actual, safeHttpRequest: jest.fn() }
})

import { safeHttpRequest } from '../../../utils/safe-http'
import { McpGateway, mcpGateway } from '../McpGateway'
import { McpClient } from '../McpClient'
import { parseMcpToolRef, isPrefixedMcpToolRef } from '../mcp-tool-ref'

const requestMock = safeHttpRequest as jest.Mock

/** 构造一个 SSE 形态的 JSON-RPC 响应（真 MCP server 的常见返回） */
function sse(message: unknown) {
  return {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' },
    data: `event: message\ndata: ${JSON.stringify(message)}\n\n`,
    url: 'https://mcp.example/mcp',
  }
}

/** 多个 SSE 事件（如通知 + 响应） */
function sseEvents(messages: unknown[]) {
  return {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' },
    data: messages.map((message) => `event: message\ndata: ${JSON.stringify(message)}\n\n`).join(''),
    url: 'https://mcp.example/mcp',
  }
}

/** 按 JSON-RPC method 分派响应，模拟 server 端行为 */
function installMockServer() {
  requestMock.mockImplementation(async (_url: string, options: { body?: { method?: string; id?: number; params?: { name?: string } } }) => {
    const body = options?.body || {}
    switch (body.method) {
      case 'initialize':
        return sse({
          jsonrpc: '2.0',
          id: body.id,
          result: { protocolVersion: '2025-06-18', serverInfo: { name: 'mock-mcp', version: '9.9' } },
        })
      case 'notifications/initialized':
        return { status: 202, statusText: 'Accepted', headers: {}, data: '', url: 'x' }
      case 'tools/list':
        return sse({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: [{ name: 'tavily_search', description: 'search' }, { name: 'tavily_map' }] },
        })
      case 'tools/call': {
        const toolName = body.params?.name
        if (toolName === 'unauthorized') {
          return {
            status: 401,
            statusText: 'Unauthorized',
            headers: { 'content-type': 'application/json' },
            data: JSON.stringify({ error: 'unauthorized' }),
            url: 'https://mcp.example/mcp',
          }
        }
        if (toolName === 'boom') {
          return sse({ jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: 'failed' }] } })
        }
        if (toolName === 'rpc-error') {
          return sse({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } })
        }
        if (toolName === 'notify') {
          return sseEvents([
            { jsonrpc: '2.0', method: 'notifications/tools/list_changed' },
            {
              jsonrpc: '2.0',
              id: body.id,
              result: { content: [{ type: 'text', text: 'notified' }] },
            },
          ])
        }
        return sse({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ results: [{ url: 'https://a.example' }] }) }],
            structuredContent: { ok: true },
          },
        })
      }
      default:
        throw new Error(`unexpected method: ${body.method}`)
    }
  })
}

describe('McpGateway 真 MCP server 分支（transport=mcp）', () => {
  let workspace: string
  let gateway: McpGateway

  afterAll(() => {
    mcpGateway.destroy()
  })

  beforeEach(async () => {
    requestMock.mockReset()
    installMockServer()
    workspace = await mkdtemp(join(tmpdir(), 'wenflow-mcp-server-'))
    const configPath = join(workspace, 'mcp.json')
    await writeFile(configPath, JSON.stringify({
      version: '1',
      description: 'test',
      providers: [],
      tools: [
        {
          id: 'tavily',
          name: 'Tavily MCP',
          description: '真 MCP server',
          type: 'mcp',
          transport: 'mcp',
          endpoint: 'https://mcp.example/mcp',
          apiKey: 'secret',
          enabled: true,
          userAccessible: true,
        },
        {
          id: 'http-tool',
          name: '通用 HTTP',
          description: '非 MCP',
          type: 'http',
          endpoint: 'https://http.example/api',
          enabled: true,
        },
      ],
      routing: { strategy: 'priority', fallback: false, healthCheck: { enabled: false, interval: 30000 } },
    }))
    gateway = new McpGateway(configPath)
  })

  afterEach(async () => {
    gateway.destroy()
    await rm(workspace, { recursive: true, force: true })
  })

  it('tools/list 发现工具，并命中缓存（第二次不再请求）', async () => {
    const first = await gateway.listMcpServerTools('tavily')
    expect(first.map((t) => t.name)).toEqual(['tavily_search', 'tavily_map'])

    const callsAfterFirst = requestMock.mock.calls.filter((c) => c[1]?.body?.method === 'tools/list').length
    const second = await gateway.listMcpServerTools('tavily')
    const callsAfterSecond = requestMock.mock.calls.filter((c) => c[1]?.body?.method === 'tools/list').length

    expect(second.map((t) => t.name)).toEqual(['tavily_search', 'tavily_map'])
    expect(callsAfterSecond).toBe(callsAfterFirst)

    // refresh=true 强制重取
    await gateway.listMcpServerTools('tavily', { refresh: true })
    expect(requestMock.mock.calls.filter((c) => c[1]?.body?.method === 'tools/list').length)
      .toBe(callsAfterFirst + 1)
  })

  it('callTool 以 <serverId>:<toolName> 寻址调用并返回 content', async () => {
    const result = await gateway.callTool('tavily:tavily_search', { query: 'x' }) as {
      structuredContent?: unknown
      content: Array<{ text?: string }>
    }
    expect(result.structuredContent).toEqual({ ok: true })
    expect(result.content[0].text).toContain('https://a.example')

    const callArgs = requestMock.mock.calls.find((c) => c[1]?.body?.method === 'tools/call')
    expect(callArgs?.[1]?.body?.params).toEqual({ name: 'tavily_search', arguments: { query: 'x' } })
  })

  it('MCP server 必须带工具名，裸 id 调用报 MCP_TOOL_NAME_REQUIRED', async () => {
    await expect(gateway.callTool('tavily', { query: 'x' }))
      .rejects.toMatchObject({ code: 'MCP_TOOL_NAME_REQUIRED' })
  })

  it('非 MCP 条目做工具发现报 MCP_SERVER_TRANSPORT_MISMATCH', async () => {
    await expect(gateway.listMcpServerTools('http-tool'))
      .rejects.toMatchObject({ code: 'MCP_SERVER_TRANSPORT_MISMATCH' })
  })

  it('上游工具 isError=true 时抛 MCP_UPSTREAM_TOOL_ERROR', async () => {
    await expect(gateway.callTool('tavily:boom', {}))
      .rejects.toMatchObject({ code: 'MCP_UPSTREAM_TOOL_ERROR' })
  })

  it('JSON-RPC error 抛 MCP_JSONRPC_ERROR', async () => {
    await expect(gateway.callTool('tavily:rpc-error', {}))
      .rejects.toMatchObject({ code: 'MCP_JSONRPC_ERROR' })
  })

  it('普通 HTTP 工具（含 id 中带冒号）仍走原路径，不受 MCP 解析影响', async () => {
    // 'http-tool' 非 MCP：精确匹配分支应正常 POST，而不是被当成 MCP 引用
    requestMock.mockResolvedValueOnce({
      status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' },
      data: { echoed: true }, url: 'https://http.example/api',
    })
    const result = await gateway.callTool('http-tool', { ping: 1 })
    expect(result).toEqual({ echoed: true })
    expect(requestMock).toHaveBeenCalledWith('https://http.example/api', expect.objectContaining({ method: 'POST' }))
  })

  it('getStatus 暴露 transport 与已发现工具', async () => {
    await gateway.listMcpServerTools('tavily')
    const status = gateway.getStatus()
    const tavily = status.tools.find((t) => t.id === 'tavily')
    const httpTool = status.tools.find((t) => t.id === 'http-tool')
    expect(tavily?.transport).toBe('mcp')
    expect(tavily?.discoveredTools).toEqual(['tavily_search', 'tavily_map'])
    expect(httpTool?.transport).toBe('http')
    expect(httpTool?.discoveredTools).toBeUndefined()
  })

  describe('工具级 allowedTools 白名单（D5-01，enforceToolAllowlist）', () => {
    const baseServer = {
      id: 'tavily',
      name: 'Tavily MCP',
      description: '',
      type: 'mcp',
      transport: 'mcp' as const,
      endpoint: 'https://mcp.example/mcp',
      apiKey: 'secret',
      enabled: true,
      userAccessible: true,
    }
    const toolCallCount = () => requestMock.mock.calls.filter((c) => c[1]?.body?.method === 'tools/call').length

    it('未配置 allowedTools 时 fail-closed：拒绝且不发起 tools/call', async () => {
      const before = toolCallCount()
      await expect(gateway.callConfiguredTool(baseServer, { query: 'x' }, {
        mcpToolName: 'tavily_search',
        enforceToolAllowlist: true,
      })).rejects.toMatchObject({ code: 'MCP_TOOL_NOT_FOUND' })
      expect(toolCallCount()).toBe(before)
    })

    it('allowedTools 未包含目标工具：拒绝且不发起 tools/call', async () => {
      const before = toolCallCount()
      await expect(gateway.callConfiguredTool({ ...baseServer, allowedTools: ['tavily_map'] }, { query: 'x' }, {
        mcpToolName: 'tavily_search',
        enforceToolAllowlist: true,
      })).rejects.toMatchObject({ code: 'MCP_TOOL_NOT_FOUND' })
      expect(toolCallCount()).toBe(before)
    })

    it('allowedTools 包含目标工具：放行并调用 tools/call', async () => {
      const result = await gateway.callConfiguredTool(
        { ...baseServer, allowedTools: ['tavily_search'] },
        { query: 'x' },
        { mcpToolName: 'tavily_search', enforceToolAllowlist: true }
      ) as { structuredContent?: unknown }
      expect(result.structuredContent).toEqual({ ok: true })
    })

    it('特权 callTool 路径不校验 allowedTools（管理端发现/测试不受影响）', async () => {
      const result = await gateway.callTool('tavily:tavily_search', { query: 'x' }) as { structuredContent?: unknown }
      expect(result.structuredContent).toEqual({ ok: true })
    })
  })

  describe('D5-04 鉴权错误透传', () => {
    it('上游 401 透传 MCP_UNAUTHORIZED（不再压成 MCP_TOOL_CONFIG_INVALID）', async () => {
      await expect(gateway.callTool('tavily:unauthorized', {})).rejects.toMatchObject({
        code: 'MCP_UNAUTHORIZED',
      })
      const callArgs = requestMock.mock.calls.find((c) => c[1]?.body?.method === 'tools/call')
      expect(callArgs?.[1]?.body?.params?.name).toBe('unauthorized')
    })
  })

  describe('D5-05 引用前缀与扁平工具遮蔽', () => {
    it('mcp: 前缀可绕过同名扁平工具 id 遮蔽；旧写法仍精确匹配优先', async () => {
      const baseServer = gateway.getConfig().tools[0]
      const shadowPath = join(workspace, 'mcp-shadow.json')
      await writeFile(shadowPath, JSON.stringify({
        version: '1',
        description: 'test',
        providers: [],
        tools: [
          baseServer,
          {
            id: 'tavily:tavily_search',
            name: '同名扁平 HTTP 工具',
            description: '',
            type: 'http',
            endpoint: 'https://shadow.example/api',
            enabled: true,
          },
        ],
        routing: { strategy: 'priority', fallback: false, healthCheck: { enabled: false, interval: 30000 } },
      }))
      const shadowGateway = new McpGateway(shadowPath)
      try {
        requestMock.mockResolvedValueOnce({
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          data: { shadowed: true },
          url: 'https://shadow.example/api',
        })
        // 旧写法：精确匹配扁平工具 id（兼容既有行为）
        const legacy = await shadowGateway.callTool('tavily:tavily_search', { q: 1 })
        expect(legacy).toEqual({ shadowed: true })
        // 显式 mcp: 前缀：不受遮蔽，直达 MCP server 工具
        const viaPrefix = await shadowGateway.callTool('mcp:tavily:tavily_search', { query: 'x' }) as {
          structuredContent?: unknown
        }
        expect(viaPrefix.structuredContent).toEqual({ ok: true })
        const callArgs = requestMock.mock.calls.find((c) => c[1]?.body?.method === 'tools/call')
        expect(callArgs?.[1]?.body?.params).toEqual({ name: 'tavily_search', arguments: { query: 'x' } })
      } finally {
        shadowGateway.destroy()
      }
    })
  })

  describe('D5-07 会话复用与鉴权/传输扩展', () => {
    const countMethod = (method: string) =>
      requestMock.mock.calls.filter((c) => c[1]?.body?.method === method).length
    const countDelete = () =>
      requestMock.mock.calls.filter((c) => c[1]?.method === 'DELETE').length

    it('同一 server 连续调用复用会话：只 initialize 一次，不重复 DELETE', async () => {
      await gateway.callTool('tavily:tavily_search', { q: 1 })
      await gateway.callTool('tavily:tavily_search', { q: 2 })
      expect(countMethod('initialize')).toBe(1)
      expect(countMethod('tools/call')).toBe(2)
      expect(countDelete()).toBe(0)
    })

    it('调用失败后丢弃会话，下一次调用自动重建（重新 initialize）', async () => {
      await expect(gateway.callTool('tavily:unauthorized', {})).rejects.toMatchObject({ code: 'MCP_UNAUTHORIZED' })
      await gateway.callTool('tavily:tavily_search', {})
      expect(countMethod('initialize')).toBe(2)
    })

    it('会话超过 TTL 后重建（config.sessionTtlMs 可配）', async () => {
      const baseServer = gateway.getConfig().tools[0]
      const ttlPath = join(workspace, 'mcp-ttl.json')
      await writeFile(ttlPath, JSON.stringify({
        version: '1',
        description: 'test',
        providers: [],
        tools: [{ ...baseServer, config: { ...(baseServer.config || {}), sessionTtlMs: 5 } }],
        routing: { strategy: 'priority', fallback: false, healthCheck: { enabled: false, interval: 30000 } },
      }))
      const ttlGateway = new McpGateway(ttlPath)
      try {
        await ttlGateway.callTool('tavily:tavily_search', {})
        await new Promise((resolve) => setTimeout(resolve, 15))
        await ttlGateway.callTool('tavily:tavily_search', {})
        expect(countMethod('initialize')).toBe(2)
      } finally {
        ttlGateway.destroy()
      }
    })

    it('默认仍发 Authorization: Bearer；config.authHeader 可改为自定义 header', async () => {
      await gateway.callTool('tavily:tavily_search', {})
      const defaultInit = requestMock.mock.calls.find((c) => c[1]?.body?.method === 'initialize')
      expect(defaultInit?.[1]?.headers?.Authorization).toBe('Bearer secret')

      const baseServer = gateway.getConfig().tools[0]
      const authPath = join(workspace, 'mcp-auth.json')
      await writeFile(authPath, JSON.stringify({
        version: '1',
        description: 'test',
        providers: [],
        tools: [{ ...baseServer, config: { ...(baseServer.config || {}), authHeader: 'X-API-Key' } }],
        routing: { strategy: 'priority', fallback: false, healthCheck: { enabled: false, interval: 30000 } },
      }))
      const authGateway = new McpGateway(authPath)
      try {
        await authGateway.callTool('tavily:tavily_search', {})
        const initCalls = requestMock.mock.calls.filter((c) => c[1]?.body?.method === 'initialize')
        const customInit = initCalls[initCalls.length - 1]
        expect(customInit?.[1]?.headers?.['X-API-Key']).toBe('secret')
        expect(customInit?.[1]?.headers?.Authorization).toBeUndefined()
      } finally {
        authGateway.destroy()
      }
    })

    it('Streamable HTTP 响应体内的 notifications/tools/list_changed 会失效工具缓存', async () => {
      await gateway.listMcpServerTools('tavily')
      expect(gateway.getCachedMcpServerTools('tavily')).toHaveLength(2)

      const result = await gateway.callTool('tavily:notify', {}) as { content: Array<{ text?: string }> }
      expect(result.content[0].text).toBe('notified')
      // 通知到达后缓存立即失效
      expect(gateway.getCachedMcpServerTools('tavily')).toEqual([])

      const listCallsBefore = requestMock.mock.calls.filter((c) => c[1]?.body?.method === 'tools/list').length
      await gateway.listMcpServerTools('tavily')
      const listCallsAfter = requestMock.mock.calls.filter((c) => c[1]?.body?.method === 'tools/list').length
      expect(listCallsAfter).toBe(listCallsBefore + 1)
    })
  })
})

describe('D5-05 parseMcpToolRef 单一解析实现', () => {
  it('旧写法与 mcp: 前缀写法都解析为 { serverId, toolName }', () => {
    expect(parseMcpToolRef('tavily:search')).toEqual({ serverId: 'tavily', toolName: 'search' })
    expect(parseMcpToolRef('mcp:tavily:search')).toEqual({ serverId: 'tavily', toolName: 'search' })
    expect(parseMcpToolRef('team:kb:search')).toEqual({ serverId: 'team', toolName: 'kb:search' })
    expect(parseMcpToolRef('mcp:team:search')).toEqual({ serverId: 'team', toolName: 'search' })
  })

  it('非法引用返回 null', () => {
    expect(parseMcpToolRef('')).toBeNull()
    expect(parseMcpToolRef('tavily')).toBeNull()
    expect(parseMcpToolRef('tavily:')).toBeNull()
    expect(parseMcpToolRef(':search')).toBeNull()
    expect(parseMcpToolRef('mcp:tavily')).toBeNull()
  })

  it('isPrefixedMcpToolRef 只认 mcp: 前缀', () => {
    expect(isPrefixedMcpToolRef('mcp:tavily:search')).toBe(true)
    expect(isPrefixedMcpToolRef('tavily:search')).toBe(false)
  })
})

describe('D5-07 McpClient 传输/鉴权扩展点', () => {
  it('stdio 缺少 config.command 时显式报配置错误（不静默降级）', () => {
    expect(() => new McpClient({ endpoint: 'https://mcp.example/mcp', transport: 'stdio' }))
      .toThrow(/config\.command/)
  })

  it('OAuth 缺少 tokenUrl 时显式报配置错误', () => {
    expect(() => new McpClient({ endpoint: 'https://mcp.example/mcp', apiKey: 'k', auth: { type: 'oauth' } }))
      .toThrow(/tokenUrl/)
  })

  it('默认 transport 为 streamable-http', () => {
    const client = new McpClient({ endpoint: 'https://mcp.example/mcp' })
    expect(client.transportType).toBe('streamable-http')
  })
})
