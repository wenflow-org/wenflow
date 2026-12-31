import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  createTool: vi.fn(),
  updateTool: vi.fn(),
  removeTool: vi.fn(),
  testTool: vi.fn(),
  listMcpTools: vi.fn(),
}))

const confirmMocks = vi.hoisted(() => ({
  askConfirm: vi.fn(),
  doneConfirm: vi.fn(),
  failConfirm: vi.fn(),
}))

vi.mock('../../../api/admin/ops', () => ({
  adminMcpApi: mocks,
}))

vi.mock('../useConfirm', () => confirmMocks)

import McpServersSection from '../McpServersSection.vue'

function toolFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'docs-mcp',
    name: '文档检索',
    description: '',
    type: 'mcp',
    transport: 'mcp',
    endpoint: 'https://mcp.example.com',
    enabled: true,
    userAccessible: false,
    allowedTools: [],
    hasApiKey: false,
    ...overrides,
  }
}

async function mountSection(tools: Record<string, unknown>[] = [toolFixture()]) {
  mocks.list.mockResolvedValue({ data: { success: true, data: { tools } } })
  const wrapper = mount(McpServersSection, { global: { stubs: { Teleport: true } } })
  await flushPromises()
  return wrapper
}

function labelContaining(wrapper: VueWrapper, text: string) {
  const label = wrapper.findAll('label').find((item) => item.text().includes(text))
  expect(label, '找不到表单字段：' + text).toBeTruthy()
  return label!
}

function labelExact(wrapper: VueWrapper, text: string) {
  const label = wrapper
    .findAll('label')
    .find((item) => item.text().replace(/\s+/g, ' ').trim() === text)
  expect(label, '找不到勾选项：' + text).toBeTruthy()
  return label!
}

async function setField(wrapper: VueWrapper, labelText: string, value: string) {
  await labelContaining(wrapper, labelText).find('input, select, textarea').setValue(value)
}

async function checkOption(wrapper: VueWrapper, text: string) {
  await labelExact(wrapper, text).find('input').setValue(true)
}

async function openEdit(wrapper: VueWrapper) {
  const button = wrapper.findAll('button').find((item) => item.text() === '编辑')
  expect(button, '找不到编辑按钮').toBeTruthy()
  await button!.trigger('click')
  await flushPromises()
}

async function openCreate(wrapper: VueWrapper) {
  const button = wrapper.findAll('button').find((item) => item.text() === '新增工具')
  expect(button, '找不到新增按钮').toBeTruthy()
  await button!.trigger('click')
  await flushPromises()
}

