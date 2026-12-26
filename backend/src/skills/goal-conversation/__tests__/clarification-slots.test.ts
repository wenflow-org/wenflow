/**
 * 2026-12-20 P1 槽位归位（真实 C 端反馈）：clarification 单一真相源 → 派生 understanding → collected。
 *
 * 用户原话（第 1 轮）：「想看懂概率报告不被误导」。修复前：
 *  - 学习动机 空（clarification 无 motivation 槽位、派生也从不写 understanding.motivation）；
 *  - 背景经验 被塞进动机（baseline.known 整段拼进 background_experience）；
 *  - 过往卡点 被抄成目标+动机整段（pain_points = core.evidence）；
 *  - 没提时长却出现「每次 25 分钟」（默认 25 写进 available_resources.time_budget）。
 * 这里锁住 parser 出口：上述四件事都不再发生，且 clarification 仍原样透传为唯一真相源。
 */
import { parseGoalConversationResponse } from '../index';
import { coerceGoalContractParsed } from '../contract-coerce';
import { normalizeClarificationContract } from '../../../services/learning/goal-clarification-contract';
import { loadCoreFile } from '../../../services/prompt-lab/core-file-loader';
import { loadOrchestrationFiles } from '../../../services/field-routing/orchestration-file';
import { buildGoalPathVisibleSummary } from '../../../services/learning/goal-path-visible-summary';

