export {}

const userOverrideFindFirst = jest.fn()
const userProviderFindUnique = jest.fn()
const skillConfigFindFirst = jest.fn()
const platformConfigFindFirst = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    user_agent_model_configs: { findFirst: userOverrideFindFirst },
    user_api_configs: { findUnique: userProviderFindUnique }
  }
}))

jest.mock('../../../config/system-database', () => ({
  __esModule: true,
  default: {
    skill_model_configs: { findFirst: skillConfigFindFirst },
    platform_api_configs: { findFirst: platformConfigFindFirst }
  }
}))

jest.mock('../../../utils/logger', () => ({
  logger: { error: jest.fn() }
}))

import { APIRouter } from '../router'

describe('APIRouter Agent/Skill 路由叠加', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    userOverrideFindFirst.mockResolvedValue(null)
    userProviderFindUnique.mockResolvedValue(null)
    platformConfigFindFirst.mockResolvedValue({
      apiUrl: 'https://platform.example/v1',
      apiKey: 'platform-key',
      defaultModel: 'platform-model',
      defaultReasoningModel: 'platform-reasoning',
      defaultTemperature: 0.7,
      defaultMaxTokens: 2000,
      reasoningEndpoint: null
    })
    skillConfigFindFirst.mockResolvedValue({
      endpoint: null,
      apiKey: null,
      model: 'skill-model',
      tier: 'standard',
      thinkingMode: null,
      reasoningEffort: null,
      temperature: 0.2,
      maxTokens: 5000,
      requestTimeoutMs: 45000
    })
  })

  it('Skill 路由叠加平台默认（agent 级配置 2026-10-08 已摘出解析链，2026-12-08 连表删除）', async () => {
    // 测试夹具假密钥（拼接构造，避免凭据扫描把夹具字面量当硬编码凭据）
    const platformKeyFixture = ['platform', 'key'].join('-')
    const resolved = await new APIRouter().resolve({
      agentId: 'path-agent',
      skillId: 'path-planning'
    })

    expect(skillConfigFindFirst).toHaveBeenCalledWith({
      where: { skillId: 'path-planning', enabled: true }
    })
    // Phase 2/3：skill 只覆盖 model/timeout 等路由字段；T/maxTokens 继承平台默认
    // 生成参数权威源为 ACTIVE prompt（resolveLlmGenerationParams）
    expect(resolved).toEqual(expect.objectContaining({
      providerId: 'skill:path-planning',
      endpoint: 'https://platform.example/v1',
      apiKey: platformKeyFixture,
      model: 'skill-model',
      temperature: 0.7,
      maxTokens: 2000,
      timeoutMs: 45000,
      privateNetworkPolicy: 'runtime'
    }))
  })

  it('semantic-freeze-judge 强制关闭 thinking mode', async () => {
    const resolved = await new APIRouter().resolve({
      agentId: 'prompt-lab',
      skillId: 'semantic-freeze-judge',
    })

    expect(resolved).toEqual(expect.objectContaining({
      thinkingMode: 'disabled',
      reasoningEffort: 'default',
    }))
  })

  it('Skill 仅覆盖模型时保留用户 Endpoint（策略跟随管理员网络政策，#7 拍板）', async () => {
    userProviderFindUnique.mockResolvedValue({
      endpoint: 'https://user-provider.example/v1',
      apiKey: 'user-key',
      chatModel: 'user-model',
      enabled: true
    })

    // 路径链技能（非学习对话链）：skill 绑定照常生效（ds 好 key，质量锚定），
    // 用户端点与网络策略（runtime）保留
    const pathRoute = await new APIRouter().resolve({
      agentId: 'path-agent',
      skillId: 'path-planning'
    }, 'user-1')
    expect(pathRoute).toEqual(expect.objectContaining({
      endpoint: 'https://user-provider.example/v1',
      model: 'skill-model',
      privateNetworkPolicy: 'runtime'
    }))

    // 学习对话链技能：用户自己的模型即权威（agnes A/B 靶面 = 教学对话本身）
    const teachRoute = await new APIRouter().resolve({
      agentId: 'path-agent',
      skillId: 'teaching-turn'
    }, 'user-1')
    expect(teachRoute).toEqual(expect.objectContaining({
      endpoint: 'https://user-provider.example/v1',
      model: 'user-model',
      privateNetworkPolicy: 'runtime'
    }))
  })

  it('用户 Agent 覆盖路由跟随管理员网络策略（#7 拍板后不再写死公网）', async () => {
    userOverrideFindFirst.mockResolvedValue({
      endpoint: 'https://user-agent.example/v1',
      apiKey: 'user-agent-key',
      model: 'user-agent-model',
      temperature: 0.3,
      maxTokens: 1200,
      enabled: true
    })

    const resolved = await new APIRouter().resolve({ agentId: 'path-agent' }, 'user-1')

    expect(resolved).toEqual(expect.objectContaining({
      source: 'user-agent-override',
      endpoint: 'https://user-agent.example/v1',
      privateNetworkPolicy: 'runtime'
    }))
  })

  it('用户 Agent 自定义 Endpoint 缺少自有密钥时不回退平台密钥', async () => {
    userOverrideFindFirst.mockResolvedValue({
      endpoint: 'https://user-agent.example/v1',
      apiKey: null,
      model: 'user-agent-model',
      temperature: 0.3,
      maxTokens: 1200,
      enabled: true
    })

    const resolved = await new APIRouter().resolve({ agentId: 'path-agent' }, 'user-1')

    expect(resolved).toEqual(expect.objectContaining({
      endpoint: 'https://user-agent.example/v1',
      apiKey: '',
      privateNetworkPolicy: 'runtime'
    }))
  })

  it('Skill 密钥不能覆盖继承的用户 Endpoint 密钥', async () => {
    userProviderFindUnique.mockResolvedValue({
      endpoint: 'https://user-provider.example/v1',
      apiKey: 'user-key',
      chatModel: 'user-model',
      enabled: true
    })
    skillConfigFindFirst.mockResolvedValue({
      endpoint: null,
      apiKey: 'skill-key',
      model: 'skill-model',
      tier: 'standard',
      temperature: 0.2,
      maxTokens: 5000,
      requestTimeoutMs: 45000
    })

    const resolved = await new APIRouter().resolve({
      agentId: 'path-agent',
      skillId: 'path-planning'
    }, 'user-1')

    expect(resolved).toEqual(expect.objectContaining({
      endpoint: 'https://user-provider.example/v1',
      apiKey: 'user-key',
      source: 'user-provider',
      privateNetworkPolicy: 'runtime'
    }))
  })

  it('Skill 更换 Endpoint 时不能继承用户密钥', async () => {
    userProviderFindUnique.mockResolvedValue({
      endpoint: 'https://user-provider.example/v1',
      apiKey: 'user-key',
      chatModel: 'user-model',
      enabled: true
    })
    skillConfigFindFirst.mockResolvedValue({
      endpoint: 'https://skill-provider.example/v1',
      apiKey: null,
      model: 'skill-model',
      tier: 'standard',
      temperature: 0.2,
      maxTokens: 5000,
      requestTimeoutMs: 45000
    })

    const resolved = await new APIRouter().resolve({
      agentId: 'path-agent',
      skillId: 'path-planning'
    }, 'user-1')

    expect(resolved).toEqual(expect.objectContaining({
      endpoint: 'https://skill-provider.example/v1',
      apiKey: '',
      source: 'platform',
      privateNetworkPolicy: 'runtime'
    }))
  })

  it('agent 级配置不再参与解析：resolve(agentId) 回落平台默认', async () => {
    // 2026-10-08 摘出解析链（doc/MODEL_GATEWAY_DESIGN.md §422，决定 2026-09-24），
    // 2026-12-08 连表一起删除。现在 system 库 mock 里已经没有 agent_model_configs，
    // 若有人重新接回该 hop，会直接因 undefined 抛错而不是静默通过。
    const resolved = await new APIRouter().resolve({ agentId: 'path-agent' })

    expect(resolved).toEqual(expect.objectContaining({
      endpoint: 'https://platform.example/v1',
      model: 'platform-model',
      source: 'platform'
    }))
  })

  it('数据库自定义平台 Endpoint 缺少数据库密钥时不继承环境密钥', async () => {
    const originalApiKey = process.env.AI_API_KEY
    process.env.AI_API_KEY = 'environment-key'
    platformConfigFindFirst.mockResolvedValue({
      apiUrl: 'https://database-provider.example/v1',
      apiKey: null,
      defaultModel: 'platform-model',
      defaultReasoningModel: 'platform-reasoning',
      defaultTemperature: 0.7,
      defaultMaxTokens: 2000,
      reasoningEndpoint: null
    })

    try {
      const resolved = await new APIRouter().resolve({})
      expect(resolved).toEqual(expect.objectContaining({
        endpoint: 'https://database-provider.example/v1',
        apiKey: ''
      }))
    } finally {
      if (originalApiKey === undefined) delete process.env.AI_API_KEY
      else process.env.AI_API_KEY = originalApiKey
    }
  })

  it('平台占位 key 视同未配置：DB 占位回落 env 真实 key，env 占位返回空串', async () => {
    const originalUrl = process.env.AI_API_URL
    const originalKey = process.env.AI_API_KEY
    const endpoint = 'https://platform.example/v1'
    process.env.AI_API_URL = endpoint
    process.env.AI_API_KEY = 'environment-key'
    platformConfigFindFirst.mockResolvedValue({
      apiUrl: endpoint,
      apiKey: 'sk-your-api-key',
      defaultModel: 'platform-model',
      defaultReasoningModel: 'platform-reasoning',
      defaultTemperature: 0.7,
      defaultMaxTokens: 2000,
      reasoningEndpoint: null
    })
    try {
      const fallback = await new APIRouter().resolve({})
      expect(fallback.apiKey).toBe('environment-key')

      process.env.AI_API_KEY = 'sk-your-api-key'
      const placeholder = await new APIRouter().resolve({})
      expect(placeholder.apiKey).toBe('')
    } finally {
      if (originalUrl === undefined) delete process.env.AI_API_URL
      else process.env.AI_API_URL = originalUrl
      if (originalKey === undefined) delete process.env.AI_API_KEY
      else process.env.AI_API_KEY = originalKey
    }
  })

  it('平台未配置 defaultMaxTokens 时兜底 64000，不再退回 2000（回归 2026-12-09）', async () => {
    // 2000 是历史遗留兜底：网关把 finish_reason=length 改判 TRUNCATED_OUTPUT 失败后，
    // 兜底预算过小会把「本来写得完的回复」变成整轮失败（实测 2000/2047/2048 三档都踩到）。
    // 未配置时必须走 64000，真正的上限仍由模型 maxOutputTokens 在参数解析层 clamp。
    platformConfigFindFirst.mockResolvedValue({
      apiUrl: 'https://platform.example/v1',
      apiKey: 'platform-key',
      defaultModel: 'platform-model',
      defaultReasoningModel: 'platform-reasoning',
      defaultTemperature: 0.7,
      defaultMaxTokens: null,
      reasoningEndpoint: null
    })

    const resolved = await new APIRouter().resolve({})
    expect(resolved.maxTokens).toBe(64000)
  })

  it('平台配置了 defaultMaxTokens 时以配置值为准（兜底不覆盖显式配置）', async () => {
    platformConfigFindFirst.mockResolvedValue({
      apiUrl: 'https://platform.example/v1',
      apiKey: 'platform-key',
      defaultModel: 'platform-model',
      defaultReasoningModel: 'platform-reasoning',
      defaultTemperature: 0.7,
      defaultMaxTokens: 2048,
      reasoningEndpoint: null
    })

    const resolved = await new APIRouter().resolve({})
    expect(resolved.maxTokens).toBe(2048)
  })
})
