/**
 * 平台默认模型只读启动检查（BYOK 优先）：
 * 无论 DB 默认模型是否在 llm-providers.json 公开目录内，均不自动改写 DB。
 */
export {}

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-normalize-'))
const tempConfig = path.join(tmpDir, 'llm-providers.json')

function writeRegistry(defaults: { chat: string; reasoning: string }): void {
  fs.writeFileSync(
    tempConfig,
    JSON.stringify({
      providers: {
        platform: {
          name: '平台',
          models: {
            'good-chat': { tier: 'chat' },
            'good-reason': { tier: 'reasoning', supportsThinking: true },
          },
        },
      },
      defaults,
    }),
    'utf-8'
  )
}

interface PlatformConfigRecord {
  defaultModel: string | null
  defaultReasoningModel: string | null
  chatModels?: string | null
  reasoningModels?: string | null
  lightModels?: string | null
}

function prismaStub(record: PlatformConfigRecord) {
  const update = jest.fn().mockResolvedValue(undefined)
  return {
    update,
    prisma: {
      skill_model_configs: {
        findUnique: async () => null,
        create: async () => undefined,
      },
      platform_api_configs: {
        findUnique: async () => record,
        update,
      },
    },
  }
}

describe('平台默认模型只读检查（BYOK 优先）', () => {
  beforeAll(() => {
    process.env.LLM_PROVIDERS_CONFIG = tempConfig
  })

  afterAll(() => {
    delete process.env.LLM_PROVIDERS_CONFIG
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('自定义 BYOK 模型不在公开目录内 → 原样保留，不覆写 DB', async () => {
    writeRegistry({ chat: 'good-chat', reasoning: 'good-reason' })
    const { reloadLlmProvidersIfChanged } = await import('../../config/models.config')
    reloadLlmProvidersIfChanged(true)
    const { normalizePlatformModelDefaults } = await import('../skill-registry/seed-skill-model-configs')
    const { prisma, update } = prismaStub({
      defaultModel: 'deepseek-v4.1-flash',
      defaultReasoningModel: 'custom-upstream-model',
      chatModels: null,
      reasoningModels: null,
      lightModels: null,
    })

    const fixed = await normalizePlatformModelDefaults(prisma)

    expect(fixed).toBe(0)
    expect(update).not.toHaveBeenCalled()
  })

  it('默认值在目录内 → 原样保留，不覆写 DB', async () => {
    writeRegistry({ chat: 'good-chat', reasoning: 'good-reason' })
    const { reloadLlmProvidersIfChanged } = await import('../../config/models.config')
    reloadLlmProvidersIfChanged(true)
    const { normalizePlatformModelDefaults } = await import('../skill-registry/seed-skill-model-configs')
    const { prisma, update } = prismaStub({
      defaultModel: 'good-chat',
      defaultReasoningModel: 'good-reason',
      chatModels: null,
      reasoningModels: null,
      lightModels: null,
    })

    const fixed = await normalizePlatformModelDefaults(prisma)

    expect(fixed).toBe(0)
    expect(update).not.toHaveBeenCalled()
  })
})
