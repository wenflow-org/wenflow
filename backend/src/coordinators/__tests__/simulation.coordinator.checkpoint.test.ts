/**
 * assisted 链路检查点消费测试（2026-09）。
 *
 * 修复的缺口：`executeLearningStep`（`POST /advance-day` 的 `runTasks:true`，即
 * simulation.coordinator）此前从不读取 `getSessionDetail` 暴露的 `pendingCheckpoint`、
 * 也从不调用 `submitCheckpoint`。结果平台一旦出题，待答检查点永远挂着，
 * `learner_evidence(type='checkpoint:result')`（成功带传感器）一条也不写。
 *
 * 覆盖：
 *  - 纯决策 `resolveCheckpointSubmitAction`：有待答检查点 + 模拟器作答 → submit（id/payload 正确）；
 *    无检查点 / 无作答 / 非法选项 → 退回聊天回合；
 *  - `runTeachingTurn`：喂入 `getSessionDetail` 返回的 pendingCheckpoint 与模拟器返回的
 *    checkpointAnswer → 调用 `submitCheckpoint`（正确 id/payload/revision），不再走聊天回合；
 *    无检查点 → 不调用 `submitCheckpoint`，走 `processStudentMessage`；提交失败 → 记警告并回退。
 *
 * 说明：悬空 getSessionDetail→pendingCheckpoint 的读取发生在 `executeLearningStep` 内联处，
 * 此处直接以「该读取的产物」驱动 `runTeachingTurn`，等价覆盖决策与提交。
 */
const mockSessionFindUnique = jest.fn()
const mockSessionUpdate = jest.fn()
const mockExecuteSkill = jest.fn()
const mockGetSessionDetail = jest.fn()
const mockProcessStudentMessage = jest.fn()
const mockSubmitCheckpoint = jest.fn()

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      virtual_sessions: {
        findUnique: mockSessionFindUnique,
        update: mockSessionUpdate
      }
    }),
    virtual_sessions: {
      findUnique: mockSessionFindUnique,
      update: mockSessionUpdate
    }
  }
}))

jest.mock('../../services/ai-teaching/AITeachingCoordinator', () => ({
  __esModule: true,
  default: {
    getSessionDetail: (...args: unknown[]) => mockGetSessionDetail(...args),
    processStudentMessage: (...args: unknown[]) => mockProcessStudentMessage(...args),
    submitCheckpoint: (...args: unknown[]) => mockSubmitCheckpoint(...args)
  }
}))

jest.mock('../../services/agents/agent-config.service', () => ({ getSimulationAgentConfig: jest.fn() }))
jest.mock('../../services/learning/goal-conversation.service', () => ({ __esModule: true, default: {} }))
jest.mock('../../services/learning/learning.service', () => ({ __esModule: true, default: {} }))
jest.mock('../path.coordinator', () => ({ __esModule: true, default: {} }))
jest.mock('../../services/learning/goal-path-visible-summary', () => ({ buildGoalPathVisibleSummary: jest.fn() }))
jest.mock('../../modules/virtual-lab/learner-memory', () => ({
  buildLearnerMemorySnapshot: jest.fn(async () => null),
  recordCompletedArtifact: jest.fn(),
  writeProfileConceptsAfterLesson: jest.fn()
}))
jest.mock('../../skills', () => ({
  executeSkill: (...args: unknown[]) => mockExecuteSkill(...args),
  virtualLearnerGoalDialogueSimulatorDefinition: { id: 'goal-simulator' },
  virtualLearnerPathEvaluatorDefinition: {},
  virtualLearnerLearnTurnSimulatorDefinition: { id: 'learn-simulator' },
  virtualLearnerEpistemicGroundingDefinition: { id: 'epistemic-grounding' }
}))
jest.mock('../../skills/virtual-learner-shared', () => ({
  normalizeFrictionBudget: (value: string) => value || 'normal'
}))
jest.mock('../../skills/teaching-wrapup', () => ({ sessionWrapupAgent: { generate: jest.fn() } }))
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}))

import {
  SimulationOrchestrator,
  resolveCheckpointSubmitAction,
  normalizeCheckpointSubmitTurn,
  buildCheckpointLearnerVisibleMessage
} from '../../modules/virtual-lab/coordinators/simulation.coordinator'
import { logger } from '../../utils/logger'

