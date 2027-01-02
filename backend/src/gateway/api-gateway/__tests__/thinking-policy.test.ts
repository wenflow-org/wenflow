import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildThinkingPolicy } from '../thinking-policy'
import type { ThinkingPolicyInput } from '../thinking-policy'
import { reloadLlmProvidersIfChanged } from '../../../config/models.config'

/** 思考策略测试用的显式能力夹具：不依赖公开默认目录里恰好有哪些模型。 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-policy-'));
const tmpConfig = path.join(tmpDir, 'llm-providers.json');
const previousConfig = process.env.LLM_PROVIDERS_CONFIG;

beforeAll(() => {
  fs.writeFileSync(tmpConfig, JSON.stringify({
    providers: {
      platform: {
        name: '平台',
        models: {
          'plain-chat': { tier: 'chat', supportsThinking: false },
          'flex-think': {
            tier: 'reasoning',
            supportsThinking: true,
            canDisableThinking: true,
            reasoningEfforts: ['low', 'high', 'max'],
            maxOutputTokens: 131072,
            defaultMaxTokens: 32768,
            reasoningReserveTokens: 8192,
          },
          'fixed-think': {
            tier: 'reasoning',
            supportsThinking: true,
            canDisableThinking: false,
            maxOutputTokens: 65536,
            reasoningReserveTokens: 8192,
          },
          'muse-ember-1.1': {
            tier: 'reasoning',
            supportsThinking: true,
            canDisableThinking: false,
            reasoningEfforts: ['low', 'medium', 'high'],
            reasoningReserveTokens: 8192,
          },
          'meta/muse-ember-1.1:free': {
            tier: 'reasoning',
            supportsThinking: true,
            canDisableThinking: false,
            reasoningReserveTokens: 16384,
            maxOutputTokens: 131072,
          },
        },
      },
    },
  }));
  process.env.LLM_PROVIDERS_CONFIG = tmpConfig;
  reloadLlmProvidersIfChanged(true);
});

afterAll(() => {
  if (previousConfig === undefined) delete process.env.LLM_PROVIDERS_CONFIG;
  else process.env.LLM_PROVIDERS_CONFIG = previousConfig;
  reloadLlmProvidersIfChanged(true);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('buildThinkingPolicy（能力驱动 + 预算分离）', () => {
  it('模型不支持思考时一律不发 thinking / reasoning_effort', () => {
    expect(
      buildThinkingPolicy({ modelId: 'plain-chat', thinkingMode: 'enabled', reasoningEffort: 'high', maxTokens: 4000 })
    ).toEqual({})
  })

  it('未知模型同样不发字段', () => {
    expect(buildThinkingPolicy({ modelId: 'unknown-model', thinkingMode: 'enabled' })).toEqual({})
  })

  it('支持思考的模型按 thinkingMode 发 thinking:{type}', () => {
    expect(buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'disabled' }))
      .toEqual({ thinking: { type: 'disabled' } })
    expect(buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled' }))
      .toEqual({ thinking: { type: 'enabled' } })
  })

  it('thinkingMode 非 enabled/disabled（如 default）时不显式发 thinking', () => {
    const policy = buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'default' } as unknown as ThinkingPolicyInput)
    expect(policy.thinking).toBeUndefined()
  })

  it('只有支持 reasoning_effort 的模型、且未关闭思考时才发 effort', () => {
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled', reasoningEffort: 'high' }).reasoningEffort
    ).toBe('high')
    // 显式关闭思考时不发 effort
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'disabled', reasoningEffort: 'high' }).reasoningEffort
    ).toBeUndefined()
    // 非法 effort 值不发
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled', reasoningEffort: 'maxx' }).reasoningEffort
    ).toBeUndefined()
  })

  it('逐模型挡位：模型没声明的档位不发（只声明 low/high/max）', () => {
    for (const level of ['low', 'high', 'max'] as const) {
      expect(
        buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled', reasoningEffort: level }).reasoningEffort
      ).toBe(level)
    }
    // medium / minimal 是词表里的合法挡位，但这台模型没声明 → 不发（上游不认的挡位发了也没用）
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled', reasoningEffort: 'medium' }).reasoningEffort
    ).toBeUndefined()
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled', reasoningEffort: 'minimal' }).reasoningEffort
    ).toBeUndefined()
  })

  it('预算分离：开启思考时 max_tokens = 声明输出 + 推理预留', () => {
    const policy = buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled', maxTokens: 8000 })
    expect(policy.maxTokens).toBe(8000 + 8192)
  })

  it('预算分离后不超过模型硬上限', () => {
    const policy = buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled', maxTokens: 131072 })
    expect(policy.maxTokens).toBe(131072)
  })

  it('关闭思考 / 未传预算时不改 max_tokens', () => {
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'disabled', maxTokens: 8000 }).maxTokens
    ).toBeUndefined()
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'enabled' }).maxTokens
    ).toBeUndefined()
  })

  /* ---------- 2026-12-15 LP-1 / LP-2 / LP-5（live LLM 协议实测） ---------- */

  it('LP-1：canDisableThinking=false 的思考模型，低预算同样预留推理预算', () => {
    expect(buildThinkingPolicy({ modelId: 'fixed-think', maxTokens: 32 }))
      .toEqual({ maxTokens: 32 + 8192 })
    expect(buildThinkingPolicy({ modelId: 'fixed-think', thinkingMode: 'enabled', maxTokens: 32 }))
      .toEqual({ thinking: { type: 'enabled' }, maxTokens: 32 + 8192 })
  })

  it('LP-2：default 模式的思考模型也预留推理预算（不显式发 thinking）', () => {
    const thinkingDefault = buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'default', maxTokens: 8000 })
    expect(thinkingDefault).toEqual({ maxTokens: 8000 + 8192 })
    expect(thinkingDefault.thinking).toBeUndefined()

    // 默认就思考：default 模式下 32 token 预算 → wire 8224
    const museDefault = buildThinkingPolicy({ modelId: 'muse-ember-1.1', thinkingMode: 'default', maxTokens: 32 })
    expect(museDefault).toEqual({ maxTokens: 32 + 8192 })
    expect(museDefault.thinking).toBeUndefined()

    // 未传 thinkingMode（等价 default）同样预留
    expect(buildThinkingPolicy({ modelId: 'muse-ember-1.1', maxTokens: 32 })).toEqual({ maxTokens: 32 + 8192 })
    // 无预算时仍不凭空造 max_tokens
    expect(buildThinkingPolicy({ modelId: 'muse-ember-1.1', thinkingMode: 'default' })).toEqual({})
  })

  it('LP-2：default 模式的预留同样受模型输出硬上限约束', () => {
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'default', maxTokens: 131072 }).maxTokens
    ).toBe(131072)
    expect(
      buildThinkingPolicy({ modelId: 'meta/muse-ember-1.1:free', thinkingMode: 'default', maxTokens: 131072 }).maxTokens
    ).toBe(131072)
  })

  it('LP-5：canDisableThinking:false 的模型显式 disabled 时不发无效的 thinking 字段，但仍预留推理预算', () => {
    for (const modelId of ['fixed-think', 'muse-ember-1.1', 'meta/muse-ember-1.1:free']) {
      const policy = buildThinkingPolicy({ modelId, thinkingMode: 'disabled', reasoningEffort: 'high', maxTokens: 32 })
      expect(policy.thinking).toBeUndefined()
      expect(policy.reasoningEffort).toBeUndefined()
      expect(policy.maxTokens).toBe(32 + (modelId === 'meta/muse-ember-1.1:free' ? 16384 : 8192))
    }
  })

  it('LP-5：能真正关闭思考的模型（未声明 canDisableThinking 或为 true）行为不变', () => {
    expect(
      buildThinkingPolicy({ modelId: 'flex-think', thinkingMode: 'disabled', reasoningEffort: 'high', maxTokens: 8000 })
    ).toEqual({ thinking: { type: 'disabled' } })
  })

  it('LP-5：关不掉思考的模型 enabled 模式仍正常发 thinking + 已声明 effort', () => {
    expect(
      buildThinkingPolicy({ modelId: 'muse-ember-1.1', thinkingMode: 'enabled', reasoningEffort: 'medium', maxTokens: 64 })
    ).toEqual({
      thinking: { type: 'enabled' },
      reasoningEffort: 'medium',
      maxTokens: 64 + 8192,
    })
  })

  it('未注册但命中 model-presets 的已知模型别名（含 provider/ 前缀）按预设生效', () => {
    for (const modelId of ['deepseek-v4.1-flash', 'platform/deepseek-v4.1-flash']) {
      expect(
        buildThinkingPolicy({ modelId, thinkingMode: 'disabled', maxTokens: 32768 })
      ).toEqual({ thinking: { type: 'disabled' } })

      expect(
        buildThinkingPolicy({ modelId, thinkingMode: 'enabled', reasoningEffort: 'low', maxTokens: 4000 })
      ).toEqual({
        thinking: { type: 'enabled' },
        reasoningEffort: 'low',
        maxTokens: 4000 + 8192,
      })
    }
  })

  it('已在注册表声明的模型优先于 preset（注册表覆盖 preset）', () => {
    // tmpConfig 中 muse-ember-1.1 注册为 canDisableThinking:false
    expect(
      buildThinkingPolicy({ modelId: 'muse-ember-1.1', thinkingMode: 'disabled', maxTokens: 64 })
    ).toEqual({ maxTokens: 64 + 8192 })
  })
})
