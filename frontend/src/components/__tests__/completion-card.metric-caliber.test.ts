/**
 * 完课卡「长期状态四维」的 KTL 口径（2026-10-14 用户令「统一一下」）。
 *
 * 背景：同一个数在两处结论相反——学习端把长期 `stateUpdate.ktl` 叫「KTL 知识掌握」并判**高=好（绿）**，
 * 管理端按后端定义（Knowledge Training Load 学习负荷）判**高=坏（红）**。
 * 后端语义：长期 ktl = 学习负荷（高=负荷重）；而**会话级** `evaluation.sessionKtl`
 * = 本节知识获得质量（high=好），两者同名不同义——本用例同时锁住"会话级不跟着翻"。
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import CompletionCard from '../CompletionCard.vue';
import type { WrapupArtifact } from '@/api/aiTeaching';

function wrapup(over: Partial<WrapupArtifact> = {}): WrapupArtifact {
  return {
    status: 'complete',
    sources: { summary: 'model', evaluation: 'model' },
    summary: { topicSummary: 't', knowledgeSummary: 'k', practiceAdvice: 'p', learningEvaluation: 'e' },
    evaluation: {
      lss: 7, ktl: 8, lf: 2, lsb: 5, messageCount: 10, avgUnderstanding: 0.8, duration: 900,
      sessionKtl: 8, sessionLss: 7, sessionLf: 2,
    },
    progress: { newlyMastered: [], movedToReview: [], stillLearning: [], unchangedMastered: [] },
    evidence: { turnCount: 10, avgUnderstanding: 0.8, avgEngagement: 0.7, dominantCognitiveLevel: null, lastCognitiveLevel: null, topConfusionPoints: [], emotionalSignals: { positive: 0, neutral: 0, frustrated: 0, confused: 0 }, completionCandidateSeen: true },
    stateUpdate: { ktl: 7.8, lsb: 5.9, lf: 1.9, lss: 2.7 },
    ...over,
  } as WrapupArtifact;
}

function mountCard(w: WrapupArtifact = wrapup()) {
  return mount(CompletionCard, {
    props: { topic: '测试主题', totalCount: 3, masteredCount: 2, duration: '25 分钟', wrapup: w, advisory: null },
    global: {
      stubs: {
        'el-icon': true,
        'el-button': { template: '<button><slot /></button>' },
        RouterLink: { template: '<a><slot /></a>' },
        MarkdownRenderer: { template: '<div><slot /></div>' },
        CircleCheckFilled: true, MagicStick: true, Opportunity: true, DataAnalysis: true,
      },
    },
  });
}

/** 取某张指标卡的 { label, level, tone, desc }（tone 从 .metric-card--<tone> 类名读，是渲染结果不是内部值） */
function card(w: ReturnType<typeof mountCard>, key: string) {
  const blocks = w.findAll('.metric-card');
  for (const b of blocks) {
    const label = b.find('.metric-label').text();
    if (label.startsWith(key)) {
      return {
        label,
        value: b.find('.metric-number').text(),
        level: b.find('.metric-badge').text(),
        tone: Array.from(b.classes()).find((c) => c.startsWith('metric-card--'))?.replace('metric-card--', '') || '',
        /* 名词解释 2026-11-06 从「框内常驻一行」收进标题旁 ⓘ 的浮层（.metric-help__body） */
        desc: b.find('.metric-help__body').text(),
      };
    }
  }
  return null;
}

