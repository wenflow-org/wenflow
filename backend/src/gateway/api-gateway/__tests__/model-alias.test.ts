import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isPlatformModelAlias, selectModelForAlias } from '../model-alias'
import { reloadLlmProvidersIfChanged } from '../../../config/models.config'

describe('selectModelForAlias（逻辑名 → 部署）', () => {
  it('非别名（具体模型 id / 未知值）返回 null，由调用方原样使用', () => {
    expect(selectModelForAlias('deepseek-chat')).toBeNull()
    expect(selectModelForAlias('unknown-model')).toBeNull()
    expect(selectModelForAlias('')).toBeNull()
  })

  it('chat 别名按声明顺序取第一位', () => {
    const selection = selectModelForAlias('chat', {
      overrides: { chat: ['deepseek-reasoner', 'deepseek-chat'] }
    })
    expect(selection).toEqual({
      alias: 'chat',
      model: 'deepseek-reasoner',
      members: ['deepseek-reasoner', 'deepseek-chat'],
      degraded: false
    })
  })

  it('大小写与空白不敏感', () => {
    expect(selectModelForAlias('  CHAT ')?.model).toBe('deepseek-chat')
  })

  it('requireThinking 按能力过滤：跳过不支持思考的成员，选中第一位支持思考的模型', () => {
    const selection = selectModelForAlias('chat', {
      overrides: { chat: ['deepseek-chat', 'deepseek-reasoner'] },
      requireThinking: true
    })
    expect(selection?.model).toBe('deepseek-reasoner')
    expect(selection?.degraded).toBe(false)
  })

  it('无成员满足 requireThinking 时降级为第一位并标记 degraded', () => {
    // 用临时注册表构造明确的「非思考成员」，不依赖默认目录未来是否变化
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-alias-'))
    const tmpConfig = path.join(tmpDir, 'llm-providers.json')
    fs.writeFileSync(tmpConfig, JSON.stringify({
      providers: {
        platform: {
          name: '平台',
          models: {
            'plain-chat': { label: 'Plain Chat', tier: 'chat', supportsThinking: false },
            'think-chat': { label: 'Think Chat', tier: 'chat', supportsThinking: true },
          },
        },
      },
      aliases: { chat: ['plain-chat', 'think-chat'], light: ['plain-chat'] },
      defaults: {},
    }))
    const previous = process.env.LLM_PROVIDERS_CONFIG
    process.env.LLM_PROVIDERS_CONFIG = tmpConfig
    try {
      reloadLlmProvidersIfChanged(true)
      // chat 会跳过非思考的 plain-chat 选 think-chat；light 只有非思考成员 → 降级
      expect(selectModelForAlias('chat', { requireThinking: true })?.model).toBe('think-chat')
      const selection = selectModelForAlias('light', { requireThinking: true })
      expect(selection?.model).toBe('plain-chat')
      expect(selection?.degraded).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.LLM_PROVIDERS_CONFIG
      else process.env.LLM_PROVIDERS_CONFIG = previous
      reloadLlmProvidersIfChanged(true)
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('reasoning 别名在能力过滤下选支持思考的 deepseek-reasoner', () => {
    expect(selectModelForAlias('reasoning', { requireThinking: true })?.model).toBe('deepseek-reasoner')
    expect(selectModelForAlias('reasoning')?.model).toBe('deepseek-reasoner')
  })

  it('DB 覆盖优先于代码注册表', () => {
    const overrides = { chat: ['deepseek-reasoner'] }
    expect(selectModelForAlias('chat', { overrides })?.model).toBe('deepseek-reasoner')
    // 覆盖为空数组时回退代码注册表
    expect(selectModelForAlias('chat', { overrides: { chat: [] } })?.model).toBe('deepseek-chat')
  })

  it('覆盖里含未注册模型时被过滤；过滤后为空则视为无法解析', () => {
    const filtered = selectModelForAlias('chat', { overrides: { chat: ['not-registered', 'deepseek-reasoner'] } })
    expect(filtered?.model).toBe('deepseek-reasoner')
    expect(selectModelForAlias('chat', { overrides: { chat: ['not-registered'] } })).toBeNull()
  })
})

describe('isPlatformModelAlias（平台逻辑别名识别）', () => {
  it('chat / reasoning / light 视为别名（大小写与空白不敏感）', () => {
    expect(isPlatformModelAlias('light')).toBe(true)
    expect(isPlatformModelAlias('  CHAT ')).toBe(true)
    expect(isPlatformModelAlias('reasoning')).toBe(true)
  })

  it('具体模型 id 与空值不是别名', () => {
    expect(isPlatformModelAlias('deepseek-chat')).toBe(false)
    expect(isPlatformModelAlias('unknown-model')).toBe(false)
    expect(isPlatformModelAlias('')).toBe(false)
  })
})
