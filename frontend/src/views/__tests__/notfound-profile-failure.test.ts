/**
 * ACC-11 / ACC-12：
 * - 404 已登录挂应用壳（V2Nav + V2Footer），主按钮回 /dashboard；未登录保留品牌栏与
 *   「返回首页 / 前往学习台」出口；
 * - 账户资料加载失败：内部式「未返回账户信息」不外露，走用户兜底文案并保留学习台/资料库出口。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

const state = vi.hoisted(() => ({ loggedIn: true }));
const profileState = vi.hoisted(() => ({
  user: null as null | { name: string; email: string },
  fail: false,
  hasSession: true,
  restoreOk: false,
  restoreCalls: 0
}));

vi.mock('@/api/adminApi', () => ({ hasAdminSession: () => false }));
vi.mock('@/composables/useIsDark', () => ({ useIsDark: () => ({ value: false }) }));
vi.mock('@/utils/api', () => ({ default: { get: vi.fn(async () => ({ data: [] })) }, AI_REQUEST_TIMEOUT: 60000, API_BASE_URL: '/api', hasUserSession: () => state.loggedIn }));
vi.mock('@/api/learning', () => ({ learningAPI: { getConceptGraph: vi.fn(async () => ({ nodes: [] })) } }));
vi.mock('@/components/user/CapabilityShell.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('@/stores/user', () => ({
  useUserStore: () => ({
    get hasSession() { return profileState.hasSession; },
    get user() { return profileState.user; },
    fetchProfile: vi.fn(async () => {
      if (profileState.fail) throw new Error('未返回账户信息');
      profileState.user = { name: '测试用户', email: 't@example.com' };
    }),
    restoreFromCookie: vi.fn(async () => {
      profileState.restoreCalls += 1;
      if (profileState.restoreOk) {
        profileState.user = { name: '测试用户', email: 't@example.com' };
        state.loggedIn = true;
        return true;
      }
      return false;
    })
  })
}));

import NotFound from '../NotFound.vue';
import Profile from '../Profile.vue';

const stubs = {
  V2Nav: { template: '<header class="v2nav-stub" />' },
  V2Footer: { template: '<footer class="v2footer-stub" />' },
  'router-link': { props: ['to'], template: '<a :href="to"><slot /></a>' }
};

describe('NotFound · 应用壳层与出口（ACC-11）', () => {
  beforeEach(() => { state.loggedIn = true; profileState.restoreOk = false; profileState.restoreCalls = 0; });

  it('已登录：挂 V2Nav/V2Footer，主按钮回学习台 /dashboard', () => {
    const w = mount(NotFound, { global: { stubs } });
    expect(w.find('.v2nav-stub').exists()).toBe(true);
    expect(w.find('.v2footer-stub').exists()).toBe(true);
    const primary = w.find('.nf-btn--primary');
    expect(primary.text()).toBe('返回学习台');
    expect(primary.attributes('href')).toBe('/dashboard');
    expect(w.find('.nf-guest__bar').exists()).toBe(false);
    w.unmount();
  });

  it('未登录：不挂应用导航，保留品牌栏、返回首页与带 redirect 的学习台出口', () => {
    state.loggedIn = false;
    const w = mount(NotFound, { global: { stubs } });
    expect(w.find('.v2nav-stub').exists()).toBe(false);
    expect(w.find('.nf-guest__brand').exists()).toBe(true);
    const links = w.findAll('.nf-btn').map((a) => ({ text: a.text(), href: a.attributes('href') }));
    expect(links).toContainEqual({ text: '返回首页', href: '/' });
    expect(links).toContainEqual({ text: '前往学习台', href: '/login?redirect=/dashboard' });
    w.unmount();
  });

  it('仅 Cookie 有效、本地无会话标记：自举成功后切到应用壳层 404（与公开首页同口径）', async () => {
    state.loggedIn = false;
    profileState.restoreOk = true;
    const w = mount(NotFound, { global: { stubs } });
    await flushPromises();
    await nextTick();
    expect(w.find('.v2nav-stub').exists()).toBe(true);
    expect(w.find('.nf-btn--primary').text()).toBe('返回学习台');
    expect(w.find('.nf-guest__bar').exists()).toBe(false);
    w.unmount();
  });
});

describe('Profile · 加载失败口径与出口（ACC-12）', () => {
  it('内部式「未返回账户信息」不外露：显示用户兜底文案 + 学习台/资料库出口', async () => {
    profileState.fail = true;
    profileState.user = null;
    profileState.hasSession = true;
    profileState.restoreOk = false;
    const w = mount(Profile, {
      global: { stubs: { 'router-link': { props: ['to'], template: '<a :href="to"><slot /></a>' } } }
    });
    await flushPromises();
    const err = w.find('.uc-errorbar');
    expect(err.exists()).toBe(true);
    expect(err.attributes('role')).toBe('alert');
    expect(err.text()).toContain('无法读取账户信息，请稍后重试。');
    expect(w.text()).not.toContain('未返回账户信息');
    expect(w.find('a[href="/dashboard"]').text()).toBe('返回学习台');
    expect(w.find('a[href="/library"]').text()).toBe('去资料库');
    expect(w.find('.uc-errorbar__retry').exists()).toBe(true);
    w.unmount();
  });

  it('仅 Cookie 无本地标记且接口失败：先自举会话，恢复后点「重新加载」能真正载入档案', async () => {
    profileState.fail = true;
    profileState.user = null;
    profileState.hasSession = false;
    profileState.restoreOk = false;
    profileState.restoreCalls = 0;
    const w = mount(Profile, {
      global: { stubs: { 'router-link': { props: ['to'], template: '<a :href="to"><slot /></a>' } } }
    });
    await flushPromises();
    expect(profileState.restoreCalls).toBe(1);
    expect(w.find('.uc-errorbar').exists()).toBe(true);
    profileState.restoreOk = true;
    await w.find('.uc-errorbar__retry').trigger('click');
    await flushPromises();
    expect(profileState.restoreCalls).toBe(2);
    expect(w.find('.uc-errorbar').exists()).toBe(false);
    expect(w.text()).toContain('测试用户');
    w.unmount();
  });
});
