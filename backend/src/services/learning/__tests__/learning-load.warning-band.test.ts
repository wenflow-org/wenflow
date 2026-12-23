/**
 * 2026-12-19 跨日复核：高负荷账号休息后 raw LF 衰减到 6.9（display 69）时，
 * 状态页已报 warning「疲劳累积，建议减量」，但 ACWR 0.25 仍 recovered——
 * 不补预警带会导致课堂 fast/confident/improving + 控制面 push。
 * 本文件锁住 「60–85 绝对预警带 → medium/moderate、不加速、课内 recover」。
 */
import { classifyLoad, classifyLoadWithSafety, isAbsoluteFatigueWarning } from '../learning-load-verdict';
import { buildDisplaySuggestion } from '../learning-state-suggestion';
import { generateSuggestion } from '../learning-state-advisor';
import { deriveTeachingRuntimeSignals } from '../../ai-teaching/teaching-classroom-flow';
import { deriveFatigueRisk, derivePacing, deriveLearningControlState } from '../../learner/LearnerSnapshotService';

const RECOVERY_TAIL = { lss: 1.13, ktl: 28.13, lf: 6.9, lsb: 21.23 };

describe('绝对疲劳预警带（60–85）· 跨日恢复尾', () => {
  it('相对量仍低/恢复，但预警带覆写为 medium/moderate 且不加速', () => {
    const rel = classifyLoad({ ktl: RECOVERY_TAIL.ktl, lf: RECOVERY_TAIL.lf });
    expect(rel.acwr).toBeCloseTo(0.245, 3);
    expect(rel.fatigueRisk).toBe('low');
    expect(rel.recovered).toBe(true);
    expect(isAbsoluteFatigueWarning(RECOVERY_TAIL.lf)).toBe(true);
    const safe = classifyLoadWithSafety({ ktl: RECOVERY_TAIL.ktl, lf: RECOVERY_TAIL.lf });
    expect(safe.fatigueRisk).toBe('medium');
    expect(safe.pacing).toBe('moderate');
    expect(safe.recovered).toBe(false);
    expect(safe.accelerateReady).toBe(false);
    expect(safe.acwr).toBeCloseTo(rel.acwr, 6);
  });

  it('跨日预警带开场/控场：moderate / stable / moderate，而不是 fast/confident/improving', () => {
    expect(deriveTeachingRuntimeSignals({ learningState: RECOVERY_TAIL } as never)).toEqual({
      confidenceLevel: 'moderate', recentTrend: 'stable', recommendedPacing: 'moderate',
    });
  });

  it('快照派生：fatigueRisk medium / pacing moderate；课内控制进入 recover，不 push', () => {
    expect(deriveFatigueRisk(RECOVERY_TAIL.ktl, RECOVERY_TAIL.lf)).toBe('medium');
    expect(derivePacing(RECOVERY_TAIL.lf, RECOVERY_TAIL.ktl)).toBe('moderate');
    const control = deriveLearningControlState({
      dynamicState: { metrics: RECOVERY_TAIL, recentTrend: 'improving', fatigueRisk: 'medium', recommendedPacing: 'moderate' } as never,
      knowledgeMemory: {
        globalSignals: { fragileConcepts: [], strugglingConcepts: [], masteredConcepts: ['a', 'b'] },
        globalBackground: { blockedFoundations: [] },
        currentPath: { prerequisiteGaps: [], progress: { totalTasks: 10, completedTasks: 2 } },
      } as never,
      lessonMetrics: RECOVERY_TAIL,
    });
    expect(control.paceMode).toBe('recover');
    expect(control.challengeLevelCap).toBe('low');
    expect(control.conceptLoad).toBe('low');
    expect(control.shouldAvoidNewConcepts).toBe(true);
  });

  it('页面文案、教学建议与 verdict 同说「疲劳累积/减量」', () => {
    const display = buildDisplaySuggestion({ lss: 11.3, ktl: 100, lf: 69, lsb: 31 } as never);
    expect(display.level).toBe('warning');
    expect(display.message).toBe('疲劳累积，建议减量');
    const advice = generateSuggestion({ lss: RECOVERY_TAIL.lss, ktl: RECOVERY_TAIL.ktl, lf: RECOVERY_TAIL.lf } as never);
    expect(advice.type).toBe('fatigue');
    expect(advice.title).toBe('需要减量');
  });

  it('边界：LF<=6 不进入预警带，>6 才进入（与页面 lf>60 一致）', () => {
    expect(isAbsoluteFatigueWarning(6)).toBe(false);
    expect(isAbsoluteFatigueWarning(6.01)).toBe(true);
    expect(classifyLoadWithSafety({ ktl: 28, lf: 6 }).fatigueRisk).toBe('low');
    expect(classifyLoadWithSafety({ ktl: 28, lf: 6.01 }).fatigueRisk).toBe('medium');
  });
});
