const mockAgentFindMany = jest.fn()
const mockAgentCount = jest.fn()
const mockAgentDeleteMany = jest.fn()
const mockLlmFindMany = jest.fn()
const mockLlmCount = jest.fn()
const mockLlmDeleteMany = jest.fn()
const mockPromptFindMany = jest.fn()
const mockPromptCount = jest.fn()
const mockPromptDeleteMany = jest.fn()
const mockLoginAttemptsFindMany = jest.fn()
const mockLoginAttemptsCount = jest.fn()
const mockLoginAttemptsDeleteMany = jest.fn()
const mockQueryRawUnsafe = jest.fn()
const mockExecuteRawUnsafe = jest.fn()
const mockVirtualSessionsFindMany = jest.fn()
const mockVirtualSessionsUpdate = jest.fn()
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
const mockRunBackgroundTask = jest.fn()

// jest-isolate-db 现在也为每个进程配独立遥测库（TELEMETRY_DATABASE_URL），
// telemetry-database 会因此构造真实客户端；本用例断言的是 mock 调用，故让遥测客户端复用同一份 mock。
const mockPrismaClient = {
  agent_call_logs: { findMany: mockAgentFindMany, count: mockAgentCount, deleteMany: mockAgentDeleteMany },
  llm_execution_attempts: { findMany: mockLlmFindMany, count: mockLlmCount, deleteMany: mockLlmDeleteMany },
  prompt_call_logs: { findMany: mockPromptFindMany, count: mockPromptCount, deleteMany: mockPromptDeleteMany },
  login_attempts: { findMany: mockLoginAttemptsFindMany, count: mockLoginAttemptsCount, deleteMany: mockLoginAttemptsDeleteMany },
  virtual_sessions: { findMany: mockVirtualSessionsFindMany, update: mockVirtualSessionsUpdate },
  $queryRawUnsafe: mockQueryRawUnsafe,
  $executeRawUnsafe: mockExecuteRawUnsafe
}

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: mockPrismaClient
}))

jest.mock('../../config/telemetry-database', () => ({
  __esModule: true,
  default: mockPrismaClient,
  isTelemetryDatabaseSplit: () => false
}))

jest.mock('../../utils/logger', () => ({
  logger: mockLogger
}))

jest.mock('../jobs/background-task-tracker.service', () => ({
  runBackgroundTask: mockRunBackgroundTask
}))

import {
  DEFAULT_DEAD_OUTBOX_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_INTERVAL_HOURS,
  LOG_RETENTION_BATCH_SIZE,
  LOG_RETENTION_CUTOFF_BUFFER_MS,
  LogRetentionService,
  isLogRetentionDryRun,
  resolveLogRetentionDays,
  resolveLogRetentionIntervalMs,
  resolveDeadOutboxRetentionDays,
  resolveTableRetentionDays
} from '../platform/log-retention.service'

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000
const FIXED_NOW = new Date('2026-08-11T12:00:00.000Z')

function batchOfIds(prefix: string, count: number): Array<{ id: string }> {
  return Array.from({ length: count }, (_, index) => ({ id: `${prefix}-${index}` }))
}

function expectedCutoff(now: Date, retentionDays: number): Date {
  return new Date(now.getTime() - retentionDays * MILLIS_PER_DAY - LOG_RETENTION_CUTOFF_BUFFER_MS)
}

describe('log-retention 配置解析', () => {
  it('默认值：90 天、6 小时、非 dry-run', () => {
    expect(resolveLogRetentionDays(undefined)).toBe(90)
    expect(resolveLogRetentionDays('')).toBe(90)
    expect(resolveLogRetentionIntervalMs(undefined)).toBe(DEFAULT_LOG_RETENTION_INTERVAL_HOURS * 60 * 60 * 1000)
    expect(isLogRetentionDryRun(undefined)).toBe(false)
    expect(isLogRetentionDryRun('0')).toBe(false)
    expect(isLogRetentionDryRun('1')).toBe(true)
  })

  it('无效配置回退默认值', () => {
    expect(resolveLogRetentionDays('0')).toBe(DEFAULT_LOG_RETENTION_DAYS)
    expect(resolveLogRetentionDays('abc')).toBe(DEFAULT_LOG_RETENTION_DAYS)
    expect(resolveLogRetentionDays('90.5')).toBe(DEFAULT_LOG_RETENTION_DAYS)
    expect(resolveLogRetentionIntervalMs('0')).toBe(DEFAULT_LOG_RETENTION_INTERVAL_HOURS * 60 * 60 * 1000)
    expect(resolveLogRetentionIntervalMs('x')).toBe(DEFAULT_LOG_RETENTION_INTERVAL_HOURS * 60 * 60 * 1000)
  })

  it('合法配置生效', () => {
    expect(resolveLogRetentionDays('30')).toBe(30)
    expect(resolveLogRetentionIntervalMs('12')).toBe(12 * 60 * 60 * 1000)
  })
})

