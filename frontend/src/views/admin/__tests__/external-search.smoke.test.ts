/**
 * 外部检索面板冒烟（2026-12-06 插件页签下线后）：
 * 1. 联网搜索以单列一张卡并入「模型与外部接入」，不再有插件页 / MCP 服务列表
 * 2. 卡面读已保存的搜索 / 抓取服务，启停直接落库
 * 3. 「配置」打开的是搜索 / 抓取 provider 的密钥与地址，保存时顺序与地址一起提交
 * 4. 生图与本机文件读取不再出现
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import ExternalSearchPanel from '../ExternalSearchPanel.vue'

const { listMock, setMock, configMock, saveMock, probeMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  setMock: vi.fn(),
  configMock: vi.fn(),
  saveMock: vi.fn(),
  probeMock: vi.fn(),
}))

vi.mock('@/api/adminApi', () => ({
  adminPluginsApi: {
    list: listMock,
    setEnabled: setMock,
    getConfig: configMock,
    saveConfig: saveMock,
    testProvider: probeMock,
  },
}))

vi.mock('../live', () => ({
  errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

vi.mock('@/utils/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

function webConfig() {
  const keyField = (placeholder: string) =>
    ({ key: 'apiKey', label: '密钥', type: 'password', value: '', placeholder, secret: true })
  const apiUrl = (key: string, label: string, placeholder: string) =>
    ({ key, label, type: 'text', value: '', placeholder, secret: false })
  return {
    id: 'web',
    label: '联网',
    channels: [
      { id: 'search', label: '搜索', order: ['tinyfish'], single: true },
      { id: 'fetch', label: '抓取', order: ['tinyfish'], single: true },
    ],
    providers: [
      {
        id: 'tinyfish', label: 'TinyFish', configured: true, keySource: 'env' as const,
        fields: [
          apiUrl('searchEndpoint', '搜索地址', 'https://api.search.tinyfish.ai'),
          apiUrl('fetchEndpoint', '抓取地址', 'https://api.fetch.tinyfish.ai'),
          keyField('已配置 ····abcd'),
        ],
      },
      {
        id: 'tavily', label: 'Tavily', configured: false, keySource: 'none' as const,
        fields: [
          apiUrl('searchEndpoint', '搜索地址', 'https://api.tavily.com/search'),
          apiUrl('fetchEndpoint', '抓取地址', 'https://api.tavily.com/extract'),
          keyField('未配置'),
        ],
      },
      {
        id: 'exa', label: 'Exa', configured: false, keySource: 'none' as const,
        fields: [
          apiUrl('searchEndpoint', '搜索地址', 'https://api.exa.ai/search'),
          apiUrl('fetchEndpoint', '抓取地址', 'https://api.exa.ai/contents'),
          keyField('未配置'),
        ],
      },
    ],
  }
}

async function mountPanel() {
  const wrapper = mount(ExternalSearchPanel, { global: { stubs: { teleport: true } }, attachTo: document.body })
  await flushPromises()
  await nextTick()
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  listMock.mockReset()
  setMock.mockReset()
  configMock.mockReset()
  saveMock.mockReset()
  probeMock.mockReset()
  probeMock.mockResolvedValue({ data: { data: { ok: true, detail: '搜索可达，返回 1 条', latencyMs: 320 } } })
  listMock.mockResolvedValue({ data: { data: { states: { web: true }, groups: [] } } })
  setMock.mockResolvedValue({ data: { data: { states: { web: false } } } })
  configMock.mockResolvedValue({ data: { data: { plugins: [webConfig()] } } })
  saveMock.mockImplementation(async (pluginId: string) => ({ data: { data: { plugin: { ...webConfig(), id: pluginId } } } }))
})

describe('外部检索面板', () => {
  it('单列一张卡：卡面有搜索 / 抓取服务与启停，不再出现生图或 MCP', async () => {
    const wrapper = await mountPanel()
    expect(wrapper.findAll('.xsp.mk-card')).toHaveLength(1)
    expect(wrapper.find('.xsp__head .mk-card__title').text()).toBe('联网查资料')
    // 卡头能力说明收进标题 title，正文不堆叠重复文案
    expect(wrapper.find('.xsp__head .mk-card__title').attributes('title'))
      .toContain('在目标对话与资料采集时检索、抓取外部网页')
    expect(wrapper.text()).not.toContain('在目标对话与资料采集时检索、抓取外部网页')
    const facts = wrapper.find('.xsp__facts').text()
    expect(facts).toContain('搜索')
    expect(facts).toContain('TinyFish')
    // 搜索 / 抓取选同一家时只在搜索行报一次，不重复挂一条抓取
    expect(facts).not.toContain('抓取')
    expect(facts).not.toContain('→')
    expect(wrapper.text()).not.toContain('生图')
    expect(wrapper.text()).not.toContain('MCP')
    expect(wrapper.find('.mk-switch').exists()).toBe(true)
    expect(wrapper.find('.xsp__foot .mk-btn').text()).toBe('配置')
    wrapper.unmount()
  })

  it('开关直接落库，并跟随返回状态', async () => {
    const wrapper = await mountPanel()
    await wrapper.find('.mk-switch').trigger('click')
    await flushPromises()
    expect(setMock).toHaveBeenCalledWith('web', false)
    expect(wrapper.find('.mk-switch').text()).toContain('停用')
    wrapper.unmount()
  })

  it('启停状态拉取失败时给出可见提示', async () => {
    listMock.mockRejectedValue(new Error('network down'))
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('启停状态未读取')
    // R11：状态未知不画「绿色开轨 + —」的假开关，只留中性灰占位（说明在 title / aria-label）。
    expect(wrapper.find('.mk-switch').exists()).toBe(false)
    expect(wrapper.find('.mk-switch--on').exists()).toBe(false)
    const unknown = wrapper.find('.xsp__state-unknown')
    expect(unknown.exists()).toBe(true)
    expect(unknown.text()).toBe('—')
    expect(unknown.attributes('title')).toBe('启停状态读取失败，当前值未知')
    expect(unknown.attributes('aria-label')).toBe('启停状态读取失败，当前值未知')
    expect(wrapper.text()).not.toContain('启用')
    wrapper.unmount()
  })

  it('加载中：只一处服务读取占位；启停先给中性 —，不提前亮绿色开轨', async () => {
    let resolveConfig!: (value: unknown) => void
    let resolveList!: (value: unknown) => void
    configMock.mockReturnValue(new Promise((resolve) => { resolveConfig = resolve }))
    listMock.mockReturnValue(new Promise((resolve) => { resolveList = resolve }))
    const wrapper = mount(ExternalSearchPanel, { global: { stubs: { teleport: true } }, attachTo: document.body })
    await nextTick()
    // 首帧：配置未到 → 正文「正在读取服务配置…」；启停未到 → 中性灰 —（不画开关）。
    expect(wrapper.find('.xsp__empty').text()).toBe('正在读取服务配置…')
    expect(wrapper.find('.mk-switch').exists()).toBe(false)
    expect(wrapper.find('.mk-switch--on').exists()).toBe(false)
    expect(wrapper.find('.xsp__state-unknown').text()).toBe('—')
    expect(wrapper.find('.xsp__state-unknown').attributes('title')).toBe('正在读取启停状态')
    expect(wrapper.text().match(/读取中…/g) ?? []).toHaveLength(0)

    // 配置先到、启停后到：摘要可显示，但开关仍不提前画（否则会先亮绿再翻成真实状态）。
    resolveConfig({ data: { data: { plugins: [webConfig()] } } })
    await flushPromises()
    await nextTick()
    expect(wrapper.find('.xsp__facts').text()).toContain('TinyFish')
    expect(wrapper.find('.mk-switch').exists()).toBe(false)
    expect(wrapper.find('.xsp__state-unknown').attributes('title')).toBe('正在读取启停状态')

    // 启停真值落地（启用）后才渲染带可见状态词的开关。
    resolveList({ data: { data: { states: { web: true }, groups: [] } } })
    await flushPromises()
    await nextTick()
    expect(wrapper.find('.xsp__state-unknown').exists()).toBe(false)
    expect(wrapper.find('.mk-switch').exists()).toBe(true)
    expect(wrapper.find('.mk-switch').classes()).toContain('mk-switch--on')
    expect(wrapper.find('.mk-switch').text()).toContain('启用')
    wrapper.unmount()
  })

  it('卡面直接测当前服务：按通道选择去重、成功给绿色读数', async () => {
    const wrapper = await mountPanel()
    const testBtn = wrapper.findAll('.xsp__foot button').find((b) => b.text() === '测试')!
    await testBtn.trigger('click')
    await flushPromises()
    expect(probeMock).toHaveBeenCalledTimes(1)
    expect(probeMock).toHaveBeenCalledWith('web', 'tinyfish')
    const result = wrapper.find('.xsp__probe')
    expect(result.classes()).toContain('is-ok')
    expect(result.text()).toContain('TinyFish')
    expect(result.text()).toContain('320ms')
    wrapper.unmount()
  })

  it('卡面测试失败时原样回显上游错误', async () => {
    probeMock.mockResolvedValue({ data: { data: { ok: false, detail: '401 invalid api key', latencyMs: 12 } } })
    const wrapper = await mountPanel()
    await wrapper.findAll('.xsp__foot button').find((b) => b.text() === '测试')!.trigger('click')
    await flushPromises()
    const result = wrapper.find('.xsp__probe')
    expect(result.classes()).toContain('is-bad')
    expect(result.text()).toContain('401 invalid api key')
    wrapper.unmount()
  })

  it('配置弹窗：搜索 / 抓取都单档，无说明文字与主备标签，密钥排第一列', async () => {
    const wrapper = await mountPanel()
    await wrapper.find('.xsp__foot .mk-btn').trigger('click')
    await flushPromises()
    const dialog = wrapper.find('[role="dialog"][aria-label="联网搜索服务配置"]')
    expect(dialog.exists()).toBe(true)
    expect(dialog.text()).toContain('联网搜索 · 服务配置')
    expect(dialog.findAll('.xsp-row')).toHaveLength(2)
    for (const row of dialog.findAll('.xsp-row')) {
      expect(row.findAll('.mk-select')).toHaveLength(1)
      expect(row.text()).not.toContain('主用')
      expect(row.text()).not.toContain('备用')
    }
    // 2026-12-18 用户：不要解释说明文字，也不要抓取「主用 / 备用」
    expect(dialog.findAll('.xsp-sec__hint')).toHaveLength(0)
    expect(dialog.text()).not.toContain('搜索只选一家')
    expect(dialog.text()).not.toContain('测试使用已保存的密钥与地址')
    expect(dialog.text()).not.toContain('设为主用')
    const cards = dialog.findAll('.xsp-provider')
    // 当前搜索 / 抓取都选 TinyFish → 只展开它的密钥与地址；改抓取为 Tavily 时才多出 Tavily 卡
    expect(cards.map((c) => c.find('.xsp-provider__name').text())).toEqual(['TinyFish'])
    expect(cards.every((c) => c.findAll('input').length === 3)).toBe(true)
    expect(cards[0].findAll('input')[0].attributes('type')).toBe('password')
    expect((cards[0].findAll('input')[1].element as HTMLInputElement).value).toBe('https://api.search.tinyfish.ai')
    expect(cards[0].find('.mk-link').exists()).toBe(true) // 测试按钮
    wrapper.unmount()
  })

  it('抓取也选一家：切换抓取服务、改端点后一起提交单档顺序', async () => {
    const wrapper = await mountPanel()
    await wrapper.find('.xsp__foot .mk-btn').trigger('click')
    await flushPromises()
    const dialog = () => wrapper.find('[role="dialog"][aria-label="联网搜索服务配置"]')
    const fetchSelect = dialog().findAll('.xsp-row')[1].find('.mk-select')
    await fetchSelect.find('button.mk-select__trigger').trigger('click')
    const tavilyOpt = fetchSelect.findAll('.mk-listbox-opt').find((o) => o.text() === 'Tavily')!
    await tavilyOpt.trigger('click')
    await nextTick()
    await flushPromises()
    const cards = dialog().findAll('.xsp-provider')
    expect(cards.map((c) => c.find('.xsp-provider__name').text())).toEqual(['TinyFish', 'Tavily'])
    await cards[1].findAll('input')[1].setValue('https://proxy.example/search')
    await dialog().findAll('button').find((b) => b.text() === '保存')!.trigger('click')
    await flushPromises()
    expect(saveMock).toHaveBeenCalledWith(
      'web',
      { tavily: { searchEndpoint: 'https://proxy.example/search' } },
      { search: ['tinyfish'], fetch: ['tavily'] },
    )
    wrapper.unmount()
  })

  it('服务配置读取失败时保留错误提示，不把空列表说成未配置', async () => {
    configMock.mockRejectedValue(new Error('backend down'))
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('backend down')
    expect(wrapper.text()).toContain('服务配置读取失败')
    expect(wrapper.find('.xsp__error').exists()).toBe(true)
    // 配置没读到时不借绿色开关冒充健康：仍是中性占位，说明指向配置失败。
    expect(wrapper.find('.mk-switch').exists()).toBe(false)
    expect(wrapper.find('.xsp__state-unknown').attributes('title')).toBe('服务配置读取失败，暂无法确认启停状态')
    wrapper.unmount()
  })
})

/**
 * 2026-12-12 用户「这个页面对齐的问题，右下角启用为什么有个灰色」：
 * 1. 联网搜索是系统设置页唯一带图标的卡头——标题被推到 x=153（其它卡在 101），
 *    卡头也高 4px；对齐靠「卡头/正文/foot 同一 16px 内衬」，不靠图标占位。
 * 2. 开态轨道 28% 混色算出来是 #b3d2c1 的灰绿，肉眼读成「浅灰」；至少一半绿才认得出开。
 */