const probabilityClarification = {
  core: {
    question: '如何看懂概率报告里的概率与置信区间，不被数字误导',
    evidence: ['平时看风险评估和预测报告，经常被里面的概率数字误导，想看懂概率报告不被误导'],
  },
  motivation: '想看懂概率报告不被误导',
  painPoints: [] as string[],
  baseline: {
    // 模型把动机也回写进 baseline.known：派生要剔除回声，不能当背景经验展示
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

function probabilityPayload(overrides: Record<string, unknown> = {}) {
  return {
    state: { stage: 'understanding' },
    reply: '你想看懂概率报告、不被数字误导，这个诉求很具体。你平时主要看哪类概率报告？',
    nextAction: 'ask',
    quickReplies: ['看风险评估报告', '看预测区间', '两类都看'],
    clarification: probabilityClarification,
    ...overrides,
  };
}

type ParsedExt = {
  understanding: Record<string, unknown> & {
    available_resources?: Record<string, unknown>;
    time_dimensions?: Record<string, unknown>;
    current_baseline?: Record<string, unknown>;
  };
  collected: Record<string, unknown>;
  clarification?: unknown;
};

function parseExt(payload: Record<string, unknown>, previousUnderstanding?: unknown): ParsedExt {
  const result = parseGoalConversationResponse(JSON.stringify(payload), previousUnderstanding);
  return (result.internal.ext as { goalConversation: ParsedExt }).goalConversation;
}

describe('clarification → understanding 槽位归位（概率报告场景）', () => {
  it('动机落到 motivation；背景/卡点不再错填；默认 25 分钟不写进 available_resources', () => {
    const payload = probabilityPayload();
    const snapshot = JSON.stringify(payload);
    const ext = parseExt(payload);

    expect(ext.understanding.motivation).toBe('想看懂概率报告不被误导');
    expect(ext.understanding.background_experience).toBe('会用 Excel 看百分比');
    expect(ext.understanding.pain_points).toBeUndefined();
    expect(ext.understanding.surface_goal).toBe(probabilityClarification.core.evidence[0]);
    expect(ext.understanding.real_problem).toBe(probabilityClarification.core.question);
    // 默认 25 分钟只留在 time_dimensions（内部排课用），不冒充用户给的可用时间
    // （sanitize 后空容器保留为 {}，但不得含 time_budget/time_per_session）
    expect(ext.understanding.available_resources ?? {}).toEqual({});
    expect(ext.understanding.time_dimensions).toEqual({
      timeModelVersion: 2,
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
      deadlineDate: null,
    });
    expect(ext.collected.timePerDay).toBeNull();
    expect(ext.collected.motivation).toBe('想看懂概率报告不被误导');
    expect(ext.collected.pain_points).toBeNull();
    expect(ext.collected.background_experience).toBe('会用 Excel 看百分比');
    // clarification 是单一真相源：原样透传，派生不改写它
    expect(ext.clarification).toEqual(probabilityClarification);
    expect(JSON.stringify(payload)).toBe(snapshot);
  });

  it('显式 painPoints 才进过往卡点；显式时长才进 available_resources / collected.timePerDay', () => {
    const payload = probabilityPayload({
      state: { stage: 'proposing' },
      nextAction: 'propose',
      clarification: {
        ...probabilityClarification,
        painPoints: ['看报告总被百分比绕晕'],
        constraints: { timePerSessionMin: 45 },
      },
      confirmedProposal: {
        learning_direction: '从概率报告常见口径切入，识别误导性表达',
        first_deliverable: '拿到一份概率报告能圈出被误导的表述并说明依据',
        key_stages: ['读懂概率与置信区间口径', '识别常见误导性表达'],
        scope_size: '[单点概念] 聚焦概率报告的数字口径与误导识别',
        out_of_scope: ['完整统计学教材'],
      },
    });
    const ext = parseExt(payload);

    expect(ext.understanding.pain_points).toEqual(['看报告总被百分比绕晕']);
    expect(ext.understanding.available_resources).toEqual({
      time_per_session: '45分钟',
      time_budget: '每次45分钟',
    });
    expect(ext.understanding.time_dimensions).toMatchObject({
      sessionsLengthMin: 45,
      sessionsLengthSource: 'explicit',
    });
    expect(ext.collected.timePerDay).toBe('每次45分钟');
    expect(ext.collected.pain_points).toEqual(['看报告总被百分比绕晕']);
  });

  it('第 1 轮默认 25 → 第 2 轮用户明确 40 分钟：默认档被 explicit 覆盖，不残留「每次25分钟」', () => {
    const round1 = parseExt(probabilityPayload());
    expect(round1.understanding.time_dimensions).toMatchObject({
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
    });
    expect(round1.understanding.available_resources ?? {}).toEqual({});

    const round2 = parseExt(
      probabilityPayload({
        clarification: {
          ...probabilityClarification,
          constraints: { timePerSessionMin: 40 },
        },
      }),
      round1.understanding,
    );
    expect(round2.understanding.time_dimensions).toMatchObject({
      sessionsLengthMin: 40,
      sessionsLengthSource: 'explicit',
    });
    expect(round2.understanding.available_resources).toEqual({
      time_per_session: '40分钟',
      time_budget: '每次40分钟',
    });
    expect(round2.collected.timePerDay).toBe('每次40分钟');
    expect(round2.understanding.motivation).toBe('想看懂概率报告不被误导');
    expect(round2.understanding.background_experience).toBe('会用 Excel 看百分比');
  });

  it('旧数据默认口径（time_budget=每次25分钟, source=default）被继续解析时清掉默认事实', () => {
    const legacyUnderstanding = {
      surface_goal: '想看懂概率报告不被误导',
      motivation: '想看懂概率报告不被误导',
      available_resources: { time_budget: '每次25分钟', time_per_session: '25分钟' },
      time_dimensions: { sessionsLengthMin: 25, sessionsLengthSource: 'default', timeModelVersion: 2 },
    };
    const ext = parseExt(probabilityPayload(), legacyUnderstanding);

    expect(ext.understanding.available_resources).toBeUndefined();
    expect(ext.understanding.time_dimensions).toMatchObject({
      sessionsLengthMin: 25,
      sessionsLengthSource: 'default',
    });
    expect(ext.collected.timePerDay).toBeNull();
    expect(ext.understanding.motivation).toBe('想看懂概率报告不被误导');
  });
});

describe('clarification 槽位：契约 / prompt / 编排字段表对齐', () => {
  it('goal prompt 的 clarification 声明 motivation(string?) 与 painPoints(string[]?)', () => {
    const core = loadCoreFile('goal-conversation')!.core!;
    const clarification = core.fields.find((item) => item.name === 'clarification');
    const props = clarification?.properties ?? [];
    expect(props.find((item) => item.name === 'motivation')?.type).toBe('string?');
    expect(props.find((item) => item.name === 'painPoints')?.type).toBe('string[]?');
  });

  it('goal 编排字段表包含派生 understanding.motivation 与 clarification.motivation/painPoints', () => {
    const goal = loadOrchestrationFiles().find((stage) => stage.stage === 'goal');
    const ids = new Set((goal?.fields ?? []).map((field) => field.fieldId));
    expect(ids.has('understanding.motivation')).toBe(true);
    expect(ids.has('clarification.motivation')).toBe(true);
    expect(ids.has('clarification.painPoints')).toBe(true);
  });

  it('normalizeClarificationContract 透传 motivation/painPoints，并兼容单字符串 painPoints', () => {
    const contract = normalizeClarificationContract({
      motivation: ' 想看懂概率报告不被误导 ',
      painPoints: '看报告总被百分比绕晕',
    });
    expect(contract.motivation).toBe('想看懂概率报告不被误导');
    expect(contract.painPoints).toEqual(['看报告总被百分比绕晕']);
    expect(normalizeClarificationContract(null).motivation).toBeNull();
    expect(normalizeClarificationContract(null).painPoints).toEqual([]);
  });

  it('coerceGoalContractParsed 把 painPoints 单字符串收敛为数组（与 assumptions 同口径）', () => {
    const coerced = coerceGoalContractParsed({
      clarification: { motivation: '想看懂概率报告', painPoints: '看报告总被百分比绕晕' },
    }) as { clarification: { painPoints: unknown; motivation: unknown } };
    expect(coerced.clarification.painPoints).toEqual(['看报告总被百分比绕晕']);
    expect(coerced.clarification.motivation).toBe('想看懂概率报告');
  });

  it('R14：prompt/schema 声明 constraints.availableTime（保留频次限定词）与 baseline.known 的具体经历口径', () => {
    const core = loadCoreFile('goal-conversation')!.core!;
    const clarification = core.fields.find((item) => item.name === 'clarification');
    const constraints = (clarification?.properties ?? []).find((item) => item.name === 'constraints');
    const availableTime = (constraints?.properties ?? []).find((item) => item.name === 'availableTime');
    expect(availableTime?.type).toBe('string?');
    expect(availableTime?.desc ?? '').toContain('频次');
    expect(availableTime?.desc ?? '').toContain('每天');
    const baseline = (clarification?.properties ?? []).find((item) => item.name === 'baseline');
    const known = (baseline?.properties ?? []).find((item) => item.name === 'known');
    expect(known?.desc ?? '').toMatch(/看过|读过|学过/);
  });
});

describe('clarification → understanding · R14 背景经历与「每天 20 分钟」全链路', () => {
  const philosophyClarification = {
    core: {
      question: '建立西方哲学主要脉络的整体地图',
      evidence: ['我平时看过苏格拉底、柏拉图和尼采的短视频，但说不清他们各自在讲什么', '想系统了解西方哲学'],
    },
    painPoints: [] as string[],
    baseline: {
      known: ['看过苏格拉底、柏拉图和尼采的短视频'],
      unknown: ['西方哲学各时期主要流派与核心问题的系统脉络'],
      misconceptions: [],
      evidence: ['我平时看过苏格拉底、柏拉图和尼采的短视频'],
    },
    stopping: {
      kind: 'explain',
      scope: 'class',
      evidence: 'platform',
      statement: '能按时代顺序说清西方哲学各阶段的核心追问与代表流派',
    },
    constraints: { availableTime: '每天 20 分钟', timePerSessionMin: 20 },
    assumptions: [],
    blockingNeed: 'none',
    unknowns: [],
  };

  it('背景经验展示具体看过的哲学家短视频；可用时间/时间预算保留「每天」', () => {
    const ext = parseExt({
      state: { stage: 'understanding' },
      reply: '你之前看过苏格拉底、柏拉图和尼采的短视频，我们可以从这里接着往下搭。',
      nextAction: 'ask',
      quickReplies: ['按时间线讲', '按问题线讲'],
      clarification: philosophyClarification,
    });

    expect(ext.understanding.background_experience).toBe('看过苏格拉底、柏拉图和尼采的短视频');
    expect(ext.understanding.current_baseline).toMatchObject({ level: 'unknown' });
    expect(ext.understanding.available_resources).toEqual({
      time_per_session: '每天 20 分钟',
      time_budget: '每天 20 分钟',
    });
    expect(ext.understanding.time_dimensions).toMatchObject({
      sessionsLengthMin: 20,
      sessionsLengthSource: 'explicit',
    });
    expect(ext.collected.timePerDay).toBe('每天 20 分钟');

    // 下游可见摘要：时间预算与频次、背景经验都不得被归一化掉
    const summary = buildGoalPathVisibleSummary({
      understanding: ext.understanding,
      collected: ext.collected,
      confirmedProposal: null,
    });
    expect(summary.backgroundExperience).toBe('看过苏格拉底、柏拉图和尼采的短视频');
    expect(summary.resources?.timeBudget).toBe('每天 20 分钟');
    expect(summary.resources?.timeBudgetCadence).toBe('per_day');
    expect(summary.resources?.timePerSession).toBe('每天 20 分钟');

    // normalizeClarificationContract 同样保留 availableTime（避免 Path 侧丢失频次词）
    const normalizedContract = normalizeClarificationContract(philosophyClarification);
    expect(normalizedContract.constraints.availableTime).toBe('每天 20 分钟');
    expect(normalizedContract.constraints.timePerSessionMin).toBe(20);

    // coerceGoalContractParsed 把 constraints.environment 单字符串收敛为数组
    const coerced = coerceGoalContractParsed({
      clarification: { constraints: { environment: '纯文字' } },
    }) as { clarification: { constraints: { environment: unknown } } };
    expect(coerced.clarification.constraints.environment).toEqual(['纯文字']);
  });
});
