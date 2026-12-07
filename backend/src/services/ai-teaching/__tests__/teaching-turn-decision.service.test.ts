import { judgeWarmupRecallByDecisionModel } from '../teaching-turn-decision.service';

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
});