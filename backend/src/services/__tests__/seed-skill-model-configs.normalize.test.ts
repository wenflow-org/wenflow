/**
 * #177 平台默认归一化（File-as-Truth）：平台默认字段指向 llm-providers.json 目录外时，
 * 归一化回目录声明默认；文件 defaults 自身也目录外时退到目录内首个可用模型。
 * 这是「目录外默认不得在运行期生效」的根因防护（启动期 + 目录热重载后都跑本函数）。
 * 2026-12-30（D-06）：defaultEvaluationModel 已退出生效面，不再归一化/回写（DB 列仅作遗留保留）。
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
  defaultThinkingMode?: string | null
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

describe('#177 平台默认归一化', () => {
  beforeAll(() => {
    process.env.LLM_PROVIDERS_CONFIG = tempConfig
  })

  afterAll(() => {
    delete process.env.LLM_PROVIDERS_CONFIG
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('平台默认指向目录外 → 归一化回文件声明默认', async () => {
    writeRegistry({ chat: 'good-chat', reasoning: 'good-reason' })
    const { reloadLlmProvidersIfChanged } = await import('../../config/models.config')
    reloadLlmProvidersIfChanged(true)
    const { normalizePlatformModelDefaults } = await import('../skill-registry/seed-skill-model-configs')
    const { prisma, update } = prismaStub({
      defaultModel: 'judge-outside',
      defaultReasoningModel: 'good-reason',
      chatModels: null,
      reasoningModels: null,
      lightModels: null,
    })

    const fixed = await normalizePlatformModelDefaults(prisma)

    expect(fixed).toBe(1)
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ defaultModel: 'good-chat' }) })
    )
  })

  it('文件 defaults 自身也目录外 → 归一化目标退到目录内首个模型', async () => {
    writeRegistry({ chat: 'bad-chat', reasoning: 'bad-reason' })
    const { reloadLlmProvidersIfChanged } = await import('../../config/models.config')
    reloadLlmProvidersIfChanged(true)
    const { normalizePlatformModelDefaults } = await import('../skill-registry/seed-skill-model-configs')
    const { prisma, update } = prismaStub({
      defaultModel: 'judge-outside',
      defaultReasoningModel: 'judge-outside',
      chatModels: null,
      reasoningModels: null,
      lightModels: null,
    })

    await normalizePlatformModelDefaults(prisma)

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          defaultModel: 'good-chat',
          defaultReasoningModel: 'good-reason',
        }),
      })
    )
    // 遗产列不在归一化写入面：DB 里的 defaultEvaluationModel 原样保留，不被本函数改写
    expect(update.mock.calls[0][0].data).not.toHaveProperty('defaultEvaluationModel')
  })

  it('默认值本身目录内 → 不改写（不覆盖合法配置）', async () => {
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
