const mockPrisma = {
  subtasks: {
    findUnique: jest.fn()
  },
  users: {
    findUnique: jest.fn()
  },
  $transaction: jest.fn()
}
const mockUpdateLearningMetrics = jest.fn()
const mockAchievementCheck = jest.fn()
const mockAddXp = jest.fn()
const mockEvaluateTaskCompletion = jest.fn()
const mockEmitSignals = jest.fn()
const mockSnapshotRefresh = jest.fn()
const mockDashboardRefresh = jest.fn()

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }))
jest.mock('../../metrics/LearningMetricService', () => ({ updateLearningMetrics: mockUpdateLearningMetrics }))
jest.mock('../../achievements/achievement.service', () => ({
  __esModule: true,
  default: { triggerAchievementCheck: mockAchievementCheck, addXp: mockAddXp }
}))
jest.mock('../../learner/LearnerProgressService', () => ({
  learnerProgressService: {
    evaluateTaskCompletion: mockEvaluateTaskCompletion,
    emitSignals: mockEmitSignals
  }
}))
jest.mock('../../learner/LearnerSnapshotRefreshService', () => ({
  learnerSnapshotRefreshService: { refresh: mockSnapshotRefresh }
}))
jest.mock('../../learner/DashboardGuidanceSnapshotService', () => ({
  dashboardGuidanceSnapshotService: { refreshInBackground: mockDashboardRefresh }
}))
jest.mock('../../jobs/background-task-tracker.service', () => ({
  runBackgroundTask: (_name: string, task: () => Promise<unknown>) => { void task().catch(() => undefined) }
}))
jest.mock('../../jobs/followup-tasks', () => ({
  enqueueLearnerSnapshotTaskCompletedJob: (input: Record<string, unknown>) => {
    mockSnapshotRefresh(input)
    return Promise.resolve({})
  },
  enqueueDashboardGuidanceRefreshJob: jest.fn(async () => ({})),
  enqueueProfileStateReviewRefreshJob: jest.fn(async () => ({})),
  enqueueProfileConceptConsolidateJob: jest.fn(async () => ({})),
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}))
jest.mock('../learning-state.service', () => ({ __esModule: true, default: {} }))
jest.mock('../../learner/LearnerProjectionService', () => ({ learnerProjectionService: {} }))
jest.mock('../../../skills', () => ({ executeSkill: jest.fn() }))
jest.mock('../../../skills/path-task-design', () => ({ stageDesignerDefinition: {} }))

import learningService from '../learning.service'
import { learnerStateReviewService } from '../../learner/LearnerStateReviewService'

interface TaskState {
  id: string
  title: string
  milestoneId: string
  userId: string
  status: string
  estimatedMinutes: number
  completedAt?: Date | null
}

interface MilestoneState {
  id: string
  learningPathId: string
  stageNumber: number
  status: string
  unlockedAt: Date | null
  completedAt?: Date | null
}

interface PathState {
  id: string
  status: string
  completedMilestones: number
  updatedAt?: Date
}

interface OutboxEvent {
  eventType: string
  payload: string
  occurredAt?: Date
  [key: string]: unknown
}

interface TxMock {
  subtasks: { updateMany: jest.Mock; count: jest.Mock; findUnique: jest.Mock }
  users: { update: jest.Mock }
  milestones: { updateMany: jest.Mock; findFirst: jest.Mock; update: jest.Mock; count: jest.Mock }
  learning_paths: { update: jest.Mock; updateMany: jest.Mock }
  domain_event_outbox: { create: jest.Mock }
}

interface ServiceWithPrivateRestore {
  restorePathAfterMutationConflict(
    pathId: string,
    runId: string,
    error: unknown,
    options?: { runStatus?: 'cancelled' | 'failed'; retryAllowed?: boolean; errorCode?: string }
  ): Promise<void>
}

const serviceWithPrivate = learningService as unknown as ServiceWithPrivateRestore

