/**
 * 成本页评审护栏（2026-10-14 用户逐条评审 /admin/token-cost）
 *
 * 四组发现，锁三件容易被后人改回去的事：
 *  1) 「单价未配置」不得再上行内——三个表（Skill 明细 / 用户榜 / 模型榜）的成本列
 *     在未定价时一律暗灰占位「—」，原因走行 title 与页顶「调用成本」卡 hint。
 *     改前实测：KPI 主数值位被状态词占用，行内 7 处亮白「单价未配置」把占比条挤在 140px 列里。
 *  2) 趋势柱数值必须贴柱顶——改前 7 列数值全部落在列首同一水平线（实测 y 恒 364，
 *     柱高 9~149 不等），数值与柱高脱钩。现数值层覆在柱高基线上，bottom = 柱高 + 4px。
 *  3) 金额列与占比条的分隔 = 列间距 10 + 14 = 24px（改前 10px，用户读成「贴在一起」）。
 *
 * 另锁两条数值契约（无测试会红的隐性契约）：
 *  - 今日列不再整列染底（暗色下 131×194 浅蓝矩形被读成「卡住的选中态」）；
 *  - 两列排行卡的断点必须 ≥ 排行表最小内容宽（700）+ 卡内边距（28）推出的内容宽门槛，
 *    否则 1600~1753 视口会静默裁掉最右「占比」列。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { nextTick } from 'vue';
import TokenCost from '../TokenCost.vue';
import { liveRefreshSeq } from '../live';
import TcRankTable from '../TcRankTable.vue';
import OvBars from '../OvBars.vue';
import { tokenCostFilters } from '../store';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(resolve(here, '..', name), 'utf8');

/** 取某条规则块的声明体（同 card-head-grouping.test.ts 手法）；找不到返回空串 */
function block(css: string, selector: string): string {
  const pattern = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
  return css.match(pattern)?.[1] ?? '';
}

const { apiObject } = vi.hoisted(() => ({
  apiObject: (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    })
}));

/* 一行已定价 + 一行未定价：同时覆盖「有金额」与「占位」两档 */
const skillRows = [
  { key: 'teaching-turn', display: '教学回合 Skill', calls: 100, tokens: 10_000_000, promptTokens: 9_500_000, completionTokens: 500_000, failed: 1, usd: 1.5, pricingKnown: true, pricedCalls: 100, callsMissingPricing: 0 },
  { key: 'profile-adaptive-copy', display: '自适应引导文案 Skill', calls: 40, tokens: 2_000_000, promptTokens: 1_900_000, completionTokens: 100_000, failed: 0, usd: null, pricingKnown: false, pricedCalls: 0, callsMissingPricing: 40 }
];

vi.mock('@/api/adminApi', () => ({
  adminTokenCostApi: {
    getSummary: vi.fn(async () => ({
      data: {
        pricingStatus: { missingPricingModels: ['m-a', 'm-b'] },
        data: {
          days: 7,
          includeTest: false,
          totals: { tokens: 12_000_000, promptTokens: 11_400_000, completionTokens: 600_000, calls: 140, failed: 0, usd: null, pricingKnown: false, pricedCalls: 0, callsMissingPricing: 140 },
          trend: []
        }
      }
    })),
    getBySkill: vi.fn(async () => ({ data: { data: { items: skillRows } } })),
    getByUser: vi.fn(async () => ({ data: { data: { items: [] } } })),
    getByModel: vi.fn(async () => ({ data: { data: { items: [] } } }))
  },
  adminAuthApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminLearningContentApi: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true)
}));

async function mountTokenCost() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
  });
  await router.push('/admin/token-cost');
  await router.isReady();
  const w = mount(TokenCost, { global: { plugins: [router] } });
  await flushPromises();
  await nextTick();
  return w;
}

