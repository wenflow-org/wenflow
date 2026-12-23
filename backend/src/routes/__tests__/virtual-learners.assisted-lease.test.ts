const mockRunLeasedExclusive = jest.fn()
const mockExecuteLearningStep = jest.fn()
const mockExecuteAutoLearning = jest.fn()
const mockExecuteFullSession = jest.fn()
const mockVirtualSessionFindUnique = jest.fn()
const mockVirtualSessionCount = jest.fn()
const mockVirtualSessionFindMany = jest.fn()
const mockVirtualSessionDeleteMany = jest.fn()
const mockVirtualProfileFindUnique = jest.fn()
const mockVirtualProfileDelete = jest.fn()
const mockUserDelete = jest.fn()
const mockUserFindUnique = jest.fn()
const mockGoalConversationDeleteMany = jest.fn()
const mockLearningPathFindFirst = jest.fn()
const mockLearningPathDeleteMany = jest.fn()
const mockSubtaskFindMany = jest.fn()
const mockTeachingSessionFindMany = jest.fn()
const mockTeachingSessionDeleteMany = jest.fn()
const mockVirtualSessionDelete = jest.fn()
const mockAssertPathMutationSafe = jest.fn()
const mockTransaction = jest.fn()
const mockBlackboxRunLeasedExclusive = jest.fn()
const mockAdminAuditLogCreate = jest.fn()
const mockLearnerEvidenceDeleteMany = jest.fn()
const mockLearnerProjectionDeleteMany = jest.fn()
const mockMemoryTraceDeleteMany = jest.fn()
const mockQuickLearnRunDeleteMany = jest.fn()
const mockGoalSchedulingDeleteMany = jest.fn()
const mockDomainEventDeleteMany = jest.fn()
const mockAgentCallLogDeleteMany = jest.fn()
const mockPromptCallLogDeleteMany = jest.fn()
const mockLlmAttemptDeleteMany = jest.fn()
const mockLearningGoalDeleteMany = jest.fn()
const mockLearningMetricDeleteMany = jest.fn()
const mockAchievementDeleteMany = jest.fn()
const mockContentFeedbackDeleteMany = jest.fn()
const mockProjectionGrantDeleteMany = jest.fn()

