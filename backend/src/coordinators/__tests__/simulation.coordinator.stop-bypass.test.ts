/**
 * requestStopLearning（旁路紧急停止）测试：
 * ① 租约空闲 → 标志写入 + 就地终态化（status=failed）
 * ② 租约被活跃循环持有（P2002）→ 返回 deferred，标志已写、状态保持 running，由循环退出时终态化
 * ③ 会话已是终态 → alreadyStopped，零写入
 */
const mockLeaseUpdateMany = jest.fn()
const mockLeaseCreate = jest.fn()
const mockLeaseDeleteMany = jest.fn()
const mockVirtualSessionFindUnique = jest.fn()
const mockVirtualSessionUpdate = jest.fn()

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
    virtual_experiment_leases: {
      updateMany: mockLeaseUpdateMany,
      create: mockLeaseCreate,
      deleteMany: mockLeaseDeleteMany
    },
    virtual_sessions: {
      findUnique: mockVirtualSessionFindUnique,
      update: mockVirtualSessionUpdate
    }
  }
}))
jest.mock('../../services/learning/goal-conversation.service', () => ({ __esModule: true, default: {} }))
jest.mock('../../services/learning/learning.service', () => ({ __esModule: true, default: {} }))
jest.mock('../path.coordinator', () => ({ __esModule: true, default: {} }))
jest.mock('../../services/ai-teaching/AITeachingCoordinator', () => ({
  __esModule: true,
  default: { resetSession: jest.fn(async () => ({})) }
}))
jest.mock('../../services/agents/agent-config.service', () => ({ getSimulationAgentConfig: jest.fn() }))
jest.mock('../../skills', () => ({
  executeSkill: jest.fn(),
  virtualLearnerGoalDialogueSimulatorDefinition: {},
  virtualLearnerPathEvaluatorDefinition: {},
  virtualLearnerLearnTurnSimulatorDefinition: {}
}))
jest.mock('../../skills/virtual-learner-shared', () => ({
  normalizeFrictionBudget: (value: string) => value || 'normal'
}))
jest.mock('../../skills/teaching-wrapup', () => ({ sessionWrapupAgent: { generate: jest.fn() } }))
jest.mock('../../services/learning/goal-path-visible-summary', () => ({
  buildGoalPathVisibleSummary: jest.fn()
}))
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}))

import { SimulationOrchestrator } from '../../modules/virtual-lab/coordinators/simulation.coordinator'

interface SessionRecord {
  [key: string]: unknown
  id: string
  userId: string
  status: string
  currentStage: string
  stageResults: string
  logs: string
  currentTaskId: string | null
  virtual_learner_profiles: { id: string; profile: string }
}

describe('SimulationOrchestrator requestStopLearning（旁路紧急停止）', () => {
  let sessionRecord: SessionRecord
  let coordinator: SimulationOrchestrator

  const buildSession = (overrides: Partial<SessionRecord> = {}): SessionRecord => ({
    id: 'simulation-1',
    userId: 'user-1',
    status: 'running',
    currentStage: 'teaching',
    stageResults: JSON.stringify({ teaching: { teachingSessionId: null, taskRuntime: { status: 'active' } } }),
    logs: '[]',
    currentTaskId: 'task-1',
    virtual_learner_profiles: { id: 'profile-1', profile: '{}' },
    ...overrides
  })

  beforeEach(() => {
    jest.clearAllMocks()
    coordinator = new SimulationOrchestrator()
    sessionRecord = buildSession()

    // 无过期租约可接管
    mockLeaseUpdateMany.mockResolvedValue({ count: 0 })
    mockLeaseDeleteMany.mockResolvedValue({ count: 1 })
    mockVirtualSessionFindUnique.mockImplementation(async () => sessionRecord)
    mockVirtualSessionUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) sessionRecord[key] = value
      }
      return sessionRecord
    })
  })

  it('租约空闲：写入 manualStop 标志并就地终态化（status=abandoned）', async () => {
    mockLeaseCreate.mockResolvedValue({})

    const result = await coordinator.requestStopLearning('simulation-1', 'admin-emergency-stop')

    expect(result).toEqual({ success: true })
    // 标志已落库
    const teaching = JSON.parse(sessionRecord.stageResults).teaching
    expect(teaching.manualStop).toBe(true)
    expect(teaching.stoppedReason).toBe('admin-emergency-stop')
    // 状态已终态化：人为终止记 abandoned，不计入系统失败率（拍板 2026-08-21）
    expect(sessionRecord.status).toBe('abandoned')
    // 租约已释放
    expect(mockLeaseDeleteMany).toHaveBeenCalledWith({ where: { sessionId: 'simulation-1', ownerId: expect.stringContaining('stop_') } })
  })

  it('租约被活跃循环持有：返回 deferred，标志已写但状态保持 running（由循环退出时终态化）', async () => {
    mockLeaseCreate.mockRejectedValue(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }))

    const result = await coordinator.requestStopLearning('simulation-1', 'admin-emergency-stop')

    expect(result).toEqual({ success: true, deferred: true })
    const teaching = JSON.parse(sessionRecord.stageResults).teaching
    expect(teaching.manualStop).toBe(true)
    expect(sessionRecord.status).toBe('running')
  })

  it('会话已是终态：alreadyStopped，零写入', async () => {
    sessionRecord = buildSession({ status: 'completed' })

    const result = await coordinator.requestStopLearning('simulation-1')

    expect(result).toEqual({ success: true, alreadyStopped: true })
    expect(mockLeaseCreate).not.toHaveBeenCalled()
    expect(mockVirtualSessionUpdate).not.toHaveBeenCalled()
  })

  it('重复停止：manualStop 已为 true 时跳过标志写入，仍尝试终态化', async () => {
    sessionRecord = buildSession({
      stageResults: JSON.stringify({ teaching: { manualStop: true, stoppedReason: 'admin-emergency-stop' } })
    })
    mockLeaseCreate.mockResolvedValue({})

    const result = await coordinator.requestStopLearning('simulation-1')

    expect(result).toEqual({ success: true })
    expect(sessionRecord.status).toBe('abandoned')
  })

  /* 回归（2026-10-22 走查）：终止写死 currentStage='teaching'，在 goal 阶段被终止的会话
     会自称进过课堂——阶段推进把未发生的 Path 标成已完成、deriveRunProgress 判 learnStarted、
     goalReadiness 被抬到 0.86。终止只能改状态，不能改阶段。 */
  it('在 goal 阶段终止：currentStage 保持 goal，不被改写成 teaching', async () => {
    sessionRecord = buildSession({
      currentStage: 'goal',
      currentTaskId: null,
      stageResults: JSON.stringify({ goal: { conversationId: 'gc_1' } })
    })
    mockLeaseCreate.mockResolvedValue({})

    const result = await coordinator.requestStopLearning('simulation-1', 'admin-emergency-stop')

    expect(result).toEqual({ success: true })
    expect(sessionRecord.status).toBe('abandoned')
    expect(sessionRecord.currentStage).toBe('goal')
  })
})