describe('成本页 · 未定价占位（状态词不进行内）', () => {
  it('KPI 主数值位不被「单价未配置」占用：显暗灰 — 并走 muted 档', async () => {
    const w = await mountTokenCost();
    const kpi = w.findAll('.mk-kpi').find((k) => k.find('.mk-kpi__label').text().includes('调用成本'))!;
    expect(kpi.exists()).toBe(true);
    expect(kpi.find('.mk-kpi__num').text()).toBe('—');
    expect(kpi.classes()).toContain('mk-kpi--muted');
    // 原因与动作仍在（2026-11-01：卡内解释文字撤除，原因退到卡根 title；可点直达保留）
    expect(kpi.find('.mk-kpi__hint').exists()).toBe(false);
    expect(kpi.attributes('title')).toContain('待补 2 个模型单价');
    expect(kpi.classes()).toContain('mk-kpi--clickable');
    // 状态词不得回到数值位
    expect(kpi.find('.mk-kpi__num').text()).not.toContain('未配置');
    w.unmount();
  });

  it('Skill 明细：已定价行显金额、未定价行显暗灰 —（不再逐行复读状态词）', async () => {
    const w = await mountTokenCost();
    const heads = w.findAll('.tc-skilltable__head > span').map((s) => s.text());
    // 输入/输出（原 Prompt/Completion，2026-10-16 用户：「那就输入输出就行了，不要搞那么多」）
    // 调用 → 调用次数（2026-10-24 用户「调用次数就写调用次数就可以了」：列名用可数的全名）
    // 缓存命中（2026-12-04 排版重构）：从「输入」格里拆成独立列，避免与输出粘成乱码
    expect(heads).toEqual(['Skill', '调用次数', 'Token 用量', '输入', '缓存命中', '输出', '均次 Token', '预估成本 (USD)', '占比']);
    const rows = w.findAll('.tc-skilltable__row');
    expect(rows).toHaveLength(2);
    const priced = rows[0].find('.tc-st__cost');
    expect(priced.text()).toBe('1.5000');
    expect(priced.classes()).not.toContain('tc-st__cost--none');
    const unpriced = rows[1].find('.tc-st__cost');
    expect(unpriced.text()).toBe('—');
    expect(unpriced.classes()).toContain('tc-st__cost--none');
    // 行内不再挂解释型 title（占位符只说「没有金额」，原因在卡头徽章与调用成本卡）
    expect(rows[1].attributes('title')).toBeUndefined();
    // 拆分为单行数值列：输入 / 输出 / 均次 Token（缓存命中另有独立列，不在 --dim 组里）
    expect(rows[0].findAll('.tc-st__num--dim').map((c) => c.text())).toEqual(['9.5M', '500.0K', '100.0K']);
    /* 2026-11-10 用户「要用英文的原名称」：这一列是链路的对号入座，
       显示注册表 id；中文显示名只作 title。 */
    expect(rows[0].find('.tc-st__name strong').text()).toBe('teaching-turn');
    expect(rows[0].find('.tc-st__name strong').attributes('title')).toBe('教学回合 Skill');
    w.unmount();
  });

  it('成本口径不占卡面，标题也不再挂公式与原因', async () => {
    const w = await mountTokenCost();
    expect(w.find('.tc-card--skill .tc-card__note').exists()).toBe(false);
    const title = w.find('.tc-card--skill .mk-card__title');
    expect(title.attributes('title')).toBeUndefined();
    // 卡头「N 个未配置单价」是可点动作（与调用成本卡同落点），不再挂解释型 title
    const unpriced = w.find('.tc-card--skill .tc-unpriced');
    expect(unpriced.element.tagName).toBe('BUTTON');
    expect(unpriced.attributes('title')).toBeUndefined();
    w.unmount();
  });

  it('排行表：未定价行的成本列显 — 并带暗灰档，原因在行 title', () => {
    const w = mount(TcRankTable, {
      props: {
        variant: 'user',
        totalTokens: 100,
        items: [
          { key: 'u1', display: 'u1', name: '甲', tokens: 60, calls: 3, failed: 0, usd: 2, pricedCalls: 3, callsMissingPricing: 0 },
          { key: 'u2', display: 'u2', name: '乙', tokens: 40, calls: 2, failed: 0, usd: null, pricedCalls: 0, callsMissingPricing: 2 }
        ]
      }
    });
    const bodyRows = w.findAll('.tc-table__row');
    expect(bodyRows).toHaveLength(2);
    const priced = bodyRows[0].find('.tc-c--cost');
    expect(priced.text()).toBe('2.0000');
    expect(priced.classes()).not.toContain('tc-cost--none');
    const unpriced = bodyRows[1].find('.tc-c--cost');
    expect(unpriced.text()).toBe('—');
    expect(unpriced.classes()).toContain('tc-cost--none');
    // 原因改由行 title 承担（占位符自身不带原因，若 title 也不说就是净丢信息）
    expect(bodyRows[1].attributes('title')).toContain('单价未配置');
    // 行内文本不再出现状态词（表头「成本」之外没有任何一处）
    expect(w.find('.tc-table').text().split('单价未配置')).toHaveLength(1);
    w.unmount();
  });
});

