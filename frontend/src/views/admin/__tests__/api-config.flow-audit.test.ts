/**
 * 「模型与接入」专项全流程检查（2026-12-06）：
 * 1. 空态检查：首次部署全空态、有地址缺密钥态、读取失败态；
 * 2. UI 配置检查：通道与策略抽屉、URL 变更密钥提示、槽位卡内联切默认、独立主机胶囊直达、全链路自检；
 * 3. YAML 配置检查：含对话/向量/重排/决策完整预览、密钥严格脱敏、未保存拦截、路径/正文复制。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import ApiConfig from '../ApiConfig.vue'

const {
  vueRefs,
  loadLiveDataMock,
  liveFetchModelsMock,
  liveSaveApiConfigMock,
  liveSetDefaultModelMock,
  getReliabilityMock,
  updateReliabilityMock,
  resetConfigMock,
  getModelRegistryMock,
  providersGetMock,
  providerTestMock,
  infraGetMock,
  infraTestMock,
  infraUpdateMock,
  infraPullMock,
  getSkillCoverageMock,
  getSkillsMock,
  toastSuccessMock,
  toastErrorMock,
  toastInfoMock,
  copyTextMock,
} = vi.hoisted(() => ({
  vueRefs: {
    cfg: null as { value: Record<string, unknown> | null } | null,
    dataSource: null as { value: 'live' | 'mock' } | null,
    failures: null as { value: Record<string, string> } | null,
    loading: null as { value: boolean } | null,
  },
  loadLiveDataMock: vi.fn(async () => {}),
  liveFetchModelsMock: vi.fn(),
  liveSaveApiConfigMock: vi.fn(async () => {}),
  liveSetDefaultModelMock: vi.fn(async () => {}),
  getReliabilityMock: vi.fn(),
  updateReliabilityMock: vi.fn(async () => ({})),
  resetConfigMock: vi.fn(async () => ({})),
  getModelRegistryMock: vi.fn(),
  providersGetMock: vi.fn(),
  providerTestMock: vi.fn(),
  infraGetMock: vi.fn(),
  infraTestMock: vi.fn(),
  infraUpdateMock: vi.fn(),
  infraPullMock: vi.fn(),
  getSkillCoverageMock: vi.fn(),
  getSkillsMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastInfoMock: vi.fn(),
  copyTextMock: vi.fn(async () => true),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
  onBeforeRouteLeave: vi.fn(),
}))

vi.mock('../store', async () => {
  const { ref } = await import('vue')
  vueRefs.dataSource = ref<'live' | 'mock'>('live')
  return {
    dataSource: vueRefs.dataSource,
    isLive: ref(true),
  }
})

vi.mock('../live', async () => {
  const { ref } = await import('vue')
  vueRefs.cfg = ref<Record<string, unknown> | null>(null)
  vueRefs.failures = ref<Record<string, string>>({})
  vueRefs.loading = ref(false)
  return {
    liveApiConfig: vueRefs.cfg,
    liveFetchModels: liveFetchModelsMock,
    liveSaveApiConfig: liveSaveApiConfigMock,
    liveSetDefaultModel: liveSetDefaultModelMock,
    errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
    liveFailures: vueRefs.failures,
    liveLoading: vueRefs.loading,
    loadLiveData: loadLiveDataMock,
  }
})

vi.mock('@/api/adminApi', () => ({
  adminPlatformSettingsApi: {
    getReliabilitySettings: getReliabilityMock,
    updateReliabilitySettings: updateReliabilityMock,
  },
  adminApiConfigApi: {
    resetConfig: resetConfigMock,
    getModelRegistry: getModelRegistryMock,
  },
  adminModelProvidersApi: {
    get: providersGetMock,
    test: providerTestMock,
    addModels: vi.fn(),
    removeModel: vi.fn(),
  },
  adminInfraModelsApi: {
    get: infraGetMock,
    test: infraTestMock,
    update: infraUpdateMock,
    pull: infraPullMock,
  },
  adminSkillsApi: {
    getSkillModelCoverage: getSkillCoverageMock,
    getSkills: getSkillsMock,
  },
}))

vi.mock('@/utils/toast', () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
    info: toastInfoMock,
  },
}))

vi.mock('@/utils/clipboard', () => ({
  copyText: copyTextMock,
}))

vi.mock('../useConfirm', () => ({
  askConfirm: vi.fn(async () => true),
}))

function readyCfg() {
  return {
    apiUrl: 'https://newapi.wenflow.org/v1',
    apiKeyConfigured: true,
    availableModels: ['deepseek-v4.1-flash', 'agnes-3.0-flash'],
    defaultModel: 'deepseek-v4.1-flash',
    defaultEvaluationModel: 'deepseek-v4.1-flash',
    connectionStatus: 'connected',
    lastCheckedAt: '2026-12-06T03:00:00.000Z',
  }
}

function emptyCfg() {
  return {
    apiUrl: '',
    apiKeyConfigured: false,
    availableModels: [],
    defaultModel: '',
    defaultEvaluationModel: '',
    connectionStatus: 'unknown',
    lastCheckedAt: '',
  }
}

function readyProviders() {
  return {
    registry: {
      path: '/app/backend/config/llm-providers.json',
      source: 'file',
      mtimeMs: 1,
      lastError: null,
      readOnly: false,
    },
    providers: [
      {
        id: 'platform',
        name: 'Platform',
        description: null,
        enabled: true,
        recommended: true,
        endpointSource: 'inherit',
        baseUrl: 'https://newapi.wenflow.org/v1',
        apiKeyEnv: 'AI_API_KEY',
        keySource: 'db',
        keyHint: '····sk99' as string | null,
        status: 'ready',
        supportsSystemRole: true,
        models: [
          {
            id: 'deepseek-v4.1-flash',
            label: 'DeepSeek V4.1 Flash',
            tier: 'chat',
            supportsThinking: true,
            vision: true,
            reasoningEfforts: ['low', 'high', 'max'],
          },
          {
            id: 'agnes-3.0-flash',
            label: 'Agnes 3.0 Flash',
            tier: 'chat',
            supportsThinking: false,
            vision: true,
            reasoningEfforts: [],
          },
        ],
      },
    ],
  }
}

function emptyProviders() {
  const base = readyProviders()
  base.providers[0].models = []
  base.providers[0].keySource = 'none'
  base.providers[0].keyHint = null
  return base
}

function readyInfra() {
  return {
    required: true,
    platformBaseUrl: 'https://newapi.wenflow.org/v1',
    warnings: [],
    embedding: {
      kind: 'embedding',
      provider: 'bge',
      connectionMode: 'own',
      endpoint: 'https://newapi.wenflow.org/v1/embeddings',
      model: 'BAAI/bge-m3',
      models: ['BAAI/bge-m3'],
      labels: {},
      apiKeyEnv: 'EMBEDDING_API_KEY',
      timeoutMs: 20000,
      batchSize: 32,
      dimensions: 1024,
      configured: true,
      configSource: 'db',
      keySource: 'db',
      keyHint: '····emb',
    },
    rerank: {
      kind: 'rerank',
      provider: 'bge',
      connectionMode: 'inherit',
      endpoint: 'https://newapi.wenflow.org/v1/rerank',
      model: 'BAAI/bge-reranker-v2-m3',
      models: ['BAAI/bge-reranker-v2-m3'],
      labels: {},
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
      labels: {},
      apiKeyEnv: 'STARTLUX_DECISION_API_KEY',
      timeoutMs: 8000,
      batchSize: null,
      dimensions: null,
      authStyle: 'bearer',
      required: false,
      configured: true,
      configSource: 'db',
      keySource: 'db',
      keyHint: '····dec',
    },
  }
}

function emptyInfra() {
  return {
    required: true,
    platformBaseUrl: '',
    warnings: [],
    embedding: {
      kind: 'embedding',
      provider: 'bge',
      connectionMode: 'inherit',
      endpoint: '',
      model: '',
      models: [],
      labels: {},
      apiKeyEnv: 'EMBEDDING_API_KEY',
      timeoutMs: 20000,
      batchSize: 32,
      dimensions: null,
      configured: false,
      configSource: 'none',
      keySource: 'none',
      keyHint: null,
    },
    rerank: {
      kind: 'rerank',
      provider: 'bge',
      connectionMode: 'inherit',
      endpoint: '',
      model: '',
      models: [],
      labels: {},
      apiKeyEnv: 'RERANK_API_KEY',
      timeoutMs: 20000,
      batchSize: null,
      dimensions: null,
      configured: false,
      configSource: 'none',
      keySource: 'none',
      keyHint: null,
    },
    decision: {
      kind: 'decision',
      provider: 'startlux',
      connectionMode: 'own',
      endpoint: '',
      model: '',
      models: [],
      labels: {},
      apiKeyEnv: 'STARTLUX_DECISION_API_KEY',
      timeoutMs: 8000,
      batchSize: null,
      dimensions: null,
      authStyle: 'bearer',
      required: false,
      configured: false,
      configSource: 'none',
      keySource: 'none',
      keyHint: null,
    },
  }
}

function mountPage(props: { embedded?: boolean; active?: boolean } = { embedded: false, active: true }) {
  return mount(ApiConfig, {
    props,
    global: { stubs: { teleport: true } },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vueRefs.dataSource!.value = 'live'
  vueRefs.failures!.value = {}
  vueRefs.loading!.value = false
  vueRefs.cfg!.value = readyCfg()
  getReliabilityMock.mockResolvedValue({
    data: {
      data: {
        settings: {
          maxUpstreamAttempts: 3,
          maxTransportRetries: 1,
          maxLogicalRetries: 1,
          defaultRequestTimeoutMs: 600000,
          retryBaseDelayMs: 2000,
          maxRetryAfterMs: 30000,
          jitterEnabled: true,
          platformRpmLimit: 0,
        },
        hardLimits: { maxUpstreamAttempts: 10 },
      },
    },
  })
  getModelRegistryMock.mockResolvedValue({ data: { data: { models: [], warnings: [] } } })
  providersGetMock.mockResolvedValue({ data: { data: readyProviders() } })
  providerTestMock.mockResolvedValue({ data: { data: { durationMs: 210, content: 'ok' } } })
  infraGetMock.mockResolvedValue({ data: { data: readyInfra() } })
  infraTestMock.mockResolvedValue({ data: { data: { ok: true, latencyMs: 85 } } })
  getSkillCoverageMock.mockResolvedValue({ data: { data: { skills: [] } } })
  getSkillsMock.mockResolvedValue({ data: { data: [] } })
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => {}) },
    configurable: true,
  })
})

describe('模型与接入 · 空态检查', () => {
  it('首次部署全空态：自动展开连接抽屉、顶部显示「待配置」、模型库出引导而不出空表', async () => {
    vueRefs.cfg!.value = emptyCfg()
    providersGetMock.mockResolvedValue({ data: { data: emptyProviders() } })
    infraGetMock.mockResolvedValue({ data: { data: emptyInfra() } })

    const w = mountPage({ embedded: true, active: true })
    await flushPromises()

    // 自动展开首次连接配置抽屉
    expect(w.find('.ac-conn-dlg').exists()).toBe(true)
    expect(w.find('.ac-conn-dlg').text()).toContain('保存并获取模型')

    // 顶部通道栏诚实显示未配置地址与待配置（不误报缺密钥）
    expect(w.find('.ac-topbar__host').text()).toBe('未配置服务地址')
    expect(w.find('.ac-topbar__state').text()).toBe('待配置')
    const testConnBtn = w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '测试连接')
    expect(testConnBtn?.attributes('disabled')).toBeDefined()

    // 对话模型主卡显示待配置，并渲染引导卡、不铺空表头
    expect(w.find('#ac-llm-library').text()).toContain('待配置')
    expect(w.find('.mpp-setup').exists()).toBe(true)
    expect(w.find('.mpp-models__head').exists()).toBe(false)

    // 3 张辅助槽位卡均无「测试」按钮
    for (const card of w.findAll('.mpp-eng')) {
      expect(card.text()).toContain('未选择模型')
      expect(card.findAll('button').some((b) => b.text() === '测试')).toBe(false)
    }
    w.unmount()
  })

  it('有地址但缺密钥态：顶部显示「缺密钥」且禁用测试连通', async () => {
    vueRefs.cfg!.value = { ...emptyCfg(), apiUrl: 'https://newapi.wenflow.org/v1' }
    providersGetMock.mockResolvedValue({ data: { data: emptyProviders() } })
    infraGetMock.mockResolvedValue({ data: { data: emptyInfra() } })

    const w = mountPage({ embedded: true, active: true })
    await flushPromises()

    expect(w.find('.ac-topbar__host').text()).toBe('newapi.wenflow.org')
    expect(w.find('.ac-topbar__state').text()).toBe('缺密钥')
    const testConnBtn = w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '测试连接')
    expect(testConnBtn?.attributes('disabled')).toBeDefined()
    w.unmount()
  })

  it('读取失败态：页面顶部出统一失败告警，不把读取失败伪装成未配置', async () => {
    vueRefs.cfg!.value = null
    vueRefs.failures!.value = { apiConfig: 'Network Error' }

    const w = mountPage({ embedded: true, active: true })
    await flushPromises()

    expect(w.find('.mk-alert').text()).toContain('连接配置读取失败')
    expect(w.find('.ac-topbar__state').text()).toBe('读取失败')
    w.unmount()
  })

  it('boot spans 失败（apiConfig 失败未落盘）：同样按读取失败展示，不把空值说成未配置', async () => {
    vueRefs.cfg!.value = null
    vueRefs.failures!.value = { spans: '服务暂时不可用' }
    const w = mountPage({ embedded: true, active: true })
    await flushPromises()
    expect(w.find('.ac-topbar__host').text()).toBe('配置读取失败')
    expect(w.find('.ac-topbar__state').text()).toBe('读取失败')
    expect(w.find('.ac-topbar').text()).not.toContain('未配置服务地址')
    expect(w.find('.mk-alert').text()).toContain('连接配置读取失败')
    const testConnBtn = w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '测试连接')
    expect(testConnBtn?.attributes('disabled')).toBeDefined()
    w.unmount()
  })

  it('加载中：顶栏只出一处「读取中…」，不闪双份文案/未配置/待配置，测试连接禁用', async () => {
    vueRefs.cfg!.value = null
    vueRefs.failures!.value = {}
    vueRefs.loading!.value = true
    const w = mountPage({ embedded: true, active: true })
    await flushPromises()
    expect(w.find('.ac-topbar__host').text()).toBe('读取中…')
    // R11：host 已是「读取中…」，state 不再复述一遍；同一张卡内只保留一处加载文案。
    expect(w.find('.ac-topbar__state').exists()).toBe(false)
    expect(w.find('.ac-topbar').text().match(/读取中…/g) ?? []).toHaveLength(1)
    expect(w.find('.ac-topbar').text()).not.toContain('未配置服务地址')
    expect(w.find('.ac-topbar').text()).not.toContain('待配置')
    const testConnBtn = w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '测试连接')
    expect(testConnBtn?.attributes('disabled')).toBeDefined()
    w.unmount()
  })
})

describe('模型与接入 · UI 配置流程检查', () => {
  it('通道与策略抽屉：修改 URL 未改密钥给提示；保存调用策略并关闭抽屉', async () => {
    const w = mountPage({ embedded: true, active: true })
    await flushPromises()

    await w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '配置')!.trigger('click')
    await flushPromises()
    expect(w.find('.ac-conn-dlg').exists()).toBe(true)

    const urlInput = w.find('.ac-conn-dlg input')
    await urlInput.setValue('https://other-gateway.example/v1')
    await flushPromises()
    expect(w.find('.ac-keyhint').text()).toContain('更换服务地址需重新输入密钥')

    // 还原 URL 后修改调用策略并保存
    await urlInput.setValue('https://newapi.wenflow.org/v1')
    const policyInputs = w.findAll('.ac-conn-policy input')
    await policyInputs[0].setValue('5')
    await w.find('.ac-conn-dlg').findAll('button').find((b) => b.text() === '保存连接配置')!.trigger('click')
    await flushPromises()

    expect(updateReliabilityMock).toHaveBeenCalled()
    expect(w.find('.ac-conn-dlg').exists()).toBe(false)
    w.unmount()
  })

  it('连接弹窗内「测试当前配置」用表单值探活，不保存、不写库', async () => {
    liveFetchModelsMock.mockResolvedValue({ models: ['a', 'b'], types: {} })
    const w = mountPage({ embedded: true, active: true })
    await flushPromises()
    await w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '配置')!.trigger('click')
    await flushPromises()

    const testBtn = w.find('.ac-conn-dlg').findAll('button').find((b) => b.text() === '测试当前配置')!
    expect(testBtn).toBeTruthy()
    await testBtn.trigger('click')
    await flushPromises()

    expect(liveFetchModelsMock).toHaveBeenCalledWith('https://newapi.wenflow.org/v1', '')
    expect(toastSuccessMock).toHaveBeenCalledWith('连接成功，上游返回 2 个模型')
    expect(liveSaveApiConfigMock).not.toHaveBeenCalled()
    expect(updateReliabilityMock).not.toHaveBeenCalled()
    expect(w.find('.ac-conn-dlg').exists()).toBe(true)
    w.unmount()
  })

  it('对话模型列表内「设为默认」直接切换默认模型', async () => {
    const w = mountPage({ embedded: true, active: true })
    await flushPromises()

    const setDefaultBtn = w.find('#ac-llm-library').findAll('button').find((b) => b.text() === '设为默认')!
    expect(setDefaultBtn).toBeTruthy()
    await setDefaultBtn.trigger('click')
    await flushPromises()

    expect(liveSetDefaultModelMock).toHaveBeenCalledWith({ defaultModel: 'agnes-3.0-flash' })
    w.unmount()
  })

  it('顶部单行接口卡不重复堆叠独立主机胶囊；辅助模型独立连接归各自卡片配置入口', async () => {
    const w = mountPage({ embedded: true, active: true })
    await flushPromises()

    expect(w.findAll('.ac-topbar__pill')).toHaveLength(0)
    const decisionCard = w.findAll('.mpp-eng')[2]
    expect(decisionCard.text()).toContain('decision.startlux.com')
    await decisionCard.findAll('button').find((b) => b.text() === '配置')!.trigger('click')
    await flushPromises()
    expect(w.find('.infra-cfg-modal').exists()).toBe(true)
    expect(w.find('.infra-cfg-modal').text()).toContain('决策模型设置 · startlux-decision-27b-autoth')
    w.unmount()
  })

  it('全链路自检：并发探测 4 类模型并回显通过汇总', async () => {
    const w = mountPage({ embedded: false, active: true })
    await flushPromises()

    await w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '全链路自检')!.trigger('click')
    await flushPromises()

    expect(providerTestMock).toHaveBeenCalledWith('platform', { modelId: 'deepseek-v4.1-flash' })
    expect(infraTestMock).toHaveBeenCalledTimes(3)
    /* 2026-12-08 外部走查 P1-1：文案不再只报「N 项」，而是点名通过了哪几项——
       运维看完要能知道到底验了什么（此前向量/重排未配置被跳过时，只看到「4 项」无从判断）。 */
    expect(toastSuccessMock).toHaveBeenCalledWith('全链路自检通过：通过 4 项（对话模型、向量模型、重排模型、决策模型）')
    expect(w.find('#ac-llm-library').text()).toContain('调用通过')
    w.unmount()
  })

  it('全链路自检有失败项时：点名是哪一项失败，不只报数（P1-1）', async () => {
    /* 2026-12-08 外部走查 P1-1：原本文案只说「通过 N 项 / 失败 M 项」，运维不知道是哪一项挂了。
       这里让对话模型测试 throw——testModelById 内部 catch 成 {ok:false}（所以不抛到外层），
       走的正是「部分失败」分支，也就是实际最常见的那条路径。 */
    providerTestMock.mockRejectedValueOnce(new Error('网络中断'))
    const w = mountPage({ embedded: false, active: true })
    await flushPromises()

    await w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '全链路自检')!.trigger('click')
    await flushPromises()

    expect(toastErrorMock).toHaveBeenCalled()
    const msg = String(toastErrorMock.mock.calls.at(-1)?.[0] ?? '')
    expect(msg).toContain('失败 1 项')
    expect(msg).toContain('对话模型')
    w.unmount()
  })
})

