import { resolveSupportNeedWithDecision } from '../response-triage';

describe('response-triage · support_need 决策适配器', () => {
  it('高置信 emotional / referral / none 采信决策模型并标 source=decision', async () => {
    const emotional = await resolveSupportNeedWithDecision(
      { realProblem: '一想到在团队面前汇报就紧张得说不出话', supportNeed: 'none' },
      {
        decideImpl: async () => ({
          model: 'test-decision',
          provider: 'startlux',
          answers: {
            support_need: {
              type: 'choice',
              choice: 'emotional',
              probabilities: { none: 0.08, emotional: 0.88, referral: 0.04 },
            },
          },
        }),
      },
    );
    expect(emotional).toEqual({ supportNeed: 'emotional', source: 'decision', confidence: 0.88 });

    const referral = await resolveSupportNeedWithDecision(
      { realProblem: '公司内网权限没开，没法部署', supportNeed: 'none' },
      {
        decideImpl: async () => ({
          model: 'test-decision',
          provider: 'startlux',
          answers: {
            support_need: {
              type: 'choice',
              choice: 'referral',
              probabilities: { none: 0.1, emotional: 0.04, referral: 0.86 },
            },
          },
        }),
      },
    );
    expect(referral).toEqual({ supportNeed: 'referral', source: 'decision', confidence: 0.86 });
  });

  it('低置信度或异常时 Strict Fail-Open 退回既有结构字段', async () => {
    const lowConf = await resolveSupportNeedWithDecision(
      { realProblem: '想学 Python', supportNeed: 'emotional' },
      {
        decideImpl: async () => ({
          model: 'test-decision',
          provider: 'startlux',
          answers: {
            support_need: {
              type: 'choice',
              choice: 'referral',
              probabilities: { none: 0.4, emotional: 0.15, referral: 0.45 },
            },
          },
        }),
      },
    );
    expect(lowConf).toEqual({ supportNeed: 'emotional', source: 'pattern' });

    const failed = await resolveSupportNeedWithDecision(
      { realProblem: '想学 Python', supportNeed: 'none' },
      {
        decideImpl: async () => {
          throw new Error('decision down');
        },
      },
    );
    expect(failed).toEqual({ supportNeed: 'none', source: 'pattern' });
  });
});
