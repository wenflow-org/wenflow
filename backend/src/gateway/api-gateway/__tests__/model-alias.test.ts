import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isPlatformModelAlias, selectModelForAlias } from '../model-alias'
import { reloadLlmProvidersIfChanged } from '../../../config/models.config'

describe('selectModelForAlias（逻辑名 → 部署）', () => {
  it('非别名（具体模型 id / 未知值）返回 null，由调用方原样使用', () => {
    expect(selectModelForAlias('deepseek-flash')).toBeNull()
    expect(selectModelForAlias('unknown-model')).toBeNull()
    expect(selectModelForAlias('')).toBeNull()
  })

  it('chat 别名按声明顺序取第一位', () => {
    const selection = selectModelForAlias('chat', {
      overrides: { chat: ['deepseek-v4-pro', 'deepseek-flash'] }
    })
    expect(selection).toEqual({
      alias: 'chat',
      model: 'deepseek-v4-pro',
      members: ['deepseek-v4-pro', 'deepseek-flash'],
      degraded: false
    })
  })

  it('大小写与空白不敏感', () => {
    expect(selectModelForAlias('  CHAT ')?.model).toBe('deepseek-flash')
  })

  it('requireThinking 下默认目录成员均支持思考，取第一位', () => {
    const selection = selectModelForAlias('chat', {
      overrides: { chat: ['deepseek-flash', 'deepseek-v4-pro'] },
      requireThinking: true
    })
    expect(selection?.model).toBe('deepseek-flash')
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

  it('reasoning 别名在能力过滤下选支持思考的 deepseek-flash', () => {
    expect(selectModelForAlias('reasoning', { requireThinking: true })?.model).toBe('deepseek-flash')
    expect(selectModelForAlias('reasoning')?.model).toBe('deepseek-flash')
  })

  it('DB 覆盖优先于代码注册表', () => {
    const overrides = { chat: ['deepseek-v4-pro'] }
    expect(selectModelForAlias('chat', { overrides })?.model).toBe('deepseek-v4-pro')
    // 覆盖为空数组时回退代码注册表
    expect(selectModelForAlias('chat', { overrides: { chat: [] } })?.model).toBe('deepseek-flash')
  })

  it('覆盖里含未注册模型时被过滤；过滤后为空则视为无法解析', () => {
    const filtered = selectModelForAlias('chat', { overrides: { chat: ['not-registered', 'deepseek-v4-pro'] } })
    expect(filtered?.model).toBe('deepseek-v4-pro')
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
    expect(isPlatformModelAlias('deepseek-flash')).toBe(false)
    expect(isPlatformModelAlias('unknown-model')).toBe(false)
    expect(isPlatformModelAlias('')).toBe(false)
  })
})
