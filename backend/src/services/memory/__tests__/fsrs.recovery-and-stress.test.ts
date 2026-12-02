import {
  FSRS_DEFAULT_RETENTION,
  FSRS_MIN_FIRST_INTERVAL_DAYS,
  FSRS_MIN_STABILITY,
  fsrsRetrievability,
  fsrsSchedule,
  type FsrsGradeCode,
  type FsrsMemoryState,
} from '../fsrs';

const DAY_MS = 24 * 60 * 60 * 1000;

function simulateDeterministicLearner(params: {
  trueRecallProb: number;
  steps: number;
  stepIntervalDays: number;
  seed: number;
}): { finalState: FsrsMemoryState; recallRate: number; predictedEndR: number } {
  let state: FsrsMemoryState | null = null;
  let now = new Date('2026-01-01T09:00:00Z');
  let x = params.seed;
  let passes = 0;

  for (let i = 0; i < params.steps; i++) {
    // Deterministic LCG PRNG in [0, 1)
    x = (1664525 * x + 1013904223) >>> 0;
    const u = x / 0xffffffff;
    const recalled = u < params.trueRecallProb;
    if (recalled) passes += 1;
    const grade: FsrsGradeCode = recalled ? 3 : 1;
    const scheduled = fsrsSchedule(state, grade, now, FSRS_DEFAULT_RETENTION);
    state = scheduled.state;
    now = new Date(now.getTime() + params.stepIntervalDays * DAY_MS);
  }

  return {
    finalState: state!,
    recallRate: passes / params.steps,
    predictedEndR: fsrsRetrievability(state!, now),
  };
}

describe('FSRS 合成真值还原与极端边界压测', () => {
  it('合成真值区分：高保持率学习者收敛到显著更高的稳定性与更低难度', () => {
    const stable = simulateDeterministicLearner({
      trueRecallProb: 0.92,
      steps: 16,
      stepIntervalDays: 3,
      seed: 42,
    });
    const forgetting = simulateDeterministicLearner({
      trueRecallProb: 0.30,
      steps: 16,
      stepIntervalDays: 3,
      seed: 42,
    });

    expect(stable.recallRate).toBeGreaterThan(forgetting.recallRate);
    expect(stable.finalState.stability).toBeGreaterThan(forgetting.finalState.stability * 2);
    expect(stable.finalState.difficulty).toBeLessThan(forgetting.finalState.difficulty);
    expect(stable.finalState.lapses).toBeLessThan(forgetting.finalState.lapses);
    expect(stable.predictedEndR).toBeGreaterThan(forgetting.predictedEndR);
  });

  it('边界压测：0 天高频连续重复 50 次不发散、不产生 NaN', () => {
    const t0 = new Date('2026-06-01T10:00:00Z');
    let state: FsrsMemoryState | null = null;
    for (let i = 0; i < 50; i++) {
      const res = fsrsSchedule(state, 3, t0, FSRS_DEFAULT_RETENTION);
      state = res.state;
      expect(Number.isFinite(state.stability)).toBe(true);
      expect(Number.isFinite(state.difficulty)).toBe(true);
      expect(state.stability).toBeGreaterThanOrEqual(FSRS_MIN_STABILITY);
      expect(state.difficulty).toBeGreaterThanOrEqual(1);
      expect(state.difficulty).toBeLessThanOrEqual(10);
      expect(res.intervalDays).toBeGreaterThanOrEqual(FSRS_MIN_FIRST_INTERVAL_DAYS);
    }
  });

  it('边界压测：连续 20 次 Again 失误风暴，稳定性有地板保护且不坍缩为 0/NaN', () => {
    let now = new Date('2026-06-01T10:00:00Z');
    let state: FsrsMemoryState | null = null;
    for (let i = 0; i < 20; i++) {
      const res = fsrsSchedule(state, 1, now, FSRS_DEFAULT_RETENTION);
      state = res.state;
      expect(Number.isFinite(state.stability)).toBe(true);
      expect(state.stability).toBeGreaterThanOrEqual(FSRS_MIN_STABILITY);
      expect(state.difficulty).toBeGreaterThanOrEqual(1);
      expect(state.difficulty).toBeLessThanOrEqual(10);
      expect(res.intervalDays).toBeGreaterThanOrEqual(FSRS_MIN_FIRST_INTERVAL_DAYS);
      now = new Date(now.getTime() + DAY_MS);
    }
    expect(state!.lapses).toBeGreaterThan(0);
  });

  it('边界压测：365 天超长间隔与干扰乘数后的恢复', () => {
    const t0 = new Date('2025-01-01T00:00:00Z');
    const first = fsrsSchedule(null, 4, t0, FSRS_DEFAULT_RETENTION);
    const afterYear = new Date(t0.getTime() + 365 * DAY_MS);
    const rAtYear = fsrsRetrievability(first.state, afterYear);
    expect(rAtYear).toBeGreaterThan(0);
    expect(rAtYear).toBeLessThan(0.9);

    const recovered = fsrsSchedule(first.state, 3, afterYear, FSRS_DEFAULT_RETENTION);
    expect(Number.isFinite(recovered.state.stability)).toBe(true);
    expect(recovered.intervalDays).toBeGreaterThanOrEqual(FSRS_MIN_FIRST_INTERVAL_DAYS);
  });
});
