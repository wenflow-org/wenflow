/**
 * thinCheck 压回判据单测（2026-11-08 判据升级 + 补锁定——此前 hasThinProposalPayload
 * 未导出、proposing→understanding 压回分支零测试）。
 *
 * 判据口径：硬必需字段缺失（routing 表驱动，缓存冷回落硬编码）；real_problem 只判非空
 * （2026-12-07 起不再按长度/二字组猜“真诊断”）。
 * 压回动作：proposing → understanding、confidence 钳 ≤0.78（parseGoalConversationResponse）。
 */
import { hasThinProposalPayload, parseGoalConversationResponse } from '../index';

function payloadWith(overrides: {
  real_problem?: string;
  surface_goal?: string;
  time_budget?: string;
  time_per_session?: string;
  sessions_length_min?: number;
  learning_direction?: string;
  first_deliverable?: string;
  key_stages?: string[];
}) {
  return {
    understanding: {
      surface_goal: overrides.surface_goal ?? '学会用函数把月度报表自动汇总',
      real_problem: overrides.real_problem ?? '每次拼月报都要手工对数，费时还容易错',
      available_resources: {
        time_budget: overrides.time_budget ?? '每天晚上半小时',
        ...(overrides.time_per_session !== undefined ? { time_per_session: overrides.time_per_session } : {}),
      },
      ...(overrides.sessions_length_min !== undefined
        ? { time_dimensions: { sessionsLengthMin: overrides.sessions_length_min, sessionsLengthSource: 'default' } }
        : {}),
      success_criteria: { observable_result: '打开模板即自动完成汇总与对数' },
    },
    confirmedProposal: {
      learning_direction: overrides.learning_direction ?? '把手工月报改造成公式自动汇总的模板',
      first_deliverable: overrides.first_deliverable ?? '一张能用的月报汇总模板雏形',
      key_stages: overrides.key_stages ?? ['统一汇总结构', '公式自动抓数', '模板固化复用'],
      out_of_scope: [],
    },
    structuredData: {},
  };
}

describe('hasThinProposalPayload：real_problem 只做非空判定（2026-12-07）', () => {
  it('完整诊断 → 不 thin', () => {
    expect(hasThinProposalPayload(payloadWith({})).thin).toBe(false);
  });

  it('real_problem <6 字也放行（不再按长度猜“症状级”）', () => {
    const result = hasThinProposalPayload(payloadWith({ real_problem: '写不好' }));
    expect(result.thin).toBe(false);
  });

  it('real_problem 复述 surface_goal 也放行（不再按二字组重叠猜“同义改写”）', () => {
    const result = hasThinProposalPayload(payloadWith({
      surface_goal: '月度复盘总是抓不住重点',
      real_problem: '复盘总是抓不住重点',
    }));
    expect(result.thin).toBe(false);
  });

  it('real_problem 为空 → thin', () => {
    const result = hasThinProposalPayload(payloadWith({ real_problem: '' }));
    expect(result.thin).toBe(true);
    expect(result.missing.join('；')).toContain('real_problem');
  });
});

describe('hasThinProposalPayload：硬必需字段缺失', () => {
  it('时间是「未明确」→ 不 thin（2026-12-07：非空即视为已采集，词表不猜语义）', () => {
    const result = hasThinProposalPayload(payloadWith({ time_budget: '未明确' }));
    expect(result.thin).toBe(false);
  });

  it('只有 time_per_session（单次可投入时长）→ 不 thin（2026-11-17 进入态改造）', () => {
    const result = hasThinProposalPayload(payloadWith({ time_budget: '', time_per_session: '25 分钟' }));
    expect(result.thin).toBe(false);
  });

  it('只有 time_dimensions.sessionsLengthMin（默认落档）→ 不 thin', () => {
    const result = hasThinProposalPayload(payloadWith({ time_budget: '', sessions_length_min: 25 }));
    expect(result.thin).toBe(false);
  });

  it('没有任何时间信号 → thin', () => {
    const result = hasThinProposalPayload(payloadWith({ time_budget: '' }));
    expect(result.thin).toBe(true);
    expect(result.missing.join('；')).toContain('time_per_session');
  });

  it('key_stages 只有 1 条 → 不 thin（单点概念可以只有一站，2026-12-05 起 ≥1）', () => {
    const result = hasThinProposalPayload(payloadWith({ key_stages: ['只有一个阶段'] }));
    expect(result.thin).toBe(false);
    expect(result.missing).not.toContain('confirmedProposal.key_stages');
  });

  it('key_stages 为空 → thin', () => {
    const result = hasThinProposalPayload(payloadWith({ key_stages: [] }));
    expect(result.thin).toBe(true);
    expect(result.missing.join('；')).toContain('key_stages');
  });

  it('key_stages 全是空白串 → thin（条数按有效字符串计）', () => {
    const result = hasThinProposalPayload(payloadWith({ key_stages: ['  ', ''] }));
    expect(result.thin).toBe(true);
    expect(result.missing.join('；')).toContain('key_stages');
  });
});

describe('parseGoalConversationResponse：proposing 载荷过薄 → 压回 understanding', () => {
  const buildModelOutput = (understanding: Record<string, unknown>, keyStages = ['统一汇总结构', '公式自动抓数', '模板固化复用']) => JSON.stringify({
    reply: '这版方向先聚焦复盘结论提炼。',
    state: { stage: 'proposing', confidence: 0.9, done: false },
    understanding,
    nextQuestions: [],
    quickReplies: [],
    confirmedProposal: {
      learning_direction: '把手工月报改造成公式自动汇总的模板',
      first_deliverable: '一张能用的月报汇总模板雏形',
      key_stages: keyStages,
      out_of_scope: [],
    },
  });

  it('key_stages 为空 → stage 压回 understanding、confidence 钳 ≤0.78', () => {
    const result = parseGoalConversationResponse(buildModelOutput({
      surface_goal: '学会用函数把月度报表自动汇总',
      real_problem: '每次拼月报都要手工对数，费时还容易错',
      available_resources: { time_budget: '每天晚上半小时' },
      success_criteria: { observable_result: '打开模板即自动完成汇总与对数' },
    }, []));
    expect(result.internal.core.stage).toBe('understanding');
    expect(result.internal.core.confidence).toBeLessThanOrEqual(0.78);
  });

  it('载荷齐备 → 维持 proposing、confidence 取 proposing 档代表值', () => {
    const result = parseGoalConversationResponse(buildModelOutput({
      surface_goal: '学会用函数把月度报表自动汇总',
      real_problem: '每次拼月报都要手工对数，费时还容易错',
      available_resources: { time_budget: '每天晚上半小时' },
      success_criteria: { observable_result: '打开模板即自动完成汇总与对数' },
    }));
    expect(result.internal.core.stage).toBe('proposing');
    // 2026-12-09 v22：confidence 改由 stage 派生（proposing 档代表值 0.85），不再透传模型自报值
    expect(result.internal.core.confidence).toBe(0.85);
  });
});
