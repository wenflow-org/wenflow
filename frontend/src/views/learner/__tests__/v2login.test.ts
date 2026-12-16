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

function mountLogin() {
  return mount(V2Login, {
    global: {
      stubs: {
        V2AuthLayout: { template: '<div><slot /></div>' },
        RouterLink: { template: '<a><slot /></a>' },
        'router-link': { template: '<a><slot /></a>' },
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

    await wrapper.find('.switch button').trigger('click');
    await flushPromises();

    expect(toastWarning).toHaveBeenCalledWith('当前暂未开放注册');
    expect(routerPush).not.toHaveBeenCalled();
  });
});