describe('LogRetentionService', () => {
  let previousDatabaseUrl: string | undefined

  beforeEach(() => {
    jest.clearAllMocks()
    previousDatabaseUrl = process.env.DATABASE_URL
    process.env.DATABASE_URL = 'file:./test.db'
    mockAgentFindMany.mockResolvedValue([])
    mockLlmFindMany.mockResolvedValue([])
    mockPromptFindMany.mockResolvedValue([])
    mockLoginAttemptsFindMany.mockResolvedValue([])
    mockAgentCount.mockResolvedValue(0)
    mockLlmCount.mockResolvedValue(0)
    mockPromptCount.mockResolvedValue(0)
    mockLoginAttemptsCount.mockResolvedValue(0)
    mockVirtualSessionsFindMany.mockResolvedValue([])
    mockVirtualSessionsUpdate.mockResolvedValue({})
    mockQueryRawUnsafe.mockResolvedValue([])
    mockExecuteRawUnsafe.mockResolvedValue(0)
  })

  afterEach(() => {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDatabaseUrl
    jest.useRealTimers()
  })

  it('cutoff = now - 90 天 - 1 小时缓冲，三表使用各自时间列', async () => {
    jest.useFakeTimers()
    jest.setSystemTime(FIXED_NOW)
    const service = new LogRetentionService({ retentionDays: 90 })

    const result = await service.run()

    expect(result).not.toBeNull()
    const cutoff = expectedCutoff(FIXED_NOW, 90)
    expect(result!.cutoff).toEqual(cutoff)
    expect(mockAgentFindMany).toHaveBeenCalledTimes(1)
    expect(mockAgentFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { calledAt: { lt: cutoff } },
      orderBy: { calledAt: 'asc' },
      take: LOG_RETENTION_BATCH_SIZE,
      select: { id: true }
    }))
    expect(mockLlmFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { startedAt: { lt: cutoff } }
    }))
    expect(mockPromptFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { createdAt: { lt: cutoff } }
    }))
    expect(mockLoginAttemptsFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { createdAt: { lt: cutoff } }
    }))
  })

  it('空表立即退出：每表只查询一次，不调用 deleteMany', async () => {
    const service = new LogRetentionService({ retentionDays: 90 })

    const result = await service.run()

    expect(result!.totalDeletedRows).toBe(0)
    expect(result!.tables.map(item => item.table)).toEqual([
      'agent_call_logs',
      'llm_execution_attempts',
      'prompt_call_logs',
      'login_attempts',
      // degradation_events（2026-10-08 落库）：raw 表专用清理分支，30 天口径
      'degradation_events',
      // domain_event_outbox（2026-10-08 双账本还债）：published>7d 清理，raw SQL 分支
      'domain_event_outbox',
      // D4-04：outbox 死信（status='dead' 且超过保留期）清理，raw SQL 分支
      'domain_event_outbox_dead'
    ])
    expect(mockAgentFindMany).toHaveBeenCalledTimes(1)
    expect(mockLlmFindMany).toHaveBeenCalledTimes(1)
    expect(mockPromptFindMany).toHaveBeenCalledTimes(1)
    expect(mockLoginAttemptsFindMany).toHaveBeenCalledTimes(1)
    expect(mockAgentDeleteMany).not.toHaveBeenCalled()
    expect(mockLlmDeleteMany).not.toHaveBeenCalled()
    expect(mockPromptDeleteMany).not.toHaveBeenCalled()
    expect(mockLoginAttemptsDeleteMany).not.toHaveBeenCalled()
  })

  it('分页循环删除：多批 5000 直到空批，按批独立删除', async () => {
    const service = new LogRetentionService({ retentionDays: 90 })
    mockAgentFindMany
      .mockResolvedValueOnce(batchOfIds('a', LOG_RETENTION_BATCH_SIZE))
      .mockResolvedValueOnce(batchOfIds('b', LOG_RETENTION_BATCH_SIZE))
      .mockResolvedValue([])
    mockAgentDeleteMany.mockResolvedValue({ count: LOG_RETENTION_BATCH_SIZE })

    const result = await service.run()

    expect(mockAgentFindMany).toHaveBeenCalledTimes(3)
    expect(mockAgentDeleteMany).toHaveBeenCalledTimes(2)
    const firstCall = mockAgentDeleteMany.mock.calls[0][0]
    const secondCall = mockAgentDeleteMany.mock.calls[1][0]
    expect(firstCall.where.id.in).toHaveLength(LOG_RETENTION_BATCH_SIZE)
    expect(secondCall.where.id.in).toHaveLength(LOG_RETENTION_BATCH_SIZE)
    expect(firstCall.where.id.in[0]).toBe('a-0')
    expect(secondCall.where.id.in[0]).toBe('b-0')
    expect(result!.tables[0]).toEqual(expect.objectContaining({ table: 'agent_call_logs', deletedRows: 10000 }))
    expect(result!.totalDeletedRows).toBe(10000)
  })

  it('deleteMany 实际删除数少于批量时按 count 累计，空批后退出', async () => {
    const service = new LogRetentionService({ retentionDays: 90 })
    mockAgentFindMany
      .mockResolvedValueOnce(batchOfIds('a', LOG_RETENTION_BATCH_SIZE))
      .mockResolvedValue([])
    mockAgentDeleteMany.mockResolvedValue({ count: 3999 })

    const result = await service.run()

    expect(mockAgentDeleteMany).toHaveBeenCalledTimes(1)
    expect(result!.tables[0].deletedRows).toBe(3999)
    expect(result!.totalDeletedRows).toBe(3999)
  })

  it('dry-run：只统计不删除，且不会因整批过期记录反复查询（回归死循环）', async () => {
    const service = new LogRetentionService({ retentionDays: 90, dryRun: true })
    // 旧实现 mock 两批 5000 条会永远 continue；正确实现应只 count 一次
    mockAgentCount.mockResolvedValue(LOG_RETENTION_BATCH_SIZE * 2)

    const result = await service.run()

    expect(mockAgentFindMany).not.toHaveBeenCalled()
    expect(mockAgentDeleteMany).not.toHaveBeenCalled()
    expect(mockLlmDeleteMany).not.toHaveBeenCalled()
    expect(mockPromptDeleteMany).not.toHaveBeenCalled()
    expect(result!.totalDeletedRows).toBe(LOG_RETENTION_BATCH_SIZE * 2)
    expect(result!.dryRun).toBe(true)
    expect(mockLogger.info).toHaveBeenCalledWith(
      '[log-retention] 清理完成',
      expect.objectContaining({ table: 'agent_call_logs', deletedRows: LOG_RETENTION_BATCH_SIZE * 2, dryRun: true })
    )
  })

  it('防重入：在途轮次进行中再次 run 直接跳过', async () => {
    const service = new LogRetentionService({ retentionDays: 90 })
    let release!: () => void
    mockAgentFindMany.mockImplementation(() => new Promise(resolve => {
      release = () => resolve([])
    }))

    const first = service.run()
    const second = service.run()

    expect(service.isRunning()).toBe(true)
    await expect(second).resolves.toBeNull()
    expect(mockLogger.warn).toHaveBeenCalledWith('[log-retention] 上一轮清理仍在进行，跳过本轮')
    release()
    await first
    expect(service.isRunning()).toBe(false)
  })

  it('幂等：同一 cutoff 下重复轮次不会重复删除（findMany 空批退出）', async () => {
    jest.useFakeTimers()
    jest.setSystemTime(FIXED_NOW)
    const service = new LogRetentionService({ retentionDays: 90 })
    mockAgentFindMany
      .mockResolvedValueOnce(batchOfIds('a', 10))
      .mockResolvedValue([])
    mockAgentDeleteMany.mockResolvedValue({ count: 10 })

    const first = await service.run()
    const second = await service.run()

    expect(first!.totalDeletedRows).toBe(10)
    expect(second!.totalDeletedRows).toBe(0)
    expect(mockAgentDeleteMany).toHaveBeenCalledTimes(1)
  })

  it('lifecycle draining 时跳过清理', async () => {
    const service = new LogRetentionService({
      retentionDays: 90,
      lifecycle: { isDraining: () => true }
    })

    const result = await service.run()

    expect(result!.skipped).toBe(true)
    expect(result!.totalDeletedRows).toBe(0)
    expect(mockAgentFindMany).not.toHaveBeenCalled()
    expect(mockLlmFindMany).not.toHaveBeenCalled()
    expect(mockPromptFindMany).not.toHaveBeenCalled()
  })

  it('清理失败记录 error 日志且返回 null', async () => {
    const service = new LogRetentionService({ retentionDays: 90 })
    mockAgentFindMany.mockRejectedValue(new Error('database locked'))

    const result = await service.run()

    expect(result).toBeNull()
    expect(mockLogger.error).toHaveBeenCalledWith(
      '[log-retention] 清理失败',
      expect.objectContaining({ error: 'database locked' })
    )
    expect(service.isRunning()).toBe(false)
  })

  it('SQLite 下收尾执行 WAL checkpoint，非 SQLite 跳过', async () => {
    const service = new LogRetentionService({ retentionDays: 90 })
    await service.run()
    expect(mockQueryRawUnsafe).toHaveBeenCalledWith('PRAGMA wal_checkpoint(TRUNCATE)')

    jest.clearAllMocks()
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/wenflow'
    const postgresService = new LogRetentionService({ retentionDays: 90 })
    await postgresService.run()
    expect(mockQueryRawUnsafe).not.toHaveBeenCalled()
  })

  it('start 启动定时器：立即执行一轮 + 每 intervalMs 一轮，stop 清除定时器', async () => {
    jest.useFakeTimers()
    jest.setSystemTime(FIXED_NOW)
    mockRunBackgroundTask.mockImplementation((_name, task) => {
      void task()
    })
    const service = new LogRetentionService({ retentionDays: 90, intervalMs: 6 * 60 * 60 * 1000 })

    service.start({ isDraining: () => false })
    expect(mockRunBackgroundTask).toHaveBeenCalledTimes(1)
    expect(mockRunBackgroundTask.mock.calls[0][0]).toBe('logs.retention.run')
    expect(mockAgentFindMany).toHaveBeenCalledTimes(1)

    await jest.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
    expect(mockRunBackgroundTask).toHaveBeenCalledTimes(2)

    await service.stop()
    await jest.advanceTimersByTimeAsync(12 * 60 * 60 * 1000)
    expect(mockRunBackgroundTask).toHaveBeenCalledTimes(2)
  })

  it('stop 等待在途清理完成后才返回', async () => {
    const service = new LogRetentionService({ retentionDays: 90 })
    let release!: () => void
    mockAgentFindMany.mockImplementation(() => new Promise(resolve => {
      release = () => resolve([])
    }))

    const running = service.run()
    let stopped = false
    const stopping = service.stop().then(() => { stopped = true })

    await Promise.resolve()
    expect(stopped).toBe(false)
    release()
    await Promise.all([running, stopping])
    expect(stopped).toBe(true)
  })
})

