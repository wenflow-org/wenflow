import { isMcpToolAllowed } from '../mcp-tool-allowlist'

describe('isMcpToolAllowed（平台 MCP 工具级白名单，D5-01）', () => {
  it('未配置或空数组时 fail-closed：不开放任何工具', () => {
    expect(isMcpToolAllowed(undefined, 'search')).toBe(false)
    expect(isMcpToolAllowed(null, 'search')).toBe(false)
    expect(isMcpToolAllowed({}, 'search')).toBe(false)
    expect(isMcpToolAllowed({ allowedTools: [] }, 'search')).toBe(false)
  })

  it('仅放行列表内的工具名（忽略首尾空白）', () => {
    const server = { allowedTools: [' tavily_search ', 'tavily_map'] }
    expect(isMcpToolAllowed(server, 'tavily_search')).toBe(true)
    expect(isMcpToolAllowed(server, 'tavily_map')).toBe(true)
    expect(isMcpToolAllowed(server, 'delete_all')).toBe(false)
    expect(isMcpToolAllowed(server, '')).toBe(false)
    expect(isMcpToolAllowed(server, undefined)).toBe(false)
  })

  it('忽略非字符串条目与空工具名', () => {
    expect(isMcpToolAllowed({ allowedTools: [1, null, 'search'] }, 'search')).toBe(true)
    expect(isMcpToolAllowed({ allowedTools: ['   '] }, '   ')).toBe(false)
    expect(isMcpToolAllowed({ allowedTools: 'search' }, 'search')).toBe(false)
  })
})
