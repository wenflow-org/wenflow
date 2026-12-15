const mockCallPrompt = jest.fn()

jest.mock('../../composers/prompt-composer', () => ({
  callPrompt: mockCallPrompt,
}))
jest.mock('../../gateway/api-gateway', () => ({
  getAPIGateway: () => ({}),
}))

import { judgeWrapupMetricTiersByDecisionModel, sessionWrapupAgent, type SessionWrapupInput } from '../teaching-wrapup'

const MINIMAL_INPUT = {
  messages: [
    { role: 'user', content: '闭包是什么？' },
    { role: 'assistant', content: '先看词法作用域。' },
    { role: 'user', content: '懂了，是能记住外层变量。' },
  ],
  knowledgePoints: [
    { name: '闭包', status: 'learning', progress: 50 },
    { name: '词法作用域', status: 'mastered', progress: 90 },
  ],
  sessionInfo: {
    subject: 'JavaScript',
    topic: '闭包',
    durationMinutes: 25,
    userMessageCount: 2,
    assistantMessageCount: 1,
    taskType: 'concept-explanation',
    taskTitle: '理解闭包',
    pathTitle: 'JS 进阶',
  },
  sessionStructure: {
    endReason: 'task-completed',
    stageHistory: [{ stage: 'teaching', at: 't0' }],
    classroomEventHistory: [{ type: 'checkpoint' }],
  },
  knowledgeContext: { delta: { newlyMastered: ['词法作用域'], stillLearning: ['闭包'] } },
  sessionEvidence: { turnCount: 3, avgUnderstanding: 0.7, avgEngagement: 0.8, topConfusionPoints: ['变量生命周期'] },
  learningState: { lss: 5, ktl: 6, lf: 4, lsb: 5 },
}

describe('teaching-wrapup payload snapshot parity', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCallPrompt.mockImplementation((_spec: unknown) => {
      return Promise.resolve({
        success: false,
        error: { code: 'SESSION_WRAPUP_FAILED', message: 'force failure path' },
        debug: { attempts: [], extractedJson: null, rawModelOutput: '' },
      })
    })
  })

  it('payload carries the tagged sections the prompt input spec declares', async () => {
    await sessionWrapupAgent.generate(MINIMAL_INPUT as unknown as SessionWrapupInput)

    expect(mockCallPrompt).toHaveBeenCalledTimes(1)
    const [spec] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(MINIMAL_INPUT, {})

    expect(payload).toContain('【学科】JavaScript')
    expect(payload).toContain('【主题】闭包')
    expect(payload).toContain('【时长】25 分钟')
    expect(payload).toContain('【任务类型】concept-explanation')
    expect(payload).toContain('【路径标题】JS 进阶')
    expect(payload).toContain('【结束原因】task-completed')
    expect(payload).toContain('【知识点状态】')
    expect(payload).toContain('【知识点变化】')
    // 2026-12-05：无 reviewHints 时该分区整段不出现（见下一个用例的说明）
    expect(payload).not.toContain('【记忆保持率提示】')
    expect(payload).toContain('【学习状态】')
    expect(payload).toContain('【课堂证据】')
    expect(payload).toContain('【最近对话片段】')
    expect(payload).toContain('请同时输出 summary 与 evaluation')
    expect(payload).toMatchSnapshot()
  })

  /**
   * 2026-12-05 行为变更（旧断言是「渲染 null」，被**根因修复**推翻）。
   *
   * 病根：无数据时 payload 仍写「【记忆保持率提示】null」——**标签本身**就在提示模型去写「保持率」。
   * 提示词里早已明令「未提供时一律不得出现保持率表述」，模型仍反复写
   * 「学生长期记忆保持率良好（85%/lsb 4.6）」，下游剥离了 217 次（同一个模板句反复出现）。
   * 现在的约定：没有数据 → 整个分区不出现（没提到的东西模型不会去写）；
   * 有数据 → 分区出现并带 concept/retrievability，规则允许引用 1-2 条。
   */
  it('reviewHints 缺失 → 该分区整段不出现（不写 null，不提示模型去编）', async () => {
    await sessionWrapupAgent.generate(MINIMAL_INPUT as unknown as SessionWrapupInput)
    const [spec] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(MINIMAL_INPUT, {})
    expect(payload).not.toContain('【记忆保持率提示】')
    expect(payload).not.toContain('记忆保持率')
  })

  it('reviewHints 在场 → 【记忆保持率提示】携带 concept/retrievability（P1-10 管道打通）', async () => {
    const input = {
      ...MINIMAL_INPUT,
      knowledgeContext: {
        ...MINIMAL_INPUT.knowledgeContext,
        reviewHints: [
          { concept: '词法作用域', retrievability: 0.72 },
          { concept: '闭包', retrievability: 0.41 },
        ],
      },
    }
    await sessionWrapupAgent.generate(input as unknown as SessionWrapupInput)
    const [spec] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})
    expect(payload).toContain('【记忆保持率提示】[{"concept":"词法作用域","retrievability":0.72},{"concept":"闭包","retrievability":0.41}]')
  })

  it('transcript numbers messages and maps roles to 学生/教师', async () => {
    await sessionWrapupAgent.generate(MINIMAL_INPUT as unknown as SessionWrapupInput)

    const [spec] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(MINIMAL_INPUT, {})

    expect(payload).toContain('1. 学生: 闭包是什么？')
    expect(payload).toContain('2. 教师: 先看词法作用域。')
    expect(payload).toContain('3. 学生: 懂了，是能记住外层变量。')
  })

  it('missing learningState renders as 无', async () => {
    const input: Partial<typeof MINIMAL_INPUT> = { ...MINIMAL_INPUT }
    delete input.learningState
    await sessionWrapupAgent.generate(input as unknown as SessionWrapupInput)

    const [spec] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})

    expect(payload).toContain('【学习状态】无')
  })
})

