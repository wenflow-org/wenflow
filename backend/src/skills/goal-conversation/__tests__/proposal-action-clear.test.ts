/**
 * proposalAction=clear（2026-12-07）：用户大幅换目标时，允许从 proposing 退回
 * understanding 并清空旧草稿；平台不得再用旧提案把 stage 自动顶回 proposing。
 */
import {
  parseGoalConversationResponse,
  assessGoalConvergenceOverdue,
} from '../index';
import { validateGoalConversationStructuredOutput } from '../structured-validator';

const previousProposal = {
  learning_direction: '先把 Excel 数据整理学扎实',
  first_deliverable: '能独立做出一张清洗后的明细表',
  key_stages: ['字段规范', '清洗流程'],
  scope_size: '[技能模块] 两个连续能力点',
  out_of_scope: [],
};

function payload(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    reply: '明白，那先不管 Excel 那条线了。你真正想弄清的是另一个方向，对吧？',
    state: { stage: 'understanding', confidence: 0.6 },
    understanding: {
      surface_goal: '想搞懂行为心理学里的习惯回路',
      real_problem: '总在执行阶段掉链子，想弄懂背后的机制',
    },
    nextAction: 'ask',
    proposalAction: 'clear',
    nextQuestions: [],
    confirmedProposal: null,
    ...overrides,
  });
}

describe('proposalAction=clear', () => {
  it('清空旧提案并退回 understanding（不被跨轮提案回退复活）', () => {
    const result = parseGoalConversationResponse(
      payload(),
      { surface_goal: '想学 Excel 数据整理' },
      {
        previousStage: 'proposing',
        previousState: { confirmedProposal: previousProposal } as any,
      },
    );

    expect(result.internal.core.stage).toBe('understanding');
    expect((result.internal.ext as any).goalConversation.confirmedProposal).toBeNull();
    expect((result.internal.ext as any).goalConversation.proposalAction).toBe('clear');
  });

  it('显式 clear 时即使模型写 proposing 也回落 understanding', () => {
    const result = parseGoalConversationResponse(
      payload({ state: { stage: 'proposing', confidence: 0.9 } }),
      undefined,
      { previousStage: 'proposing', previousState: { confirmedProposal: previousProposal } as any },
    );

    expect(result.internal.core.stage).toBe('understanding');
  });

  it('收敛窗口软校验：clear 本轮不判超时；重置起点后从 0 重新计数', () => {
    const parsed = JSON.parse(payload({ state: { stage: 'understanding', confidence: 0.5 } }));
    const history = Array.from({ length: 6 }, () => ({ role: 'user', content: '继续' }));

    expect(assessGoalConvergenceOverdue(parsed, { conversationHistory: history }).valid).toBe(true);

    // 重置起点=6：本轮（第 7 个用户回合）只算窗口内第 1 轮，不超时。
    expect(assessGoalConvergenceOverdue(parsed, {
      conversationHistory: history,
      previousState: { convergenceWindowStartUserTurn: 6 },
    }).valid).toBe(true);

    // 无 clear、无重置：第 7 轮仍无提案 → 超时。
    const noClear = JSON.parse(payload({ proposalAction: 'keep' }));
    expect(assessGoalConvergenceOverdue(noClear, { conversationHistory: history }).valid).toBe(false);
  });
});

describe('structured validator accepts proposalAction', () => {
  it('keep/update/clear 合法，其他值拒绝', () => {
    expect(validateGoalConversationStructuredOutput(payload()).valid).toBe(true);
    expect(validateGoalConversationStructuredOutput(payload({ proposalAction: 'keep' })).valid).toBe(true);
    expect(validateGoalConversationStructuredOutput(payload({ proposalAction: 'update' })).valid).toBe(true);
    const invalid = validateGoalConversationStructuredOutput(payload({ proposalAction: 'reset' }));
    expect(invalid.valid).toBe(false);
    expect(invalid.violations?.join(' ')).toContain('proposalAction');
  });
});