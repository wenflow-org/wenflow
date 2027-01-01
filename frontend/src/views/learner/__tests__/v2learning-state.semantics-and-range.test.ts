/**
 * 学习状态页 2026-11-11 语义/窗口回归：
 *  ① 四项指标只报分档时，读者仍要自己翻译成「今天该学还是该休息」——页面必须给一句结论；
 *  ② 整体状态在数据积累期不再用「积累中」掩盖参考值（-100），改说「暂不定档」；
 *  ③ 阈值图例按区间写清 20/40 是边界，而不是两个独立档位；
 *  ④ 趋势窗口写进 ?days=，刷新/返回后不丢，且会按 URL 重拉。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import V2LearningState from '../V2LearningState.vue';

const getMock = vi.hoisted(() => vi.fn());
const replaceSpy = vi.hoisted(() => vi.fn());
const routeState = vi.hoisted(() => ({ query: { days: '30' } as Record<string, string> }));

vi.mock('@/utils/api', () => ({
  default: { get: getMock, post: vi.fn() }
}));

vi.mock('@/api/metrics', () => ({
  metricsAPI: {
    getCurrentState: vi.fn(async () => ({ lss: 22.5, ktl: 22.93, lf: 100, lsb: -100, mature: false }))
  }
}));

vi.mock('@/api/learning', () => ({
  learningAPI: { getPaths: vi.fn(async () => []) }
}));

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ replace: replaceSpy, push: vi.fn() }),
  RouterLink: { template: '<a><slot /></a>' }
}));

vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));
vi.mock('@/components/AiContentNote.vue', () => ({ default: { template: '<p class="stub-ai-note" />' } }));

function trends(days = 7) {
  const out: Array<Record<string, unknown>> = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    out.push({
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      ktl: 22.93,
      lf: i === 0 ? 100 : 10,
      lsb: i === 0 ? -100 : 12,
      mature: false
    });
  }
  return out;
}

function mockApi(opts: { sparseTrend?: boolean } = {}) {
  getMock.mockImplementation((url: string) => {
    const u = String(url);
    if (u.includes('/users/me/sessions')) {
      const today = new Date();
      const data: Array<{ startTime: string; durationMinutes: number }> = [{ startTime: today.toISOString(), durationMinutes: 64 }];
      if (opts.sparseTrend) {
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        data.push({ startTime: yesterday.toISOString(), durationMinutes: 46 });
      }
      return Promise.resolve({ success: true, data });
    }
    if (u.includes('/learning/concept-graph')) {
      return Promise.resolve({ success: true, data: { nodes: [{ stability: 'learning', masteryScore: 0.2 }] } });
    }
    if (u.includes('/state/trends')) {
      const list = trends();
      const data = opts.sparseTrend
        ? list.map((t, i) => (i === list.length - 1 ? t : { ...t, ktl: null, lf: null, lsb: null }))
        : list;
      return Promise.resolve({ success: true, data: { trends: data, range: 'recent' } });
    }
    if (u.includes('/state/warnings')) return Promise.resolve({ success: true, data: { warnings: [] } });
    if (u.includes('/ai-teaching/review/due')) return Promise.resolve({ success: true, data: { items: [] } });
    if (u.includes('/ai-teaching/review/plan')) return Promise.resolve({ success: true, data: { items: [] } });
    if (u.includes('/adaptive-guidance/copy')) return Promise.resolve({ success: true, data: { copy: null, decisions: [] } });
    return Promise.resolve({ success: true, data: {} });
  });
}

function trendCalls() {
  return getMock.mock.calls
    .filter(([url]) => String(url).includes('/state/trends'))
    .map(([, opts]) => (opts as { params?: { days?: number } } | undefined)?.params?.days);
}

describe('学习状态：读者能回答「今天该学还是该休息」', () => {
  beforeEach(() => {
    getMock.mockReset();
    replaceSpy.mockReset();
    routeState.query = { days: '30' };
    mockApi();
  });

  it('疲劳 100 过高时给休息/轻量结论，整体状态说明不再写「积累中」', async () => {
    const w = mount(V2LearningState, { global: { stubs: { 'router-link': true } } });
    await flushPromises();

    const text = w.text();
    expect(text).not.toContain('今天怎么安排');
    expect(text).toContain('优先休息');
    const lsb = w.findAll('.vitals__item').find((n) => n.text().includes('整体状态'));
    expect(lsb?.text()).toContain('暂不定档');
    expect(lsb?.text()).not.toContain('积累中');
    w.unmount();
  });

  it('低负荷阶段不再误报「需要休息」：负荷 26 / 疲劳 7.7 判精力充沛', async () => {
    const { metricsAPI } = await import('@/api/metrics');
    (metricsAPI.getCurrentState as unknown as { mockResolvedValueOnce: (v: unknown) => void })
      .mockResolvedValueOnce({ lss: 14.47, ktl: 26.06, lf: 7.68, lsb: 18.38, mature: true });
    const w = mount(V2LearningState, { global: { stubs: { 'router-link': true } } });
    await flushPromises();

    const text = w.text();
    expect(text).not.toContain('整体状态偏低');
    expect(text).toContain('整体状态精力充沛');
    const lsb = w.findAll('.vitals__item').find((n) => n.text().includes('整体状态'));
    expect(lsb?.text()).toContain('精力充沛');
    expect(lsb?.text()).not.toContain('需要休息');
    w.unmount();
  });

  it('分档说明收进 ⓘ，只讲三档人话；主画面不再铺固定分数线，也不直出疲劳÷负荷公式与阈值', async () => {
    const w = mount(V2LearningState, { global: { stubs: { 'router-link': true } } });
    await flushPromises();
    expect(w.find('.ff-legend').exists(), '图表上方的说明行又回来了').toBe(false);
    const help = w.find('.legend').text();
    expect(help).toContain('综合近期疲劳与长期负荷');
    expect(help).toContain('精力充沛');
    expect(help).toContain('最优训练区');
    expect(help).toContain('需要减量');
    expect(help).toContain('四项为最近一次状态读数');
    expect(help).not.toContain('<20 需要休息');
    // 2026-12-16 设计契约·人话化：阈值/公式/量纲不再直出
    expect(help).not.toMatch(/疲劳\s*[÷/]\s*负荷|≤0\.85|0\.85–1\.15|≥1\.15|−100|0–100/);
    // 读屏口径同样不读公式与阈值，只读三档人话
    const chart = w.find('.ff-chart');
    expect(chart.exists()).toBe(true);
    const aria = chart.attributes('aria-label') ?? '';
    expect(aria).toContain('精力充沛');
    expect(aria).not.toMatch(/疲劳\s*[÷/]\s*负荷|0\.85|1\.15/);
    w.unmount();
  });

  it('?days=30 进页即按 30 天拉趋势；切到 7 天后写回 URL 并按 7 天重拉', async () => {
    const w = mount(V2LearningState, { global: { stubs: { 'router-link': true } } });
    await flushPromises();
    expect(trendCalls()[0]).toBe(30);

    const seg = w.findAll('.seg__item');
    expect(seg.length).toBeGreaterThanOrEqual(2);
    await seg[0].trigger('click');
    await flushPromises();

    expect(replaceSpy).toHaveBeenCalled();
    expect(replaceSpy.mock.calls[0][0].query.days).toBe('7');
    expect(trendCalls().at(-1)).toBe(7);
    w.unmount();
  });

  it('短历史下 30 天不再铺满空轴：横轴按实际观测收紧（说明收进 ⓘ）', async () => {
    const w = mount(V2LearningState, { global: { stubs: { 'router-link': true } } });
    await flushPromises();

    const firstLabel = () => w.find('.ff-xaxis span').text();
    const dayLabel = (offset: number) => {
      const d = new Date();
      d.setDate(d.getDate() - offset);
      return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
    };

    // 2026-11-30 用户走查：trends() 只有 7 天数据时，30 天档不再把曲线挤到最右端；
    // 横轴贴最早观测；说明收进 ⓘ，卡面不再有一行解释文案。
    expect(firstLabel()).toBe(dayLabel(6));
    expect(w.find('.trend__range-note').exists(), '卡面不再常驻范围解释').toBe(false);
    expect(w.find('.band__help .legend__range-note').text()).toContain('近 30 天窗口');
    await w.findAll('.seg__item')[0].trigger('click');
    await flushPromises();
    expect(firstLabel()).toBe(dayLabel(6));
    expect(w.find('.band__help .legend__range-note').exists()).toBe(false);
    w.unmount();
  });

  it('只有 1 天状态读数：ⓘ 里说明为何没画折线，且触底点不贴 SVG 底边被裁', async () => {
    mockApi({ sparseTrend: true });
    const w = mount(V2LearningState, { global: { stubs: { 'router-link': true } } });
    await flushPromises();

    expect(w.find('.trend__sparse-note').exists(), '卡面不再常驻稀疏数据解释').toBe(false);
    expect(w.find('.trend__range-note').exists()).toBe(false);
    expect(w.find('.band__help .legend__sparse-note').text()).toContain('相邻 2 天');
    expect(w.find('.band__help .legend__range-note').text()).toContain('其中 1 天有状态读数');
    const lineDs = w.findAll('.ff-line').map((p) => p.attributes('d') ?? '');
    expect(lineDs).toHaveLength(3);
    expect(lineDs.every((d) => d && !d.includes('L')), '单日读数不造假折线').toBe(true);
    const lsb = w.find('.ff-pt--lsb');
    expect(lsb.exists()).toBe(true);
    const cy = Number(lsb.attributes('cy'));
    expect(cy, '读数 0 的点仍画在 SVG 里，不再贴底裁半颗').toBeLessThan(240);
    expect(cy).toBeGreaterThan(0);
    w.unmount();
  });
});
