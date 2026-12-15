/**
 * wrapup 兼容字段合成（2026-12-07）：
 * 模型不再重复输出 knowledgeSummary / practiceAdvice / learningEvaluation；
 * 后端从 knowledgeItems / actionPlan / evaluationHighlights 确定性合成，
 * 保证 isSummary、前端空态兜底与历史消费方全部不破。
 */
import { normalizeSummaryConstants } from '../teaching-wrapup.evidence';

function summaryWithoutLegacyFields(overrides: Record<string, unknown> = {}) {
  return {
    topicSummary: '本节围绕合同期限展开。',
    knowledgeItems: [
      { name: '合同期限', status: 'mastered', progress: 100, evidence: '学生自己说出了期限档位' },
      { name: '试用期工资', status: 'learning', progress: 60, evidence: '仍需提示' },
    ],
    keyTakeaways: ['期限先看合同类型'],
    actionPlan: ['换一份新合同再判一次期限', '把工资下限用新数字算一遍'],
    evaluationHighlights: {
      strengths: ['能独立定位期限条款'],
      improvements: ['工资下限还需要一次独立应用'],
    },
    metricInterpretation: { session: '本节推进稳定。', longTerm: '长期状态需继续观察。' },
    ...overrides,
  };
}

describe('normalizeSummaryConstants：兼容字段后端合成', () => {
  it('缺失三字段时从 canonical 字段合成，并注入 summaryVersion', () => {
    const summary = normalizeSummaryConstants(summaryWithoutLegacyFields()) as Record<string, unknown>;
    expect(summary.summaryVersion).toBe('v2');
    expect(summary.practiceAdvice).toContain('1. 换一份新合同再判一次期限');
    expect(summary.learningEvaluation).toContain('亮点：能独立定位期限条款');
    expect(summary.learningEvaluation).toContain('改进：工资下限还需要一次独立应用');
    expect(summary.knowledgeSummary).toContain('已掌握：合同期限');
    expect(summary.knowledgeSummary).toContain('仍在学：试用期工资');
  });

  it('模型已给出非空值时原样保留，不被合成覆盖', () => {
    const summary = normalizeSummaryConstants(summaryWithoutLegacyFields({
      practiceAdvice: '模型自己写的练习建议',
      learningEvaluation: '模型自己写的评价',
      knowledgeSummary: '模型自己写的掌握总结',
    })) as Record<string, unknown>;
    expect(summary.practiceAdvice).toBe('模型自己写的练习建议');
    expect(summary.learningEvaluation).toBe('模型自己写的评价');
    expect(summary.knowledgeSummary).toBe('模型自己写的掌握总结');
  });

  it('知识点为空时给中性兜底，避免 isSummary 因空串以外的缺失失败', () => {
    const summary = normalizeSummaryConstants(summaryWithoutLegacyFields({ knowledgeItems: [] })) as Record<string, unknown>;
    expect(summary.knowledgeSummary).toBe('本节暂无可评估的知识点。');
  });
});