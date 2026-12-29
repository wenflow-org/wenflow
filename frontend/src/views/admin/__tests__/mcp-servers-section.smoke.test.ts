import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  createTool: vi.fn(),
  updateTool: vi.fn(),
  removeTool: vi.fn(),
  testTool: vi.fn(),
  listMcpTools: vi.fn(),
}))

vi.mock('../../../api/admin/ops', () => ({
  adminMcpApi: mocks,
}))

import McpServersSection from '../McpServersSection.vue'

describe('McpServersSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.list.mockResolvedValue({
      data: {
        data: {
          tools: [
            {
              id: 'docs-mcp',
              name: '文档检索',
              transport: 'mcp',
              endpoint: 'https://mcp.example.com',
              enabled: true,
              hasApiKey: true,
            },
          ],
        },
      },
    })
    mocks.listMcpTools.mockResolvedValue({
      data: { data: { tools: [{ name: 'searchDocs', description: 'Search docs' }] } },
    })
  })

  it('loads and displays configured MCP servers and discovers tools', async () => {
    const wrapper = mount(McpServersSection, { global: { stubs: { Teleport: true } } })
    await flushPromises()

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
})
