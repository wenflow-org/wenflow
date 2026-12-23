// @vitest-environment node
/**
 * 四读数口径单点（LearnerDetail 两处渲染点 + VirtualProfile 两处 + 学习端完课卡共用）。
 * 本用例锁三件事：
 *  ① 参考带只有一份（此前 LearnerDetail「0-10，越高越累」vs VirtualProfile「参考 4–7」两套并存）；
 *  ② 色调阈值各处一致（负荷类高=坏、低=好；LF ≥6 警戒；LSB 正=好）；
 *  ③ 出处文案说清「单次会话快照 ≠ 学习者级聚合」，并带上取样时刻。
 * 定义在 @/utils/learnerMetrics（纯定义，学习端组件也能引）；出处文案在 ../opsShared。
 */
import { describe, expect, it, vi } from 'vitest';
import { LEARNER_METRICS, LEARNER_METRIC_CODES, learnerMetric, longTermMetricLevelOf, toDisplayHundred, toneOfHundred } from '@/utils/learnerMetrics';
import { loadCaliber, panelScopeNote } from '../opsShared';

describe('四读数共享口径', () => {
  it('四键齐全、标签无别名分叉（LF 不再一处「学习疲劳」一处「疲劳度」）', () => {
    expect(LEARNER_METRICS.map((m) => m.key)).toEqual(['lss', 'ktl', 'lf', 'lsb']);
    expect(learnerMetric('lf').label).toBe('LF 学习疲劳');
    expect(learnerMetric('ktl').label).toBe('KTL 学习负荷');
    expect(LEARNER_METRIC_CODES).toBe('LSS · KTL · LF · LSB');
  });

  it('每项都有可见参考带与悬停长释（且长释含参考带语义）', () => {
    for (const m of LEARNER_METRICS) {
      expect(m.band.length).toBeGreaterThan(0);
      expect(m.bandTitle.length).toBeGreaterThan(m.band.length);
    }
    expect(learnerMetric('lss').band).toBe('0–10 · 参考 4–7');
    expect(learnerMetric('lf').band).toBe('警戒 ≥ 6');
  });

  it('负荷类阈值：≥7 坏 / ≤4 好 / 中间 warn / 缺值不判色', () => {
    const lss = learnerMetric('lss');
    expect(lss.toneOf(null)).toBe('');
    expect(lss.toneOf(undefined)).toBe('');
    expect(lss.toneOf(0)).toBe('');
    expect(lss.toneOf(2.7)).toBe('ok');
    expect(lss.toneOf(5.5)).toBe('warn');
    expect(lss.toneOf(7.8)).toBe('bad');
  });

  it('LF 以 ≥6 为警戒（比负荷档更早翻红）；LSB 正=好、≤−3 坏', () => {
    const { lf, lsb } = { lf: learnerMetric('lf'), lsb: learnerMetric('lsb') };
    expect(lf.toneOf(4.5)).toBe('warn'); // 负荷档下是 ok，LF 自己的规则保住 warn
    expect(lf.toneOf(6)).toBe('bad');
    expect(lsb.toneOf(5.9)).toBe('ok');
    expect(lsb.toneOf(0)).toBe('');
    expect(lsb.toneOf(-1.9)).toBe('warn');
    expect(lsb.toneOf(-4)).toBe('bad');
  });
});

describe('读数出处（口径透明化）', () => {
  /* 2026-10-19 文案优化：短标从术语「学习者级聚合 / 单次会话快照」改成人话
     「全部路径汇总 / 单次会话」＋「取样 时间」；长释去掉四码罗列与口语化收尾 */
  it('全部路径汇总：短标说清来源与取样时刻，长释点明另一页是单次会话', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
    const note = loadCaliber('aggregate', '2026-10-14T03:30:00Z');
    expect(note.label).toBe('全部路径汇总 · 取样 30 分钟前');
    expect(note.title).toContain('全部路径汇总');
    expect(note.title).toContain('不是某一次会话的读数');
    expect(note.title).toContain('取自单次会话');
    expect(note.title).toContain('数值本就不相等');
    vi.useRealTimers();
  });

  it('单次会话：短标说清来源与取样时刻，长释点明另一页是汇总值', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
    const note = loadCaliber('session-snapshot', '2026-10-14T01:00:00Z');
    expect(note.label).toBe('单次会话 · 取样 3 小时前');
    expect(note.title).toContain('按全部路径汇总');
    expect(note.title).toContain('数值本就不相等');
    vi.useRealTimers();
  });

  it('无取样时刻时不硬造（短标退回纯来源，长释不出时间行）', () => {
    const note = loadCaliber('aggregate', null);
    expect(note.label).toBe('全部路径汇总');
    expect(note.title).not.toContain('取样时刻');
  });
});

