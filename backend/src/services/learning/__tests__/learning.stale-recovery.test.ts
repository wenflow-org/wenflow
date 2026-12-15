interface MockPrisma {
  path_generation_runs: {
    findMany: jest.Mock
    findFirst: jest.Mock
    updateMany: jest.Mock
  }
  learning_paths: {
    findUnique: jest.Mock
    findMany: jest.Mock
    updateMany: jest.Mock
  }
  milestones: {
    findMany: jest.Mock
    findFirst: jest.Mock
    count: jest.Mock
  }
  $transaction: jest.Mock
}

const mockPrisma: MockPrisma = {
  path_generation_runs: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    updateMany: jest.fn()
  },
  learning_paths: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    updateMany: jest.fn()
  },
  milestones: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    count: jest.fn()
  },
  $transaction: jest.fn()
}
const mockEnqueueCoreRecoveryJob = jest.fn()

// 本套件测的是 eager（一次性全量）恢复语义；渐进式默认开启后，空白未来阶段是正常状态，
// 这些断言不再适用。显式关掉开关，保留 eager 路径的回归覆盖。
process.env.PROGRESSIVE_STAGE_DESIGN = '0'

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}))
jest.mock('../learning-state.service', () => ({ __esModule: true, default: {} }))
jest.mock('../../achievements/achievement.service', () => ({ __esModule: true, default: {} }))
jest.mock('../../learner/LearnerSnapshotRefreshService', () => ({ learnerSnapshotRefreshService: {} }))
jest.mock('../../learner/DashboardGuidanceSnapshotService', () => ({
  dashboardGuidanceSnapshotService: { refreshInBackground: jest.fn() }
}))
jest.mock('../../learner/LearnerProjectionService', () => ({ learnerProjectionService: {} }))
jest.mock('../../learner/LearnerProgressService', () => ({ learnerProgressService: {} }))
jest.mock('../generation/core-recovery.jobs', () => ({
  enqueueCoreRecoveryJob: mockEnqueueCoreRecoveryJob
}))
jest.mock('../../../skills', () => ({ executeSkill: jest.fn() }))
jest.mock('../../../skills/path-task-design', () => ({ stageDesignerDefinition: {} }))
jest.mock('../../../skills/path-planning', () => ({ pathAgentDefinition: {} }))

import learningService from '../learning.service'

interface LearningServiceInternals {
  pathTemplateMemo?: { clear?: () => void }
  updatePathGenerationStatus: jest.Mock
  createAndClaimGenerationRun: jest.Mock
  queuePathEnrichmentRetry: jest.Mock
  queuePathEnrichmentAppend: jest.Mock
  getEnrichmentRetryReferenceTime: jest.Mock
  listEmptyMilestoneIds: jest.Mock
}

interface RetrySweepCandidate {
  id: string
  aiPromptTemplate: string | null
}

const internals = learningService as unknown as LearningServiceInternals

const dateShape = {
  asymmetricMatch: (value: unknown): boolean => value instanceof Date,
  toString: () => 'Any',
  getExpectedType: () => 'Date',
  toAsymmetricMatcher: () => 'Any<Date>'
}

