/**
 * LLM-CLASS-02 / LLM-CLASS-03 回归（2026-12-19）：复用 QA 长课真实 completed 会话经读侧对齐后的
 * wrapup 数据，断言评价页卡头、知识点列表与下一步建议同源一致（不新跑 LLM、不改库）。
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import CompletionCard from '../CompletionCard.vue';
import type { WrapupArtifact } from '@/api/aiTeaching';

const FULL_CLOSING_QUESTION = '这节课你从四段声明一路走到这里，最让你觉得「原来是这样」的是哪一处？或者还有哪块想接着问？';

function reconciledWrapup(): WrapupArtifact {
  return {
    status: 'complete',
    sources: { summary: 'model', evaluation: 'model' },
    summary: {
      topicSummary: '这节课你把 extends 当成一道「形状门槛」来读。',
      knowledgeSummary: '仍在学：泛型 extends 约束限定可传入类型',
      practiceAdvice: '1. 下节课开场先判这个现场。',
      learningEvaluation: '亮点：能稳定判读四段约束。',
      knowledgeItems: [
        {
          name: '泛型 extends 约束限定可传入类型',
          status: 'learning',
          progress: 88,
          evidence: '你独立判出 A 的 id 类型不符、B 通过、D 的 boolean 不满足 string | number',
        },
      ],
      keyTakeaways: ['extends 后面那半截是一道门槛。'],
      actionPlan: [
        `待验证：${FULL_CLOSING_QUESTION}`,
        '下节课开场先判这个现场：function f<T extends { length: number }>(v: T) {} 里传 { length: 3 } 和 { size: 3 }，哪个能过、为什么。',
        '找公司代码库里任意一段带 extends 的泛型声明。',
      ],
      evaluationHighlights: { strengths: ['能稳定判读四段约束'], improvements: [] },
      metricInterpretation: { session: '节奏顺畅。', longTerm: '可继续延伸。' },
      summaryVersion: 'v2',
    },
    evaluation: null,
    progress: { newlyMastered: [], movedToReview: [], stillLearning: ['泛型 extends 约束限定可传入类型'], unchangedMastered: [] },
    evidence: {
      turnCount: 7, avgUnderstanding: 0.83, avgEngagement: 0.5, dominantCognitiveLevel: 'analyze', lastCognitiveLevel: 'understand',
      topConfusionPoints: [], emotionalSignals: { positive: 7, neutral: 0, frustrated: 0, confused: 0 }, completionCandidateSeen: false,
    },
  } as unknown as WrapupArtifact;
}

function mountReconciledCard() {
  return mount(CompletionCard, {
    props: {
      topic: '判断四段泛型约束里哪些类型能传入、为什么',
      masteredCount: 0,
      totalCount: 1,
      duration: '49 分钟',
      wrapup: reconciledWrapup(),
      knowledgePoints: [{ status: 'learning', progress: 88 }],
      advisory: null,
    },
    global: {
      stubs: {
        RouterLink: { template: '<a><slot /></a>' },
        MarkdownRenderer: { props: ['content'], template: '<div class="md-stub">{{ content }}</div>' },
        TeachingFigure: { template: '<div />' },
      },
    },
  });
}

describe('CompletionCard 评价页 LLM-CLASS-02/03 同源回归', () => {
  it('卡头 0/1 已学会与列表同源：同一点只显示 1 条「继续练习」，无幽灵点、无「已学会」标签', () => {
    const wrapper = mountReconciledCard();
    const text = wrapper.text();
    expect(text).toContain('0/1 已学会 · 1 项在学，最高 88%');
    const items = wrapper.findAll('.knowledge-item');
    expect(items).toHaveLength(1);
    const listText = wrapper.find('.knowledge-list').text();
    expect(listText).toContain('泛型 extends 约束限定可传入类型');
    expect(listText).toContain('继续练习');
    expect(listText).not.toContain('已学会');
    expect(wrapper.findAll('.status-tag').map((tag) => tag.text())).toEqual(['继续练习']);
    // 模型给出的学员表现证据仍展示（不丢真实性）
    expect(listText).toContain('你独立判出 A 的 id 类型不符');
  });

  /**
   * 2026-12-23 用户走查：老师收尾那句「还有哪处想接着追问？」过去被确定性写进
   * 课后行动第一条（「待验证：…」），读起来像一件布置下来的作业。现在
   * ① 后端写进 summary.openQuestion；② 前端把它单独成一段；③ 旧数据里的
   * 「待验证：」条目也从 actionPlan 里挪走，不占「课后行动」的位。
   */
  it('未答末问单独成段，不再冒充「课后行动」第一条；后端 actionPlan 事实不动', () => {
    const wrapper = mountReconciledCard();
    const planItems = wrapper.findAll('#sec-next .ordered-list li').map((li) => li.text());
    expect(planItems[0]).toBe('下节课开场先判这个现场：function f<T extends { length: number }>(v: T) {} 里传 { length: 3 } 和 { size: 3 }，哪个能过、为什么。');
    expect(planItems.join(' ')).not.toContain('待验证');
    expect(planItems.join(' ')).not.toContain(FULL_CLOSING_QUESTION);
    expect(planItems).toHaveLength(2);
    const openq = wrapper.find('#sec-open-question');
    expect(openq.exists()).toBe(true);
    expect(openq.text()).toContain(FULL_CLOSING_QUESTION);
    expect(openq.text()).not.toContain('待验证');
    // 后端/审计事实保留：传入的 wrapup.summary.actionPlan 原文没被改
    expect(reconciledWrapup().summary.actionPlan?.[0]).toBe(`待验证：${FULL_CLOSING_QUESTION}`);
  });

  it('旧数据的「待验证：」条目不再留在 actionPlan，改由未答末问段承接', () => {
    const wrapup = reconciledWrapup();
    wrapup.summary.actionPlan = [
      '待验证：P(A|B) 和 P(B|A) 为什么不是同一个数？',
      '**待验证：** 这节课最让你意外的是哪一步？',
      '下节课先自己推导一次贝叶斯公式。',
    ];
    const wrapper = mount(CompletionCard, {
      props: { topic: 'x', masteredCount: 0, totalCount: 1, duration: '10 分钟', wrapup, knowledgePoints: [], advisory: null },
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' }, MarkdownRenderer: { props: ['content'], template: '<div class="md-stub">{{ content }}</div>' }, TeachingFigure: { template: '<div />' } } },
    });
    const planItems = wrapper.findAll('#sec-next .ordered-list li').map((li) => li.text());
    expect(planItems).toEqual(['下节课先自己推导一次贝叶斯公式。']);
    expect(planItems.join(' ')).not.toContain('待验证');
    const openq = wrapper.find('#sec-open-question');
    expect(openq.exists()).toBe(true);
    expect(openq.text()).toContain('P(A|B) 和 P(B|A) 为什么不是同一个数？');
    expect(openq.text()).not.toContain('待验证');
    expect(wrapper.findAll('#sec-open-question')).toHaveLength(1);
  });
});