async function submitForm(wrapper: VueWrapper) {
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

describe('McpServersSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    confirmMocks.askConfirm.mockReset()
    confirmMocks.doneConfirm.mockReset()
    confirmMocks.failConfirm.mockReset()
    confirmMocks.askConfirm.mockResolvedValue(true)
    mocks.list.mockResolvedValue({ data: { success: true, data: { tools: [toolFixture({ hasApiKey: true })] } } })
    mocks.createTool.mockResolvedValue({ data: { success: true, data: {} } })
    mocks.updateTool.mockResolvedValue({ data: { success: true, data: {} } })
    mocks.removeTool.mockResolvedValue({ data: { success: true } })
    mocks.testTool.mockResolvedValue({ data: { success: true, data: { ok: true, latencyMs: 1, preview: '' } } })
    mocks.listMcpTools.mockResolvedValue({
      data: { success: true, data: { tools: [{ name: 'searchDocs', description: 'Search docs' }] } },
    })
  })

  it('loads and displays configured MCP servers and discovers tools', async () => {
    const wrapper = await mountSection([toolFixture({ hasApiKey: true })])

    expect(wrapper.text()).toContain('文档检索')
    expect(wrapper.text()).toContain('docs-mcp')
    expect(wrapper.text()).toContain('已配密钥')

    const discoverBtn = wrapper.findAll('button').find((b) => b.text() === '发现工具')
    expect(discoverBtn).toBeTruthy()
    await discoverBtn!.trigger('click')
    await flushPromises()

    expect(mocks.listMcpTools).toHaveBeenCalledWith('docs-mcp', true)
    expect(wrapper.text()).toContain('docs-mcp:searchDocs')
  })

  it('deletes a tool after askConfirm and states every irreversible consequence in the confirm copy', async () => {
    const wrapper = await mountSection()
    await wrapper.findAll('button').find((item) => item.text() === '删除')!.trigger('click')
    await flushPromises()

    expect(confirmMocks.askConfirm).toHaveBeenCalledTimes(1)
    const opts = confirmMocks.askConfirm.mock.calls[0][0] as {
      title: string
      message: string
      confirmText: string
      danger: boolean
      busy: boolean
    }
    expect(opts).toMatchObject({ title: '删除 MCP 工具「文档检索」（docs-mcp）', confirmText: '删除工具', danger: true, busy: true })
    expect(opts.message).toContain('删除即写入 mcp.json 并生效')
    expect(opts.message).toContain('已允许用户不能再调用')
    expect(opts.message).toContain('引用该工具 ID 的 Skill 会失败')
    expect(opts.message).toContain('API Key、OAuth 凭据与环境变量一并删除，无法恢复')
    expect(opts.message).not.toContain('确认删除')

    expect(mocks.removeTool).toHaveBeenCalledWith('docs-mcp')
    expect(confirmMocks.doneConfirm).toHaveBeenCalledTimes(1)
    expect(confirmMocks.failConfirm).not.toHaveBeenCalled()
    expect(mocks.list).toHaveBeenCalledTimes(2)
  })

  it('does not call the delete API when the confirmation is cancelled', async () => {
    confirmMocks.askConfirm.mockResolvedValueOnce(false)
    const wrapper = await mountSection()
    await wrapper.findAll('button').find((item) => item.text() === '删除')!.trigger('click')
    await flushPromises()

    expect(confirmMocks.askConfirm).toHaveBeenCalledTimes(1)
    expect(mocks.removeTool).not.toHaveBeenCalled()
    expect(mocks.list).toHaveBeenCalledTimes(1)
    expect(confirmMocks.doneConfirm).not.toHaveBeenCalled()
    expect(confirmMocks.failConfirm).not.toHaveBeenCalled()
  })

  it('keeps the delete failure message and closes the busy confirm when the API fails', async () => {
    mocks.removeTool.mockRejectedValueOnce(new Error('工具正被引用，无法删除'))
    const wrapper = await mountSection()
    await wrapper.findAll('button').find((item) => item.text() === '删除')!.trigger('click')
    await flushPromises()

    expect(mocks.removeTool).toHaveBeenCalledWith('docs-mcp')
    expect(confirmMocks.failConfirm).toHaveBeenCalledTimes(1)
    expect(confirmMocks.doneConfirm).not.toHaveBeenCalled()
    const probe = wrapper.find('.mcp-sec__probe')
    expect(probe.classes()).toContain('is-bad')
    expect(probe.text()).toContain('工具正被引用，无法删除')
    expect(mocks.list).toHaveBeenCalledTimes(1)
  })

  it('shows preview and latency when the connectivity test succeeds', async () => {
    mocks.testTool.mockResolvedValue({
      data: {
        success: true,
        data: { ok: true, latencyMs: 42, preview: '发现 2 个工具：searchDocs, getDoc' },
      },
    })
    const wrapper = await mountSection()
    await wrapper.findAll('button').find((item) => item.text() === '测试')!.trigger('click')
    await flushPromises()

    expect(mocks.testTool).toHaveBeenCalledWith('docs-mcp')
    const probe = wrapper.find('.mcp-sec__probe')
    expect(probe.classes()).toContain('is-ok')
    expect(probe.text()).toContain('连通正常')
    expect(probe.text()).toContain('延迟 42 ms')
    expect(probe.text()).toContain('发现 2 个工具：searchDocs, getDoc')
  })

  it('shows failure details for an HTTP 200 test failure and never claims 连通正常', async () => {
    mocks.testTool.mockResolvedValue({
      data: {
        success: false,
        data: { ok: false, latencyMs: 17, error: 'MCP 握手/发现失败: connect ECONNREFUSED' },
      },
    })
    const wrapper = await mountSection()
    await wrapper.findAll('button').find((item) => item.text() === '测试')!.trigger('click')
    await flushPromises()

    const probe = wrapper.find('.mcp-sec__probe')
    expect(probe.classes()).toContain('is-bad')
    expect(probe.text()).toContain('连通失败')
    expect(probe.text()).toContain('MCP 握手/发现失败: connect ECONNREFUSED')
    expect(probe.text()).toContain('耗时 17 ms')
    expect(probe.text()).not.toContain('连通正常')
  })

  it('parses allowedTools from comma/newline input, warns when empty, and clears to an empty array', async () => {
    const wrapper = await mountSection([
      toolFixture({ allowedTools: ['searchDocs', 'getDoc'], userAccessible: true }),
    ])
    await openEdit(wrapper)
    const textarea = labelContaining(wrapper, '允许用户调用的工具白名单').find('textarea')
    expect((textarea.element as HTMLTextAreaElement).value).toBe('searchDocs\ngetDoc')

    await textarea.setValue(' searchDocs, newTool\n\ngetDoc,searchDocs,  ')
    await submitForm(wrapper)
    expect(mocks.updateTool).toHaveBeenCalledTimes(1)
    expect(mocks.updateTool.mock.calls[0][0]).toBe('docs-mcp')
    expect(mocks.updateTool.mock.calls[0][1].allowedTools).toEqual(['searchDocs', 'newTool', 'getDoc'])
    expect(mocks.updateTool.mock.calls[0][1].userAccessible).toBe(true)

    await openEdit(wrapper)
    await labelContaining(wrapper, '允许用户调用的工具白名单').find('textarea').setValue('')
    expect(wrapper.text()).toContain('已允许用户调用但 allowedTools 为空：fail-closed，不向用户暴露任何工具')
    await submitForm(wrapper)
    expect(mocks.updateTool).toHaveBeenCalledTimes(2)
    expect(mocks.updateTool.mock.calls[1][1].allowedTools).toEqual([])
  })

  it('creates a stdio MCP tool without requiring endpoint and sends stdio config', async () => {
    const wrapper = await mountSection([])
    await openCreate(wrapper)
    await setField(wrapper, '工具 ID', 'local-mcp')
    await setField(wrapper, '名称', '本地 MCP')
    await setField(wrapper, 'MCP 传输方式', 'stdio')

    const endpointInput = labelContaining(wrapper, 'Endpoint').find('input')
    expect(endpointInput.attributes('required')).toBeUndefined()
    expect(endpointInput.attributes('type')).toBe('text')

    await setField(wrapper, '启动命令 config.command', '/usr/local/bin/mcp-server')
    await setField(wrapper, '启动参数 config.args', 'serve\n--port\n3000')
    await setField(wrapper, '工作目录 config.cwd', '/opt/mcp')
    await setField(wrapper, '环境变量 config.env', 'API_TOKEN=abc\n# 注释行\nPORT=3000')
    await setField(wrapper, '超时 config.timeout', '30000')
    await setField(wrapper, '工具缓存 config.toolsTtlMs', '60000')
    await submitForm(wrapper)

    expect(mocks.createTool).toHaveBeenCalledTimes(1)
    const payload = mocks.createTool.mock.calls[0][0]
    expect(payload).toMatchObject({
      id: 'local-mcp',
      name: '本地 MCP',
      transport: 'mcp',
      endpoint: '',
      allowedTools: [],
      config: {
        timeout: 30000,
        toolsTtlMs: 60000,
        mcpTransport: 'stdio',
        command: '/usr/local/bin/mcp-server',
        args: ['serve', '--port', '3000'],
        cwd: '/opt/mcp',
        env: { API_TOKEN: 'abc', PORT: '3000' },
      },
    })
    expect(payload.auth).toEqual({ type: 'bearer' })
  })

  it('still requires and validates endpoint for non-stdio transports', async () => {
    const wrapper = await mountSection([])
    await openCreate(wrapper)
    await setField(wrapper, '工具 ID', 'remote-mcp')
    await setField(wrapper, '名称', '远程 MCP')

    const endpointInput = labelContaining(wrapper, 'Endpoint').find('input')
    expect(endpointInput.attributes('required')).toBeDefined()
    expect(endpointInput.attributes('type')).toBe('url')

    await submitForm(wrapper)
    expect(mocks.createTool).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('endpoint 必填')

    await setField(wrapper, 'Endpoint', 'not-a-url')
    await submitForm(wrapper)
    expect(mocks.createTool).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('endpoint 必须是合法的 http(s) URL')

    await setField(wrapper, 'Endpoint', 'https://remote.example.com/mcp')
    await submitForm(wrapper)
    expect(mocks.createTool).toHaveBeenCalledTimes(1)
    const payload = mocks.createTool.mock.calls[0][0]
    expect(payload.transport).toBe('mcp')
    expect(payload.endpoint).toBe('https://remote.example.com/mcp')
    expect(payload.config).toMatchObject({ mcpTransport: 'streamable-http' })
  })

  it('clears a saved API key only when the clear option is checked', async () => {
    const wrapper = await mountSection([toolFixture({ hasApiKey: true })])

    await openEdit(wrapper)
    await submitForm(wrapper)
    expect(mocks.updateTool).toHaveBeenCalledTimes(1)
    expect(mocks.updateTool.mock.calls[0][1]).not.toHaveProperty('apiKey')

    await openEdit(wrapper)
    await checkOption(wrapper, '清除已保存 API Key')
    await submitForm(wrapper)
    expect(mocks.updateTool).toHaveBeenCalledTimes(2)
    expect(mocks.updateTool.mock.calls[1][1].apiKey).toBe('')

    await openEdit(wrapper)
    await setField(wrapper, 'API Key', 'new-secret')
    await submitForm(wrapper)
    expect(mocks.updateTool.mock.calls[2][1].apiKey).toBe('new-secret')
  })

  it('sends custom header auth on edit', async () => {
    const wrapper = await mountSection([
      toolFixture({ auth: { type: 'header', headerName: 'X-Old-Key' } }),
    ])
    await openEdit(wrapper)
    const headerInput = labelContaining(wrapper, 'Header 名称').find('input')
    expect((headerInput.element as HTMLInputElement).value).toBe('X-Old-Key')
    await headerInput.setValue('X-New-Key')
    await submitForm(wrapper)

    expect(mocks.updateTool.mock.calls[0][1].auth).toEqual({ type: 'header', headerName: 'X-New-Key' })
  })

  it('omits auth and clears MCP config when switching a tool to HTTP', async () => {
    const wrapper = await mountSection([
      toolFixture({
        auth: { type: 'header', headerName: 'X-Old-Key' },
        config: { mcpTransport: 'streamable-http', timeout: 15000 },
      }),
    ])
    await openEdit(wrapper)
    await setField(wrapper, '传输协议', 'http')
    expect(wrapper.text()).not.toContain('鉴权方式')
    await submitForm(wrapper)

    const payload = mocks.updateTool.mock.calls[0][1]
    expect(payload.transport).toBe('http')
    expect(payload).not.toHaveProperty('auth')
    expect(payload.config).toMatchObject({
      timeout: 15000,
      mcpTransport: null,
      command: null,
      args: null,
      cwd: null,
      env: null,
    })
  })

  it('keeps saved OAuth secrets when blank and clears them with empty strings', async () => {
    const auth = {
      type: 'oauth',
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: 'client-1',
      scope: 'read',
      audience: 'api',
      refreshSkewSeconds: 60,
      hasClientSecret: true,
      hasRefreshToken: true,
      hasAccessToken: false,
    }
    const wrapper = await mountSection([toolFixture({ auth })])
    await openEdit(wrapper)
    expect((labelContaining(wrapper, 'Token URL').find('input').element as HTMLInputElement).value).toBe(auth.tokenUrl)
    expect((labelContaining(wrapper, 'Client ID').find('input').element as HTMLInputElement).value).toBe('client-1')
    expect((labelContaining(wrapper, 'Client Secret').find('input').element as HTMLInputElement).value).toBe('')

    await submitForm(wrapper)
    const firstAuth = mocks.updateTool.mock.calls[0][1].auth
    expect(firstAuth).toEqual({
      type: 'oauth',
      tokenUrl: auth.tokenUrl,
      clientId: 'client-1',
      scope: 'read',
      audience: 'api',
      refreshSkewSeconds: 60,
    })
    expect(firstAuth).not.toHaveProperty('clientSecret')
    expect(firstAuth).not.toHaveProperty('refreshToken')
    expect(firstAuth).not.toHaveProperty('accessToken')

    await openEdit(wrapper)
    await checkOption(wrapper, '清除已保存的 Client Secret')
    await submitForm(wrapper)
    const secondAuth = mocks.updateTool.mock.calls[1][1].auth
    expect(secondAuth.clientSecret).toBe('')
    expect(secondAuth.refreshToken).toBeUndefined()
    expect(secondAuth.refreshSkewSeconds).toBe(60)
  })

  it('hints saved stdio env keys, replaces env from JSON, and clears it with null', async () => {
    const wrapper = await mountSection([
      toolFixture({
        endpoint: '',
        config: {
          mcpTransport: 'stdio',
          command: 'node',
          args: ['server.js'],
          cwd: '/opt/mcp',
          envKeys: ['API_TOKEN', 'PORT'],
          timeout: 15000,
          toolsTtlMs: 0,
        },
      }),
    ])
    await openEdit(wrapper)
    expect(wrapper.text()).toContain('已保存变量：API_TOKEN、PORT')
    expect(wrapper.text()).not.toContain('API_TOKEN=')
    expect((labelContaining(wrapper, '环境变量 config.env').find('textarea').element as HTMLTextAreaElement).value).toBe('')

    await submitForm(wrapper)
    const firstConfig = mocks.updateTool.mock.calls[0][1].config
    expect(firstConfig).not.toHaveProperty('env')
    expect(firstConfig.command).toBe('node')
    expect(firstConfig.args).toEqual(['server.js'])
    expect(firstConfig.cwd).toBe('/opt/mcp')
    expect(firstConfig.timeout).toBe(15000)
    expect(firstConfig.toolsTtlMs).toBe(0)

    await openEdit(wrapper)
    await labelContaining(wrapper, '环境变量 config.env')
      .find('textarea')
      .setValue('{"NEW_TOKEN":"xyz","PORT":"4000"}')
    await setField(wrapper, '超时 config.timeout', '')
    await setField(wrapper, '工具缓存 config.toolsTtlMs', '')
    await submitForm(wrapper)
    const secondConfig = mocks.updateTool.mock.calls[1][1].config
    expect(secondConfig.env).toEqual({ NEW_TOKEN: 'xyz', PORT: '4000' })
    expect(secondConfig.timeout).toBeNull()
    expect(secondConfig.toolsTtlMs).toBeNull()

    await openEdit(wrapper)
    await checkOption(wrapper, '清除已保存的环境变量')
    await submitForm(wrapper)
    expect(mocks.updateTool.mock.calls[2][1].config.env).toBeNull()
  })
})
