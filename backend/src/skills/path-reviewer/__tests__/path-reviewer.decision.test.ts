import { judgePathReviewDimensionsByDecisionModel } from '../index';

describe('judgePathReviewDimensionsByDecisionModel', () => {
  const sampleInput = {
    goalContext: { goal: '掌握动态规划状态转移' },
    pathPlan: {
      title: '动态规划状态转移实战',
      summary: '从记忆化搜索过渡到递推状态转移',
      topology: 'builder',
      estimatedHours: 6,
      milestones: [{ title: '记忆化入门', goal: '消除重叠子问题' }],
    },
  };

  it('将 5×choice 映射为 CIDDP 数值并计算 passed', async () => {
    const res = await judgePathReviewDimensionsByDecisionModel(sampleInput, {
      decideImpl: jest.fn().mockResolvedValue({
        answers: {
          clarity: { choice: 'strong', confidence: 0.9 },
          integrity: { choice: 'adequate', confidence: 0.85 },
          depth: { choice: 'adequate', confidence: 0.85 },
          practicality: { choice: 'strong', confidence: 0.9 },
          pertinence: { choice: 'strong', confidence: 0.9 },
        },
      }),
    });
    expect(res).not.toBeNull();
    expect(res!.passed).toBe(true);
    expect(res!.score).toBeGreaterThanOrEqual(0.75);
    expect(res!.dimensions.clarity).toBe(1.0);
    expect(res!.dimensions.integrity).toBe(0.85);
  });

  it('任意维度 fail 即使加权分达标也强制 passed=false', async () => {
    const res = await judgePathReviewDimensionsByDecisionModel(sampleInput, {
      decideImpl: jest.fn().mockResolvedValue({
        answers: {
          clarity: { choice: 'strong', confidence: 0.9 },
          integrity: { choice: 'fail', confidence: 0.9 },
          depth: { choice: 'strong', confidence: 0.9 },
          practicality: { choice: 'strong', confidence: 0.9 },
          pertinence: { choice: 'strong', confidence: 0.9 },
        },
      }),
    });
    expect(res).not.toBeNull();
    expect(res!.score).toBeCloseTo(0.825, 4);
    expect(res!.passed).toBe(false);
  });

  it('非法档位或调用异常返回 null（回退 chat LLM）', async () => {
    const bad = await judgePathReviewDimensionsByDecisionModel(sampleInput, {
      decideImpl: jest.fn().mockResolvedValue({
        answers: { clarity: { choice: 'unknown' } },
      }),
    });
    expect(bad).toBeNull();

    const err = await judgePathReviewDimensionsByDecisionModel(sampleInput, {
      decideImpl: jest.fn().mockRejectedValue(new Error('timeout')),
    });
    expect(err).toBeNull();
  });
});
