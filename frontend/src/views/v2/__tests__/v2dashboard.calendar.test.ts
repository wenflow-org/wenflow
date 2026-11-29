/**
 * V2Dashboard 日历口径回归（本地日期，非 UTC）：
 * - 本周节奏的日期键必须用本地日期。此前用 d.toISOString().slice(0,10)（UTC），
 *   UTC+8 凌晨会把整周前移一天，与 minutesByDate 的本地口径对不上；
 * - 选中某天时学习次数按本地日期归组。此前用 String(startTime).startsWith(date) 前缀匹配
 *   （ISO 是 UTC），当天凌晨的会话会被算到前一天。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

const getMock = vi.hoisted(() => vi.fn());
const getStats = vi.hoisted(() => vi.fn());
const getPaths = vi.hoisted(() => vi.fn());
const getAdaptiveGuidance = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());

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
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2Dashboard from '../V2Dashboard.vue';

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
  const w = mount(V2Dashboard, {
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  });
  await flushPromises();
  return w;
}

const todaySessions = () => ([{
  id: 's1', taskId: 't1', taskTitle: '任务一', status: 'completed',
  startTime: new Date().toISOString(), durationMinutes: 25,
}]);

describe('V2Dashboard 日历口径（本地日期）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
    push.mockReset();
  });

  it('本周节奏格子里显示日期数字（不是空白），并归到本地当天', async () => {
    const w = await mountDash(todaySessions());
    const today = w.find('.cal__cell--today');
    expect(today.exists()).toBe(true);
    expect(today.find('b').text()).toBe(String(new Date().getDate()));
    expect(today.classes()).toContain('cal__cell--h1');
    expect(today.find('.cal__min').text()).toBe('25分');
  });

  it('点日历格：跳「学习历史」并按当天筛选（明细只在一处维护）', async () => {
    const w = await mountDash(todaySessions());
    const today = w.find('.cal__cell--today');
    const label = today.attributes('aria-label') || '';
    expect(label).toContain('25 分钟');
    expect(label).toContain('1 次');
    await today.trigger('click');
    await flushPromises();
    const d = new Date();
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(push).toHaveBeenCalledWith({ path: '/user/learning-history', query: { date: key } });
    expect(w.find('.sheet').exists()).toBe(false);
  });

  it('热力色阶走 CSS class（无内联颜色，暗色由主题样式接管）', async () => {
    const w = await mountDash(todaySessions());

    // 无学习日子 → day__cell--h0（暗色样式里是可读的浅字深底），不再内联 transparent / 浅底深字
    const zeroCells = w.findAll('.cal__cell--h0');
    expect(zeroCells.length).toBeGreaterThan(0);
    for (const cell of zeroCells) expect(cell.attributes('style') || '').toBe('');
    // 今天 25 分 → h1
    expect(w.findAll('.cal__cell--h1').length).toBeGreaterThan(0);
  });

  it('只保留 7 天横条：周一~周日、无整月展开入口（归档归学习历史）', async () => {
    const w = await mountDash(todaySessions());

    const days = w.findAll('.cal__grid .cal__cell');
    expect(days.length).toBe(7);
    expect(w.findAll('.cal__wks').length).toBe(1);
    const expectedIndex = (new Date().getDay() + 6) % 7; // 周一 = 第 0 列
    expect(days[expectedIndex].classes()).toContain('cal__cell--today');
    expect(days[expectedIndex].find('b').text()).toBe(String(new Date().getDate()));

    // 学习台不再提供整月热力/展开入口；本周统计直接显示
    expect(w.findAll('button').some((b) => b.text().includes('展开整月'))).toBe(false);
    expect(w.find('.week__stats').exists()).toBe(true);
    expect(w.findAll('.cal__cell--out').length).toBe(0);

    // 历史入口全页只留一处：本周节奏卡头「全部历史 ›」；最近学习卡不再重复给链接
    const historyLinks = w.findAll('a').filter((a) => a.text().includes('全部历史'));
    expect(historyLinks.length).toBe(1);
    const recent = w.find('.recent');
    if (recent.exists()) expect(recent.text()).not.toContain('学习记录');
  });
});