describe('面板作用域标注（只出短标，不挂解释句）', () => {
  it('当前路径：只给短标', () => {
    const note = panelScopeNote('current-path', { pathTitle: '幼儿园指南五大领域归位速通' });
    expect(note.label).toBe('当前路径');
    expect(note.title).toBe('');
  });

  it('跨全部路径：只给短标', () => {
    const note = panelScopeNote('all-paths');
    expect(note.label).toBe('跨全部路径');
    expect(note.title).toBe('');
  });

  it('跨全部故事：与路径轴分开命名，不串用', () => {
    const note = panelScopeNote('all-stories');
    expect(note.label).toBe('跨全部故事');
    expect(note.label).not.toContain('路径');
    expect(note.title).toBe('');
  });

  it('所选路径：标签带路径名并截断，不另挂解释', () => {
    const note = panelScopeNote('path', { pathTitle: '产业园选址题材料提点与分类作答' });
    expect(note.label).toBe('路径 产业园选址题材料提点与分…');
    expect(note.title).toBe('');
  });

  it('所选路径：名字很短不截断，无名字时不留空标签', () => {
    expect(panelScopeNote('path', { pathTitle: '线代' }).label).toBe('路径 线代');
    expect(panelScopeNote('path', { pathTitle: '' }).label).toBe('路径 —');
  });

  it('五种作用域标签互不相同（同屏并排时可直接分辨）', () => {
    const labels = (['current-path', 'path', 'all-paths', 'all-stories', 'single-conversation'] as const).map(
      (s) => panelScopeNote(s, { pathTitle: '某路径' }).label
    );
    expect(new Set(labels).size).toBe(labels.length);
  });
});

/* 2026-11-01 外部评审 P0：同一页两个刻度（快照 0–10 / 曲线 0–100）导致同屏读数差 10 倍。
   换算与 0–100 判色单点在 utils/learnerMetrics.ts，这里钉住边界与阈值。 */
describe('刻度换算 toDisplayHundred / toneOfHundred（0–10 → 0–100）', () => {
  it('×10 并夹在 0–100；缺值与非有限值原样透传为 null', () => {
    expect(toDisplayHundred(1.1)).toBeCloseTo(11)
    expect(toDisplayHundred(0)).toBe(0)
    expect(toDisplayHundred(12.3)).toBe(100)   // 越界夹顶
    expect(toDisplayHundred(-3)).toBe(0)
    expect(toDisplayHundred(null)).toBeNull()
    expect(toDisplayHundred(undefined)).toBeNull()
    expect(toDisplayHundred(Number.NaN)).toBeNull()
  })

  it('0–100 判色阈值与 0–10 口径同比例（好 ≤40、坏 ≥70；LF 警戒 60）', () => {
    expect(toneOfHundred('lss', 0)).toBe('')
    expect(toneOfHundred('lss', 30)).toBe('ok')
    expect(toneOfHundred('lss', 50)).toBe('warn')
    expect(toneOfHundred('lss', 80)).toBe('bad')
    expect(toneOfHundred('lf', 12.3)).toBe('ok')     // 曲线实测值：远低于警戒线
    expect(toneOfHundred('lf', 60)).toBe('bad')
    expect(toneOfHundred('lsb', 15)).toBe('ok')
    // 2026-11-29：LSB 语义是「正=状态好」，+6.9 不再落在 10 以下的 warn 档
    expect(toneOfHundred('lsb', 6.9)).toBe('ok')
    expect(toneOfHundred('lsb', 0.5)).toBe('ok')
    expect(toneOfHundred('lsb', -7)).toBe('warn')
    expect(toneOfHundred('lsb', -35)).toBe('bad')
  })
})

describe('R19：同值 58 的负荷 / 疲劳档位文案一致', () => {
  it('KTL 58 与 LF 58 都叫「适中」；≤40 才叫「较低」，>60 疲劳才警戒', () => {
    expect(longTermMetricLevelOf('ktl', 58).level).toBe('适中')
    const lf58 = longTermMetricLevelOf('lf', 58)
    expect(lf58.level).toBe('适中')
    expect(lf58.tone).toBe('normal')
    expect(longTermMetricLevelOf('lf', 40).level).toBe('较低')
    expect(longTermMetricLevelOf('lf', 61).level).toBe('偏高')
  })
})
