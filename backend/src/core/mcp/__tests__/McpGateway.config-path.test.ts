import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

import { McpGateway, resolveMcpConfigPath } from '../McpGateway'

/** 最小可用 MCP 配置：关闭健康检查定时器，避免测试残留句柄 */
const baseConfig = (description: string) => JSON.stringify({
  version: '1',
  description,
  providers: [],
  tools: [],
  routing: { strategy: 'priority', fallback: false, healthCheck: { enabled: false, interval: 30000 } },
})

const DEFAULT_CONFIG_PATH = join(__dirname, '..', '..', '..', '..', 'config', 'mcp.json')

describe('MCP_CONFIG_PATH 解析（task-36）', () => {
  const originalEnv = process.env.MCP_CONFIG_PATH
  let workspace: string
  const gateways: McpGateway[] = []

  const createGateway = (configPath?: string): McpGateway => {
    const gateway = new McpGateway(configPath)
    gateways.push(gateway)
    return gateway
  }

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'wenflow-mcp-config-path-'))
    delete process.env.MCP_CONFIG_PATH
  })

  afterEach(async () => {
    for (const gateway of gateways.splice(0)) gateway.destroy()
    // 恢复进程环境，避免影响同一 worker 中后续测试与全局单例 mcpGateway 的预期
    if (originalEnv === undefined) delete process.env.MCP_CONFIG_PATH
    else process.env.MCP_CONFIG_PATH = originalEnv
    await rm(workspace, { recursive: true, force: true })
  })

  it('未设置 MCP_CONFIG_PATH 时回落默认 config/mcp.json', () => {
    expect(resolveMcpConfigPath()).toBe(DEFAULT_CONFIG_PATH)
  })

  it('空白 MCP_CONFIG_PATH 视为未设置，回落默认路径', () => {
    process.env.MCP_CONFIG_PATH = '   '
    expect(resolveMcpConfigPath()).toBe(DEFAULT_CONFIG_PATH)
  })

  it('new McpGateway() 读取 MCP_CONFIG_PATH 指向的配置（trim 首尾空白）', async () => {
    const envPath = join(workspace, 'env-mcp.json')
    await writeFile(envPath, baseConfig('from-env'), 'utf8')
    process.env.MCP_CONFIG_PATH = `  ${envPath}  `

    expect(resolveMcpConfigPath()).toBe(envPath)
    const gateway = createGateway()
    expect(gateway.getConfig().description).toBe('from-env')
  })

  it('显式 configPath 优先于 MCP_CONFIG_PATH', async () => {
    const envPath = join(workspace, 'env-mcp.json')
    const explicitPath = join(workspace, 'explicit-mcp.json')
    await writeFile(envPath, baseConfig('from-env'), 'utf8')
    await writeFile(explicitPath, baseConfig('from-explicit'), 'utf8')
    process.env.MCP_CONFIG_PATH = envPath

    expect(resolveMcpConfigPath(explicitPath)).toBe(explicitPath)
    const gateway = createGateway(explicitPath)
    expect(gateway.getConfig().description).toBe('from-explicit')
  })

  it('loadConfig 缺省路径同样解析 MCP_CONFIG_PATH', async () => {
    const envPath = join(workspace, 'env-mcp.json')
    const explicitPath = join(workspace, 'explicit-mcp.json')
    await writeFile(envPath, baseConfig('from-env'), 'utf8')
    await writeFile(explicitPath, baseConfig('from-explicit'), 'utf8')
    process.env.MCP_CONFIG_PATH = envPath

    const gateway = createGateway(explicitPath)
    const config = (gateway as unknown as { loadConfig: (path?: string) => { description: string } }).loadConfig()
    expect(config.description).toBe('from-env')
  })
})
