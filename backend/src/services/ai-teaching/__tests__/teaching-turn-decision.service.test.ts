import {
  judgeTurnAffectAndLoadByDecisionModel,
  judgeWarmupRecallByDecisionModel,
} from '../teaching-turn-decision.service';

describe('teaching-turn-decision.service', () => {
  it('judgeWarmupRecallByDecisionModel：高置信返回 recall，低置信/异常返回 null', async () => {
    const ok = await judgeWarmupRecallByDecisionModel(
      { conceptName: '词法作用域', teacherPrompt: '还记得闭包依赖什么吗？', learnerReply: '外层函数的词法作用域链。' },
      { decideImpl: jest.fn().mockResolvedValue({ answers: { recall: { choice: 'unaided', confidence: 0.88 } } }) },
    );
    expect(ok).toBe('unaided');

    const low = await judgeWarmupRecallByDecisionModel(
      { conceptName: '词法作用域', teacherPrompt: '?', learnerReply: '嗯' },
      { decideImpl: jest.fn().mockResolvedValue({ answers: { recall: { choice: 'with-hint', confidence: 0.55 } } }) },
    );
    expect(low).toBeNull();

    const err = await judgeWarmupRecallByDecisionModel(
      { conceptName: '词法作用域', teacherPrompt: '?', learnerReply: '忘了' },
      { decideImpl: jest.fn().mockRejectedValue(new Error('timeout')) },
    );
    expect(err).toBeNull();
  });

  it('judgeTurnAffectAndLoadByDecisionModel：解析 emotionalState 与 loadBand，异常返回 null', async () => {
    const ok = await judgeTurnAffectAndLoadByDecisionModel(
      { learnerMessage: '这里还是有点绕，能再举个小例子吗？' },
      {
        decideImpl: jest.fn().mockResolvedValue({
          answers: {
            emotionalState: { choice: 'confused', confidence: 0.86 },
            loadBand: { choice: 'hint', confidence: 0.82 },
          },
        }),
      },
    );
    expect(ok).toEqual({ emotionalState: 'confused', loadBand: 'hint', confidence: 0.84 });

    const err = await judgeTurnAffectAndLoadByDecisionModel(
      { learnerMessage: '太难了' },
      { decideImpl: jest.fn().mockRejectedValue(new Error('network')) },
    );
    expect(err).toBeNull();
  });
});