describe('LearningService stale core recovery', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockPrisma.path_generation_runs.updateMany.mockResolvedValue({ count: 1 })
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      status: 'generating',
      activeGenerationRunId: 'run-1',
      _count: { milestones: 1 }
    })
    mockPrisma.learning_paths.updateMany.mockImplementation(async ({ where }: { where: { id?: string; status?: string } }) => {
      if (where.id !== 'path-1') return { count: 0 }
      const current = await mockPrisma.learning_paths.findUnique({ where: { id: where.id } })
      if (where.status && current?.status !== where.status) return { count: 0 }
      return { count: 1 }
    })
    ;(internals).pathTemplateMemo?.clear?.()
    mockPrisma.learning_paths.findMany.mockResolvedValue([])
    mockPrisma.milestones.findMany.mockResolvedValue([])
    mockPrisma.milestones.count.mockResolvedValue(0)
    mockPrisma.$transaction.mockImplementation(async (callback: (tx: MockPrisma) => Promise<unknown>) => callback(mockPrisma))
    jest.spyOn(internals, 'updatePathGenerationStatus').mockResolvedValue(undefined)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('restores a stale pre-existing core path without overwriting its legacy prompt', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([
      staleRun({ createdPlaceholder: false }, {
        status: 'active',
        aiPromptTemplate: '{"legacy":true}'
      })
    ])

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(1)

    expect(mockPrisma.path_generation_runs.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'failed',
        retryAllowed: true,
        errorCode: 'GENERATION_LEASE_EXPIRED'
      })
    }))
    expect(mockPrisma.learning_paths.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'path-1', activeGenerationRunId: 'run-1', status: 'generating' },
      data: expect.objectContaining({
        status: 'active',
        aiPromptTemplate: '{"legacy":true}'
      })
    }))
    expect((internals).updatePathGenerationStatus).not.toHaveBeenCalled()
  })

  it('keeps a stale newly-created placeholder failed', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([
      staleRun({ createdPlaceholder: true }, {
        status: 'generating',
        aiPromptTemplate: null
      })
    ])

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(1)

    expect((internals).updatePathGenerationStatus).toHaveBeenCalledWith(
      'path-1',
      { core: 'failed', lastError: 'GENERATION_LEASE_EXPIRED' },
      'run-1',
      'failed'
    )
    expect(mockPrisma.learning_paths.updateMany).toHaveBeenCalledWith({
      where: { id: 'path-1', activeGenerationRunId: 'run-1', status: 'generating' },
      data: { status: 'failed', updatedAt: dateShape }
    })
  })

  it('propagates placeholder provenance into an automatic replacement run', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([
      staleRun({ createdPlaceholder: false }, {
        status: 'active',
        aiPromptTemplate: '{"legacy":true}'
      }, 1)
    ])
    jest.spyOn(internals, 'createAndClaimGenerationRun').mockResolvedValue({ id: 'replacement-run' })

    await learningService.recoverStaleGeneratingPaths()

    // 重试随 durable payload 落库（handler 在执行时反序列化），不再把闭包丢进进程内存
    expect(mockEnqueueCoreRecoveryJob).toHaveBeenCalledWith(expect.objectContaining({
      pathId: 'path-1',
      runId: 'replacement-run',
      data: expect.objectContaining({
        existingPathId: 'path-1',
        generationRunId: 'replacement-run',
        createdPlaceholder: false
      })
    }))
  })

  it('marks a stale run failed but preserves progress committed after generation began', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([
      staleRun({ createdPlaceholder: false }, {
        status: 'active',
        aiPromptTemplate: '{"legacy":true}'
      }, 1)
    ])
    const completedPath = {
      status: 'completed',
      activeGenerationRunId: 'run-1',
      _count: { milestones: 2 }
    }
    mockPrisma.learning_paths.findUnique.mockResolvedValue(completedPath)
    const createReplacement = jest.spyOn(internals, 'createAndClaimGenerationRun')

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(1)

    expect(mockPrisma.path_generation_runs.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'failed', retryAllowed: true })
    }))
    expect(mockPrisma.learning_paths.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'path-1', activeGenerationRunId: 'run-1', status: 'generating' }
    }))
    expect(completedPath).toEqual(expect.objectContaining({ status: 'completed' }))
    expect(createReplacement).not.toHaveBeenCalled()
    expect(mockEnqueueCoreRecoveryJob).not.toHaveBeenCalled()
  })

  it('preserves usable core content when an older run has no rollback snapshot', async () => {
    const run = staleRun({ createdPlaceholder: false }, {
      status: 'active',
      aiPromptTemplate: '{"legacy":true}'
    }, 1)
    run.rollbackSnapshot = null
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([run])
    const createReplacement = jest.spyOn(internals, 'createAndClaimGenerationRun')

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(1)

    expect((internals).updatePathGenerationStatus).not.toHaveBeenCalled()
    expect(mockPrisma.learning_paths.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'path-1' }),
      data: expect.objectContaining({ status: 'failed' })
    }))
    expect(createReplacement).not.toHaveBeenCalled()
    expect(mockEnqueueCoreRecoveryJob).not.toHaveBeenCalled()
  })

  it('scans all active generated paths for stage-design retries', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([])
    mockPrisma.learning_paths.findMany.mockResolvedValue([])

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(0)

    expect(mockPrisma.learning_paths.findMany.mock.calls[0][0]).not.toHaveProperty('take')
  })

  it('#238：generating + 非空 activeRun，但 run 已 succeeded → 回收为 active', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([])
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      { id: 'path-1', activeGenerationRun: { id: 'run-1', status: 'succeeded', phase: 'stageDesign', finishedAt: null } }
    ])
    mockPrisma.milestones.count.mockResolvedValue(12)

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(1)

    // 语义订正（#238 续）：终态集合补上 'failed' —— 租约分支对 stageDesign 只写 _generation，
    // 进程崩溃导致的 lease 过期同样把行留在 generating，漏掉 failed 就还是死局。
    expect(mockPrisma.learning_paths.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: 'generating',
        activeGenerationRunId: { not: null },
        activeGenerationRun: { status: { in: ['succeeded', 'cancelled', 'failed'] } }
      })
    }))
    expect(mockPrisma.learning_paths.updateMany).toHaveBeenCalledWith({
      where: { id: 'path-1', status: 'generating', activeGenerationRunId: 'run-1' },
      data: { status: 'active', updatedAt: dateShape }
    })
  })

  it('#238：终态 run 但一个里程碑都没有 → 回收为 failed（空壳不谎称可学）', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([])
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      { id: 'path-1', activeGenerationRun: { id: 'run-1', status: 'cancelled', phase: 'core', finishedAt: null } }
    ])
    mockPrisma.milestones.count.mockResolvedValue(0)

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(1)

    expect(mockPrisma.learning_paths.updateMany).toHaveBeenCalledWith({
      where: { id: 'path-1', status: 'generating', activeGenerationRunId: 'run-1' },
      data: { status: 'failed', updatedAt: dateShape }
    })
  })

  it('#238：stageDesign 租约过期（run=failed）且骨架已有里程碑 → 复位 active', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([])
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      { id: 'path-1', activeGenerationRun: { id: 'run-1', status: 'failed', phase: 'stageDesign', finishedAt: null } }
    ])
    mockPrisma.milestones.count.mockResolvedValue(6)

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(1)

    expect(mockPrisma.learning_paths.updateMany).toHaveBeenCalledWith({
      where: { id: 'path-1', status: 'generating', activeGenerationRunId: 'run-1' },
      data: { status: 'active', updatedAt: dateShape }
    })
  })

  it('#238：core run 失败但库里还留着旧里程碑 → 仍落 failed（主结构没成，不得谎称可学）', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([])
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      { id: 'path-1', activeGenerationRun: { id: 'run-1', status: 'failed', phase: 'core', finishedAt: null } }
    ])
    mockPrisma.milestones.count.mockResolvedValue(5)

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(1)

    expect(mockPrisma.learning_paths.updateMany).toHaveBeenCalledWith({
      where: { id: 'path-1', status: 'generating', activeGenerationRunId: 'run-1' },
      data: { status: 'failed', updatedAt: dateShape }
    })
  })

  it('#238：run 刚刚终结（60s 宽限内）→ 本轮不动，避免与收尾事务抢写', async () => {
    mockPrisma.path_generation_runs.findMany.mockResolvedValue([])
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      {
        id: 'path-1',
        activeGenerationRun: {
          id: 'run-1',
          status: 'succeeded',
          phase: 'stageDesign',
          finishedAt: new Date(Date.now() - 10 * 1000)
        }
      }
    ])
    mockPrisma.milestones.count.mockResolvedValue(12)

    await expect(learningService.recoverStaleGeneratingPaths()).resolves.toBe(0)

    expect(mockPrisma.learning_paths.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'active' })
    }))
  })

  it('P4：预检失败也会把重试计数落库（修复每分钟无限重试）', async () => {
    setRetrySweepCandidate(stageDesignCandidate())
    const queue = jest.spyOn(internals, 'queuePathEnrichmentRetry')
      .mockRejectedValue(Object.assign(new Error('阶段任务生成失败'), { code: 'STAGE_DESIGN_TMP' }))

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(0)

    expect(queue).toHaveBeenCalledTimes(1)
    expect((internals).updatePathGenerationStatus).toHaveBeenCalledWith(
      'path-1',
      expect.objectContaining({ stageDesignRetryCount: 1 })
    )
  })

  it('P4：不可自愈的路径变更冲突直接把重试次数顶到上限，终止自动重试', async () => {
    setRetrySweepCandidate(stageDesignCandidate())
    jest.spyOn(internals, 'queuePathEnrichmentRetry')
      .mockRejectedValue(Object.assign(new Error('相关学习内容已有已完成课堂记录，不能删除或覆盖'), {
        code: 'PATH_MUTATION_HAS_COMPLETED_TEACHING_EVIDENCE',
        status: 409
      }))

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(0)

    expect((internals).updatePathGenerationStatus).toHaveBeenCalledWith(
      'path-1',
      expect.objectContaining({ stageDesignRetryCount: 3 })
    )
  })

  it('P4：计数已达上限后不再触发新的重试（无新重试调用/无新日志）', async () => {
    setRetrySweepCandidate(stageDesignCandidate({ stageDesignRetryCount: 3 }))
    const queue = jest.spyOn(internals, 'queuePathEnrichmentRetry')

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(0)

    expect(queue).not.toHaveBeenCalled()
    expect((internals).updatePathGenerationStatus).not.toHaveBeenCalled()
  })

  it('报告 #52：排队撞瞬时 DB 故障（P1008）→ 预算与退避档位不消耗，参照时间保持原值', async () => {
    const candidate = setRetrySweepCandidate(stageDesignCandidate())
    jest.spyOn(internals, 'getEnrichmentRetryReferenceTime').mockReturnValue(0)
    jest.spyOn(internals, 'queuePathEnrichmentRetry').mockRejectedValue(
      Object.assign(
        new Error('Operations timed out after `N/A`. The database failed to respond to a query'),
        { code: 'P1008' }
      )
    )

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(0)

    const patch = (internals).updatePathGenerationStatus.mock.calls[0][1]
    // 一次从未真正发出的重试不得消费预算/推进退避
    expect(patch).not.toHaveProperty('stageDesignRetryCount')
    expect(patch).not.toHaveProperty('lastStageDesignRetryAt')
    // 时间门参照点保持原失败时间 → 下一轮轮询按原档位立即重试
    const originalUpdatedAt = JSON.parse(String(candidate.aiPromptTemplate))._generation.updatedAt
    expect(patch.updatedAt).toBe(originalUpdatedAt)
  })

  it('报告 #52：单路径处理失败（DB 查询超时）不再拖垮整轮——其余路径照常重试', async () => {
    const broken = { ...stageDesignCandidate(), id: 'path-broken', activeGenerationRunId: 'run-broken' }
    const healthy = stageDesignCandidate()
    mockPrisma.learning_paths.findMany.mockResolvedValue([broken, healthy])
    mockPrisma.learning_paths.findUnique.mockImplementation(async ({ where }: { where?: { id?: string } }) => {
      const byId: Record<string, { aiPromptTemplate?: string | null }> = { 'path-broken': broken, 'path-1': healthy }
      return { aiPromptTemplate: byId[where?.id ?? '']?.aiPromptTemplate ?? null }
    })
    mockPrisma.path_generation_runs.findFirst
      .mockRejectedValueOnce(Object.assign(new Error('Operations timed out'), { code: 'P1008' }))
      .mockResolvedValue(null)
    jest.spyOn(internals, 'getEnrichmentRetryReferenceTime').mockReturnValue(0)
    const queue = jest.spyOn(internals, 'queuePathEnrichmentRetry')
      .mockResolvedValue({ retryCount: 1, runId: 'run-2' })

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(1)

    expect(queue).toHaveBeenCalledTimes(1)
    expect(queue.mock.calls[0][0]).toMatchObject({ id: 'path-1' })
  })

  it('追加式自愈：replace 不可用（课堂证据永久冲突）但存在空白阶段 → 走追加通道', async () => {
    const recent = new Date().toISOString()
    const pendingCandidate = {
      ...stageDesignCandidate(),
      // pending + 刚更新 → resolveGenerationRetry 不 allowed（既非 failed 也非 stale）
      aiPromptTemplate: JSON.stringify({ _generation: { stageDesign: 'pending', updatedAt: recent } }),
      updatedAt: new Date(recent)
    }
    setRetrySweepCandidate(pendingCandidate)
    jest.spyOn(internals, 'getEnrichmentRetryReferenceTime').mockReturnValue(0)
    jest.spyOn(internals, 'listEmptyMilestoneIds').mockResolvedValue(['ms-1'])
    const append = jest.spyOn(internals, 'queuePathEnrichmentAppend')
      .mockResolvedValue({ retryCount: 1, runId: 'run-append' })
    const replace = jest.spyOn(internals, 'queuePathEnrichmentRetry')

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(1)

    expect(append).toHaveBeenCalledWith(expect.objectContaining({ id: 'path-1' }), expect.anything(), ['ms-1'], false)
    expect(replace).not.toHaveBeenCalled()
  })

  it('追加式自愈：replace 预算已被顶满但仍有空白阶段 → 改用追加通道（真实卡死路径场景）', async () => {
    setRetrySweepCandidate(stageDesignCandidate({ stageDesignRetryCount: 3 }))
    jest.spyOn(internals, 'getEnrichmentRetryReferenceTime').mockReturnValue(0)
    jest.spyOn(internals, 'listEmptyMilestoneIds').mockResolvedValue(['ms-1', 'ms-2'])
    const append = jest.spyOn(internals, 'queuePathEnrichmentAppend')
      .mockResolvedValue({ retryCount: 1, runId: 'run-append' })
    const replace = jest.spyOn(internals, 'queuePathEnrichmentRetry')

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(1)

    expect(append).toHaveBeenCalledWith(expect.objectContaining({ id: 'path-1' }), expect.anything(), ['ms-1', 'ms-2'], false)
    expect(replace).not.toHaveBeenCalled()
  })

  it('追加式自愈：没有空白阶段时不触发（保留原"不可自愈则放弃"语义）', async () => {
    const recent = new Date().toISOString()
    mockPrisma.learning_paths.findMany.mockResolvedValue([{
      ...stageDesignCandidate(),
      aiPromptTemplate: JSON.stringify({ _generation: { stageDesign: 'pending', updatedAt: recent } }),
      updatedAt: new Date(recent)
    }])
    jest.spyOn(internals, 'listEmptyMilestoneIds').mockResolvedValue([])
    const append = jest.spyOn(internals, 'queuePathEnrichmentAppend')

    await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(0)

    expect(append).not.toHaveBeenCalled()
  })

  it('渐进式：生成在途时轮询不得追加——60s 轮询不能顶掉正在跑的 stageDesign run（2026-11-21 双跑实测）', async () => {
    process.env.PROGRESSIVE_STAGE_DESIGN = '1'
    try {
      const recent = new Date().toISOString()
      const candidate = {
        ...stageDesignCandidate(),
        // stageDesign processing + 刚更新 → 在途判定成立（run 活跃未过期、processing 未 stale）
        aiPromptTemplate: JSON.stringify({ _generation: { stageDesign: 'processing', updatedAt: recent } }),
        activeGenerationRunId: 'run-in-flight',
        updatedAt: new Date(recent)
      }
      setRetrySweepCandidate(candidate)
      mockPrisma.path_generation_runs.findFirst.mockResolvedValue({
        id: 'run-in-flight',
        phase: 'stageDesign',
        status: 'processing',
        leaseExpiresAt: new Date(Date.now() + 5 * 60 * 1000)
      })
      // 渐进目标：最早未完成阶段还没有子任务（设计在途、子任务收尾才落库）
      mockPrisma.milestones.findMany.mockResolvedValue([{ id: 'ms-next', stageNumber: 2, status: 'active', subtasks: [] }])
      const append = jest.spyOn(internals, 'queuePathEnrichmentAppend')
      const replace = jest.spyOn(internals, 'queuePathEnrichmentRetry')

      await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(0)

      expect(append).not.toHaveBeenCalled()
      expect(replace).not.toHaveBeenCalled()
    } finally {
      process.env.PROGRESSIVE_STAGE_DESIGN = '0'
    }
  })

  it('渐进式：在途 run 已过期（租约超时）→ 追加自愈照常生效', async () => {
    process.env.PROGRESSIVE_STAGE_DESIGN = '1'
    try {
      const oldIso = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const candidate = {
        ...stageDesignCandidate(),
        aiPromptTemplate: JSON.stringify({ _generation: { stageDesign: 'processing', updatedAt: oldIso } }),
        activeGenerationRunId: 'run-stale',
        updatedAt: new Date(oldIso)
      }
      setRetrySweepCandidate(candidate)
      mockPrisma.path_generation_runs.findFirst.mockResolvedValue({
        id: 'run-stale',
        phase: 'stageDesign',
        status: 'processing',
        leaseExpiresAt: new Date(Date.now() - 60 * 1000)
      })
      mockPrisma.milestones.findMany.mockResolvedValue([{ id: 'ms-next', stageNumber: 2, status: 'active', subtasks: [] }])
      jest.spyOn(internals, 'getEnrichmentRetryReferenceTime').mockReturnValue(0)
      const append = jest.spyOn(internals, 'queuePathEnrichmentAppend')
        .mockResolvedValue({ retryCount: 1, runId: 'run-append' })

      await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(1)

      expect(append).toHaveBeenCalledWith(expect.objectContaining({ id: 'path-1' }), expect.anything(), ['ms-next'], true)
    } finally {
      process.env.PROGRESSIVE_STAGE_DESIGN = '0'
    }
  })

  it('渐进式：无在途生成且下一阶段空白 → 轮询追加自愈照常补齐', async () => {
    process.env.PROGRESSIVE_STAGE_DESIGN = '1'
    try {
      const oldIso = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const candidate = {
        ...stageDesignCandidate(),
        aiPromptTemplate: JSON.stringify({ _generation: { stageDesign: 'failed', stageDesignRetryCount: 3, updatedAt: oldIso } }),
        activeGenerationRunId: null,
        updatedAt: new Date(oldIso)
      }
      setRetrySweepCandidate(candidate)
      mockPrisma.path_generation_runs.findFirst.mockResolvedValue(null)
      mockPrisma.milestones.findMany.mockResolvedValue([{ id: 'ms-next', stageNumber: 2, status: 'active', subtasks: [] }])
      jest.spyOn(internals, 'getEnrichmentRetryReferenceTime').mockReturnValue(0)
      const append = jest.spyOn(internals, 'queuePathEnrichmentAppend')
        .mockResolvedValue({ retryCount: 1, runId: 'run-append' })
      const replace = jest.spyOn(internals, 'queuePathEnrichmentRetry')

      await expect(learningService.retryEligibleFailedPathPreparations()).resolves.toBe(1)

      expect(append).toHaveBeenCalledWith(expect.objectContaining({ id: 'path-1' }), expect.anything(), ['ms-next'], true)
      expect(replace).not.toHaveBeenCalled()
    } finally {
      process.env.PROGRESSIVE_STAGE_DESIGN = '0'
    }
  })
})

