/**
 * R13：头像菜单（v2nav__menu）直达「设置」入口 —— role=menuitem 的 router-link → /user/settings，
 * 与其它菜单项同样走 .v2nav__menu a 的样式；现有 ↑↓/Home/End/Esc 键盘逻辑自动覆盖。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';

const userMock = vi.hoisted(() => ({ user: null as { id: string; name: string } | null, logout: vi.fn() }));

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/dashboard', name: 'V2Dashboard' }),
  useRouter: () => ({ push: vi.fn() })
}));
vi.mock('@/stores/user', () => ({ useUserStore: () => userMock }));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn() } }));
// 铃铛与头像菜单无关：用轻量桩隔离它自己的接口请求
vi.mock('../V2NotifCenter.vue', () => ({ default: { template: '<div class="stub-notif" />' } }));

import V2Nav from '../V2Nav.vue';

const RouterLinkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' };
let w: VueWrapper | null = null;

async function mountNav() {
  w = mount(V2Nav, {
    attachTo: document.body,
    global: { stubs: { RouterLink: RouterLinkStub, 'router-link': RouterLinkStub } },
  });
  await flushPromises();
  await w.find('.v2nav__avatar').trigger('click');
  await nextTick();
  await nextTick();
  return w;
}

function activeText(): string {
  return (document.activeElement?.textContent || '').trim();
}

describe('R13 头像菜单「设置」入口', () => {
  beforeEach(() => {
    userMock.user = { id: 'u1', name: '小明' };
    vi.clearAllMocks();
    localStorage.clear();
  });
  afterEach(() => {
    w?.unmount();
    w = null;
    document.body.innerHTML = '';
  });

  it('菜单含 role=menuitem 的「设置」router-link → /user/settings，位于学习历史之后、退出登录之前', async () => {
    const nav = await mountNav();
    const items = nav.findAll('.v2nav__menu [role="menuitem"]');
    const labels = items.map((i) => i.text());
    expect(labels).toContain('设置');
    expect(labels.indexOf('设置')).toBeGreaterThan(labels.indexOf('学习历史'));
    expect(labels.indexOf('设置')).toBeLessThan(labels.indexOf('退出登录'));
    const settings = items.find((i) => i.text() === '设置')!;
    expect(settings.element.tagName).toBe('A');
    expect(settings.attributes('role')).toBe('menuitem');
    expect(settings.attributes('href')).toBe('/user/settings');
    // 不额外挂类：与其它菜单项共用 .v2nav__menu a 的样式
    expect(settings.classes()).toEqual([]);
    expect(settings.find('svg').exists()).toBe(true);
  });

  it('点击「设置」会关闭菜单（@click=menuOpen=false 走同款 router-link 流程）', async () => {
    const nav = await mountNav();
    const settings = nav.findAll('.v2nav__menu [role="menuitem"]').find((i) => i.text() === '设置')!;
    await settings.trigger('click');
    await nextTick();
    expect(nav.find('.v2nav__menu').exists()).toBe(false);
  });

  it('键盘 ↑↓/Home/End/Esc 自动覆盖新增项：可移到「设置」，Esc 关闭并归还头像焦点', async () => {
    const nav = await mountNav();
    const menu = nav.find('.v2nav__menu');
    expect(activeText()).toContain('个人中心');

    await menu.trigger('keydown', { key: 'ArrowUp' });
    expect(activeText()).toContain('退出登录');
    await menu.trigger('keydown', { key: 'Home' });
    expect(activeText()).toContain('个人中心');
    await menu.trigger('keydown', { key: 'ArrowDown' });
    await menu.trigger('keydown', { key: 'ArrowDown' });
    await menu.trigger('keydown', { key: 'ArrowDown' });
    expect(activeText()).toContain('设置');

    await menu.trigger('keydown', { key: 'End' });
    expect(activeText()).toContain('退出登录');
    await menu.trigger('keydown', { key: 'ArrowUp' });
    expect(activeText()).not.toContain('设置');
    await menu.trigger('keydown', { key: 'ArrowUp' });
    expect(activeText()).toContain('设置');

    await menu.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(nav.find('.v2nav__menu').exists()).toBe(false);
    expect(document.activeElement).toBe(nav.find('.v2nav__avatar').element);
  });
});