describe('长期状态四维：KTL = 学习负荷（高=坏）', () => {
  it('标签是「KTL 学习负荷」而非「知识掌握」，且高值不给 good', () => {
    const w = mountCard();
    const ktl = card(w, 'KTL');
    expect(ktl, '长期四维应含 KTL 卡').toBeTruthy();
    expect(ktl!.label).toBe('KTL 学习负荷');
    expect(ktl!.desc).toContain('学习负荷');
    // 7.8 属高负荷：必须不是 good（原先 getSimpleLevel 会判 高/good）
    expect(ktl!.tone).not.toBe('good');
    expect(ktl!.tone).toBe('warn');
  });

  it('低负荷 KTL 归一为 good（与 LSS/LF 同向）', () => {
    const w = mountCard(wrapup({ stateUpdate: { ktl: 2, lsb: 5.9, lf: 1.9, lss: 2.7 } as never }));
    const ktl = card(w, 'KTL')!;
    expect(ktl.tone).toBe('good');
    // 2026-12-07 单点化：与学习状态页 toneOf 同源，≤40 的文案是「较低」（此前完课卡自写「低」）
    expect(ktl.level).toBe('较低');
  });

  it('会话级 KTL（本节知识获得质量）保持高=好，不跟着长期口径一起翻', () => {
    const w = mountCard();
    const sess = card(w, '本节掌握增量');
    expect(sess, '应含会话级 KTL 卡').toBeTruthy();
    expect(sess!.tone).toBe('good');
    expect(sess!.level).toBe('高');
  });

  it('PMC 溢出值封顶 100：不再出现 129.5，和学习状态页同一个读数', () => {
    const w = mountCard(wrapup({
      stateUpdate: { ktl: 12.95, lsb: 0, lf: 12.95, lss: 2.5, mature: true } as never,
    }));
    expect(card(w, 'KTL')!.value).toBe('100.0');
    expect(card(w, '学习疲劳')!.value).toBe('100.0');
    expect(card(w, '整体状态')!.value).toBe('0.0');
    // 绝对疲劳 100 先于比值：状态页同屏也是「疲劳过高」
    expect(card(w, '整体状态')!.level).toBe('疲劳过高');
  });

  it('长期四维展示统一到 0-100 刻度（与学习状态页一致），冷启动 LSB 显「积累中」', () => {
    const w = mountCard(wrapup({
      stateUpdate: { ktl: 0.12, lsb: -0.6, lf: 0.72, lss: 2.4, mature: false } as never,
    }));

    expect(card(w, 'KTL')!.value).toBe('1.2');
    expect(card(w, '学习疲劳')!.value).toBe('7.2');
    expect(card(w, '学习压力')!.value).toBe('24.0');
    expect(card(w, '整体状态')!.value).toBe('-6.0');
    expect(card(w, '整体状态')!.level).toBe('积累中');
  });

  /**
   * 2026-12-01 全链走查 P0-5：历史/异常数据里的 `{ tier }` 对象、null、非数字字符串，
   * 旧实现会 `Number(...)` 成 NaN 并原样渲染。现在只认有限数字，其余给 —，
   * 且不能把缺失值偷偷显示成 0.0。
   */
  it('非法或缺失指标显示 —，页面不出现字面量 NaN', () => {
    const w = mountCard(wrapup({
      evaluation: {
        sessionKtl: { tier: 'high', evidence: '课堂表现稳定' },
        sessionLss: null,
        sessionLf: '未采集',
      } as never,
      stateUpdate: { ktl: undefined, lsb: null, lf: { tier: 'mid' }, lss: 'x' } as never,
    }));

    for (const label of ['本节掌握增量', '本节学习压力', '本节疲劳累积', 'KTL', '整体状态']) {
      const item = card(w, label);
      expect(item, `应含 ${label} 卡`).toBeTruthy();
      expect(item!.value, `${label} 的非法值应显示 —`).toBe('—');
      expect(item!.level).toBe('—');
    }
    expect(w.text()).not.toContain('NaN');
  });

  it('R19：会话级 LSS/LF 也展示 0–100 刻度，与长期压力同尺度（按档位区间，不印中点小数）', () => {
    const w = mountCard(wrapup({
      evaluation: {
        ...wrapup().evaluation,
        sessionLss: 2.5, sessionLf: 2.5,
      } as never,
    }));
    expect(card(w, '本节学习压力')!.value).toBe('10–40');
    expect(card(w, '本节疲劳累积')!.value).toBe('10–40');
    expect(w.text()).not.toContain('25.0');
    // 低档在「学习压力」与「本节学习压力」上档位一致
    expect(card(w, '本节学习压力')!.level).toBe('适中');
  });

  it('2026-12-24：会话三指标展示档位区间（后端落库的 2.5/6/9 是区间中点，不是精确分数）——三档各有区间，不再出现恒定的 9.0/25.0/90.0', () => {
    const tiers = [
      { ktl: 9, lss: 9, lf: 9, k: '8–10', s: '80–100', f: '80–100' },
      { ktl: 6, lss: 6, lf: 6, k: '5–7', s: '50–70', f: '50–70' },
      { ktl: 2.5, lss: 2.5, lf: 2.5, k: '1–4', s: '10–40', f: '10–40' },
    ];
    for (const t of tiers) {
      const w = mountCard(wrapup({
        evaluation: { ...wrapup().evaluation, sessionKtl: t.ktl, sessionLss: t.lss, sessionLf: t.lf } as never,
      }));
      expect(card(w, '本节掌握增量')!.value).toBe(t.k);
      expect(card(w, '本节学习压力')!.value).toBe(t.s);
      expect(card(w, '本节疲劳累积')!.value).toBe(t.f);
    }
    // 6 节都判 high 时页面不再出现 6 个相同的「9.0」伪精确读数；档位标签保留，读数变为区间
    const allHigh = mountCard(wrapup({ evaluation: { ...wrapup().evaluation, sessionKtl: 9, sessionLss: 2.5, sessionLf: 2.5 } as never }));
    expect(card(allHigh, '本节掌握增量')!.value).toBe('8–10');
    expect(card(allHigh, '本节掌握增量')!.level).toBe('高');
    expect(card(allHigh, '本节掌握增量')!.tone).toBe('good');
    expect(card(allHigh, '本节学习压力')!.value).toBe('10–40');
  });
});
