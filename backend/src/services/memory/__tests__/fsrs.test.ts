import {
  fsrsGradeFromStatus,
  fsrsGradeFromOutcome,
  fsrsEmptyState,
  fsrsStateFromLegacy,
  fsrsSchedule,
  fsrsRetrievability,
  FSRS_MIN_STABILITY,
} from '../fsrs'
import { Rating, fsrs } from 'ts-fsrs'

const DAY_MS = 24 * 60 * 60 * 1000

describe('fsrs grade 映射', () => {
  it('mastered + progress>=100 → Easy', () => {
    expect(fsrsGradeFromStatus('mastered', 100)).toBe(Rating.Easy)
  })
  it('mastered → Good', () => {
    expect(fsrsGradeFromStatus('mastered', 80)).toBe(Rating.Good)
  })
  it('review → Hard', () => {
    expect(fsrsGradeFromStatus('review', 50)).toBe(Rating.Hard)
  })
  it('learning → Hard；pending → Again（有推进≠回忆失败）', () => {
    expect(fsrsGradeFromStatus('learning', 30)).toBe(Rating.Hard)
    expect(fsrsGradeFromStatus('pending', 0)).toBe(Rating.Again)
  })
})

/**
 * 课末看板项 → FSRS 成绩（FSRS 通电 2026-10-07）：证据门语义表钉死。
 * 有证据 → 复用 fsrsGradeFromStatus 四档；无证据 → null（调用方保持「无 grade 路径」）。
 */
describe('fsrsGradeFromOutcome（课末看板项：宁缺勿滥的证据门）', () => {
  it('有证据（learning/mastered 且 progress>0）→ 与 fsrsGradeFromStatus 同档', () => {
    expect(fsrsGradeFromOutcome('mastered', 100)).toBe(Rating.Easy)
    expect(fsrsGradeFromOutcome('mastered', 60)).toBe(Rating.Good)
    expect(fsrsGradeFromOutcome('learning', 40)).toBe(Rating.Hard)
  })

  it('无状态证据：pending（本节课未开始）→ null，不写 Again 误伤', () => {
    expect(fsrsGradeFromOutcome('pending', 0)).toBeNull()
    expect(fsrsGradeFromOutcome('pending', 60)).toBeNull()
  })

  it('review（到期复习点）→ null：复习成绩由 ReviewCompletedConsumer 单一写入', () => {
    expect(fsrsGradeFromOutcome('review', 50)).toBeNull()
    expect(fsrsGradeFromOutcome('review', 0)).toBeNull()
  })

  it('无进度变化（progress≤0 / 非法 progress）→ null', () => {
    expect(fsrsGradeFromOutcome('mastered', 0)).toBeNull()
    expect(fsrsGradeFromOutcome('learning', 0)).toBeNull()
    expect(fsrsGradeFromOutcome('learning', -10)).toBeNull()
    expect(fsrsGradeFromOutcome('learning', Number.NaN)).toBeNull()
  })
})

describe('fsrs 状态初始化', () => {
  it('空状态', () => {
    const s = fsrsEmptyState()
    expect(s.stability).toBe(0)
    expect(s.reps).toBe(0)
    expect(s.lastReviewAt).toBeNull()
  })

  it('从 legacy 字段迁移（mastery 越高稳定性越高）', () => {
    const low = fsrsStateFromLegacy(0.2, 1, null)
    const high = fsrsStateFromLegacy(0.9, 5, null)
    expect(high.stability).toBeGreaterThan(low.stability)
    expect(high.reps).toBe(5)
    expect(low.lastReviewAt).toBeNull()
  })
})

