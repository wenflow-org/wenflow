/**
 * 学习负荷（PMC / ACWR / loadBand）性质测试（fast-check）
 *
 * 学习负荷与认知负荷判据负责节奏控制（slow / moderate / fast）与课中脚手架切换。
 * 历史事故：
 *  - 绝对阈值（如 lf>=6）把习惯每天 3 节课的学习者永久判成高疲劳；
 *  - 冷启动前几天 ACWR=(1-λl)/(1-λk)=6 把新生第一节课误判为高疲劳；
 *  - loadBand=unknown 被误映射到 under/hint 导致误干预。
 *
 * 这里验证：
 *  - 半衰期 ↔ λ 互逆；
 *  - stepPmc 非负、凸组合有界、空闲日严格衰减且 LF 比 KTL 退得更快、replayDailySeries 无副作用；
 *  - classifyLoad 成熟态尺度无关（(ktl, lf) 与 (c*ktl, c*lf) 同判据）、冷启动护栏、推论自洽；
 *  - loadBand：unknown 恒落 0.5、loadBandFromIndex 单调分档且非有限输入返回 unknown。
 */
import fc from 'fast-check';
import {
  halfLifeForLambda,
  lambdaForHalfLife,
  replayDailySeries,
  stepPmc,
  type PmcState,
} from '../learning-load.pmc';
import { classifyLoad, LOAD_VERDICT_THRESHOLDS } from '../learning-load-verdict';
import {
  LOAD_BAND_INDEX,
  loadBandFromIndex,
  resolveLoadBand,
  type LoadBand,
} from '../load-band';

const nonNegFinite = fc.double({ min: 0, max: 1e4, noNaN: true });
const pmcStateArb: fc.Arbitrary<PmcState> = fc.record({
  ktl: nonNegFinite,
  lf: nonNegFinite,
});

const between = (value: number, a: number, b: number) => {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const slack = Math.max(Math.abs(lo), Math.abs(hi), hi - lo) * 1e-12 + 1e-12;
  return value >= lo - slack && value <= hi + slack;
};

