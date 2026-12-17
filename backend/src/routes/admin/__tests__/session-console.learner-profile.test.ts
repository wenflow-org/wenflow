// @ts-nocheck -- 纯视图函数测试，构造最小 collectedData 记录。
import { goalLearnerProfileView } from '../session-console.builders';

/**
 * 2026-12-17：管理台目标页右栏要对照 C 端「已了解的情况」；goalUnderstandingView 的裁剪视图
 * 缺 surface_goal / pain_points 等画像字段，因此另透传原始 understanding / collected / stage。
 */
describe('session-console goalLearnerProfileView', () => {
  it('透传 C 端同源的 understanding / collected，并带出会话阶段', () => {
    const understanding = {
      surface_goal: '对 AI 为什么会涌现、为什么会产生幻觉一直停留在科普层面',
      pain_points: ['对 AI 为什么会涌现、为什么会产生幻觉一直停留在科普层面'],
      available_resources: { time_per_session: '25分钟' },
      success_criteria: { observable_result: '能用训练目标与下一 token 预测机制解释涌现与幻觉的成因' },
      background_experience: '日常高频使用 AI'
    };
    const collected = { surface_goal: understanding.surface_goal, motivation: null, timePerDay: '每次25分钟' };
    const view = goalLearnerProfileView({
      stage: 'completed',
      collectedData: JSON.stringify({ understanding, collected, confirmedProposal: { first_deliverable: 'x' } })
    });
    expect(view).toEqual({ stage: 'completed', understanding, collected });
  });

  it('空 payload / 无 understanding 与 collected 时返回 null', () => {
    expect(goalLearnerProfileView({ collectedData: null, stage: 'completed' })).toBeNull();
    expect(goalLearnerProfileView({ collectedData: '{not-json', stage: 'completed' })).toBeNull();
    expect(goalLearnerProfileView({ collectedData: JSON.stringify({ confirmedProposal: {} }), stage: 'completed' })).toBeNull();
  });

  it('只有 collected（understanding 尚空）时仍透出，供 C 端画像读取原始诉求', () => {
    const collected = { surface_goal: '想把课堂讲得更清楚' };
    const view = goalLearnerProfileView({ collectedData: JSON.stringify({ collected }), stage: 'understanding' });
    expect(view).toEqual({ stage: 'understanding', understanding: {}, collected });
  });
});
