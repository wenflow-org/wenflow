import {
  isArgumentClassificationTask,
  resolveArgumentClassificationTask,
} from '../teaching-argument-task';

describe('teaching-argument-task · 决策适配器与兜底', () => {
  it('decision 返回高置信 yes/no 时采信决策结果并标 source=decision', async () => {
    const yesRes = await resolveArgumentClassificationTask(
      { title: '分析这段话的推理结构', description: '找出作者的立足点' },
      {
        decideImpl: async () => ({
          model: 'test-decision',
          provider: 'startlux',
          answers: {
            argument_classification: {
              type: 'choice',
              choice: 'yes',
              probabilities: { yes: 0.91, no: 0.09 },
            },
          },
        }),
      },
    );
    expect(yesRes).toEqual({ isArgumentTask: true, source: 'decision', confidence: 0.91 });

    const noRes = await resolveArgumentClassificationTask(
      { title: '前提与结论在数学证明中的作用', description: '理解公理体系' },
      {
        decideImpl: async () => ({
          model: 'test-decision',
          provider: 'startlux',
          answers: {
            argument_classification: {
              type: 'choice',
              choice: 'no',
              probabilities: { yes: 0.12, no: 0.88 },
            },
          },
        }),
      },
    );
    expect(noRes).toEqual({ isArgumentTask: false, source: 'decision', confidence: 0.88 });
  });

  it('低置信度或异常时 fail-open 退回确定性正则（source=pattern）', async () => {
    const lowConf = await resolveArgumentClassificationTask(
      { title: '指出哪句是前提，哪句是结论' },
      {
        decideImpl: async () => ({
          model: 'test-decision',
          provider: 'startlux',
          answers: {
            argument_classification: {
              type: 'choice',
              choice: 'no',
              probabilities: { yes: 0.45, no: 0.55 },
            },
          },
        }),
      },
    );
    expect(lowConf).toEqual({ isArgumentTask: true, source: 'pattern' });

    const failed = await resolveArgumentClassificationTask(
      { title: '普通物理实验课' },
      {
        decideImpl: async () => {
          throw new Error('decision timeout');
        },
      },
    );
    expect(failed).toEqual({ isArgumentTask: false, source: 'pattern' });
  });

  it('默认开关关闭时同步/异步均走确定性规则', async () => {
    expect(isArgumentClassificationTask({ title: '判断哪句是支撑理由' })).toBe(true);
    const res = await resolveArgumentClassificationTask({ title: '判断哪句是支撑理由' });
    expect(res).toEqual({ isArgumentTask: true, source: 'pattern' });
  });
});
