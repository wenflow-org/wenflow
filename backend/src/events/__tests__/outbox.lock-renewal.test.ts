/**
 * D4-06：outbox processing 锁轻量续租。
 * 长消费者执行期间按 lockRenewIntervalMs 延长 lockedAt，避免超过锁超时后被另一 worker 二次领取；
 * 消费者崩溃（不再续租）时锁仍按 lockTimeoutMs 正常过期回收。
 */
type OutboxRecord = {
  id: string
  eventType: string
  schemaVersion: number
  aggregateType: string
  aggregateId: string
  aggregateVersion: number | null
  userId: string
  source: string
  payload: string
  metadata: string | null
  status: 'pending' | 'processing' | 'published' | 'dead'
  attemptCount: number
  availableAt: Date
  scheduledAt: Date | null
  lockedAt: Date | null
  lockOwner: string | null
  occurredAt: Date
  createdAt: Date
}

const records: OutboxRecord[] = []
const mockFindMany = jest.fn()
const mockUpdateMany = jest.fn()
const mockPrisma = {
  domain_event_outbox: {
    findMany: mockFindMany,
    findFirst: jest.fn(),
    updateMany: mockUpdateMany,
  },
}

jest.mock('../../config/database', () => ({ __esModule: true, default: mockPrisma }))
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))

import { DurableOutboxWorker, OUTBOX_LOCK_TIMEOUT_MS } from '../outbox.worker'
import type { DurableDomainEvent } from '../contracts'

type WorkerRegistry = ConstructorParameters<typeof DurableOutboxWorker>[0]

type ScheduledAtCond = { scheduledAt: null } | { scheduledAt: { lte: Date } }
type StatusCond = { status: string; lockedAt?: { lte: Date } }
type FindManyWhere = {
  availableAt?: { lte?: Date }
  AND?: Array<{ OR?: ScheduledAtCond[] }>
  OR?: StatusCond[]
}
type UpdateManyWhere = {
  id?: string
  lockOwner?: string | null
  status?: string
  OR?: StatusCond[]
}

function claimableBy(record: OutboxRecord, where: FindManyWhere): boolean {
  if (where.availableAt?.lte && record.availableAt > where.availableAt.lte) return false
  const schedOr = where.AND?.[0]?.OR
  if (schedOr) {
    const ok = schedOr.some((cond) => cond.scheduledAt === null
      ? record.scheduledAt === null
      : record.scheduledAt !== null && record.scheduledAt <= cond.scheduledAt.lte)
    if (!ok) return false
  }
  const statusOr = where.OR ?? []
  return statusOr.some((cond) => {
    if (cond.status === 'pending') return record.status === 'pending'
    if (cond.status === 'processing') {
      return record.status === 'processing'
        && record.lockedAt !== null
        && cond.lockedAt?.lte instanceof Date
        && record.lockedAt <= cond.lockedAt.lte
    }
    return false
  })
}

function buildRecord(id: string, occurredAt: Date): OutboxRecord {
  return {
    id,
    eventType: 'lesson:knowledge-enrichment',
    schemaVersion: 1,
    aggregateType: 'lesson',
    aggregateId: `${id}-lesson`,
    aggregateVersion: null,
    userId: 'user-1',
    source: 'test',
    payload: JSON.stringify({ lessonId: `${id}-lesson` }),
    metadata: null,
    status: 'pending',
    attemptCount: 0,
    availableAt: occurredAt,
    scheduledAt: null,
    lockedAt: null,
    lockOwner: null,
    occurredAt,
    createdAt: occurredAt,
  }
}

const T0 = new Date('2026-12-29T00:00:00.000Z')