describe('fsrs 调度核心', () => {
  it('首次 Good 复习建立稳定性（>0）', () => {
    const r = fsrsSchedule(null, Rating.Good, new Date())
    expect(r.state.stability).toBeGreaterThan(0)
    expect(r.state.lastReviewAt).not.toBeNull()
    expect(r.intervalDays).toBeGreaterThanOrEqual(1)
  })

  it('连续 Good 复习后稳定性单调递增（间隔拉长）', () => {
    let state = fsrsEmptyState()
    let prevStability = 0
    const now = new Date()
    for (let i = 0; i < 3; i++) {
      const r = fsrsSchedule(state, Rating.Good, new Date(now.getTime() + i * 3 * DAY_MS))
      if (i > 0) {
        expect(r.state.stability).toBeGreaterThan(prevStability)
      }
      prevStability = r.state.stability
      state = r.state
    }
    expect(state.reps).toBe(3)
  })

  it('Again（失败）后稳定性低于 Good（失败缩短间隔）', () => {
    const base = fsrsSchedule(null, Rating.Good, new Date()).state
    const afterGood = fsrsSchedule(base, Rating.Good, new Date(Date.now() + 3 * DAY_MS)).state
    const afterAgain = fsrsSchedule(base, Rating.Again, new Date(Date.now() + 3 * DAY_MS)).state
    expect(afterAgain.stability).toBeLessThan(afterGood.stability)
    expect(afterAgain.lapses).toBeGreaterThan(base.lapses)
  })

  it('intervalDays 至少 1 天（保护睡眠巩固窗口）', () => {
    const r = fsrsSchedule(null, Rating.Good, new Date())
    expect(r.intervalDays).toBeGreaterThanOrEqual(1)
  })

  it('desiredRetention 越高间隔越短（可作教学旋钮）', () => {
    const loose = fsrsSchedule(null, Rating.Good, new Date(), 0.8)
    const strict = fsrsSchedule(null, Rating.Good, new Date(), 0.95)
    expect(strict.intervalDays).toBeLessThanOrEqual(loose.intervalDays)
  })
})

/**
 * 间隔与可提取率都必须跟 ts-fsrs 同一条口径（2026-11-30）。
 * 背景：① 间隔此前直接取 round(stability)，只在目标保留率 0.9 下成立（0.95 排长约 2.5 倍、0.8 排短到约 1/3.3）；
 *       ② fsrsRetrievability 内联的是 FSRS-5 常数（19/81、-0.5），而 ts-fsrs ≥ 5.4 的调度器是 FSRS-6
 *          （decay = -0.1542），逾期项可提取率被系统性低估（t=6S：0.645 vs 0.743）。
 */
describe('与 ts-fsrs 同口径（间隔公式 / FSRS-6 遗忘曲线）', () => {
  const schedulerFor = (retention: number) => fsrs({ request_retention: retention, enable_short_term: false })

  it('默认目标 0.9：间隔 = round(stability)（与改造前逐日一致，生产行为不变）', () => {
    let state = fsrsEmptyState()
    const now = new Date()
    for (let i = 0; i < 5; i++) {
      const r = fsrsSchedule(state, i % 2 === 0 ? Rating.Good : Rating.Hard, new Date(now.getTime() + i * 3 * DAY_MS))
      expect(r.intervalDays).toBe(Math.max(1, Math.round(r.state.stability)))
      state = r.state
    }
  })

  it('非 0.9 目标：间隔 = round(S × ts-fsrs intervalModifier)，不再恒等于 round(S)', () => {
    const base = fsrsSchedule(
      fsrsSchedule(null, Rating.Good, new Date()).state,
      Rating.Good,
      new Date(Date.now() + 3 * DAY_MS),
    ).state
    const reviewAt = new Date(Date.now() + 30 * DAY_MS)
    const next = fsrsSchedule(base, Rating.Good, reviewAt, 0.9)
    expect(next.state.stability).toBeGreaterThan(20) // 稳定性够大，0.9 与 0.95 的差异才落得到整数天上
    const intervalAt = (retention: number) => fsrsSchedule(base, Rating.Good, reviewAt, retention).intervalDays
    for (const retention of [0.95, 0.9, 0.8]) {
      expect(intervalAt(retention))
        .toBe(Math.max(1, Math.round(next.state.stability * schedulerFor(retention).calculate_interval_modifier(retention))))
    }
    // 方向：更高保留率 → 更短间隔（此前三种目标保留率给出同一个间隔，这条断言恒等通过）
    expect(intervalAt(0.95)).toBeLessThan(intervalAt(0.9))
    expect(intervalAt(0.8)).toBeGreaterThan(intervalAt(0.9))
  })

  it('可提取率 = ts-fsrs 遗忘曲线（FSRS-6），不再是衰减偏快的 FSRS-5 内联式', () => {
    const scheduler = schedulerFor(0.9)
    for (const stability of [2, 10, 37]) {
      for (const mult of [0.5, 1, 3, 6]) {
        const last = new Date('2026-11-01T00:00:00Z')
        const state = { stability, difficulty: 5, reps: 3, lapses: 0, lastReviewAt: last }
        const now = new Date(last.getTime() + stability * mult * DAY_MS)
        expect(fsrsRetrievability(state, now)).toBeCloseTo(scheduler.forgetting_curve(stability * mult, stability), 8)
      }
    }
    // 旧内联式（FSRS-5）在 t=6S 处给 0.645，比 FSRS-6 的 0.743 低约 10 个点——锁住不再回退
    const overdue = { stability: 10, difficulty: 5, reps: 3, lapses: 0, lastReviewAt: new Date('2026-11-01T00:00:00Z') }
    expect(fsrsRetrievability(overdue, new Date(overdue.lastReviewAt.getTime() + 60 * DAY_MS))).toBeGreaterThan(0.74)
  })
})

