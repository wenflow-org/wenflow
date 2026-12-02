import {
  BKT_PARAM_TIERS,
  clamp01,
  updateBelief,
  validateBktParams,
  type BktParams,
} from '../concept-belief.service';

function runSyntheticStream(
  trueMastered: boolean,
  params: BktParams,
  steps: number,
  seed: number,
): number {
  let p = params.pL0;
  let x = seed;
  for (let i = 0; i < steps; i++) {
    x = (1664525 * x + 1013904223) >>> 0;
    const u = x / 0xffffffff;
    const pCorrect = trueMastered ? (1 - params.pS) : params.pG;
    const observed = u < pCorrect;
    p = updateBelief(p, observed, params);
  }
  return p;
}

describe('BKT 合成真值还原与极端边界压测', () => {
  it('合成真值还原：含猜对/失误噪声的观测流能收敛到各自真实掌握态', () => {
    for (const [tier, params] of Object.entries(BKT_PARAM_TIERS)) {
      expect(validateBktParams(params, `test:${tier}`)).toEqual([]);
      const diagnosticParams = { ...params, pT: 0 };
      const postMastered = runSyntheticStream(true, diagnosticParams, 15, 101);
      const postUnmastered = runSyntheticStream(false, diagnosticParams, 15, 101);
      expect(postMastered).toBeGreaterThan(0.85);
      expect(postUnmastered).toBeLessThan(0.25);
      expect(postMastered).toBeGreaterThan(postUnmastered);
    }
  });

  it('边界压测：连续 100 次全错 / 全对 / 交替震荡始终保持在 [0, 1] 且无 NaN', () => {
    const params = BKT_PARAM_TIERS.medium;

    let pFail = params.pL0;
    for (let i = 0; i < 100; i++) {
      pFail = updateBelief(pFail, false, params);
      expect(Number.isFinite(pFail)).toBe(true);
      expect(pFail).toBeGreaterThanOrEqual(0);
      expect(pFail).toBeLessThanOrEqual(1);
    }

    let pPass = params.pL0;
    for (let i = 0; i < 100; i++) {
      pPass = updateBelief(pPass, true, params);
      expect(Number.isFinite(pPass)).toBe(true);
      expect(pPass).toBeGreaterThanOrEqual(0);
      expect(pPass).toBeLessThanOrEqual(1);
    }
    expect(pPass).toBeGreaterThan(0.95);

    let pOsc = params.pL0;
    for (let i = 0; i < 100; i++) {
      pOsc = updateBelief(pOsc, i % 2 === 0, params);
      expect(Number.isFinite(pOsc)).toBe(true);
      expect(pOsc).toBeGreaterThanOrEqual(0);
      expect(pOsc).toBeLessThanOrEqual(1);
    }

    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(Number.POSITIVE_INFINITY)).toBe(0);
  });
});