describe('resolveCheckpointSubmitAction（纯决策）', () => {
  const checkpoint = {
    id: 'cp-1',
    type: 'single_choice' as const,
    question: '下列哪个是函数？',
    options: [
      { id: 'A', text: 'y = x' },
      { id: 'B', text: 'x + 1' }
    ]
  }

  it('有待答检查点 + 合法选项作答 → submit（正确 id / payload）', () => {
    expect(resolveCheckpointSubmitAction({
      pendingCheckpoint: checkpoint,
      checkpointAnswer: { selectedOptionIds: ['A'] }
    })).toEqual({
      kind: 'submit',
      checkpointId: 'cp-1',
      payload: { selectedOptionIds: ['A'] }
    })
  })

  it('无待答检查点 → 退回聊天回合（即使模拟器给了作答）', () => {
    expect(resolveCheckpointSubmitAction({
      pendingCheckpoint: null,
      checkpointAnswer: { selectedOptionIds: ['A'] }
    })).toEqual({ kind: 'process-message' })
  })

  it('有检查点但模拟器未给出作答 → 退回聊天回合', () => {
    expect(resolveCheckpointSubmitAction({
      pendingCheckpoint: checkpoint,
      checkpointAnswer: null
    })).toEqual({ kind: 'process-message' })
    expect(resolveCheckpointSubmitAction({
      pendingCheckpoint: checkpoint,
      checkpointAnswer: {}
    })).toEqual({ kind: 'process-message' })
  })

  it('选择题：非法选项 id 被丢弃；单选题多于一个只取首个', () => {
    expect(resolveCheckpointSubmitAction({
      pendingCheckpoint: checkpoint,
      checkpointAnswer: { selectedOptionIds: ['Z', 'B', 'A'] }
    })).toEqual({
      kind: 'submit',
      checkpointId: 'cp-1',
      payload: { selectedOptionIds: ['B'] }
    })
    expect(resolveCheckpointSubmitAction({
      pendingCheckpoint: { ...checkpoint, type: 'multi_choice' },
      checkpointAnswer: { selectedOptionIds: ['B', 'A'] }
    })).toEqual({
      kind: 'submit',
      checkpointId: 'cp-1',
      payload: { selectedOptionIds: ['B', 'A'] }
    })
  })

  it('简答题：只认 answerText（选项不作数）', () => {
    expect(resolveCheckpointSubmitAction({
      pendingCheckpoint: { id: 'cp-2', type: 'short_answer', question: '解释闭包' },
      checkpointAnswer: { answerText: '  函数记住外部作用域  ' }
    })).toEqual({
      kind: 'submit',
      checkpointId: 'cp-2',
      payload: { answerText: '函数记住外部作用域' }
    })
    expect(resolveCheckpointSubmitAction({
      pendingCheckpoint: { id: 'cp-2', type: 'short_answer', question: '解释闭包' },
      checkpointAnswer: { selectedOptionIds: ['A'] }
    })).toEqual({ kind: 'process-message' })
  })
})

describe('normalizeCheckpointSubmitTurn（结果映射）', () => {
  it('把 submit 结果映射为教学回合形状，且不伪造教师收束信号', () => {
    const normalized = normalizeCheckpointSubmitTurn({
      passed: true,
      feedback: '很好，理解正确。',
      hint: undefined,
      revision: 12
    })
    expect(normalized).toMatchObject({
      aiResponse: '很好，理解正确。',
      revision: 12,
      isCompletion: false,
      autoEnded: false,
      knowledgePoints: [],
      closureSignal: { isCompletion: false, autoEnded: false }
    })
  })
})

