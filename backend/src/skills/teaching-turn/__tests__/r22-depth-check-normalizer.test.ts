/** R22 深度放行闸：模型输出的 depthCheck 不能被 ktEstimate 归一化白名单静默丢掉。 */
import { normalizeKtEstimate } from '../teaching-turn.normalizers';

describe('R22 depthCheck 透传', () => {
  it('保留 kind / evidence / passed（passed 只认严格 true）', () => {
    const out = normalizeKtEstimate({
      conceptMastery: [{
        conceptKey: '前提与结论由支撑方向确定', kcId: 'kc-1a', mastery: 0.68, verdict: 'pass',
        evidence: '学生指出结论与支撑句',
        depthCheck: { kind: 'boundary', evidence: '学生自举反例：早起的鸟儿有虫吃是拿比喻当理由', passed: true },
      }],
    });
    const item = out.ktEstimate?.conceptMastery?.[0];
    expect(item?.depthCheck).toMatchObject({ kind: 'boundary', passed: true });
    expect(item?.depthCheck?.evidence).toContain('早起的鸟儿');
  });
  it('无 depthCheck 不凭空补字段；passed:false 不被当成 true', () => {
    const none = normalizeKtEstimate({ conceptMastery: [{ conceptKey: 'x', mastery: 0.6, verdict: 'pass', evidence: '学生说出前提' }] });
    expect(none.ktEstimate?.conceptMastery?.[0]).not.toHaveProperty('depthCheck');
    const falsePass = normalizeKtEstimate({ conceptMastery: [{ conceptKey: 'x', mastery: 0.6, verdict: 'pass', evidence: '学生说出前提', depthCheck: { kind: 'boundary', evidence: '尚未回答边界问题', passed: false } }] });
    expect(falsePass.ktEstimate?.conceptMastery?.[0]?.depthCheck?.passed).toBe(false);
  });
  it('2026-12-24：independence 白名单透传（unaided|hinted|answer_revealed），非法值不补字段', () => {
    const kept = normalizeKtEstimate({ conceptMastery: [
      { conceptKey: 'a', mastery: 0.7, verdict: 'pass', evidence: '学生独立答出', independence: 'HINTED' },
      { conceptKey: 'b', mastery: 0.7, verdict: 'pass', evidence: '学生独立答出', independence: 'answer_revealed' },
      { conceptKey: 'c', mastery: 0.7, verdict: 'pass', evidence: '学生独立答出', independence: 'bogus' },
    ] });
    expect(kept.ktEstimate?.conceptMastery?.map((x) => x.independence)).toEqual(['hinted', 'answer_revealed', undefined]);
    expect(kept.ktEstimate?.conceptMastery?.[2]).not.toHaveProperty('independence');
  });
});
