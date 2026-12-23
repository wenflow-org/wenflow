import { describe, expect, it } from 'vitest';
import {
  formatIndependentProgressLabel,
  isOverloadRelaxedReport,
  resolveEffectiveRequiredIndependent,
} from '../lessonProgress';

describe('lessonProgress（过载降级时前端契约口径）', () => {
  it('普通报告：不使用有效门槛，保持原回退链', () => {
    const report = { requiredIndependent: 2, independentCount: 1 };
    expect(isOverloadRelaxedReport(report)).toBe(false);
    expect(resolveEffectiveRequiredIndependent(report, 3)).toBe(2);
    expect(formatIndependentProgressLabel(1, 2)).toBe('1/2 个知识点');
    expect(resolveEffectiveRequiredIndependent({}, 3)).toBe(3);
    expect(resolveEffectiveRequiredIndependent(null, undefined)).toBe(0);
  });

  it('过载放宽报告：用 effectiveRequiredIndependent（1）替代原始 requiredIndependent（2）', () => {
    const report = {
      overloadDowngraded: true,
      relaxedByOverload: true,
      effectiveRequiredIndependent: 1,
      requiredIndependent: 2,
      independentCount: 1,
    };
    expect(isOverloadRelaxedReport(report)).toBe(true);
    expect(resolveEffectiveRequiredIndependent(report, 2)).toBe(1);
    expect(formatIndependentProgressLabel(1, 1)).toBe('1/1 个知识点');
    // 原始 requiredIndependent 未被伪造，仍保留 2 供审计
    expect(report.requiredIndependent).toBe(2);
  });

  it('过载但 0 证据（未达到放宽门槛）：仍按有效门槛显示 0/1，不显示旧的 0/2', () => {
    const report = {
      overloadDowngraded: true,
      effectiveRequiredIndependent: 1,
      requiredIndependent: 2,
      independentCount: 0,
    };
    expect(isOverloadRelaxedReport(report)).toBe(true);
    expect(resolveEffectiveRequiredIndependent(report, 2)).toBe(1);
    expect(formatIndependentProgressLabel(0, 1)).toBe('0/1 个知识点');
  });

  it('仅有有效值/仅 relaxed 标记也使用有效门槛；超额仍用达标线措辞', () => {
    expect(resolveEffectiveRequiredIndependent({ effectiveRequiredIndependent: 1, requiredIndependent: 2 }, 2)).toBe(1);
    expect(resolveEffectiveRequiredIndependent({ relaxedByOverload: true, requiredIndependent: 2 }, 2)).toBe(2);
    expect(formatIndependentProgressLabel(2, 1)).toBe('2 个知识点（达标线 1）');
    expect(formatIndependentProgressLabel(2, 2)).toBe('2/2 个知识点');
  });
});