describe('SimulationOrchestrator.runTeachingTurn 检查点消费', () => {
  let coordinator: SimulationOrchestrator

  beforeEach(() => {
    jest.clearAllMocks()
    coordinator = new SimulationOrchestrator()
    mockSessionFindUnique.mockResolvedValue(undefined)
    mockSessionUpdate.mockResolvedValue(undefined)
  })

  it('getSessionDetail 有待答检查点 + 模拟器给出作答 → submitCheckpoint 正确调用，不再走聊天回合', async () => {
    // getSessionDetail 的产物（答案键已剥离）
    const pendingCheckpoint = {
      id: 'cp-1',
      type: 'single_choice',
      question: 'Q?',
      options: [{ id: 'A', text: 'a' }, { id: 'B', text: 'b' }]
    }
    mockGetSessionDetail.mockResolvedValue({ id: 'teach-1', revision: 7, pendingCheckpoint })
    mockSubmitCheckpoint.mockResolvedValue({
      passed: true,
      feedback: '答对了',
      revision: 42
    })

    const result = await (coordinator as unknown as {
      runTeachingTurn: (input: Record<string, unknown>) => Promise<{ aiResponse: string; revision: number }>
    }).runTeachingTurn({
      sessionId: 'sim-1',
      teachingSessionId: 'teach-1',
      learnerMessage: '我认为是 B',
      teachingRevision: 7,
      pendingCheckpoint,
      checkpointAnswer: { selectedOptionIds: ['B'] }
    })

    expect(mockSubmitCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockSubmitCheckpoint).toHaveBeenCalledWith(
      'teach-1', 'cp-1', { selectedOptionIds: ['B'] }, 7,
    )
    expect(mockProcessStudentMessage).not.toHaveBeenCalled()
    expect(result).toMatchObject({ aiResponse: '答对了', revision: 42 })
  })

  it('无待答检查点 → 不调用 submitCheckpoint，走 processStudentMessage', async () => {
    mockGetSessionDetail.mockResolvedValue({ id: 'teach-1', revision: 7, pendingCheckpoint: null })
    mockProcessStudentMessage.mockResolvedValue({
      aiResponse: '我们继续讲下一点',
      revision: 8,
      knowledgePoints: [],
      isCompletion: false,
      strategies: []
    })

    const result = await (coordinator as unknown as {
      runTeachingTurn: (input: Record<string, unknown>) => Promise<{ aiResponse: string; revision: number }>
    }).runTeachingTurn({
      sessionId: 'sim-1',
      teachingSessionId: 'teach-1',
      learnerMessage: '老师我有个疑问',
      teachingRevision: 7,
      pendingCheckpoint: null,
      checkpointAnswer: null
    })

    expect(mockSubmitCheckpoint).not.toHaveBeenCalled()
    expect(mockProcessStudentMessage).toHaveBeenCalledWith(
      'teach-1',
      '老师我有个疑问',
      { expectedRevision: 7 }
    )
    expect(result).toMatchObject({ aiResponse: '我们继续讲下一点', revision: 8 })
  })

  it('submitCheckpoint 失败 → 记警告并回退到 processStudentMessage（不阻断循环）', async () => {
    const pendingCheckpoint = { id: 'cp-1', type: 'single_choice', options: [{ id: 'A', text: 'a' }] }
    mockGetSessionDetail.mockResolvedValue({ id: 'teach-1', revision: 7, pendingCheckpoint })
    mockSubmitCheckpoint.mockRejectedValue(new Error('理解检查不存在或已处理'))
    mockProcessStudentMessage.mockResolvedValue({
      aiResponse: '没关系，我们再看一遍',
      revision: 9,
      knowledgePoints: [],
      isCompletion: false,
      strategies: []
    })

    const result = await (coordinator as unknown as {
      runTeachingTurn: (input: Record<string, unknown>) => Promise<{ aiResponse: string; revision: number }>
    }).runTeachingTurn({
      sessionId: 'sim-1',
      teachingSessionId: 'teach-1',
      learnerMessage: '我的回答',
      teachingRevision: 7,
      pendingCheckpoint,
      checkpointAnswer: { selectedOptionIds: ['A'] }
    })

    expect(mockSubmitCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockProcessStudentMessage).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ aiResponse: '没关系，我们再看一遍', revision: 9 })
    expect(logger.warn).toHaveBeenCalledWith(
      '[simulation-coordinator] 提交理解检查点失败，回退到普通教学回合',
      expect.objectContaining({ checkpointId: 'cp-1' })
    )
  })
})

