import { DEFAULT_PREDICTION_WAIT_MS, resolvePredictionWaitMs, waitWithinBudget } from '../prediction-budget';

describe('prediction-budget', () => {
  it('uses 4s default and supports explicit override, invalid values fall back', () => {
    expect(DEFAULT_PREDICTION_WAIT_MS).toBe(4000);
    expect(resolvePredictionWaitMs('2500')).toBe(2500);
    expect(resolvePredictionWaitMs('0')).toBe(0);
    expect(resolvePredictionWaitMs('oops')).toBe(DEFAULT_PREDICTION_WAIT_MS);
    expect(resolvePredictionWaitMs('')).toBe(DEFAULT_PREDICTION_WAIT_MS);
  });

  it('returns true when prediction finishes inside budget, false when budget expires', async () => {
    const fast = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 10));
    await expect(waitWithinBudget(fast, 200)).resolves.toBe(true);
    const slow = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 300));
    await expect(waitWithinBudget(slow, 30)).resolves.toBe(false);
  });

  it('fails open on rejected prediction and short-circuits zero budget', async () => {
    await expect(waitWithinBudget(Promise.reject(new Error('x')), 100)).resolves.toBe(true);
    await expect(waitWithinBudget(new Promise(() => {}), 0)).resolves.toBe(false);
  });
});