// 本套件断言的是 eager（一次性全量）语义；渐进式默认开启后未来阶段留空是正常状态。
// 渐进式路径另有 progressive-design.test.ts 覆盖；这里显式关掉开关保留 eager 回归。
process.env.PROGRESSIVE_STAGE_DESIGN = '0'

describe('LearningService.completeTask milestone progression', () => {
  const userId = 'user-1'
  const pathId = 'path-1'
  const tasks: TaskState[] = [
    { id: 'task-1', title: '任务一', milestoneId: 'milestone-1', userId, status: 'completed', estimatedMinutes: 30 },
    { id: 'task-2', title: '任务二', milestoneId: 'milestone-1', userId, status: 'in_progress', estimatedMinutes: 30 },
    { id: 'task-3', title: '任务三', milestoneId: 'milestone-2', userId, status: 'todo', estimatedMinutes: 30 }
  ]
  const milestones: MilestoneState[] = [
    { id: 'milestone-1', learningPathId: pathId, stageNumber: 1, status: 'active', unlockedAt: new Date('2026-07-17T08:00:00.000Z') },
    { id: 'milestone-2', learningPathId: pathId, stageNumber: 2, status: 'locked', unlockedAt: null }
  ]
  const path: PathState = { id: pathId, status: 'active', completedMilestones: 0 }
  const outbox: OutboxEvent[] = []
  let xp = 0
  let tx: TxMock

  function taskRecord(id: string) {
    const task = tasks.find(item => item.id === id)!
    const milestone = milestones.find(item => item.id === task.milestoneId)!
    return {
      ...task,
      linkedConceptName: null,
      coreConcept: null,
      milestones: {
        ...milestone,
        learning_paths: { userId }
      }
    }
  }

  beforeEach(() => {
    jest.clearAllMocks()
    tasks[0].status = 'completed'
    tasks[1].status = 'in_progress'
    tasks[2].status = 'todo'
    tasks[2].milestoneId = 'milestone-2'
    milestones[0].status = 'active'
    milestones[0].completedAt = null
    milestones[1].status = 'locked'
    milestones[1].unlockedAt = null
    milestones[1].completedAt = null
    path.status = 'active'
    path.completedMilestones = 0
    outbox.length = 0
    xp = 0

    mockPrisma.subtasks.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => taskRecord(where.id))
    mockPrisma.users.findUnique.mockResolvedValue({ isVirtualLearner: false })
    mockUpdateLearningMetrics.mockResolvedValue(null)
    mockAchievementCheck.mockResolvedValue([])
    mockAddXp.mockResolvedValue(undefined)
    mockEvaluateTaskCompletion.mockResolvedValue({
      signal: { type: 'steady' },
      metrics: { reasoning: '稳定', suggestion: '继续' },
      recommendations: []
    })
    mockEmitSignals.mockResolvedValue(undefined)
    mockSnapshotRefresh.mockResolvedValue({})
    mockDashboardRefresh.mockResolvedValue({})

    tx = {
      subtasks: {
        updateMany: jest.fn(async ({ where, data }: { where: { id: string; userId: string }; data: Record<string, unknown> }) => {
          const task = tasks.find(item => item.id === where.id && item.userId === where.userId)!
          if (!task || task.status === 'completed') return { count: 0 }
          Object.assign(task, data)
          return { count: 1 }
        }),
        count: jest.fn(async ({ where }: { where: { milestoneId?: string; milestones?: { learningPathId?: string } } }) => {
          if (where.milestoneId) {
            return tasks.filter(task => task.milestoneId === where.milestoneId && task.status !== 'completed').length
          }
          if (where.milestones?.learningPathId) {
            const milestoneIds = milestones.filter(item => item.learningPathId === where.milestones.learningPathId).map(item => item.id)
            return tasks.filter(task => milestoneIds.includes(task.milestoneId) && task.status !== 'completed').length
          }
          return 0
        }),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => taskRecord(where.id))
      },
      users: {
        update: jest.fn(async ({ data }: { data: { xp: { increment: number } } }) => {
          xp += data.xp.increment
          return { id: userId, xp }
        })
      },
      milestones: {
        updateMany: jest.fn(async ({ where, data }: { where: { id: string; learningPathId?: string; status?: { not?: string } }; data: Record<string, unknown> }) => {
          const milestone = milestones.find(item => item.id === where.id)!
          if (!milestone || (where.learningPathId && milestone.learningPathId !== where.learningPathId)) return { count: 0 }
          if (where.status?.not === 'completed' && milestone.status === 'completed') return { count: 0 }
          Object.assign(milestone, data)
          return { count: 1 }
        }),
        findFirst: jest.fn(async ({ where }: { where: { learningPathId: string; stageNumber: { gt: number }; status: string } }) => milestones
          .filter(item => item.learningPathId === where.learningPathId && item.stageNumber > where.stageNumber.gt && item.status === where.status)
          .sort((a, b) => a.stageNumber - b.stageNumber)[0] || null),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const milestone = milestones.find(item => item.id === where.id)!
          Object.assign(milestone, data)
          return milestone
        }),
        count: jest.fn(async ({ where }: { where: { learningPathId: string; status: string | { not?: string } } }) => milestones
          .filter(item => item.learningPathId === where.learningPathId
            && (typeof where.status === 'string'
              ? item.status === where.status
              : !where.status?.not || item.status !== where.status.not)).length)
      },
      learning_paths: {
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(path, data)
          return path
        }),
        updateMany: jest.fn(async ({ where, data }: { where: { id: string; userId?: string; status?: { not?: string } }; data: Record<string, unknown> }) => {
          if (path.id !== where.id || (where.userId && where.userId !== userId)) return { count: 0 }
          if (where.status?.not === 'completed' && path.status === 'completed') return { count: 0 }
          Object.assign(path, data)
          return { count: 1 }
        })
      },
      domain_event_outbox: {
        create: jest.fn(async ({ data }: { data: OutboxEvent }) => {
          outbox.push(data)
          return data
        })
      }
    }
    mockPrisma.$transaction.mockImplementation(async (callback: (tx: TxMock) => Promise<unknown>) => callback(tx))
  })

  it('关闭当前里程碑、解锁下一里程碑，并在最后任务后完成路径', async () => {
    await learningService.completeTask({ taskId: 'task-2', userId })

    // 端到端断言的「任务本身」：完成结算后 subtask 必须置为 completed
    expect(tasks[1].status).toBe('completed')
    expect(milestones[0].status).toBe('completed')
    expect(milestones[1].status).toBe('active')
    expect(milestones[1].unlockedAt).toBeInstanceOf(Date)
    expect(path).toEqual(expect.objectContaining({ status: 'active', completedMilestones: 1 }))
    expect(mockAddXp).toHaveBeenCalledWith(userId, 50, tx)
    expect(outbox.map(item => item.eventType)).toEqual(['task:completed'])
    expect(tx.milestones.findFirst).toHaveBeenCalledWith({
      where: {
        learningPathId: pathId,
        stageNumber: { gt: 1 },
        status: 'locked'
      },
      orderBy: { stageNumber: 'asc' }
    })

    await learningService.completeTask({ taskId: 'task-3', userId })

    expect(tasks[2].status).toBe('completed')
    expect(milestones[1].status).toBe('completed')
    expect(path).toEqual(expect.objectContaining({ status: 'completed', completedMilestones: 2 }))
    expect(mockAddXp).toHaveBeenCalledTimes(2)
    expect(outbox.map(item => item.eventType)).toEqual(['task:completed', 'task:completed', 'path:completed'])
    expect(JSON.parse(outbox[2].payload)).toEqual(expect.objectContaining({
      pathId,
      completedByTaskId: 'task-3',
      track: 'human',
      completionSource: 'unknown',
    }))
    expect(tx.learning_paths.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: pathId, status: { not: 'completed' } }
    }))

    const duplicate = await learningService.completeTask({ taskId: 'task-3', userId })
    expect(duplicate.alreadyCompleted).toBe(true)
    expect(mockAddXp).toHaveBeenCalledTimes(2)
    expect(outbox.map(item => item.eventType)).toEqual(['task:completed', 'task:completed', 'path:completed'])
    expect(mockUpdateLearningMetrics).not.toHaveBeenCalled()
  })

  it('任务完成触发的状态评审带上课的路径（评审落在这条路径的键下，下节课才读得到诊断洞察）', async () => {
    // 只看调用参数：真实刷新要调 LLM 与聚合层，另有 LearnerStateReviewService 套件覆盖
    const reviewRefresh = jest.spyOn(learnerStateReviewService, 'refreshInBackground')
    try {
      await learningService.completeTask({ taskId: 'task-2', userId })

      expect(reviewRefresh).toHaveBeenCalledTimes(1)
      expect(reviewRefresh).toHaveBeenCalledWith(userId, pathId)
    } finally {
      reviewRefresh.mockRestore()
    }
  })

  it('渐进式：后续阶段尚无任务时，完成当前阶段最后任务不会把整条路径标成完成', async () => {
    // 模拟渐进式设计：stage 2 已解锁但任务还在后台生成，此时路径里「未完成任务数」为 0，
    // 但仍有 locked/active 里程碑。仅凭 remainingTasks=0 会把路径误判为 completed。
    tasks[2].milestoneId = 'milestone-undesigned'

    await learningService.completeTask({ taskId: 'task-2', userId })

    expect(tasks[1].status).toBe('completed')
    expect(milestones[0].status).toBe('completed')
    expect(milestones[1].status).toBe('active')
    expect(path).toEqual(expect.objectContaining({ status: 'active', completedMilestones: 1 }))
    expect(outbox.map(item => item.eventType)).not.toContain('path:completed')
  })

  it('任务在事务获得父级写锁前被替换时返回冲突而不是伪造已完成', async () => {
    tx.subtasks.findUnique.mockResolvedValueOnce(null)

    await expect(learningService.completeTask({ taskId: 'task-2', userId }))
      .rejects.toMatchObject({ status: 409, code: 'PATH_TASK_REPLACED' })

    expect(xp).toBe(0)
    expect(outbox).toHaveLength(0)
  })

  it('#105 观测统一：VL 轨道与完成通道写进 task/path 完成事件', async () => {
    mockPrisma.users.findUnique.mockResolvedValueOnce({ isVirtualLearner: true })

    await learningService.completeTask({
      taskId: 'task-2',
      userId,
      completionSource: 'vl-assisted',
      sessionId: 'teaching-1',
    })

    const taskEvent = outbox.find(item => item.eventType === 'task:completed')
    expect(JSON.parse(taskEvent?.payload || '{}')).toEqual(expect.objectContaining({
      track: 'virtual-learner',
      completionSource: 'vl-assisted',
      sessionId: 'teaching-1',
    }))
  })

  it('日期模拟：传 asOf 时结算时间戳落模拟日（不落真墙钟）', async () => {
    const asOf = new Date('2026-02-03T23:59:59.999Z')

    await learningService.completeTask({ taskId: 'task-2', userId, asOf })

    // subtask 完成时间（驱动完成类 evidence / 学习指标 / 时间线聚合）
    expect(tasks[1].completedAt).toEqual(asOf)
    // 里程碑关闭时间
    expect(milestones[0].completedAt).toEqual(asOf)
    // learning_paths.updatedAt 是**运维/审计列**（管理端列表排序/停滞判定/重试新鲜度都读它）：
    // 不吃 asOf、保持真墙钟——否则虚拟学习者跑日期模拟会把路径 updatedAt 写成未来日期，
    // 管理端列表被模拟路径霸榜且时间倒挂（2026-10-14 用户纠偏 + f16ca56f）
    expect(path.updatedAt).not.toEqual(asOf)
    expect((path.updatedAt as Date).getTime()).toBeGreaterThan(Date.now() - 60_000)
    // task:completed 事件时间（reconcileTaskCompletionMetric 用 event.occurredAt 落指标）
    expect(outbox.find(item => item.eventType === 'task:completed')?.occurredAt).toEqual(asOf)
  })

  it('日期模拟：缺省 asOf 时保持现网行为（真墙钟）', async () => {
    const before = Date.now()

    await learningService.completeTask({ taskId: 'task-2', userId })

    const after = Date.now()
    const at = new Date(tasks[1].completedAt!).getTime()
    expect(at).toBeGreaterThanOrEqual(before - 1000)
    expect(at).toBeLessThanOrEqual(after + 1000)
  })

  it('#204：会话在结算前已闭合时不留给 lesson:completed 兜底，自己 eager 刷教学快照', async () => {
    await learningService.completeTask({
      taskId: 'task-2',
      userId,
      sessionId: 'session-1',
      sessionClosedBeforeCompletion: true
    })

    // 该次收尾不会再产出 lesson:completed，而事件消费者按 sessionId 跳过 task:completed
    // → 必须在这一侧刷新，否则投影键 0 次刷新、快照静默陈旧
    expect(mockSnapshotRefresh).toHaveBeenCalledWith(expect.objectContaining({
      userId,
      pathId,
      taskId: 'task-2',
      milestoneId: 'milestone-1',
      scope: 'teaching'
    }))
  })

  it('#147：会话由本次结算一并关闭时仍不 eager 刷，留给 lesson:completed 消费者', async () => {
    await learningService.completeTask({ taskId: 'task-2', userId, sessionId: 'session-1' })

    expect(mockSnapshotRefresh).not.toHaveBeenCalled()
    // 该开关只是「谁负责刷」的输入侧控制，不进事件载荷（载荷仍只有 track/completionSource/sessionId）
    const payload = JSON.parse(outbox.find(item => item.eventType === 'task:completed')?.payload || '{}')
    expect(payload.sessionId).toBe('session-1')
    expect(payload).not.toHaveProperty('sessionClosedBeforeCompletion')
  })

  it('#204：重进补结算时任务已由上一跳写完成（alreadyCompleted 早退）仍补一次 eager 刷新', async () => {
    // 重进补结算：会话已闭合（finalization.taskCompletion 落 failed 后重试），任务本身
    // 已被上一跳写完成 → 事务在入队前就早退，不产生 task:completed，消费者也无从刷新
    expect(tasks[0].status).toBe('completed')
    await learningService.completeTask({
      taskId: 'task-1',
      userId,
      sessionId: 'session-1',
      sessionClosedBeforeCompletion: true
    })

    expect(outbox.map(item => item.eventType)).not.toContain('task:completed')
    expect(mockSnapshotRefresh).toHaveBeenCalledWith(expect.objectContaining({
      userId,
      pathId,
      taskId: 'task-1',
      milestoneId: 'milestone-1',
      scope: 'teaching'
    }))
  })

  it('#204：alreadyCompleted 且会话未闭合（同流程/纯路径）不补刷，避免重复重算', async () => {
    await learningService.completeTask({ taskId: 'task-1', userId })

    expect(mockSnapshotRefresh).not.toHaveBeenCalled()
  })

  it('回滚冲突生成时不会把已取消的旧 worker 恢复为可运行状态', async () => {
    const restoreTx = {
      learning_paths: {
        findUnique: jest.fn().mockResolvedValue({
          activeGenerationRunId: 'new-run',
          aiPromptTemplate: '{"during":true}',
          status: 'generating'
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      path_generation_runs: {
        findUnique: jest.fn().mockResolvedValue({
          rollbackSnapshot: JSON.stringify({
            version: 1,
            path: {
              activeGenerationRunId: 'old-run',
              aiPromptTemplate: '{"before":true}',
              status: 'active',
              restoreStatus: true
            },
            supersededRun: {
              id: 'old-run',
              status: 'processing',
              retryAllowed: false,
              finishedAt: null,
              leaseExpiresAt: null,
              errorCode: null,
              errorMessage: null
            }
          })
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    }
    mockPrisma.$transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => callback(restoreTx))

    await serviceWithPrivate.restorePathAfterMutationConflict('path-1', 'new-run', {
      status: 409,
      code: 'PATH_MUTATION_HAS_LEARNING_PROGRESS',
      message: 'blocked'
    })

    expect(restoreTx.path_generation_runs.updateMany).toHaveBeenCalledTimes(1)
    expect(restoreTx.learning_paths.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        activeGenerationRunId: null,
        aiPromptTemplate: '{"before":true}',
        status: 'active'
      })
    }))
  })

  it('现有路径普通生成失败时恢复快照并保留失败 run 供重试', async () => {
    const restoreTx = {
      learning_paths: {
        findUnique: jest.fn().mockResolvedValue({
          activeGenerationRunId: 'new-run',
          aiPromptTemplate: '{"during":true}',
          status: 'generating'
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      path_generation_runs: {
        findUnique: jest.fn().mockResolvedValue({
          rollbackSnapshot: JSON.stringify({
            version: 1,
            path: {
              activeGenerationRunId: 'old-run',
              aiPromptTemplate: '{"before":true}',
              status: 'active',
              restoreStatus: true
            },
            supersededRun: null
          })
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    }
    mockPrisma.$transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => callback(restoreTx))

    await serviceWithPrivate.restorePathAfterMutationConflict(
      'path-1',
      'new-run',
      new Error('provider unavailable'),
      {
        runStatus: 'failed',
        retryAllowed: true,
        errorCode: 'PATH_GENERATION_CORE_FAILED'
      }
    )

    expect(restoreTx.path_generation_runs.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'failed',
        retryAllowed: true,
        errorCode: 'PATH_GENERATION_CORE_FAILED'
      })
    }))
    expect(restoreTx.learning_paths.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'path-1', activeGenerationRunId: 'new-run', status: 'generating' },
      data: expect.objectContaining({
        activeGenerationRunId: 'new-run',
        aiPromptTemplate: '{"before":true}',
        status: 'active'
      })
    }))
  })

  it('现有路径在生成期间已完成时只标记 run 失败，不回滚路径状态或提示词', async () => {
    const restoreTx = {
      learning_paths: {
        findUnique: jest.fn().mockResolvedValue({
          activeGenerationRunId: 'new-run',
          aiPromptTemplate: '{"progress":true}',
          status: 'completed'
        }),
        updateMany: jest.fn()
      },
      path_generation_runs: {
        findUnique: jest.fn().mockResolvedValue({
          rollbackSnapshot: JSON.stringify({
            version: 1,
            path: {
              activeGenerationRunId: null,
              aiPromptTemplate: '{"before":true}',
              status: 'active',
              restoreStatus: true
            },
            supersededRun: null
          })
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    }
    mockPrisma.$transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => callback(restoreTx))

    await serviceWithPrivate.restorePathAfterMutationConflict(
      'path-1',
      'new-run',
      new Error('provider unavailable'),
      {
        runStatus: 'failed',
        retryAllowed: true,
        errorCode: 'PATH_GENERATION_CORE_FAILED'
      }
    )

    expect(restoreTx.path_generation_runs.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'failed', retryAllowed: true })
    }))
    expect(restoreTx.learning_paths.updateMany).not.toHaveBeenCalled()
  })
})
