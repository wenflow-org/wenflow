/**
 * 向量 / 重排 / 决策辅助运行时（2026-12-03 三列收口）：
 * 1. 三张等宽卡只回答「接在哪 / 状态 / 当前模型 / 下一步」；
 * 2. 模型池（切换、增删、配置、连接）收进右侧 AdminDetailDrawer；
 * 3. 默认模型删除置灰，删除统一进行尾 ⋯；
 * 4. 添加模型仍复用 PullModelsDialog，连接仍只写连接字段。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import InfraModelsPanel from '../InfraModelsPanel.vue'
import InfraModelsPanelSource from '../InfraModelsPanel.vue?raw'

const { getMock, testMock, updateMock, pullMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  testMock: vi.fn(),
  updateMock: vi.fn(),
  pullMock: vi.fn(),
}))

vi.mock('@/api/adminApi', () => ({
  adminInfraModelsApi: {
    get: getMock,
    test: testMock,
    update: updateMock,
    pull: pullMock,
  },
}))

const { askConfirmMock } = vi.hoisted(() => ({ askConfirmMock: vi.fn(async () => true) }))
vi.mock('../useConfirm', () => ({ askConfirm: askConfirmMock }))

function view(mode: { embedding?: 'inherit' | 'own'; rerank?: 'inherit' | 'own' } = {}) {
  return {
    required: true,
    platformBaseUrl: 'https://newapi.wenflow.org',
    warnings: [],
    embedding: {
      kind: 'embedding',
      provider: 'bge',
      connectionMode: mode.embedding ?? 'own',
      endpoint: 'https://gw.example/v1/embeddings',
      model: 'BAAI/bge-m3',
      models: ['BAAI/bge-m3'],
      labels: {} as Record<string, string>,
      apiKeyEnv: 'EMBEDDING_API_KEY',
      timeoutMs: 20000,
      batchSize: 32,
      dimensions: 1024,
      configured: true,
      configSource: 'db',
      keySource: 'db',
      keyHint: '····test',
    },
    rerank: {
      kind: 'rerank',
      provider: 'bge',
      connectionMode: mode.rerank ?? 'inherit',
      endpoint: 'https://newapi.wenflow.org/v1/rerank',
      model: 'BAAI/bge-reranker-v2-m3',
      models: ['BAAI/bge-reranker-v2-m3'],
      labels: {} as Record<string, string>,
      apiKeyEnv: 'RERANK_API_KEY',
      timeoutMs: 20000,
      batchSize: null,
      dimensions: null,
      configured: true,
      configSource: 'db',
      keySource: 'platform',
      keyHint: null,
    },
    decision: {
      kind: 'decision',
      provider: 'startlux',
      connectionMode: 'own',
      endpoint: 'https://decision.startlux.com/v1/systemone',
      model: 'startlux-decision-27b-autothink',
      models: ['startlux-decision-27b-autothink'],
      labels: {} as Record<string, string>,
      apiKeyEnv: 'STARTLUX_DECISION_API_KEY',
      timeoutMs: 8000,
      batchSize: null,
      dimensions: null,
      authStyle: 'bearer',
      required: false,
      configured: true,
      configSource: 'db',
      keySource: 'db',
      keyHint: '····test',
    },
  }
}

function pooledView() {
  const data = view()
  data.embedding.models = ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'text-embedding-3-large']
  data.embedding.model = 'BAAI/bge-large-zh-v1.5'
  return data
}

function mountPanel() {
  return mount(InfraModelsPanel, { global: { stubs: { teleport: true } } })
}

function cards(wrapper: ReturnType<typeof mountPanel>) {
  return wrapper.findAll('.mpp-eng')
}

async function openManage(wrapper: ReturnType<typeof mountPanel>, index: number) {
  const btn = cards(wrapper)[index].findAll('button').find((b) => b.text() === '管理')
  expect(btn, '卡面应有「管理」').toBeTruthy()
  await btn!.trigger('click')
  await flushPromises()
  return wrapper.find('.admin-drawer')
}

function poolRows(wrapper: ReturnType<typeof mountPanel>) {
  return wrapper.findAll('.mpp-pool__row')
}

async function openAdd(wrapper: ReturnType<typeof mountPanel>, index: number) {
  await openManage(wrapper, index)
  const add = wrapper.find('.admin-drawer__foot').findAll('button').find((b) => b.text() === '＋ 添加模型')
  expect(add, '管理抽屉底栏应有「＋ 添加模型」').toBeTruthy()
  await add!.trigger('click')
  await flushPromises()
}

async function openConn(wrapper: ReturnType<typeof mountPanel>, index: number) {
  await openManage(wrapper, index)
  const edit = wrapper.find('.admin-drawer').findAll('button').find((b) => b.text() === '编辑连接')
  expect(edit, '管理抽屉应有「编辑连接」').toBeTruthy()
  await edit!.trigger('click')
  await flushPromises()
  const drawers = wrapper.findAll('.admin-drawer')
  expect(drawers.length).toBe(2)
  return drawers[1]
}

async function openConfig(wrapper: ReturnType<typeof mountPanel>, index: number, row = 0) {
  await openManage(wrapper, index)
  const btn = poolRows(wrapper)[row].findAll('button').find((b) => b.text() === '配置')
  expect(btn).toBeTruthy()
  await btn!.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  getMock.mockReset()
  testMock.mockReset()
  updateMock.mockReset()
  pullMock.mockReset()
  askConfirmMock.mockReset()
  askConfirmMock.mockResolvedValue(true)
  getMock.mockResolvedValue({ data: { data: view() } })
  testMock.mockResolvedValue({
    data: { data: { ok: true, model: 'BAAI/bge-m3', latencyMs: 120, dimensions: 1024 } },
  })
  updateMock.mockResolvedValue({ data: { data: view() } })
  pullMock.mockResolvedValue({ data: { data: { models: [] } } })
})

describe('InfraModelsPanel · 3 列辅助运行时', () => {
  it('三张等宽卡：标题、连接状态、主机、用途、当前模型、动作都在卡面', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    const list = cards(wrapper)
    expect(list).toHaveLength(3)
    expect(list.map((c) => c.find('.mk-card__title').text())).toEqual(['向量模型', '重排模型', '决策模型'])
    expect(list[0].text()).toContain('Embedding')
    expect(list[1].text()).toContain('Reranker')
    expect(list[2].text()).toContain('Decision')
    expect(list[2].text()).toContain('可选')

    // 卡头状态：已配置 = 已就绪；连接归属留在正文的连接行
    expect(list[0].find('.mk-card__head .mk-badge').text()).toBe('已就绪')
    expect(list[0].find('.mpp-eng__mode').text()).toBe('独立连接')
    expect(list[1].find('.mpp-eng__mode').text()).toBe('跟随全局')
    // 真实主机名，不带协议与路径
    expect(list[0].find('.mpp-eng__host').text()).toBe('gw.example')
    expect(list[1].find('.mpp-eng__host').text()).toBe('newapi.wenflow.org')
    expect(list[2].find('.mpp-eng__host').text()).toBe('decision.startlux.com')
    // 一句用途
    expect(list[0].text()).toContain('语义召回与相似度检索的向量化入口')
    expect(list[1].text()).toContain('召回结果的二次排序')
    expect(list[2].text()).toContain('守门与判定类调用的轻量推理')
    // 当前模型 + 软默认徽章；池子不铺在卡面
    expect(list[0].find('.mpp-eng__current').text()).toContain('BAAI/bge-m3')
    expect(list[0].find('.mk-badge--default-soft').text()).toBe('默认')
    expect(wrapper.findAll('.mpp-pool__row')).toHaveLength(0)
    // 动作顺序与对话模型表一致：配置 / 测试 / 管理
    expect(list[0].find('.mpp-eng__acts--face').findAll('button').map((b) => b.text()))
      .toEqual(['配置', '测试', '管理'])
    expect(wrapper.find('.mpp-eng input').exists()).toBe(false)
    wrapper.unmount()
  })

  it('未配置连接：卡头写「缺密钥」，测试按钮不渲染', async () => {
    const data = view()
    data.embedding.configured = false
    getMock.mockResolvedValue({ data: { data } })
    const wrapper = mountPanel()
    await flushPromises()
    const card = cards(wrapper)[0]
    expect(card.find('.mk-card__head .mk-badge').text()).toBe('缺密钥')
    expect(card.find('.mpp-eng__dot--warn').exists()).toBe(true)
    expect(card.find('.mpp-eng__acts--face').findAll('button').map((b) => b.text()))
      .toEqual(['配置', '管理'])
    wrapper.unmount()
  })

  it('模型池收进抽屉：默认徽章、行内动作、删除菜单', async () => {
    getMock.mockResolvedValue({ data: { data: pooledView() } })
    const wrapper = mountPanel()
    await flushPromises()
    const drawer = await openManage(wrapper, 0)
    expect(drawer.find('.admin-drawer__title').text()).toContain('向量模型 · 模型池')

    const list = poolRows(wrapper)
    expect(list).toHaveLength(3)
    expect(list.map((r) => r.find('.mpp-eng__model').text()))
      .toEqual(['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'text-embedding-3-large'])
    expect(list.map((r) => r.find('.mk-badge--default-soft').exists())).toEqual([false, true, false])
    expect(list[1].find('.mk-badge--default-soft').text()).toBe('默认')

    expect(list[0].find('.mpp-pool__acts').findAll('.mk-link').map((b) => b.text()))
      .toEqual(['设为默认', '配置', '测试'])
    expect(list[1].find('.mpp-pool__acts').findAll('.mk-link').map((b) => b.text()))
      .toEqual(['配置', '测试'])
    expect(list[0].find('.mk-menu__btn').exists()).toBe(true)
    await list[1].find('.mk-menu__btn').trigger('click')
    await flushPromises()
    expect(list[1].find('.mk-menu__item--danger').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('切换默认：只提交模型池与启用项，连接与参数原样不动', async () => {
    getMock.mockResolvedValue({ data: { data: pooledView() } })
    updateMock.mockResolvedValue({ data: { data: { ...pooledView(), embedding: { ...pooledView().embedding, model: 'BAAI/bge-m3' } } } })
    const wrapper = mountPanel()
    await flushPromises()
    await openManage(wrapper, 0)
    await poolRows(wrapper)[2].findAll('button').find((b) => b.text() === '设为默认')!.trigger('click')
    await flushPromises()
    expect(updateMock).toHaveBeenCalledWith({
      embedding: {
        models: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'text-embedding-3-large'],
        model: 'text-embedding-3-large',
      },
    })
    wrapper.unmount()
  })

  it('删除备选：走 ⋯ 菜单与确认，默认项保持不变', async () => {
    getMock.mockResolvedValue({ data: { data: pooledView() } })
    updateMock.mockResolvedValue({ data: { data: pooledView() } })
    const wrapper = mountPanel()
    await flushPromises()
    await openManage(wrapper, 0)
    const row = poolRows(wrapper)[2]
    await row.find('.mk-menu__btn').trigger('click')
    await flushPromises()
    await row.find('.mk-menu__item--danger').trigger('click')
    await flushPromises()
    expect(askConfirmMock).toHaveBeenCalledTimes(1)
    expect(updateMock.mock.calls[0][0].embedding).toEqual({
      models: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5'],
      model: 'BAAI/bge-large-zh-v1.5',
    })
    wrapper.unmount()
  })

  it('添加模型：抽屉底栏开同一张清单弹窗，只写模型池', async () => {
    pullMock.mockResolvedValue({
      data: { data: { models: ['BAAI/bge-m3', 'deepseek-v4.1-flash', 'BAAI/bge-reranker-v2-m3'] } },
    })
    const wrapper = mountPanel()
    await flushPromises()
    await openAdd(wrapper, 0)

    expect(pullMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'embedding' }))
    expect(wrapper.find('.pmd .mk-modal__title').text()).toBe('添加向量模型（Embedding）')
    // 默认只看未添加；已挂的 bge-m3 沉到「全部」
    expect(wrapper.findAll('.pmd-row')).toHaveLength(0)
    await wrapper.findAll('.pmd-view .mk-seg__item').find((b) => b.text().startsWith('全部'))!.trigger('click')
    expect(wrapper.findAll('.pmd-row .pmd-row__id').map((r) => r.text())).toEqual(['BAAI/bge-m3'])
    expect(wrapper.find('.pmd input[type="checkbox"]').exists()).toBe(true)
    expect(wrapper.find('.pmd-manual').exists()).toBe(false)
    wrapper.unmount()
  })

  it('勾选引入：以最新池子为基准，连接字段不参与本次补丁', async () => {
    pullMock.mockResolvedValue({ data: { data: { models: ['BAAI/bge-large-zh-v1.5'] } } })
    const wrapper = mountPanel()
    await flushPromises()
    await openAdd(wrapper, 0)
    await wrapper.find('.pmd-row input[type="checkbox"]').setValue(true)
    await flushPromises()
    await wrapper.findAll('.pmd button').find((b) => b.text() === '确认引入')!.trigger('click')
    await flushPromises()
    expect(updateMock).toHaveBeenCalledWith({
      embedding: {
        models: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5'],
        model: 'BAAI/bge-m3',
      },
    })
    wrapper.unmount()
  })

  it('配置弹层：模型 ID 只读、显示名称可填，连接不在这里', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await openConfig(wrapper, 0, 0)
    const dlg = wrapper.find('.mk-modal')
    /* 2026-12-05 走查：标题形态对齐对话模型的「模型设置 · <id>」——只写「配置向量模型」
       时，同时开两个弹层分不清在改哪个模型。 */
    expect(dlg.text()).toContain('向量模型设置 · BAAI/bge-m3')
    expect((dlg.find('.infra-id--locked').element as HTMLInputElement).disabled).toBe(true)
    expect(dlg.findAll('input').some((i) => i.attributes('placeholder') === '默认跟随模型 ID')).toBe(true)
    expect(dlg.find('.pmd').exists()).toBe(false)
    expect(dlg.text()).not.toContain('服务地址')
    wrapper.unmount()
  })

  it('显示名称保存：按池子整体回传，卡面当前模型不受影响', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await openConfig(wrapper, 0, 0)
    const dlg = wrapper.find('.mk-modal')
    await dlg.findAll('input').find((i) => i.attributes('placeholder') === '默认跟随模型 ID')!.setValue('BGE 向量')
    await dlg.findAll('button').find((b) => b.text() === '保存')!.trigger('click')
    await flushPromises()
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({
      embedding: expect.objectContaining({
        models: ['BAAI/bge-m3'],
        model: 'BAAI/bge-m3',
        labels: { 'BAAI/bge-m3': 'BGE 向量' },
      }),
    }))
    wrapper.unmount()
  })

  it('连接抽屉：独立地址填根路径，保存只提交连接字段', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const drawer = await openConn(wrapper, 0)
    const endpoint = drawer.findAll('input').find((i) => i.attributes('placeholder') === 'https://api.example.com')!
    await endpoint.setValue('https://embed.example.com')
    await drawer.findAll('button').find((b) => b.text() === '保存连接')!.trigger('click')
    await flushPromises()
    expect(updateMock).toHaveBeenCalledWith({
      embedding: {
        connectionMode: 'own',
        endpoint: 'https://embed.example.com/v1/embeddings',
      },
    })
    wrapper.unmount()
  })

  it('沿用对话卡：连接抽屉只说明取哪条地址，不出现独立地址输入', async () => {
    getMock.mockResolvedValue({ data: { data: view({ rerank: 'inherit' }) } })
    const wrapper = mountPanel()
    await flushPromises()
    const drawer = await openConn(wrapper, 1)
    expect(drawer.text()).toContain('地址与密钥取对话卡')
    expect(drawer.text()).toContain('https://newapi.wenflow.org')
    expect(drawer.findAll('input').some((i) => i.attributes('placeholder') === 'https://api.example.com')).toBe(false)
    wrapper.unmount()
  })

  it('决策卡连接：provider / 端点 / 模型 / 密钥一起写回', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const drawer = await openConn(wrapper, 2)
    const endpoint = drawer.findAll('input').find((i) => i.attributes('title') === 'https://decision.startlux.com/v1/systemone')
      ?? drawer.findAll('input').find((i) => i.attributes('placeholder')?.includes('decision.startlux.com'))
    expect(endpoint).toBeTruthy()
    await endpoint!.setValue('https://decision.example.com/v1/systemone')
    await drawer.find('input[type="password"]').setValue('sk-decision')
    await drawer.findAll('button').find((b) => b.text() === '保存连接')!.trigger('click')
    await flushPromises()
    expect(updateMock).toHaveBeenCalledWith({
      decision: expect.objectContaining({
        provider: 'startlux',
        endpoint: 'https://decision.example.com/v1/systemone',
        model: 'startlux-decision-27b-autothink',
        apiKey: 'sk-decision',
        authStyle: 'bearer',
      }),
    })
    wrapper.unmount()
  })

  it('空池：卡面只留「未选择模型」，管理抽屉给添加入口', async () => {
    const data = view()
    data.embedding.models = []
    data.embedding.model = ''
    getMock.mockResolvedValue({ data: { data } })
    const wrapper = mountPanel()
    await flushPromises()
    const card = cards(wrapper)[0]
    expect(card.find('.mpp-eng__model--none').text()).toBe('未选择模型')
    expect(card.find('.mpp-eng__acts--face').findAll('button').map((b) => b.text()))
      .toEqual(['配置', '管理'])
    await openManage(wrapper, 0)
    expect(wrapper.find('.mpp-pool__empty').text()).toContain('未选择模型')
    expect(wrapper.find('.admin-drawer__foot').text()).toContain('＋ 添加模型')
    wrapper.unmount()
  })

  it('逐模型测试：带该行模型 id 发请求，结果只落那一行', async () => {
    getMock.mockResolvedValue({ data: { data: pooledView() } })
    const wrapper = mountPanel()
    await flushPromises()
    await openManage(wrapper, 0)
    const row = poolRows(wrapper)[2]
    await row.findAll('button').find((b) => b.text() === '测试')!.trigger('click')
    await flushPromises()
    expect(testMock).toHaveBeenCalledWith('embedding', 'text-embedding-3-large')
    expect(poolRows(wrapper)[2].find('.mk-rowres').text()).toContain('调用通过')
    expect(poolRows(wrapper)[0].find('.mk-rowres').exists()).toBe(false)
    wrapper.unmount()
  })

  it('三列栅格：宽屏 3 列、窄屏单列', () => {
    expect(InfraModelsPanelSource).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))')
    expect(InfraModelsPanelSource).toContain('@media (max-width: 1180px)')
  })
})
