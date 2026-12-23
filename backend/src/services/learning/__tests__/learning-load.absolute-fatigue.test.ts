/**
 * 绝对疲劳安全阀（2026-12-18）回归：连日多课让 ktl≈lf≈10.7（ACWR=1.0）时，
 * classifyLoad 的相对量判据仍保持尺度无关，但页面/快照/控制面必须用同一绝对阀。
 */
import { ABSOLUTE_FATIGUE_SAFETY_LF, classifyLoad, isAbsoluteFatigueHigh } from '../learning-load-verdict';

describe('isAbsoluteFatigueHigh · 绝对疲劳安全阀', () => {
  it('lf > 8.5（display > 85）才触发，边界 8.5 不触发', () => {
    expect(ABSOLUTE_FATIGUE_SAFETY_LF).toBe(8.5);
    expect(isAbsoluteFatigueHigh(8.5)).toBe(false);
    expect(isAbsoluteFatigueHigh(8.51)).toBe(true);
    expect(isAbsoluteFatigueHigh(10.7)).toBe(true);
    expect(isAbsoluteFatigueHigh(null)).toBe(false);
    expect(isAbsoluteFatigueHigh(Number.NaN)).toBe(false);
  });

  it('classifyLoad 仍保持 ACWR 相对量语义（不因绝对阀破坏尺度无关）', () => {
    const v = classifyLoad({ ktl: 10.7, lf: 10.7 });
    expect(v.acwr).toBeCloseTo(1, 6);
    expect(v.fatigueRisk).toBe('low');
    expect(v.pacing).toBe('moderate');
  });
});
