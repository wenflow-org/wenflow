import {
  deriveLegacyUnderstandingFromClarification,
  deriveNextQuestionsFromClarification,
} from '../clarification-derivation';
import { buildCollected, mergeUnderstanding } from '../understanding';

describe('clarification-derivation', () => {
  it('derives all legacy understanding fields from ClarificationContract', () => {
    const clarification = {
      core: {
        question: '如何看懂 K 线量价背离而不被假突破误导',
        evidence: ['总是追高被套', '分不清放量滞涨'],
      },
      motivation: '不想再被假突破骗，想建立自己的量价判断',
      painPoints: ['总是追高被套', '分不清放量滞涨'],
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
    expect(derived.motivation).toBe('不想再被假突破骗，想建立自己的量价判断');
    expect(derived.pain_points).toEqual(['总是追高被套', '分不清放量滞涨']);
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
    expect(derived.support_need).toBe('emotional');
  });

  // 2026-12-20 真实 C 端反馈：第 1 轮用户明说「想看懂概率报告不被误导」，但左侧学习动机空；
  // 动机被塞进背景经验、目标+动机整段被抄进过往卡点；没提时长却出现「每次 25 分钟」。
  it('maps stated motivation without leaking goal/motivation into background or pain points', () => {
    const clarification = {
      core: {
        question: '如何看懂概率报告里的概率与置信区间，不被数字误导',
        evidence: ['平时看风险评估和预测报告，经常被里面的概率数字误导，想看懂概率报告不被误导'],
      },
      motivation: '想看懂概率报告不被误导',
      baseline: {
        // 模型把动机也写进了 baseline.known——派生必须把回声剔除，不能当背景经验展示
        known: ['想看懂概率报告不被误导', '会用 Excel 看百分比'],
        unknown: [],
        misconceptions: [],
        evidence: ['平时看风险评估和预测报告，经常被里面的概率数字误导'],
      },
      stopping: {
        kind: 'explain',
        scope: 'class',
        evidence: 'platform',
        statement: '能解释常见概率报告的数字口径并识别误导性表达',
      },
      // 用户没提时长
      constraints: {},
      assumptions: [],
      blockingNeed: 'none',
      unknowns: [],
    };

    const derived = deriveLegacyUnderstandingFromClarification({}, clarification);

    expect(derived.motivation).toBe('想看懂概率报告不被误导');
    // 背景经验只保留真实的 prior experience；动机回声被剔除
    expect(derived.background_experience).toBe('会用 Excel 看百分比');
    // 没有显式 painPoints 时，过往卡点不再拿 core.evidence 整段顶替
    expect(derived.pain_points).toBeUndefined();
    expect(derived.surface_goal).toBe(clarification.core.evidence[0]);
    // 默认 25 分钟只留在 time_dimensions 供排课，不写进 available_resources 当用户事实
    expect(derived.available_resources).toBeUndefined();
    expect(derived.time_dimensions).toEqual({
      timeModelVersion: 2,
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
      deadlineDate: null,
    });
    // collected 侧也不能把默认 25 分钟当用户时间（timePerDay）暴露
    const collected = buildCollected(derived, {});
    expect(collected.timePerDay).toBeNull();
    expect(collected.motivation).toBe('想看懂概率报告不被误导');
    expect(collected.pain_points).toBeNull();
    expect(collected.background_experience).toBe('会用 Excel 看百分比');
  });

  it('does not derive background from a baseline whose entries all echo the motivation/goal', () => {
    const derived = deriveLegacyUnderstandingFromClarification({}, {
      core: { question: '看懂概率报告', evidence: ['想看懂概率报告不被误导'] },
      motivation: '想看懂概率报告不被误导',
      baseline: {
        known: ['想看懂概率报告，不被误导'],
        evidence: ['想看懂概率报告不被误导'],
      },
      constraints: {},
    });

    expect(derived.motivation).toBe('想看懂概率报告不被误导');
    expect(derived.background_experience).toBeUndefined();
    // 基线证据原样留作 path 输入（不在 C 端「背景经验」槽位展示）
    expect((derived.current_baseline as Record<string, unknown>).evidence).toBe('想看懂概率报告不被误导');
    expect(derived.pain_points).toBeUndefined();
  });

  it('never invents a motivation when clarification.motivation is absent (no inference from baseline)', () => {
    const derived = deriveLegacyUnderstandingFromClarification({}, {
      core: { question: '看懂概率报告', evidence: ['想看懂概率报告不被误导'] },
      baseline: { known: ['想看懂概率报告不被误导'], evidence: ['想看懂概率报告不被误导'] },
      constraints: {},
    });

    expect(derived.motivation).toBeUndefined();
    expect(derived.background_experience).toBeUndefined();
    expect(derived.pain_points).toBeUndefined();
  });

  it('accepts a single-string painPoints the model may write', () => {
    const derived = deriveLegacyUnderstandingFromClarification({}, {
      core: { evidence: ['x'] },
      painPoints: '看报告总被百分比绕晕',
    });
    expect(derived.pain_points).toEqual(['看报告总被百分比绕晕']);
  });

  it('preserves existing non-empty understanding values without overwriting', () => {
    const existing = {
      surface_goal: '原话保留',
      real_problem: '已有诊断结论',
      motivation: '既有动机',
      background_experience: '既有背景',
      pain_points: ['既有卡点'],
      deadline_date: '2027-01-15',
      support_need: 'none',
    };
    const derived = deriveLegacyUnderstandingFromClarification(existing, {
      core: { question: '新问题', evidence: ['新证据'] },
      motivation: '新的动机',
      painPoints: ['新的卡点'],
      baseline: { known: ['新的背景'] },
      constraints: { deadline: '2026-12-31' },
      blockingNeed: 'referral',
    });

    expect(derived.surface_goal).toBe('原话保留');
    expect(derived.real_problem).toBe('已有诊断结论');
    expect(derived.motivation).toBe('既有动机');
    expect(derived.background_experience).toBe('既有背景');
    expect(derived.pain_points).toEqual(['既有卡点']);
    expect(derived.deadline_date).toBe('2027-01-15');
    expect(derived.support_need).toBe('none');
  });

  it('handles relative deadline strings by setting deadline_text and keeping deadline_date null', () => {
    const derived = deriveLegacyUnderstandingFromClarification({}, {
      constraints: { deadline: '下周五汇报前' },
    });

    expect(derived.deadline_text).toBe('下周五汇报前');
    expect(derived.deadline_date).toBeNull();
    // 默认 25 分钟不写进 available_resources；只有真实 deadline 进 time_horizon
    expect(derived.available_resources).toEqual({
      time_horizon: '下周五汇报前',
    });
    expect(derived.time_dimensions).toEqual({
      timeModelVersion: 2,
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
      deadlineDate: null,
    });
  });

  it('keeps default 25min as internal default only, and lets later explicit time replace it', () => {
    const round1 = deriveLegacyUnderstandingFromClarification({}, {
      core: { evidence: ['想看懂概率报告'] },
      constraints: {},
    });
    expect(round1.available_resources).toBeUndefined();
    expect(round1.time_dimensions).toEqual({
      timeModelVersion: 2,
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
      deadlineDate: null,
    });

    // 第 2 轮用户明确说「每次 45 分钟」：默认档必须被替换，不能继续残留「每次25分钟」
    const round2 = deriveLegacyUnderstandingFromClarification(round1, {
      constraints: { timePerSessionMin: 45 },
    });
    expect(round2.available_resources).toEqual({
      time_per_session: '45分钟',
      time_budget: '每次45分钟',
    });
    expect(round2.time_dimensions).toEqual({
      timeModelVersion: 2,
      sessionsLengthMin: 45,
      sessionsLengthSource: 'explicit',
      deadlineDate: null,
    });

    // 第 3 轮模型没再复述 timePerSessionMin：已有 explicit 保留（非破坏）
    const round3 = deriveLegacyUnderstandingFromClarification(round2, { constraints: {} });
    expect(round3.available_resources).toEqual({
      time_per_session: '45分钟',
      time_budget: '每次45分钟',
    });
    expect(round3.time_dimensions).toMatchObject({
      sessionsLengthMin: 45,
      sessionsLengthSource: 'explicit',
    });

    // 已有 explicit 不被本轮不同数字覆盖（非破坏派生）
    const round4 = deriveLegacyUnderstandingFromClarification(round2, {
      constraints: { timePerSessionMin: 30 },
    });
    expect(round4.time_dimensions).toMatchObject({
      sessionsLengthMin: 45,
      sessionsLengthSource: 'explicit',
    });
    expect(round4.available_resources).toEqual({
      time_per_session: '45分钟',
      time_budget: '每次45分钟',
    });
  });

  it('cleans platform-default time claims left by the old derivation (旧数据兼容)', () => {
    const legacy = {
      background_experience: '会用 Excel',
      available_resources: {
        time_budget: '每次25分钟',
        time_per_session: '25分钟',
        time_horizon: '未明确',
      },
      time_dimensions: {
        timeModelVersion: 2,
        sessionsLengthMin: 25,
        sessionsLengthSource: 'default',
        deadlineDate: null,
      },
    };
    const derived = deriveLegacyUnderstandingFromClarification(legacy, {
      core: { evidence: ['想看懂概率报告'] },
      constraints: {},
    });

    expect(derived.available_resources).toBeUndefined();
    expect(derived.time_dimensions).toMatchObject({
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
    });
    // 后续明确时长仍可替换旧默认档
    const explicit = deriveLegacyUnderstandingFromClarification(legacy, {
      constraints: { timePerSessionMin: 40 },
    });
    expect(explicit.available_resources).toEqual({
      time_per_session: '40分钟',
      time_budget: '每次40分钟',
    });
    expect(explicit.time_dimensions).toMatchObject({
      sessionsLengthMin: 40,
      sessionsLengthSource: 'explicit',
    });
  });

  it('keeps legacy explicit-looking available_resources when time_dimensions is missing', () => {
    const legacy = {
      available_resources: { time_per_session: '45分钟', time_budget: '每次45分钟' },
    };
    const derived = deriveLegacyUnderstandingFromClarification(legacy, {
      core: { evidence: ['想看懂概率报告'] },
      constraints: {},
    });

    expect(derived.available_resources).toEqual({
      time_per_session: '45分钟',
      time_budget: '每次45分钟',
    });
    expect(derived.time_dimensions).toMatchObject({
      sessionsLengthMin: 45,
      sessionsLengthSource: 'estimated',
    });
  });

  // 真实 parse 路径的隐藏坑：mergeUnderstanding 恒物化 time_dimensions:{}，旧 derive 用
  // isPlainObject 判「已有」→ 跳过 default 派生 → 前端看不到 sessionsLengthSource='default'，
  // 旧版 available_resources.time_budget='每次25分钟' 就被当成用户时间展示。
  it('derives default time_dimensions even when mergeUnderstanding materialized an empty {} container', () => {
    const clarification = { core: { evidence: ['想看懂概率报告不被误导'] }, constraints: {} };
    const merged = mergeUnderstanding(undefined, { clarification });
    expect(merged.time_dimensions).toEqual({});

    const derived = deriveLegacyUnderstandingFromClarification(merged, clarification);
    expect(derived.time_dimensions).toEqual({
      timeModelVersion: 2,
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
      deadlineDate: null,
    });
    expect(derived.available_resources ?? {}).toEqual({});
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

describe('clarification-derivation · R14 背景经历保留 / 可用时间保留频次限定词', () => {
  it('看过某领域/作者短视频写入 baseline.known 时，即使同句被引作 core.evidence 也保留为具体背景经验', () => {
    const derived = deriveLegacyUnderstandingFromClarification({}, {
      core: {
        question: '建立西方哲学主要脉络的整体地图',
        evidence: ['我平时看过苏格拉底、柏拉图和尼采的短视频，但说不清他们各自在讲什么', '想系统了解西方哲学'],
      },
      baseline: {
        known: ['看过苏格拉底、柏拉图和尼采的短视频'],
        unknown: ['西方哲学各时期主要流派与核心问题的系统脉络'],
        misconceptions: [],
        evidence: ['我平时看过苏格拉底、柏拉图和尼采的短视频'],
      },
      constraints: { availableTime: '每天 20 分钟', timePerSessionMin: 20 },
      stopping: { statement: '能按时代顺序说清西方哲学的主要脉络' },
    });

    expect(derived.background_experience).toBe('看过苏格拉底、柏拉图和尼采的短视频');
    expect((derived.current_baseline as Record<string, unknown>).level).toBe('unknown');
    expect(derived.available_resources).toEqual({
      time_per_session: '每天 20 分钟',
      time_budget: '每天 20 分钟',
    });
    expect(derived.time_dimensions).toMatchObject({
      sessionsLengthMin: 20,
      sessionsLengthSource: 'explicit',
    });
    expect(buildCollected(derived, {}).timePerDay).toBe('每天 20 分钟');
  });

  it('只有 availableTime 文本（缺 timePerSessionMin）时也能解析分钟并保留频次限定词', () => {
    const derived = deriveLegacyUnderstandingFromClarification({}, {
      constraints: { availableTime: '每周三晚 1 小时' },
    });

    expect(derived.available_resources).toEqual({
      time_per_session: '每周三晚 1 小时',
      time_budget: '每周三晚 1 小时',
    });
    expect(derived.time_dimensions).toMatchObject({
      sessionsLengthMin: 60,
      sessionsLengthSource: 'explicit',
    });
  });

  it('工作日限定词原样保留，不归一化成裸分钟数', () => {
    const derived = deriveLegacyUnderstandingFromClarification({}, {
      constraints: { availableTime: '工作日 30 分钟', timePerSessionMin: 30 },
    });

    expect(derived.available_resources).toEqual({
      time_per_session: '工作日 30 分钟',
      time_budget: '工作日 30 分钟',
    });
    expect(buildCollected(derived, {}).timePerDay).toBe('工作日 30 分钟');
  });

  it('已有 explicit 与带频次的新文本分钟数不一致时保持非破坏，不把 45 分钟写成 20 分钟', () => {
    const existing = {
      available_resources: { time_per_session: '45分钟', time_budget: '每次45分钟' },
      time_dimensions: { sessionsLengthMin: 45, sessionsLengthSource: 'explicit', timeModelVersion: 2 },
    };
    const derived = deriveLegacyUnderstandingFromClarification(existing, {
      constraints: { availableTime: '每天 20 分钟', timePerSessionMin: 20 },
    });

    expect(derived.available_resources).toEqual({
      time_per_session: '45分钟',
      time_budget: '每次45分钟',
    });
    expect(derived.time_dimensions).toMatchObject({ sessionsLengthMin: 45, sessionsLengthSource: 'explicit' });
  });

  it('旧数据已 explicit 的裸「20分钟」在后续轮拿到带频次原话时补全限定词（同分钟数）', () => {
    const existing = {
      available_resources: { time_per_session: '20分钟', time_budget: '每次20分钟' },
      time_dimensions: { sessionsLengthMin: 20, sessionsLengthSource: 'explicit', timeModelVersion: 2 },
    };
    const derived = deriveLegacyUnderstandingFromClarification(existing, {
      constraints: { availableTime: '每天 20 分钟', timePerSessionMin: 20 },
    });

    expect(derived.available_resources).toEqual({
      time_per_session: '每天 20 分钟',
      time_budget: '每天 20 分钟',
    });
  });
});
