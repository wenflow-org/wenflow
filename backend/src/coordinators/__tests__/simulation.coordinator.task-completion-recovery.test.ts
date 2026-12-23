const mockVirtualSessionFindUnique = jest.fn()
const mockVirtualSessionUpdate = jest.fn()
const mockLearningPathFindUnique = jest.fn()
const mockCompleteTask = jest.fn()
const mockExecuteSkill = jest.fn()
const mockProcessStudentMessage = jest.fn()
const mockEndSession = jest.fn()
const mockGetSessionDetail = jest.fn()
const mockStartSession = jest.fn()

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    // 日志子表（appendSessionLogs）：侧表已有行 → 跳过播种；裁剪扫描返回空
    virtual_session_logs: {
      findMany: jest.fn(async (args: { select?: { bytes?: boolean } }) =>
        args.select && 'bytes' in args.select ? [] : [{ id: 1 }]),
      createMany: jest.fn(async () => ({})),
      deleteMany: jest.fn(async () => ({}))
    },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      virtual_sessions: {
        findUnique: mockVirtualSessionFindUnique,
        update: mockVirtualSessionUpdate
      }
    }),
    virtual_sessions: {
      findUnique: mockVirtualSessionFindUnique,
      update: mockVirtualSessionUpdate
    },
    learning_paths: {
      findUnique: mockLearningPathFindUnique
    },
    teaching_sessions: {
      findFirst: jest.fn(async () => null)
    },
    goal_conversations: {
      findFirst: jest.fn()
    }
  }
}))
jest.mock('../../services/learning/goal-conversation.service', () => ({
  __esModule: true,
  default: {}
}))
jest.mock('../../services/learning/learning.service', () => ({
  __esModule: true,
  default: { completeTask: mockCompleteTask }
}))
jest.mock('../path.coordinator', () => ({
  __esModule: true,
  default: {}
}))
jest.mock('../../services/ai-teaching/AITeachingCoordinator', () => ({
  __esModule: true,
    default: {
      startSession: mockStartSession,
      processStudentMessage: mockProcessStudentMessage,
    endSession: mockEndSession,
    getSessionDetail: mockGetSessionDetail
  }
}))
jest.mock('../../services/agents/agent-config.service', () => ({
  getSimulationAgentConfig: jest.fn()
}))
jest.mock('../../skills', () => ({
  executeSkill: mockExecuteSkill,
  virtualLearnerGoalDialogueSimulatorDefinition: {},
  virtualLearnerPathEvaluatorDefinition: {},
  virtualLearnerLearnTurnSimulatorDefinition: {}
}))
jest.mock('../../skills/virtual-learner-shared', () => ({
  normalizeFrictionBudget: (value: string) => value || 'normal'
}))
jest.mock('../../skills/teaching-wrapup', () => ({
  sessionWrapupAgent: { generate: jest.fn() }
}))
jest.mock('../../services/learning/goal-path-visible-summary', () => ({
  buildGoalPathVisibleSummary: jest.fn()
}))
jest.mock('../../utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  }
}))
// 日期模拟上下文由 simcoordinator 在 Learn 路径上注入（71d09f47）；本套用例不覆盖
// 模拟时钟，统一返回 null（= 未开启日期模拟，输入里省略该键）。不 mock 会打到真实
// systemPrisma，在假时钟/无 DB 环境下悬挂导致用例超时。
jest.mock('../../modules/virtual-lab/services/simulated-day.service', () => ({
  __esModule: true,
  default: { getTemporalContext: jest.fn().mockResolvedValue(null) },
  simulatedDayService: { getTemporalContext: jest.fn().mockResolvedValue(null) },
  temporalContextFromClock: jest.fn(() => null)
}))

import { SimulationOrchestrator } from '../../modules/virtual-lab/coordinators/simulation.coordinator'
import { resolveLearnTurnBudget } from '../../modules/virtual-lab/coordinators/simulation.helpers'
import { teachingSessionRepository, type TeachingSessionRecord } from '../../services/ai-teaching/TeachingSessionRepository'

const recordLedgerSpy = jest.spyOn(teachingSessionRepository, 'recordDirectTaskCompletion')
// #204：结算前必须先读授课会话状态，判断本次收尾是否还会产出 lesson:completed
const getTeachingSessionSpy = jest.spyOn(teachingSessionRepository, 'getById')

interface TaskFixture {
  id: string
  title: string
  status: string
  estimatedMinutes: number
  order: number
}

interface LearningPathFixture {
  id: string
  milestones: Array<{
    id: string
    stageNumber: number
    title: string
    status?: string
    subtasks: TaskFixture[]
  }>
}

interface SimulationSessionRecord {
  [key: string]: unknown
  id: string
  userId: string
  status: string
  currentStage: string
  learningPathId: string
  currentTaskId: string | null
  stageResults: string
  logs: string
  virtual_learner_profiles: Record<string, unknown>
}

interface TaskRuntimeFixture {
  [key: string]: unknown
  status?: string
  taskId?: string
  taskTitle?: string
  teachingSessionId?: string | null
  teachingRevision?: number
  error?: string | null
  finalizedAt?: string
  closureDecision?: { canCompleteTask?: boolean; reason?: string }
  updatedAt?: string
}

type CoordinatorTestDouble = SimulationOrchestrator & { executeLearningStep: jest.Mock }

const matchType = (expect as unknown as Record<string, (expected: unknown) => unknown>)['an' + 'y'].bind(expect)

