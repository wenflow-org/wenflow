/**
 * FSRS-6 记忆调度引擎性质测试（fast-check）
 *
 * FSRS 调度直接决定概念何时到期复习与稳定性是否跌破合法下限。
 * 历史事故：
 *  - 语义干扰惩罚（×0.85）把 0.001 稳定性压到 0.00085 导致 ts-fsrs 报 Invalid memory state 死信停摆；
 *  - pending / progress<=0 的看板项被记成 Again，系统性压低 stability 并累加 lapses；
 *  - 目标保留率与 intervalDays 换算公式不一致。
 *
 * 这里验证对任意合法/边界输入成立的不变量：
 *  - 调度输出：stability >= FSRS_MIN_STABILITY、difficulty ∈ [1, 10]、reps === prev.reps + 1、intervalDays >= 1；
 *  - 地板恢复：低于 FSRS_MIN_STABILITY 的历史脏数据输入不抛错且被夹回合法范围；
 *  - 保留率单调性：目标保留率越高，反算的复习间隔越短（r2 > r1 => I(r2, S) <= I(r1, S)）；
 *  - 公式同源：fsrsSchedule(...).intervalDays === fsrsIntervalDaysForStability(state.stability, r)；
 *  - 证据门：pending / review / progress<=0 一律返回 null；learning / mastered 且 progress>0 与 fsrsGradeFromStatus 一致；
 *  - 迁移初始化：fsrsStateFromLegacy 恒产出合法状态（stability >= 1, difficulty === 5, lapses === 0）。
 */
import fc from 'fast-check';
import {
  FSRS_MIN_FIRST_INTERVAL_DAYS,
  FSRS_MIN_STABILITY,
  fsrsEmptyState,
  fsrsGradeFromOutcome,
  fsrsGradeFromStatus,
  fsrsIntervalDaysForStability,
  fsrsSchedule,
  fsrsStateFromLegacy,
  type FsrsGradeCode,
  type FsrsMemoryState,
} from '../fsrs';

const gradeArb = fc.constantFrom<FsrsGradeCode>(1, 2, 3, 4);
const retentionArb = fc.double({ min: 0.5, max: 0.99, noNaN: true });
const anyRetentionArb = fc.oneof(
  retentionArb,
  fc.double({ min: -10, max: 10, noNaN: true }),
  fc.constant(Number.NaN),
);

const validStateArb: fc.Arbitrary<FsrsMemoryState> = fc
  .record({
    stability: fc.double({ min: FSRS_MIN_STABILITY, max: 3650, noNaN: true }),
    difficulty: fc.double({ min: 1, max: 10, noNaN: true }),
    reps: fc.integer({ min: 1, max: 500 }),
    lapses: fc.integer({ min: 0, max: 100 }),
    lastReviewMs: fc.integer({ min: Date.UTC(2024, 0, 1), max: Date.UTC(2026, 6, 1) }),
  })
  .map(({ stability, difficulty, reps, lapses, lastReviewMs }) => ({
    stability,
    difficulty,
    reps,
    lapses,
    lastReviewAt: new Date(lastReviewMs),
  }));

const reviewTimeArb = fc
  .integer({ min: Date.UTC(2026, 6, 2), max: Date.UTC(2028, 0, 1) })
  .map((ms) => new Date(ms));

