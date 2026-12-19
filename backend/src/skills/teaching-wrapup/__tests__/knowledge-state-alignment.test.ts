/**
 * LLM-CLASS-02（2026-12-19）：wrapup 知识点口径对齐到平台知识看板。
 * 病例样本取自 QA 长课真实收束（audit-reports/bc-llm-write-20261219/llm-class/raw/detail-eval-after-reload-detail.json）：
 * platform knowledgePoints = learning/88；模型 self-report mastered/88，另带一个不在看板的 70% 幽灵点。
 */
import { alignKnowledgeSummaryToPlatformState } from '../teaching-wrapup.evidence';
import type { SessionWrapupSummary } from '../index';

function qaSummary(overrides: Partial<SessionWrapupSummary> = {}): SessionWrapupSummary {
  return {
    topicSummary: '这节课你把 extends 当成一道「形状门槛」来读。',
    knowledgeSummary: '已掌握：泛型 extends 约束限定可传入类型；仍在学：约束体内仅可安全访问约束成员',
    practiceAdvice: '1. 下节课开场先判这个现场。',
    learningEvaluation: '亮点：能稳定判读四段约束。',
    knowledgeItems: [
      {
        name: '泛型 extends 约束限定可传入类型',
        status: 'mastered',
        progress: 88,
        evidence: '你独立判出 A 的 id 类型不符、B 通过、D 的 boolean 不满足 string | number，并说明 C 中 node.children 因约束未声明而报错',
      },
      {
        name: '约束体内仅可安全访问约束成员',
        status: 'learning',
        progress: 70,
        evidence: '你能说清 T extends HasId 只承诺 id: string，所以 children 会报属性不存在，但还没在新声明上独立复验一次',
      },
    ],
    keyTakeaways: ['extends 后面那半截是一道门槛。'],
    actionPlan: ['下节课开场先判这个现场。'],
    evaluationHighlights: { strengths: ['能稳定判读四段约束'], improvements: [] },
    metricInterpretation: { session: '节奏顺畅。', longTerm: '可继续延伸。' },
    summaryVersion: 'v2',
    ...overrides,
  };
}

const QA_PLATFORM_POINTS = [{ name: '泛型 extends 约束限定可传入类型', status: 'learning', progress: 88 }];

describe('alignKnowledgeSummaryToPlatformState', () => {
  it('QA 病例：模型自报 mastered/88、平台仍 learning/88 → 状态与进度以平台为准，幽灵点移出列表', () => {
    const result = alignKnowledgeSummaryToPlatformState(qaSummary(), QA_PLATFORM_POINTS);
    expect(result.changed).toBe(true);
    expect(result.corrected).toEqual(['泛型 extends 约束限定可传入类型']);
    expect(result.dropped).toEqual(['约束体内仅可安全访问约束成员']);
    expect(result.summary.knowledgeItems).toHaveLength(1);
    expect(result.summary.knowledgeItems[0]).toMatchObject({
      name: '泛型 extends 约束限定可传入类型',
      status: 'learning',
      progress: 88,
    });
    // 真实性不丢：模型对学员表现的证据原文保留
    expect(result.summary.knowledgeItems[0].evidence).toContain('你独立判出 A 的 id 类型不符');
    // 文案与列表同源：不再写「已掌握」；被剔除的幽灵点也不出现在摘要里
    expect(result.summary.knowledgeSummary).toBe('仍在学：泛型 extends 约束限定可传入类型');
    expect(result.summary.knowledgeSummary).not.toContain('已掌握');
    expect(result.summary.knowledgeSummary).not.toContain('约束体内仅可安全访问约束成员');
  });

  it('平台已 mastered、模型写成 learning → 以平台为准晋升并保留模型证据', () => {
    const summary = qaSummary({
      knowledgeItems: [{ name: '泛型 extends 约束限定可传入类型', status: 'learning', progress: 70, evidence: '你独立判出了四段约束的放行/拦截原因' }],
    });
    const result = alignKnowledgeSummaryToPlatformState(summary, [{ name: '泛型 extends 约束限定可传入类型', status: 'mastered', progress: 100 }]);
    expect(result.summary.knowledgeItems[0]).toMatchObject({ status: 'mastered', progress: 100 });
    expect(result.summary.knowledgeItems[0].evidence).toBe('你独立判出了四段约束的放行/拦截原因');
    expect(result.summary.knowledgeSummary).toBe('已掌握：泛型 extends 约束限定可传入类型');
  });

  it('平台有、模型漏报的点补一条看板事实（不编造学员原话）；顺序与分母一致', () => {
    const summary = qaSummary({ knowledgeItems: [qaSummary().knowledgeItems[0]] });
    const result = alignKnowledgeSummaryToPlatformState(summary, [
      { name: '泛型 extends 约束限定可传入类型', status: 'learning', progress: 88 },
      { name: '约束体内仅可安全访问约束成员', status: 'learning', progress: 60 },
    ]);
    expect(result.summary.knowledgeItems.map((item) => item.name)).toEqual([
      '泛型 extends 约束限定可传入类型',
      '约束体内仅可安全访问约束成员',
    ]);
    expect(result.summary.knowledgeItems[1]).toMatchObject({ status: 'learning', progress: 60 });
    expect(result.summary.knowledgeItems[1].evidence).toContain('本节课堂已记录该知识点');
    expect(result.summary.knowledgeSummary).toBe('仍在学：泛型 extends 约束限定可传入类型、约束体内仅可安全访问约束成员');
  });

  it('平台看板为空（零证据/旧数据）→ 原样返回，不误删', () => {
    const source = qaSummary();
    const result = alignKnowledgeSummaryToPlatformState(source, []);
    expect(result.changed).toBe(false);
    expect(result.summary).toBe(source);
  });

  it('幂等：对齐后再跑一次不改变、返回原引用', () => {
    const once = alignKnowledgeSummaryToPlatformState(qaSummary(), QA_PLATFORM_POINTS).summary;
    const twice = alignKnowledgeSummaryToPlatformState(once, QA_PLATFORM_POINTS);
    expect(twice.changed).toBe(false);
    expect(twice.summary).toBe(once);
  });
});
