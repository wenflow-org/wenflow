/**
 * 2026-12-19 真实数据回归：展示 100/100 是 ×10 封顶，真实内部值可能远超 10（本账号 34.54/28.74）。
 * 绝对安全阀在页面/快照/课堂/预测器/预警必须是同一口径，否则会出现「页面说今天先休息，开场仍 confident/fast」。
 */
import { classifyLoad, classifyLoadWithSafety, isAbsoluteFatigueHigh } from '../../learning/learning-load-verdict';
import { deriveTeachingRuntimeSignals } from '../teaching-classroom-flow';

const HIGH_RAW = { lss: 2.5, ktl: 34.54, lf: 28.74, lsb: 5.8 };
const LOW_RAW = { lss: 2.5, ktl: 8.83, lf: 2.42, lsb: 6.41 };
const runtime = (state: typeof HIGH_RAW) => deriveTeachingRuntimeSignals({ learningState: state } as never);

describe('绝对疲劳安全阀：真实内部刻度', () => {
  it('真实高号 34.54/28.74：相对量仍是 ACWR 0.832 恢复区，但安全阀覆盖为 high/slow', () => {
    const relative = classifyLoad({ ktl: HIGH_RAW.ktl, lf: HIGH_RAW.lf });
    expect(relative.acwr).toBeCloseTo(0.832, 2);
    expect(relative.fatigueRisk).toBe('low');
    expect(relative.recovered).toBe(true);
    expect(isAbsoluteFatigueHigh(HIGH_RAW.lf)).toBe(true);
    const safe = classifyLoadWithSafety({ ktl: HIGH_RAW.ktl, lf: HIGH_RAW.lf });
    expect(safe.fatigueRisk).toBe('high');
    expect(safe.pacing).toBe('slow');
    expect(safe.recovered).toBe(false);
    expect(safe.accelerateReady).toBe(false);
    expect(safe.acwr).toBeCloseTo(relative.acwr, 6);
  });

  it('真实高号开场/控场信号：anxious / declining / slow（而不是之前的 confident/fast）', () => {
    expect(runtime(HIGH_RAW)).toEqual({ confidenceLevel: 'anxious', recentTrend: 'declining', recommendedPacing: 'slow' });
  });

  it('真实低号 8.83/2.42（ACWR 0.27）：仍 fast/confident/improving，不受安全阀影响', () => {
    expect(isAbsoluteFatigueHigh(LOW_RAW.lf)).toBe(false);
    expect(runtime(LOW_RAW)).toEqual({ confidenceLevel: 'confident', recentTrend: 'improving', recommendedPacing: 'fast' });
  });

  it('无历史（null→0）仍是 moderate/stable/moderate', () => {
    expect(runtime({ lss: 0, ktl: 0, lf: 0, lsb: 0 })).toEqual({ confidenceLevel: 'moderate', recentTrend: 'stable', recommendedPacing: 'moderate' });
  });
});