describe('SimulationOrchestrator durable task completion recovery', () => {
  let sessionRecord: SimulationSessionRecord
  let learningPath: LearningPathFixture
  let coordinator: SimulationOrchestrator

  const task = (id: string, title: string, status = 'active') => ({
    id,
    title,
    status,
    estimatedMinutes: 20,
    order: 1
  })

  const buildPath = (...tasks: TaskFixture[]) => ({
    id: 'path-1',
    milestones: [{
      id: 'milestone-1',
      stageNumber: 1,
      title: '里程碑一',
      subtasks: tasks
    }]
  })

  const buildLearningState = (taskRuntime?: TaskRuntimeFixture) => ({
    success: true,
    teachingSessionId: 'teaching-1',
    teachingRevision: 1,
    currentMilestone: 0,
    currentMilestoneTitle: '里程碑一',
    currentTaskIdx: 0,
    currentTaskId: 'task-1',
    currentTaskTitle: '任务一',
    totalMilestones: 1,
    conversationHistory: [],
    ...(taskRuntime ? { taskRuntime } : {})
  })

  const setLearningState = (learning: unknown) => {
    sessionRecord.stageResults = JSON.stringify({ teaching: learning })
  }

  const getLearningState = () => JSON.parse(sessionRecord.stageResults).teaching

  beforeEach(() => {
    jest.clearAllMocks()
    coordinator = new SimulationOrchestrator()
    learningPath = buildPath(task('task-1', '任务一'))
    sessionRecord = {
      id: 'simulation-1',
      userId: 'user-1',
      status: 'running',
      currentStage: 'teaching',
      learningPathId: 'path-1',
      currentTaskId: 'task-1',
      stageResults: JSON.stringify({ teaching: buildLearningState() }),
      logs: '[]',
      virtual_learner_profiles: {
        id: 'profile-1',
        userId: 'user-1',
        profile: '{}',
        learningGoal: '完成任务',
        knowledgeLevel: 'beginner',
        knownConcepts: '[]',
        struggleConcepts: '[]',
        personalityTraits: '{}'
      }
    }

    mockVirtualSessionFindUnique.mockImplementation(async () => sessionRecord)
    mockVirtualSessionUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) sessionRecord[key] = value
      }
      return sessionRecord
    })
    mockLearningPathFindUnique.mockImplementation(async () => learningPath)
    mockExecuteSkill.mockResolvedValue({
      reply: '我已经完成了当前任务。',
      learnerState: { readyForNextTask: true },
      learnerFeedback: {
        selfReportedTaskDone: true,
        wantsMoreHelp: false,
        stopAsking: true,
        remainingBlockers: []
      }
    })
    mockProcessStudentMessage.mockResolvedValue({
      revision: 2,
      aiResponse: '当前任务已完成。',
      isCompletion: true,
      autoEnded: false,
      analysis: {},
      knowledgePoints: [],
      strategies: []
    })
    mockEndSession.mockResolvedValue({ status: 'completed', revision: 3 })
    recordLedgerSpy.mockResolvedValue('completed')
    // #204 默认：授课会话仍 active（本次收尾会产出 lesson:completed → 刷新让它，不带标记）
    getTeachingSessionSpy.mockResolvedValue({ id: 'teaching-1', status: 'active' } as unknown as TeachingSessionRecord)
    mockStartSession.mockResolvedValue({
      sessionId: 'teaching-2',
      revision: 1,
      welcomeMessage: '任务二课堂已启动'
    })
  })

  it('learn-turn 模拟器失败 → 单步 success:false、会话标 failed、teaching 状态保留可恢复', async () => {
    mockExecuteSkill.mockRejectedValue(new Error('VIRTUAL_LEARNER_LEARN_TURN_SIMULATION_FAILED'))

    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    expect(result).toEqual(expect.objectContaining({
      success: false
    }))
    expect(result.error).toContain('VIRTUAL_LEARNER_LEARN_TURN_SIMULATION_FAILED')
    // 会话显式 failed（可重启 Learn 恢复），不再用伪 selfReportedTaskDone 驱动教师收束
    expect(sessionRecord.status).toBe('failed')
    expect(learning.taskRuntime).toEqual(expect.objectContaining({
      status: 'error'
    }))
    expect(learning.taskRuntime.error).toContain('VIRTUAL_LEARNER_LEARN_TURN_SIMULATION_FAILED')
    expect(learning.currentTaskId).toBe('task-1')
    expect(mockProcessStudentMessage).not.toHaveBeenCalled()
    expect(mockEndSession).not.toHaveBeenCalled()
  })

  it('endSession 成功后 completeTask 失败会留下 pending checkpoint，且虚拟会话不终态化', async () => {
    const longError = `transient-${'x'.repeat(1200)}`
    let runtimeWhenCompleteTaskStarted: TaskRuntimeFixture | undefined
    mockCompleteTask.mockImplementation(async () => {
      runtimeWhenCompleteTaskStarted = getLearningState().taskRuntime
      throw new Error(longError)
    })

    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    expect(result).toEqual(expect.objectContaining({
      success: false,
      taskCompleted: false,
      currentTaskStopped: true,
      isPathCompleted: false
    }))
    expect(mockEndSession).toHaveBeenCalledWith('teaching-1', 'task-completed', 2)
    expect(runtimeWhenCompleteTaskStarted).toEqual(expect.objectContaining({
      status: 'task_completion_pending',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 3,
      error: null
    }))
    expect(runtimeWhenCompleteTaskStarted!.finalizedAt).toEqual(matchType(String))
    expect(runtimeWhenCompleteTaskStarted!.closureDecision!.canCompleteTask).toBe(true)
    expect(learning.taskRuntime.status).toBe('task_completion_pending')
    expect(learning.taskRuntime.error).toHaveLength(1000)
    expect(sessionRecord.status).toBe('running')
    expect(mockVirtualSessionUpdate.mock.calls.some(([input]) => input.data.status === 'failed')).toBe(false)
  })

  it('恢复路径 endSession 遇快照 revision 过期 → 现读 revision 后重试一次，不留孤儿会话（#46）', async () => {
    setLearningState(buildLearningState({
      status: 'task_completion_pending',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 3,
      closureDecision: { canCompleteTask: true, reason: '已收束' },
      finalizedAt: '2026-07-19T00:00:00.000Z',
      error: 'transient',
      updatedAt: '2026-07-19T00:00:01.000Z'
    }))
    mockCompleteTask.mockResolvedValue({
      task: { id: 'task-1', status: 'completed', completedAt: '2026-07-19T00:00:02.000Z' }
    })
    mockEndSession
      .mockRejectedValueOnce(Object.assign(new Error('课堂已在其他页面更新，请刷新后继续'), { code: 'TEACHING_SESSION_STALE' }))
      .mockResolvedValueOnce({ revision: 5 })
    // 课堂已被并发回合推进到 revision 4：重试前必须现读它（无 revision 直调是死代码，
    // endSession 缺 revision 直接抛 TEACHING_REVISION_REQUIRED）
    mockGetSessionDetail.mockResolvedValue({
      id: 'teaching-1',
      taskId: 'task-1',
      status: 'active',
      revision: 4
    })

    const result = await coordinator.executeLearningStep('simulation-1')

    expect(result).toEqual(expect.objectContaining({ success: true, taskCompleted: true }))
    // 首次带快照 revision；失败后现读当前 revision（4）再重试
    expect(mockEndSession).toHaveBeenNthCalledWith(1, 'teaching-1', 'task-completed', 3)
    expect(mockGetSessionDetail).toHaveBeenCalledWith('teaching-1', 'user-1')
    expect(mockEndSession).toHaveBeenNthCalledWith(2, 'teaching-1', 'task-completed', 4)
    expect(mockEndSession).toHaveBeenCalledTimes(2)
  })

  it('timebox-skip 收束遇快照 revision 过期 → 现读 revision 后重试一次，不留孤儿会话（#46）', async () => {
    setLearningState(buildLearningState({
      status: 'active',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 7,
      turns: 40
    }))
    // 课堂仍在进行（不触发「已完成课堂」legacy 恢复分支），当前 revision 已推进到 8
    mockGetSessionDetail.mockResolvedValue({
      id: 'teaching-1',
      taskId: 'task-1',
      status: 'active',
      revision: 8
    })
    // 快照 revision 7 已被并发回合推进 → STALE；现读到的 revision 8 可成功收束
    mockEndSession.mockImplementation(async (_sessionId: string, _reason: string, revision?: number) => {
      if (revision === 7) {
        throw Object.assign(new Error('课堂已在其他页面更新，请刷新后继续'), { code: 'TEACHING_SESSION_STALE' })
      }
      return { status: 'completed', revision: 9 }
    })

    const result = await coordinator.executeLearningStep('simulation-1')

    expect(result).toEqual(expect.objectContaining({ success: true, taskCompleted: true }))
    // 首次带快照 revision 7（被拒）；重试前现读 revision 8，而不是无 revision 直调
    expect(mockEndSession).toHaveBeenNthCalledWith(1, 'teaching-1', 'task-completed', 7)
    expect(mockGetSessionDetail).toHaveBeenCalledWith('teaching-1', 'user-1')
    expect(mockEndSession).toHaveBeenNthCalledWith(2, 'teaching-1', 'task-completed', 8)
    expect(mockEndSession.mock.calls.some(([, , revision]) => revision === undefined)).toBe(false)
    expect(recordLedgerSpy).toHaveBeenCalledWith('teaching-1', 'user-1', 'timebox-skip', 9)
  })

  it('下一步只重试 completeTask，并为路径中的下一任务建立新课堂', async () => {
    learningPath = buildPath(task('task-1', '任务一'), task('task-2', '任务二'))
    setLearningState(buildLearningState({
      status: 'task_completion_pending',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 3,
      closureDecision: { canCompleteTask: true, reason: '已收束' },
      finalizedAt: '2026-07-19T00:00:00.000Z',
      error: 'transient',
      updatedAt: '2026-07-19T00:00:01.000Z'
    }))
    mockCompleteTask.mockResolvedValue({
      task: { id: 'task-1', status: 'completed', completedAt: '2026-07-19T00:00:02.000Z' }
    })

    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    expect(result).toEqual(expect.objectContaining({
      success: true,
      taskCompleted: true,
      currentTaskStopped: false,
      isPathCompleted: false
    }))
    expect(mockCompleteTask).toHaveBeenCalledTimes(1)
    expect(mockExecuteSkill).not.toHaveBeenCalled()
    expect(mockProcessStudentMessage).not.toHaveBeenCalled()
    // 恢复路径收束授课会话（endSession→wrapup 落库）——2026-10-02 端到端实证
    expect(mockEndSession).toHaveBeenCalledWith('teaching-1', 'task-completed', 3)
    // P1-3：任务结算后补记 finalization 台账（不重复执行 completeTask）
    expect(recordLedgerSpy).toHaveBeenCalledWith('teaching-1', 'user-1', 'vl-assisted', 3)
    expect(mockGetSessionDetail).not.toHaveBeenCalled()
    expect(learning.taskRuntime).toEqual(expect.objectContaining({
      status: 'active',
      taskId: 'task-2',
      taskTitle: '任务二',
      teachingSessionId: 'teaching-2'
    }))
    expect(learning.currentTaskId).toBe('task-2')
    expect(learning.currentTaskTitle).toBe('任务二')
    expect(sessionRecord.currentTaskId).toBe('task-2')
    expect(sessionRecord.status).toBe('running')
    expect(mockStartSession).toHaveBeenCalledWith({ userId: 'user-1', taskId: 'task-2' })
  })

  it('completeTask 的 alreadyCompleted 返回被视为恢复成功', async () => {
    setLearningState(buildLearningState({
      status: 'task_completion_pending',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 3,
      closureDecision: { canCompleteTask: true },
      finalizedAt: '2026-07-19T00:00:00.000Z',
      error: 'previous timeout'
    }))
    mockCompleteTask.mockResolvedValue({
      task: { id: 'task-1', status: 'completed', completedAt: '2026-07-19T00:00:02.000Z' },
      alreadyCompleted: true
    })

    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    expect(result).toEqual(expect.objectContaining({
      success: true,
      taskCompleted: true,
      isPathCompleted: true
    }))
    expect(learning.taskRuntime.status).toBe('completed')
    expect(learning.taskRuntime.completionResult.alreadyCompleted).toBe(true)
    expect(learning.currentMilestone).toBe(1)
    expect(learning.currentTaskId).toBeNull()
    expect(learning.currentTaskTitle).toBeNull()
    expect(sessionRecord.currentTaskId).toBeNull()
    expect(sessionRecord.status).toBe('completed')
    expect(mockExecuteSkill).not.toHaveBeenCalled()
    expect(mockProcessStudentMessage).not.toHaveBeenCalled()
    // 恢复路径收束授课会话（endSession→wrapup 落库）——2026-10-02 端到端实证
    expect(mockEndSession).toHaveBeenCalledWith('teaching-1', 'task-completed', 3)
    // P1-3：任务结算后补记 finalization 台账（不重复执行 completeTask）
    expect(recordLedgerSpy).toHaveBeenCalledWith('teaching-1', 'user-1', 'vl-assisted', 3)
    expect(mockGetSessionDetail).not.toHaveBeenCalled()
  })

  it('#204：结算前授课会话已 completed → completeTask 带 sessionClosedBeforeCompletion 自己补刷投影', async () => {
    setLearningState(buildLearningState({
      status: 'task_completion_pending',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 3,
      closureDecision: { canCompleteTask: true, reason: '已收束' },
      finalizedAt: '2026-07-19T00:00:00.000Z',
      error: 'transient',
      updatedAt: '2026-07-19T00:00:01.000Z'
    }))
    // end_only 补结算 / complete_task 重试：课堂已被上一跳收束，endSession 只会走
    // claimFinalization 的 completed 幂等分支，**不再产出 lesson:completed**；
    // 事件消费者又按 sessionId 跳过 task:completed → 若不在此带上标记，该次收尾对
    // 投影键 0 次刷新（#204）。标记由 completeTask 的 eager 路径兜底。
    getTeachingSessionSpy.mockResolvedValue({
      id: 'teaching-1',
      status: 'completed',
      teachingState: null
    } as unknown as TeachingSessionRecord)
    mockCompleteTask.mockResolvedValue({
      task: { id: 'task-1', status: 'completed', completedAt: '2026-07-19T00:00:02.000Z' }
    })

    const result = await coordinator.executeLearningStep('simulation-1')

    expect(result).toEqual(expect.objectContaining({ success: true, taskCompleted: true }))
    expect(getTeachingSessionSpy).toHaveBeenCalledWith('teaching-1')
    expect(mockCompleteTask).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-1',
      sessionId: 'teaching-1',
      sessionClosedBeforeCompletion: true
    }))
  })

  it('#204：结算前授课会话仍 active（本次收尾会产出 lesson:completed）→ 不带标记，不重复重算', async () => {
    setLearningState(buildLearningState({
      status: 'task_completion_pending',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 3,
      closureDecision: { canCompleteTask: true, reason: '已收束' },
      finalizedAt: '2026-07-19T00:00:00.000Z',
      error: 'transient'
    }))
    getTeachingSessionSpy.mockResolvedValue({
      id: 'teaching-1',
      status: 'active',
      teachingState: null
    } as unknown as TeachingSessionRecord)
    mockCompleteTask.mockResolvedValue({
      task: { id: 'task-1', status: 'completed', completedAt: '2026-07-19T00:00:02.000Z' }
    })

    const result = await coordinator.executeLearningStep('simulation-1')

    expect(result).toEqual(expect.objectContaining({ success: true, taskCompleted: true }))
    expect(mockCompleteTask).toHaveBeenCalledTimes(1)
    expect(mockCompleteTask.mock.calls[0][0]).not.toHaveProperty('sessionClosedBeforeCompletion')
  })

  it('legacy error runtime 会依据已完成且 task 匹配的 Teaching 会话恢复', async () => {
    learningPath = buildPath(task('task-1', '任务一'), task('task-2', '任务二'))
    setLearningState({
      ...buildLearningState({
        status: 'error',
        taskId: 'task-1',
        taskTitle: '任务一',
        teachingSessionId: 'teaching-1',
        closureDecision: { canCompleteTask: true, reason: 'legacy closure' },
        error: 'completeTask failed before checkpoint support'
      }),
      teachingSessionId: 'stale-top-level-teaching-session'
    })
    mockGetSessionDetail.mockResolvedValue({
      id: 'teaching-1',
      taskId: 'task-1',
      status: 'completed',
      endTime: new Date('2026-07-19T00:00:00.000Z'),
      revision: 4
    })
    // 同一事实（课堂已 completed）也要让结算侧知道：本次收尾不会再产出 lesson:completed
    getTeachingSessionSpy.mockResolvedValue({
      id: 'teaching-1',
      status: 'completed',
      teachingState: null
    } as unknown as TeachingSessionRecord)
    let runtimeWhenCompleteTaskStarted: TaskRuntimeFixture | undefined
    mockCompleteTask.mockImplementation(async () => {
      runtimeWhenCompleteTaskStarted = getLearningState().taskRuntime
      return {
        task: { id: 'task-1', status: 'completed', completedAt: '2026-07-19T00:00:02.000Z' }
      }
    })

    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    expect(result).toEqual(expect.objectContaining({
      success: true,
      taskCompleted: true,
      isPathCompleted: false
    }))
    expect(mockGetSessionDetail).toHaveBeenCalledWith('teaching-1', 'user-1')
    expect(runtimeWhenCompleteTaskStarted).toEqual(expect.objectContaining({
      status: 'task_completion_pending',
      taskId: 'task-1',
      teachingSessionId: 'teaching-1',
      teachingRevision: 4,
      finalizedAt: '2026-07-19T00:00:00.000Z',
      error: null
    }))
    expect(mockCompleteTask).toHaveBeenCalledTimes(1)
    // #204：从「已 completed 课堂」恢复的结算必须自己补刷投影（不会再产出 lesson:completed）
    expect(mockCompleteTask).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-1',
      sessionId: 'teaching-1',
      sessionClosedBeforeCompletion: true
    }))
    expect(mockExecuteSkill).not.toHaveBeenCalled()
    expect(mockProcessStudentMessage).not.toHaveBeenCalled()
    // 恢复路径同样收束授课会话（endSession→finalization 生成 wrapup）——2026-10-02 端到端实证
    expect(mockEndSession).toHaveBeenCalledWith('teaching-1', 'task-completed', 4)
    expect(learning.taskRuntime).toEqual(expect.objectContaining({
      status: 'active',
      taskId: 'task-2',
      teachingSessionId: 'teaching-2',
      error: null
    }))
    expect(learning.currentTaskId).toBe('task-2')
    expect(sessionRecord.currentTaskId).toBe('task-2')
    expect(mockStartSession).toHaveBeenCalledWith({ userId: 'user-1', taskId: 'task-2' })
  })

  it('教学上游重试耗尽（突发不可用）不终局化：Learn 保持可续跑、task 保留（I-1）', async () => {
    // 2026-09-23（四学段测试 I-1）：上游突发（超时/5xx/限流）把**单次调用**的重试预算耗尽，
    // 说明"这次上游没给到"，不是"这节课坏了"——不应打成终态 failed（否则要人工 restart-learning）。
    // 与"模型抖动暂停"同款：保持 running + 落 retryable 标记，下一次 advance 重新推进同一回合。
    mockProcessStudentMessage.mockRejectedValue(new Error('connection timeout'))
    // 重试退避是真实 sleep（8 次尝试共 2+4+6+8+10+12+14=56s），用假时钟快进避免测试超时
    jest.useFakeTimers()
    try {
      const pending = coordinator.executeLearningStep('simulation-1')
      await jest.advanceTimersByTimeAsync(80_000)
      const result = await pending
      const learning = getLearningState()

      expect(result).toEqual(expect.objectContaining({
        success: false,
        error: 'connection timeout'
      }))
      expect(mockProcessStudentMessage).toHaveBeenCalledTimes(8)
      // 关键回归（I-1）：上游突发 ≠ 终局失败
      expect(sessionRecord.status).not.toBe('failed')
      // 同一 task 保留（暂停路径刻意不改写教学状态，保留课堂 revision 供续跑）
      expect(learning.currentTaskId).toBe('task-1')
      expect(String(result.aiResponse)).toContain('暂停')
      // 暂停标记要能分诊（上游突发 vs 模型抖动），retryable=true 让 harness 重试同一天
      expect(JSON.parse(sessionRecord.stageResults).runtimeStats.lastError).toEqual(expect.objectContaining({
        code: 'LEARN_UPSTREAM_TRANSIENT_PAUSED',
        retryable: true
      }))
    } finally {
      jest.useRealTimers()
    }
  })

  it('真正的硬失败（非可重试业务错误）仍终局化：Learn 标 failed 供人工检查', async () => {
    // 与 I-1 的边界：不是所有失败都能靠"再跑一次"救——业务/契约类硬失败仍应终局，
    // 否则会变成无限重试、把真问题藏起来。
    mockProcessStudentMessage.mockRejectedValue(new Error('业务校验失败：缺少必填字段'))
    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    expect(result).toEqual(expect.objectContaining({
      success: false,
      error: '业务校验失败：缺少必填字段'
    }))
    expect(mockProcessStudentMessage).toHaveBeenCalledTimes(1)
    expect(sessionRecord.status).toBe('failed')
    expect(learning.taskRuntime).toEqual(expect.objectContaining({
      status: 'error',
      taskId: 'task-1'
    }))
  })

  it('上游被中止（caller_abort / canceled）不终局化：Learn 保持可续跑、task 保留', async () => {
    // 网关在 caller 取消/进程重启时抛 GatewayExecutionError('API request canceled', category=caller_abort)
    const aborted = Object.assign(new Error('API request canceled'), { code: 'CALLER_ABORTED', category: 'caller_abort' })
    mockProcessStudentMessage.mockRejectedValue(aborted)
    jest.useFakeTimers()
    try {
      const pending = coordinator.executeLearningStep('simulation-1')
      await jest.advanceTimersByTimeAsync(80_000)
      const result = await pending
      const learning = getLearningState()

      expect(result).toEqual(expect.objectContaining({
        success: false,
        error: 'API request canceled'
      }))
      // 关键回归（跑数观察 #3）：中止 ≠ 终局失败——不写成 failed（否则需人工 restart-learning）
      expect(sessionRecord.status).not.toBe('failed')
      // 当前 task 保留、且不置 error 态（可续跑）
      expect(learning.taskRuntime.taskId).toBe('task-1')
      expect(learning.taskRuntime.status).not.toBe('error')
    } finally {
      jest.useRealTimers()
    }
  })

  it('同一 task 达到课时上限后自动跳过本课（timebox-skip）推进下一课，不再卡住', async () => {
    setLearningState(buildLearningState({
      status: 'active',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      turns: 40
    }))
    // 课堂仍在进行：不触发“已完成课堂”的 legacy 恢复分支，让预算检查生效
    mockGetSessionDetail.mockResolvedValue({
      id: 'teaching-1',
      taskId: 'task-1',
      status: 'active',
      revision: 1
    })

    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    // 用户诉求（2026-08-30）：回合上限超了还没结束 → 标记本课完成，自动跳下一课，不让进度卡死
    expect(result).toEqual(expect.objectContaining({
      success: true,
      taskCompleted: true
    }))
    expect(result.error).toBeUndefined()
    // 跳课走完成链路：completeTask 结算当前课（不再调用教学 LLM 推进本课）
    expect(mockExecuteSkill).not.toHaveBeenCalled()
    expect(mockProcessStudentMessage).not.toHaveBeenCalled()
    expect(mockCompleteTask).toHaveBeenCalled()
    // 单 task 的 mock 路径：跳课后整条 Path 完成 → 会话 completed（真实多课场景推进下一课保持 running）
    expect(sessionRecord.status).toBe('completed')
    expect(learning.taskRuntime).toEqual(expect.objectContaining({
      taskId: 'task-1'
    }))
    expect(learning.taskRuntime.status).not.toBe('error')
  })

  it('驾驶舱调高回合上限（simulationConfig.turnCapPerLesson=60）后课时闸门同步放宽，turns=41 不误标失败', async () => {
    sessionRecord.stageResults = JSON.stringify({
      simulationConfig: { turnCapPerLesson: 60 },
      teaching: buildLearningState({
        status: 'active',
        taskId: 'task-1',
        taskTitle: '任务一',
        teachingSessionId: 'teaching-1',
        turns: 41
      })
    })
    // 课堂仍在进行：不触发“已完成课堂”的 legacy 恢复分支
    mockGetSessionDetail.mockResolvedValue({
      id: 'teaching-1',
      taskId: 'task-1',
      status: 'active',
      revision: 1
    })

    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    // 旧硬编码闸门 40 会在 turns=41 触发 turn_budget_exhausted 并把会话标 failed；
    // 修正后闸门 = max(默认 40, 生效回合上限 60)，41 < 60 正常推进
    expect(result.success).toBe(true)
    expect(result.error).toBeUndefined()
    // mock 的教学回合直接收束（isCompletion + 单 task）→ 正常完成；关键是不落入 failed 终态
    expect(sessionRecord.status).not.toBe('failed')
    expect(learning.taskRuntime.status).not.toBe('error')
  })

  it('回合上限调高后（turnBudget=60）闸门放宽：turns=40 可继续自动推进', async () => {
    sessionRecord.stageResults = JSON.stringify({
      teaching: buildLearningState({
        status: 'active',
        taskId: 'task-1',
        taskTitle: '任务一',
        teachingSessionId: 'teaching-1',
        turns: 40
      })
    })
    mockGetSessionDetail.mockResolvedValue({
      id: 'teaching-1',
      taskId: 'task-1',
      status: 'active',
      revision: 1
    })

    // 旧行为：默认闸门 40 → 第一步就 turn_budget_exhausted；新行为：授权 60 → 闸门 60，正常推进
    const result = await coordinator.executeLearningStep('simulation-1', { turnBudget: 60 })

    expect(result.success).toBe(true)
    expect(sessionRecord.status).not.toBe('failed')
  })

  it('课时已达闸门时 executeAutoLearning 放行并由 timebox-skip 跳课，不再返回失败', async () => {
    sessionRecord.stageResults = JSON.stringify({
      teaching: buildLearningState({
        status: 'active',
        taskId: 'task-1',
        taskTitle: '任务一',
        teachingSessionId: 'teaching-1',
        turns: 40
      })
    })
    // 课堂仍在进行：不触发「已完成课堂」的 legacy 恢复分支，让预算检查生效
    mockGetSessionDetail.mockResolvedValue({
      id: 'teaching-1',
      taskId: 'task-1',
      status: 'active',
      revision: 1
    })

    // 新语义（2026-08-30）：外层不再预检失败，放行首次步骤让 executeLearningStep 触发
    // timebox-skip（endSession + completeTask + 推进下一课），避免与外层循环上限互锁
    // 导致「到了闸门却永远跳不了课」。
    const result = await coordinator.executeAutoLearning('simulation-1', { maxTurns: 40 })

    expect(result).toEqual(expect.objectContaining({
      success: true,
      completedMilestones: 1
    }))
    expect(result.error).toBeUndefined()
    // 跳课走完成链路：completeTask 结算当前课，不再调用教学 LLM 推进本课
    expect(mockCompleteTask).toHaveBeenCalled()
    expect(mockProcessStudentMessage).not.toHaveBeenCalled()
    // 会话不标失败：进度保留（真实多课场景推进下一课保持 running）
    expect(sessionRecord.status).not.toBe('failed')
  })

  it('F5：入口命中 manualStop 的悬挂会话就地终态化——不再永久停留在 running', async () => {
    // 复现：requestStopLearning deferred 承诺「循环退出时收口」未兑现，会话带着 manualStop 停在 running，
    // 之后每次 executeAutoLearning 入口只返回「已停止」不再有人写终态 → 永久悬挂。
    // 旧实现：status 保持 running；新实现：入口检查补终态化（abandoned）。
    setLearningState({ ...buildLearningState(), manualStop: true, stoppedReason: 'admin-emergency-stop' })

    const stepSpy = jest.fn()
    ;(coordinator as unknown as CoordinatorTestDouble).executeLearningStep = stepSpy

    const result = await coordinator.executeAutoLearning('simulation-1', { maxTurns: 40 })

    expect(result.success).toBe(false)
    expect(result.error).toContain('学习已停止')
    expect(sessionRecord.status).toBe('abandoned')
    // 已终态化：不再进入学习步骤
    expect(stepSpy).not.toHaveBeenCalled()
  })

  it('F5：停止落在最后一次迭代内——回合耗尽出口也要收口（旧实现返回 auto_turn_cap_exhausted 且悬挂）', async () => {
    const maxTurns = 1
    const loopLimit = resolveLearnTurnBudget(JSON.parse(sessionRecord.stageResults), maxTurns) + 1

    let stepCalls = 0
    ;(coordinator as unknown as CoordinatorTestDouble).executeLearningStep = jest.fn(async () => {
      stepCalls += 1
      if (stepCalls === loopLimit) {
        // 最后一次迭代的步骤执行期间，管理员点了「停止学习」（旁路写标志）——
        // 之后循环不再有下一轮循环顶检查，只能靠出口收口
        const parsed = JSON.parse(sessionRecord.stageResults)
        parsed.teaching.manualStop = true
        parsed.teaching.stoppedReason = 'admin-emergency-stop'
        sessionRecord.stageResults = JSON.stringify(parsed)
      }
      return { success: true } // 未完成/未收束：循环继续
    })

    const result = await coordinator.executeAutoLearning('simulation-1', { maxTurns })

    expect(result.success).toBe(false)
    expect(result.error).toContain('学习已停止')
    expect(result.error).not.toContain('auto_turn_cap_exhausted')
    expect(sessionRecord.status).toBe('abandoned')
    expect(stepCalls).toBe(loopLimit)
  }, 20000)

  it('任务已完成但指针为空、下一阶段已有任务 → 直接开下一课，不再空转（2026-12-01 回归）', async () => {
    // 旧版「阶段边界提前判完成」留下的状态：taskRuntime.status=completed、currentTaskId=null，
    // 而下一阶段任务已生成。旧实现返回 taskCompleted=true 但不开课，autopilot 每 1.5s 空转一轮
    // （实证：2 分钟推进 89 步、零课堂）。修复后必须自己开下一课。
    learningPath = {
      id: 'path-1',
      milestones: [
        { id: 'milestone-1', stageNumber: 1, title: '里程碑一', status: 'completed', subtasks: [task('task-1', '任务一', 'completed')] },
        { id: 'milestone-2', stageNumber: 2, title: '里程碑二', status: 'active', subtasks: [task('task-2', '任务二', 'todo')] }
      ]
    }
    setLearningState({
      ...buildLearningState({
        status: 'completed',
        taskId: 'task-1',
        taskTitle: '任务一',
        teachingSessionId: 'teaching-1',
        teachingRevision: 3
      }),
      currentTaskId: null,
      currentTaskTitle: null
    })
    sessionRecord.currentTaskId = null
    mockStartSession.mockResolvedValue({ sessionId: 'teaching-2', revision: 1, welcomeMessage: '任务二课堂已启动' })

    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    expect(result).toEqual(expect.objectContaining({
      success: true,
      isPathCompleted: false,
      taskCompleted: false,
      currentTaskStopped: false
    }))
    expect(mockStartSession).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task-2' }))
    expect(learning.currentTaskId).toBe('task-2')
    expect(sessionRecord.currentTaskId).toBe('task-2')
  })

  it('阶段边界：下一阶段只有骨架、任务未生成 → 不判路径完成、不写 completed（2026-12-01 回归）', async () => {
    // 渐进式阶段设计：stage N 结算时 stage N+1 任务还在后台生成（milestone 已建、subtasks 为空）。
    // 旧实现只看已落库 subtask → isPathCompleted=true，会话被提前写成 completed，后续任务无人推进。
    learningPath = {
      id: 'path-1',
      milestones: [
        { id: 'milestone-1', stageNumber: 1, title: '里程碑一', status: 'completed', subtasks: [task('task-1', '任务一', 'completed')] },
        { id: 'milestone-2', stageNumber: 2, title: '里程碑二', status: 'active', subtasks: [] }
      ]
    }
    setLearningState(buildLearningState({
      status: 'task_completion_pending',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 3,
      closureDecision: { canCompleteTask: true, reason: '已收束' },
      finalizedAt: '2026-12-01T00:00:00.000Z',
      error: null,
      updatedAt: '2026-12-01T00:00:01.000Z'
    }))
    mockCompleteTask.mockResolvedValue({
      task: { id: 'task-1', status: 'completed', completedAt: '2026-12-01T00:00:02.000Z' }
    })

    const result = await coordinator.executeLearningStep('simulation-1')

    expect(result).toEqual(expect.objectContaining({
      success: true,
      isPathCompleted: false,
      taskCompleted: true
    }))
    expect(sessionRecord.status).toBe('running')
    expect(mockVirtualSessionUpdate.mock.calls.some(([input]) => input.data.status === 'completed')).toBe(false)
    expect(mockVirtualSessionUpdate.mock.calls.some(([input]) => input.data.completedAt instanceof Date)).toBe(false)
    // 任务本身仍要结算（进度不丢），只是不判整条路径完成
    expect(mockCompleteTask).toHaveBeenCalledTimes(1)
  })

  /* 2026-12-10 跑课实证（线代案例 47d98576）：结算把 currentMilestone 写成里程碑总数（越界），
     后台设计好的下一阶段任务落地后，下一次 learning step 命中 !currentMilestone 分支，
     旧实现直接 finalize → 会话在只学完 1/3 里程碑时被写成 completed，ms2 的 4 个任务再无人推进。
     指针越界 ≠ 路径走完：有待办任务就必须恢复开课。 */
  it('指针越界但下一阶段已有任务 → 恢复开课，不判路径完成（2026-12-10 实证）', async () => {
    learningPath = {
      id: 'path-1',
      milestones: [
        { id: 'milestone-1', stageNumber: 1, title: '里程碑一', status: 'completed', subtasks: [task('task-1', '任务一', 'completed')] },
        { id: 'milestone-2', stageNumber: 2, title: '里程碑二', status: 'active', subtasks: [task('task-2', '任务二', 'todo'), task('task-3', '任务三', 'todo')] }
      ]
    }
    setLearningState({
      ...buildLearningState({ status: 'idle', taskId: 'task-1', taskTitle: '任务一' }),
      currentMilestone: 2, // 结算时写入的越界指针（= milestones.length）
      currentMilestoneTitle: null,
      currentTaskIdx: 0,
      currentTaskId: null,
      currentTaskTitle: null,
      totalMilestones: 2
    })
    sessionRecord.currentTaskId = null
    mockStartSession.mockResolvedValue({ sessionId: 'teaching-2', revision: 1, welcomeMessage: '任务二课堂已启动' })

    const result = await coordinator.executeLearningStep('simulation-1')

    expect(result).toEqual(expect.objectContaining({
      success: true,
      isPathCompleted: false,
      taskCompleted: false,
      currentTaskStopped: false
    }))
    expect(mockStartSession).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task-2' }))
    expect(sessionRecord.status).toBe('running')
    expect(mockVirtualSessionUpdate.mock.calls.some(([input]) => input.data.status === 'completed')).toBe(false)
  })

  it('全部阶段任务完成 → 正常判完成并写 completedAt（终态时间与状态同写）', async () => {
    learningPath = {
      id: 'path-1',
      milestones: [
        { id: 'milestone-1', stageNumber: 1, title: '里程碑一', status: 'completed', subtasks: [task('task-1', '任务一', 'completed')] },
        { id: 'milestone-2', stageNumber: 2, title: '里程碑二', status: 'completed', subtasks: [task('task-2', '任务二', 'completed')] }
      ]
    }
    setLearningState(buildLearningState({
      status: 'task_completion_pending',
      taskId: 'task-1',
      taskTitle: '任务一',
      teachingSessionId: 'teaching-1',
      teachingRevision: 3,
      closureDecision: { canCompleteTask: true, reason: '已收束' },
      finalizedAt: '2026-12-01T00:00:00.000Z',
      error: null,
      updatedAt: '2026-12-01T00:00:01.000Z'
    }))
    mockCompleteTask.mockResolvedValue({
      task: { id: 'task-1', status: 'completed', completedAt: '2026-12-01T00:00:02.000Z' }
    })

    const result = await coordinator.executeLearningStep('simulation-1')

    expect(result).toEqual(expect.objectContaining({
      success: true,
      isPathCompleted: true,
      taskCompleted: true
    }))
    expect(sessionRecord.status).toBe('completed')
    const completionWrite = mockVirtualSessionUpdate.mock.calls.find(([input]) => input.data.status === 'completed')
    expect(completionWrite?.[0].data.completedAt).toBeInstanceOf(Date)
  })
})