describe('LogRetentionService · 旧虚拟会话 logs 裁剪', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockAgentFindMany.mockResolvedValue([])
    mockLlmFindMany.mockResolvedValue([])
    mockPromptFindMany.mockResolvedValue([])
    mockLoginAttemptsFindMany.mockResolvedValue([])
    mockQueryRawUnsafe.mockResolvedValue([])
  })

  const hugeLogs = (count: number) =>
    JSON.stringify(Array.from({ length: count }, (_, i) => ({ phase: 'teaching-response', index: i, aiResponse: 'x'.repeat(2000) })))

  it('超预算的旧会话 logs 被裁到预算内，只改列不删行（冷却窗=24h，不是 90 天日志保留窗）', async () => {
    const raw = hugeLogs(200) // ≈ 400 KB
    mockVirtualSessionsFindMany.mockResolvedValue([{ id: 'vs1', logs: raw }])
    const service = new LogRetentionService({ virtualSessionLogMaxBytes: 64 * 1024 })

    const result = await service.run()

    expect(result!.virtualSessions).toMatchObject({ scanned: 1, trimmed: 1 })
    expect(mockVirtualSessionsUpdate).toHaveBeenCalledTimes(1)
    const updateArg = mockVirtualSessionsUpdate.mock.calls[0][0]
    expect(updateArg.where).toEqual({ id: 'vs1' })
    expect(updateArg.data.logs.length).toBeLessThanOrEqual(64 * 1024)
    // 保留最新现场
    expect(JSON.parse(updateArg.data.logs).at(-1).index).toBe(199)

    // 回归护栏：查询条件必须用 24h 冷却窗（此前误用 90 天保留窗 → 永远扫不到、回收不到）
    const where = mockVirtualSessionsFindMany.mock.calls[0][0].where
    const ageHours = (Date.now() - where.updatedAt.lt.getTime()) / 3600000
    expect(ageHours).toBeGreaterThan(23)
    expect(ageHours).toBeLessThan(25)
  })

  it('已在预算内的会话不动（避免无谓写）', async () => {
    mockVirtualSessionsFindMany.mockResolvedValue([{ id: 'vs2', logs: '[{"phase":"goal"}]' }])
    const service = new LogRetentionService({ virtualSessionLogMaxBytes: 64 * 1024 })

    const result = await service.run()

    expect(result!.virtualSessions).toMatchObject({ scanned: 1, trimmed: 0 })
    expect(mockVirtualSessionsUpdate).not.toHaveBeenCalled()
  })

  it('dryRun：只统计不写库', async () => {
    mockVirtualSessionsFindMany.mockResolvedValue([{ id: 'vs3', logs: hugeLogs(200) }])
    const service = new LogRetentionService({ virtualSessionLogMaxBytes: 64 * 1024, dryRun: true })

    const result = await service.run()

    expect(result!.virtualSessions).toMatchObject({ scanned: 1, trimmed: 1 })
    expect(mockVirtualSessionsUpdate).not.toHaveBeenCalled()
  })

  it('logs 非法 JSON：不动（宁可不裁也不毁数据）', async () => {
    mockVirtualSessionsFindMany.mockResolvedValue([{ id: 'vs4', logs: '{不是 JSON'.padEnd(200 * 1024, 'x') }])
    const service = new LogRetentionService({ virtualSessionLogMaxBytes: 64 * 1024 })

    const result = await service.run()

    expect(result!.virtualSessions).toMatchObject({ scanned: 1, trimmed: 0 })
    expect(mockVirtualSessionsUpdate).not.toHaveBeenCalled()
  })
})

