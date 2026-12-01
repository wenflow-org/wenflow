import { getSkillReliabilityProfile } from '../skill-reliability-profiles';

describe('skill reliability profiles', () => {
  it('KC 映射收紧到 120s / 2 次上游尝试，不再继承平台 600s × 5', () => {
    const profile = getSkillReliabilityProfile('path-kc-mapping');
    expect(profile).toMatchObject({
      requestTimeoutMs: 120_000,
      maxUpstreamAttempts: 2,
      maxTransportRetries: 1,
    });
  });

  it('教学回合保留 5 分钟单次，但只允许多一次传输重试', () => {
    expect(getSkillReliabilityProfile('teaching-turn')).toMatchObject({
      requestTimeoutMs: 300_000,
      maxTransportRetries: 1,
    });
  });

  it('未登记技能返回 null（继续走平台默认）', () => {
    expect(getSkillReliabilityProfile('goal-conversation')).toBeNull();
    expect(getSkillReliabilityProfile(null)).toBeNull();
  });
});
