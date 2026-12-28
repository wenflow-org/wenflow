/** Autopilot 全自动模式单测：终点=Path 全部完成，可重试/可恢复/可停止 */
const mockSessionFindUnique = jest.fn()
const mockSessionFindMany = jest.fn()
const mockSessionUpdate = jest.fn()
const mockLeaseFindMany = jest.fn()
const mockLeaseDeleteMany = jest.fn()
const mockRunLeasedExclusive = jest.fn(async (_sessionId: string, work: () => Promise<unknown>) => work())
const mockExecuteSingleStep = jest.fn()
const mockWaitForPathReady = jest.fn()
const mockResolvePathReview = jest.fn()
const mockExecuteAutoLearning = jest.fn()
const mockRestartLearningPhase = jest.fn()
const mockRunCommand = jest.fn()
const mockAutoStep = jest.fn()

// #171 实例 2：writeState 改为事务内读改写（与 assisted-shared 同范式）。
// 这里把 $transaction 直通到同一组 mock，测试仍按「读到的 stageResults → 写回的 stageResults」断言。
interface TransactionClient {
  virtual_sessions: {
    findUnique: (...args: unknown[]) => unknown
    findMany: (...args: unknown[]) => unknown
    update: (...args: unknown[]) => unknown
  }
}

const transactionClient: TransactionClient = {
  virtual_sessions: {
    findUnique: (...args: unknown[]) => mockSessionFindUnique(...args),
    findMany: (...args: unknown[]) => mockSessionFindMany(...args),
    update: (...args: unknown[]) => mockSessionUpdate(...args)
  }
}
const mockTransaction = jest.fn(async (fn: (client: TransactionClient) => unknown, _opts?: unknown) => fn(transactionClient))
jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_sessions: {
      findUnique: (...args: unknown[]) => mockSessionFindUnique(...args),
      findMany: (...args: unknown[]) => mockSessionFindMany(...args),
      update: (...args: unknown[]) => mockSessionUpdate(...args)
    },
    virtual_experiment_leases: {
      findMany: (...args: unknown[]) => mockLeaseFindMany(...args),
      deleteMany: (...args: unknown[]) => mockLeaseDeleteMany(...args)
    },
    $transaction: (fn: (client: TransactionClient) => unknown, opts?: unknown) => mockTransaction(fn, opts)
  }
}))
jest.mock('../coordinators/simulation.coordinator', () => ({
  __esModule: true,
  default: {
    runLeasedExclusive: mockRunLeasedExclusive,
    executeSingleStep: mockExecuteSingleStep,
    waitForPathReady: mockWaitForPathReady,
    resolvePathReview: mockResolvePathReview,
    executeAutoLearning: mockExecuteAutoLearning,
    restartLearningPhase: mockRestartLearningPhase
  }
}))
jest.mock('../blackbox-runner', () => ({
  __esModule: true,
  default: {
    runCommand: mockRunCommand,
    autoStep: mockAutoStep,
    observe: jest.fn()
  }
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}))
// M-15：模拟钟解析整体 mock（真实实现会连带拉起 settings/repo 依赖，解析链由
// modules/virtual-lab/services/__tests__/simulation-clock-resolver.test.ts 专测）
const mockResolveSessionSimulatedNow = jest.fn()
jest.mock('../services/simulation-clock-resolver', () => ({
  __esModule: true,
  resolveSessionSimulatedNow: (...args: unknown[]) => mockResolveSessionSimulatedNow(...args),
}))

// 并发设置固定为测试值，禁止本套件加载 system 库配置或读取运行时凭据。
jest.mock('../services/virtual-lab-settings.service', () => ({
  DEFAULT_AUTOPILOT_CONCURRENCY_LIMIT: 10,
  getRuntimeVirtualLabSettings: jest.fn(async () => ({ autopilotConcurrencyLimit: 10 })),
}))

import { AutopilotService, AutopilotConflictError, AutopilotTerminalError, isRecoverableLearnError } from '../autopilot.service'

interface SessionRecord {
  id: string
  userId: string
  status: string
  currentStage: string
  learningPathId: string | null
  stageResults: string
  logs: string
  completedTasks?: number
  virtual_learner_profiles: {
    id: string
    userId: string
    profile: string
    learningGoal: string
    knowledgeLevel: string
    knownConcepts: string
    struggleConcepts: string
    personalityTraits: string
  }
  [key: string]: unknown
}

interface RunCommandOptions {
  kind?: string
  commandId?: string
  [key: string]: unknown
}