describe('SimulationOrchestrator.runTeachingTurnWithStepRetry（#153 revision 过期兜底）', () => {
  let coordinator: SimulationOrchestrator

  beforeEach(() => {
    jest.clearAllMocks()
    coordinator = new SimulationOrchestrator()
    mockSessionFindUnique.mockResolvedValue(undefined)
    mockSessionUpdate.mockResolvedValue(undefined)
  })

  const staleError = () => Object.assign(new Error('课堂已在其他页面更新，请刷新后继续'), {
    code: 'TEACHING_SESSION_STALE',
    category: 'conflict'
  })

  it('构造「回合已提交但状态未写回」的重入：旧 revision 撞 STALE → 现读 revision 重试一次并成功推进', async () => {
    // 虚拟侧快照仍是 7，但课堂其实已被上一回合推进到 8（进程重启/网关超时丢响应）
    mockGetSessionDetail.mockResolvedValue({ id: 'teach-1', status: 'active', revision: 8 })
    mockProcessStudentMessage
      .mockRejectedValueOnce(staleError())
      .mockResolvedValueOnce({
        aiResponse: '我们继续讲下一点',
        revision: 9,
        knowledgePoints: [],
        isCompletion: false,
        strategies: []
      })

    const result = await coordinator.runTeachingTurnWithStepRetry({
      sessionId: 'sim-1',
      userId: 'user-1',
      teachingSessionId: 'teach-1',
      learnerMessage: '老师我有个疑问',
      teachingRevision: 7,
      pendingCheckpoint: null,
      checkpointAnswer: null
    })

    // 首次仍按快照 revision；冲突后现读当前 revision（8）重试
    expect(mockProcessStudentMessage).toHaveBeenNthCalledWith(1, 'teach-1', '老师我有个疑问', { expectedRevision: 7 })
    expect(mockGetSessionDetail).toHaveBeenCalledWith('teach-1', 'user-1')
    expect(mockProcessStudentMessage).toHaveBeenNthCalledWith(2, 'teach-1', '老师我有个疑问', { expectedRevision: 8 })
    expect(result).toMatchObject({ aiResponse: '我们继续讲下一点', revision: 9 })
  })

  it('现读 revision 后仍撞 STALE → 原样抛出（交上层 #153 归类为非终局暂停，不在此吞掉）', async () => {
    mockGetSessionDetail.mockResolvedValue({ id: 'teach-1', status: 'active', revision: 8 })
    mockProcessStudentMessage.mockRejectedValueOnce(staleError()).mockRejectedValueOnce(staleError())

    await expect(coordinator.runTeachingTurnWithStepRetry({
      sessionId: 'sim-1',
      userId: 'user-1',
      teachingSessionId: 'teach-1',
      learnerMessage: '老师我有个疑问',
      teachingRevision: 7,
      pendingCheckpoint: null,
      checkpointAnswer: null
    })).rejects.toMatchObject({ code: 'TEACHING_SESSION_STALE' })
    expect(mockProcessStudentMessage).toHaveBeenCalledTimes(2)
  })

  it('重试期间课堂被并发收束换码（STATE_CHANGED）→ 抛真实终局码，不被原始 STALE 静默覆盖（#206）', async () => {
    mockGetSessionDetail.mockResolvedValue({ id: 'teach-1', status: 'active', revision: 8 })
    mockProcessStudentMessage
      .mockRejectedValueOnce(staleError())
      .mockRejectedValueOnce(Object.assign(new Error('当前课堂状态不允许此操作'), {
        code: 'TEACHING_SESSION_STATE_CHANGED',
        category: 'conflict'
      }))

    // #206：STATE_CHANGED 是「课堂本身已变」的终局类错误，与中断窗口语义相反——必须原样抛给
    // 上层分类器（该终局化就终局化），否则会永远按可续跑暂停反复空转、真实原因只剩一条 warn。
    // 原始 STALE 作为「已重试过」的附加信息保留（staleRetry），主错误码不变。
    let caught: { code?: string; staleRetry?: unknown } | undefined
    try {
      await coordinator.runTeachingTurnWithStepRetry({
        sessionId: 'sim-1',
        userId: 'user-1',
        teachingSessionId: 'teach-1',
        learnerMessage: '老师我有个疑问',
        teachingRevision: 7,
        pendingCheckpoint: null,
        checkpointAnswer: null
      })
    } catch (error: unknown) {
      caught = error as { code?: string; staleRetry?: unknown }
    }
    expect(caught?.code).toBe('TEACHING_SESSION_STATE_CHANGED')
    expect(caught?.staleRetry).toEqual(expect.objectContaining({ code: 'TEACHING_SESSION_STALE' }))
    expect(mockProcessStudentMessage).toHaveBeenCalledTimes(2)
    expect(logger.warn).toHaveBeenCalledWith(
      '[simulation-coordinator] 教学回合 revision 过期后重试撞终局类错误，交上层分类器',
      expect.objectContaining({ retryErrorCode: 'TEACHING_SESSION_STATE_CHANGED' })
    )
  })

  it('重试期间收束租约被接管（FINALIZATION_LEASE_LOST）→ 同样抛真实终局码（#206）', async () => {
    mockGetSessionDetail.mockResolvedValue({ id: 'teach-1', status: 'active', revision: 8 })
    mockProcessStudentMessage
      .mockRejectedValueOnce(staleError())
      .mockRejectedValueOnce(Object.assign(new Error('课堂结束操作已被其他请求接管'), {
        code: 'FINALIZATION_LEASE_LOST',
        category: 'lease'
      }))

    let caught: { code?: string; staleRetry?: unknown } | undefined
    try {
      await coordinator.runTeachingTurnWithStepRetry({
        sessionId: 'sim-1',
        userId: 'user-1',
        teachingSessionId: 'teach-1',
        learnerMessage: '老师我有个疑问',
        teachingRevision: 7,
        pendingCheckpoint: null,
        checkpointAnswer: null
      })
    } catch (error: unknown) {
      caught = error as { code?: string; staleRetry?: unknown }
    }
    expect(caught?.code).toBe('FINALIZATION_LEASE_LOST')
    expect(caught?.staleRetry).toEqual(expect.objectContaining({ code: 'TEACHING_SESSION_STALE' }))
    expect(mockProcessStudentMessage).toHaveBeenCalledTimes(2)
  })

  it('非 revision 冲突类错误原样抛出，不做多余重试', async () => {
    mockProcessStudentMessage.mockRejectedValue(new Error('业务校验失败：缺少必填字段'))

    await expect(coordinator.runTeachingTurnWithStepRetry({
      sessionId: 'sim-1',
      userId: 'user-1',
      teachingSessionId: 'teach-1',
      learnerMessage: '老师我有个疑问',
      teachingRevision: 7,
      pendingCheckpoint: null,
      checkpointAnswer: null
    })).rejects.toThrow('业务校验失败：缺少必填字段')
    expect(mockProcessStudentMessage).toHaveBeenCalledTimes(1)
    expect(mockGetSessionDetail).not.toHaveBeenCalled()
  })
})

