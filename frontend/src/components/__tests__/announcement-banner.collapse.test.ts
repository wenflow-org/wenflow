/**
 * ACC-04 / ACC-05（公告横幅）：
 * - ≤640px 多条公告默认只露第一条（展开/收起、全部关闭可用），不再 3 条叠满吸顶；
 * - 桌面默认全露，仍可收起；「全部关闭」一次持久化关闭全部；
 * - 逐条关闭/已关闭过滤等既有行为不变。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: api }));
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ isLoggedIn: true }) }));
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/user/account' }) }));
vi.mock('@/utils/zoom', () => ({ resolveVisualScale: () => 1 }));

import AnnouncementBanner from '../AnnouncementBanner.vue';

const ITEMS = [
  { id: 'a1', title: '系统维护通知：今晚 23:00–23:30 将暂停课堂与提交', body: '期间无法进入课堂或提交回答，已开始的课堂进度会保留。', severity: 'warning' },
  { id: 'a2', title: '新功能上线：学习路径支持阶段重排', body: '可以在路径详情页对未开始的阶段调整顺序。', severity: 'info' },
  { id: 'a3', title: '账号安全提醒：请勿向他人透露密码', body: '管理员不会以任何理由向你索要密码或验证码。', severity: 'critical' },
];

let mqMatches = false;
const originalMatchMedia = window.matchMedia;
function setNarrow(matches: boolean) {
  mqMatches = matches;
  window.matchMedia = vi.fn().mockImplementation(() => ({
    get matches() { return mqMatches; },
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

async function mountWithItems(items: unknown[] = ITEMS) {
  api.get.mockResolvedValue({ data: { data: { items } } });
  const w = mount(AnnouncementBanner, { attachTo: document.body });
  await flushPromises();
  await nextTick();
  return w;
}

beforeEach(() => {
  localStorage.clear();
  api.get.mockReset();
  setNarrow(false);
  document.documentElement.style.removeProperty('--wf-anb-h');
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

describe('AnnouncementBanner · 多条折叠与全部关闭（ACC-04）', () => {
  it('窄屏默认只露第一条：有展开/全部关闭按钮，展开后 3 条全露，可再收起', async () => {
    setNarrow(true);
    const w = await mountWithItems();
    expect(w.findAll('.anb__row')).toHaveLength(1);
    expect(w.find('.anb__toggle').text()).toBe('展开 2 条');
    expect(w.find('.anb__toggle').attributes('aria-expanded')).toBe('false');
    expect(w.find('.anb__dismiss-all').text()).toBe('全部关闭');
    expect(localStorage.getItem('wenflow_announcement_dismissed')).toBeNull();

    await w.find('.anb__toggle').trigger('click');
    await nextTick();
    expect(w.findAll('.anb__row')).toHaveLength(3);
    expect(w.find('.anb__toggle').text()).toBe('收起');
    expect(w.find('.anb__toggle').attributes('aria-expanded')).toBe('true');

    await w.find('.anb__toggle').trigger('click');
    await nextTick();
    expect(w.findAll('.anb__row')).toHaveLength(1);
    w.unmount();
  });

  it('桌面默认 3 条全露；点「收起」只留第一条，点「展开」恢复', async () => {
    const w = await mountWithItems();
    expect(w.findAll('.anb__row')).toHaveLength(3);
    expect(w.find('.anb__toggle').text()).toBe('收起');
    await w.find('.anb__toggle').trigger('click');
    await nextTick();
    expect(w.findAll('.anb__row')).toHaveLength(1);
    expect(w.find('.anb__toggle').text()).toBe('展开 2 条');
    w.unmount();
  });

  it('全部关闭：一次持久化全部 id，横幅卸载', async () => {
    setNarrow(true);
    const w = await mountWithItems();
    await w.find('.anb__dismiss-all').trigger('click');
    await nextTick();
    expect(w.find('.anb').exists()).toBe(false);
    expect(JSON.parse(localStorage.getItem('wenflow_announcement_dismissed') || '[]')).toEqual(['a1', 'a2', 'a3']);
    w.unmount();
  });

  it('单条公告不显示展开/全部关闭控件，仅保留逐条 ×', async () => {
    const w = await mountWithItems([ITEMS[0]]);
    expect(w.findAll('.anb__row')).toHaveLength(1);
    expect(w.find('.anb__toggle').exists()).toBe(false);
    expect(w.find('.anb__dismiss-all').exists()).toBe(false);
    expect(w.find('.anb__close').exists()).toBe(true);
    w.unmount();
  });
});
