const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }));

import { normalizeOutput, GOAL_STATE_FIELDS, virtualLearnerGoalDialogueSimulator, VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATION_FAILED } from '../index'
import type { GoalLearnerSimulationInput } from '../index'

const input: GoalLearnerSimulationInput = {
  learner: { nameHint: '测试学习者' },
  story: null,
  visibleContext: { history: [{ role: 'learner', content: '我最近总被消息打断' }] },
  currentPhase: 'understanding',
  previousLearnerState: null,
}

describe('simulation-goal-dialogue normalize', () => {
  it('完整输出：normalizedFallback 为 0，字段透传', () => {
    const parsed = {
      reply: '我其实最怕的是中途又要被打断。',
      emotion: 'slightly_frustrated',
      learnerState: {
        phaseFocus: 'understanding',
        feltUnderstood: 0.7,
        problemClarity: 0.6,
        proposalFit: 0.5,
        taskRelevance: 0.6,
        executionConcern: 0.4,
        willingToTry: true,
        readyToProceed: false,
        wantsClarification: true,
        readyToAdvance: false,
        goalReadiness: 0.55,
        remainingUnknowns: ['执行环境不确定'],
      },
      debug: { visibleSignal: 'x', stateChangeReason: 'y' },
    }
    const output = normalizeOutput(parsed, input)
    expect(output.reply).toBe('我其实最怕的是中途又要被打断。')
    expect(output.learnerState.feltUnderstood).toBe(0.7)
    expect(output.debug?.normalizedFallback).toEqual({ fieldCount: 0, fields: [] })
  })

  it('部分输出：缺失字段被 fallback 补齐并记录 normalizedFallback', () => {
    const output = normalizeOutput({
      reply: '嗯，我大概明白了。',
      learnerState: { phaseFocus: 'proposal_evaluation', feltUnderstood: 0.8 },
    }, input)

    expect(output.reply).toBe('嗯，我大概明白了。')
    const fallback = output.debug?.normalizedFallback
    expect(fallback?.fieldCount).toBeGreaterThan(0)
    expect(fallback?.fields.length).toBeGreaterThan(0)
    expect(fallback?.fields).not.toContain('feltUnderstood')
    expect(fallback?.fields).not.toContain('phaseFocus')
    expect(fallback?.fields).toContain('problemClarity')
    // 补齐后的状态字段仍完整可消费
    expect(typeof output.learnerState.proposalFit).toBe('number')
    expect(typeof output.learnerState.goalReadiness).toBe('number')
    expect(GOAL_STATE_FIELDS.length).toBe(12)
  })

  it('完全没有 learnerState 时回退 buildFallback 语义', () => {
    const output = normalizeOutput({ reply: '' }, input)
    expect(output.reply.length).toBeGreaterThan(0)
    expect(output.debug?.normalizedFallback?.fieldCount).toBe(GOAL_STATE_FIELDS.length)
    expect(output.learnerState.remainingUnknowns.length).toBeGreaterThan(0)
  })

  // P1-12/GD-1 回归：DB 实证矛盾组合 pcl_1a58b16c（readyToProceed=false 但
  // goalReadiness=0.8、wantsClarification=false，reply 明说时间约束）
  it('矛盾组合 readyToProceed=false + goalReadiness=0.8：readyToAdvance 不得被翻转为 true', () => {
    const output = normalizeOutput({
      reply: '时间不好说，我还在上夜班……能稳定挤出来的也就每周三四个小时',
      emotion: 'neutral',
      learnerState: {
        phaseFocus: 'understanding',
        feltUnderstood: 0.85,
        proposalFit: 0.75,
        taskRelevance: 0.8,
        executionConcern: 0.6,
        willingToTry: true,
        readyToProceed: false,
        wantsClarification: false,
        readyToAdvance: true, // 模型自评矛盾
        goalReadiness: 0.8,
        remainingUnknowns: ['每周三四个小时零碎时间够不够'],
      },
    }, input)

    expect(output.learnerState.readyToProceed).toBe(false)
    expect(output.learnerState.readyToAdvance).toBe(false)
    // 未被抬到「已同意」档，也未清空剩余未知
    expect(output.learnerState.goalReadiness).toBeLessThan(0.82)
    expect(output.learnerState.remainingUnknowns).toEqual(['每周三四个小时零碎时间够不够'])
  })

  it('显式同意（readyToProceed=true 且 readyToAdvance=true）仍被保留', () => {
    const output = normalizeOutput({
      reply: '行，就按这个来',
      learnerState: {
        phaseFocus: 'proposal_evaluation',
        willingToTry: true,
        readyToProceed: true,
        wantsClarification: false,
        readyToAdvance: true,
        goalReadiness: 0.8,
      },
    }, input)
    expect(output.learnerState.readyToAdvance).toBe(true)
    expect(output.learnerState.goalReadiness).toBeGreaterThanOrEqual(0.82)
  })

  // 2026-11-11 真机：排障直答后学习者说「先去忙」，AI 每轮收口+追问，模拟器连说 8 轮告别。
  // 模拟器必须能自报「本轮之后真人不会再发消息」，协调器据此提前收尾。
  it('shouldEnd=true 与 endReason 原样透传', () => {
    const output = normalizeOutput({
      reply: '好，那我先去忙，回头再试。',
      shouldEnd: true,
      endReason: 'leaving',
      learnerState: { phaseFocus: 'understanding' },
    }, input)
    expect(output.shouldEnd).toBe(true)
    expect(output.endReason).toBe('leaving')
  })

  it('shouldEnd 缺失/非布尔 → false（旧输出零变化，不误收尾）', () => {
    expect(normalizeOutput({ reply: '嗯，明白了。' }, input).shouldEnd).toBe(false)
    expect(normalizeOutput({ reply: '嗯，明白了。', shouldEnd: 'yes' }, input).shouldEnd).toBe(false)
    expect(normalizeOutput({ reply: '嗯，明白了。', shouldEnd: false, endReason: 'leaving' }, input).endReason).toBe('')
  })
})

