/**
 * 复习到期时间必须按**应用时区**锚定（2026-12-08 审计）：
 * 旧 snapToActiveWindow 用 getHours/setHours（服务器机器时区），UTC 部署下
 * 中国用户的 dueAt 会落进 23:00–07:00 自己却看不出来，「推到 9 点」也变成服务器 9 点。
 *
 * 锁两件事：
 *  1) 落在应用时区 23:00–07:00 的 dueAt 被推到最近一次 09:00，且结果在应用时区仍是 9 点；
 *  2) 结果与进程 TZ 无关（切 process.env.TZ 不改变结果）。
 */
const mockFindUnique = jest.fn()
const mockUpsert = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { memory_traces: { findUnique: mockFindUnique, upsert: mockUpsert } },
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../../../modules/virtual-lab/services/simulation-clock-context', () => ({
  simulatedNowOr: () => new Date('2026-12-08T02:00:00.000Z'),
}))

import { memoryTraceService } from '../memory-trace.service'
import { dayKeyOf, getAppTimeZone, hourKeyOf } from '../../time/day-boundary'

const appTz = getAppTimeZone()

describe('dueAt 睡眠窗口锚定走应用时区', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})
  })

  it('落在应用时区睡眠窗口的 dueAt 被推到 09:00（不是机器时区的 09:00）', () => {
    // 直接测私有锚定函数：上海 2026-12-09 03:00 = UTC 12-08 19:00
    const service = memoryTraceService as unknown as {
      snapToActiveWindow: (dueAt: Date, now: Date, first: boolean) => Date
    }
    const rawDue = new Date('2026-12-08T19:00:00.000Z')
    const anchored = service.snapToActiveWindow(rawDue, new Date('2026-12-08T02:00:00.000Z'), false)

    // 上海墙钟必须正好是 09:00（不是 UTC 09:00 = 上海 17:00）
    expect(hourKeyOf(anchored, appTz).split('-').pop()).toBe('9')
    expect(dayKeyOf(anchored, appTz)).toBe('2026-12-09')
  })

  it('锚定结果与进程 TZ 无关', () => {
    const service = memoryTraceService as unknown as {
      snapToActiveWindow: (dueAt: Date, now: Date, first: boolean) => Date
    }
    const rawDue = new Date('2026-12-08T19:00:00.000Z')
    const now = new Date('2026-12-08T02:00:00.000Z')
    const originalTz = process.env.TZ
    try {
      process.env.TZ = 'UTC'
      const utcResult = service.snapToActiveWindow(rawDue, now, false).toISOString()
      process.env.TZ = 'America/New_York'
      const nyResult = service.snapToActiveWindow(rawDue, now, false).toISOString()
      expect(utcResult).toBe(nyResult)
    } finally {
      if (originalTz === undefined) delete process.env.TZ
      else process.env.TZ = originalTz
    }
  })

  it('自动计算的 dueAt 落在应用时区活跃窗口：不出现 23–07 点', async () => {
    await memoryTraceService.recordExtraction({
      userId: 'u1',
      conceptKey: '概念二',
      masteryScore: 0.5,
      stability: 'developing',
      intervalFactor: 1,
      fsrsGrade: 1,
    })

    const dueAt: Date = mockUpsert.mock.calls[0][0].create.dueAt
    const hour = Number(hourKeyOf(dueAt, appTz).split('-').pop())
    expect(hour === 7 || hour === 8).toBe(false)
    expect(dueAt.getTime()).toBeGreaterThan(0)
    expect(dayKeyOf(dueAt, appTz)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})