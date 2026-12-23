const mockPrisma = {
  teaching_sessions: {
    findMany: jest.fn()
  }
}
const mockCommitDerivedDisplayMetrics = jest.fn()
interface DisplayMetricsInput {
  lss: number
  ktl: number
  lf: number
  lsb: number
  [key: string]: unknown
}
const mockToDisplayMetrics = jest.fn((metrics: DisplayMetricsInput) => ({
  ...metrics,
  lss: metrics.lss * 10,
  ktl: metrics.ktl * 10,
  lf: metrics.lf * 10,
  lsb: metrics.lsb * 10
}))

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }))
// 刻度转换函数一律用**真实实现**：mock 里手抄一份就是"两套实现会漂移"的老毛病本身。
jest.mock('../../learning/learning-state.service', () => {
  const actual = jest.requireActual('../../learning/learning-state.service')
  return {
    __esModule: true,
    toInternalTenScale: actual.toInternalTenScale,
    internalTenToDisplay: actual.internalTenToDisplay,
    asDisplayHundred: actual.asDisplayHundred,
    asDisplayBalance: actual.asDisplayBalance,
    default: {
      commitDerivedDisplayMetrics: mockCommitDerivedDisplayMetrics,
      toDisplayMetrics: mockToDisplayMetrics,
      toInternalTenScale: actual.toInternalTenScale,
      getCurrentState: jest.fn()
    }
  }
})

import { toInternalTenScale } from '../../learning/learning-state.service'
import {
  reconcileTaskCompletionMetric,
  updateLearningMetrics
} from '../LearningMetricService'

