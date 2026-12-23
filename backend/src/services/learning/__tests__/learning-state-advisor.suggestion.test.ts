/**
 * 学习建议的判据统一（2026-11-23 复核）。
 *
 * 原实现自写绝对阈值（lf>7 / lsb<0 / ktl>7&&lsb<2），与快照 paceMode 的 ACWR/form 判据不同源，
 * 会出现「后台已 recover、状态页一派祥和」这类分裂。现统一消费 classifyLoad：
 * - 高疲劳 = ACWR ≥ 1.5（相对量；ktl<3 冷启动不判）
 * - 状态不佳 = form<0 且基座成熟（冷启动 lsb<0 属正常，不再误报）
 * - 需要巩固 = 基座已厚（ktl≥7）且明显有余力（ACWR≤0.5）
 * - 状态良好 = 恢复良好（ACWR≤0.85）且本节压力低（lss<5）
 */
import { generateSuggestion } from '../learning-state-advisor';
import type { LearningStateMetrics } from '../learning-state-types';

const metrics = (lss: number, ktl: number, lf: number) => ({
  lss,
  ktl,
  lf,
  lsb: ktl - lf,
  totalSessions: 10,
  totalMessages: 100,
  avgSessionDuration: 20,
} as unknown as LearningStateMetrics);

describe('generateSuggestion · 与 classifyLoad 同源', () => {
  it('ACWR 高档（2.33）→ 需要休息', () => {
    expect(generateSuggestion(metrics(5, 3, 7)).type).toBe('fatigue');
  });

  it('负荷失衡且 LF 落在 60–85 预警带 → 先报疲劳减量（与页面 warning 同优先级）', () => {
    expect(generateSuggestion(metrics(5, 6, 8)).type).toBe('fatigue');
    expect(generateSuggestion(metrics(5, 6, 8)).title).toBe('需要减量');
  });

  it('负荷失衡且 LF 已离开预警带（<6）→ 状态不佳', () => {
    expect(generateSuggestion(metrics(5, 5.5, 5.8)).type).toBe('lsb_negative');
  });

  it('冷启动（ktl<3）lsb<0 不再误报「状态不佳」（PMC 爬升期属正常）', () => {
    expect(generateSuggestion(metrics(5, 2, 9)).type).not.toBe('lsb_negative');
  });

  it('基座厚 + 明显有余力 → 建议巩固而非继续加新内容', () => {
    expect(generateSuggestion(metrics(3, 8, 2)).type).toBe('overstudy');
  });

  it('恢复良好 + 本节压力低 → 状态良好', () => {
    expect(generateSuggestion(metrics(3, 6, 3)).type).toBe('good');
  });

  it('首课后 ktl≈lf≈lss（ACWR≈1.0、低疲劳、未失衡、压力低）→ 中性「状态平稳」，不再误报 efficiency_drop', () => {
    const suggestion = generateSuggestion(metrics(3.125, 3.125, 3.125));
    expect(suggestion.type).toBe('good');
    expect(suggestion.title).toBe('状态平稳');
    expect(suggestion.type).not.toBe('efficiency_drop');
  });

  it('绝对疲劳安全阀：ktl=lf=10.7（ACWR=1.0）仍提示需要休息，不再说状态平稳', () => {
    expect(generateSuggestion(metrics(2.5, 10.7, 10.7)).type).toBe('fatigue');
  });

  it('本节压力偏高（lss ≥ 5）时仍保留 efficiency_drop 提示（默认分支可达）', () => {
    expect(generateSuggestion(metrics(6, 6, 3)).type).toBe('efficiency_drop');
  });
});
