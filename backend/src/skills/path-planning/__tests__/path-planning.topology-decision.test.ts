import { classifyPathTopologyByDecisionModel } from '../index';

describe('classifyPathTopologyByDecisionModel', () => {
  it('高置信度（>= 0.75）返回判定 topology', async () => {
    const res = await classifyPathTopologyByDecisionModel(
      { goal: '用 Python 写一个自动整理 Excel 报表的脚本', subject: 'Python' },
      {
        decideImpl: jest.fn().mockResolvedValue({
          answers: { topology: { choice: 'builder', confidence: 0.88 } },
        }),
      },
    );
    expect(res).toBe('builder');
  });

  it('置信度低于 0.75 或异常返回 null（交回规划模型自定）', async () => {
    const low = await classifyPathTopologyByDecisionModel(
      { goal: '了解一点 AI' },
      {
        decideImpl: jest.fn().mockResolvedValue({
          answers: { topology: { choice: 'exploratory', confidence: 0.55 } },
        }),
      },
    );
    expect(low).toBeNull();

    const err = await classifyPathTopologyByDecisionModel(
      { goal: '了解一点 AI' },
      { decideImpl: jest.fn().mockRejectedValue(new Error('timeout')) },
    );
    expect(err).toBeNull();
  });
});
