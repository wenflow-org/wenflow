/**
 * 跨日「周期边界」回归（2026-10-07，2026-11-29 收口）：
 * 学习台只保留 7 天横条（整月热力已撤，归档归个人中心「学习历史」），
 * 所以这里锁定的是：7 天横条按本地日归桶后只含本周一~周日、跨月/跨年/闰日不错格、
 * 以及连续天数与当日聚合的口径。
 *
 * 与既有护栏同手法：日期一律用本地时间构造，实现里若混进 UTC 切日（toISOString），
 * 「跨周不计入上周」「凌晨算当天」两组会失败。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

const getMock = vi.hoisted(() => vi.fn());
const getStats = vi.hoisted(() => vi.fn());
const getPaths = vi.hoisted(() => vi.fn());
const getAdaptiveGuidance = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({ default: { get: getMock } }));
vi.mock('@/api/learning', () => ({
  learningAPI: {
    getStats,
    getPaths,
    getAdaptiveGuidance,
    retryPathEnrichment: vi.fn(),
    retryPathGeneration: vi.fn(),
  },
}));
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ user: null }) }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2Dashboard from '../V2Dashboard.vue';

/** 把「现在」钉在某天某点（本地）；必须在 mount 之前调用，todayStr 是挂载期算的 */
function freezeAt(y: number, m: number, d: number, h = 12, min = 0) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(y, m - 1, d, h, min, 0, 0));
}

/** 本地某天某点的 ISO 串（startTime 用绝对时刻，页面再转回本地日） */
function at(y: number, m: number, d: number, h = 12, min = 0): string {
  return new Date(y, m - 1, d, h, min, 0, 0).toISOString();
}
function session(id: string, startTime: string, durationMinutes: number) {
  return { id, taskId: `t-${id}`, taskTitle: `任务${id}`, status: 'completed', startTime, durationMinutes };
}

async function mountDash(sessions: unknown[]) {
  getStats.mockResolvedValue({});
  getPaths.mockResolvedValue([
    { id: 'lp1', title: '测试路径', status: 'active', generationLifecycle: { phase: 'ready' }, milestones: [] },
  ]);
  getAdaptiveGuidance.mockResolvedValue(null);
  getMock.mockImplementation((url: string) => {
    if (String(url).includes('/users/me/sessions')) {
      return Promise.resolve({ data: sessions, total: (sessions as unknown[]).length });
    }
    return Promise.resolve({ data: {} });
  });
  const w = mount(V2Dashboard, { global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } });
  await flushPromises();
  return w;
}

/** 周条 7 格的分钟文本（周一→周日） */
const weekCells = (w: Awaited<ReturnType<typeof mountDash>>) =>
  w.findAll('.cal__grid .cal__min').map((e) => e.text());

