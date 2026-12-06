import { resolveSelfAssessmentSignal } from '../self-assessment-signal';

describe('self-assessment-signal · 独立决策模型适配器（防光环效应）', () => {
  it('高置信 high/medium/low/none 采信决策模型且只传入 studentMessage', async () => {
    let capturedState: unknown;
    const highRes = await resolveSelfAssessmentSignal('脑子里终于转过来了', {
      decideImpl: async (req) => {
        capturedState = req.state;
        return {
          model: 'test-decision',
          provider: 'startlux',
          answers: {
            self_assessment: {
              type: 'choice',
              choice: 'high',
              probabilities: { high: 0.89, medium: 0.08, low: 0.02, none: 0.01 },
            },
          },
        };
      },
    });
    expect(capturedState).toEqual({ studentMessage: '脑子里终于转过来了' });
    expect(highRes).toEqual({ signal: 'high', source: 'decision', confidence: 0.89 });

    const noneRes = await resolveSelfAssessmentSignal('好的，那我们看下一题', {
      decideImpl: async () => ({
        model: 'test-decision',
        provider: 'startlux',
        answers: {
          self_assessment: {
            type: 'choice',
            choice: 'none',
            probabilities: { high: 0.05, medium: 0.05, low: 0.02, none: 0.88 },
          },
        },
      }),
    });
    expect(noneRes).toEqual({ signal: null, source: 'decision', confidence: 0.88 });
  });

  it('低置信度或异常时 Strict Fail-Open 退回正则兜底', async () => {
    const lowConf = await resolveSelfAssessmentSignal('我懂了', {
      decideImpl: async () => ({
        model: 'test-decision',
        provider: 'startlux',
        answers: {
          self_assessment: {
            type: 'choice',
            choice: 'none',
            probabilities: { high: 0.4, medium: 0.1, low: 0.05, none: 0.45 },
          },
        },
      }),
    });
    expect(lowConf).toEqual({ signal: 'high', source: 'pattern' });

    const failed = await resolveSelfAssessmentSignal('不太懂这个公式', {
      decideImpl: async () => {
        throw new Error('decision down');
      },
    });
    expect(failed).toEqual({ signal: 'low', source: 'pattern' });
  });

  it('空输入直接返回 null（不调用决策模型）', async () => {
    const decideImpl = jest.fn();
    const res = await resolveSelfAssessmentSignal('   ', { decideImpl });
    expect(res).toEqual({ signal: null, source: 'pattern' });
    expect(decideImpl).not.toHaveBeenCalled();
  });
});
