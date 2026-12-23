/**
 * 学习台「近 7 天」滚动窗口回归（2026-12-01，P2 周口径统一）。
 *
 * 此前学习台叫「本周」并按自然周（周一→周日）切；学习状态与运营看板的
 * 「近 7 天」是含今天的滚动窗口。同一份学习记录在两页会有不同分母
 * （周一早上学习台几乎从 0 开始，学习状态仍显示完整 7 天）。
 *
 * 现统一为 recentWindow.ts：今天 + 前 6 个本地日，按本地日期归桶。
 * 这里锁定：窗口边界、跨月/跨年、本地凌晨、同一天多次会话与 >90 天连续不截断。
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

/** 把「现在」钉在某天某点（本地）；必须在 mount 之前调用 */
function freezeAt(y: number, m: number, d: number, h = 12, min = 0) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(y, m - 1, d, h, min, 0, 0));
}

/** 相对「现在」往回第 n 天的本地 ISO 串（n=0 今天） */
function atDaysAgo(n: number, h = 20, min = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(h, min, 0, 0);
  return d.toISOString();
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

/** 7 格分钟文本（6 天前 → 今天） */
const weekCells = (w: Awaited<ReturnType<typeof mountDash>>) =>
  w.findAll('.cal__grid .cal__min').map((e) => e.text());
const statsText = (w: Awaited<ReturnType<typeof mountDash>>) => w.find('.week__stats').text();
/** C-07：窗口词只在卡题「近 7 天节奏」出现一次，读数里不再重复「近 7 天」。 */
const weekTitle = (w: Awaited<ReturnType<typeof mountDash>>) => w.find('.card.week .card-head strong').text();

beforeEach(() => {
  setActivePinia(createPinia());
  getMock.mockReset();
  getStats.mockReset();
  getPaths.mockReset();
  getAdaptiveGuidance.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('学习台近 7 天：含今天的滚动窗口', () => {
  it('7 格 = 今天 + 前 6 天，周几表头跟着实际日期轮转', async () => {
    freezeAt(2026, 10, 7, 12); // 周三
    const w = await mountDash([]);
    const cells = w.findAll('.cal__grid .cal__cell');
    expect(cells).toHaveLength(7);
    expect(cells[6].classes()).toContain('cal__cell--today');
    expect(cells[6].find('b').text()).toBe('7');

    const expected = Array.from({ length: 7 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - (6 - i));
      return ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    });
    expect(w.findAll('.cal__wks span').map((n) => n.text())).toEqual(expected);
  });

  it('6 天前计入、7 天前不计入', async () => {
    freezeAt(2026, 10, 7, 12);
    const w = await mountDash([
      session('old', atDaysAgo(7), 40),
      session('edge', atDaysAgo(6), 20),
    ]);
    expect(weekCells(w)[0]).toBe('20分');
    expect(statsText(w)).toContain('20 分钟');
    expect(statsText(w)).not.toContain('近 7 天');
    expect(statsText(w)).not.toContain('60');
  });

  it('本地凌晨的学习算今天那一格（UTC 切日会把它挪到前一天）', async () => {
    freezeAt(2026, 10, 5, 12); // 周一中午
    const dawn = new Date(2026, 9, 5, 0, 30).toISOString();
    const w = await mountDash([session('dawn', dawn, 20)]);
    expect(weekCells(w)[6]).toBe('20分');
    expect(w.find('.cal__cell--today').find('.cal__min').text()).toBe('20分');
  });

  it('跨年：窗口从去年 12/27 开始，两天都归在各自格子里', async () => {
    freezeAt(2026, 1, 2, 12); // 2026-01-02
    const w = await mountDash([
      session('dec', atDaysAgo(6), 30), // 2025-12-27
      session('jan', atDaysAgo(0), 30), // 2026-01-02
    ]);
    expect(weekCells(w)[0]).toBe('30分');
    expect(weekCells(w)[6]).toBe('30分');
    expect(statsText(w)).toContain('60 分钟');
    expect(statsText(w)).not.toContain('近 7 天');
  });

  it('同一天内多次会话：格子累加分钟、次数按会话数', async () => {
    freezeAt(2026, 10, 7, 21);
    const w = await mountDash([
      session('a', atDaysAgo(0, 9), 20),
      session('b', atDaysAgo(0, 14), 15),
      session('c', atDaysAgo(0, 20), 10),
    ]);
    const today = w.find('.cal__cell--today');
    expect(today.find('.cal__min').text()).toBe('45分');
    expect(today.attributes('aria-label')).toContain('45 分钟');
    expect(today.attributes('aria-label')).toContain('3 次');
    expect(statsText(w)).toContain('45 分钟');
  });

  it('今天没学、昨天学了：连续天数仍显示（当天宽限），不显示 0', async () => {
    freezeAt(2026, 10, 7, 12);
    const w = await mountDash([session('y', atDaysAgo(1), 30)]);
    expect(statsText(w)).toContain('连续 1 天');
    expect(w.text()).toContain('今日已学 0 分钟');
  });

  it('120 天连续：请求仍是最近 500 条，连续天数不因 7 天窗口截断', async () => {
    freezeAt(2026, 12, 1, 12);
    const sessions = [];
    for (let i = 119; i >= 0; i -= 1) sessions.push(session(`d${i}`, atDaysAgo(i), 10));
    const w = await mountDash(sessions);

    expect(getMock).toHaveBeenCalledWith('/users/me/sessions', {
      params: { limit: 500, fields: 'calendar' },
    });
    // 横条只画 7 天，但连续天数仍按完整会话记录推算
    expect(statsText(w)).toContain('70 分钟');
    expect(statsText(w)).toContain('连续 120 天');
  });

  it('C-07：窗口词只在卡题出现一次，读数不重复「近 7 天」', async () => {
    freezeAt(2026, 10, 7, 12);
    const w = await mountDash([session('a', atDaysAgo(0, 9), 20)]);
    expect(weekTitle(w)).toBe('近 7 天节奏');
    expect(statsText(w)).toContain('20 分钟');
    expect(statsText(w)).not.toContain('近 7 天');
    // 整张节奏卡里窗口词只出现一次（卡题）：标题 + 读数 = 1 次，不再 2 次
    expect((w.find('.card.week').text().match(/近 7 天/g) || []).length).toBe(1);
  });
});