describe('LearningMetricService task completion persistence', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockPrisma.teaching_sessions.findMany.mockResolvedValue([])
    mockCommitDerivedDisplayMetrics.mockResolvedValue({
      lss: 0.8,
      ktl: 0.4,
      lf: 0,
      lsb: 0.4,
      timestamp: new Date()
    })
  })

  it('uses the stable task source key and reuse guard', async () => {
    await updateLearningMetrics({
      userId: 'user-1',
      taskId: 'task-1',
      durationMinutes: 30,
      completed: true
    })

    expect(mockCommitDerivedDisplayMetrics).toHaveBeenCalledWith(
      'user-1',
      expect.anything(),
      { sourceKey: 'task-completion:task-1', reuseExisting: true }
    )
    expect(typeof mockCommitDerivedDisplayMetrics.mock.calls[0][1]).toBe('function')
  })

  it('reconciles the durable task event through the same stable metric path', async () => {
    const occurredAt = new Date('2026-07-19T08:30:00.000Z')
    await reconcileTaskCompletionMetric({
      id: 'event-1',
      type: 'task:completed',
      schemaVersion: 1,
      aggregateType: 'task',
      aggregateId: 'task-1',
      userId: 'user-1',
      source: 'test',
      data: {
        taskId: 'task-1',
        actualMinutes: 45,
        subjectiveDifficulty: 7
      },
      occurredAt
    })

    expect(mockCommitDerivedDisplayMetrics).toHaveBeenCalledWith(
      'user-1',
      expect.anything(),
      { sourceKey: 'task-completion:task-1', reuseExisting: true, asOf: occurredAt }
    )
    expect(typeof mockCommitDerivedDisplayMetrics.mock.calls[0][1]).toBe('function')
    const deriveMetrics = mockCommitDerivedDisplayMetrics.mock.calls[0][1]
    await expect(deriveMetrics(null)).resolves.toEqual(expect.objectContaining({ timestamp: occurredAt }))
  })

  it('无主观难度且无显式 LSS → 不落 task-completion 占位行（P2 写侧收口）', async () => {
    await reconcileTaskCompletionMetric({
      id: 'event-no-difficulty',
      type: 'task:completed',
      schemaVersion: 1,
      aggregateType: 'task',
      aggregateId: 'task-1',
      userId: 'user-1',
      source: 'test',
      data: {
        taskId: 'task-1',
        actualMinutes: 45,
      },
      occurredAt: new Date('2026-07-19T08:30:00.000Z'),
    })

    expect(mockCommitDerivedDisplayMetrics).not.toHaveBeenCalled()
  })

  it('派生回调输出 display 刻度（0-100），落库时再收敛到 internal-10（KTL/LF EWMA）', async () => {
    const asOf = new Date('2026-07-19T08:30:00.000Z')
    mockPrisma.teaching_sessions.findMany.mockResolvedValue([])
    interface DerivedMetrics {
      lss: number
      ktl: number
      lf: number
      lsb: number
      timestamp?: Date
      source?: string
      primaryMetric?: string
      synthetic?: boolean
    }
    let derived: DerivedMetrics | null = null
    mockCommitDerivedDisplayMetrics.mockImplementation(async (_userId: string, derive: (previous: unknown) => Promise<DerivedMetrics> | DerivedMetrics) => {
      derived = await derive(null)
      return { lss: derived.lss, ktl: derived.ktl, lf: derived.lf, lsb: derived.lsb, timestamp: asOf }
    })

    await updateLearningMetrics({
      userId: 'user-1',
      taskId: 'task-1',
      durationMinutes: 30,
      subjectiveDifficulty: 6,
      completed: true,
      timestamp: asOf
    })

    expect(derived).toEqual(expect.objectContaining({
      lss: expect.anything(),
      ktl: expect.anything(),
      lf: expect.anything(),
      lsb: expect.anything(),
    }))
    // 断言**具体刻度**而不是"落在某个范围里"：difficulty 6 → 内部 LSS = 6×10×0.8 ÷10 = 4.8
    // → display 契约 = 48；无前值：ktl = 48×0.5 = 24、lf = 48×0.3 = 14.4、lsb = 9.6。
    // 只有具体值才能拦住"多除/少除一个 10"这类错误（范围断言对 0.4 与 40 都放行）。
    expect(derived!.lss).toBe(48)
    expect(derived!.ktl).toBeCloseTo(24, 6)
    expect(derived!.lf).toBeCloseTo(14.4, 6)
    expect(derived!.lsb).toBeCloseTo(9.6, 6)
    // 落库后经 /10 收敛到 internal-10（品牌类型保证这一步只能走转换器）
    expect(toInternalTenScale(derived!.lss)).toBe(4.8)
    expect(derived!.source).toBe('task-completion')
    expect(derived!.primaryMetric).toBe('lsb')
  })

  it('rejects metric commit errors instead of returning fallback metrics', async () => {
    mockCommitDerivedDisplayMetrics.mockRejectedValue(new Error('commit failed'))

    await expect(updateLearningMetrics({
      userId: 'user-1',
      taskId: 'task-1',
      durationMinutes: 30,
      completed: true,
      timestamp: new Date('2026-07-19T08:30:00.000Z')
    })).rejects.toThrow('commit failed')
  })

  /**
   * 占位行标记（2026-10-17）：无主观难度时 LSS 是按默认难度 5 套公式算的，不是测量值。
   * 旧行为把它当等价真实行写库，与同课 teaching-wrapup 真实行并存时把日负荷算成两倍
   * （dedupeLessonRows 事后补救）。现在打 metadata.synthetic，读侧可显式区分而不是靠巧合猜。
   */
  describe('synthetic（占位值）标记', () => {
    const captureDerive = () => {
      interface CapturedDerivedMetrics {
        lss: number
        ktl: number
        lf: number
        lsb: number
        synthetic: boolean
      }
      let derived: CapturedDerivedMetrics | null = null
      mockCommitDerivedDisplayMetrics.mockImplementation(async (_userId: string, derive: (previous: unknown) => Promise<CapturedDerivedMetrics> | CapturedDerivedMetrics) => {
        derived = await derive(null)
        return { lss: derived.lss, ktl: derived.ktl, lf: derived.lf, lsb: derived.lsb, timestamp: new Date() }
      })
      return () => derived as CapturedDerivedMetrics
    }

    it('无 subjectiveDifficulty 且无显式 lssScore → synthetic=true', async () => {
      const getDerived = captureDerive()
      await updateLearningMetrics({ userId: 'user-1', taskId: 'task-1', durationMinutes: 30, completed: true })
      expect(getDerived().synthetic).toBe(true)
    })

    it('有 subjectiveDifficulty（真实测量）→ synthetic=false', async () => {
      const getDerived = captureDerive()
      await updateLearningMetrics({
        userId: 'user-1', taskId: 'task-1', durationMinutes: 30, subjectiveDifficulty: 6, completed: true,
      })
      expect(getDerived().synthetic).toBe(false)
    })

    it('调用方显式给 lssScore → synthetic=false（哪怕没有主观难度）', async () => {
      const getDerived = captureDerive()
      await updateLearningMetrics({
        userId: 'user-1', taskId: 'task-1', durationMinutes: 30, lssScore: 7.2, completed: true,
      })
      expect(getDerived().synthetic).toBe(false)
    })
  })
})
