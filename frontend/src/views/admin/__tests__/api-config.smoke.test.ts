/**
 * ApiConfig.vue 冒烟：
 * 1. 供应商面板（连接 / 模型表 / 基础设施行）
 * 2. 脏位分域标注（连接 / 调用策略）
 * 3. 调用策略卡：参数三组（读数已撤出，归健康中心与虚拟学习者页）
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import { dump as dumpYaml, load as loadYaml } from 'js-yaml';
import ApiConfig from '../ApiConfig.vue';
import ModelProvidersPanel from '../ModelProvidersPanel.vue';
import { dataSource } from '../store';
import { liveApiConfig } from '../live';
import { confirmState, settleConfirm } from '../useConfirm';
import { toast } from '@/utils/toast';

type YamlModel = {
  id: string
  label?: string
  tier?: string
  supportsThinking?: boolean
  vision?: boolean
  reasoningEfforts?: string[]
  maxOutputTokens?: number
  pricing?: { inputPer1M: number; outputPer1M: number }
};
type YamlDoc = {
  models: YamlModel[]
  defaultModel?: string
  embedding: { batchSize?: number } & Record<string, unknown>
  rerank: Record<string, unknown>
  connection?: unknown
};
/** YAML 预览编辑用例里可写的文档形状：连接 / 模型 / 基础设施都按普通对象改值 */
type EditableYamlDoc = {
  models: Array<Record<string, unknown>>
  defaultModel?: string
  connection: Record<string, unknown>
  embedding: Record<string, unknown>
  rerank: Record<string, unknown>
  decision: Record<string, unknown>
};

const { getConfigMock, getReliabilityMock, updateReliabilityMock, getModelRegistryMock, getModelProvidersMock, getInfraModelsMock, testConnectionMock, updateConfigMock, resetConfigMock, createProviderMock, updateProviderMock, addModelsMock, updateModelMock, removeModelMock, updateInfraModelsMock } = vi.hoisted(() => ({
  getConfigMock: vi.fn(),
  getReliabilityMock: vi.fn(),
  updateReliabilityMock: vi.fn(),
  getModelRegistryMock: vi.fn(),
  getModelProvidersMock: vi.fn(),
  getInfraModelsMock: vi.fn(),
  testConnectionMock: vi.fn(),
  updateConfigMock: vi.fn(),
  resetConfigMock: vi.fn(),
  createProviderMock: vi.fn(),
  updateProviderMock: vi.fn(),
  addModelsMock: vi.fn(),
  updateModelMock: vi.fn(),
  removeModelMock: vi.fn(),
  updateInfraModelsMock: vi.fn(),
}));

function apiObject(custom?: Record<string, unknown>): Record<string, unknown> {
  return new Proxy(custom || ({} as Record<string, unknown>), {
    get: (_t, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (custom && prop in custom) return (custom as Record<string, unknown>)[prop];
      return vi.fn(async () => ({ data: {} }));
    }
  });
}

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminMcpApi: apiObject(),
  adminGlossaryApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminPlatformSettingsApi: apiObject({
    getReliabilitySettings: getReliabilityMock,
    updateReliabilitySettings: updateReliabilityMock,
    getRegistrationSetting: vi.fn(async () => ({ data: { data: { registrationEnabled: false } } }))
  }),
  adminOpsApi: apiObject(),
  adminAuditApi: apiObject(),
  adminFieldRoutingsApi: apiObject(),
  adminPromptWorkbenchApi: apiObject(),
  adminFeedbackApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject(),
  adminPromptOpsApi: apiObject(),
  adminHealthCenterApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminSessionsApi: apiObject(),
  adminSkillWorkbenchApi: apiObject(),
  adminAgentPromptsApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminApiConfigApi: apiObject({
    getConfig: getConfigMock,
    getModelRegistry: getModelRegistryMock,
    testConnection: testConnectionMock,
    updateConfig: updateConfigMock,
    resetConfig: resetConfigMock
  }),
  /* 供应商与模型编辑（BYOK，2026-10-18）：接入页的供应商面板与平台通道的连接表单都读它 */
  adminModelProvidersApi: apiObject({
    get: getModelProvidersMock,
    create: createProviderMock,
    update: updateProviderMock,
    addModels: addModelsMock,
    updateModel: updateModelMock,
    removeModel: removeModelMock,
  }),
  /* 基础设施模型（embedding/rerank）：接入页的独立卡在挂载时读取 */
  adminInfraModelsApi: apiObject({ get: getInfraModelsMock, update: updateInfraModelsMock }),
  adminAgentsApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminApi: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true),
  getUserIncludingDeleted: vi.fn(async () => ({ data: {} })),
  getDeletedUsers: vi.fn(async () => ({ data: {} })),
  restoreUser: vi.fn(async () => ({ data: {} }))
}));

/**
 * 供应商注册表视图（后端 GET /admin/model-providers 的 data）。
 * 2026-10-18 BYOK 重做后，「接入与模型」页签 = 左供应商列表 / 右详情，
 * 平台通道的连接表单嵌在那条通道的详情里，故这些用例都得先喂这份数据。
 */
function providersView(): Record<string, unknown> {
  return {
    registry: { path: 'backend/config/llm-providers.json', source: 'file', mtimeMs: 1, lastError: null, readOnly: false },
    providers: [
      {
        id: 'platform', name: '平台',
        description: '平台自带的上游通道：地址与密钥走本页的连接设置，模型在这里登记',
        enabled: true, recommended: true, endpointSource: 'inherit', baseUrl: null, apiKeyEnv: null,
        keySource: 'none', keyHint: null, status: 'inherit',
        models: [
          {
            id: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', tier: 'chat',
            supportsThinking: true, reasoningEfforts: ['low', 'high', 'max'], maxOutputTokens: 131072,
            defaultMaxTokens: 32768, reasoningReserveTokens: 8192, maxParallelRequests: null,
            pricing: null, description: null
          },
          {
            id: 'agnes-3.0-flash', label: 'Agnes 3.0 Flash', tier: 'chat',
            supportsThinking: false, reasoningEfforts: [], maxOutputTokens: 65536,
            defaultMaxTokens: 32768, reasoningReserveTokens: null, maxParallelRequests: null,
            pricing: null, description: null
          }
        ]
      },
      {
        id: 'acme-gateway', name: 'Acme 网关', description: null,
        enabled: true, recommended: false, endpointSource: 'own', baseUrl: 'https://gw.acme.com/v1',
        apiKeyEnv: 'PROVIDER_ACME_GATEWAY_API_KEY', keySource: 'db', keyHint: '····9xQv', status: 'ready',
        models: [
          {
            id: 'acme-chat', label: 'Acme Chat', tier: 'chat',
            supportsThinking: false, reasoningEfforts: [], maxOutputTokens: null,
            defaultMaxTokens: null, reasoningReserveTokens: null, maxParallelRequests: 8,
            pricing: { inputPer1M: 0.3, outputPer1M: 0.6 }, description: null
          }
        ]
      }
    ]
  }
}

function infraView(): Record<string, unknown> {
  return {
    required: true,
    platformBaseUrl: 'https://newapi.wenflow.org',
    warnings: [],
    embedding: {
      kind: 'embedding', provider: 'bge', connectionMode: 'own', endpoint: 'https://gw.example/v1/embeddings',
      model: 'BAAI/bge-m3', models: ['BAAI/bge-m3'], apiKeyEnv: 'EMBEDDING_API_KEY', timeoutMs: 20000,
      batchSize: 32, dimensions: 1024, configured: true, configSource: 'env',
      keySource: 'env', keyHint: '····test'
    },
    rerank: {
      kind: 'rerank', provider: 'bge', connectionMode: 'inherit', endpoint: 'https://newapi.wenflow.org/v1/rerank',
      model: 'BAAI/bge-reranker-v2-m3', models: ['BAAI/bge-reranker-v2-m3'], apiKeyEnv: 'RERANK_API_KEY', timeoutMs: 20000,
      batchSize: null, dimensions: null, configured: true, configSource: 'env',
      keySource: 'platform', keyHint: null
    },
    decision: {
      kind: 'decision', provider: 'startlux', connectionMode: 'own', endpoint: 'https://decision.startlux.com/v1/systemone',
      model: 'startlux-decision-27b-autothink', models: ['startlux-decision-27b-autothink'], apiKeyEnv: 'STARTLUX_DECISION_API_KEY',
      timeoutMs: 8000, batchSize: null, dimensions: null, authStyle: 'bearer', required: false,
      configured: true, configSource: 'env', keySource: 'env', keyHint: '····test'
    }
  }
}

async function mountApiConfig() {
  dataSource.value = 'live';
  // 模型选择器的候选层 Teleport 到 body；原地渲染，选择器才能从 wrapper 找到
  const wrapper = mount(ApiConfig, { global: { stubs: { teleport: true } } });
  await flushPromises();
  await nextTick();
  await flushPromises();
  return wrapper;
}

/** 平台连接表单（2026-10-25 撤掉「平台设置」浮窗后内联在平台详情里）：
    表单常驻 DOM，平台详情不再有「设置」钮（点了画面几乎不动），helper 直接等一拍。 */
async function openPlatformSettings(wrapper: Awaited<ReturnType<typeof mountApiConfig>>) {
  expect(
    wrapper.findAll('.mpp .mk-card__head .mk-btn').some((b) => b.text() === '设置'),
    '平台详情不再有「设置」'
  ).toBe(false);
  await nextTick();
  await flushPromises();
}

