/**
 * 技能级默认思考模式（skill-reliability-profiles.ts）：
 *   Skill 显式配置 thinkingMode > reliability profile defaultThinkingMode > 模型/平台默认。
 */
export {}

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const userOverrideFindFirst = jest.fn()
const userProviderFindUnique = jest.fn()
const skillConfigFindFirst = jest.fn()
const platformConfigFindFirst = jest.fn()
const platformConfigFindUnique = jest.fn()
const platformConfigUpdate = jest.fn()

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
    platform_api_configs: {
      findFirst: platformConfigFindFirst,
      findUnique: platformConfigFindUnique,
      update: platformConfigUpdate
    }
  }
}))

jest.mock('../../../utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() }
}))

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-skill-thinking-'))
const tempConfig = path.join(tmpDir, 'llm-providers.json')

function writeRegistry(): void {
  fs.writeFileSync(tempConfig, JSON.stringify({
    providers: {
      platform: {
        name: '平台',
        enabled: true,
        recommended: true,
        models: {
          'm-chat': {
            tier: 'chat',
            supportsThinking: true,
            reasoningEfforts: ['low', 'high']
          }
        }
      }
    },
    aliases: { chat: ['m-chat'], reasoning: ['m-chat'] },
    defaults: { chat: 'm-chat', reasoning: 'm-chat' }
  }), 'utf-8')
}

describe('teaching-board-design 默认思考模式', () => {
  beforeAll(() => {
    writeRegistry()
    process.env.LLM_PROVIDERS_CONFIG = tempConfig
  })

  afterAll(() => {
    delete process.env.LLM_PROVIDERS_CONFIG
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  beforeEach(() => {
    jest.clearAllMocks()
    userOverrideFindFirst.mockResolvedValue(null)
    userProviderFindUnique.mockResolvedValue(null)
    platformConfigFindFirst.mockResolvedValue({
      apiUrl: 'https://platform.example/v1',
      apiKey: 'platform-key',
      defaultModel: 'm-chat',
      defaultReasoningModel: 'm-chat',
      defaultTemperature: 0.7,
      defaultMaxTokens: 2000,
      defaultThinkingMode: 'default',
      defaultReasoningEffort: null,
      defaultResponseFormat: 'none'
    })
    skillConfigFindFirst.mockResolvedValue(null)
    platformConfigFindUnique.mockResolvedValue(null)
    platformConfigUpdate.mockResolvedValue(undefined)
  })

  it('未在 skill_model_configs 显式配置 thinkingMode 时，默认 disabled 且超时收敛到 45s', async () => {
    const { APIRouter } = await import('../router')
    const route = await new APIRouter().resolve({ agentId: 'teaching-turn', skillId: 'teaching-board-design' })
    expect(route.thinkingMode).toBe('disabled')
    expect(route.timeoutMs).toBeLessThanOrEqual(45_000)
  })

  it('在 skill_model_configs 显式配置 thinkingMode=enabled 时保留管理员配置', async () => {
    skillConfigFindFirst.mockResolvedValue({
      endpoint: null, apiKey: null, model: 'm-chat', tier: 'chat',
      thinkingMode: 'enabled', reasoningEffort: 'high', temperature: 0.2, maxTokens: 8192,
      requestTimeoutMs: null, paramOverrides: null
    })
    const { APIRouter } = await import('../router')
    const route = await new APIRouter().resolve({ agentId: 'teaching-turn', skillId: 'teaching-board-design' })
    expect(route.thinkingMode).toBe('enabled')
    expect(route.reasoningEffort).toBe('high')
  })
})
