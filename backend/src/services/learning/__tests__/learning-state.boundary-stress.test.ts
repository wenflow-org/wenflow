import {
  PMC_KTL_LAMBDA,
  PMC_LF_LAMBDA,
  replayDailySeries,
  stepPmc,
} from '../learning-load.pmc';

describe('学习负荷 PMC / LSS 极端边界压测', () => {
  it('高频刷课日（单日极高负荷）后接 365 天空闲衰减：KTL/LF 正确回落且不产生 NaN/负数', () => {
    const burst = stepPmc({ ktl: 0, lf: 0 }, 500);
    expect(Number.isFinite(burst.ktl)).toBe(true);
    expect(Number.isFinite(burst.lf)).toBe(true);
    expect(burst.lf).toBeGreaterThan(burst.ktl);
    expect(burst.lsb).toBeLessThan(0); // 短期疲劳高于长期体能 → 负状态平衡

    const idleDays = Array.from({ length: 365 }, () => 0);
    const decay = replayDailySeries(idleDays, { ktl: burst.ktl, lf: burst.lf });
    const tail = decay[decay.length - 1];
    expect(Number.isFinite(tail.ktl)).toBe(true);
    expect(Number.isFinite(tail.lf)).toBe(true);
    expect(tail.ktl).toBeGreaterThanOrEqual(0);
    expect(tail.lf).toBeGreaterThanOrEqual(0);
    expect(tail.lf).toBeLessThan(0.01);
    expect(tail.ktl).toBeLessThan(0.01);
  });

  it('负数或非有限负荷输入被安全钳制为 0，λ 半衰期顺序保持 LF 衰减快于 KTL', () => {
    const nanStep = stepPmc({ ktl: 10, lf: 10 }, Number.NaN);
    expect(nanStep.dayLoad).toBe(0);
    expect(nanStep.ktl).toBeCloseTo(10 * PMC_KTL_LAMBDA, 6);
    expect(nanStep.lf).toBeCloseTo(10 * PMC_LF_LAMBDA, 6);
    expect(nanStep.lsb).toBeGreaterThan(0);

    const negStep = stepPmc({ ktl: 10, lf: 10 }, -999);
    expect(negStep.dayLoad).toBe(0);
    expect(Number.isFinite(negStep.lsb)).toBe(true);
  });
});
