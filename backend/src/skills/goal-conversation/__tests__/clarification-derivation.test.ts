import {
  deriveLegacyUnderstandingFromClarification,
  deriveNextQuestionsFromClarification,
} from '../clarification-derivation';

describe('clarification-derivation', () => {
  it('derives all legacy understanding fields from ClarificationContract', () => {
    const clarification = {
      core: {
        question: '如何看懂 K 线量价背离而不被假突破误导',
        evidence: ['总是追高被套', '分不清放量滞涨'],
      },
      baseline: {
        known: ['能看懂均线和 MACD'],
        unknown: [],
        misconceptions: ['把放量一律当成主升浪'],
        evidence: ['做过两年短线复盘'],
      },
      stopping: {
        kind: 'decide',
        scope: 'class',
        evidence: 'platform',
        statement: '能独立挑出 3 个假突破案例并说清量价依据',
      },
      constraints: {
        timePerSessionMin: 30,
        deadline: '2026-12-31',
        environment: ['只能用文字交互', '白天上班晚上学'],
      },
      assumptions: ['默认以 A 股日线示例讲解'],
      blockingNeed: 'emotional',
      unknowns: [
        {
          id: 'u1',
          question: '你平时主要看日线还是分钟线？',
          planImpact: 'first-station',
          discriminates: ['日线按波段拆', '分钟线按日内拆'],
        },
      ],
    };

    const derived = deriveLegacyUnderstandingFromClarification({}, clarification);

    expect(derived.surface_goal).toBe('总是追高被套');
    expect(derived.real_problem).toBe('如何看懂 K 线量价背离而不被假突破误导');
    expect(derived.current_baseline).toEqual({
      level: 'unknown',
      evidence: '做过两年短线复盘',
    });
    expect(derived.background_experience).toBe('能看懂均线和 MACD');
    expect(derived.available_resources).toEqual({
      time_per_session: '30分钟',
      time_horizon: '2026-12-31',
      time_budget: '每次30分钟',
    });
    expect(derived.deadline_date).toBe('2026-12-31');
    expect(derived.deadline_text).toBe('2026-12-31');
    expect(derived.time_dimensions).toEqual({
      timeModelVersion: 2,
      sessionsLengthMin: 30,
      sessionsLengthSource: 'explicit',
      deadlineDate: '2026-12-31',
    });
    expect(derived.success_criteria).toEqual({
      observable_result: '能独立挑出 3 个假突破案例并说清量价依据',
      acceptance_check: 'platform',
    });
    expect(derived.constraints_and_boundaries).toEqual(['只能用文字交互', '白天上班晚上学']);
    expect(derived.pain_points).toEqual(['总是追高被套', '分不清放量滞涨']);
    expect(derived.support_need).toBe('emotional');
  });

  it('preserves existing non-empty understanding values without overwriting', () => {
    const existing = {
      surface_goal: '原话保留',
      real_problem: '已有诊断结论',
      deadline_date: '2027-01-15',
      support_need: 'none',
    };
    const derived = deriveLegacyUnderstandingFromClarification(existing, {
      core: { question: '新问题', evidence: ['新证据'] },
      constraints: { deadline: '2026-12-31' },
      blockingNeed: 'referral',
    });

    expect(derived.surface_goal).toBe('原话保留');
    expect(derived.real_problem).toBe('已有诊断结论');
    expect(derived.deadline_date).toBe('2027-01-15');
    expect(derived.support_need).toBe('none');
  });

  it('handles relative deadline strings by setting deadline_text and keeping deadline_date null', () => {
    const derived = deriveLegacyUnderstandingFromClarification({}, {
      constraints: { deadline: '下周五汇报前' },
    });

    expect(derived.deadline_text).toBe('下周五汇报前');
    expect(derived.deadline_date).toBeNull();
    expect(derived.available_resources).toEqual({
      time_horizon: '下周五汇报前',
      time_budget: '每次25分钟',
    });
    expect(derived.time_dimensions).toEqual({
      timeModelVersion: 2,
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
      deadlineDate: null,
    });
  });

  it('derives nextQuestions only when incoming nextQuestions is empty', () => {
    const clarification = {
      unknowns: [{ id: 'u1', question: '最近一次卡在哪一步？' }],
    };

    expect(deriveNextQuestionsFromClarification([], clarification)).toEqual(['最近一次卡在哪一步？']);
    expect(deriveNextQuestionsFromClarification(['已有问题'], clarification)).toEqual(['已有问题']);
    expect(deriveNextQuestionsFromClarification([], {})).toEqual([]);
  });
});