describe('fsrs · 性质', () => {
  it('任意前态 + 成绩 + 保留率：输出恒有界且 reps 单调 +1', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.constant(fsrsEmptyState()), validStateArb),
        gradeArb,
        reviewTimeArb,
        anyRetentionArb,
        (prev, grade, now, retention) => {
          const out = fsrsSchedule(prev, grade, now, retention);
          expect(Number.isFinite(out.state.stability)).toBe(true);
          expect(out.state.stability).toBeGreaterThanOrEqual(FSRS_MIN_STABILITY);
          expect(Number.isFinite(out.state.difficulty)).toBe(true);
          expect(out.state.difficulty).toBeGreaterThanOrEqual(1);
          expect(out.state.difficulty).toBeLessThanOrEqual(10);
          expect(out.state.reps).toBe((prev?.reps ?? 0) + 1);
          expect(Number.isInteger(out.intervalDays)).toBe(true);
          expect(out.intervalDays).toBeGreaterThanOrEqual(FSRS_MIN_FIRST_INTERVAL_DAYS);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('低于 FSRS_MIN_STABILITY 的脏稳定性读入时不抛错，且恢复到合法下限以上', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1e-9, max: FSRS_MIN_STABILITY, noNaN: true }),
        fc.double({ min: 1, max: 10, noNaN: true }),
        gradeArb,
        reviewTimeArb,
        (subFloorStability, difficulty, grade, now) => {
          const corrupted: FsrsMemoryState = {
            stability: subFloorStability,
            difficulty,
            reps: 3,
            lapses: 1,
            lastReviewAt: new Date(now.getTime() - 86400000),
          };
          const out = fsrsSchedule(corrupted, grade, now);
          expect(out.state.stability).toBeGreaterThanOrEqual(FSRS_MIN_STABILITY);
          expect(Number.isFinite(out.intervalDays)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('保留率单调性：目标保留率越高，反算间隔越短', () => {
    fc.assert(
      fc.property(
        fc.double({ min: FSRS_MIN_STABILITY, max: 3650, noNaN: true }),
        fc.double({ min: 0.5, max: 0.94, noNaN: true }),
        fc.double({ min: 0.01, max: 0.05, noNaN: true }),
        (stability, r1, delta) => {
          const r2 = Math.min(0.99, r1 + delta);
          const i1 = fsrsIntervalDaysForStability(stability, r1);
          const i2 = fsrsIntervalDaysForStability(stability, r2);
          expect(i2).toBeLessThanOrEqual(i1);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('公式同源：fsrsSchedule 的 intervalDays 与 fsrsIntervalDaysForStability 完全一致', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), validStateArb),
        gradeArb,
        reviewTimeArb,
        retentionArb,
        (prev, grade, now, retention) => {
          const scheduled = fsrsSchedule(prev, grade, now, retention);
          const recomputed = fsrsIntervalDaysForStability(scheduled.state.stability, retention);
          expect(scheduled.intervalDays).toBe(recomputed);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('证据门：pending / review / progress<=0 返回 null；有进展的 learning / mastered 与 fsrsGradeFromStatus 对齐', () => {
    const statusArb = fc.constantFrom<'pending' | 'learning' | 'mastered' | 'review'>(
      'pending',
      'learning',
      'mastered',
      'review',
    );
    const progressArb = fc.oneof(
      fc.double({ min: -50, max: 200, noNaN: true }),
      fc.constant(0),
      fc.constant(Number.NaN),
    );

    fc.assert(
      fc.property(statusArb, progressArb, (status, progress) => {
        const grade = fsrsGradeFromOutcome(status, progress);
        const validEvidence = (status === 'learning' || status === 'mastered') && Number.isFinite(progress) && progress > 0;
        if (!validEvidence) {
          expect(grade).toBeNull();
        } else {
          expect(grade).toBe(fsrsGradeFromStatus(status, progress));
        }
      }),
      { numRuns: 200 },
    );
  });

  it('legacy 迁移状态恒有效（stability>=1, difficulty===5, reps>=0, lapses===0）', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.double({ min: -5, max: 5, noNaN: true }), fc.constant(Number.NaN)),
        fc.integer({ min: -5, max: 100 }),
        fc.option(fc.constant('2026-10-01T00:00:00.000Z'), { nil: null }),
        (mastery, count, lastSeen) => {
          const state = fsrsStateFromLegacy(mastery, count, lastSeen);
          expect(state.stability).toBeGreaterThanOrEqual(1);
          expect(state.difficulty).toBe(5);
          expect(state.reps).toBeGreaterThanOrEqual(0);
          expect(state.lapses).toBe(0);
        },
      ),
      { numRuns: 150 },
    );
  });
});