describe('simulation-goal-dialogue 失败显式传播', () => {
  beforeEach(() => jest.clearAllMocks())

  it('callPrompt 抛错 → success:false（不再产出伪 learnerState）', async () => {
    mockCallPrompt.mockRejectedValue(new Error('boom'))
    const result = await virtualLearnerGoalDialogueSimulator(input)
    expect(result.success).toBe(false)
    expect(result.error).toEqual({ code: VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATION_FAILED, message: 'boom' })
    expect(result.output).toBeUndefined()
  })

  it('callPrompt success:false → success:false（错误信息透传，无 fallback 输出）', async () => {
    mockCallPrompt.mockResolvedValue({
      success: false,
      error: { code: 'SKILL_X_FAILED', message: 'validation failed' },
      debug: { durationMs: 7 },
    })
    const result = await virtualLearnerGoalDialogueSimulator(input)
    expect(result.success).toBe(false)
    expect(result.error?.code).toBe(VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATION_FAILED)
    expect(result.error?.message).toBe('validation failed')
    expect(result.output).toBeUndefined()
  })
})

describe('simulation-goal-dialogue KV 稳定前缀拆分', () => {
  beforeEach(() => jest.clearAllMocks())

  it('不同轮次的 visibleContext 下 messages[0] system 内容逐字节一致', async () => {
    mockCallPrompt.mockResolvedValue({
      success: true,
      output: {
        reply: '明白了',
        learnerState: { phaseFocus: 'understanding' },
      },
      debug: { durationMs: 5 },
    })
    await virtualLearnerGoalDialogueSimulator(input)
    const spec = mockCallPrompt.mock.calls[0][0]
    const payload1 = JSON.stringify(spec.buildUserPayload(input))
    const input2: GoalLearnerSimulationInput = {
      ...input,
      currentPhase: 'proposal_evaluation',
      visibleContext: { history: [{ role: 'learner', content: '第二轮新消息' }] },
    }
    const payload2 = JSON.stringify(spec.buildUserPayload(input2))
    const msgs1 = spec.buildMessages({ input, systemPrompt: 'BASE_SYS', userPayload: payload1, retryMessage: null })
    const msgs2 = spec.buildMessages({ input: input2, systemPrompt: 'BASE_SYS', userPayload: payload2, retryMessage: null })
    expect(msgs1[0].role).toBe('system')
    expect(msgs1[0].content).toBe(msgs2[0].content)
    expect(msgs1[0].content).toContain('稳定角色上下文')
    expect(msgs1[1].content).not.toBe(msgs2[1].content)
  })
})