describe('learning-load.pmc · 性质', () => {
  it('halfLifeForLambda 与 lambdaForHalfLife 互逆', () => {
    fc.assert(
      fc.property(fc.double({ min: 0.1, max: 365, noNaN: true }), (halfLife) => {
        const lambda = lambdaForHalfLife(halfLife);
        expect(lambda).toBeGreaterThan(0);
        expect(lambda).toBeLessThan(1);
        expect(halfLifeForLambda(lambda)).toBeCloseTo(halfLife, 8);
      }),
      { numRuns: 150 },
    );
  });

  it('stepPmc：非负、lsb === ktl - lf、凸组合有界、空闲日 LF 比 KTL 衰减更快', () => {
    fc.assert(
      fc.property(pmcStateArb, nonNegFinite, (prev, dayLoad) => {
        const next = stepPmc(prev, dayLoad);
        expect(next.ktl).toBeGreaterThanOrEqual(0);
        expect(next.lf).toBeGreaterThanOrEqual(0);
        expect(next.lsb).toBeCloseTo(next.ktl - next.lf, 10);
        expect(between(next.ktl, prev.ktl, dayLoad)).toBe(true);
        expect(between(next.lf, prev.lf, dayLoad)).toBe(true);
      }),
      { numRuns: 250 },
    );

    fc.assert(
      fc.property(
        fc.double({ min: 1e-3, max: 1e4, noNaN: true }),
        fc.double({ min: 1e-3, max: 1e4, noNaN: true }),
        (ktl, lf) => {
          const idle = stepPmc({ ktl, lf }, 0);
          expect(idle.ktl).toBeLessThan(ktl);
          expect(idle.lf).toBeLessThan(lf);
          expect(idle.lf / lf).toBeLessThan(idle.ktl / ktl);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('replayDailySeries 与逐日 stepPmc 一致，且不修改 prior', () => {
    fc.assert(
      fc.property(pmcStateArb, fc.array(nonNegFinite, { maxLength: 30 }), (prior, loads) => {
        const priorSnapshot = { ...prior };
        const replayed = replayDailySeries(loads, prior);
        expect(prior).toEqual(priorSnapshot);
        expect(replayed.length).toBe(loads.length);

        let cur = { ...prior };
        for (let i = 0; i < loads.length; i += 1) {
          const expected = stepPmc(cur, loads[i]);
          expect(replayed[i].ktl).toBeCloseTo(expected.ktl, 10);
          expect(replayed[i].lf).toBeCloseTo(expected.lf, 10);
          expect(replayed[i].lsb).toBeCloseTo(expected.lsb, 10);
          cur = { ktl: expected.ktl, lf: expected.lf };
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe('learning-load-verdict · 性质', () => {
  it('成熟态尺度无关：(ktl, lf) 等比例放大后 ACWR 与风险/节奏/恢复判据不变', () => {
    fc.assert(
      fc.property(
        fc.double({ min: LOAD_VERDICT_THRESHOLDS.minKtlForRatio, max: 200, noNaN: true }),
        fc.double({ min: 0, max: 500, noNaN: true }),
        fc.double({ min: 1, max: 50, noNaN: true }),
        (ktl, lf, scale) => {
          const base = classifyLoad({ ktl, lf });
          const scaled = classifyLoad({ ktl: ktl * scale, lf: lf * scale });
          expect(scaled.mature).toBe(true);
          expect(scaled.acwr).toBeCloseTo(base.acwr ?? 0, 10);
          expect(scaled.fatigueRisk).toBe(base.fatigueRisk);
          expect(scaled.pacing).toBe(base.pacing);
          expect(scaled.ramping).toBe(base.ramping);
          expect(scaled.recovered).toBe(base.recovered);
          expect(scaled.imbalanced).toBe(base.imbalanced);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('冷启动护栏：ktl 低于有效性下限时绝不误报高疲劳/失衡/加速', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: LOAD_VERDICT_THRESHOLDS.minKtlForRatio - 1e-6, noNaN: true }),
        fc.double({ min: 0, max: 1e4, noNaN: true }),
        (ktl, lf) => {
          const v = classifyLoad({ ktl, lf });
          expect(v.mature).toBe(false);
          expect(v.acwr).toBeNull();
          expect(v.fatigueRisk).toBe('low');
          expect(v.imbalanced).toBe(false);
          expect(v.accelerateReady).toBe(false);
          expect(v.pacing).toBe('moderate');
        },
      ),
      { numRuns: 200 },
    );
  });

  it('判据推论自洽：accelerateReady => recovered && fast；high => slow；ramping === (fatigueRisk !== low)', () => {
    fc.assert(
      fc.property(pmcStateArb, (snap) => {
        const v = classifyLoad(snap);
        expect(v.ramping).toBe(v.fatigueRisk !== 'low');
        if (v.fatigueRisk === 'high') expect(v.pacing).toBe('slow');
        if (v.accelerateReady) {
          expect(v.recovered).toBe(true);
          expect(v.pacing).toBe('fast');
          expect(v.mature).toBe(true);
        }
      }),
      { numRuns: 250 },
    );
  });
});

describe('load-band · 性质', () => {
  const rank: Record<Exclude<LoadBand, 'unknown'>, number> = {
    under: 0,
    flow: 1,
    hint: 2,
    overload: 3,
  };

  it('unknown 恒映射到 0.5，且 resolveLoadBand 优先认合法 loadBand', () => {
    expect(LOAD_BAND_INDEX.unknown).toBe(0.5);
    fc.assert(
      fc.property(fc.oneof(fc.double({ noNaN: true }), fc.constant(null), fc.constant('bad')), (rawIndex) => {
        expect(resolveLoadBand('unknown', rawIndex)).toBe('unknown');
      }),
      { numRuns: 100 },
    );
  });

  it('loadBandFromIndex 在数值区间单调分档，非有限/非法输入返回 unknown', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -10, max: 10, noNaN: true }),
        fc.double({ min: 0, max: 10, noNaN: true }),
        (x, delta) => {
          const b1 = loadBandFromIndex(x);
          const b2 = loadBandFromIndex(x + delta);
          expect(b1).not.toBe('unknown');
          expect(b2).not.toBe('unknown');
          expect(rank[b2 as Exclude<LoadBand, 'unknown'>]).toBeGreaterThanOrEqual(
            rank[b1 as Exclude<LoadBand, 'unknown'>],
          );
        },
      ),
      { numRuns: 200 },
    );

    expect(loadBandFromIndex(Number.NaN)).toBe('unknown');
    expect(loadBandFromIndex(Number.POSITIVE_INFINITY)).toBe('unknown');
    expect(loadBandFromIndex('')).toBe('unknown');
    expect(loadBandFromIndex(null)).toBe('unknown');
  });
});
