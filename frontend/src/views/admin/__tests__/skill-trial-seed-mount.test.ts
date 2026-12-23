/**
 * 回归：从「运行概览 → 最近调用 → 载入试跑」首次打开试跑页签时，seed 不能被契约骨架盖掉。
 * TrialTab 是 visited 惰性挂载：挂载时 props.seed.token 已是初值，watch 必须 immediate 才看得到。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const h = vi.hoisted(() => ({ getCore: vi.fn() }))
vi.mock('@/api/adminApi', () => ({
  adminPromptWorkbenchApi: { getCore: h.getCore },
  adminSkillsApi: {
    getSampleInput: vi.fn(),
    testSkill: vi.fn(async () => ({ data: { data: {} } })),
    getSkillModelConfig: vi.fn(async () => ({ data: { data: { generationParams: {} } } })),
    trialSkill: vi.fn(async () => ({ data: { data: {} } })),
  },
  adminApiConfigApi: { getModelCatalog: vi.fn(async () => ({ data: { data: { models: [] } } })) },
}))
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))

import TrialTab from '../skill-design/trial-tab.vue'

const SKELETON_RESULT = { data: { core: { inputs: [{ name: 'taskContext', type: 'object' }] } } }

function textareaValue(w: ReturnType<typeof mount>): string {
  return (w.find('textarea').element as HTMLTextAreaElement).value
}

beforeEach(() => {
  h.getCore.mockReset()
  h.getCore.mockResolvedValue(SKELETON_RESULT)
})

describe('TrialTab · 首次挂载的 seed', () => {
  it('挂载时 seed 已是初值也会采用；随后返回的契约骨架不得覆盖它', async () => {
    const w = mount(TrialTab, {
      props: { skillId: 'profile-learning-predict', refreshTick: 0, seed: { input: '{"taskContext":{"goal":"真实入参"}}', token: 101 } },
    })
    await flushPromises()
    expect(textareaValue(w)).toContain('真实入参')
    expect(textareaValue(w)).not.toContain('"taskContext": {}')
    w.unmount()
  })

  it('无 seed 时默认骨架照常生成', async () => {
    const w = mount(TrialTab, { props: { skillId: 'profile-learning-predict', refreshTick: 0 } })
    await flushPromises()
    expect(textareaValue(w)).toBe('{\n  "taskContext": {}\n}')
    w.unmount()
  })

  it('挂载后到达的新 token 仍会替换输入（token 而非值触发）', async () => {
    const w = mount(TrialTab, { props: { skillId: 'profile-learning-predict', refreshTick: 0 } })
    await flushPromises()
    await w.setProps({ seed: { input: '{"taskContext":{"goal":"新入参"}}', token: 202 } })
    await flushPromises()
    expect(textareaValue(w)).toContain('新入参')
    w.unmount()
  })

  it('切到另一个 Skill 时不能把上一 Skill 的 seed 当新入参', async () => {
    const w = mount(TrialTab, {
      props: { skillId: 'profile-learning-predict', refreshTick: 0, seed: { input: '{"oldSkill":true}', token: 303 } },
    })
    await flushPromises()
    await w.setProps({ skillId: 'goal-conversation' })
    await flushPromises()
    expect(textareaValue(w)).toBe('{\n  "taskContext": {}\n}')
    w.unmount()
  })
})
