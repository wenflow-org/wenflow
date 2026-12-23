/**
 * P1-2（审计 U6）：重试围栏复位必须续租，且重试心跳要立即写一次。
 *
 * 判例：首次瞬态失败把 run 写成 failed 时 leaseExpiresAt 被置为失败时刻（= 已过期）。
 * resetGenerationRunFenceForRetry 只把 status 改回 processing、却没续 leaseExpiresAt，
 * 于是重试的 run 带着过期租约，在首次心跳（normalize/材料采集之后才启动，interval 首跳再等 TTL/3）
 * 之前就被 recoverStaleGeneratingPaths 按 leaseExpiresAt <= now 回收成 GENERATION_LEASE_EXPIRED。
 * 本套用例钉两件事：① 复位后的 leaseExpiresAt 在 now 之后（一条完整 PATH_GENERATION_LEASE_MS 租期）；
 * ② startGenerationHeartbeat 启动瞬间立即写一次心跳，不等 interval 首跳。
 */
const mockLearningPathsUpdateMany = jest.fn(async (_args: unknown) => ({ count: 1 }))
const mockRunsUpdateMany = jest.fn(async (_args: unknown) => ({ count: 1 }))
const mockTransaction = jest.fn(async (ops: unknown[]) => Promise.all(ops.map((op: unknown) => op)))

jest.mock('../../../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: (ops: unknown[]) => mockTransaction(ops),
    learning_paths: { updateMany: (args: unknown) => mockLearningPathsUpdateMany(args) },
    path_generation_runs: { updateMany: (args: unknown) => mockRunsUpdateMany(args) },
  },
}))
jest.mock('../../../../config/telemetry-database', () => ({ __esModule: true, default: {} }))
jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))

import { resetGenerationRunFenceForRetry, startGenerationHeartbeat } from '../run-lifecycle'
import { PATH_GENERATION_LEASE_MS, isGenerationRunStale } from '../../path-generation-status'

type UpdateManyArg = { data: Record<string, unknown> }

function resetOpArgs(): UpdateManyArg {
  return mockRunsUpdateMany.mock.calls[0][0] as UpdateManyArg
}

describe('resetGenerationRunFenceForRetry（P1-2：复位即续租）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockLearningPathsUpdateMany.mockResolvedValue({ count: 1 })
    mockRunsUpdateMany.mockResolvedValue({ count: 1 })
    mockTransaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops.map((op: unknown) => op)))
  })

  it('复位 processing 时把 leaseExpiresAt 续到 now + PATH_GENERATION_LEASE_MS（并写 heartbeatAt/leaseOwner）', async () => {
    const before = Date.now()
    await expect(resetGenerationRunFenceForRetry('lp_1', 'run_1')).resolves.toBe(true)

    const data = resetOpArgs().data
    expect(data.status).toBe('processing')
    expect(data.finishedAt).toBeNull()
    expect(data.errorCode).toBeNull()
    expect(data.errorMessage).toBeNull()
    // 失败终态留下的 retryAllowed:true 必须清掉，processing 期间不得对外报可重试
    expect(data.retryAllowed).toBe(false)
    expect(data.heartbeatAt).toBeInstanceOf(Date)
    expect(data.leaseExpiresAt).toBeInstanceOf(Date)
    const heartbeatAt = (data.heartbeatAt as Date).getTime()
    const leaseExpiresAt = (data.leaseExpiresAt as Date).getTime()
    expect(heartbeatAt).toBeGreaterThanOrEqual(before)
    expect(leaseExpiresAt - heartbeatAt).toBe(PATH_GENERATION_LEASE_MS)
    expect(leaseExpiresAt).toBeGreaterThan(Date.now())
  })

  it('回收窗口：复位后的 run 不再被判 stale，也不会命中 recoverStaleGeneratingPaths 的 leaseExpiresAt <= now 条件', async () => {
    await resetGenerationRunFenceForRetry('lp_1', 'run_1')

    const leaseExpiresAt = resetOpArgs().data.leaseExpiresAt as Date
    const now = Date.now()
    // 修复前：复位只刷新 heartbeatAt，失败终态写下的 leaseExpiresAt=失败时刻 → stale，回收器可立即认领。
    const failedAtLease = new Date(now)
    expect(isGenerationRunStale({ status: 'processing', leaseExpiresAt: failedAtLease }, now)).toBe(true)
    // 修复后：复位即续租 → 回收窗口被完整租期覆盖。
    expect(isGenerationRunStale({ status: 'processing', leaseExpiresAt }, now)).toBe(false)
    expect(leaseExpiresAt.getTime()).toBeGreaterThan(now)
    expect(leaseExpiresAt.getTime() - now).toBeGreaterThan(PATH_GENERATION_LEASE_MS / 2)
  })

  it('DB 复位失败返回 false（handler 据此抛错退避重试，不能继续 enrich）', async () => {
    mockTransaction.mockRejectedValueOnce(new Error('db busy'))
    await expect(resetGenerationRunFenceForRetry('lp_1', 'run_1')).resolves.toBe(false)
  })
})

describe('startGenerationHeartbeat（P1-2：启动瞬间立即写一次心跳）', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.setSystemTime(new Date('2026-12-15T12:00:00.000Z'))
    jest.clearAllMocks()
    mockRunsUpdateMany.mockResolvedValue({ count: 1 })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('启动即写一次心跳（无需等 interval 首跳），并带上 processing + active 指针围栏条件', async () => {
    const stop = startGenerationHeartbeat('lp_1', 'run_1')
    // 立刻发起：mock 在 tick() 的同步段被调用（失败才需要 flush microtask）。
    expect(mockRunsUpdateMany).toHaveBeenCalledTimes(1)
    const arg = mockRunsUpdateMany.mock.calls[0][0] as { where: Record<string, unknown>; data: Record<string, unknown> }
    expect(arg.where).toEqual({
      id: 'run_1',
      learningPathId: 'lp_1',
      status: 'processing',
      learningPath: { activeGenerationRunId: 'run_1' },
    })
    expect((arg.data.leaseExpiresAt as Date).getTime()).toBe(Date.now() + PATH_GENERATION_LEASE_MS)
    stop()
  })

  it('interval 到点继续续租；stop 之后不再写（且首跳与 interval 不重复并发）', async () => {
    const stop = startGenerationHeartbeat('lp_1', 'run_1')
    await Promise.resolve()
    expect(mockRunsUpdateMany).toHaveBeenCalledTimes(1)

    const interval = Math.max(30_000, Math.floor(PATH_GENERATION_LEASE_MS / 3))
    await jest.advanceTimersByTimeAsync(interval)
    expect(mockRunsUpdateMany).toHaveBeenCalledTimes(2)

    stop()
    await jest.advanceTimersByTimeAsync(interval * 3)
    expect(mockRunsUpdateMany).toHaveBeenCalledTimes(2)
  })

  it('首跳撞围栏（count=0 → GENERATION_RUN_FENCED）不抛未处理拒绝，后续 interval 仍会续租', async () => {
    mockRunsUpdateMany.mockResolvedValueOnce({ count: 0 })
    const stop = startGenerationHeartbeat('lp_1', 'run_1')
    await Promise.resolve()
    await Promise.resolve()
    expect(mockRunsUpdateMany).toHaveBeenCalledTimes(1)

    const interval = Math.max(30_000, Math.floor(PATH_GENERATION_LEASE_MS / 3))
    await jest.advanceTimersByTimeAsync(interval)
    expect(mockRunsUpdateMany).toHaveBeenCalledTimes(2)
    stop()
  })
})
