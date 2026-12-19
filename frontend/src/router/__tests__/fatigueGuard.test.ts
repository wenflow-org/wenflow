import { describe, expect, it, vi } from 'vitest';
import { createFatigueNavigationGuard, isCriticalFatigueState } from '../fatigueGuard';

describe('fatigueGuard', () => {
  it('only critical / high fatigue blocks; warning band and normal are allowed', () => {
    expect(isCriticalFatigueState({ suggestion: { level: 'critical' }, verdict: { fatigueRisk: 'high' } })).toBe(true);
    expect(isCriticalFatigueState({ suggestion: { level: 'warning' }, verdict: { fatigueRisk: 'medium' } })).toBe(false);
    expect(isCriticalFatigueState({ suggestion: { level: 'normal' }, verdict: { fatigueRisk: 'low' } })).toBe(false);
    expect(isCriticalFatigueState(null)).toBe(false);
  });

  it('redirects only V2LearningPage to learning-state; evaluation stays allowed', async () => {
    const getState = vi.fn(async () => ({ suggestion: { level: 'critical' }, verdict: { fatigueRisk: 'high' } }));
    const guard = createFatigueNavigationGuard(getState);
    expect(await guard({ name: 'V2LearningPage' })).toMatchObject({ path: '/learning-state', query: { from: 'fatigue' } });
    expect(await guard({ name: 'LearningEvaluationPage' })).toBe(true);
    expect(getState).toHaveBeenCalledTimes(1);
    expect(await guard({ name: 'V2Dashboard' })).toBe(true);
  });

  it('fails open when state loading throws, and passes through for low fatigue', async () => {
    const broken = createFatigueNavigationGuard(async () => { throw new Error('network'); });
    expect(await broken({ name: 'V2LearningPage' })).toBe(true);
    const low = createFatigueNavigationGuard(async () => ({ suggestion: { level: 'normal' }, verdict: { fatigueRisk: 'low' } }));
    expect(await low({ name: 'V2LearningPage' })).toBe(true);
  });
});