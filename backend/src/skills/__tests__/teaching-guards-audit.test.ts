/**
 * Teaching 阶段代码守卫与传参回归（2026-12-26 审计修复）：
 * 1) teaching-exit-ticket：透传 lessonSchema / avoidQuestions，不发空 recentDialogue，
 *    KC 匹配支持 ≥3 字包含兜底（与 lesson-contract.matchKc 对齐）；
 * 2) teaching-wrapup：normalizeSummaryConstants / readEvaluationMetric 轻量容错，减少无谓整份重生成；
 * 3) teaching-board-design：extractVisualCanvasSystemPrompt 按 knowledgeRefs 裁剪 typed/legacy 分支。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../composers/prompt-composer', () => ({
  callPrompt: (...args: unknown[]) => mockCallPrompt(...args),
}));

import { auxSkillHandlers } from '../v4-aux-skills';
import {
  isSummary,
  normalizeSummaryConstants,
  extractEvaluation,
} from '../teaching-wrapup/teaching-wrapup.evidence';
import { extractVisualCanvasSystemPrompt } from '../../services/ai-teaching/teaching-board-design.service';

describe('teaching-exit-ticket 传参与 KC 匹配回归', () => {
  beforeEach(() => mockCallPrompt.mockReset());

  it('buildUserPayload 透传 lessonSchema 与 avoidQuestions，且不发空 recentDialogue', async () => {
    mockCallPrompt.mockResolvedValueOnce({
      success: true,
      output: {
        question: '新情境题干',
        type: 'short_answer',
        conceptName: '识别核心因果关系',
        expectedKeywords: ['因果', '变量'],
      },
      runtimeEnvelope: { stub: true },
      debug: { attempts: [{ attempt: 1, status: 'success' }] },
    });

    await auxSkillHandlers['teaching-exit-ticket']({
      subject: '数据分析',
      topic: '归因',
      taskTitle: '拆解因果',
      coreKcs: [{ name: '识别核心因果关系', hasIndependentEvidence: false }],
      lessonSchema: '| 维度 | 结论 |\n| 样本 | 组A |',
      avoidQuestions: ['旧题面 1'],
    });

    const spec = mockCallPrompt.mock.calls[0][0] as {
      buildUserPayload: () => Record<string, unknown>;
      normalizeOutput: (parsed: unknown) => Record<string, unknown>;
    };
    const payload = spec.buildUserPayload();
    expect(payload.lessonSchema).toBe('| 维度 | 结论 |\n| 样本 | 组A |');
    expect(payload.avoidQuestions).toEqual(['旧题面 1']);
    expect('recentDialogue' in payload).toBe(false);

    // 简答题无 derivation + 模型把 KC 名略微拉长时，仍正确归一化并匹配到原 KC 名
    const normalized = spec.normalizeOutput({
      question: '某门店促销后转化率下降，请说明原因。',
      type: 'short_answer',
      conceptName: '识别核心因果关系与混淆变量',
      expectedKeywords: ['混淆变量|客群变化'],
    });
    expect(normalized.conceptName).toBe('识别核心因果关系');
    expect(normalized.type).toBe('short_answer');
  });
});

describe('teaching-wrapup 轻量结构容错', () => {
  it('normalizeSummaryConstants 兼容字符串/对象数组与缺失 improvements/longTerm', () => {
    const normalized = normalizeSummaryConstants({
      topicSummary: '本节理清了联合索引的有序性前提。',
      knowledgeItems: [{ name: '索引列计算', status: 'mastered', progress: '85', evidence: '你改写了日期范围查询' }],
      keyTakeaways: [{ text: '索引列套函数会破坏有序性' }],
      actionPlan: '过两天拿一张业务表自己判断最左前缀边界。',
      evaluationHighlights: { strengths: ['能独立改写 SQL'] },
      metricInterpretation: { session: '本节推进顺畅' },
    });
    expect(isSummary(normalized)).toBe(true);
    const rec = normalized as Record<string, unknown>;
    expect(rec.keyTakeaways).toEqual(['索引列套函数会破坏有序性']);
    expect(rec.actionPlan).toEqual(['过两天拿一张业务表自己判断最左前缀边界。']);
    expect((rec.evaluationHighlights as { improvements: string[] }).improvements).toEqual([]);
  });

  it('extractEvaluation 兼容大小写 tier 与 level 别名', () => {
    const ev = extractEvaluation({
      sessionKtl: { tier: 'High', evidence: '独立完成改写' },
      sessionLss: { level: 'LOW', evidence: '全程顺畅' },
      sessionLf: 'Mid',
      reasoning: '理解扎实，轻度重复。',
    });
    expect(ev).not.toBeNull();
    expect(ev?.metricTiers).toEqual({ sessionKtl: 'high', sessionLss: 'low', sessionLf: 'mid' });
  });
});

describe('teaching-board-design visual-canvas 分支裁剪', () => {
  const SAMPLE = [
    '<!-- mode:visual-canvas -->',
    '公共核心原则',
    '<!-- visual-canvas:typed-only -->',
    'TYPED_SCHEMA_BLOCK',
    '<!-- /visual-canvas:typed-only -->',
    '<!-- visual-canvas:legacy-only -->',
    'LEGACY_HTML_CSS_BLOCK',
    '<!-- /visual-canvas:legacy-only -->',
    '<!-- /mode:visual-canvas -->',
  ].join('\n');

  it('hasKnowledgeRefs=true 剥除 legacy-only 保留 typed-only', () => {
    const out = extractVisualCanvasSystemPrompt(SAMPLE, { hasKnowledgeRefs: true });
    expect(out).toContain('公共核心原则');
    expect(out).toContain('TYPED_SCHEMA_BLOCK');
    expect(out).not.toContain('LEGACY_HTML_CSS_BLOCK');
  });

  it('hasKnowledgeRefs=false 剥除 typed-only 保留 legacy-only', () => {
    const out = extractVisualCanvasSystemPrompt(SAMPLE, { hasKnowledgeRefs: false });
    expect(out).toContain('公共核心原则');
    expect(out).toContain('LEGACY_HTML_CSS_BLOCK');
    expect(out).not.toContain('TYPED_SCHEMA_BLOCK');
  });
});