describe('teaching-wrapup 纯重试+明确失败：evaluation 缺失形态', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('主调用失败（重试耗尽）→ summary 降级 + evaluation=null + evaluationSource=unavailable，不再调补全 skill', async () => {
    mockCallPrompt.mockImplementation(() => Promise.resolve({
      success: false,
      error: { code: 'SESSION_WRAPUP_FAILED', message: 'force failure path' },
      debug: { attempts: [], extractedJson: null, rawModelOutput: '' },
    }))

    const result = await sessionWrapupAgent.generate(MINIMAL_INPUT as unknown as SessionWrapupInput)

    expect(mockCallPrompt).toHaveBeenCalledTimes(1)
    expect(result.summarySource).toBe('fallback')
    expect(result.evaluation).toBeNull()
    expect(result.evaluationSource).toBe('unavailable')
  })

  it('主调用成功但缺 evaluation → summary 保留 + evaluation=null + evaluationSource=unavailable', async () => {
    const validSummary = {
      topicSummary: '本节课围绕"闭包"进行了学习。',
      knowledgeSummary: '本节共涉及2个知识点。',
      practiceAdvice: '复盘本节课核心概念。',
      learningEvaluation: '建议根据当前掌握情况继续推进。',
      knowledgeItems: [
        { name: '闭包', status: 'learning', progress: 50, evidence: '继续练习' },
        { name: '词法作用域', status: 'mastered', progress: 90, evidence: '表达和应用较稳' },
      ],
      keyTakeaways: ['完成本节学习回顾'],
      actionPlan: ['继续完成下一步练习'],
      evaluationHighlights: { strengths: ['有知识点推进证据'], improvements: ['继续巩固'] },
      metricInterpretation: { session: '本节课总结已生成。', longTerm: '长期指标需后续观察。' },
      summaryVersion: 'v2',
    }
    mockCallPrompt.mockImplementation(() => Promise.resolve({
      success: true,
      output: { summary: validSummary },
      debug: { attempts: [], extractedJson: null, rawModelOutput: '' },
    }))

    const result = await sessionWrapupAgent.generate(MINIMAL_INPUT as unknown as SessionWrapupInput)

    expect(mockCallPrompt).toHaveBeenCalledTimes(1)
    expect(result.summarySource).toBe('model')
    expect(result.summary.topicSummary).toContain('闭包')
    expect(result.evaluation).toBeNull()
    expect(result.evaluationSource).toBe('unavailable')
  })
})

describe('judgeWrapupMetricTiersByDecisionModel', () => {
  it('将决策模型 3×choice 档位映射为唯一数值口径 (high=9 / low=2.5 / mid=6)', async () => {
    const decideImpl = jest.fn().mockResolvedValue({
      answers: {
        sessionKtl: { choice: 'high', confidence: 0.9 },
        sessionLss: { choice: 'low', confidence: 0.85 },
        sessionLf: { choice: 'mid', confidence: 0.8 },
      },
    })
    const res = await judgeWrapupMetricTiersByDecisionModel(MINIMAL_INPUT as unknown as SessionWrapupInput, { decideImpl })
    expect(res).toEqual({
      sessionKtl: 9,
      sessionLss: 2.5,
      sessionLf: 6,
      metricTiers: { sessionKtl: 'high', sessionLss: 'low', sessionLf: 'mid' },
      confidence: 0.85,
    })
  })

  it('零证据会话直接返回 null，不调用决策模型', async () => {
    const decideImpl = jest.fn()
    const zeroInput = {
      ...MINIMAL_INPUT,
      messages: [],
      sessionInfo: { ...MINIMAL_INPUT.sessionInfo, userMessageCount: 0, assistantMessageCount: 0 },
      sessionEvidence: undefined,
    }
    const res = await judgeWrapupMetricTiersByDecisionModel(zeroInput as unknown as SessionWrapupInput, { decideImpl })
    expect(res).toBeNull()
    expect(decideImpl).not.toHaveBeenCalled()
  })

  it('非法档位或调用异常时返回 null（无缝回退主总结模型）', async () => {
    const badChoice = await judgeWrapupMetricTiersByDecisionModel(MINIMAL_INPUT as unknown as SessionWrapupInput, {
      decideImpl: jest.fn().mockResolvedValue({
        answers: {
          sessionKtl: { choice: 'invalid-tier' },
          sessionLss: { choice: 'low' },
          sessionLf: { choice: 'mid' },
        },
      }),
    })
    expect(badChoice).toBeNull()

    const threw = await judgeWrapupMetricTiersByDecisionModel(MINIMAL_INPUT as unknown as SessionWrapupInput, {
      decideImpl: jest.fn().mockRejectedValue(new Error('timeout')),
    })
    expect(threw).toBeNull()
  })
})
