const mockCallPrompt = jest.fn()

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }))

import {
  normalizeOutput,
  virtualLearnerPathEvaluator,
  VIRTUAL_LEARNER_PATH_EVALUATION_FAILED,
} from '../index'
import type { VirtualLearnerPathEvaluatorInput } from '../index'

const input: VirtualLearnerPathEvaluatorInput = {
  learner: {},
  story: null,
  pathProposal: {},
  goalState: null,
  previousReaction: null,
  learnerState: null,
}

describe('simulation-path-evaluate normalize', () => {
  it('完整输出：normalizedFallback 为 0，字段透传', () => {
    const output = normalizeOutput({
      reaction: '这版方案基本贴我。',
      visibleRequestedChanges: ['减少任务量'],
      debug: { internalDecision: 'modify', internalConfidence: 0.6 },
    }, input)

    expect(output.reaction).toBe('这版方案基本贴我。')
    expect(output.debug?.internalDecision).toBe('modify')
    expect(output.debug?.internalConfidence).toBe(0.6)
    expect(output.debug?.normalizedFallback).toEqual({ fieldCount: 0, fields: [] })
  })

  it('部分输出：缺失字段被补齐并记录 normalizedFallback 审计标记', () => {
    const output = normalizeOutput({ debug: {} }, input)

    expect(output.debug?.normalizedFallback?.fieldCount).toBeGreaterThan(0)
    expect(output.debug?.normalizedFallback?.fields).toEqual(
      expect.arrayContaining(['reaction', 'internalDecision', 'internalConfidence'])
    )
    expect(output.reaction.length).toBeGreaterThan(0)
    expect(output.debug?.internalDecision).toBe('accept')
  })

  it('顶层 internalDecision/internalConfidence（2026-12-07 字段前移）被正常识别，不算补齐', () => {
    const output = normalizeOutput({
      internalDecision: 'reject',
      internalConfidence: 0.83,
      reaction: '这版我走不动，先别按这个排。',
      visibleRequestedChanges: [],
    }, input)

    expect(output.debug?.internalDecision).toBe('reject')
    expect(output.debug?.internalConfidence).toBe(0.83)
    // 顶层给全 → 不许被 reply 文案掩盖成 accept，也不许计入 normalizedFallback
    expect(output.debug?.normalizedFallback?.fields).not.toContain('internalDecision')
    expect(output.debug?.normalizedFallback?.fields).not.toContain('internalConfidence')
  })

  it('顶层 internalDecision 优先于 debug.internalDecision（新口径压旧位置）', () => {
    const output = normalizeOutput({
      internalDecision: 'accept',
      debug: { internalDecision: 'reject' },
      reaction: '行，就按这个来。',
    }, input)

    expect(output.debug?.internalDecision).toBe('accept')
  })

  it.each([undefined, 'unknown'])('缺失或非法决策 %s 时沿用学员时间负荷判断', (internalDecision) => {
    const output = normalizeOutput({ reaction: '我先看看。', debug: { internalDecision } }, {
      ...input,
      learner: { availableTime: 'minimal' },
      pathProposal: { estimatedHours: 40 },
    })
    expect(output.debug?.internalDecision).toBe('modify')
    expect(output.debug?.normalizedFallback?.fields).toContain('internalDecision')
    expect(output.visibleRequestedChanges).toHaveLength(1)
  })
})

describe('simulation-path-evaluate 失败显式传播', () => {
  beforeEach(() => jest.clearAllMocks())

  it('callPrompt 抛错 → success:false（不再产出伪 decision/confidence）', async () => {
    mockCallPrompt.mockRejectedValue(new Error('boom'))
    const result = await virtualLearnerPathEvaluator(input)
    expect(result.success).toBe(false)
    expect(result.error?.code).toBe(VIRTUAL_LEARNER_PATH_EVALUATION_FAILED)
    expect(result.error?.message).toBe('boom')
    expect(result.output).toBeUndefined()
  })

  it('callPrompt success:false → success:false（错误信息透传）', async () => {
    mockCallPrompt.mockResolvedValue({
      success: false,
      error: { code: 'SKILL_X_FAILED', message: 'validation failed' },
      debug: { durationMs: 3 },
    })
    const result = await virtualLearnerPathEvaluator(input)
    expect(result.success).toBe(false)
    expect(result.error?.code).toBe(VIRTUAL_LEARNER_PATH_EVALUATION_FAILED)
    expect(result.error?.message).toBe('validation failed')
    expect(result.output).toBeUndefined()
  })
})
