import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

const {
  routerReplace,
  routerPush,
  routerResolve,
  routeMock,
  loginMock,
  getRegistrationStatusMock,
  toastSuccess,
  toastWarning,
  consumeAuthFlashMessageMock,
  userState,
} = vi.hoisted(() => ({
  routerReplace: vi.fn(),
  routerPush: vi.fn(),
  routerResolve: vi.fn(() => ({ meta: { title: '学习台' } })),
  routeMock: { query: {} as Record<string, unknown> },
  loginMock: vi.fn(),
  getRegistrationStatusMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  consumeAuthFlashMessageMock: vi.fn(() => null as string | null),
  userState: { user: null as { onboardingCompleted?: boolean } | null },
}));

vi.mock('vue-router', () => ({
  useRouter: () => ({
    replace: routerReplace,
    push: routerPush,
    resolve: routerResolve,
  }),
  useRoute: () => routeMock,
}));

vi.mock('@/stores/user', () => ({
  useUserStore: () => ({
    get user() {
      return userState.user;
    },
    login: loginMock,
  }),
}));

vi.mock('@/api/auth', () => ({
  authAPI: {
    getRegistrationStatus: getRegistrationStatusMock,
  },
}));

vi.mock('@/utils/toast', () => ({
  toast: {
    success: toastSuccess,
    warning: toastWarning,
    error: vi.fn(),
  },
}));

vi.mock('@/utils/authFlash', () => ({
  consumeAuthFlashMessage: consumeAuthFlashMessageMock,
}));

import V2Login from '../V2Login.vue';

/* 真 router-link 的替身：把 to 渲染成 href，顺便暴露 props 供断言（中键/新标签依赖真 <a>）。 */
const RouterLinkStub = {
  props: {
    to: { type: [String, Object], required: true },
    replace: { type: Boolean, default: false },
  },
  template: '<a :href="typeof to === \'string\' ? to : to.path"><slot /></a>',
};

function mountLogin() {
  return mount(V2Login, {
    global: {
      stubs: {
        V2AuthLayout: { template: '<div><slot /></div>' },
        RouterLink: RouterLinkStub,
        'router-link': RouterLinkStub,
      },
    },
  });
}

