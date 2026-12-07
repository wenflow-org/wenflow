/**
 * 本机进程 MCP 工具通道退役（2026-12-06）。
 *
 * 背景：此前 config/mcp.json 里挂了一个 endpoint='local'、type='filesystem' 的
 * file-reader，把「读服务器本地文件」伪装成 MCP 工具。文件解析本来就是系统原生能力
 * （services/materials/document-parser + 资料上传链路），不该再经 MCP 暴露。
 *
 * 守卫：
 * 1. 存量 local 条目调用时显式报错（MCP_LOCAL_TOOL_RETIRED），不静默继续；
 * 2. 管理端不再接受 endpoint='local' 的写入，文件白名单/大小上限那套配置一并撤除；
 * 3. 种子 config/mcp.json 不再包含任何 tools。
 */
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

import { McpGateway } from '../McpGateway'
import { mcpGateway } from '../McpGateway'

describe('本机进程 MCP 工具通道已下线', () => {
  let workspace: string
  let gateway: McpGateway

  afterAll(() => {
    mcpGateway.destroy()
  })

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'wenflow-mcp-local-retired-'))
    const configPath = join(workspace, 'mcp.json')
    await writeFile(configPath, JSON.stringify({
      version: '1',
      description: 'retired local tool',
      providers: [],
      tools: [{
        id: 'file-reader',
        name: '文件读取',
        description: '历史本机文件读取',
        type: 'filesystem',
        endpoint: 'local',
        enabled: true,
      }],
      agents: {},
      routing: { strategy: 'priority', fallback: false, healthCheck: { enabled: false, interval: 30000 } },
    }))
    gateway = new McpGateway(configPath)
  })

  afterEach(async () => {
    gateway.destroy()
    await rm(workspace, { recursive: true, force: true })
  })

  it('存量 local 条目调用时显式报错，不返回文件内容', async () => {
    await expect(gateway.callTool('file-reader', { path: './uploads/lesson.txt' }))
      .rejects.toMatchObject({ code: 'MCP_LOCAL_TOOL_RETIRED' })
  })

  it('callConfiguredTool 同样拒绝 local（没有 allowLocal 逃生口）', async () => {
    await expect(gateway.callConfiguredTool({
      id: 'user-file-reader',
      name: 'user file reader',
      description: 'test',
      type: 'filesystem',
      endpoint: 'local',
      enabled: true,
    }, { path: './uploads/lesson.txt' }))
      .rejects.toMatchObject({ code: 'MCP_LOCAL_TOOL_RETIRED' })
  })
})
