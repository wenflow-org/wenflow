import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { selectModelForAlias } from '../model-alias'
import { reloadLlmProvidersIfChanged } from '../../../config/models.config'

describe('selectModelForAlias（逻辑名 → 部署）', () => {
  it('非别名（具体模型 id / 未知值）返回 null，由调用方原样使用', () => {
    expect(selectModelForAlias('deepseek-v4.1-flash')).toBeNull()
    expect(selectModelForAlias('unknown-model')).toBeNull()
    expect(selectModelForAlias('')).toBeNull()
  })

  it('chat 别名按声明顺序取第一位', () => {
    // 夹具改用注册表内 enabled 的模型：agnes-3.0-flash 只存在于停用的示例 provider，展开时会被过滤。
    const selection = selectModelForAlias('chat', {
      overrides: { chat: ['agnes-2.5-flash', 'deepseek-v4.1-flash'] }
    })
    expect(selection).toEqual({
      alias: 'chat',
      model: 'agnes-2.5-flash',
      members: ['agnes-2.5-flash', 'deepseek-v4.1-flash'],
      degraded: false
    })
  })

  it('大小写与空白不敏感', () => {
    expect(selectModelForAlias('  CHAT ')?.model).toBe('deepseek-v4.1-flash')
  })

  it('requireThinking 按能力过滤：agnes-2.5-flash 已声明支持思考（LP-1），按声明顺序选中第一位', () => {
    // 2026-12-15 实测：agnes-2.5-flash 默认就思考（reasoning_content），不再是「非思考模型」
    const selection = selectModelForAlias('chat', {
      overrides: { chat: ['agnes-2.5-flash', 'deepseek-v4.1-flash'] },
      requireThinking: true
    })
    expect(selection?.model).toBe('agnes-2.5-flash')
    expect(selection?.degraded).toBe(false)
  })

  it('无成员满足 requireThinking 时降级为第一位并标记 degraded', () => {
    // 启用注册表里已没有非思考模型，用临时注册表构造「非思考成员」覆盖降级分支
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

  it('reasoning 别名在能力过滤下选支持思考的 v4.1-flash（2026-10-18 起唯一成员）', () => {
    expect(selectModelForAlias('reasoning', { requireThinking: true })?.model).toBe('deepseek-v4.1-flash')
    expect(selectModelForAlias('reasoning')?.model).toBe('deepseek-v4.1-flash')
  })

  it('DB 覆盖优先于代码注册表', () => {
    const overrides = { chat: ['agnes-2.5-flash'] }
    expect(selectModelForAlias('chat', { overrides })?.model).toBe('agnes-2.5-flash')
    // 覆盖为空数组时回退代码注册表
    expect(selectModelForAlias('chat', { overrides: { chat: [] } })?.model).toBe('deepseek-v4.1-flash')
  })

  it('覆盖里含未注册模型时被过滤；过滤后为空则视为无法解析', () => {
    const filtered = selectModelForAlias('chat', { overrides: { chat: ['not-registered', 'agnes-2.5-flash'] } })
    expect(filtered?.model).toBe('agnes-2.5-flash')
    expect(selectModelForAlias('chat', { overrides: { chat: ['not-registered'] } })).toBeNull()
  })
})
