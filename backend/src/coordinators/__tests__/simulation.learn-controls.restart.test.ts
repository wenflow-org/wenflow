/**
 * 重开学习失败回滚（A3-02）：resetSessionRuntime 之后任何一步失败，都要恢复旧课堂快照，
 * 不能把学员当前可继续的课堂/对话/任务指针抹掉。
 */
const mockResetTeaching = jest.fn()
const mockLoadLogs = jest.fn()
const mockReplaceLogs = jest.fn()
const mockTxUpdate = jest.fn()
const mockLogWarn = jest.fn()
const mockLogError = jest.fn()

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_sessions: { update: (...args: unknown[]) => mockTxUpdate(...args) },
    learning_paths: { findUnique: jest.fn(), delete: jest.fn() },
    goal_conversations: { update: jest.fn() },
  },
}))
jest.mock('../../utils/with-transaction', () => ({
  __esModule: true,
  withTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
    virtual_sessions: { update: (...args: unknown[]) => mockTxUpdate(...args) },
  }),
}))
jest.mock('../../services/platform/virtual-session-log-store', () => ({
  __esModule: true,
  loadSessionLogs: (...args: unknown[]) => mockLoadLogs(...args),
  replaceSessionLogs: (...args: unknown[]) => mockReplaceLogs(...args),
}))
jest.mock('../../services/ai-teaching/AITeachingCoordinator', () => ({
  __esModule: true,
  default: { resetSession: (...args: unknown[]) => mockResetTeaching(...args) },
}))
jest.mock('../../services/learning/path-mutation-safety', () => ({
  __esModule: true,
  assertPathMutationSafe: jest.fn(),
}))
jest.mock('../../skills/teaching-wrapup', () => ({
  __esModule: true,
  sessionWrapupAgent: { generate: jest.fn() },
}))
jest.mock('../../utils/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    warn: (...args: unknown[]) => mockLogWarn(...args),
    error: (...args: unknown[]) => mockLogError(...args),
  },
}))

import { restartLearningPhase } from '../../modules/virtual-lab/coordinators/simulation.learn-controls'

interface SessionState {
  id: string
  userId: string
  status: string
  currentStage: string
  currentTaskId: string | null
  completedTasks: number
  totalTasks: number
  completedAt: Date | null
  stageResults: string
}

const OLD_STAGE_RESULTS = JSON.stringify({
  teaching: {
    teachingSessionId: 'old-teach',
    teachingRevision: 4,
    currentTaskId: 't1',
    conversationHistory: [{ role: 'assistant', content: '旧课堂开场' }],
  },
})
const OLD_LOGS = [{ timestamp: '2026-12-01T00:00:00.000Z', phase: 'teaching-step', details: { output: { turn: 2 } } }]

describe('restartLearningPhase 失败回滚（A3-02）', () => {
  let current: SessionState
  let ctx: Record<string, jest.Mock>

  beforeEach(() => {
    jest.clearAllMocks()
    current = {
      id: 's1',
      userId: 'u1',
      status: 'running',
      currentStage: 'teaching',
      currentTaskId: 't1',
      completedTasks: 1,
      totalTasks: 3,
      completedAt: null,
      stageResults: OLD_STAGE_RESULTS,
    }
    mockLoadLogs.mockResolvedValue(OLD_LOGS)
    mockReplaceLogs.mockResolvedValue(undefined)
    mockTxUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      Object.assign(current, data)
      return current
    })
    mockResetTeaching.mockResolvedValue(undefined)
    ctx = {
      getVirtualSession: jest.fn(async () => current),
      resolveTeachingRevision: jest.fn(async () => 4),
      assertCurrentSessionLeaseOwned: jest.fn(async () => undefined),
      resetSessionRuntime: jest.fn(async (_sessionId: string, options: Record<string, unknown>) => {
        current = {
          ...current,
          status: String(options.nextStatus || 'running'),
          currentStage: String(options.nextStage || 'teaching'),
          currentTaskId: null,
          stageResults: JSON.stringify({}),
        }
      }),
      startLearningPhase: jest.fn(async () => ({ success: false, error: '学习路径尚未就绪（里程碑生成中），请稍后重试' })),
      updateStageResults: jest.fn(async () => undefined),
    }
  })

  it('启动失败 → 恢复旧 teaching/任务指针/日志，并保留失败原因', async () => {
    const result = await restartLearningPhase(ctx as never, 's1')

    expect(result).toMatchObject({ success: false, error: '学习路径尚未就绪（里程碑生成中），请稍后重试' })
    expect(ctx.resetSessionRuntime).toHaveBeenCalledTimes(1)
    expect(ctx.startLearningPhase).toHaveBeenCalledTimes(1)
    // 旧课堂在 reset 前被收束；失败回滚后会话恢复旧状态
    expect(mockResetTeaching).toHaveBeenCalledWith('old-teach', 'u1', 4)
    expect(mockReplaceLogs).toHaveBeenCalledWith('s1', OLD_LOGS, expect.any(Object))
    expect(current.status).toBe('running')
    expect(current.currentStage).toBe('teaching')
    expect(current.currentTaskId).toBe('t1')
    expect(JSON.parse(current.stageResults).teaching).toMatchObject({
      teachingSessionId: 'old-teach',
      teachingRevision: 4,
      currentTaskId: 't1',
    })
  })

  it('启动成功 → 不回滚，写入新课堂与重启历史', async () => {
    ctx.startLearningPhase.mockImplementation(async () => {
      current = {
        ...current,
        status: 'running',
        currentStage: 'teaching',
        currentTaskId: 't2',
        stageResults: JSON.stringify({ teaching: { teachingSessionId: 'new-teach', teachingRevision: 1 } }),
      }
      return { success: true, teachingSessionId: 'new-teach', selectedTaskId: 't2' }
    })

    const result = await restartLearningPhase(ctx as never, 's1')

    expect(result.success).toBe(true)
    expect(mockReplaceLogs).not.toHaveBeenCalled()
    expect(ctx.updateStageResults).toHaveBeenCalledWith('s1', 'teaching', expect.objectContaining({
      teachingSessionId: 'new-teach',
      teachingSessionHistory: expect.any(Array),
    }))
  })
})