/**
 * 打开页顶「服务连接」卡里的配置弹窗（2026-11-09：原先是页面内原地展开的内联表单）：
 * 连接不再是页面流里的一段，而是卡头「连接配置」打开的独立小号弹窗；
 * 没收地址时（首次部署）弹窗自动打开，此时不必点。
 */
async function openConnSettings(wrapper: Awaited<ReturnType<typeof mountApiConfig>>) {
  if (!wrapper.find('.ac-conn-dlg').exists()) {
    await wrapper.findAll('button').find((b) => b.text() === '配置')!.trigger('click');
    await nextTick();
    await flushPromises();
  }
  expect(wrapper.find('.ac-conn-dlg').exists(), '打开后应有连接配置弹窗').toBe(true);
}

/** 连接弹窗里的保存钮（常驻，无改动时禁用） */
function connSaveBtn(wrapper: Awaited<ReturnType<typeof mountApiConfig>>) {
  return wrapper.findAll('.ac-conn-dlg .mk-btn').find((b) => b.text().startsWith('保存'))!;
}

describe('ApiConfig P1 修复批', () => {
  beforeEach(() => {
    getConfigMock.mockReset();
    getReliabilityMock.mockReset();
    updateReliabilityMock.mockReset();
    updateReliabilityMock.mockResolvedValue({ data: { data: {} } });
    getModelRegistryMock.mockReset();
    getModelProvidersMock.mockReset();
    getModelProvidersMock.mockResolvedValue({ data: { data: providersView() } });
    getInfraModelsMock.mockReset();
    getInfraModelsMock.mockResolvedValue({ data: { data: infraView() } });
    testConnectionMock.mockReset();
    updateConfigMock.mockReset();
    resetConfigMock.mockReset();
    resetConfigMock.mockResolvedValue({ data: { success: true } });
    createProviderMock.mockReset();
    updateProviderMock.mockReset();
    addModelsMock.mockReset();
    addModelsMock.mockResolvedValue({ data: { data: {} } });
    getModelRegistryMock.mockResolvedValue({
      data: {
        data: {
          generatedAt: '2026-09-19T12:00:00.000Z',
          rateLimit: { windowMinutes: 60, count429: 4, coolingDown: 2 },
          providers: [
            {
              id: 'platform', name: '平台', enabled: true, recommended: true,
              endpointSource: 'inherit', baseUrl: null, apiKeyEnv: null, keyConfigured: null,
              modelIds: ['deepseek-v4-flash', 'agnes-3.0-flash']
            }
          ],
          registry: {
            path: 'backend/config/llm-providers.json', source: 'file', mtimeMs: 1, lastError: null,
            fileDefaults: { chat: 'deepseek-v4-flash', reasoning: 'deepseek-v4-pro' }
          },
          models: [
            {
              id: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', tier: 'chat', provider: 'deepseek',
              capabilities: { supportsThinking: true, reasoningEfforts: ['low', 'high', 'max'] },
              limits: { maxOutputTokens: 131072, defaultMaxTokens: 32768, reasoningReserveTokens: 8192, maxParallelRequests: null },
              pricingConfigured: false
            },
            {
              id: 'agnes-3.0-flash', label: 'Agnes 3.0 Flash', tier: 'chat', provider: 'agnes',
              capabilities: { supportsThinking: false, reasoningEfforts: [] },
              limits: { maxOutputTokens: 65536, defaultMaxTokens: 32768, reasoningReserveTokens: 0, maxParallelRequests: null },
              pricingConfigured: false
            }
          ],
          aliases: [
            {
              alias: 'chat', source: 'code', members: ['deepseek-v4-flash', 'agnes-3.0-flash'], dbMembers: null,
              selected: 'deepseek-v4-flash', selectedWhenRequiringThinking: 'deepseek-v4-flash', degradedWhenRequiringThinking: false
            }
          ],
          defaults: {
            defaultModelConfigured: 'chat', defaultModelResolved: 'deepseek-v4-flash', defaultModelSource: 'alias',
          },
          warnings: ['示例告警'],
          deprecatedPromptModelCount: 0
        }
      }
    });
    dataSource.value = 'live';
    // 直接播种已加载态：连接摘要 / 弹层字段在首帧就有值，不依赖 live TTL 缓存是否命中
    liveApiConfig.value = {
      apiUrl: 'https://api.example.com/v1',
      apiKeyConfigured: true,
      availableModels: ['model-a', 'model-b'],
      defaultModel: 'model-a',
      defaultThinkingMode: 'default' as const,
      defaultReasoningEffort: 'default' as const,
      connectionStatus: 'connected',
      lastCheckedAt: '2026-08-13T09:00:00.000Z',
      networkPolicy: { adminAccessMode: 'private' as const, adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
    };
    getConfigMock.mockResolvedValue({
      data: {
        data: {
          apiUrl: 'https://api.example.com/v1',
          apiKeyConfigured: true,
          availableModels: ['model-a', 'model-b'],
          defaultModel: 'model-a',
          connectionStatus: 'connected',
          lastCheckedAt: '2026-08-13T09:00:00.000Z',
          networkPolicy: { adminAccessMode: 'private', adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
        }
      }
    });
    getReliabilityMock.mockResolvedValue({ data: { data: { settings: { maxUpstreamAttempts: 3, maxTransportRetries: 1, maxLogicalRetries: 1, defaultRequestTimeoutMs: 600000, retryBaseDelayMs: 2000, maxRetryAfterMs: 30000, jitterEnabled: true } } } });
  });

  /* 2026-10-28 用户「这个直接不要了，调用健康没必要在这里出现，后台跑在虚拟学习者那边已经实现了」：
     调用策略卡只留参数；429 读数归健康中心，跑批读数归虚拟学习者页。 */
  it('调用策略卡只留参数：不再出现调用健康 / 后台跑批读数', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();
    expect(wrapper.find('.ac-policy__side').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('调用健康');
    expect(wrapper.text()).not.toContain('后台跑批');
    wrapper.unmount();
  });

  /* 2026-10-28 用户「这一块彻底不要了」：平台默认与别名整块撤出，
     分段保存只覆盖「连接」与「全站策略」。 */
  it('生成参数整块退役：默认思考 / 结构化输出 / 别名映射都不再上屏', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();
    expect(wrapper.text()).not.toContain('平台默认与别名');
    expect(wrapper.text()).not.toContain('默认思考');
    expect(wrapper.text()).not.toContain('思考模式');
    expect(wrapper.text()).not.toContain('结构化输出');
    expect(wrapper.text()).not.toContain('输出格式');
    expect(wrapper.text()).not.toContain('内置别名映射表');
    expect(wrapper.find('.ac-registry--aliases').exists()).toBe(false);
    expect(wrapper.find('#mpp-platform-panel-generation').exists()).toBe(false);
    wrapper.unmount();
  });

  /* 2026-11-07 用户「提回去」：连接卡回到页面最上方常驻。
     2026-11-09 用户走查（图 1）：卡面那行长 URL + 重试参数、点开后在页面里原地展开的大表单
     都把模型清单顶得很重。现在收起态只留一句摘要（主机；缺密钥才补提示），
     编辑一律进「配置服务连接」弹窗；有未保存改动时关窗要先确认。 */
  it('通道条常驻页顶：摘要含主机 / 状态 / 策略，编辑进弹窗；有未保存改动时关窗要确认', async () => {
    liveApiConfig.value = {
      apiUrl: 'https://api.example.com/v1',
      apiKeyConfigured: true,
      availableModels: ['model-a'],
      defaultModel: 'model-a',
      defaultThinkingMode: 'default' as const,
      defaultReasoningEffort: 'default' as const,
      connectionStatus: 'connected',
      lastCheckedAt: '2026-08-13T09:00:00.000Z',
      networkPolicy: { adminAccessMode: 'private' as const, adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
    };
    const wrapper = await mountApiConfig();

    // 服务连接已并入主推理引擎卡：通道条在模型表之前，不再有独立卡。
    const strip = wrapper.find('.ac-topbar');
    expect(strip.exists()).toBe(true);
    expect(wrapper.find('.ac-conn').exists()).toBe(false);
    expect(strip.text()).toContain('api.example.com');
    // 正常态静默绿点，悬停可读「已连接」；不再把底层重试/RPM 参数铺在主栏
    expect(strip.find('.ac-topbar__dot').attributes('title')).toBe('已连接');
    expect(strip.find('.ac-topbar__host').attributes('title')).toContain('api.example.com');
    expect(strip.text()).not.toContain('/v1');
    expect(strip.text()).not.toContain('失败重试');
    expect(wrapper.find('.ac-conn-dlg').exists()).toBe(false);
    // 危险动作（重置此通道）只在抽屉里出现
    expect(wrapper.findAll('button').some((b) => b.text().includes('重置此通道'))).toBe(false);

    await openConnSettings(wrapper);

    // 保存按钮常驻（2026-11-07：它此前只在「脏了」之后才出现，用户看不出这段表单能保存）
    expect(connSaveBtn(wrapper).text()).toBe('保存连接配置');
    expect(connSaveBtn(wrapper).attributes('disabled')).toBeDefined();

    // 改了连接后关窗：先问一句「放弃改动」（改动不能藏进一次关闭里）
    await wrapper.find('.ac-conn-dlg input[placeholder="https://api.example.com/v1"]').setValue('https://new.example.com/v1');
    await nextTick();
    expect(connSaveBtn(wrapper).attributes('disabled')).toBeUndefined();
    await wrapper.find('.ac-conn-dlg .mk-modal__close').trigger('click');
    await nextTick();
    expect(confirmState.open).toBe(true);
    expect(confirmState.title).toContain('放弃');
    settleConfirm(false);
    await flushPromises();
    expect(wrapper.find('.ac-conn-dlg').exists(), '拒绝放弃后弹窗保持打开').toBe(true);
    expect((wrapper.find('.ac-conn-dlg input[placeholder="https://api.example.com/v1"]').element as HTMLInputElement).value)
      .toBe('https://new.example.com/v1');
    wrapper.unmount();
  });

  it('服务连接卡的保存：连接与调用策略一次落盘', async () => {
    const wrapper = await mountApiConfig();
    await openConnSettings(wrapper);
    expect(wrapper.find('.ac-conn-dlg').exists()).toBe(true);

    await wrapper.find('.ac-conn-dlg input[placeholder="https://api.example.com/v1"]').setValue('https://new.example.com/v1');
    await wrapper.find('.ac-conn-dlg input[type="password"]').setValue('sk-new');
    const retry = wrapper.find('.ac-conn-policy input[type="number"]');
    await retry.setValue('6');
    await nextTick();
    // 页面上没有底部保存条，也没有第二颗保存钮
    expect(wrapper.find('.ac-save').exists()).toBe(false);

    await connSaveBtn(wrapper).trigger('click');
    await flushPromises();
    expect(updateConfigMock).toHaveBeenCalledTimes(1);
    expect(updateReliabilityMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  /* 连接搬回页顶后，「关窗回滚」这条语义整个消失：连接不再挂在任何弹窗上。
     取而代之的护栏是——添加模型弹窗里**不许**再出现第二份连接表单（一处事实一个控件）。 */
  it('添加模型弹窗里不再有连接段：连接只属于页顶那张卡', async () => {
    const wrapper = await mountApiConfig();
    const panel = wrapper.findComponent(ModelProvidersPanel);
    (panel.vm as unknown as { openPull: () => void }).openPull();
    await nextTick();
    await flushPromises();
    expect(wrapper.find('.pmd').exists(), '弹窗应已打开').toBe(true);
    expect(wrapper.find('.pmd-conn').exists(), '弹窗里不该再出现连接段').toBe(false);
    expect(wrapper.findAll('.pmd .ac-conn-dlg')).toHaveLength(0);
    wrapper.unmount();
  });

  it('探测时间单源：页头状态条已退役（2026-10-04），读数迁页首 KPI 带；能力行同源快照 checkedAt', async () => {
    // KPI 读数取自 live 配置域（applyLiveConfig 在挂载 watch 即消费）：挂载前播种，
    // 得「密钥已配置 + 2 模型 + 3 路由」的已加载态（不播种则如实显初始 未配置/未拉取/0/3）
    liveApiConfig.value = {
      apiUrl: 'https://api.example.com/v1',
      apiKeyConfigured: true,
      availableModels: ['model-a', 'model-b'],
      defaultModel: 'model-a',
      defaultThinkingMode: 'default',
      defaultReasoningEffort: 'default',
      connectionStatus: 'connected',
      lastCheckedAt: '2026-08-13T09:00:00.000Z',
      networkPolicy: { adminAccessMode: 'private', adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
    };
    const wrapper = await mountApiConfig();
    await openPlatformSettings(wrapper);
    // 护栏（判例 buckets-band.test.ts）：页头状态条整块下线，「上次探测」复读随之消失
    expect(wrapper.find('.mk-status').exists()).toBe(false);
    /* 2026-10-14 用户拍板撤掉页首 KPI 带：原来那三块（密钥 / 模型清单 / 默认路由）是把卡里
       已有的读数抄一遍。护栏钉「没有 KPI 带」，同时钉三个读数各有卡内出口——密钥看连接卡的
       API Key 行（已配置时 placeholder 写「留空则沿用已配置」）、清单看连接卡的关系句、
       连接状态看连接卡头徽标。 */
    expect(wrapper.findAll('.mk-kpi')).toHaveLength(0);
    // 密钥在合并弹窗的连接段里：已配置时占位写「留空则沿用已配置」
    await openConnSettings(wrapper);
    expect(wrapper.find('.ac-conn-dlg input[type="password"]').attributes('placeholder')).toBe('留空则沿用已配置');
    // 2026-10-16 用户走查重排：原 30+ 枚模型胶囊（.ac-model）退役；2026-10-28 上游读数文案整行撤掉
    expect(wrapper.find('.ac-models-meta').exists()).toBe(false);
    /* 2026-11-05 用户「已配置这个 pill 不要了」：向量 / 重排卡的卡头不挂**状态**徽标
       （连带的「配置来源：…」悬停说明一并撤除）。
       2026-11-09 用户走查：卡头多了一枚**连接归属**标签（独立连接 / 跟随全局）——
       它讲的是「这条能力接在哪」，不是「配没配好」，两者不冲突。
       2026-12-08 外部走查 V-2：决策卡的「按需」从卡头挪进用途句（用法不属于健康度），
       卡头只留健康度徽标，三张卡同构。 */
    // 降噪：三张辅助卡正常态以静默绿点表示就绪，不再同时亮出三枚绿色大胶囊
    expect(wrapper.findAll('.mpp-eng .mpp-eng__ok-dot')).toHaveLength(3);
    expect(wrapper.findAll('.mpp-eng .mpp-eng__head .mk-badge')).toHaveLength(0);
    // 「按需」仍可达（悬停/读屏）
    expect(wrapper.findAll('.mpp-eng .mk-card__title').map((t) => t.attributes('title') || '').join(' '))
      .toContain('按需启用');
    expect(wrapper.find('.mpp-eng').text()).not.toContain('配置来源');
    expect(wrapper.find('.mpp-eng .mpp-eng__head').text()).not.toContain('已配置');
    /* 2026-12-09 降噪（用户「这个如果要降噪，会怎么设计」，采纳全量）：
       ① host 行前面那颗状态点退役——卡头徽标说的是同一件事，一张卡里状态只说一次；
       ② 主卡里不再有「添加模型」——下面「对话模型库」的卡头就是同一个动作。 */
    expect(wrapper.findAll('.mpp-eng__dot')).toHaveLength(0);
    expect(wrapper.find('.ac-slot-card').exists()).toBe(false);
    wrapper.unmount();
  });

  it('接入与模型 = 单通道详情（2026-10-27 撤掉左栏清单）', async () => {
    const wrapper = await mountApiConfig();
    await openPlatformSettings(wrapper);
    // 单页：供应商面板随页面一起挂载（原一级页签需点击才挂）
    expect(wrapper.find('.ac-tabs').exists()).toBe(false);
    await flushPromises();
    // 面板读的是可编辑注册表视图（供应商 + 模型 + 文件可写状态）
    expect(getModelProvidersMock).toHaveBeenCalled();
    const panel = wrapper.find('.mpp');
    expect(panel.exists()).toBe(true);
    // 2026-12-13 一二三主线：对话模型主卡与模型池合二为一，标题统一为「对话模型」
    expect(panel.find('.mk-card__head .mk-card__title').text()).toBe('教学对话模型');
    // 2026-11-11 路径 A：供应商条整段撤掉，这页只有平台通道；自建通道仍可由注册表文件配置
    expect(wrapper.find('.mpp-list').exists()).toBe(false);
    expect(wrapper.findAll('.mpp-item')).toHaveLength(0);
    expect(panel.findAll('.mpp-prov')).toHaveLength(0);
    expect(panel.text()).not.toContain('Acme 网关');
    const detail = wrapper.find('.mpp .mk-card__head');
    expect(detail.text()).toContain('教学对话模型');
    expect(detail.find('.mpp-type').exists()).toBe(false);
    // 2026-11-07 用户「提回去」：连接回到页顶常驻卡，模型卡面上不再重复地址
    // 2026-11-09：收起态只留主机，完整地址进 title（模型卡面依旧一个字都不印）
    expect(wrapper.find('.ac-topbar').exists()).toBe(true);
    expect(wrapper.find('.ac-topbar').text()).toContain('api.example.com');
    expect(wrapper.find('.ac-topbar__host').attributes('title')).toContain('api.example.com');
    expect(wrapper.find('.ac-ps').exists()).toBe(false);
    expect(wrapper.find('.ac-conn-open').exists()).toBe(false);
    expect(wrapper.find('.ac-conn-setup').exists()).toBe(false);
    expect(wrapper.find('.mpp .mk-card__head').text()).not.toContain('https://api.example.com/v1');
    // 上游读数文案撤掉（2026-10-28）：无异常、无未保存时不占卡头
    expect(wrapper.find('.mpp-head__id .ac-models-meta').exists()).toBe(false);
    // 模型是否可用由行内「测试」回答；通道测试在连接设置弹层里
    // 两段式（2026-11-03 用户「把步骤序号和分层彻底删掉」）：没有步号、没有步骤标题行
    expect(wrapper.findAll('.mpp-step, .mpp-step__no')).toHaveLength(0);
    // 模型区没有工具栏行（2026-11-04 用户「没有意义，这里」+「这个彻底不要」）：
    // 列表标题、条数、默认读数都撤了，「＋ 添加模型」上移到卡头右组
    expect(wrapper.find('.mpp-toolbar').exists()).toBe(false);
    expect(wrapper.find('.mpp-models__count').exists()).toBe(false);
    expect(wrapper.find('.mpp-models').text()).not.toContain('已挂载模型');
    expect(wrapper.find('.mpp-models').text()).not.toContain('默认：');
    expect(wrapper.findAll('.mpp-add').map((b) => b.text())).toEqual(['＋ 从上游添加']);
    /* 2026-12-09 用户「新增一个模型还是比较麻烦」：手动录入从清单弹窗底栏提到卡头，
       与主按钮并列——两个入口职责不同（拉清单勾选 / 直接填 ID）。 */
    expect(wrapper.find('.mpp-manual').text()).toBe('手动填写 ID');
    // 上游读数与「重新获取」不再常驻：拉清单并入「＋ 添加模型」（2026-11-04 用户「多此一举」）
    expect(wrapper.find('.mpp-toolbar__meta').exists()).toBe(false);
    expect(wrapper.find('.mpp-upstream').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('上游清单');
    await openConnSettings(wrapper);
    // 2026-11-03 用户「只有模型级别的连通性」：连接段里的通道级「测试连通性」撤除
    expect(wrapper.findAll('.ac-conn-modal__test')).toHaveLength(0);
    expect(wrapper.text()).not.toContain('测试连通性');
    // 只读能力表与别名映射都已从本页退役
    expect(wrapper.find('.ac-registry--aliases').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('接入通道与能力限额');
    wrapper.unmount();
  });


  it('虚拟学习者容量已搬回它自己的页面（本页不再有该页签）', async () => {
    const wrapper = await mountApiConfig();
    // 2026-10-25 用户「这个组整个页面我觉得做的不好…可以功能打散」：容量配置回 /admin/virtual-learners
    expect(wrapper.find('.vl-settings').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('虚拟学习者 RPM 上限');
    wrapper.unmount();
  });

  /* 2026-12-17 用户走查：01/02/03/04 步骤号与「有的在卡里、有的在卡外」的容器语言撤掉，
     四段统一为同一张 mk-card + 标准卡头；所有「配置」入口统一为同一枚 mk-btn--sm。 */
  it('单页：四段统一为 mk-card，无 01–04 步骤号；对话模型主卡 + 三列专项引擎 + 外部增强常驻', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();
    // 一级页签已撤；供应商面板与调用策略同屏
    expect(wrapper.find('.ac-tabs').exists()).toBe(false);
    expect(wrapper.find('.mpp').exists()).toBe(true);
    // 2026-11-07 用户「提回去」：连接参数回到页顶常驻卡，不再藏进弹窗
    expect(wrapper.text()).not.toContain('全站调用策略');
    expect(wrapper.findAll('.ac-policy__num')).toHaveLength(0);
    expect(wrapper.find('.ac-topbar').exists()).toBe(true);
    expect(wrapper.find('.ac-conn').exists()).toBe(false);
    expect(wrapper.find('#mpp-platform-panel-conn').exists()).toBe(false);
    // 五段是并列 mk-card 子卡：接口 / 教学对话模型 / 知识检索与辅助模型 / 联网查资料 / MCP 与外部工具
    expect(wrapper.findAll('.ac-step-num, .xsp__step')).toHaveLength(0);
    expect(wrapper.findAll('.ac-conn-body > .mk-card')).toHaveLength(5);
    expect(wrapper.find('.ac-slot-card').exists()).toBe(false);
    // 03 的节头在卡内，三列槽位是同一张卡的分区，不再各自起 mk-card
    expect(wrapper.find('.ac-infra > .mk-card__head').text()).toContain('知识检索与辅助模型');
    expect(wrapper.findAll('.ac-infra .mpp-eng')).toHaveLength(3);
    expect(wrapper.findAll('.ac-infra .mpp-eng.mk-card')).toHaveLength(0);
    // 「配置」按钮统一：01 接口 / 02 每模型 / 03 每槽位 / 04 联网资料，全部同一枚 mk-btn--sm，文案一致
    const configButtons = wrapper.findAll('button').filter((b) => b.text() === '配置');
    expect(configButtons.length).toBeGreaterThanOrEqual(4);
    for (const b of configButtons) {
      expect(b.classes()).toContain('mk-btn');
      expect(b.classes()).toContain('mk-btn--sm');
    }
    expect(wrapper.find('.mpp #mpp-platform-panel-models').exists()).toBe(true);
    expect(wrapper.find('.mpp-config').exists()).toBe(false);
    // 单列：正文只剩模型清单一块
    expect(wrapper.findAll('.mpp-step, .mpp-step__no, .mpp-step__name')).toHaveLength(0);
    expect(wrapper.find('.mpp-body .mpp-side').exists()).toBe(false);
    expect(wrapper.find('.mpp-models').exists()).toBe(true);
    // 卡头右组主次分明：手动添加（次级链接）+ ＋ 添加模型（主按钮）
    const head = wrapper.find('.mpp > .mk-card__head');
    expect(head.findAll('.mk-btn').map((b) => b.text())).toEqual(['＋ 从上游添加']);
    expect(head.find('.mpp-manual').text()).toBe('手动填写 ID');
    expect(head.find('.mpp-regreload').exists()).toBe(false);
    // 二级页签也撤了：没有 tab 控件，内容常驻
    expect(wrapper.findAll('.mpp-subtabs').length).toBe(0);
    expect(wrapper.findAll('.mk-subtab').length).toBe(0);
    expect(wrapper.find('#mpp-platform-panel-models').exists()).toBe(true);
    expect(wrapper.find('#mpp-platform-panel-infra').exists()).toBe(true);
    expect(wrapper.find('#mpp-platform-panel-generation').exists()).toBe(false);
    for (const id of ['models', 'infra']) {
      expect((wrapper.find(`#mpp-platform-panel-${id}`).attributes('style') || '')).not.toContain('display: none');
    }
    // 四步主线卡各有业务角色标签
    expect(wrapper.text()).toContain('教学对话模型');
    expect(wrapper.text()).toContain('知识向量');
    expect(wrapper.text()).toContain('检索重排');
    expect(wrapper.text()).not.toContain('基础设施');
    const listText = wrapper.find('.mpp-models__list').text();
    expect(listText).toContain('deepseek-v4-flash');
    expect(listText).not.toContain('BAAI/bge-m3');
    const areas = wrapper.findAll('.mpp-eng');
    expect(areas).toHaveLength(3);
    expect(areas[0].text()).toContain('BAAI/bge-m3');
    expect(areas[1].text()).toContain('BAAI/bge-reranker-v2-m3');
    expect(areas[2].text()).toContain('startlux-decision-27b-autothink');
    // 2026-11-04「让布局自己说话」：模型行下不再有连接归属 / 维度这类次级说明行；
    // 同时复用的卡也不能把平台地址重复印在卡面上
    expect(areas[1].text()).not.toContain('复用对话模型的连接');
    expect(areas[1].text()).not.toContain('https://newapi.wenflow.org');
    expect(wrapper.text()).not.toContain('基础设施模型');
    expect(wrapper.text()).not.toContain('平台必需');
    expect(wrapper.text()).not.toContain('资料语义召回');
    // 旧的独立基础设施卡、「平台默认生成参数」与平台默认块都已撤
    expect(wrapper.find('#ac-infra').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('平台默认生成参数');
    expect(wrapper.text()).not.toContain('平台默认与别名');
    expect(wrapper.text()).not.toContain('默认思考');
    expect(wrapper.text()).not.toContain('结构化输出');
    expect(wrapper.findAll('.ac-registry')).toHaveLength(0);
    expect(wrapper.find('.ac-fold').exists()).toBe(false);
    wrapper.unmount();
  });

  /** F8-2（运营走查）+ 2026-10-27 接入流程：
   *  ① 已保存过清单时「已拉取 N 个」直接可见（不要求进页先拉一次）；
   *  ② 获取模型即把地址/密钥/清单一起落盘（流程第 2 步），不再要求先点「保存连接」；
   *  ③ 落盘后不出现「未保存」徽标。 */
  it('F8-2：已保存清单直接可见；获取模型即保存连接，不残留未保存徽标', async () => {
    const savedCfg = {
      apiUrl: 'https://api.example.com/v1',
      apiKeyConfigured: true,
      availableModels: ['model-a', 'model-b'],
      defaultModel: 'model-a',
      defaultThinkingMode: 'default' as const,
      defaultReasoningEffort: 'default' as const,
      connectionStatus: 'connected',
      lastCheckedAt: '2026-08-13T09:00:00.000Z',
      networkPolicy: { adminAccessMode: 'private' as const, adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
    };
    // ① 已保存清单（liveApiConfig 播种）：读数行不出现，无未保存提示
    liveApiConfig.value = savedCfg;
    const saved = await mountApiConfig();
    await openPlatformSettings(saved);
    expect(saved.find('.ac-models-meta').exists()).toBe(false);
    saved.unmount();

    // ② 未保存清单：获取模型即落盘（不再有独立保存步骤）
    liveApiConfig.value = { ...savedCfg, availableModels: [] };
    let persisted: string[] = [];
    getConfigMock.mockImplementation(async () => ({
      data: { data: { ...savedCfg, availableModels: [...persisted] } }
    }));
    testConnectionMock.mockResolvedValue({
      data: { data: { connected: true, modelsCount: 2, models: ['m-1', 'm-2'] } }
    });
    updateConfigMock.mockImplementation(async (payload: { availableModels?: string[] }) => {
      if (payload?.availableModels) persisted = [...payload.availableModels];
      return { data: { data: {} } };
    });

    const wrapper = await mountApiConfig();
    await openPlatformSettings(wrapper);
    const fetchBtn = wrapper.findAll('.mk-btn').find((b) => b.text().includes('从上游添加'))!;
    expect(fetchBtn).toBeTruthy();
    await fetchBtn.trigger('click');
    await flushPromises();
    await nextTick();
    await flushPromises();

    /* 2026-11-05 用户「为什么每次点开添加模型右上角会这样」：打开弹窗顺带的那次拉取只读——
       不写连接、不弹「已保存连接」。选模型不该反过来变成写连接的时机。 */
    expect(testConnectionMock).toHaveBeenCalled();
    expect(updateConfigMock).not.toHaveBeenCalled();

    // 用户自己点「重新获取」才是这条流程的提交点：清单与连接状态一起落盘
    const refetchBtn = wrapper.findAll('.mk-btn').find((b) => b.text().includes('重新获取'))!;
    expect(refetchBtn, '弹窗里应有「重新获取」').toBeTruthy();
    await refetchBtn.trigger('click');
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(updateConfigMock).toHaveBeenCalledWith(expect.objectContaining({
      availableModels: ['m-1', 'm-2'],
      // 拉取结果随连接域落盘，刷新后「连接正常 · N 前」不再回退到旧时间
      connectionStatus: 'connected',
      lastCheckedAt: expect.any(String)
    }));
    // ③ 不再有「保存连接」分段按钮与「未保存」徽标
    expect(wrapper.find('.ac-sec__save').exists()).toBe(false);
    expect(wrapper.find('.ac-models-meta').exists()).toBe(false);
    wrapper.unmount();
  });

  /* 2026-11-29 P0：上游清单不再是一个要单独提交的状态。
     打开弹窗那次拉取仍只读；用户确认引入后，清单随连接静默落库。 */
  it('引入模型后静默同步上游清单，不再出现「清单未保存 / 保存清单」', async () => {
    const savedCfg = {
      apiUrl: 'https://api.example.com/v1',
      apiKeyConfigured: true,
      availableModels: ['model-a'],
      defaultModel: 'model-a',
      defaultThinkingMode: 'default' as const,
      defaultReasoningEffort: 'default' as const,
      connectionStatus: 'connected',
      lastCheckedAt: '2026-08-13T09:00:00.000Z',
      networkPolicy: { adminAccessMode: 'private' as const, adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
    };
    liveApiConfig.value = savedCfg;
    let persisted = [...savedCfg.availableModels];
    getConfigMock.mockImplementation(async () => ({
      data: { data: { ...savedCfg, availableModels: [...persisted] } }
    }));
    testConnectionMock.mockResolvedValue({ data: { data: { connected: true, modelsCount: 2, models: ['model-a', 'model-b'] } } });
    updateConfigMock.mockImplementation(async (payload: { availableModels?: string[] }) => {
      if (payload?.availableModels) persisted = [...payload.availableModels];
      return { data: { data: {} } };
    });

    const wrapper = await mountApiConfig();
    await wrapper.find('.mpp-add').trigger('click');
    await flushPromises();
    await nextTick();
    await flushPromises();
    // 打开弹窗的拉取只读，清单还没落库，但也不该有「保存清单」这一层
    expect(updateConfigMock).not.toHaveBeenCalled();
    expect(wrapper.find('.ac-models-meta').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('保存清单');
    expect(wrapper.text()).not.toContain('清单未保存');

    // 勾选并确认引入：注册表写入成功后，宿主静默把这次拉到的清单补进连接配置
    const row = wrapper.findAll('.pmd-row').find((r) => r.text().includes('model-b'))!;
    await row.find('input').setValue(true);
    await nextTick();
    await wrapper.findAll('.pmd-foot button').find((b) => b.text() === '确认引入')!.trigger('click');
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(updateConfigMock).toHaveBeenCalledWith(expect.objectContaining({
      availableModels: ['model-a', 'model-b'],
    }));
    expect(wrapper.text()).not.toContain('保存清单');
    wrapper.unmount();
  });

  /* 2026-11-04 用户「只保留添加模型，手动录入放到添加模型的页面里面」：
     手动录入只剩勾选浮窗底栏一处，所以上游返回 0 个模型时也必须开窗——
     否则「清单里没有」这件事在页面上就没有出口了。 */
  it('上游返回 0 个模型也开勾选浮窗：手动录入是它的兜底出口', async () => {
    const cfg = {
      apiUrl: 'https://api.example.com/v1',
      apiKeyConfigured: true,
      availableModels: [] as string[],
      defaultModel: '',
      defaultThinkingMode: 'default' as const,
      defaultReasoningEffort: 'default' as const,
      connectionStatus: 'connected' as const,
      lastCheckedAt: '2026-08-13T09:00:00.000Z',
      networkPolicy: { adminAccessMode: 'private' as const, adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
    };
    liveApiConfig.value = cfg;
    getConfigMock.mockImplementation(async () => ({ data: { data: { ...cfg } } }));
    testConnectionMock.mockResolvedValue({ data: { data: { connected: true, modelsCount: 0, models: [] } } });
    updateConfigMock.mockImplementation(async () => ({ data: { data: {} } }));

    const wrapper = await mountApiConfig();
    await openPlatformSettings(wrapper);
    const addBtn = wrapper.find('.mpp-add');
    await addBtn.trigger('click');
    await flushPromises();
    await nextTick();
    await flushPromises();

    expect(wrapper.find('.pmd').exists(), '0 个模型时也要开窗，手动录入才有出口').toBe(true);
    expect(wrapper.find('.pmd-manual').text()).toContain('手动录入模型 ID');
    wrapper.unmount();
  });

  /* 2026-10-27 流程：第 1 步要求「填链接和 key」。换了地址却没重填密钥时，
     不能拿旧密钥去试新端点，也不能把旧密钥存到新地址上。 */
  it('流程：换地址但没重填 API Key 时，连接设置不允许保存', async () => {
    liveApiConfig.value = {
      apiUrl: 'https://api.example.com/v1',
      apiKeyConfigured: true,
      availableModels: ['model-a'],
      defaultModel: 'model-a',
      defaultThinkingMode: 'default' as const,
      defaultReasoningEffort: 'default' as const,
      connectionStatus: 'connected',
      lastCheckedAt: '2026-08-13T09:00:00.000Z',
      networkPolicy: { adminAccessMode: 'private' as const, adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
    };
    const wrapper = await mountApiConfig();
    await flushPromises();
    await openConnSettings(wrapper);
    await wrapper.find('.ac-conn-dlg input[placeholder="https://api.example.com/v1"]').setValue('https://new.example.com/v1');
    await nextTick();
    await connSaveBtn(wrapper).trigger('click');
    await flushPromises();
    expect(testConnectionMock).not.toHaveBeenCalled();
    expect(updateConfigMock).not.toHaveBeenCalled();
    // 卡片保持展开，运营可以看到「更换服务地址需重新输入密钥」
    expect(wrapper.find('.ac-conn-dlg').exists()).toBe(true);
    expect(wrapper.find('.ac-keyhint').text()).toContain('重新输入密钥');
    wrapper.unmount();
  });

  /* 2026-10-27 用户「不再做独立连通性验证」：不维护测试用模型下拉。
     2026-11-03 用户「只有模型级别的连通性」：那枚「绿勾结论」撤除。
     2026-11-07 用户新指令要求页顶摘要行有「测试连接」，故以**新语义**回来：
     只回答「这个地址 + 密钥能不能连上」，用 toast 说结果，不进徽章、不写库、
     不冒充「上次获取模型」。逐模型能不能调，仍然只看行内「测试」。 */
  it('通道测试只探活：说了算的是 toast，不写连接状态、不出现「测试连通性」结论', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();
    expect(wrapper.text()).not.toContain('测试用模型');
    expect(wrapper.find('.ac-test').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('测试连通性');
    expect(wrapper.find('.ac-conn-modal__test').exists()).toBe(false);
    // 卡头动作区的「测试连接」在，且只读（不落盘）
    const testBtn = wrapper.findAll('.ac-topbar__acts button').find((b) => b.text() === '测试连接')!;
    expect(testBtn).toBeTruthy();
    testConnectionMock.mockResolvedValue({ data: { data: { connected: true, modelsCount: 2, models: ['m-1', 'm-2'] } } });
    await testBtn.trigger('click');
    await flushPromises();
    expect(testConnectionMock).toHaveBeenCalledTimes(1);
    expect(updateConfigMock, '测试连接不写配置').not.toHaveBeenCalled();
    wrapper.unmount();
  });

  /* 2026-10-27 P1：获取与重置都绑定到当前通道；
     2026-11-05 用户「连接设置和添加模型合并到一起吧，只保留添加模型」——
     连接整段进弹窗，卡面只剩「＋ 添加模型」一颗按钮；
     未配置也不例外（旧的两段式「连接条原地变表单」随入口一起撤除）。 */
  it('连接未配置：打开「＋ 添加模型」就地填地址与密钥，卡面不再裸露表单', async () => {
    // 空配置：地址与密钥都没配过
    liveApiConfig.value = null
    const wrapper = await mountApiConfig()
    await flushPromises()

    expect(wrapper.find('.ac-conn-setup').exists()).toBe(false)
    expect(wrapper.find('.ac-conn-open').exists()).toBe(false)
    expect(wrapper.find('.mpp input[placeholder="https://api.example.com/v1"]').exists()).toBe(false)

    await openConnSettings(wrapper)
    const form = wrapper.find('.ac-conn-dlg')
    expect(form.findAll('.mk-field__label').map((l) => l.text())).toContain('服务地址')
    expect(form.findAll('.mk-field__label').map((l) => l.text())).toContain('API Key')
    // 未配置时密钥占位说「输入 API Key」，不是「留空则沿用已配置」
    expect(form.find('input[type="password"]').attributes('placeholder')).toBe('输入 API Key')
    // 页面上不再有独立的「上游清单」块（未配置与否都不渲染）
    expect(wrapper.find('.mpp-upstream').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('上游清单')
    wrapper.unmount()
  })

  it('P1：页头干净；添加模型即拉清单，重置在页顶连接卡里，卡头无刷新钮', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();
    // 页头不再有任何动作（用户「最右上角那个多余的按钮…保持顶部干净」）
    expect(wrapper.findAll('.mk-pagehead__actions > button').map((b) => b.text())).toEqual([])
    expect(wrapper.text()).not.toContain('连接并拉取')
    // 独立的「重新获取 / 上游清单」出口已撤；上游拉取只在「＋ 添加模型」里发生
    expect(wrapper.find('.mpp-upstream').exists()).toBe(false)
    expect(wrapper.findAll('.mpp-add').map((b) => b.text())).toEqual(['＋ 从上游添加'])
    // 重读本机注册表（读盘）的图标钮已撤（2026-11-04 用户「不要有刷新」）
    expect(wrapper.find('.mpp > .mk-card__head .mpp-regreload').exists()).toBe(false)
    // 模型区没有第二颗保存 / 重置，避免「先点哪个」的分裂
    expect(wrapper.find('.mpp-models').text()).not.toContain('重置此通道')
    expect(wrapper.find('.mpp-models').text()).not.toContain('保存')
    // 重置此通道跟着「连接」这一段走：在页顶连接卡的保存行右端，不在模型卡里
    await openConnSettings(wrapper)
    expect(wrapper.find('.ac-conn-dlg .mk-modal__foot').text()).toContain('重置此通道')
    expect(wrapper.find('.mpp').text()).not.toContain('重置此通道')
    wrapper.unmount()
  })

  /* #13：后端 POST /admin/api-config/reset 能力早已存在；2026-10-27 P1 从页头收进通道详情 */
  it('#13：重置入口在页顶连接卡，确认后调用 reset API；取消则不调用', async () => {
    const wrapper = await mountApiConfig();
    await openConnSettings(wrapper)
    const btn = wrapper.findAll('.ac-conn-dlg .mk-modal__foot button').find((b) => b.text() === '重置此通道');
    expect(btn, '连接卡里应有重置入口').toBeTruthy();
    // 入口悬停写清动作范围；细节在确认框展开
    expect(btn!.attributes('title')).toContain('清空接入配置与网络访问策略');
    expect(btn!.attributes('title')).toContain('已挂载的对话模型保留');

    // 取消 → 不触发
    await btn!.trigger('click');
    await nextTick();
    expect(confirmState.open).toBe(true);
    // H-02：精简后仍保留关键删除范围与后果
    expect(confirmState.title).toContain('重置');
    expect(confirmState.confirmText).toBe('重置接入配置');
    expect(confirmState.message).toContain('模型清单');
    expect(confirmState.message).toContain('平台默认模型与别名');
    expect(confirmState.message).toContain('已挂载的对话模型保留');
    expect(confirmState.message).toContain('向量 / 重排模型会失去连接');
    expect(confirmState.message).toContain('环境变量默认值（未设时需重设默认模型）');
    expect(confirmState.message).toContain('网络访问策略（重启后按环境默认生效）');
    expect(confirmState.message).toContain('不可撤销');
    settleConfirm(false);
    await flushPromises();
    expect(resetConfigMock).not.toHaveBeenCalled();

    // 确认 → 调用 reset
    await btn!.trigger('click');
    await nextTick();
    settleConfirm(true);
    await flushPromises();
    await nextTick();
    expect(resetConfigMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('已迁出的域整块不在：外挂能力 / 虚拟学习者容量 / 安全与访问', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();
    expect(wrapper.text()).not.toContain('外挂能力');
    expect(wrapper.find('#ac-panel-addons').exists()).toBe(false);
    expect(wrapper.find('.vl-settings').exists()).toBe(false);
    wrapper.unmount();
  });

  /* 2026-10-21 用户走查：「平台现在没有这三类分了吧其实，都是按 skill 配置的模型」。
     2026-10-28 用户「这一块彻底不要了」：生成参数整块也撤出，本页不再有默认模型三行。 */
  it('默认路由三行与平台默认块都已退役', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();
    expect(wrapper.find('.ac-route').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('对话默认');
    expect(wrapper.text()).not.toContain('推理默认');
    expect(wrapper.text()).not.toContain('评估默认');
    expect(wrapper.text()).not.toContain('平台默认与别名');
    expect(wrapper.text()).not.toContain('默认思考');
    expect(wrapper.text()).not.toContain('结构化输出');
    wrapper.unmount();
  });

  /* 2026-10-20 用户「这个 tab 重新思考」；2026-10-26 探针下线；2026-10-28 读数整块撤出；
     2026-11-07 用户「提回去」：连接与调用策略回到页顶常驻卡，模型卡面不含连接控件。 */
  it('连接与调用策略在页顶卡里：模型卡面无表单，参数在服务连接卡', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();

    // 服务连接在主卡内；模型卡（.mpp）本身没有任何连接表单
    expect(wrapper.find('.ac-topbar').exists()).toBe(true);
    expect(wrapper.find('.mpp .ac-conn-dlg').exists()).toBe(false);
    expect(wrapper.find('.mpp input[placeholder="https://api.example.com/v1"]').exists()).toBe(false);
    expect(wrapper.find('.ac-conn-open').exists()).toBe(false);
    expect(wrapper.find('.mpp .ac-policy--inline').exists()).toBe(false);

    // 通道条默认态：主机 + 已就绪，不写「密钥已配置」。
    expect(wrapper.find('.ac-topbar__host').text()).toBe('api.example.com');
    expect(wrapper.find('.ac-topbar').text()).not.toContain('密钥已配置');
    await openConnSettings(wrapper);
    expect(wrapper.find('.ac-topbar__host').exists()).toBe(true);
    // 地址 / 重试口径都在连接卡里
    expect((wrapper.find('.ac-conn-dlg input[placeholder="https://api.example.com/v1"]').element as HTMLInputElement).value)
      .toBe('https://api.example.com/v1');
    expect(wrapper.find('.ac-conn-dlg').text()).toContain('最大尝试次数');
    const policy = wrapper.findAll('.ac-conn-policy .mk-field');
    expect(policy).toHaveLength(3);
    const labels = policy.map((f) => f.find('.mk-field__label').text());
    expect(labels).toEqual(['最大尝试次数', '重试间隔（毫秒）', 'RPM 上限']);
    // 2026-11-02 评审：「0 = 不限」「含首次」原先只藏在标签 title 里，改成每个字段下的可见提示
    // R12：字段语义是「含首次调用的总尝试上限」——旧标签「最大重试」与「含首次」自相矛盾。
    //       标签与提示统一成「尝试次数」，并写明 N 次尝试 = N−1 次重试（保存值仍是 N，不差 1）。
    const attemptsHint = policy[0].find('.mk-field__hint').text();
    expect(attemptsHint).toContain('含首次调用');
    expect(attemptsHint).toContain('最多尝试 N 次');
    expect(attemptsHint).toContain('最多重试 N−1 次');
    expect(wrapper.find('.ac-conn-dlg').text()).not.toContain('最大重试');
    expect(policy[2].find('.mk-field__hint').text()).toContain('0 表示不限');
    const connText = wrapper.find('.ac-topbar').text();
    expect(connText).not.toContain('所有供应商共用');
    expect(connText).not.toContain('传输重试');
    expect(connText).not.toContain('Retry-After');
    expect(connText).not.toContain('随机抖动');
    // 2026-10-28 读数整块撤出：健康读数归健康中心，跑批读数归虚拟学习者页
    expect(wrapper.find('.ac-policy__side').exists()).toBe(false);
    expect(wrapper.find('.ac-stat').exists()).toBe(false);
    // 探针与能力胶囊整块下线
    expect(wrapper.text()).not.toContain('能力探针');
    expect(wrapper.text()).not.toContain('立即探测');
    expect(wrapper.find('.ac-hpills').exists()).toBe(false);
    // 虚拟学习者容量在它自己的页面，本页不挂
    expect(wrapper.find('.vl-settings').exists()).toBe(false);
    wrapper.unmount();
  });

  /* R16 复核（2026-12-22）：用户走查「最大重试（值 5）」场景——HEAD 已由 R12 统一为「最大尝试次数」。
     值 N 语义是含首次的总尝试上限，原样提交 maxUpstreamAttempts=N（不换算、不联动传输重试数）。 */
  it('值 5：标题「最大尝试次数」+ 含首次说明；保存仍原样提交 maxUpstreamAttempts=5（不差 1）', async () => {
    getReliabilityMock.mockResolvedValue({ data: { data: { settings: { maxUpstreamAttempts: 5, maxTransportRetries: 2, maxLogicalRetries: 1, defaultRequestTimeoutMs: 600000, retryBaseDelayMs: 2000, maxRetryAfterMs: 30000, jitterEnabled: true } } } });
    const wrapper = await mountApiConfig();
    await flushPromises();
    await openConnSettings(wrapper);
    const policy = wrapper.findAll('.ac-conn-policy .mk-field');
    expect(policy[0].find('.mk-field__label').text()).toBe('最大尝试次数');
    expect(policy[0].find('.mk-field__hint').text()).toContain('含首次调用');
    expect(wrapper.find('.ac-conn-dlg').text()).not.toContain('最大重试');
    const attemptsInput = policy[0].find('input');
    expect((attemptsInput.element as HTMLInputElement).value).toBe('5');
    // 触发一次 input 让保存钮启用，再把值改回 5：确认提交的是 5 而不是 4/6
    await attemptsInput.setValue(6);
    await attemptsInput.setValue(5);
    await nextTick();
    await connSaveBtn(wrapper).trigger('click');
    await flushPromises();
    expect(updateReliabilityMock).toHaveBeenCalledTimes(1);
    expect(updateReliabilityMock.mock.calls[0][0]).toMatchObject({ maxUpstreamAttempts: 5, maxTransportRetries: 2 });
    wrapper.unmount();
  });

  /* 收掉细项后，保存仍要把库里现值的整组字段回传——否则后端 partial 合并会把
     没露出的传输重试 / 超时重置成默认值，等于悄悄改了策略。
     也不得把「最大尝试次数」联动到同模型重试数：两者是各自独立的预算；界面值 N 原样落库。 */
  it('只露三个字段时，保存回传完整策略（隐藏项与同模型重试均沿用现值）', async () => {
    const wrapper = await mountApiConfig();
    await flushPromises();
    await openConnSettings(wrapper);
    const retryInput = wrapper.find('.ac-conn-policy input[type="number"]');
    await retryInput.setValue(6);
    await nextTick();
    await connSaveBtn(wrapper).trigger('click');
    await flushPromises();
    expect(updateReliabilityMock).toHaveBeenCalledTimes(1);
    expect(updateReliabilityMock.mock.calls[0][0]).toMatchObject({
      maxUpstreamAttempts: 6,
      // 不联动：保留现值 1
      maxTransportRetries: 1,
      // 其余细项同样沿用 beforeEach 里的现值
      maxLogicalRetries: 1,
      defaultRequestTimeoutMs: 600000,
      retryBaseDelayMs: 2000,
      maxRetryAfterMs: 30000,
      jitterEnabled: true,
    });
    wrapper.unmount();
  });

  /* P0（2026-11-04）：平台默认模型此前无处可设——运行时只认 DB platform_api_configs.defaultModel，
     文件 defaults 只是展示（MODEL_GATEWAY_DESIGN §0 补记），而「平台默认与别名」整块 2026-10-28 撤出。
     纯 UI 部署（不写 env AI_MODEL）走完「填地址 → 拉清单 → 挂模型」后第一次调用会直接失败。 */
  describe('P0：平台默认模型', () => {
    /** 接入配置（live 层模块 ref 跨用例共享，所以每条用例显式种一份，不靠上一条的残留） */
    function seedConfig(patch: Partial<{ defaultModel: string }> = {}) {
      const config = {
        apiUrl: 'https://api.example.com/v1',
        apiKeyConfigured: true,
        availableModels: ['deepseek-v4-flash', 'agnes-3.0-flash'],
        defaultModel: 'model-a',
        defaultThinkingMode: 'default' as const,
        defaultReasoningEffort: 'default' as const,
        connectionStatus: 'connected',
        lastCheckedAt: '2026-08-13T09:00:00.000Z',
        networkPolicy: { adminAccessMode: 'private' as const, adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] },
        ...patch
      };
      liveApiConfig.value = config;
      getConfigMock.mockResolvedValue({ data: { data: { ...config } } });
    }

    it('首个挂载模型自动成为平台默认（缺省时兜底一次）', async () => {
      seedConfig({ defaultModel: '' });
      const wrapper = await mountApiConfig();
      await flushPromises();
      expect(updateConfigMock).toHaveBeenCalledTimes(1);
      expect(updateConfigMock.mock.calls[0][0]).toMatchObject({
        defaultModel: 'deepseek-v4-flash',
        // PUT 是字段级合并：其余字段按现值带回，apiKey 传空串（后端沿用已存密钥）
        apiUrl: 'https://api.example.com/v1',
        apiKey: ''
      });
      wrapper.unmount();
    });

    it('已有平台默认绝不改写（自动种默认只在缺省时兜底一次）', async () => {
      seedConfig();
      const wrapper = await mountApiConfig();
      await flushPromises();
      expect(updateConfigMock).not.toHaveBeenCalled();
      wrapper.unmount();
    });

    it('面板「设为默认」落盘到接入配置（默认存 DB，不在注册表文件里）', async () => {
      seedConfig();
      const wrapper = await mountApiConfig();
      await flushPromises();
      const panel = wrapper.findComponent(ModelProvidersPanel);
      expect(panel.exists()).toBe(true);
      // 宿主把 live 配置里的默认传给面板（面板只显示、不自己写）
      expect(panel.props('defaultModel')).toBe('model-a');
      panel.vm.$emit('setDefault', 'model-b');
      await flushPromises();
      expect(updateConfigMock).toHaveBeenCalledTimes(1);
      expect(updateConfigMock.mock.calls[0][0]).toMatchObject({
        defaultModel: 'model-b',
        apiUrl: 'https://api.example.com/v1',
        apiKey: ''
      });
      wrapper.unmount();
    });

    it('连接还有未保存改动时挡下设默认（避免回显冲掉未保存的连接）', async () => {
      seedConfig();
      const wrapper = await mountApiConfig();
      await flushPromises();
      await openConnSettings(wrapper);
      await wrapper.find('.ac-conn-dlg .mk-field__input').setValue('https://api.changed.com/v1');
      await nextTick();
      wrapper.findComponent(ModelProvidersPanel).vm.$emit('setDefault', 'model-b');
      await flushPromises();
      expect(updateConfigMock).not.toHaveBeenCalled();
      wrapper.unmount();
    });

    it('删掉当前默认模型时改指下一个可用模型（默认不指向已删 id）', async () => {
      seedConfig();
      const wrapper = await mountApiConfig();
      await flushPromises();
      wrapper.findComponent(ModelProvidersPanel).vm.$emit('removeModel', 'model-a');
      await flushPromises();
      expect(updateConfigMock).toHaveBeenCalledTimes(1);
      expect(updateConfigMock.mock.calls[0][0]).toMatchObject({
        defaultModel: 'deepseek-v4-flash'
      });
      wrapper.unmount();
    });
  });
});


/* 2026-12-13：YAML 快速配置恢复可编辑 + 实时校验 + 一键应用；回显与复制仍严格不含密钥。 */
describe('YAML 快速配置（可编辑 + 校验 + 应用）', () => {
  function seedLive() {
    liveApiConfig.value = {
      apiUrl: 'https://api.example.com/v1',
      apiKeyConfigured: true,
      availableModels: ['deepseek-v4-flash', 'agnes-3.0-flash'],
      defaultModel: 'deepseek-v4-flash',
      defaultThinkingMode: 'default' as const,
      defaultReasoningEffort: 'default' as const,
      connectionStatus: 'connected',
      lastCheckedAt: '2026-08-13T09:00:00.000Z',
      networkPolicy: { adminAccessMode: 'private' as const, adminAllowedIps: [], allowPrivateNetwork: true, privateNetworkHosts: [] }
    } as never
    getConfigMock.mockResolvedValue({ data: { data: { ...(liveApiConfig.value as Record<string, unknown>) } } })
  }

  async function settle() {
    for (let i = 0; i < 5; i += 1) {
      await flushPromises()
      await nextTick()
    }
  }
  async function openYaml() {
    const wrapper = await mountApiConfig()
    await wrapper.findAll('button').find((b) => b.text() === 'YAML 快配')!.trigger('click')
    await settle()
    return wrapper
  }

  beforeEach(() => {
    seedLive()
    // 每条用例重置写入类 mock，避免上一条的调用次数 / 拒绝实现串到下一条
    updateConfigMock.mockReset()
    updateConfigMock.mockResolvedValue({ data: { data: {} } })
    updateReliabilityMock.mockReset()
    updateReliabilityMock.mockResolvedValue({ data: { data: {} } })
    addModelsMock.mockReset()
    addModelsMock.mockResolvedValue({ data: { data: {} } })
    updateModelMock.mockReset()
    updateModelMock.mockResolvedValue({ data: { data: {} } })
    removeModelMock.mockReset()
    removeModelMock.mockResolvedValue({ data: { data: {} } })
    updateInfraModelsMock.mockReset()
    updateInfraModelsMock.mockResolvedValue({ data: { data: infraView() } })
    getModelProvidersMock.mockReset()
    getModelProvidersMock.mockResolvedValue({ data: { data: providersView() } })
    getInfraModelsMock.mockReset()
    getInfraModelsMock.mockResolvedValue({ data: { data: infraView() } })
    getReliabilityMock.mockReset()
    getReliabilityMock.mockResolvedValue({
      data: { data: { settings: { maxUpstreamAttempts: 3, maxTransportRetries: 1, maxLogicalRetries: 1, defaultRequestTimeoutMs: 600000, retryBaseDelayMs: 2000, maxRetryAfterMs: 30000, jitterEnabled: true } } }
    })
  })

  it('回显完整可编辑 YAML（含 connection / models / embedding / rerank）且严格不含密钥', async () => {
    const view = providersView()
    const platformModels = (view.providers as Array<{ models: YamlModel[] }>)[0].models
    platformModels[0].pricing = { inputPer1M: 0.5, outputPer1M: 1.2 }
    getModelProvidersMock.mockResolvedValue({ data: { data: view } })

    const w = await openYaml()
    expect(w.find('.ac-text-dlg').exists()).toBe(true)
    const area = w.find<HTMLTextAreaElement>('.ac-text-area')
    expect(area.exists()).toBe(true)
    const applyBtn = w.findAll('button').find((b) => b.text() === '应用配置')
    expect(applyBtn?.exists()).toBe(true)
    expect(applyBtn?.attributes('disabled')).toBeDefined()

    const text = area.element.value
    const parsed = loadYaml(text) as YamlDoc
    expect(parsed.connection).toMatchObject({ baseUrl: 'https://api.example.com/v1' })
    expect(parsed.defaultModel).toBe('deepseek-v4-flash')
    // 2026-12-30（D-06）：评估默认模型退出生效面，YAML 回显不再输出该键（请求体带它也会被后端忽略）
    expect(parsed).not.toHaveProperty('defaultEvaluationModel')
    expect(text).not.toContain('defaultEvaluationModel')
    expect(parsed.models.map((m) => m.id)).toEqual(['deepseek-v4-flash', 'agnes-3.0-flash'])
    expect(parsed.embedding).toMatchObject({ mode: 'own', model: 'BAAI/bge-m3' })
    expect(parsed.rerank).toMatchObject({ mode: 'inherit', model: 'BAAI/bge-reranker-v2-m3' })
    expect(text).not.toContain('sk-')
    expect(text).not.toContain('····')
    w.unmount()
  })

  it('编辑非法 YAML 时实时报错并禁用应用；修改合法内容后可一键应用', async () => {
    const w = await openYaml()
    const area = w.find<HTMLTextAreaElement>('.ac-text-area')
    await area.setValue('models: [unclosed')
    await nextTick()
    expect(w.find('.ac-yaml-status--bad').exists()).toBe(true)
    expect(w.findAll('button').find((b) => b.text() === '应用配置')?.attributes('disabled')).toBeDefined()

    await w.findAll('button').find((b) => b.text() === '还原')!.trigger('click')
    await nextTick()
    expect(w.find('.ac-yaml-status--ok').exists()).toBe(true)

    const nextYaml = area.element.value.replace('batchSize: 32', 'batchSize: 64')
    await area.setValue(nextYaml)
    await nextTick()
    expect(w.find('.ac-yaml-status--dirty').exists()).toBe(true)
    const applyBtn = w.findAll('button').find((b) => b.text() === '应用配置')!
    expect(applyBtn.attributes('disabled')).toBeUndefined()
    await applyBtn.trigger('click')
    await nextTick()
    // H-05：应用前先走统一确认框；确认后才写入
    expect(confirmState.open).toBe(true)
    expect(confirmState.title).toBe('应用 YAML 配置')
    expect(confirmState.message).toContain('基础设施：向量模型配置')
    expect(confirmState.message).toContain('逐项生效，失败不回滚')
    expect(confirmState.message).toContain('语法校验不代表上游可调用')
    settleConfirm(true)
    await settle()
    expect(updateInfraModelsMock).toHaveBeenCalledWith(expect.objectContaining({
      embedding: expect.objectContaining({ batchSize: 64 }),
    }))
    w.unmount()
  })

  it('确认框列出模型增/改/删与连接、默认模型、调用策略、基础设施；取消不写入，确认后逐项写入', async () => {
    const w = await openYaml()
    const area = w.find<HTMLTextAreaElement>('.ac-text-area')
    const doc = loadYaml(area.element.value) as EditableYamlDoc
    doc.models = [
      { ...doc.models[0], label: 'DeepSeek V4 Flash 改' },
      { id: 'new-model', tier: 'chat', supportsThinking: false, vision: false },
    ]
    doc.defaultModel = 'new-model'
    doc.connection.baseUrl = 'https://api.changed.example/v1'
    doc.connection.apiKey = 'sk-new-key'
    doc.connection.maxUpstreamAttempts = 5
    doc.embedding.batchSize = 64
    await area.setValue(dumpYaml(doc, { lineWidth: 88, noRefs: true }))
    await nextTick()
    expect(w.find('.ac-yaml-status--dirty').exists()).toBe(true)

    const applyBtn = w.findAll('button').find((b) => b.text() === '应用配置')!
    expect(applyBtn.attributes('disabled')).toBeUndefined()
    await applyBtn.trigger('click')
    await nextTick()
    expect(confirmState.open).toBe(true)
    expect(confirmState.title).toBe('应用 YAML 配置')
    expect(confirmState.confirmText).toBe('应用配置')
    const message = confirmState.message
    expect(message).toContain('模型：新增 1（new-model）；修改 1（deepseek-v4-flash）；删除 1（agnes-3.0-flash）')
    expect(message).toContain('服务地址：https://api.example.com/v1 → https://api.changed.example/v1')
    expect(message).toContain('更新 API Key')
    expect(message).toContain('默认模型：deepseek-v4-flash → new-model')
    expect(message).toContain('调用策略：最大尝试 3 → 5')
    expect(message).toContain('基础设施：向量模型配置')
    expect(message).toContain('删除的模型需重新添加')
    expect(message).toContain('语法校验不代表上游可调用')

    // 取消：一个写接口都不调，草稿仍是已修改状态
    settleConfirm(false)
    await settle()
    expect(addModelsMock).not.toHaveBeenCalled()
    expect(updateModelMock).not.toHaveBeenCalled()
    expect(removeModelMock).not.toHaveBeenCalled()
    expect(updateConfigMock).not.toHaveBeenCalled()
    expect(updateReliabilityMock).not.toHaveBeenCalled()
    expect(updateInfraModelsMock).not.toHaveBeenCalled()
    expect(w.find('.ac-yaml-status--dirty').exists()).toBe(true)

    // 再次点击并确认：逐项写入
    await applyBtn.trigger('click')
    await nextTick()
    expect(confirmState.open).toBe(true)
    settleConfirm(true)
    await settle()
    expect(addModelsMock).toHaveBeenCalledWith('platform', [expect.objectContaining({ id: 'new-model' })])
    expect(updateModelMock).toHaveBeenCalledWith('platform', 'deepseek-v4-flash', expect.objectContaining({ label: 'DeepSeek V4 Flash 改' }))
    expect(removeModelMock).toHaveBeenCalledWith('platform', 'agnes-3.0-flash')
    expect(updateConfigMock).toHaveBeenCalledWith(expect.objectContaining({
      apiUrl: 'https://api.changed.example/v1',
      apiKey: 'sk-new-key',
      defaultModel: 'new-model',
    }))
    expect(updateReliabilityMock).toHaveBeenCalledWith(expect.objectContaining({ maxUpstreamAttempts: 5 }))
    expect(updateInfraModelsMock).toHaveBeenCalledWith(expect.objectContaining({
      embedding: expect.objectContaining({ batchSize: 64 }),
    }))
    w.unmount()
  })

  it('应用中途失败：错误区与 toast 列出已生效项，并说明其余未写入、未回滚', async () => {
    const w = await openYaml()
    const area = w.find<HTMLTextAreaElement>('.ac-text-area')
    const doc = loadYaml(area.element.value) as EditableYamlDoc
    doc.connection.baseUrl = 'https://api.changed.example/v1'
    doc.embedding.batchSize = 64
    await area.setValue(dumpYaml(doc, { lineWidth: 88, noRefs: true }))
    await nextTick()
    updateInfraModelsMock.mockRejectedValueOnce(new Error('infra update boom'))
    await w.findAll('button').find((b) => b.text() === '应用配置')!.trigger('click')
    await nextTick()
    expect(confirmState.open).toBe(true)
    settleConfirm(true)
    await settle()

    const text = w.text()
    expect(text).toContain('应用失败')
    expect(text).toContain('infra update boom')
    expect(text).toContain('已生效：主通道连接')
    expect(text).toContain('其余未写入，未回滚')
    // toast 同一句：已生效范围不只在页面错误区，也会随短暂提示出现
    expect(toast.toasts.some((t) => t.type === 'error'
      && t.message.includes('已生效：主通道连接')
      && t.message.includes('其余未写入，未回滚'))).toBe(true)
    w.unmount()
  })

  it('第一个写入就失败：明确未写入任何改动，不谎称已生效', async () => {
    const w = await openYaml()
    const area = w.find<HTMLTextAreaElement>('.ac-text-area')
    const doc = loadYaml(area.element.value) as EditableYamlDoc
    doc.connection.baseUrl = 'https://api.changed.example/v1'
    await area.setValue(dumpYaml(doc, { lineWidth: 88, noRefs: true }))
    await nextTick()
    updateConfigMock.mockRejectedValueOnce(new Error('config update boom'))
    await w.findAll('button').find((b) => b.text() === '应用配置')!.trigger('click')
    await nextTick()
    expect(confirmState.open).toBe(true)
    settleConfirm(true)
    await settle()

    const text = w.text()
    expect(text).toContain('应用失败')
    expect(text).toContain('config update boom')
    expect(text).toContain('未写入任何改动，配置保持原样')
    expect(text).not.toContain('已生效：')
    w.unmount()
  })

  it('只改注释或空白：确认框如实说明不会写入任何配置', async () => {
    const w = await openYaml()
    const area = w.find<HTMLTextAreaElement>('.ac-text-area')
    await area.setValue(area.element.value + '\n# 只加一行注释\n')
    await nextTick()
    expect(w.find('.ac-yaml-status--dirty').exists()).toBe(true)
    await w.findAll('button').find((b) => b.text() === '应用配置')!.trigger('click')
    await nextTick()
    expect(confirmState.open).toBe(true)
    expect(confirmState.message).toContain('未检测到实际差异')
    expect(confirmState.message).toContain('不会写入')
    settleConfirm(true)
    await settle()
    expect(addModelsMock).not.toHaveBeenCalled()
    expect(updateModelMock).not.toHaveBeenCalled()
    expect(removeModelMock).not.toHaveBeenCalled()
    expect(updateConfigMock).not.toHaveBeenCalled()
    expect(updateReliabilityMock).not.toHaveBeenCalled()
    expect(updateInfraModelsMock).not.toHaveBeenCalled()
    w.unmount()
  })
})