describe('buildCheckpointLearnerVisibleMessage（P0-4：历史与提交 payload 对齐）', () => {
  const checkpoint = {
    id: 'cp-1',
    type: 'single_choice' as const,
    options: [
      { id: 'A', text: '缩放没生效' },
      { id: 'B', text: '只是等比压窄' }
    ]
  }

  it('模拟器原话没提到所选选项 → 用 payload 反写作答，避免历史与老师批改不一致', () => {
    expect(buildCheckpointLearnerVisibleMessage(
      checkpoint,
      { selectedOptionIds: ['B'] },
      '我选这个吧'
    )).toBe('我的答案：B. 只是等比压窄')
  })

  it('模拟器原话已提到所选选项 → 沿用原话（不重复贴答案）', () => {
    expect(buildCheckpointLearnerVisibleMessage(
      checkpoint,
      { selectedOptionIds: ['B'] },
      '我选 B，因为只是等比压窄'
    )).toBe('我选 B，因为只是等比压窄')
  })

  it('简答题用 answerText 反写；无有效 payload 时退回原话', () => {
    expect(buildCheckpointLearnerVisibleMessage(
      { id: 'cp-2', type: 'short_answer' },
      { answerText: '列宽比例没变' },
      '嗯……'
    )).toBe('我的答案：列宽比例没变')
    expect(buildCheckpointLearnerVisibleMessage(checkpoint, null, '原话')).toBe('原话')
  })
})