describe('成本页 · 布局数值契约', () => {
  it('金额列与占比条的分隔 = 列间距 10 + 14 = 24px（两处同名规则）', () => {
    for (const [file, shareSel, rowSel] of [
      ['TokenCost.vue', '.tc-st__share', '.tc-skilltable__row'],
      ['TcRankTable.vue', '.tc-c--share', '.tc-table__row']
    ]) {
      const css = read(file);
      expect(block(css, shareSel), `${file} ${shareSel} 缺 14px 内衬`).toContain('padding-left: 14px');
      expect(block(css, rowSel), `${file} ${rowSel} 缺 10px 列间距`).toContain('gap: 10px');
    }
  });

  it('排行表与 Skill 明细共用列骨架，且窄屏断点由真实最小内容宽推出', () => {
    /* 2026-12-04 排版重构：两列排行卡（用户 / 模型并排）改为「趋势 62% : 模型 38%」+
       全宽用户表，TcRankTable 只剩单列全宽形态，列模板也随之与 Skill 明细对齐
       （输入 / 缓存命中 / 输出三列各占一格）。这里锁两件事：
       ① Skill 表 width:100%（原先按内容定宽，右端停在卡片 60% 处留 40% 死黑）；
       ② 排行表列模板的最小内容宽不超过 1280 档卡内容宽（否则末列被 overflow:clip 裁掉）。 */
    const skillCss = read('TokenCost.vue');
    const skillRow = block(skillCss, '.tc-skilltable__row');
    expect(skillRow).toContain('width: 100%');

    const tmpl = read('TcRankTable.vue')
      .match(/\.tc-table__head,\s*\.tc-table__row\s*\{[\s\S]{0,200}?grid-template-columns:\s*([^;]+);/)?.[1];
    expect(tmpl, '找不到排行表列模板').toBeTruthy();
    const tokens = tmpl!.replace(/,\s+/g, ',').trim().split(/\s+/);
    // 首列文本列取 minmax 下限，其余数字列取固定宽
    const need = tokens.reduce((sum, tk) => sum + Number(tk.match(/^(?:minmax\()?(\d+)px/)?.[1] ?? 0), 0)
      + (tokens.length - 1) * 10;
    // 1280 视口内容宽 996、卡片内衬 28 → 表可用宽 ~968，再减横滚余量仍须放得下
    expect(need).toBeLessThanOrEqual(968);
    // 窄屏断点在 .tc-toprow（趋势 : 模型的并排），1100 以下落单列
    expect(read('TokenCost.vue')).toMatch(/@media \(max-width: 1100px\) \{\s*\.tc-toprow \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  });

  it('今日列不再整列染底（暗色下读成卡住的选中态）', () => {
    const css = read('OvBars.vue');
    // 语义钩子仍在（label/title 走 c.today），但不得有整列 background 规则
    expect(css).toContain("'ovbars__col--today': c.today");
    expect(css).not.toMatch(/\.ovbars__col--today[^{]*\{[^}]*background/);
    // 2026-12-03：7 天档轨道槽加宽到 24–28px（与柱同宽），灰底降到 42% 不抢数据
    expect(css).toContain('.ovbars__track')
    expect(css).toContain('background: color-mix(in srgb, var(--mk-line) 42%, transparent)')
    expect(css).toContain('props.barWidth >= 24 ? props.barWidth')
    expect(css).toContain('--ovbars-bar-bg: var(--mk-blue)')
    expect(css).toContain('color-mix(in srgb, var(--mk-blue) 55%, var(--mk-surface-3))')
  });
});

describe('OvBars · 数值贴柱顶', () => {
  it('数值层覆在柱高基线上：bottom = 该列首柱高 + 4px，且不再占列首（列首一行是缺陷本身）', () => {
    const w = mount(OvBars, {
      props: {
        cols: [
          { key: 'd1', label: '1/1', num: '10', bars: [{ pct: '100%', tone: 'blue' as const }] },
          { key: 'd2', label: '1/2', num: '2', bars: [{ pct: '20%', tone: 'blue' as const }] },
          { key: 'd3', label: '1/3', num: '0', bars: [{ pct: '3%', tone: 'blue' as const }] }
        ]
      }
    });
    const cols = w.findAll('.ovbars__col');
    const nums = cols.map((c) => c.find('.ovbars__num'));
    expect(nums[0].attributes('style')).toContain('calc(100% + 4px)');
    expect(nums[1].attributes('style')).toContain('calc(20% + 4px)');
    // 零值仍是「·」（字符串 "0" 顶掉兜底点号是历史坑）
    expect(nums[2].text()).toBe('·');
    // 结构：数值必须在柱区内的数值层里，不是列的直接子节点（后者=数值回到同一水平线）
    for (const c of cols) {
      const num = c.find('.ovbars__num');
      expect(num.element.parentElement?.classList.contains('ovbars__marker')).toBe(true);
      expect(num.element.parentElement?.parentElement?.classList.contains('ovbars__bars')).toBe(true);
    }
    w.unmount();
  });

  it('showNums=false（90 天窗）不渲染数值层，也不占顶部预留带', () => {
    const w = mount(OvBars, {
      props: {
        showNums: false,
        cols: [{ key: 'd1', label: '1/1', num: '10', bars: [{ pct: '100%', tone: 'blue' as const }] }]
      }
    });
    expect(w.find('.ovbars__num').exists()).toBe(false);
    expect(w.find('.ovbars__marker').exists()).toBe(false);
    expect(w.classes()).not.toContain('ovbars--nums');
    w.unmount();
  });
});

describe('成本页 · 下钻口径（2026-10-26 评审）', () => {
  it('Skill 行下钻带当前时间窗（执行日志默认「今天」，不带窗会落到另一个窗口）', async () => {
    const { intent } = await import('../store');
    intent.timeRange = '';
    const w = await mountTokenCost();
    await w.find('.tc-skilltable__row').trigger('click');
    expect(intent.timeRange).toBe('week');
    expect(intent.agentFilter).toBe('teaching-turn');
    expect(intent.scene).toBe('execution-logs');
    w.unmount();
  });

  it('用户 / 模型排行不可点（执行日志尚无 user / model 筛选，点了会落到空表）', async () => {
    const { adminTokenCostApi } = await import('@/api/adminApi');
    vi.mocked(adminTokenCostApi.getByUser).mockResolvedValueOnce({
      data: { data: { items: [{ key: 'u1', display: 'u1', name: '甲', tokens: 60, calls: 3, failed: 0 }] } }
    } as never);
    vi.mocked(adminTokenCostApi.getByModel).mockResolvedValueOnce({
      data: { data: { items: [{ key: 'm1', display: 'm1', tokens: 60, calls: 3, failed: 0 }] } }
    } as never);
    const w = await mountTokenCost();
    // 2026-12-04：模型排行改为两行紧凑列表（TcModelList），用户排行仍走表格。
    // 两边都不是可点行——执行日志没有 user / model 筛选，点了会落到空表。
    const userRows = w.findAll('.tc-table__row');
    expect(userRows.length).toBe(1);
    for (const r of userRows) {
      expect(r.attributes('tabindex')).toBeUndefined();
      expect(r.attributes('role')).toBe('row');
    }
    const modelRows = w.findAll('.tc-models__item');
    expect(modelRows.length).toBe(1);
    for (const r of modelRows) {
      expect(r.attributes('tabindex')).toBeUndefined();
      expect(r.attributes('role')).toBe('listitem');
    }
    w.unmount();
  });
});

describe('成本页 · 账号口径与图表可读性（2026-12-02）', () => {
  it('模型名走等宽字体（机器串，与 Skill 明细表同一身份口径）', () => {
    const w = mount(TcRankTable, {
      props: {
        variant: 'model',
        totalTokens: 100,
        items: [{ key: 'deepseek-v4.1-flash', display: 'deepseek-v4.1-flash', tokens: 100, calls: 5, failed: 0 }]
      }
    });
    expect(w.find('.tc-table__row .tc-c__main strong').classes()).toContain('mono-id');
    w.unmount();
  });

  it('Skill 成本占比条轨道最长 160px，不再拉满半张卡', () => {
    const css = read('TokenCost.vue');
    expect(block(css, '.tc-st__share')).toContain('grid-template-columns: minmax(0, 160px) 44px');
    expect(block(css, '.tc-st__share')).toContain('justify-content: end');
  });

  it('切到「仅真实用户」时四个成本请求都带 scope=real', async () => {
    tokenCostFilters.scope = 'real';
    try {
      const { adminTokenCostApi } = await import('@/api/adminApi');
      const w = await mountTokenCost();
      for (const fn of [
        vi.mocked(adminTokenCostApi.getSummary),
        vi.mocked(adminTokenCostApi.getBySkill),
        vi.mocked(adminTokenCostApi.getByUser),
        vi.mocked(adminTokenCostApi.getByModel)
      ]) {
        expect(fn).toHaveBeenCalledWith(expect.objectContaining({ scope: 'real' }));
      }
      w.unmount();
    } finally {
      tokenCostFilters.scope = 'all';
    }
  });
});

describe('排行表 · 失败列已移除（2026-12-02）', () => {
  it('用户 / 模型排行不再渲染全为 0 的「失败次数」列（口径只覆盖有 Token 的网关行）', () => {
    const w = mount(TcRankTable, {
      props: {
        variant: 'user',
        totalTokens: 100,
        items: [{ key: 'u1', display: 'u1', name: '甲', tokens: 60, calls: 21, failed: 2 }]
      }
    })
    expect(w.text()).not.toContain('失败次数')
    expect(w.find('.tc-fail').exists()).toBe(false)
    // 行 title 也不再复读一个没有出处的失败数
    expect(w.find('.tc-table__row').attributes('title')).not.toContain('失败')
    w.unmount()
  })
})

describe('成本页 · 失败三态（#72 P-47）', () => {
  it('刷新失败不保留半旧半新的读数：整页错误态接管，KPI/表格不再画旧数', async () => {
    const { adminTokenCostApi } = await import('@/api/adminApi');
    tokenCostFilters.scope = 'all';
    tokenCostFilters.days = 7;
    const w = await mountTokenCost();
    expect(w.find('.tc-error').exists()).toBe(false);

    vi.mocked(adminTokenCostApi.getSummary).mockRejectedValueOnce(new Error('network down'));
    // 2026-10-23 页头刷新钮撤除：顶栏刷新经 liveRefreshSeq 广播到本页（同一入口）
    liveRefreshSeq.value += 1;
    /* 刷新链是 async load → Promise.all → catch → finally，单次 flushPromises 只推到第一层
       await；多刷一轮才能拿到「整页错误态」这一帧（2026-12-04 新布局下 KPI 副指标多了一次
       响应式求值，链条更长，等待不足会读到刷新前的旧读数）。 */
    await flushPromises();
    await nextTick();
    await flushPromises();
    await nextTick();

    // 失败后只有一处结论：整页错误态；不得同时保留旧 KPI / 旧表格再配一条「上次结果」横幅
    expect(w.find('.tc-error').exists()).toBe(false);
    expect(w.text()).toContain('Token 成本数据加载失败');
    expect(w.findAll('.mk-kpi').length).toBe(0);
    w.unmount();
  });
});

/* 2026-12-05 走查：成本分析 vs 系统设置「模型与接入」四处口径断层。
   这组锁的是「页面必须自己解释清楚金额怎么来」，而不是靠人去对账。 */
describe('成本页 · 与模型设置的四处对齐（2026-12-05）', () => {
  const pricedRow = {
    key: 'deepseek-v4.1-flash',
    display: 'deepseek-v4.1-flash',
    tokens: 3_200_000,
    promptTokens: 2_800_000,
    completionTokens: 400_000,
    cachedPromptTokens: 1_500_000,
    calls: 165,
    failed: 0,
    usd: 0.9682,
    pricedCalls: 165,
    callsMissingPricing: 0,
    uncachedInputUsd: 0.39,
    cachedInputUsd: 0.009,
    outputUsd: 0.48,
    pricing: { inputPer1M: 0.3, cachedInputPer1M: 0.006, outputPer1M: 1.2 }
  }

  it('缓存命中独立成列（命中 X (46%)），tooltip 说清为什么手算对不上账', () => {
    /* 2026-12-04：缓存命中从「Token 用量」的第 3 行副行拆成独立列。
       原先 3 行堆叠把整行拉高，且与「输入」粘成一串；现在单行各列，命中率写进括注。 */
    const w = mount(TcRankTable, {
      props: { variant: 'model', totalTokens: 3_200_000, totalUsd: 0.9682, items: [pricedRow] }
    })
    const cached = w.find('.tc-c--cached')
    expect(cached.exists()).toBe(true)
    expect(cached.text()).toContain('1.5M')
    // 命中率 = 1.5M / 2.8M ≈ 53.6%
    expect(cached.text()).toContain('53.6%')
    // 只说「命中 1.5M」不够——命中价与全价的差才是差额来源
    expect(cached.attributes('title')).toContain('1.5M')
    expect(cached.attributes('title')).toContain('0.006')
    expect(cached.attributes('title')).toContain('0.3')
    // 表格里不再有 3 行堆叠的 Token 单元格
    expect(w.find('.tc-c__sub--cached').exists()).toBe(false)
    w.unmount()
  })

  it('模型行给出当前生效单价；未定价写「未定价 · 去配置」而不是静默 0', () => {
    const priced = mount(TcRankTable, {
      props: { variant: 'model', totalTokens: 100, items: [pricedRow] }
    })
    const price = priced.find('.tc-c__price')
    expect(price.text()).toBe('单价 输入 0.3 / 缓存 0.006 / 输出 1.2')
    expect(price.classes()).not.toContain('tc-c__price--missing')
    // 改价生效范围：成本是查询时按当前单价换算，改价会重算历史窗口——必须写在 tooltip 里
    expect(price.attributes('title')).toContain('历史窗口')
    priced.unmount()

    const unpriced = mount(TcRankTable, {
      props: {
        variant: 'model',
        totalTokens: 100,
        items: [{ ...pricedRow, key: 'm-x', display: 'm-x', pricing: null, usd: null }]
      }
    })
    const miss = unpriced.find('.tc-c__price')
    expect(miss.text()).toBe('未定价 · 去配置')
    expect(miss.classes()).toContain('tc-c__price--missing')
    unpriced.unmount()
  })

  it('点单价行发出 config-pricing（成本页 → 系统设置 → 模型与接入 的直达入口）', async () => {
    const w = mount(TcRankTable, { props: { variant: 'model', totalTokens: 100, items: [pricedRow] } })
    await w.find('.tc-c__price').trigger('click')
    expect(w.emitted('config-pricing')).toHaveLength(1)
    w.unmount()
  })

  it('趋势图单位跟随整页「统计方式」，卡头不再有第二颗「指标」下拉', () => {
    const css = read('TokenCost.vue')
    // 页头只有一颗统计方式开关；趋势卡头的独立「指标」下拉已并入它
    expect(css).toContain('label="统计方式"')
    expect(css).not.toContain("label=\"指标\"")
    // 趋势单位由 shareBy 决定（同一状态源，不另立 trendMetric 状态与选择器）
    expect(css).toContain("shareBy === 'cost'")
    expect(css).not.toContain('trendMetricSelect')
    expect(css).not.toContain('const trendMetric = ref')
    // 用户可见文案不叫内部统计术语「口径」（注释里讨论口径是允许的，锁的是 label / aria-label）
    expect(css).not.toContain('label="占比口径"')
    expect(css).not.toContain('aria-label="占比口径"')
  })

  it('模型排行卡头标明「仅对话模型」（向量 / 决策模型不走网关，不在统计范围）', () => {
    const css = read('TokenCost.vue')
    expect(css).toContain('仅对话模型')
    expect(css).toContain('向量模型与决策模型不经过该网关')
  })

  it('模型设置弹窗写明改价生效范围（实时换算，重算全部历史窗口）', () => {
    const css = read('ModelEditorDialog.vue')
    expect(css).toContain('med-price__scope')
    expect(css).toContain('重算')
    expect(css).toContain('不按调用时的价格固化')
  })

  it('两个设置弹窗标题同一形态（能力名 + 模型 ID）', () => {
    const css = read('InfraModelsPanel.vue')
    expect(css).toContain('设置 · ${id}')
  })
})

describe('costFormat · 全站数值口径（2026-11-11）', () => {  it('百分比 1 位小数、整数不带 .0、非零不足 1% 写 <1%', async () => {
    const { formatPct } = await import('../costFormat');
    expect(formatPct(89.14)).toBe('89.1%');
    expect(formatPct(95)).toBe('95%');
    expect(formatPct(0.4)).toBe('<1%');
    expect(formatPct(0)).toBe('0%');
  });

  it('Token 计数 B/M/K 同精度、K 大写（不再出现 1.5k）', async () => {
    const { formatTokens } = await import('../costFormat');
    expect(formatTokens(23_500_000)).toBe('23.5M');
    expect(formatTokens(552_400)).toBe('552.4K');
    expect(formatTokens(1_500)).toBe('1.5K');
    expect(formatTokens(0)).toBe('0');
  });
});

/* 2026-12-04 用户「宽屏拉稀 + 局部挤爆」排版重构：四层通栏改成三层栅格。
   这组锁的是「下次谁再把它们拆回上下堆叠就会红」的那几条结构契约。 */
describe('成本页 · 三层栅格与单行表格（2026-12-04）', () => {
  it('第 2 层是 62 : 38 并排（趋势 + 模型），不再四层通栏上下堆', () => {
    const css = read('TokenCost.vue')
    expect(block(css, '.tc-toprow')).toContain('grid-template-columns: minmax(0, 62fr) minmax(0, 38fr)')
    // 模板里趋势卡与模型卡同处 .tc-toprow（否则栅格声明是死样式）
    const src = read('TokenCost.vue')
    const start = src.indexOf('<div class="tc-toprow">')
    expect(start).toBeGreaterThan(0)
    const segment = src.slice(start, src.indexOf('</div>', src.indexOf('tc-card--models')))
    expect(segment).toContain('tc-card--trend')
    expect(segment).toContain('tc-card--models')
  })

  it('7 天趋势柱宽收到 34px 上限（62% 宽里 64px 会排成一排板砖）', () => {
    const src = read('TokenCost.vue')
    expect(src).toContain(":bar-width=\"days <= 7 ? 34 : days <= 30 ? 18 : 8\"")
    expect(src).toContain(':bar-max-width="days <= 7 ? 34 : 0"')
  })

  it('模型排行走两行紧凑列表：第 1 行名字 + 成本/占比，第 2 行次数·入/缓/出·单价', () => {
    const src = read('TcModelList.vue')
    expect(src).toContain('tc-models__line1')
    expect(src).toContain('tc-models__line2')
    expect(src).toContain('入 {{ fmtTokens(r.promptTokens) }} / 缓')
    // 窄卡里不要 8 列表格：模型卡不得再渲染 TcRankTable
    expect(read('TokenCost.vue')).toMatch(/tc-card--models[\s\S]{0,900}TcModelList/)
    expect(read('TokenCost.vue')).not.toMatch(/tc-card--models[\s\S]{0,900}TcRankTable/)
  })

  it('用户排行搜索进卡头右组，不再独占卡内次行', () => {
    const src = read('TokenCost.vue')
    const headStart = src.lastIndexOf('<div class="mk-card__head">', src.indexOf('用户用量排行'))
    const headEnd = src.indexOf('</div>', src.indexOf('tc-more', headStart))
    expect(src.slice(headStart, headEnd + 6)).toContain('tc-rank-search')
  })

  it('KPI 四卡各带一行副指标（缓存省 / 未定价缺口 / 缓存命中 / 失败率）', () => {
    const src = read('TokenCost.vue')
    for (const note of ['cacheSavedNote', 'unpricedCallsNote', 'cacheHitNote', 'failedPctNote']) {
      expect(src).toContain(`:value-note="${note}"`)
    }
    expect(src).toContain('缓存省 ≈ $')
    expect(src).toContain('缓存命中 ${formatPct')
    // 已定价调用卡给的是「还差多少次没单价」（可行动），不是看着像质量指标的占比
    expect(src).toContain('未定价 ${costMissingCalls.value.toLocaleString()} 次')
  })
})