function serviceInternals(target: AutopilotService) {
  return target as unknown as {
    runningSessions: Set<string>
    writeState: (sessionId: string, patch: Record<string, unknown>) => Promise<void>
    countStep: (sessionId: string) => Promise<void>
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('AutopilotService 全自动模式', () => {
  let service: AutopilotService
  let sessionRecord: SessionRecord

  const buildSession = (stage: string, status = 'running', extraStageResults: Record<string, unknown> = {}) => ({
    id: 's1',
    userId: 'u1',
    status,
    currentStage: stage,
    learningPathId: stage === 'teaching' ? 'p1' : null,
    stageResults: JSON.stringify(extraStageResults),
    logs: '[]',
    virtual_learner_profiles: {
      id: 'vp1',
      userId: 'u1',
      profile: '{}',
      learningGoal: '测试目标',
      knowledgeLevel: 'beginner',
      knownConcepts: '[]',
      struggleConcepts: '[]',
      personalityTraits: '{}'
    }
  })

  const autopilotOf = () => JSON.parse(sessionRecord.stageResults).autopilot || null

  async function waitTerminal(timeoutMs = 3000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const st = autopilotOf()
      if (st && !['running', 'idle'].includes(st.status)) return st
      await wait(20)
    }
    throw new Error('autopilot 未在预期时间内到达终态: ' + JSON.stringify(autopilotOf()))
  }

  beforeEach(() => {
    jest.clearAllMocks()
    service = new AutopilotService()
    sessionRecord = buildSession('goal')
    mockSessionFindUnique.mockImplementation(async () => sessionRecord)
    mockSessionUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) sessionRecord[key] = value
      }
      return sessionRecord
    })
    // 默认 pause 立即放行（避免 1.5s 真实等待拖慢测试）
    jest.spyOn(service as unknown as { pause: () => Promise<void> }, 'pause').mockResolvedValue(undefined)
  })

  it('终态会话拒绝启动', async () => {
    sessionRecord = buildSession('teaching', 'completed')
    await expect(service.start('s1')).rejects.toBeInstanceOf(AutopilotTerminalError)
    expect(mockSessionUpdate).not.toHaveBeenCalled()
  })

  it('同一会话已有运行中的全自动时拒绝启动', async () => {
    sessionRecord = buildSession('goal', 'running', { autopilot: { status: 'running' } })
    await expect(service.start('s1')).rejects.toBeInstanceOf(AutopilotConflictError)
  })

  /* 2026-12-10 走查：点「暂停」后马上点「继续」。
     stop() 只置 stopRequested，循环要到下一个安全点才 markStopped（实测最长十几秒）；
     这段窗口里 runningSessions 仍持有会话，旧逻辑抛 409「已有全自动运行在进行中」——
     运营看到的是「暂停成功、继续失败」，只能等。正确语义是取消待停止标志、沿用现有循环，
     绝不能另起一条（两条循环会同时推同一会话）。 */
  it('暂停后立即继续：取消待停止标志并复用现有运行，不报冲突', async () => {
    sessionRecord = buildSession('teaching', 'running', {
      autopilot: { status: 'running', stopRequested: true, target: 'stage', mode: 'assisted' }
    })
    ;serviceInternals(service).runningSessions.add('s1')
    const result = await service.start('s1', { target: 'final' })
    // 沿用原运行的目标：继续不能改已开跑循环的 target
    expect(result).toMatchObject({ resumed: true, target: 'stage', mode: 'assisted' })
    expect(autopilotOf()).toMatchObject({ status: 'running', stopRequested: false })
    expect(autopilotOf().heartbeatAt).toBeTruthy()
    // 复用而不是重启：没有重新写 startedAt/steps 这类启动字段
    expect(mockSessionUpdate).toHaveBeenCalledTimes(1)
  })

  it('继续只取消「本进程持有」的待停止：跨进程运行中仍按冲突处理', async () => {
    sessionRecord = buildSession('teaching', 'running', {
      autopilot: { status: 'running', stopRequested: true }
    })
    await expect(service.start('s1')).rejects.toBeInstanceOf(AutopilotConflictError)
  })

  /**
   * #171 实例 2 回归：`writeState` 必须走事务，且只替换 `autopilot` 顶层键。
   *
   * 病灶：原实现是**租约外**的 findUnique → 改 autopilot → 整列 update。会话租约只互斥
   * autopilot 循环，不阻挡其它写者（assisted-shared 的合并/删除、教学回合写 teaching 等），
   * 旧快照整列回写会把这些写入连带回滚。
   *
   * 本用例能钉住两层：① 读改写确实经过 `$transaction`（改回非事务形态即红）；
   * ② 写回只动 `autopilot`，同一次写入携带的其它键（path_review / teaching）原样保留。
   * 不写「读之后、写之前第三方写入不被丢」的断言——那种时序在读写分离时同样会丢，
   * 属写序列化范畴，mock 区分不出新旧实现，写了就是虚假断言。
   */
  it('#171-2：writeState 走事务且只替换 autopilot，其它键原样保留', async () => {
    sessionRecord = buildSession('goal', 'running', {
      autopilot: { status: 'idle' },
      path_review: { status: 'accepted', reviewedAt: '2026-11-07T00:00:00.000Z' },
      teaching: { sessionId: 't1' },
    })

    await serviceInternals(service).writeState('s1', { status: 'running' })

    expect(mockTransaction).toHaveBeenCalled()
    const written = JSON.parse(sessionRecord.stageResults)
    expect(written.autopilot.status).toBe('running')
    expect(written.autopilot.heartbeatAt).toBeTruthy()
    expect(written.path_review.reviewedAt).toBe('2026-11-07T00:00:00.000Z')
    expect(written.teaching.sessionId).toBe('t1')
  })

  it('stop 非运行中返回未接受', async () => {
    sessionRecord = buildSession('goal', 'running')
    const result = await service.stop('s1')
    expect(result.accepted).toBe(false)
  })

  it('并发已满：启动改为排队（不拒绝），可查位次并取消排队', async () => {
    // 占满并发槽（limit=10）
    for (let i = 0; i < 10; i += 1) serviceInternals(service).runningSessions.add(`fill-${i}`)
    sessionRecord = buildSession('goal')
    mockSessionFindUnique.mockImplementation(async () => sessionRecord)

    const res = await service.start('s1')
    expect(res.queued).toBe(true)
    expect(res.position).toBe(1)
    expect(autopilotOf().status).toBe('queued')
    expect(service.getConcurrencyStats().queued).toBe(1)

    // 排队中再次启动同会话 → 冲突
    await expect(service.start('s1')).rejects.toBeInstanceOf(AutopilotConflictError)

    // cancel queued
    const stopped = await service.stop('s1')
    expect(stopped.accepted).toBe(true)
    expect(autopilotOf().status).toBe('stopped')
    expect(service.getConcurrencyStats().queued).toBe(0)
  })

  it('启动对账：把进程重启后残留的 running/queued 僵尸状态收敛为 stopped（已暂停/可继续）', async () => {
    mockSessionFindMany.mockResolvedValue([
      { id: 'z1', stageResults: JSON.stringify({ autopilot: { status: 'running', stopRequested: false } }) },
      { id: 'z2', stageResults: JSON.stringify({ autopilot: { status: 'queued', queuePosition: 2 } }) },
      { id: 'z3', stageResults: JSON.stringify({ autopilot: { status: 'completed' } }) },
      { id: 'z4', stageResults: JSON.stringify({}) }
    ])
    const reconciled = await service.reconcileStaleRuns()
    expect(reconciled).toBe(2)
    // VLAB-01：非终态收敛为 stopped（列表/画像认它才是「已暂停/可继续」），不能再写 idle（会读成未运行）
    expect(mockSessionUpdate).toHaveBeenCalledTimes(2)
    const firstPatch = JSON.parse((mockSessionUpdate.mock.calls[0][0] as { data: { stageResults: string } }).data.stageResults)
    expect(firstPatch.autopilot.status).toBe('stopped')
    expect(String(firstPatch.autopilot.lastError)).toContain('进程重启已中断')
    expect(String(firstPatch.autopilot.lastError)).toContain('可继续运行')
  })

  it('对账：终态会话残留的 autopilot=running/queued 收敛为匹配终态（旧实现排除了终态会话，永久残留）', async () => {
    mockSessionFindMany.mockResolvedValue([
      { id: 'z1', status: 'failed', stageResults: JSON.stringify({ autopilot: { status: 'running' } }) },
      { id: 'z2', status: 'completed', stageResults: JSON.stringify({ autopilot: { status: 'queued', queuePosition: 1 } }) },
      { id: 'z3', status: 'abandoned', stageResults: JSON.stringify({ autopilot: { status: 'running' } }) }
    ])

    const reconciled = await service.reconcileStaleRuns()

    expect(reconciled).toBe(3)
    const statusOf = (i: number) => JSON.parse((mockSessionUpdate.mock.calls[i][0] as { data: { stageResults: string } }).data.stageResults).autopilot
    expect(statusOf(0).status).toBe('failed')
    expect(statusOf(1).status).toBe('completed')
    expect(statusOf(2).status).toBe('incomplete')
    // 终态收敛也要清掉排队位次与停止请求，避免前端显示矛盾
    expect(statusOf(1).queuePosition).toBeNull()
    expect(statusOf(0).stopRequested).toBe(false)
  })

  it('对账：进程内正在跑的会话被跳过（因此可安全周期执行）', async () => {
    mockSessionFindMany.mockResolvedValue([
      { id: 'live', status: 'running', stageResults: JSON.stringify({ autopilot: { status: 'running' } }) }
    ])
    ;serviceInternals(service).runningSessions.add('live')

    const reconciled = await service.reconcileStaleRuns()

    expect(reconciled).toBe(0)
    expect(mockSessionUpdate).not.toHaveBeenCalled()
    ;serviceInternals(service).runningSessions.delete('live')
  })

  it('对账：跨进程活运行（心跳新鲜）不被收敛（报告 #58——翻转会让 stop 失效）', async () => {
    mockSessionFindMany.mockResolvedValue([
      {
        id: 'foreign-live',
        status: 'running',
        stageResults: JSON.stringify({
          autopilot: { status: 'running', heartbeatAt: new Date(Date.now() - 30 * 1000).toISOString() }
        })
      }
    ])

    const reconciled = await service.reconcileStaleRuns()

    expect(reconciled).toBe(0)
    expect(mockSessionUpdate).not.toHaveBeenCalled()
  })

  it('周期对账：心跳陈旧（含旧版无心跳数据）的非终态残留收敛为 stopped（已暂停/可继续）', async () => {
    mockSessionFindMany.mockResolvedValue([
      {
        id: 'dead-run',
        status: 'running',
        stageResults: JSON.stringify({
          autopilot: { status: 'running', heartbeatAt: new Date(Date.now() - 30 * 60 * 1000).toISOString() }
        })
      },
      // 本改动之前写入的 running 状态没有 heartbeatAt → 按陈旧处理
      { id: 'legacy-run', status: 'running', stageResults: JSON.stringify({ autopilot: { status: 'running' } }) }
    ])

    const reconciled = await service.reconcileStaleRuns()

    expect(reconciled).toBe(2)
    const patch = JSON.parse((mockSessionUpdate.mock.calls[0][0] as { data: { stageResults: string } }).data.stageResults)
    expect(patch.autopilot.status).toBe('stopped')
    expect(String(patch.autopilot.lastError)).toContain('进程重启')
  })

  /* VLAB-01 根因：重启后 10 分钟仍显示运行中。启动恢复发生在拿到单实例锁之后、本进程
     runningSessions 必为空——DB 里心跳仅 16s 的 running 也只可能属于上一进程，必须立即收敛。
     多实例调试（WENFLOW_ALLOW_MULTI_INSTANCE=1）仍按心跳保护，避免掀翻另一实例的活循环。 */
  it('启动对账（startup=true）：心跳新鲜的 running 也立即收敛，不等 10 分钟阈值', async () => {
    mockSessionFindMany.mockResolvedValue([
      {
        id: 'fresh-zombie',
        status: 'running',
        stageResults: JSON.stringify({
          autopilot: { status: 'running', heartbeatAt: new Date(Date.now() - 16 * 1000).toISOString() }
        })
      }
    ])
    const reconciled = await service.reconcileStaleRuns({ startup: true })
    expect(reconciled).toBe(1)
    const patch = JSON.parse((mockSessionUpdate.mock.calls[0][0] as { data: { stageResults: string } }).data.stageResults)
    expect(patch.autopilot.status).toBe('stopped')
    expect(String(patch.autopilot.lastError)).toContain('进程重启已中断，可继续运行')
  })

  it('启动对账（startup=true）在 WENFLOW_ALLOW_MULTI_INSTANCE=1 时不吃新鲜心跳（保护别的实例）', async () => {
    const original = process.env.WENFLOW_ALLOW_MULTI_INSTANCE
    process.env.WENFLOW_ALLOW_MULTI_INSTANCE = '1'
    try {
      mockSessionFindMany.mockResolvedValue([
        {
          id: 'foreign-live',
          status: 'running',
          stageResults: JSON.stringify({
            autopilot: { status: 'running', heartbeatAt: new Date(Date.now() - 16 * 1000).toISOString() }
          })
        }
      ])
      expect(await service.reconcileStaleRuns({ startup: true })).toBe(0)
      expect(mockSessionUpdate).not.toHaveBeenCalled()
    } finally {
      if (original === undefined) delete process.env.WENFLOW_ALLOW_MULTI_INSTANCE
      else process.env.WENFLOW_ALLOW_MULTI_INSTANCE = original
    }
  })

  it('stop：跨进程活运行只写停止标志、不就地收口（报告 #58）', async () => {
    sessionRecord = buildSession('goal', 'running', {
      autopilot: { status: 'running', heartbeatAt: new Date(Date.now() - 20 * 1000).toISOString() }
    })
    mockSessionFindUnique.mockImplementation(async () => sessionRecord)

    const result = await service.stop('s1')

    expect(result.accepted).toBe(true)
    const state = autopilotOf()
    expect(state.stopRequested).toBe(true)
    // 不掀翻：状态仍是 running，等持有循环在下一个安全点自行收口
    expect(state.status).toBe('running')
  })

  it('stop：心跳陈旧的悬挂运行就地收口为 stopped', async () => {
    sessionRecord = buildSession('goal', 'running', { autopilot: { status: 'running' } })
    mockSessionFindUnique.mockImplementation(async () => sessionRecord)

    const result = await service.stop('s1')

    expect(result.accepted).toBe(true)
    expect(autopilotOf().status).toBe('stopped')
  })

  it('assisted 全链路：goal → path → 逐课 → 达到最终目标（completed）', async () => {
    mockExecuteSingleStep.mockImplementation(async () => {
      sessionRecord.currentStage = 'path'
      return { success: true, goalReady: true }
    })
    mockWaitForPathReady.mockResolvedValue({ ready: true })
    mockResolvePathReview.mockImplementation(async () => {
      sessionRecord.currentStage = 'teaching'
      return { success: true }
    })
    mockExecuteAutoLearning.mockImplementation(async () => {
      sessionRecord.status = 'completed'
      sessionRecord.currentStage = 'teaching'
      return { success: true, totalSteps: 6 }
    })

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(mockExecuteSingleStep).toHaveBeenCalledTimes(1)
    expect(mockWaitForPathReady).toHaveBeenCalled()
    expect(mockResolvePathReview).toHaveBeenCalledWith('s1', expect.objectContaining({ startLearning: true }))
    expect(mockExecuteAutoLearning).toHaveBeenCalledTimes(1)
    expect(final.steps).toBeGreaterThanOrEqual(3)
  })

  it('assisted：Goal 三次尝试仍不收敛 → failed', async () => {
    mockExecuteSingleStep.mockResolvedValue({ success: true, goalReady: false, error: '未收敛' })

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('failed')
    expect(mockExecuteSingleStep).toHaveBeenCalledTimes(60)
    expect(String(final.lastError)).toContain('未收敛')
  })

  it('assisted：学习者在 Goal 离场 → 自动驾驶立即停止，不再重跑告别回合', async () => {
    mockExecuteSingleStep.mockResolvedValue({
      success: true,
      goalReady: false,
      learnerEnded: true,
      learnerEndReason: 'leaving',
    })

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('stopped')
    expect(mockExecuteSingleStep).toHaveBeenCalledTimes(1)
    expect(String(final.lastError)).toContain('离场')
  })

  it('assisted：Goal 正常终局且不排课（answer-only/referral）→ 自动驾驶 completed', async () => {
    mockExecuteSingleStep.mockResolvedValue({
      success: true,
      goalReady: false,
      noPath: true,
    })

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(mockExecuteSingleStep).toHaveBeenCalledTimes(1)
  })

  it('assisted：单课可恢复失败自动 restart-learning 续跑，恢复上限后失败', async () => {
    mockExecuteSingleStep.mockImplementation(async () => {
      sessionRecord.currentStage = 'path'
      return { success: true, goalReady: true }
    })
    mockWaitForPathReady.mockResolvedValue({ ready: true })
    mockResolvePathReview.mockImplementation(async () => {
      sessionRecord.currentStage = 'teaching'
      return { success: true }
    })
    // 每次 executeAutoLearning 都报可恢复 provider 失败（会话保持 running）
    mockExecuteAutoLearning.mockResolvedValue({ success: false, error: 'provider timeout: upstream 503' })
    mockRestartLearningPhase.mockResolvedValue({ success: true })

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('failed')
    expect(mockRestartLearningPhase).toHaveBeenCalledTimes(3)
    expect(String(final.lastError)).toContain('恢复上限')
  })

  it('assisted：#154 解绑课堂（LEARN_CLASSROOM_UNBOUND）被识别为可恢复 → restart-learning 续跑，而非首发即失败', async () => {
    mockExecuteSingleStep.mockImplementation(async () => {
      sessionRecord.currentStage = 'path'
      return { success: true, goalReady: true }
    })
    mockWaitForPathReady.mockResolvedValue({ ready: true })
    mockResolvePathReview.mockImplementation(async () => {
      sessionRecord.currentStage = 'teaching'
      return { success: true }
    })
    // 协调层无绑定课堂时返回该 code（含「没有绑定教学会话」原文）
    mockExecuteAutoLearning.mockResolvedValue({ success: false, error: 'LEARN_CLASSROOM_UNBOUND: 当前 Learn 没有绑定教学会话' })
    mockRestartLearningPhase.mockResolvedValue({ success: true })

    await service.start('s1')
    const final = await waitTerminal()

    // 关键：被当成可恢复 → 走了 restart-learning；若仍不可恢复则一次都不会调用（对照下方 fatal 用例）
    expect(mockRestartLearningPhase).toHaveBeenCalled()
    expect(mockRestartLearningPhase.mock.calls.length).toBeGreaterThanOrEqual(1)
    // 达到恢复上限后按 autopilot 既有策略收口（bounded，非无界重启）
    expect(final.status).toBe('failed')
    expect(String(final.lastError)).toContain('恢复上限')
  })

  it('assisted：回合上限=分片边界，连续无进展触发看门狗（不重启）', async () => {
    mockExecuteSingleStep.mockImplementation(async () => {
      sessionRecord.currentStage = 'path'
      return { success: true, goalReady: true }
    })
    mockWaitForPathReady.mockResolvedValue({ ready: true })
    mockResolvePathReview.mockImplementation(async () => {
      sessionRecord.currentStage = 'teaching'
      return { success: true }
    })
    // 每片都跑满回合上限且无净进展 → 看门狗判定卡死
    mockExecuteAutoLearning.mockResolvedValue({ success: false, error: 'auto_turn_cap_exhausted：已自动推进 40 回合' })

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('incomplete')
    expect(mockRestartLearningPhase).not.toHaveBeenCalled()
    expect(String(final.lastError)).toContain('no_progress_watchdog')
  })

  it('assisted：分片有净进展则继续下一片，不判失败', async () => {
    mockExecuteSingleStep.mockImplementation(async () => {
      sessionRecord.currentStage = 'path'
      return { success: true, goalReady: true }
    })
    mockWaitForPathReady.mockResolvedValue({ ready: true })
    mockResolvePathReview.mockImplementation(async () => {
      sessionRecord.currentStage = 'teaching'
      return { success: true }
    })
    // 第一片跑满但任务推进（completedTasks 递增）→ 有进展，继续；第二片直接完成
    let chunk = 0
    mockExecuteAutoLearning.mockImplementation(async () => {
      chunk += 1
      if (chunk === 1) {
        sessionRecord.completedTasks = 1
        return { success: false, error: 'auto_turn_cap_exhausted：已自动推进 40 回合' }
      }
      sessionRecord.status = 'completed'
      return { success: true, totalSteps: 3 }
    })

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(mockRestartLearningPhase).not.toHaveBeenCalled()
  })

  it('assisted：单课不可恢复错误直接失败，不重启', async () => {
    mockExecuteSingleStep.mockImplementation(async () => {
      sessionRecord.currentStage = 'path'
      return { success: true, goalReady: true }
    })
    mockWaitForPathReady.mockResolvedValue({ ready: true })
    mockResolvePathReview.mockImplementation(async () => {
      sessionRecord.currentStage = 'teaching'
      return { success: true }
    })
    mockExecuteAutoLearning.mockResolvedValue({ success: false, error: 'fatal：教学设计不可恢复的结构错误' })

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('failed')
    expect(mockRestartLearningPhase).not.toHaveBeenCalled()
    expect(String(final.lastError)).toContain('不可恢复')
  })

  it('stop：运行中请求停止 → stopped 并保留会话可继续', async () => {
    mockExecuteSingleStep.mockImplementation(async () => {
      sessionRecord.currentStage = 'path'
      return { success: true, goalReady: true }
    })
    mockWaitForPathReady.mockResolvedValue({ ready: true, reason: '等待中' })
    mockResolvePathReview.mockImplementation(async () => {
      sessionRecord.currentStage = 'teaching'
      return { success: true }
    })
    mockExecuteAutoLearning.mockImplementation(async () => ({ success: true, totalSteps: 5 }))

    await service.start('s1')
    // 等待循环真正跑起来（至少写过 running 状态）
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && autopilotOf()?.status !== 'running') await wait(10)
    const stopped = await service.stop('s1')
    expect(stopped.accepted).toBe(true)

    const final = await waitTerminal()
    expect(final.status).toBe('stopped')
  })

  it('blackbox：created 会话经 final 真正执行 autoStep，并可停止后重新启动', async () => {
    sessionRecord = buildSession('goal', 'created', {
      experiment: { mode: 'blackbox-api' },
      blackbox: { control: {}, publicTrace: [{ observation: { stage: 'goal', availableActions: ['chat'] } }] },
    })
    mockRunCommand.mockImplementation(async (_options: unknown, work: () => Promise<unknown>) => ({ result: await work(), reused: false }))
    mockAutoStep.mockImplementation(async () => {
      await service.stop('s1')
      return { stage: 'goal' }
    })

    const started = await service.start('s1', { target: 'final' })
    expect(started).toMatchObject({ mode: 'blackbox', target: 'final' })
    expect((await waitTerminal()).status).toBe('stopped')
    expect(mockAutoStep).toHaveBeenCalledWith('s1', 'autopilot')
    expect(sessionRecord.status).toBe('created')

    mockAutoStep.mockImplementation(async () => {
      sessionRecord.status = 'completed'
      return { stage: 'completed' }
    })
    await service.start('s1', { target: 'final' })
    expect((await waitTerminal()).status).toBe('completed')
    expect(mockAutoStep).toHaveBeenCalledTimes(2)
  })

  it('blackbox：自动步进到实验完成的终态；可恢复失败用同一 commandId 续跑', async () => {
    sessionRecord = buildSession('goal', 'running', {
      experiment: { mode: 'blackbox-api' },
      blackbox: {
        control: {},
        publicTrace: [{ observation: { stage: 'goal', availableActions: ['chat'] } }]
      }
    })
    // 第一次 step：可恢复超时失败（out 端）→ 超时对账（observe 刷新，轨迹未前进）→ 第二次同 key 成功
    let stepCalls = 0
    mockRunCommand.mockImplementation(async (options: RunCommandOptions) => {
      if (options?.kind === 'observe') return { result: { stage: 'goal' }, reused: false }
      stepCalls += 1
      if (stepCalls === 1) throw new Error('timeout of 300000ms exceeded')
      if (stepCalls === 2) {
        sessionRecord.status = 'completed'
        return { result: { stage: 'completed' }, reused: false }
      }
      return { result: { stage: 'goal' }, reused: false }
    })
    mockAutoStep.mockResolvedValue({})

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    // 同 key 续跑：两次 step 调用使用同一 commandId（对账 observe 的 commandId 带时间戳，另算）
    const stepCommandIds = mockRunCommand.mock.calls
      .filter((call) => call[0]?.kind === 'step')
      .map((call) => call[0].commandId)
    expect(stepCommandIds.length).toBe(2)
    expect(stepCommandIds[0]).toBe(stepCommandIds[1])
  })

  it('blackbox：step 超时但对账发现副作用已生效 → 按已应用处理，不重打旧动作（u04 critical 回归）', async () => {
    sessionRecord = buildSession('teaching', 'running', {
      experiment: { mode: 'blackbox-api' },
      blackbox: {
        control: { teachingRevision: 3, taskId: 't1', completedTasks: 0 },
        publicTrace: [{ observation: { stage: 'teaching', availableActions: ['chat'] } }]
      }
    })
    let stepCalls = 0
    mockRunCommand.mockImplementation(async (options: RunCommandOptions) => {
      if (options?.kind === 'observe') {
        // 平台侧课堂已推进：刷新观察把新 teachingRevision 带回 stageResults
        const sr = JSON.parse(sessionRecord.stageResults)
        sr.blackbox.control.teachingRevision = (sr.blackbox.control.teachingRevision || 0) + 1
        sr.blackbox.publicTrace.push({ observation: { stage: 'teaching', availableActions: ['chat'] } })
        sessionRecord.stageResults = JSON.stringify(sr)
        return { result: { stage: 'teaching' }, reused: false }
      }
      stepCalls += 1
      if (stepCalls === 1) throw new Error('timeout of 300000ms exceeded')
      sessionRecord.status = 'completed'
      return { result: { stage: 'completed' }, reused: false }
    })
    mockAutoStep.mockResolvedValue({})

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    // 超时那次 step 没有被同 key 重打：两个 step commandId 不同（新的 stepIndex）
    const stepCommandIds = mockRunCommand.mock.calls
      .filter((call) => call[0]?.kind === 'step')
      .map((call) => call[0].commandId)
    expect(stepCommandIds.length).toBe(2)
    expect(stepCommandIds[0]).not.toBe(stepCommandIds[1])
    // 超时后做过对账刷新
    expect(mockRunCommand.mock.calls.some((call) => call[0]?.kind === 'observe')).toBe(true)
  })

  it('blackbox：不可恢复错误直接失败退出', async () => {
    sessionRecord = buildSession('goal', 'running', {
      experiment: { mode: 'blackbox-api' },
      blackbox: {
        control: {},
        publicTrace: [{ observation: { stage: 'goal', availableActions: ['chat'] } }]
      }
    })
    mockRunCommand.mockRejectedValue(new Error('当前 Observation 不允许 abandon 动作'))

    await service.start('s1')
    const final = await waitTerminal()

    expect(final.status).toBe('failed')
    expect(String(final.lastError)).toContain('不允许')
  })

  // ===== 阶段级（target=stage）：推进完当前阶段即停 =====

  it('assisted 阶段级：Goal 收敛即停（completedStage=goal，不再进入 Path）', async () => {
    mockExecuteSingleStep.mockResolvedValue({ success: true, goalReady: true })
    // 阶段级不调用后续阶段的方法
    mockWaitForPathReady.mockResolvedValue({ ready: true })
    mockResolvePathReview.mockResolvedValue({ success: true })

    await service.start('s1', { target: 'stage' })
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(final.target).toBe('stage')
    expect(final.completedStage).toBe('goal')
    expect(mockExecuteSingleStep).toHaveBeenCalledTimes(1)
    expect(mockResolvePathReview).not.toHaveBeenCalled()
  })

  it('assisted 阶段级：Teaching 完成本课即停（completedStage=teaching）', async () => {
    sessionRecord = buildSession('teaching', 'running')
    mockExecuteAutoLearning.mockResolvedValue({ success: true, totalSteps: 6 })

    await service.start('s1', { target: 'stage' })
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(final.completedStage).toBe('teaching')
    expect(mockExecuteAutoLearning).toHaveBeenCalledTimes(1)
  })

  it('A3-05：未显式传 maxTurns 时不落库默认 50，阶段级按画像预算 turnChunkPerLesson 透传', async () => {
    sessionRecord = buildSession('teaching', 'running')
    sessionRecord.virtual_learner_profiles.profile = JSON.stringify({ simulationBudget: { turnChunkPerLesson: 7 } })
    mockExecuteAutoLearning.mockResolvedValue({ success: true, totalSteps: 1 })

    await service.start('s1', { target: 'stage' })
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(autopilotOf().maxTurns).toBeUndefined()
    expect(mockExecuteAutoLearning).toHaveBeenCalledWith('s1', expect.objectContaining({ maxTurns: 7 }))
  })

  it('A3-05：显式 maxTurns 仍持久化并透传给本课', async () => {
    sessionRecord = buildSession('teaching', 'running')
    mockExecuteAutoLearning.mockResolvedValue({ success: true, totalSteps: 1 })

    await service.start('s1', { target: 'stage', maxTurns: 12 })
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(autopilotOf().maxTurns).toBe(12)
    expect(mockExecuteAutoLearning).toHaveBeenCalledWith('s1', expect.objectContaining({ maxTurns: 12 }))
  })

  it('A3-P2-05：countStep 事务内读最新状态递增，不覆盖并发写入的 stopRequested', async () => {
    sessionRecord = buildSession('teaching', 'running', {
      autopilot: { status: 'running', steps: 2, stopRequested: true }
    })

    await serviceInternals(service).countStep('s1')

    expect(autopilotOf()).toMatchObject({ status: 'running', steps: 3, stopRequested: true })
  })

  it('assisted 阶段级：Goal 三次不收敛 → failed', async () => {
    mockExecuteSingleStep.mockResolvedValue({ success: true, goalReady: false, error: '未收敛' })

    await service.start('s1', { target: 'stage' })
    const final = await waitTerminal()

    expect(final.status).toBe('failed')
    expect(mockExecuteSingleStep).toHaveBeenCalledTimes(60)
  })

  it('blackbox 阶段级：Goal 阶段推进到 Path 即停（completedStage=goal）', async () => {
    sessionRecord = buildSession('goal', 'running', {
      experiment: { mode: 'blackbox-api' },
      blackbox: {
        control: {},
        publicTrace: [{ observation: { stage: 'goal', availableActions: ['chat'] } }]
      }
    })
    mockAutoStep.mockResolvedValue({})
    // 一次 step 后观察推进到 path（阶段边界变化 → 阶段级达成）
    mockRunCommand.mockImplementation(async () => {
      const sr = JSON.parse(sessionRecord.stageResults)
      sr.blackbox.publicTrace.push({ observation: { stage: 'path', availableActions: ['abandon'] } })
      sessionRecord.stageResults = JSON.stringify(sr)
      return { result: { stage: 'path' }, reused: false }
    })

    await service.start('s1', { target: 'stage' })
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(final.completedStage).toBe('goal')
    expect(mockRunCommand).toHaveBeenCalledTimes(1)
  })

  it('blackbox 阶段级：Path 等待期间**主动刷新观察**，就绪即停（completedStage=path，不推 step）', async () => {
    sessionRecord = buildSession('path', 'running', {
      experiment: { mode: 'blackbox-api' },
      blackbox: {
        control: { learningPathId: 'p1' },
        publicTrace: [{ observation: { stage: 'path', availableActions: ['abandon'] } }]
      }
    })
    mockAutoStep.mockResolvedValue({})
    // 真实的 observe 会向 publicTrace 追加一条最新快照。这里模拟"路径生成完成后再刷新即就绪"：
    // 关键是由**服务自己**发起 observe（kind='observe'），而不是测试在 pause() 里替它造假。
    mockRunCommand.mockImplementation(async (options: RunCommandOptions) => {
      if (options?.kind === 'observe') {
        const sr = JSON.parse(sessionRecord.stageResults)
        sr.blackbox.publicTrace.push({ observation: { stage: 'path', availableActions: ['start_learning'] } })
        sessionRecord.stageResults = JSON.stringify(sr)
      }
      return { result: { stage: 'path' }, reused: false }
    })

    await service.start('s1', { target: 'stage' })
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(final.completedStage).toBe('path')
    // 等待超时前至少发生一次观察刷新（此前快照永不更新 → 死等 10 分钟）
    const observeCalls = mockRunCommand.mock.calls.filter((call) => call[0]?.kind === 'observe')
    expect(observeCalls.length).toBeGreaterThanOrEqual(1)
    // 等待期不得推进教学步
    expect(mockAutoStep).not.toHaveBeenCalled()
  })

  // ===== M-15（2026-10-29 夜间审计）：执行链绑实例模拟钟 =====
  // 模拟钟解析在 autopilot 测试里整体 mock（真实实现会连带拉起 settings/repo 依赖，
  // 其解析链由 simulation-clock-resolver.test.ts 专测）；本组只钉 wiring：
  // 解析出模拟时刻 → 整条执行链包进 runWithSimulatedClock；解析不出 → 行为零变化。
  it('M-15：实例启用日期模拟 → 执行链内读到模拟钟上下文', async () => {
    const { getSimulatedAsOf } = await import('../services/simulation-clock-context')
    mockResolveSessionSimulatedNow.mockResolvedValue(new Date('2026-10-03T15:59:59.999Z'))
    mockExecuteSingleStep.mockResolvedValue({ success: true, goalReady: true })
    const seen: Array<Date | null> = []
    const passthrough = mockRunLeasedExclusive.getMockImplementation()
    mockRunLeasedExclusive.mockImplementation(async (sessionId: string, work: () => Promise<unknown>) => {
      seen.push(getSimulatedAsOf())
      return passthrough!(sessionId, work)
    })

    try {
      await service.start('s1', { target: 'stage' })
      await waitTerminal()
    } finally {
      mockRunLeasedExclusive.mockImplementation(passthrough!)
    }

    expect(mockResolveSessionSimulatedNow).toHaveBeenCalledWith(
      sessionRecord,
      sessionRecord.virtual_learner_profiles
    )
    expect(seen.length).toBeGreaterThan(0)
    for (const asOf of seen) {
      expect(asOf?.toISOString()).toBe('2026-10-03T15:59:59.999Z')
    }
  })

  it('M-15：未启用日期模拟（解析 null）→ 执行链无模拟钟上下文（行为零变化）', async () => {
    const { getSimulatedAsOf } = await import('../services/simulation-clock-context')
    mockResolveSessionSimulatedNow.mockResolvedValue(null)
    mockExecuteSingleStep.mockResolvedValue({ success: true, goalReady: true })
    const seen: Array<Date | null> = []
    const passthrough = mockRunLeasedExclusive.getMockImplementation()
    mockRunLeasedExclusive.mockImplementation(async (sessionId: string, work: () => Promise<unknown>) => {
      seen.push(getSimulatedAsOf())
      return passthrough!(sessionId, work)
    })

    try {
      await service.start('s1', { target: 'stage' })
      const final = await waitTerminal()
      expect(final.status).toBe('completed')
    } finally {
      mockRunLeasedExclusive.mockImplementation(passthrough!)
    }

    expect(seen.length).toBeGreaterThan(0)
    for (const asOf of seen) {
      expect(asOf).toBeNull()
    }
  })
})
describe('isRecoverableLearnError（单课失败的可恢复口径）', () => {
  it('模拟学习者未返回 reply / learnerState 属瞬时失败，可续跑（与黑盒口径对齐）', () => {
    expect(isRecoverableLearnError('missing reply')).toBe(true)
    expect(isRecoverableLearnError('MISSING REPLY')).toBe(true)
    expect(isRecoverableLearnError('missing learnerState')).toBe(true)
  })

  it('上游超时 / 网络 / 学习会话未绑定仍可恢复', () => {
    expect(isRecoverableLearnError('API request timed out after 300000ms')).toBe(true)
    expect(isRecoverableLearnError('fetch failed')).toBe(true)
    expect(isRecoverableLearnError('LEARN_CLASSROOM_UNBOUND: 当前 Learn 没有绑定教学会话')).toBe(true)
  })

  it('非瞬时错误（内容/配置类）不可恢复，避免无限 restart-learning', () => {
    expect(isRecoverableLearnError('指定任务不存在')).toBe(false)
    expect(isRecoverableLearnError('学习路径不存在')).toBe(false)
    expect(isRecoverableLearnError('')).toBe(false)
  })
})