function stageDesignCandidate(overrides: { stageDesignRetryCount?: number } = {}) {
  const oldIso = new Date(Date.now() - 10 * 60 * 1000).toISOString()
  return {
    id: 'path-1',
    status: 'active',
    userId: 'user-1',
    title: 't',
    name: 't',
    description: 'd',
    subject: 's',
    deadline: null,
    deadlineText: null,
    aiPromptTemplate: JSON.stringify({
      _generation: {
        stageDesign: 'failed',
        stageDesignRetryCount: overrides.stageDesignRetryCount ?? 0,
        updatedAt: oldIso
      }
    }),
    activeGenerationRunId: null,
    updatedAt: new Date(oldIso)
  }
}

/** 扫描夹具 + 按需模板读同步喂（2026-10-04 性能批：轮询不再携带 aiPromptTemplate 大列，
 *  retryOnePreparedPath 经 getPathTemplateMemoized 单行读取模板） */
function setRetrySweepCandidate(candidate: RetrySweepCandidate) {
  mockPrisma.learning_paths.findMany.mockResolvedValue([candidate])
  mockPrisma.learning_paths.findUnique.mockResolvedValue({ aiPromptTemplate: candidate.aiPromptTemplate })
  return candidate
}

function staleRun(
  input: Record<string, unknown>,
  path: { status: string; aiPromptTemplate: string | null },
  attempt = 3
) {
  return {
    id: 'run-1',
    learningPathId: 'path-1',
    phase: 'core',
    attempt,
    inputSnapshot: JSON.stringify({
      userId: 'user-1',
      description: 'existing goal',
      ...input
    }),
    // 夹具默认带快照；个别用例要显式置 null（无快照回落路径），故标注为可空
    rollbackSnapshot: JSON.stringify({
      version: 1,
      path: {
        activeGenerationRunId: null,
        status: path.status,
        aiPromptTemplate: path.aiPromptTemplate,
        restoreStatus: true
      },
      supersededRun: null
    }) as string | null,
    learningPath: { activeGenerationRunId: 'run-1' }
  }
}