describe('fsrs lapses（2026-09-17 起落库；此前 5 处硬编码 0、schema 无列）', () => {
  it('Review 态的卡再判 Again → lapses 递增（卡壳与"第一次学"从此可区分）', () => {
    const now = new Date()
    const base = fsrsSchedule(null, Rating.Good, now).state
    const reviewed = fsrsSchedule(base, Rating.Good, new Date(now.getTime() + 3 * DAY_MS)).state
    expect(reviewed.lapses).toBe(0)
    const lapsed = fsrsSchedule(reviewed, Rating.Again, new Date(now.getTime() + 6 * DAY_MS)).state
    expect(lapsed.lapses).toBe(1)
  })

  /**
   * 刻画性断言（实测 2026-09-17）：在 `enable_short_term: false` 下，lapses **不改变**
   * stability/difficulty/interval —— ts-fsrs 内部虽据此把卡判为 Relearning，但短期步进关闭时
   * Relearning 与 Review 的调度结果相同。
   * ⇒ 落库 lapses 的价值在**计数本身**（卡壳率/leech 判定/E4 参数拟合的必需维度），
   *   而不是"间隔因此变短"。若将来打开 enable_short_term，此断言会失败 = 提醒行为已变。
   */
  it('（刻画）lapses 不改调度：同一成绩下 stability/difficulty/interval 与 lapses 无关', () => {
    const now = new Date()
    const reviewed = fsrsSchedule(
      fsrsSchedule(null, Rating.Good, now).state,
      Rating.Good,
      new Date(now.getTime() + 3 * DAY_MS),
    ).state
    for (const grade of [1, 2, 3, 4] as const) {
      const at = new Date(now.getTime() + 10 * DAY_MS)
      const asReview = fsrsSchedule({ ...reviewed, lapses: 0 }, grade, at)
      const asRelearning = fsrsSchedule({ ...reviewed, lapses: 2 }, grade, at)
      expect(asRelearning.state.stability).toBe(asReview.state.stability)
      expect(asRelearning.state.difficulty).toBe(asReview.state.difficulty)
      expect(asRelearning.intervalDays).toBe(asReview.intervalDays)
    }
  })
})

describe('FSRS 稳定性地板（S_MIN 守卫）', () => {
  it('调度结果不低于地板（干扰惩罚不得把状态压成非法值）', () => {
    const r = fsrsSchedule(
      { stability: FSRS_MIN_STABILITY, difficulty: 9.97, reps: 3, lapses: 1, lastReviewAt: new Date() },
      Rating.Again,
      new Date(),
    )
    expect(r.state.stability).toBeGreaterThanOrEqual(FSRS_MIN_STABILITY)
    expect(r.intervalDays).toBeGreaterThanOrEqual(1)
  })

  it('历史行稳定性低于地板（干扰惩罚 ×0.85 压出的 0.00085）读回不抛 Invalid memory state', () => {
    expect(() => fsrsSchedule(
      { stability: 0.00085, difficulty: 9.97, reps: 2, lapses: 1, lastReviewAt: new Date() },
      Rating.Again,
      new Date(),
    )).not.toThrow()
  })
})

describe('fsrs 可提取率', () => {
  it('无状态返回 0', () => {
    expect(fsrsRetrievability(fsrsEmptyState(), new Date())).toBe(0)
  })

  it('随时间衰减（越久越低）', () => {
    const state = fsrsSchedule(null, Rating.Good, new Date()).state
    const rSoon = fsrsRetrievability(state, new Date(state.lastReviewAt!.getTime() + 1 * DAY_MS))
    const rLate = fsrsRetrievability(state, new Date(state.lastReviewAt!.getTime() + 30 * DAY_MS))
    expect(rSoon).toBeGreaterThan(rLate)
  })

  it('结果钳制 0-1', () => {
    const state = fsrsSchedule(null, Rating.Good, new Date()).state
    expect(fsrsRetrievability(state, state.lastReviewAt!)).toBeLessThanOrEqual(1 + 1e-9)
    expect(fsrsRetrievability(state, new Date(state.lastReviewAt!.getTime() + 3650 * DAY_MS))).toBeGreaterThanOrEqual(0)
  })
})