const mockSimulationCoordinator = {
  runLeasedExclusive: mockRunLeasedExclusive,
  executeLearningStep: mockExecuteLearningStep,
  executeAutoLearning: mockExecuteAutoLearning,
  executeFullSession: mockExecuteFullSession,
  restartLearningPhase: jest.fn(),
  startLearningPhase: jest.fn()
}

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_sessions: {
      findUnique: mockVirtualSessionFindUnique,
      count: mockVirtualSessionCount,
      findMany: mockVirtualSessionFindMany,
      delete: mockVirtualSessionDelete,
      deleteMany: mockVirtualSessionDeleteMany
    },
    virtual_learner_profiles: { findUnique: mockVirtualProfileFindUnique, delete: mockVirtualProfileDelete },
    users: { delete: mockUserDelete, findUnique: mockUserFindUnique },
    goal_conversations: { deleteMany: mockGoalConversationDeleteMany },
    learning_paths: {
      findFirst: mockLearningPathFindFirst,
      deleteMany: mockLearningPathDeleteMany
    },
    subtasks: { findMany: mockSubtaskFindMany },
    teaching_sessions: { findMany: mockTeachingSessionFindMany, deleteMany: mockTeachingSessionDeleteMany },
    learner_evidence: { deleteMany: mockLearnerEvidenceDeleteMany },
    learner_projections: { deleteMany: mockLearnerProjectionDeleteMany },
    memory_traces: { deleteMany: mockMemoryTraceDeleteMany },
    virtual_quick_learn_runs: { deleteMany: mockQuickLearnRunDeleteMany },
    goal_scheduling_ledger: { deleteMany: mockGoalSchedulingDeleteMany },
    domain_event_outbox: { deleteMany: mockDomainEventDeleteMany },
    agent_call_logs: { deleteMany: mockAgentCallLogDeleteMany },
    prompt_call_logs: { deleteMany: mockPromptCallLogDeleteMany },
    llm_execution_attempts: { deleteMany: mockLlmAttemptDeleteMany },
    learning_goals: { deleteMany: mockLearningGoalDeleteMany },
    learning_metrics: { deleteMany: mockLearningMetricDeleteMany },
    achievements: { deleteMany: mockAchievementDeleteMany },
    content_feedback: { deleteMany: mockContentFeedbackDeleteMany },
    projection_access_grants: { deleteMany: mockProjectionGrantDeleteMany },
    // 删除覆盖补漏（2d205f9b）：两表也纳入级联，mock 需提供对应委托
    prediction_records: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    misconception_ledger: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    // C-02 补漏：无 users 外键的用户级表纳入清理，mock 需提供对应委托
    learning_pmc_checkpoints: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    concept_edges: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    concept_aliases: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    concepts: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    user_sessions: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    login_attempts: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    admin_audit_logs: { create: mockAdminAuditLogCreate },
    $transaction: mockTransaction
  }
}))
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}))
jest.mock('../../modules/virtual-lab/coordinators/simulation.coordinator', () => ({
  __esModule: true,
  default: mockSimulationCoordinator
}))
jest.mock('../../gateway', () => ({ getGateway: jest.fn(() => ({})) }))
jest.mock('../../skills/simulation-persona-designer', () => ({ virtualLearnerPersonaDesignerDefinition: {} }))
jest.mock('../../skills/simulation-scenario-designer', () => ({ virtualLearnerScenarioDesignerDefinition: {} }))
jest.mock('../../skills', () => ({ executeSkill: jest.fn() }))
jest.mock('../../services/learning/learning.service', () => ({ __esModule: true, default: {} }))
jest.mock('../../services/learning/path-mutation-safety', () => ({
  assertPathMutationSafe: mockAssertPathMutationSafe
}))
jest.mock('../../services/ai-teaching/TeachingSessionRepository', () => ({ teachingSessionRepository: {} }))
jest.mock('../../utils/projection-token', () => ({
  signProjectionToken: jest.fn(),
  verifyProjectionToken: jest.fn()
}))
jest.mock('../../modules/virtual-lab/blackbox-runner', () => ({
  __esModule: true,
  default: {
    runLeasedExclusive: mockBlackboxRunLeasedExclusive
  }
}))
// 模拟钟包装只读设置（会话级 clock 缺省回落到 settings.dateSimulation）→ 测试注入默认值，免触真 system.db
jest.mock('../../modules/virtual-lab/services/virtual-lab-settings.service', () => {
  const actual = jest.requireActual('../../modules/virtual-lab/services/virtual-lab-settings.service')
  return { ...actual, getVirtualLabSettings: jest.fn() }
})

import router from '../../modules/virtual-lab/routes/virtual-learners'
import { getSimulatedAsOf } from '../../modules/virtual-lab/services/simulation-clock-context'
import * as virtualLabSettings from '../../modules/virtual-lab/services/virtual-lab-settings.service'
import { toErrorPayload } from '../../core/app-error'

interface RouterLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean>
    stack: Array<{ handle: (...args: unknown[]) => unknown }>
  }
}

interface MockResponse {
  statusCode?: number
  status: jest.Mock
  json: jest.Mock
  next: (err?: unknown) => void
}

function getPostHandler(path: string) {
  const layer = (router as unknown as { stack: RouterLayer[] }).stack.find((item) => item.route?.path === path && item.route?.methods?.post)
  if (!layer?.route) throw new Error(`Route not found: ${path}`)
  const handle = layer.route.stack[layer.route.stack.length - 1].handle
  return (req: unknown, res: { next: (err?: unknown) => void }) => handle(req, res, res.next)
}

function getDeleteHandler(path: string) {
  const layer = (router as unknown as { stack: RouterLayer[] }).stack.find((item) => item.route?.path === path && item.route?.methods?.delete)
  if (!layer?.route) throw new Error(`Route not found: ${path}`)
  const handle = layer.route.stack[layer.route.stack.length - 1].handle
  return (req: unknown, res: { next: (err?: unknown) => void }) => handle(req, res, res.next)
}

function createResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn(), next: () => undefined }
  res.status.mockReturnValue(res)
  res.json.mockReturnValue(res)
  res.next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false)
      res.status(payload.status).json(payload.body)
    }
  }
  return res
}