describe('模型与接入 · YAML 配置检查', () => {
  it('YAML 编辑器包含连接/对话/向量/重排/决策配置且严格不含密钥，支持复制与一键应用', async () => {
    const w = mountPage({ embedded: false, active: true })
    await flushPromises()

    await w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === 'YAML 快配')!.trigger('click')
    await flushPromises()

    const drawer = w.find('.ac-text-dlg')
    expect(drawer.exists()).toBe(true)
    const area = drawer.find<HTMLTextAreaElement>('.ac-text-area')
    expect(area.exists()).toBe(true)
    const yamlText = area.element.value
    expect(yamlText).toContain('baseUrl: https://newapi.wenflow.org/v1')
    expect(yamlText).toContain('defaultModel: deepseek-v4.1-flash')
    expect(yamlText).toContain('deepseek-v4.1-flash')
    expect(yamlText).toContain('embedding:')
    expect(yamlText).toContain('rerank:')
    expect(yamlText).toContain('decision:')
    expect(yamlText).toContain('startlux-decision-27b-autothink')
    expect(yamlText).not.toContain('sk99')

    await drawer.findAll('button').find((b) => b.text() === '复制 YAML')!.trigger('click')
    expect(copyTextMock).toHaveBeenCalledWith(yamlText)
    w.unmount()
  })

  it('连接有未保存改动时拦截打开 YAML 配置', async () => {
    const w = mountPage({ embedded: false, active: true })
    await flushPromises()

    await w.find('.ac-topbar__acts').findAll('button').find((b) => b.text() === '配置')!.trigger('click')
    await flushPromises()
    await w.find('.ac-conn-dlg input').setValue('https://dirty.example/v1')
    await flushPromises()

    await (w.vm as unknown as { openConfigText: () => Promise<void> }).openConfigText()
    expect(w.find('.ac-text-dlg').exists()).toBe(false)
    expect(toastErrorMock).toHaveBeenCalledWith('连接设置还有未保存的改动，先保存再用 YAML 配置')
    w.unmount()
  })
})