describe('按表保留天数覆盖', () => {
  it('未配置或非法时回退全局保留天数，合法正整数时按表覆盖', () => {
    expect(resolveTableRetentionDays('agent_call_logs', 90, {})).toBe(90)
    expect(resolveTableRetentionDays('llm_execution_attempts', 90, { LOG_RETENTION_DAYS_LLM_ATTEMPTS: '0' })).toBe(90)
    expect(resolveTableRetentionDays('prompt_call_logs', 90, { LOG_RETENTION_DAYS_PROMPT_CALLS: 'abc' })).toBe(90)
    expect(resolveTableRetentionDays('agent_call_logs', 90, { LOG_RETENTION_DAYS_AGENT_CALLS: '30' })).toBe(30)
    expect(resolveTableRetentionDays('llm_execution_attempts', 90, { LOG_RETENTION_DAYS_LLM_ATTEMPTS: '14' })).toBe(14)
    expect(resolveTableRetentionDays('login_attempts', 90, { LOG_RETENTION_DAYS_LOGIN_ATTEMPTS: '60' })).toBe(60)
  })
})

describe('D4-04 outbox 死信清理', () => {
  let previousDeadRetention: string | undefined

  beforeEach(() => {
    jest.clearAllMocks()
    previousDeadRetention = process.env.LOG_RETENTION_DAYS_DEAD_OUTBOX
    delete process.env.LOG_RETENTION_DAYS_DEAD_OUTBOX
    process.env.DATABASE_URL = 'file:./test.db'
    mockAgentFindMany.mockResolvedValue([])
    mockLlmFindMany.mockResolvedValue([])
    mockPromptFindMany.mockResolvedValue([])
    mockLoginAttemptsFindMany.mockResolvedValue([])
    mockVirtualSessionsFindMany.mockResolvedValue([])
    mockQueryRawUnsafe.mockResolvedValue([])
    mockExecuteRawUnsafe.mockResolvedValue(0)
  })

  afterEach(() => {
    if (previousDeadRetention === undefined) delete process.env.LOG_RETENTION_DAYS_DEAD_OUTBOX
    else process.env.LOG_RETENTION_DAYS_DEAD_OUTBOX = previousDeadRetention
    jest.useRealTimers()
  })

  it('保留期默认 90 天，环境变量可覆盖，非法值回退默认', () => {
    expect(DEFAULT_DEAD_OUTBOX_RETENTION_DAYS).toBe(90)
    expect(resolveDeadOutboxRetentionDays({})).toBe(90)
    expect(resolveDeadOutboxRetentionDays({ LOG_RETENTION_DAYS_DEAD_OUTBOX: '30' })).toBe(30)
    expect(resolveDeadOutboxRetentionDays({ LOG_RETENTION_DAYS_DEAD_OUTBOX: '0' })).toBe(90)
    expect(resolveDeadOutboxRetentionDays({ LOG_RETENTION_DAYS_DEAD_OUTBOX: 'abc' })).toBe(90)
  })

  it('apply：先删对应 inbox 回执再删超期 dead outbox，只针对 status=dead 并计入结果', async () => {
    jest.useFakeTimers()
    jest.setSystemTime(FIXED_NOW)
    mockExecuteRawUnsafe.mockImplementation(async (sql: string) => {
      if (sql.startsWith('DELETE FROM domain_event_inbox') && sql.includes("status = 'dead'")) return 2
      if (sql.startsWith('DELETE FROM domain_event_outbox') && sql.includes("status = 'dead'")) return 1
      return 0
    })
    const service = new LogRetentionService({ retentionDays: 90 })

    const result = await service.run()

    const deadCalls = mockExecuteRawUnsafe.mock.calls.filter(([sql]) => String(sql).includes("status = 'dead'"))
    expect(deadCalls).toHaveLength(2)
    expect(deadCalls[0][0]).toContain('DELETE FROM domain_event_inbox')
    expect(deadCalls[0][0]).toContain("SELECT id FROM domain_event_outbox WHERE status = 'dead' AND updatedAt < ?")
    expect(deadCalls[1][0]).toContain('DELETE FROM domain_event_outbox')
    const expectedDeadCutoff = FIXED_NOW.getTime() - 90 * MILLIS_PER_DAY
    expect(deadCalls[0][1]).toBe(expectedDeadCutoff)
    expect(deadCalls[1][1]).toBe(expectedDeadCutoff)
    expect(result!.tables.find(item => item.table === 'domain_event_outbox_dead')!.deletedRows).toBe(1)
    // 只清 dead：不得误删 pending/processing/published
    for (const [sql] of deadCalls) {
      expect(String(sql)).not.toContain('published')
      expect(String(sql)).not.toContain("'pending'")
      expect(String(sql)).not.toContain("'processing'")
    }
  })

  it('dry-run：死信只计数不删除', async () => {
    jest.useFakeTimers()
    jest.setSystemTime(FIXED_NOW)
    mockQueryRawUnsafe.mockImplementation(async (sql: string) => (
      String(sql).includes("status = 'dead'") ? [{ n: 4 }] : []
    ))
    const service = new LogRetentionService({ retentionDays: 90, dryRun: true })

    const result = await service.run()

    expect(mockExecuteRawUnsafe).not.toHaveBeenCalled()
    expect(result!.tables.find(item => item.table === 'domain_event_outbox_dead')!.deletedRows).toBe(4)
    expect(mockQueryRawUnsafe).toHaveBeenCalledWith(
      "SELECT COUNT(*) AS n FROM domain_event_outbox WHERE status = 'dead' AND updatedAt < ?",
      FIXED_NOW.getTime() - 90 * MILLIS_PER_DAY
    )
  })

  it('死信保留天数可配置（LOG_RETENTION_DAYS_DEAD_OUTBOX）', async () => {
    process.env.LOG_RETENTION_DAYS_DEAD_OUTBOX = '30'
    jest.useFakeTimers()
    jest.setSystemTime(FIXED_NOW)
    const service = new LogRetentionService({ retentionDays: 90 })

    await service.run()

    const deadCall = mockExecuteRawUnsafe.mock.calls.find(([sql]) => String(sql).includes("status = 'dead'"))
    expect(deadCall?.[1]).toBe(FIXED_NOW.getTime() - 30 * MILLIS_PER_DAY)
  })
})