describe('DurableOutboxWorker processing 锁续租（D4-06）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    records.length = 0
    jest.useFakeTimers()
    jest.setSystemTime(T0)
    mockFindMany.mockImplementation(async ({ where }: { where: FindManyWhere }) => records
      .filter((record) => claimableBy(record, where))
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id)))
    mockUpdateMany.mockImplementation(async ({ where, data }: { where: UpdateManyWhere; data: Record<string, unknown> }) => {
      const record = records.find((item) => item.id === where.id)
      if (!record) return { count: 0 }
      if (where.lockOwner !== undefined && record.lockOwner !== where.lockOwner) return { count: 0 }
      if (where.status !== undefined && record.status !== where.status) return { count: 0 }
      if (where.OR) {
        const ok = (where.OR ?? []).some((cond) => {
          if (cond.status === 'pending') return record.status === 'pending'
          if (cond.status === 'processing') {
            return record.status === 'processing'
              && record.lockedAt !== null
              && cond.lockedAt?.lte instanceof Date
              && record.lockedAt <= cond.lockedAt.lte
          }
          return false
        })
        if (!ok) return { count: 0 }
      }
      Object.assign(record, data)
      return { count: 1 }
    })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('默认锁超时 5 分钟；续租间隔必须小于锁超时', () => {
    expect(OUTBOX_LOCK_TIMEOUT_MS).toBe(5 * 60 * 1000)
    expect(() => new DurableOutboxWorker({ dispatch: jest.fn() } as unknown as WorkerRegistry, {
      lockTimeoutMs: 1_000,
      lockRenewIntervalMs: 1_000,
    })).toThrow(/必须小于 lockTimeoutMs/)
  })

  it('长消费者执行期间续租 lockedAt：超过原锁超时后另一 worker 也不会二次领取', async () => {
    records.push(buildRecord('long-1', new Date(T0.getTime() - 1_000)))
    let release!: () => void
    const dispatch = jest.fn((_event: DurableDomainEvent) => new Promise<void>((resolve) => { release = resolve }))
    const workerA = new DurableOutboxWorker({ dispatch } as unknown as WorkerRegistry, {
      lockTimeoutMs: 30_000,
      lockRenewIntervalMs: 10_000,
    })

    const runA = workerA.runOnce()
    await jest.advanceTimersByTimeAsync(0)
    expect(records[0].status).toBe('processing')
    const owner = records[0].lockOwner
    expect(owner).toBeTruthy()
    expect(records[0].lockedAt?.getTime()).toBe(T0.getTime())

    // T0+10s、T0+20s、T0+30s 各续租一次
    await jest.advanceTimersByTimeAsync(10_000)
    expect(records[0].lockedAt?.getTime()).toBe(T0.getTime() + 10_000)
    await jest.advanceTimersByTimeAsync(10_000)
    expect(records[0].lockedAt?.getTime()).toBe(T0.getTime() + 20_000)
    await jest.advanceTimersByTimeAsync(15_000)
    expect(records[0].lockedAt?.getTime()).toBe(T0.getTime() + 30_000)

    // T0+35s：原始锁（T0+30s 到期）早该过期；续租后 lockedAt=T0+30s > staleLock(T0+5s)，不可再领取
    const dispatchB = jest.fn(async () => undefined)
    const workerB = new DurableOutboxWorker({ dispatch: dispatchB } as unknown as WorkerRegistry, {
      lockTimeoutMs: 30_000,
      lockRenewIntervalMs: 10_000,
    })
    await workerB.runOnce()

    expect(dispatchB).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(records[0].status).toBe('processing')
    expect(records[0].lockOwner).toBe(owner)

    // 原消费者结束后正常落 published，且续租定时器停止
    release()
    await jest.advanceTimersByTimeAsync(0)
    await runA
    expect(records[0].status).toBe('published')
    expect(records[0].lockedAt).toBeNull()
    const callsAfterSettle = mockUpdateMany.mock.calls.length
    await jest.advanceTimersByTimeAsync(60_000)
    expect(mockUpdateMany.mock.calls.length).toBe(callsAfterSettle)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('消费者崩溃（无续租）时锁仍按 lockTimeoutMs 过期，另一 worker 可回收', async () => {
    records.push({
      ...buildRecord('stale-1', new Date(T0.getTime() - 60_000)),
      status: 'processing',
      lockedAt: new Date(T0.getTime() - 31_000),
      lockOwner: 'dead-worker',
    })
    const dispatch = jest.fn(async () => undefined)
    const worker = new DurableOutboxWorker({ dispatch } as unknown as WorkerRegistry, {
      lockTimeoutMs: 30_000,
      lockRenewIntervalMs: 10_000,
    })

    await worker.runOnce()

    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(records[0].status).toBe('published')
    expect(records[0].lockOwner).toBeNull()
  })
})
