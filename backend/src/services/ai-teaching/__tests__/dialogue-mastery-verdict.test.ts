/** 2026-12-22：对话掌握度 = 离散 verdict + LLM 证据摘要；完成门不再看 0.75 切线。 */
import { describe, expect, it } from '@jest/globals';
import { dialogueMasteryPassed } from '../lesson-contract';
import { normalizeKtEstimate } from '../../../skills/teaching-turn/teaching-turn.normalizers';

describe('dialogueMasteryPassed（离散 verdict 优先）', () => {
  it('verdict=pass 即使 mastery=0.72 也算通过（修复真机 0.72 卡门）', () => {
    expect(dialogueMasteryPassed({ verdict: 'pass', mastery: 0.72 })).toBe(true);
  });
  it('verdict=partial/fail 即使 mastery=0.95 也不算独立证据', () => {
    expect(dialogueMasteryPassed({ verdict: 'partial', mastery: 0.95 })).toBe(false);
    expect(dialogueMasteryPassed({ verdict: 'fail', mastery: 1 })).toBe(false);
  });
  it('旧输出无 verdict 时保留 0.75 兼容回退', () => {
    expect(dialogueMasteryPassed({ mastery: 0.75 })).toBe(true);
    expect(dialogueMasteryPassed({ mastery: 0.72 })).toBe(false);
  });
});

describe('normalizeKtEstimate 透传离散 verdict + 证据字符串', () => {
  it('保留合法 verdict 与 evidence（LLM 支持证据摘要）；mastery 仍为连续遥测', () => {
    const out = normalizeKtEstimate({ conceptMastery: [{ conceptKey: '认知层级判定', mastery: 0.72, verdict: 'PASS ', evidence: '学生独立判断改成分析后要拆开看前提' }] });
    const item = out.ktEstimate?.conceptMastery?.[0];
    expect(item?.verdict).toBe('pass');
    expect(item?.evidence).toContain('拆开看前提');
    expect(item?.mastery).toBe(0.72);
  });
  it('非法 verdict 被丢弃（回落旧 mastery 口径），不污染证据', () => {
    const out = normalizeKtEstimate({ conceptMastery: [{ conceptKey: '认知层级判定', mastery: 0.72, verdict: 'yes' }] });
    expect(out.ktEstimate?.conceptMastery?.[0]).not.toHaveProperty('verdict');
  });
});
