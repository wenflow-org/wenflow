/**
 * 向量 / 重排 / 决策能力槽位（2×2 槽位矩阵 + 单层统一配置抽屉）：
 * 1. 支持 #primary-slot 与 3 张辅助槽位卡组成 2×2 网格，窄屏退为单列；
 * 2. 多模型池时卡面提供内联下拉直接切换默认模型；
 * 3. 模型池、运行参数与连接设置收拢在单层 AdminDetailDrawer 内，无抽屉套抽屉；
 * 4. 暴露 openDrawer / testAllActive 并向宿主 emit summary-change。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import InfraModelsPanel from '../InfraModelsPanel.vue'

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

function mountPanel(withPrimarySlot = false) {
  return mount(InfraModelsPanel, {
    global: { stubs: { teleport: true } },
    slots: withPrimarySlot ? { 'primary-slot': '<div class="test-primary-slot">LLM</div>' } : undefined,
  })
}

function cards(wrapper: ReturnType<typeof mountPanel>) {
  return wrapper.findAll('.mpp-eng')
}

async function openConfigDrawer(wrapper: ReturnType<typeof mountPanel>, index: number, tab: 'models' | 'connection' = 'models') {
  const btn = cards(wrapper)[index].findAll('button').find((b) => b.text() === '配置')
  expect(btn, '卡面应有「配置」').toBeTruthy()
  await btn!.trigger('click')
  await flushPromises()
  if (tab === 'connection') {
    const connTab = wrapper.findAll('.mpp-drawer-tab').find((b) => b.text() === '连接设置')
    expect(connTab).toBeTruthy()
    await connTab!.trigger('click')
    await flushPromises()
  }
  const modals = wrapper.findAll('.infra-cfg-modal')
  expect(modals).toHaveLength(1)
  return modals[0]
}

function poolRows(wrapper: ReturnType<typeof mountPanel>) {
  return wrapper.findAll('.mpp-pool__row')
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

describe('InfraModelsPanel · 2×2 能力槽位与单层抽屉', () => {
  it('渲染三张槽位卡并支持 #primary-slot 前置注入', async () => {
    const wrapper = mountPanel(true)
    await flushPromises()

    expect(wrapper.find('.test-primary-slot').exists()).toBe(true)
    const list = cards(wrapper)
    expect(list).toHaveLength(3)
    expect(list.map((c) => c.find('.mk-card__title').text())).toEqual(['向量模型', '重排模型', '决策模型'])
    expect(list[0].text()).toContain('Embedding')
    expect(list[1].text()).toContain('Reranker')
    expect(list[2].text()).toContain('Decision')
    // 「按需」是用法不是健康度：卡头只挂健康度徽标（2026-12-08 外部走查 V-2）；
    // 2026-12-09 文案降噪：用法句不再占卡面一行，改挂标题 title（悬停/读屏可达）
    expect(list[2].find('.mk-card__title').attributes('title')).toContain('按需启用')
    expect(list[2].find('.mpp-eng__id').text()).not.toContain('按需')

    expect(list[0].find('.mk-card__head .mk-badge').text()).toBe('已就绪')
    expect(list[0].find('.mpp-eng__mode').text()).toBe('独立通道')
    expect(list[1].find('.mpp-eng__mode').text()).toBe('跟随主通道')
    expect(list[0].find('.mpp-eng__host').text()).toBe('gw.example')
    expect(list[1].find('.mpp-eng__host').text()).toBe('newapi.wenflow.org')
    expect(list[2].find('.mpp-eng__host').text()).toBe('decision.startlux.com')
    expect(list[0].find('.mpp-eng__acts--face').findAll('button').map((b) => b.text()))
      .toEqual(['测试', '配置', '添加模型'])
    expect(list[2].find('.mpp-eng__acts--face').findAll('button').map((b) => b.text()))
      .toEqual(['测试', '配置'])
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
    // 2026-12-09 降噪：host 行那颗状态点退役，状态只在卡头徽标上说一次
    expect(card.find('.mk-card__head .mk-badge').classes()).toContain('mk-badge--warn')
    expect(card.find('.mpp-eng__dot').exists()).toBe(false)
    expect(card.find('.mpp-eng__acts--face').findAll('button').map((b) => b.text()))
      .toEqual(['配置', '添加模型'])
    wrapper.unmount()
  })

  it('没填地址的「未配置」走 warn（该配没配），决策模型走 muted（可选能力），两者不再同权重', async () => {
    const data = view()
    data.embedding.configured = false
    data.embedding.endpoint = ''
    data.rerank.configured = false
    data.rerank.endpoint = ''
    data.decision.configured = false
    data.decision.endpoint = ''
    getMock.mockResolvedValue({ data: { data } })
    const wrapper = mountPanel()
    await flushPromises()
    const [emb, rer, dec] = cards(wrapper)
    // 向量 / 重排没配会让主链降级 → warn
    expect(emb.find('.mk-card__head .mk-badge').text()).toBe('未配置')
    expect(emb.find('.mk-card__head .mk-badge').classes()).toContain('mk-badge--warn')
    expect(rer.find('.mk-card__head .mk-badge').classes()).toContain('mk-badge--warn')
    // 决策是可选能力，没配属设计如此 → muted，且标题 title 已说明「按需 / 不影响主链」
    expect(dec.find('.mk-card__head .mk-badge').classes()).toContain('mk-badge--muted')
    expect(dec.find('.mk-card__title').attributes('title')).toContain('不影响平台主链')
    wrapper.unmount()
  })

  it('多模型池时卡面提供内联下拉，切换直接保存默认模型', async () => {
    getMock.mockResolvedValue({ data: { data: pooledView() } })
    updateMock.mockResolvedValue({
      data: { data: { ...pooledView(), embedding: { ...pooledView().embedding, model: 'text-embedding-3-large' } } },
    })
    const wrapper = mountPanel()
    await flushPromises()

    // 2026-12-09：原生 select 换成 MkSelect（自绘 listbox），交互改为「开触发器 → 点选项」
    const select = cards(wrapper)[0].find('.mpp-eng__select .mk-select')
    expect(select.exists()).toBe(true)
    await select.find('button.mk-select__trigger').trigger('click')
    const target = select.findAll('.mk-listbox-opt').find((o) => o.text().includes('text-embedding-3-large'))!
    expect(target).toBeTruthy()
    await target.trigger('click')
    await flushPromises()

    expect(updateMock).toHaveBeenCalledWith({
      embedding: {
        models: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'text-embedding-3-large'],
        model: 'text-embedding-3-large',
      },
    })
    wrapper.unmount()
  })

  it('单层居中配置弹窗：内含模型池、内联参数表单与连接设置切换', async () => {
    getMock.mockResolvedValue({ data: { data: pooledView() } })
    const wrapper = mountPanel()
    await flushPromises()
    const drawer = await openConfigDrawer(wrapper, 0, 'models')
    // 与 ModelEditorDialog 同形（能力名 + 设置 · 模型 ID），不再写空泛的「· 配置」
    expect(drawer.find('.mk-modal__title').text()).toContain('向量模型设置 · BAAI/bge-large-zh-v1.5')

    const list = poolRows(wrapper)
    expect(list).toHaveLength(3)
    expect(list.map((r) => r.find('.mpp-eng__model').text()))
      .toEqual(['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'text-embedding-3-large'])
    expect(list[1].find('.mk-badge--default-soft').text()).toBe('默认')

    // 内联运行参数表单在同一个抽屉内，无需第三层弹窗
    expect(drawer.find('.infra-id--locked').element).toBeTruthy()
    expect((drawer.find('.infra-id--locked').element as HTMLInputElement).value).toBe('BAAI/bge-large-zh-v1.5')

    // 默认行删除置灰
    await list[1].find('.mk-menu__btn').trigger('click')
    await flushPromises()
    expect(poolRows(wrapper)[1].find('.mk-menu__item--danger').attributes('disabled')).toBeDefined()

    // 切换到连接设置分段仍保持单层弹窗
    await drawer.findAll('.mpp-drawer-tab').find((b) => b.text() === '连接设置')!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.infra-cfg-modal')).toHaveLength(1)
    const modal = wrapper.find('.infra-cfg-modal')
    expect(modal.find('.infra-own').exists()).toBe(true)
    expect(modal.findAll('.mk-modal__foot button').some((b) => b.text() === '保存连接')).toBe(true)
    wrapper.unmount()
  })

  it('内联参数保存：按池子整体回传显示名称与参数', async () => {
    const data = pooledView()
    data.embedding.labels = { 'BAAI/bge-m3': '通用向量' }
    getMock.mockResolvedValue({ data: { data } })
    updateMock.mockResolvedValue({ data: { data } })
    const wrapper = mountPanel()
    await flushPromises()

    const drawer = await openConfigDrawer(wrapper, 0, 'models')
    const inputs = drawer.findAll('input')
    // inputs[0] = locked model id, inputs[1] = label
    await inputs[1].setValue('主力向量')
    await drawer.findAll('button').find((b) => b.text() === '保存参数')!.trigger('click')
    await flushPromises()

    expect(updateMock).toHaveBeenCalledWith({
      embedding: {
        models: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'text-embedding-3-large'],
        model: 'BAAI/bge-large-zh-v1.5',
        labels: { 'BAAI/bge-m3': '通用向量', 'BAAI/bge-large-zh-v1.5': '主力向量' },
        timeoutMs: 20000,
        batchSize: 32,
        dimensions: 1024,
      },
    })
    wrapper.unmount()
  })

  it('卡面直接点「＋ 添加模型」打开清单弹窗，勾选只写模型池', async () => {
    pullMock.mockResolvedValue({
      data: {
        data: {
          models: ['BAAI/bge-m3', 'text-embedding-3-large'],
          modelOptions: [
            { id: 'BAAI/bge-m3', inferredType: 'embedding' },
            { id: 'text-embedding-3-large', inferredType: 'embedding' },
          ],
        },
      },
    })
    const wrapper = mountPanel()
    await flushPromises()

    const addBtn = cards(wrapper)[0].findAll('button').find((b) => b.text() === '添加模型')
    await addBtn!.trigger('click')
    await flushPromises()

    const row = wrapper.findAll('.pmd-row').find((r) => r.text().includes('text-embedding-3-large'))
    expect(row).toBeTruthy()
    await row!.find('input[type="checkbox"]').setValue(true)
    await wrapper.findAll('.mk-modal__foot button').find((b) => b.text().includes('确认引入'))!.trigger('click')
    await flushPromises()

    expect(updateMock).toHaveBeenCalledWith({
      embedding: {
        models: ['BAAI/bge-m3', 'text-embedding-3-large'],
        model: 'BAAI/bge-m3',
      },
    })
    wrapper.unmount()
  })

  it('暴露 testAllActive 并发测试全部已配置槽位并同步 summary-change', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.emitted('summary-change')).toBeTruthy()
    const vm = wrapper.vm as unknown as {
      testAllActive: () => Promise<Record<'embedding' | 'rerank' | 'decision', { ok: boolean }>>
    }
    const res = await vm.testAllActive()
    expect(res.embedding.ok).toBe(true)
    expect(res.rerank.ok).toBe(true)
    expect(res.decision.ok).toBe(true)
    expect(testMock).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })


})