beforeEach(() => {
  setActivePinia(createPinia());
  getMock.mockReset();
  getStats.mockReset();
  getPaths.mockReset();
  getAdaptiveGuidance.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('跨周边界：本周条只含本周一~周日', () => {
  it('周一：上周日的学习不计入「本周」', async () => {
    freezeAt(2026, 10, 5, 12); // 周一
    const w = await mountDash([
      session('sun', at(2026, 10, 4, 20), 40), // 上周日
      session('mon', at(2026, 10, 5, 9), 25), // 本周一
    ]);
    const cells = weekCells(w);
    expect(cells).toHaveLength(7);
    expect(cells[0]).toBe('25分'); // 周一
    expect(cells[6]).toBe('—'); // 上周日不在本行
    expect(w.find('.cal__sum').exists()).toBe(false);
    // 本周合计 = 25（上周日的 40 不算进来）
    expect(w.text()).toContain('本周 25 分钟');
  });

  it('周日：本周从周一开始算满 7 天，下周的会话不混入', async () => {
    freezeAt(2026, 10, 11, 20); // 周日
    const w = await mountDash([
      session('mon', at(2026, 10, 5, 10), 30), // 本周一
      session('sun', at(2026, 10, 11, 10), 20), // 今天（周日）
      session('next', at(2026, 10, 12, 10), 99), // 下周一（未来，不该出现）
    ]);
    const cells = weekCells(w);
    expect(cells[0]).toBe('30分'); // 周一
    expect(cells[6]).toBe('20分'); // 周日 = 今天
    expect(cells).not.toContain('99分');
    expect(w.text()).toContain('本周 50 分钟');
  });

  it('跨年那一周：本周一在去年 12/29，周条仍按周一对齐', async () => {
    freezeAt(2026, 1, 1, 12); // 2026-01-01 周四，本周一 = 2025-12-29
    const w = await mountDash([
      session('dec', at(2025, 12, 29, 10), 15), // 上周一（去年的）
      session('jan', at(2026, 1, 1, 10), 45), // 今天
    ]);
    const cells = weekCells(w);
    expect(cells[0]).toBe('15分'); // 周一 = 2025-12-29
    expect(cells[3]).toBe('45分'); // 周四 = 今天
    expect(w.text()).toContain('本周 60 分钟');
  });

  it('本地凌晨的学习算当天那一格（UTC 切日会把它挪到前一天）', async () => {
    freezeAt(2026, 10, 5, 12); // 周一中午
    const w = await mountDash([session('dawn', at(2026, 10, 5, 0, 30), 20)]);
    expect(weekCells(w)[0]).toBe('20分'); // 周一凌晨 → 周一格
    expect(w.find('.cal__cell--today').exists()).toBe(true);
    expect(w.find('.cal__cell--today').find('.cal__min').text()).toBe('20分');
  });
});

describe('跨月边界：7 天横条按本地日归桶，不受自然月切分影响', () => {
  it('跨月同一周：上月月末与会话照常落在本周条里，本周合计含两天', async () => {
    freezeAt(2026, 11, 1, 12); // 11/1 周日，本周一 = 10/26
    const w = await mountDash([
      session('oct', at(2026, 10, 31, 20), 50), // 上周六（上月）
      session('nov', at(2026, 11, 1, 10), 25), // 今天（本月）
    ]);
    const cells = weekCells(w);
    expect(cells[5]).toBe('50分'); // 周六 = 10/31
    expect(cells[6]).toBe('25分'); // 周日 = 11/1
    expect(w.text()).toContain('本周 75 分钟');
    // 整月热力/摘要已撤：学习台不再维护第二套月度归档
    expect(w.find('.cal__sum').exists()).toBe(false);
  });

  it('同一天内多次会话：格子提示累加分钟、次数按会话数', async () => {
    freezeAt(2026, 10, 7, 21);
    const w = await mountDash([
      session('a', at(2026, 10, 7, 9), 20),
      session('b', at(2026, 10, 7, 14), 15),
      session('c', at(2026, 10, 7, 20), 10),
    ]);
    const today = w.find('.cal__cell--today');
    expect(today.find('.cal__min').text()).toBe('45分');
    expect(today.attributes('aria-label')).toContain('45 分钟');
    expect(today.attributes('aria-label')).toContain('3 次');
    expect(w.text()).toContain('本周 45 分钟');
  });

  it('跨月连续两天都学：连续天数从今天往前数 2 天', async () => {
    freezeAt(2026, 11, 1, 12);
    const w = await mountDash([
      session('d1', at(2026, 10, 31, 20), 30),
      session('d2', at(2026, 11, 1, 10), 30),
    ]);
    expect(weekCells(w)[5]).toBe('30分');
    expect(weekCells(w)[6]).toBe('30分');
    // 连续天数唯一出处：周节奏汇总行（2026-11-29 起不再挂页头胶囊）
    expect(w.find('.week__stats').text()).toContain('连续 2 天');
  });

  it('闰年 2/29 的学习归到周二格，不落到 3 月或周一', async () => {
    freezeAt(2028, 3, 1, 12); // 3/1 周三，本周一 = 2/28
    const w = await mountDash([
      session('leap', at(2028, 2, 29, 10), 35), // 闰日 = 周二
      session('mar', at(2028, 3, 1, 10), 25), // 今天 = 周三
    ]);
    const cells = weekCells(w);
    expect(cells[1]).toBe('35分');
    expect(cells[2]).toBe('25分');
    expect(w.text()).toContain('本周 60 分钟');
  });

  it('今天没学、昨天学了：连续天数仍显示（当天宽限），不显示 0', async () => {
    freezeAt(2026, 10, 7, 12);
    const w = await mountDash([session('y', at(2026, 10, 6, 20), 30)]);
    // 今天 0 分钟，但连续不断（周节奏汇总行仍显示连续天数）
    expect(w.find('.week__stats').text()).toContain('连续 1 天');
    expect(w.text()).toContain('今日已学 0 分钟');
  });
});