describe('clearOrphanedLeases（进程重启残留租约）', () => {
  const service = new AutopilotService()
  const staleHb = new Date(Date.now() - 11 * 60_000).toISOString()
  const freshHb = new Date(Date.now() - 30_000).toISOString()
  const session = (id: string, status: string, ap: Record<string, unknown>) => ({
    id,
    status,
    stageResults: JSON.stringify({ autopilot: ap })
  })

  beforeEach(() => {
    jest.clearAllMocks()
    delete process.env.WENFLOW_ALLOW_MULTI_INSTANCE
    mockLeaseFindMany.mockResolvedValue([
      { sessionId: 'stale' }, { sessionId: 'live' }, { sessionId: 'done' }, { sessionId: 'missing' }
    ])
    mockSessionFindMany.mockResolvedValue([
      session('stale', 'running', { status: 'running', heartbeatAt: staleHb }),
      session('live', 'running', { status: 'running', heartbeatAt: freshHb }),
      session('done', 'completed', { status: 'completed', heartbeatAt: freshHb })
    ])
    mockLeaseDeleteMany.mockResolvedValue({ count: 3 })
  })

  it('只清「已终态 / 心跳陈旧 / 会话已不存在」的租约，活循环保留', async () => {
    const cleared = await service.clearOrphanedLeases()

    expect(cleared).toBe(3)
    expect(mockLeaseDeleteMany).toHaveBeenCalledWith({
      where: { sessionId: { in: ['stale', 'done', 'missing'] } }
    })
  })

  it('没有残留租约 → 零写入', async () => {
    mockLeaseFindMany.mockResolvedValue([])
    expect(await service.clearOrphanedLeases()).toBe(0)
    expect(mockLeaseDeleteMany).not.toHaveBeenCalled()
  })

  it('多实例调试模式（WENFLOW_ALLOW_MULTI_INSTANCE=1）不清理：别的实例可能合法持有', async () => {
    process.env.WENFLOW_ALLOW_MULTI_INSTANCE = '1'
    try {
      expect(await service.clearOrphanedLeases()).toBe(0)
      expect(mockLeaseFindMany).not.toHaveBeenCalled()
      expect(mockLeaseDeleteMany).not.toHaveBeenCalled()
    } finally {
      delete process.env.WENFLOW_ALLOW_MULTI_INSTANCE
    }
  })
})
