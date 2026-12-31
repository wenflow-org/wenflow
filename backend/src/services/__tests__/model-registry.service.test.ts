export {}

const platformFindFirst = jest.fn()
const skillConfigsFindMany = jest.fn()
const agentPromptsCount = jest.fn()
const agentCallCount = jest.fn()

jest.mock('../../config/system-database', () => ({
  __esModule: true,
  default: {
    platform_api_configs: { findFirst: platformFindFirst },
    skill_model_configs: { findMany: skillConfigsFindMany },
    agent_prompts: { count: agentPromptsCount }
  }
}))

// agent_call_logs 在主/遥测 schema；429 KPI 必须从 telemetryPrisma 读（审计 P1）。
jest.mock('../../config/telemetry-database', () => ({
  __esModule: true,
  default: { agent_call_logs: { count: agentCallCount } }
}))

import { getModelRegistryOverview } from '../agents/model-registry.service'

const BASE_PLATFORM = {
  id: 'platform',
  defaultModel: 'chat',
  defaultReasoningModel: 'reasoning',
  chatModels: null,
  reasoningModels: null,
  lightModels: null
}

describe('model-registry.service（只读总览）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    platformFindFirst.mockResolvedValue({ ...BASE_PLATFORM })
    skillConfigsFindMany.mockResolvedValue([])
    agentPromptsCount.mockResolvedValue(0)
    agentCallCount.mockResolvedValue(0)
  })

  /* 2026-11-04 用户「去掉降级这个功能，不要」：冷却注册表只服务换模型降级，
     随降级一起下线；429 计数是调用日志的事实，留在总览里。 */
  it('D12：近 1 小时 429 计数进入总览（冷却数已随降级下线）', async () => {
    agentCallCount.mockResolvedValue(7)
    const overview = await getModelRegistryOverview()
    expect(agentCallCount).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ statusCode: 429 })
    }))
    expect(overview.rateLimit).toEqual({ windowMinutes: 60, count429: 7 })
  })

  it('别名默认来自代码注册表，并给出默认选中项', async () => {
    const overview = await getModelRegistryOverview()
    const chat = overview.aliases.find((item) => item.alias === 'chat')!
    expect(chat.source).toBe('code')
    expect(chat.members).toEqual(['deepseek-flash'])
    expect(chat.selected).toBe('deepseek-flash')
    expect(chat.selectedWhenRequiringThinking).toBe('deepseek-flash')
    expect(chat.degradedWhenRequiringThinking).toBe(false)
  })

  it('light 别名在 requireThinking 下不降级（默认成员 deepseek-flash 支持思考）', async () => {
    const overview = await getModelRegistryOverview()
    const light = overview.aliases.find((item) => item.alias === 'light')!
    expect(light.selectedWhenRequiringThinking).toBe('deepseek-flash')
    expect(light.degradedWhenRequiringThinking).toBe(false)
  })

  it('遗留 DB 覆盖列（chatModels）已退役，不再覆盖别名读数或告警', async () => {
    platformFindFirst.mockResolvedValue({
      ...BASE_PLATFORM,
      chatModels: JSON.stringify(['not-registered', 'deepseek-v4-pro'])
    })
    const overview = await getModelRegistryOverview()
    const chat = overview.aliases.find((item) => item.alias === 'chat')!
    expect(chat.source).toBe('code')
    expect(chat.dbMembers).toBeNull()
    expect(chat.selected).toBe('deepseek-flash')
    expect(overview.warnings.some((w) => w.includes('未注册模型'))).toBe(false)
  })

  it('纯 BYOK：自定义具体模型 ID 不触发漂移告警；Skill 残留旧别名才告警', async () => {
    const prevModel = process.env.AI_MODEL
    delete process.env.AI_MODEL
    try {
      platformFindFirst.mockResolvedValue({ ...BASE_PLATFORM, defaultModel: 'custom-byok-model' })
      skillConfigsFindMany.mockResolvedValue([
        { skillId: 'custom-skill', model: 'another-custom-model' },
        { skillId: 'legacy-skill', model: 'light' },
      ])
      const overview = await getModelRegistryOverview()
      expect(overview.warnings.some((w) => w.includes('another-custom-model'))).toBe(false)
      expect(overview.warnings.some((w) => w.includes('custom-byok-model'))).toBe(false)
      expect(overview.warnings.some((w) => w.includes('legacy-skill→light') && w.includes('已废弃的逻辑别名'))).toBe(true)
    } finally {
      if (prevModel === undefined) delete process.env.AI_MODEL
      else process.env.AI_MODEL = prevModel
    }
  })

  it('平台默认模型为别名时给出解析结果与来源', async () => {
    const overview = await getModelRegistryOverview()
    expect(overview.defaults).toMatchObject({
      defaultModelConfigured: 'chat',
      defaultModelResolved: 'deepseek-flash',
      defaultModelSource: 'alias'
    })
    // 2026-11-04：平台不再有「默认推理模型」，总览也不再出这一档读数
    expect(overview.defaults).not.toHaveProperty('defaultReasoningModelResolved')
  })

  /* 2026-12-30（D-06）：defaultEvaluationModel 已退出生效面——总览不再出读数，也不对 DB 遗留列告警。 */
  it('不再暴露评估默认模型读数与告警（DB 遗留列被忽略）', async () => {
    platformFindFirst.mockResolvedValue({ ...BASE_PLATFORM, defaultEvaluationModel: 'outside-catalog-judge' })
    const overview = await getModelRegistryOverview()
    expect(overview.defaults).not.toHaveProperty('defaultEvaluationModelConfigured')
    expect(overview.defaults).not.toHaveProperty('defaultEvaluationModelResolved')
    expect(overview.defaults).not.toHaveProperty('defaultEvaluationModelSource')
    expect(overview.warnings.some((w) => w.includes('评估默认模型'))).toBe(false)
  })

  it('具体模型 id 的来源标记为 concrete', async () => {
    platformFindFirst.mockResolvedValue({ ...BASE_PLATFORM, defaultModel: 'deepseek-v4-pro' })
    const overview = await getModelRegistryOverview()
    expect(overview.defaults.defaultModelSource).toBe('concrete')
    expect(overview.defaults.defaultModelResolved).toBe('deepseek-v4-pro')
  })

  /* 2026-10-24：平台没配默认时运行时落到 env，界面必须说清来源，不能只显示「未配置」。
     2026-11-04：只剩一个默认模型（默认推理模型已撤，AI_MODEL_REASONING 不再被读）。 */
  it('runtimeDefaults 区分界面配置 / env 兜底 / 未配置', async () => {
    const ui = await getModelRegistryOverview()
    expect(ui.runtimeDefaults).toMatchObject({ source: 'ui', model: 'deepseek-flash' })

    const prevModel = process.env.AI_MODEL
    const prevReasoning = process.env.AI_MODEL_REASONING
    platformFindFirst.mockResolvedValue({ ...BASE_PLATFORM, defaultModel: null, defaultReasoningModel: null })
    process.env.AI_MODEL = 'deepseek-v4-pro'
    // 历史环境变量留着也不算数——它已不是任何一档的来源
    process.env.AI_MODEL_REASONING = 'deepseek-flash'
    try {
      const fromEnv = await getModelRegistryOverview()
      expect(fromEnv.runtimeDefaults).toEqual({ model: 'deepseek-v4-pro', source: 'env' })
      delete process.env.AI_MODEL
      delete process.env.AI_MODEL_REASONING
      const none = await getModelRegistryOverview()
      expect(none.runtimeDefaults).toEqual({ model: null, source: 'none' })
    } finally {
      if (prevModel === undefined) delete process.env.AI_MODEL
      else process.env.AI_MODEL = prevModel
      if (prevReasoning === undefined) delete process.env.AI_MODEL_REASONING
      else process.env.AI_MODEL_REASONING = prevReasoning
    }
  })

  it('模型清单含能力与限额（不再有降级链字段）', async () => {
    const overview = await getModelRegistryOverview()
    const main = overview.models.find((model) => model.id === 'deepseek-flash')!
    expect(main.capabilities).toEqual({ supportsThinking: true, reasoningEfforts: ['low', 'high', 'max'] })
    expect(main.limits.maxOutputTokens).toBe(393216)
    expect(main.limits.defaultMaxTokens).toBe(32768)
    const pro = overview.models.find((model) => model.id === 'deepseek-v4-pro')!
    expect(pro.tier).toBe('reasoning')
    expect(pro.capabilities).toEqual({ supportsThinking: true, reasoningEfforts: ['low', 'high', 'max'] })
    expect(pro.limits.maxOutputTokens).toBe(393216)
    expect(pro.limits.defaultMaxTokens).toBe(32768)
    // 降级功能整个下线（2026-11-04）：总览里不再有模型级 / 运行时级兜底链字段
    expect(main).not.toHaveProperty('fallbacks')
    expect(overview).not.toHaveProperty('fallbackChains')
    expect(overview).not.toHaveProperty('runtime')
    expect(overview).not.toHaveProperty('cooldowns')
  })

  it('提示废弃的 prompt model 副本数量', async () => {
    agentPromptsCount.mockResolvedValue(30)
    const overview = await getModelRegistryOverview()
    expect(overview.deprecatedPromptModelCount).toBe(30)
    expect(overview.warnings.some((w) => w.includes('30 条 ACTIVE prompt'))).toBe(true)
  })

  it('供应商 keyConfigured 与运行时同口径：占位 env 视为未配置', async () => {
    const previous = process.env.OPENAI_API_KEY
    process.env.OPENAI_API_KEY = 'sk-your-api-key'
    try {
      const overview = await getModelRegistryOverview()
      const provider = overview.providers.find((p) => p.id === 'custom-provider-example')!
      expect(provider.apiKeyEnv).toBe('OPENAI_API_KEY')
      expect(provider.keyConfigured).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = previous
    }
  })
})
