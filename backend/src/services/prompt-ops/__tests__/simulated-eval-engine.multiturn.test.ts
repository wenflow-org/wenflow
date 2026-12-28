import { buildMultiTurnGoalChecks } from '../simulated-eval-engine';

describe('buildMultiTurnGoalChecks（goal 多轮评估语义）', () => {
  it('内容/字段/阶段只在终轮或全局判定，不因首轮未说出末轮话术而失败', () => {
    const checks = buildMultiTurnGoalChecks({
      transcript: [
        { round: 1, role: 'goal_agent', content: '先聊聊你现在卡在哪里？', checks: { structuredOutputValid: true, stageValid: true } },
        { round: 1, role: 'learner', content: '我总把概念混淆。' },
        { round: 2, role: 'goal_agent', content: '最终确认：我们按这个方案推进。', checks: { structuredOutputValid: true, stageValid: true } },
      ],
      finalResult: {
        debug: { structuredOutputValid: true },
        internal: { core: { stage: 'confirmed', confirmedProposal: '按这个方案推进' } },
      },
      expectations: {
        mustContainText: ['最终确认'],
        mustIncludeFields: ['confirmedProposal'],
        expectedStage: 'confirmed',
        mustNotInclude: ['旧术语'],
      },
      convergeRequires: [],
      converged: true,
    });

    expect(checks['round1:structuredOutputValid']).toBe(true);
    expect(checks['round2:structuredOutputValid']).toBe(true);
    expect(Object.keys(checks).some((key) => key.startsWith('round1:mustContain'))).toBe(false);
    expect(checks['allTurns:mustContain:最终确认']).toBe(true);
    expect(checks['allTurns:mustNotInclude:旧术语']).toBe(true);
    expect(checks['mustInclude:confirmedProposal']).toBe(true);
    expect(checks.expectedStage).toBe(true);
    expect(Object.values(checks).every(Boolean)).toBe(true);
  });

  it('要求收敛时 converged 参与 passed：内容命中但未收敛不得通过', () => {
    const checks = buildMultiTurnGoalChecks({
      transcript: [
        { round: 1, role: 'goal_agent', content: '我们再讨论一下这一处。', checks: { structuredOutputValid: true, stageValid: true } },
        { round: 2, role: 'goal_agent', content: '我们再讨论一下这一处。', checks: { structuredOutputValid: true, stageValid: true } },
      ],
      finalResult: {
        debug: { structuredOutputValid: true },
        internal: { core: { stage: 'understanding', confirmedProposal: null } },
      },
      expectations: { mustContainText: ['讨论'] },
      convergeRequires: ['讨论'],
      converged: false,
    });

    expect(checks['allTurns:mustContain:讨论']).toBe(true);
    expect(checks['converge:讨论']).toBe(true);
    expect(checks.converged).toBe(false);
    expect(Object.values(checks).every(Boolean)).toBe(false);
  });

  it('要求收敛且实际收敛时 converged 通过', () => {
    const checks = buildMultiTurnGoalChecks({
      transcript: [
        { round: 1, role: 'goal_agent', content: '我们确认一下：按这个方案推进。', checks: { structuredOutputValid: true, stageValid: true } },
      ],
      finalResult: {
        debug: { structuredOutputValid: true },
        internal: { core: { stage: 'confirmed' } },
      },
      expectations: { mustContainText: ['按这个方案推进'] },
      convergeRequires: ['按这个方案推进'],
      converged: true,
    });

    expect(checks.converged).toBe(true);
    expect(Object.values(checks).every(Boolean)).toBe(true);
  });
});