describe('系统设置对齐与开关开态辨识度', () => {
  const xspSource = readFileSync(resolve(process.cwd(), 'src/views/admin/ExternalSearchPanel.vue'), 'utf8')
  const switchSource = readFileSync(resolve(process.cwd(), 'src/components/mk/MkSwitch.vue'), 'utf8')

  it('联网搜索卡头不挂独立图标，并与全页卡片共用 mk-card__head 的 12px 16px 内衬', () => {
    expect(xspSource).not.toContain('xsp__glyph')
    expect(xspSource).not.toContain('lucide-vue-next')
    expect(xspSource).not.toContain('xsp__step')
    expect(xspSource).toContain('.xsp { padding: 0; }')
    expect(xspSource).toContain('class="xsp__row mk-card__head"')
    expect(xspSource).toContain('padding: 12px 16px;')
    expect(xspSource).not.toContain('padding: 13px 18px;')
  })

  it('开态轨道绿色占比不低于 50%，不再读成浅灰', () => {
    const track = switchSource.match(/--mk-switch-track-on: color-mix\(in srgb, var\(--mk-green\) (\d+)%/)
    expect(track).not.toBeNull()
    expect(Number(track![1])).toBeGreaterThanOrEqual(50)
    const warn = switchSource.match(/--mk-switch-track-warn: color-mix\(in srgb, var\(--mk-amber\) (\d+)%/)
    expect(Number(warn![1])).toBeGreaterThanOrEqual(50)
  })
})

describe('模型槽位内衬与卡头同宽', () => {
  const infraSource = readFileSync(resolve(process.cwd(), 'src/views/admin/InfraModelsPanel.vue'), 'utf8')
  it('三列槽位是外层卡的内部分区（不再是三张 mk-card），左右 16px 与卡头标题同一左缘', () => {
    expect(infraSource).toContain('v-for="g in groups"') // 保留三组渲染
    expect(infraSource).toContain('class="mpp-eng"')
    expect(infraSource).not.toContain('class="mk-card mpp-eng"')
    const face = infraSource.match(/\.mpp-eng__face \{[\s\S]*?\}/)
    expect(face).not.toBeNull()
    expect(face![0]).toContain('padding: 10px 0 0;')
    expect(infraSource).toContain('padding: 14px 16px;')
  })
})