describe('V2Login.vue', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    localStorage.clear();
    routeMock.query = {};
    userState.user = { onboardingCompleted: true };
  });

  it('blocks empty submit with field errors and does not call login', async () => {
    const wrapper = mountLogin();
    await wrapper.find('form').trigger('submit.prevent');

    expect(loginMock).not.toHaveBeenCalled();
    expect(wrapper.find('#login-name-error').text()).toBe('请输入用户名');
    expect(wrapper.find('#login-password-error').text()).toBe('请输入密码');
  });

  it('logs in with remember=false, clears last username, and navigates to /dashboard', async () => {
    localStorage.setItem('v2_last_username', 'olduser');
    loginMock.mockResolvedValueOnce({});
    const wrapper = mountLogin();

    await wrapper.find('#login-name').setValue('alice');
    await wrapper.find('#login-password').setValue('secret123');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();

    expect(loginMock).toHaveBeenCalledWith('alice', 'secret123', false);
    expect(localStorage.getItem('v2_last_username')).toBeNull();
    expect(toastSuccess).toHaveBeenCalledWith('登录成功');
    expect(routerReplace).toHaveBeenCalledWith('/dashboard');
  });

  it('saves v2_last_username when remember=true and redirects to /onboarding if incomplete', async () => {
    loginMock.mockImplementationOnce(async () => {
      userState.user = { onboardingCompleted: false };
    });
    const wrapper = mountLogin();

    await wrapper.find('#login-name').setValue('newbie');
    await wrapper.find('#login-password').setValue('secret123');
    // 2026-12-16 设计契约首批：原生 .remember-cb 已换成 MkCheckbox（真实 input 仍在 DOM 里）
    await wrapper.find('.remember-row input[type="checkbox"]').setValue(true);
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();

    expect(loginMock).toHaveBeenCalledWith('newbie', 'secret123', true);
    expect(localStorage.getItem('v2_last_username')).toBe('newbie');
    expect(routerReplace).toHaveBeenCalledWith('/onboarding');
  });

  it('未完成 onboarding 时保留 redirect，引导结束后能回到专题深链', async () => {
    routeMock.query = { redirect: '/goal-conversation?topic=adult-attachment-repair&code=Qinghe2026' };
    loginMock.mockImplementationOnce(async () => {
      userState.user = { onboardingCompleted: false };
    });
    const wrapper = mountLogin();

    await wrapper.find('#login-name').setValue('newbie');
    await wrapper.find('#login-password').setValue('secret123');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();

    // 固定 replace('/onboarding') 会把 topic/code 丢掉：登录后落到默认页，
    // 从局域网/新设备首次访问专题的用户会以为「专题不见了」。
    expect(routerReplace).toHaveBeenCalledWith({
      path: '/onboarding',
      query: { redirect: '/goal-conversation?topic=adult-attachment-repair&code=Qinghe2026' },
    });
  });

  it('honors safe internal redirect and rejects external/protocol-relative redirect', async () => {
    routeMock.query = { redirect: '/learning-paths?tab=active' };
    loginMock.mockResolvedValueOnce({});
    const wrapperSafe = mountLogin();
    await wrapperSafe.find('#login-name').setValue('alice');
    await wrapperSafe.find('#login-password').setValue('secret123');
    await wrapperSafe.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(routerReplace).toHaveBeenCalledWith('/learning-paths?tab=active');

    vi.clearAllMocks();
    routeMock.query = { redirect: '//evil.com/phish' };
    loginMock.mockResolvedValueOnce({});
    const wrapperUnsafe = mountLogin();
    await wrapperUnsafe.find('#login-name').setValue('alice');
    await wrapperUnsafe.find('#login-password').setValue('secret123');
    await wrapperUnsafe.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(routerReplace).toHaveBeenCalledWith('/dashboard');
  });

  it('displays errorbar message on login failure', async () => {
    loginMock.mockRejectedValueOnce(new Error('密码不正确'));
    const wrapper = mountLogin();

    await wrapper.find('#login-name').setValue('alice');
    await wrapper.find('#login-password').setValue('wrong');
    await wrapper.find('form').trigger('submit.prevent');
    await flushPromises();

    expect(wrapper.find('[role="alert"]').text()).toBe('密码不正确');
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('warns via toast and blocks navigation to /register when registration is disabled', async () => {
    getRegistrationStatusMock.mockResolvedValueOnce({ registrationEnabled: false });
    const wrapper = mountLogin();

    await wrapper.find('.switch__link').trigger('click');
    await flushPromises();

    expect(toastWarning).toHaveBeenCalledWith('当前暂未开放注册');
    expect(routerPush).not.toHaveBeenCalled();
  });

  it('页面唯一 h1 为「欢迎回来」', () => {
    const wrapper = mountLogin();
    expect(wrapper.findAll('h1')).toHaveLength(1);
    expect(wrapper.find('h1').text()).toBe('欢迎回来');
  });

  it('「立即注册」是真 <a href>：保留 redirect，中键/修饰键点击交给浏览器开新标签', () => {
    routeMock.query = { redirect: '/learning-paths?tab=active' };
    const wrapper = mountLogin();
    const link = wrapper.find('.switch__link');
    expect(link.element.tagName).toBe('A');
    expect(link.attributes('href')).toBe('/register');
    expect(link.text()).toBe('立即注册');
    expect(wrapper.find('.switch button').exists()).toBe(false);
    const registerLink = wrapper.findAllComponents(RouterLinkStub).find((l) => l.text() === '立即注册');
    expect(registerLink?.props('to')).toEqual({
      path: '/register',
      query: { redirect: '/learning-paths?tab=active' },
    });

    // Ctrl/⌘ 点击：不 preventDefault、不 preflight 注册开关（新标签由浏览器原生 href 打开）
    // href 暂改 '#' 只为避免 jsdom 对未拦截锚点做真实导航而报 Not implemented。
    link.element.setAttribute('href', '#');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    link.element.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(getRegistrationStatusMock).not.toHaveBeenCalled();
    expect(routerPush).not.toHaveBeenCalled();
    link.element.setAttribute('href', '/register');
  });

  it('普通左键点「立即注册」先查开关，开放时 router.push 到 /register 并保留 redirect', async () => {
    routeMock.query = { redirect: '/learning-paths?tab=active' };
    getRegistrationStatusMock.mockResolvedValueOnce({ registrationEnabled: true });
    const wrapper = mountLogin();
    await wrapper.find('.switch__link').trigger('click');
    await flushPromises();
    expect(getRegistrationStatusMock).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith({ path: '/register', query: { redirect: '/learning-paths?tab=active' } });
  });
});