/**
 * 卡死收课 × 课堂契约门（2026-11-19 真课实测）：卡死分支只 endSession、taskRuntime 仍带着
 * 已 completed 的 teachingSessionId，下一次调用会命中「会话已 completed → 补结算」恢复分支，
 * 把 lessonReport.met=false 的任务直接标完成。契约未达成时必须停课不结算。
 */
describe('卡死收课遇契约未达成：停课不结算（不回落到补结算）', () => {
  let sessionRecord: SimulationSessionRecord
  let learningPath: LearningPathFixture
  let coordinator: SimulationOrchestrator

  const stuckRuntime = (extra: Record<string, unknown> = {}) => ({
    status: 'active',
    taskId: 'task-1',
    taskTitle: '任务一',
    teachingSessionId: 'teaching-1',
    teachingRevision: 1,
    turns: 11,
    learnerDoneStreak: 0,
    ...extra,
  })

  const contractSession = {
    id: 'teaching-1',
    status: 'active',
    revision: 5,
    teachingState: {
      sessionArtifacts: {
        lessonContract: { coreKcs: [{ name: '写出可核对判断' }] },
        lessonReport: { met: false, reasons: ['还没有独立作答', '还要 1 次独立作答（提示和支线不算，当前 0/1）'] },
      },
    },
  }

  beforeEach(() => {
    jest.clearAllMocks()
    coordinator = new SimulationOrchestrator()
    learningPath = {
      id: 'path-1',
      milestones: [{
        id: 'milestone-1',
        stageNumber: 1,
        title: '里程碑一',
        subtasks: [{ id: 'task-1', title: '任务一', status: 'active', estimatedMinutes: 20, order: 1 }],
      }],
    }
    sessionRecord = {
      id: 'simulation-1',
      userId: 'user-1',
      status: 'running',
      currentStage: 'teaching',
      learningPathId: 'path-1',
      currentTaskId: 'task-1',
      stageResults: JSON.stringify({
        teaching: {
          success: true,
          teachingSessionId: 'teaching-1',
          teachingRevision: 1,
          currentMilestone: 0,
          currentMilestoneTitle: '里程碑一',
          currentTaskIdx: 0,
          currentTaskId: 'task-1',
          currentTaskTitle: '任务一',
          totalMilestones: 1,
          conversationHistory: [],
          closureTrace: Array.from({ length: 5 }, (_, i) => ({
            turn: i + 7,
            teacherReady: false,
            judgeFalse: true,
            mastery: 0.4,
          })),
          taskRuntime: stuckRuntime(),
        },
      }),
      logs: '[]',
      virtual_learner_profiles: {
        id: 'profile-1',
        userId: 'user-1',
        profile: '{}',
        learningGoal: '完成任务',
        knowledgeLevel: 'beginner',
        knownConcepts: '[]',
        struggleConcepts: '[]',
        personalityTraits: '{}',
      },
    }
    mockVirtualSessionFindUnique.mockImplementation(async () => sessionRecord)
    mockVirtualSessionUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) sessionRecord[key] = value
      }
      return sessionRecord
    })
    mockLearningPathFindUnique.mockImplementation(async () => learningPath)
    // 学员没学会、教师也不给收束 → 连续无进展，进入卡死判定
    mockExecuteSkill.mockResolvedValue({
      reply: '我还是没太明白这一句该怎么写。',
      learnerState: { conceptualMastery: 0.4 },
      epistemicGrounding: {
        sampledCorrectness: false,
        masteryProb: 0.4,
        blockedConcept: '写出可核对判断',
        reason: '仍未写出可核对判断',
      },
      learnerFeedback: {
        selfReportedTaskDone: false,
        wantsMoreHelp: true,
        stopAsking: false,
        remainingBlockers: ['不会写可核对判断'],
      },
    })
    mockProcessStudentMessage.mockResolvedValue({
      revision: 2,
      aiResponse: '那我们再看这个例子。',
      isCompletion: false,
      autoEnded: false,
      analysis: {},
      knowledgePoints: [],
      strategies: [],
    })
    mockEndSession.mockResolvedValue({ status: 'completed', revision: 6 })
    getTeachingSessionSpy.mockResolvedValue(contractSession as unknown as TeachingSessionRecord)
    mockStartSession.mockResolvedValue({ sessionId: 'teaching-2', revision: 1, welcomeMessage: '重新开课' })
    recordLedgerSpy.mockResolvedValue('completed')
  })

  const getLearningState = () => JSON.parse(sessionRecord.stageResults).teaching

  it('卡死 + 契约未达成 → endSession(contract-not-met)，task 不完成、绑定清空', async () => {
    mockCompleteTask.mockClear()
    const result = await coordinator.executeLearningStep('simulation-1')
    const learning = getLearningState()

    expect(result).toEqual(expect.objectContaining({
      success: true,
      taskCompleted: false,
      currentTaskStopped: true,
    }))
    expect(result.error).toContain('LESSON_CONTRACT_NOT_MET')
    expect(mockEndSession).toHaveBeenCalledWith('teaching-1', 'contract-not-met', 5)
    expect(mockCompleteTask).not.toHaveBeenCalled()
    expect(learning.teachingSessionId).toBeNull()
    expect(learning.taskRuntime).toEqual(expect.objectContaining({
      status: 'contract-blocked',
      taskId: 'task-1',
      teachingSessionId: null,
      turns: 0,
      completionSource: 'contract-not-met',
    }))
  })

  it('停课后下一次进入同一 task：重开课堂而不是补结算', async () => {
    // 第一步：卡死 + 契约未达成 → contract-blocked
    await coordinator.executeLearningStep('simulation-1')
    mockCompleteTask.mockClear()
    mockEndSession.mockClear()

    // 第二步：下一次「开始学习」仍在同一 task（task 未完成）→ 重开课堂，而不是补结算
    const result = await coordinator.startLearningPhase('simulation-1', { taskId: 'task-1' })
    expect(mockCompleteTask).not.toHaveBeenCalled()
    expect(mockStartSession).toHaveBeenCalledWith({ userId: 'user-1', taskId: 'task-1' })
    expect(result).toEqual(expect.objectContaining({ success: true }))
  })
})