describe('assisted virtual learner route leases', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(virtualLabSettings.getVirtualLabSettings).mockResolvedValue({
      ...virtualLabSettings.DEFAULT_VIRTUAL_LAB_SETTINGS,
      dateSimulation: {
        ...virtualLabSettings.DEFAULT_VIRTUAL_LAB_SETTINGS.dateSimulation,
        enabled: false // 时钟来源：会话级 clock 显式覆盖；缺省关（对齐现网）
      }
    })
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      stageResults: '{}'
    })
    mockRunLeasedExclusive.mockImplementation(
      async (_sessionId: string, work: (assertLeaseOwned: () => void) => Promise<unknown>) => work(jest.fn())
    )
    mockExecuteLearningStep.mockResolvedValue({ success: true })
    mockExecuteAutoLearning.mockResolvedValue({ success: true, totalSteps: 1 })
    mockExecuteFullSession.mockResolvedValue({ success: true })
    mockVirtualSessionCount.mockResolvedValue(0)
    mockVirtualSessionFindMany.mockResolvedValue([
      { id: 'session-1' },
      { id: 'session-2' }
    ])
    mockVirtualProfileFindUnique.mockResolvedValue({
      id: 'profile-1',
      userId: 'user-1',
      users: { id: 'user-1', isVirtualLearner: true, name: 'virtual_a', email: 'virtual_a@test.local' }
    })
    mockVirtualProfileDelete.mockResolvedValue({ id: 'profile-1' })
    mockUserDelete.mockResolvedValue({ id: 'user-1' })
    mockUserFindUnique.mockResolvedValue({ id: 'user-1', isVirtualLearner: true })
    mockGoalConversationDeleteMany.mockResolvedValue({ count: 1 })
    mockLearningPathFindFirst.mockResolvedValue({ id: 'path-1' })
    mockLearningPathDeleteMany.mockResolvedValue({ count: 1 })
    mockSubtaskFindMany.mockResolvedValue([])
    mockTeachingSessionFindMany.mockResolvedValue([])
    mockTeachingSessionDeleteMany.mockResolvedValue({ count: 1 })
    mockVirtualSessionDeleteMany.mockResolvedValue({ count: 1 })
    mockVirtualSessionDelete.mockResolvedValue({ id: 'session-1' })
    mockAssertPathMutationSafe.mockResolvedValue(undefined)
    mockAdminAuditLogCreate.mockResolvedValue({ id: 'audit-1' })
    for (const mockDeleteMany of [
      mockLearnerEvidenceDeleteMany,
      mockLearnerProjectionDeleteMany,
      mockMemoryTraceDeleteMany,
      mockQuickLearnRunDeleteMany,
      mockGoalSchedulingDeleteMany,
      mockDomainEventDeleteMany,
      mockAgentCallLogDeleteMany,
      mockPromptCallLogDeleteMany,
      mockLlmAttemptDeleteMany,
      mockLearningGoalDeleteMany,
      mockLearningMetricDeleteMany,
      mockAchievementDeleteMany,
      mockContentFeedbackDeleteMany,
      mockProjectionGrantDeleteMany
    ]) {
      mockDeleteMany.mockResolvedValue({ count: 0 })
    }
    mockBlackboxRunLeasedExclusive.mockImplementation(async (_sessionId: string, work: () => Promise<unknown>) => work())
    mockTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work({
      virtual_learner_profiles: {
        findUnique: mockVirtualProfileFindUnique,
        delete: mockVirtualProfileDelete
      },
      users: { delete: mockUserDelete, findUnique: mockUserFindUnique },
      virtual_sessions: {
        count: mockVirtualSessionCount,
        findMany: mockVirtualSessionFindMany,
        delete: mockVirtualSessionDelete,
        deleteMany: mockVirtualSessionDeleteMany
      },
      goal_conversations: { deleteMany: mockGoalConversationDeleteMany },
      learning_paths: {
        findFirst: mockLearningPathFindFirst,
        deleteMany: mockLearningPathDeleteMany
      },
      subtasks: { findMany: mockSubtaskFindMany },
      teaching_sessions: { findMany: mockTeachingSessionFindMany, deleteMany: mockTeachingSessionDeleteMany },
      learner_evidence: { deleteMany: mockLearnerEvidenceDeleteMany },
      learner_projections: { deleteMany: mockLearnerProjectionDeleteMany },
      memory_traces: { deleteMany: mockMemoryTraceDeleteMany },
      virtual_quick_learn_runs: { deleteMany: mockQuickLearnRunDeleteMany },
      goal_scheduling_ledger: { deleteMany: mockGoalSchedulingDeleteMany },
      domain_event_outbox: { deleteMany: mockDomainEventDeleteMany },
      agent_call_logs: { deleteMany: mockAgentCallLogDeleteMany },
      prompt_call_logs: { deleteMany: mockPromptCallLogDeleteMany },
      llm_execution_attempts: { deleteMany: mockLlmAttemptDeleteMany },
      learning_goals: { deleteMany: mockLearningGoalDeleteMany },
      learning_metrics: { deleteMany: mockLearningMetricDeleteMany },
      achievements: { deleteMany: mockAchievementDeleteMany },
      content_feedback: { deleteMany: mockContentFeedbackDeleteMany },
      projection_access_grants: { deleteMany: mockProjectionGrantDeleteMany },
      prediction_records: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      misconception_ledger: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      // C-02 补漏：无 users 外键的用户级表纳入清理，mock 需提供对应委托
      learning_pmc_checkpoints: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      concept_edges: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      concept_aliases: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      concepts: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      user_sessions: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      login_attempts: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      admin_audit_logs: { create: mockAdminAuditLogCreate }
    }))
  })

  it('cascades profile deletion with sessions and teaching records (R3, no more 409 deadlock)', async () => {
    mockVirtualProfileFindUnique.mockResolvedValue({
      id: 'profile-1',
      userId: 'user-1',
      users: { id: 'user-1', isVirtualLearner: true, name: 'virtual_a', email: 'virtual_a@test.local' }
    })
    mockVirtualSessionDeleteMany.mockResolvedValue({ count: 2 })
    mockTeachingSessionDeleteMany.mockResolvedValue({ count: 3 })
    mockLearnerEvidenceDeleteMany.mockResolvedValue({ count: 5 })
    mockLearnerProjectionDeleteMany.mockResolvedValue({ count: 2 })
    mockVirtualSessionFindMany.mockResolvedValue([{ id: 'session-1' }, { id: 'session-2' }])
    const handler = getDeleteHandler('/:id')
    const res = createResponse()

    await handler({ params: { id: 'profile-1' }, user: { userId: 'admin-1', email: 'admin@x' } }, res)

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockVirtualSessionDeleteMany).toHaveBeenCalledWith({ where: { virtualProfileId: 'profile-1' } })
    expect(mockTeachingSessionDeleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(mockLearnerEvidenceDeleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(mockLearnerProjectionDeleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(mockVirtualProfileDelete).toHaveBeenCalledWith({ where: { id: 'profile-1' } })
    expect(mockUserDelete).toHaveBeenCalledWith({ where: { id: 'user-1' } })
    expect(mockAdminAuditLogCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: 'virtual-cascade-delete',
      targetType: 'virtual-learner',
      targetId: 'profile-1',
      success: true
    }) })
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: '虚拟用户已删除',
      data: { cleanup: expect.objectContaining({ teachingSessions: 3, learnerEvidence: 5 }) }
    })
  })

  it('blocks profile deletion for a non-virtual (real) user with 409 protection', async () => {
    mockVirtualProfileFindUnique.mockResolvedValue({
      id: 'profile-1',
      userId: 'user-1',
      users: { id: 'user-1', isVirtualLearner: false, name: 'alice', email: 'alice@x.com' }
    })
    const handler = getDeleteHandler('/:id')
    const res = createResponse()

    await handler({ params: { id: 'profile-1' }, user: { userId: 'admin-1' } }, res)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        message: '该账号不是虚拟学习者，禁止级联删除',
        code: 'VIRTUAL_PROFILE_REAL_USER_PROTECTED',
        status: 409,
      },
    })
    expect(mockTransaction).not.toHaveBeenCalled()
    expect(mockUserDelete).not.toHaveBeenCalled()
    expect(mockAdminAuditLogCreate).not.toHaveBeenCalled()
  })

  it('wraps teaching-step around the assisted check and coordinator mutation', async () => {
    const handler = getPostHandler('/sessions/:sessionId/teaching-step')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: {} }, res)

    expect(mockRunLeasedExclusive).toHaveBeenCalledWith('session-1', expect.anything())
    expect(typeof mockRunLeasedExclusive.mock.calls[0][1]).toBe('function')
    expect(mockVirtualSessionFindUnique).toHaveBeenCalledWith({ where: { id: 'session-1' } })
    expect(mockExecuteLearningStep).toHaveBeenCalledWith('session-1')
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { success: true },
      error: undefined
    })
  })

  it('wraps the complete auto-learning operation once', async () => {
    const handler = getPostHandler('/sessions/:sessionId/auto-learning')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: { maxMilestones: 4 } }, res)

    expect(mockRunLeasedExclusive).toHaveBeenCalledTimes(1)
    expect(mockRunLeasedExclusive).toHaveBeenCalledWith('session-1', expect.anything())
    expect(typeof mockRunLeasedExclusive.mock.calls[0][1]).toBe('function')
    expect(mockExecuteAutoLearning).toHaveBeenCalledWith('session-1', { maxMilestones: 4, maxTurns: 40 })
  })

  it('已有会话入口：会话级模拟钟启用时，教学步在模拟时刻上下文内执行（时钟域统一）', async () => {
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      virtualProfileId: 'profile-1',
      createdAt: new Date('2026-09-30T00:00:00.000Z'),
      stageResults: JSON.stringify({
        simulationClock: {
          enabled: true,
          baseDate: '2026-10-01',
          dayIndex: 1,
          simulatedNow: '2026-10-01T15:59:59.999Z'
        }
      })
    })
    // 在教学步执行点观测当前时钟上下文：应等于会话模拟时刻（而非墙钟）
    let asOfInWork: string | null = null
    mockExecuteLearningStep.mockImplementation(async () => {
      asOfInWork = getSimulatedAsOf()?.toISOString() ?? null
      return { success: true }
    })
    const handler = getPostHandler('/sessions/:sessionId/teaching-step')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: {} }, res)

    expect(asOfInWork).toBe('2026-10-01T15:59:59.999Z')
    expect(getSimulatedAsOf()).toBeNull() // 上下文不外泄
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { success: true }, error: undefined })
  })

  it('已有会话入口：会话级模拟钟未启用时不建上下文（现网行为零变化）', async () => {
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      virtualProfileId: 'profile-1',
      createdAt: new Date('2026-09-30T00:00:00.000Z'),
      stageResults: '{}'
    })
    let asOfInWork: string | null = 'unset'
    mockExecuteLearningStep.mockImplementation(async () => {
      asOfInWork = getSimulatedAsOf()?.toISOString() ?? null
      return { success: true }
    })
    const handler = getPostHandler('/sessions/:sessionId/teaching-step')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: {} }, res)

    expect(asOfInWork).toBeNull()
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { success: true }, error: undefined })
  })

  it('restart-learning 复活开课：在模拟时刻上下文内执行（温故 due 判定不再走墙钟）', async () => {
    // 缺陷②（ROUND2-REVIEW-2026-10-06.md:202）：复活开课的温故 due 判定此前走墙钟。
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      virtualProfileId: 'profile-1',
      createdAt: new Date('2026-09-30T00:00:00.000Z'),
      stageResults: JSON.stringify({
        simulationClock: { enabled: true, baseDate: '2026-10-01', dayIndex: 4, simulatedNow: '2026-10-05T15:59:59.999Z' }
      })
    })
    let asOfInWork: string | null = null
    mockSimulationCoordinator.restartLearningPhase.mockImplementation(async () => {
      asOfInWork = getSimulatedAsOf()?.toISOString() ?? null
      return { success: true }
    })
    const handler = getPostHandler('/sessions/:sessionId/restart-learning')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: { taskId: 't1' } }, res)

    expect(asOfInWork).toBe('2026-10-05T15:59:59.999Z')
    expect(mockSimulationCoordinator.restartLearningPhase).toHaveBeenCalledWith('session-1', { taskId: 't1' })
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { success: true }, error: undefined })
  })

  it('start-learning 开课（含 harness 第二课路径）：在模拟时刻上下文内执行（温故记账同钟）', async () => {
    // 复核实证：harness 在既有会话上调用 start-learning（scripts/vlab-eval/run-vl-batch.mjs:574-587），
    // 此时 stageResults.simulationClock.enabled=true——该入口即 backend-3011.log:4159「开始学习阶段」源起。
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      virtualProfileId: 'profile-1',
      createdAt: new Date('2026-09-30T00:00:00.000Z'),
      stageResults: JSON.stringify({
        simulationClock: { enabled: true, baseDate: '2026-10-01', dayIndex: 1, simulatedNow: '2026-10-02T15:59:59.999Z' }
      })
    })
    let asOfInWork: string | null = null
    mockSimulationCoordinator.startLearningPhase.mockImplementation(async () => {
      asOfInWork = getSimulatedAsOf()?.toISOString() ?? null
      return { success: true }
    })
    const handler = getPostHandler('/sessions/:sessionId/start-learning')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: { taskId: 't1' } }, res)

    expect(asOfInWork).toBe('2026-10-02T15:59:59.999Z')
    expect(mockSimulationCoordinator.startLearningPhase).toHaveBeenCalledWith('session-1', { taskId: 't1' })
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { success: true }, error: undefined })
  })

  it('run-full 全流程：在模拟时刻上下文内执行（executeFullSession 内的开课/温故同钟）', async () => {
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      virtualProfileId: 'profile-1',
      createdAt: new Date('2026-09-30T00:00:00.000Z'),
      stageResults: JSON.stringify({
        simulationClock: { enabled: true, baseDate: '2026-10-01', dayIndex: 2, simulatedNow: '2026-10-03T15:59:59.999Z' }
      })
    })
    let asOfInWork: string | null = null
    mockExecuteFullSession.mockImplementation(async () => {
      asOfInWork = getSimulatedAsOf()?.toISOString() ?? null
      return { success: true }
    })
    const handler = getPostHandler('/sessions/:sessionId/run-full')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: {} }, res)

    expect(asOfInWork).toBe('2026-10-03T15:59:59.999Z')
  })

  it('时钟门与 resolveSimulationClock 同口径：仅全局 settings 启用时也建上下文（session>profile>global）', async () => {
    jest.mocked(virtualLabSettings.getVirtualLabSettings).mockResolvedValue({
      ...virtualLabSettings.DEFAULT_VIRTUAL_LAB_SETTINGS,
      dateSimulation: { ...virtualLabSettings.DEFAULT_VIRTUAL_LAB_SETTINGS.dateSimulation, enabled: true, timezone: 'Asia/Shanghai' }
    })
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      virtualProfileId: 'profile-1',
      createdAt: new Date('2026-10-01T03:00:00.000Z'),
      stageResults: '{}' // 无会话级/画像级 clock → 由全局 settings 启用
    })
    let asOfInWork: string | null = null
    mockExecuteLearningStep.mockImplementation(async () => {
      asOfInWork = getSimulatedAsOf()?.toISOString() ?? null
      return { success: true }
    })
    const handler = getPostHandler('/sessions/:sessionId/teaching-step')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: {} }, res)

    // dayIndex=0 → baseDate=会话创建日(本地 2026-10-01) 日末
    expect(asOfInWork).toBe('2026-10-01T15:59:59.999Z')
  })

  it('performs a final lease assertion after the assisted mutation returns', async () => {
    const assertLeaseOwned = jest.fn()
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('模拟会话执行租约已丢失，请重试'), {
          code: 'VIRTUAL_SESSION_LEASE_LOST',
          statusCode: 409,
          retryable: true
        })
      })
    mockRunLeasedExclusive.mockImplementation(
      async (_sessionId: string, work: (assertLeaseOwned: () => void) => Promise<unknown>) => work(assertLeaseOwned)
    )
    const handler = getPostHandler('/sessions/:sessionId/teaching-step')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: {} }, res)

    expect(mockExecuteLearningStep).toHaveBeenCalledWith('session-1')
    expect(assertLeaseOwned).toHaveBeenCalledTimes(2)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: '模拟会话执行租约已丢失，请重试',
      code: 'VIRTUAL_SESSION_LEASE_LOST',
      retryable: true
    })
  })

  it.each([
    ['/sessions/:sessionId/auto', { maxRounds: 51 }],
    ['/sessions/:sessionId/auto-learning', { maxMilestones: 0 }],
    ['/sessions/:sessionId/run-full', { maxRounds: 1.5, maxMilestones: 10 }],
    ['/sessions/:sessionId/run-full', { maxRounds: 20, maxMilestones: 21 }]
  ])('rejects invalid assisted simulation limits for %s', async (path, body) => {
    const handler = getPostHandler(path)
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body }, res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      code: 'INVALID_SIMULATION_LIMIT'
    }))
    expect(mockRunLeasedExclusive).not.toHaveBeenCalled()
  })

  it('rejects an invalid regression flow round limit before creating a session', async () => {
    const handler = getPostHandler('/:profileId/regression-run')
    const res = createResponse()

    await handler({
      params: { profileId: 'profile-1' },
      body: { maxGoalRounds: 51 },
      user: { userId: 'admin-1' }
    }, res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      code: 'INVALID_SIMULATION_LIMIT'
    }))
    expect(mockVirtualSessionFindUnique).not.toHaveBeenCalled()
    expect(mockRunLeasedExclusive).not.toHaveBeenCalled()
  })

  it('returns the stable busy lease response as HTTP 409', async () => {
    mockRunLeasedExclusive.mockRejectedValue(Object.assign(
      new Error('当前模拟会话正在执行其他写操作，请稍后重试'),
      { code: 'VIRTUAL_SESSION_BUSY', statusCode: 409, retryable: true }
    ))
    const handler = getPostHandler('/sessions/:sessionId/teaching-step')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, body: {} }, res)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: '当前模拟会话正在执行其他写操作，请稍后重试',
      code: 'VIRTUAL_SESSION_BUSY',
      retryable: true
    })
    expect(mockExecuteLearningStep).not.toHaveBeenCalled()
  })

  // 评审端点已迁出至 session-audits 独立面（2026-09-27），用例随迁：
  // routes/__tests__/session-audits.test.ts

  it('wraps deletion in the shared lease and atomically removes related records for blackbox sessions', async () => {
    const session = {
      id: 'session-1',
      userId: 'user-1',
      goalConversationId: 'goal-1',
      learningPathId: 'path-1',
      stageResults: JSON.stringify({ experiment: { mode: 'blackbox-api' } })
    }
    mockVirtualSessionFindUnique.mockResolvedValue(session)
    mockRunLeasedExclusive.mockImplementation(async (_sessionId: string, work: (assertLeaseOwned: () => void) => Promise<unknown>) => work(jest.fn()))
    const handler = getDeleteHandler('/sessions/:sessionId')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' } }, res)

    expect(mockRunLeasedExclusive).toHaveBeenCalledWith(
      'session-1',
      expect.anything(),
      { skipFinalLeaseCheck: true }
    )
    expect(typeof mockRunLeasedExclusive.mock.calls[0][1]).toBe('function')
    expect(mockVirtualSessionFindUnique).toHaveBeenCalledTimes(2)
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockLearningPathFindFirst).toHaveBeenCalledWith({
      where: { id: 'path-1', userId: 'user-1' },
      select: { id: true }
    })
    expect(mockAssertPathMutationSafe).toHaveBeenCalledWith(expect.objectContaining({}), 'path-1', 'delete-path')
    expect(mockGoalConversationDeleteMany).toHaveBeenCalledWith({
      where: { id: 'goal-1', userId: 'user-1' }
    })
    expect(mockLearningPathDeleteMany).toHaveBeenCalledWith({
      where: { id: 'path-1', userId: 'user-1' }
    })
    expect(mockVirtualSessionDelete).toHaveBeenCalledWith({ where: { id: 'session-1' } })
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: '模拟会话已删除'
    })
  })

  it('rejects a leased session whose learning path is owned by another user', async () => {
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      goalConversationId: 'goal-1',
      learningPathId: 'path-other',
      stageResults: '{}'
    })
    mockLearningPathFindFirst.mockResolvedValue(null)
    const handler = getDeleteHandler('/sessions/:sessionId')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' } }, res)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: '学习路径不属于当前虚拟学习者',
      code: 'VIRTUAL_SESSION_PATH_OWNERSHIP_MISMATCH'
    })
    expect(mockAssertPathMutationSafe).not.toHaveBeenCalled()
    expect(mockGoalConversationDeleteMany).not.toHaveBeenCalled()
    expect(mockLearningPathDeleteMany).not.toHaveBeenCalled()
    expect(mockVirtualSessionDelete).not.toHaveBeenCalled()
  })

  it('maps path mutation guard rejection to 409 and performs no deletion', async () => {
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      goalConversationId: 'goal-1',
      learningPathId: 'path-1',
      stageResults: '{}'
    })
    mockAssertPathMutationSafe.mockRejectedValue(Object.assign(
      new Error('学习路径已有学习进度，不能删除'),
      { code: 'PATH_MUTATION_HAS_LEARNING_PROGRESS', status: 409 }
    ))
    const handler = getDeleteHandler('/sessions/:sessionId')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' } }, res)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: '学习路径已有学习进度，不能删除',
      code: 'PATH_MUTATION_HAS_LEARNING_PROGRESS'
    })
    expect(mockGoalConversationDeleteMany).not.toHaveBeenCalled()
    expect(mockLearningPathDeleteMany).not.toHaveBeenCalled()
    expect(mockVirtualSessionDelete).not.toHaveBeenCalled()
  })

  it('blocks deletion when the simulation still has an associated teaching record for a real user', async () => {
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      goalConversationId: 'goal-1',
      learningPathId: null,
      stageResults: JSON.stringify({ teaching: { teachingSessionId: 'teaching-1' } })
    })
    mockTeachingSessionFindMany.mockResolvedValue([{ id: 'teaching-1' }])
    mockUserFindUnique.mockResolvedValue({ id: 'user-1', isVirtualLearner: false })
    const handler = getDeleteHandler('/sessions/:sessionId')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' } }, res)

    expect(mockTeachingSessionFindMany).toHaveBeenCalledWith({
      where: { OR: [{ id: 'teaching-1' }] },
      select: { id: true }
    })
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: '模拟会话仍有关联课堂记录，不能删除',
      code: 'VIRTUAL_SESSION_HAS_TEACHING_RECORDS'
    })
    expect(mockTeachingSessionDeleteMany).not.toHaveBeenCalled()
    expect(mockGoalConversationDeleteMany).not.toHaveBeenCalled()
    expect(mockLearningPathDeleteMany).not.toHaveBeenCalled()
    expect(mockVirtualSessionDelete).not.toHaveBeenCalled()
  })

  it('cascades associated teaching records for a virtual learner session (R3)', async () => {
    mockVirtualSessionFindUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      goalConversationId: 'goal-1',
      learningPathId: null,
      stageResults: JSON.stringify({ teaching: { teachingSessionId: 'teaching-1' } })
    })
    mockTeachingSessionFindMany.mockResolvedValue([{ id: 'teaching-1' }])
    mockUserFindUnique.mockResolvedValue({ id: 'user-1', isVirtualLearner: true })
    mockTeachingSessionDeleteMany.mockResolvedValue({ count: 1 })
    const handler = getDeleteHandler('/sessions/:sessionId')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' } }, res)

    expect(mockTeachingSessionDeleteMany).toHaveBeenCalledWith({
      where: { OR: [{ id: 'teaching-1' }] }
    })
    expect(mockGoalConversationDeleteMany).toHaveBeenCalledWith({
      where: { id: 'goal-1', userId: 'user-1' }
    })
    expect(mockVirtualSessionDelete).toHaveBeenCalledWith({ where: { id: 'session-1' } })
    // F22（2026-10-15）：会话级残留级联——键空间 = 教学会话 id ∪ 虚拟会话 id
    expect(mockLearnerEvidenceDeleteMany).toHaveBeenCalledWith({
      where: { sessionId: { in: ['teaching-1', 'session-1'] } }
    })
    expect(res.status).not.toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: '模拟会话已删除',
      data: { cleanup: { deletedTeachingSessions: 1, deletedEvidence: 0, deletedPredictions: 0 } }
    })
    expect(mockAdminAuditLogCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: 'virtual-cascade-delete',
      targetType: 'virtual-session',
      targetId: 'session-1'
    }) })
  })

  it('returns the stable busy response without starting the deletion transaction', async () => {
    mockRunLeasedExclusive.mockRejectedValue(Object.assign(
      new Error('当前模拟会话正在执行其他写操作，请稍后重试'),
      { code: 'VIRTUAL_SESSION_BUSY', statusCode: 409, retryable: true }
    ))
    const handler = getDeleteHandler('/sessions/:sessionId')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' } }, res)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: '当前模拟会话正在执行其他写操作，请稍后重试',
      code: 'VIRTUAL_SESSION_BUSY',
      retryable: true
    })
    expect(mockTransaction).not.toHaveBeenCalled()
  })
})
