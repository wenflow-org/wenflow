/**
 * V2ResetPassword 回归（T-01 前端 / 重置跳转 / 哈希-查询 token 兼容）：
 * - 重置成功后回 /login 必须保留进入本页时带的 redirect（与登录/注册/引导一致）；
 * - 现行邮件链接 token 在 query；旧式 #token=… / #/reset-password?token=… 放 hash 也要能读；
 * - 短/坏 token 仍显式告知无效，不静默降级成找回表单；外部 redirect 丢弃。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const h = vi.hoisted(() => ({
  routerReplace: vi.fn(),
  route: { query: {} as Record<string, unknown>, hash: '' },
  resetPassword: vi.fn(),
  forgotPassword: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: h.routerReplace }),
  useRoute: () => h.route,
}));
vi.mock('@/api/auth', () => ({
  authAPI: { resetPassword: h.resetPassword, forgotPassword: h.forgotPassword },
}));
vi.mock('@/utils/toast', () => ({
  toast: { success: h.toastSuccess, error: vi.fn() },
}));

import V2ResetPassword from '../V2ResetPassword.vue';

const LONG_TOKEN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';

function mountReset() {
  return mount(V2ResetPassword, {
    global: {
      stubs: {
        V2AuthLayout: { template: '<div><slot /></div>' },
        RouterLink: { template: '<a><slot /></a>' },
        'router-link': { template: '<a><slot /></a>' },
      },
    },
  });
}

async function submitReset(wrapper: ReturnType<typeof mountReset>, password = 'NewPass123') {
  await wrapper.find('#reset-new-password').setValue(password);
  await wrapper.find('#reset-confirm-password').setValue(password);
  await wrapper.find('form').trigger('submit.prevent');
  await flushPromises();
}

describe('V2ResetPassword', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.route.query = {};
    h.route.hash = '';
    h.resetPassword.mockResolvedValue({ reset: true });
  });

  it('带 redirect 的找回密码：重置成功后回 /login 并保留 redirect 查询参数', async () => {
    h.route.query = { token: LONG_TOKEN, redirect: '/learning-paths?tab=active' };
    const w = mountReset();
    await submitReset(w);
    expect(h.resetPassword).toHaveBeenCalledWith(LONG_TOKEN, 'NewPass123');
    expect(h.routerReplace).toHaveBeenCalledWith({ path: '/login', query: { redirect: '/learning-paths?tab=active' } });
    expect(h.toastSuccess).toHaveBeenCalledWith('密码已重置，请使用新密码登录');
  });

  it('兼容 hash 中的旧式 token：#token=… 与 #/reset-password?token=…', async () => {
    h.route.query = {};
    h.route.hash = `#token=${LONG_TOKEN}`;
    const w1 = mountReset();
    await submitReset(w1);
    expect(h.resetPassword).toHaveBeenLastCalledWith(LONG_TOKEN, 'NewPass123');
    expect(h.routerReplace).toHaveBeenLastCalledWith('/login');
    w1.unmount();

    h.routerReplace.mockClear();
    h.resetPassword.mockClear();
    h.route.query = { redirect: '/learn/task-1' };
    h.route.hash = `#/reset-password?token=${LONG_TOKEN}&from=mail`;
    const w2 = mountReset();
    await submitReset(w2);
    expect(h.resetPassword).toHaveBeenCalledWith(LONG_TOKEN, 'NewPass123');
    expect(h.routerReplace).toHaveBeenCalledWith({ path: '/login', query: { redirect: '/learn/task-1' } });
  });

  it('query token 优先于 hash，且不会把外部/协议相对 redirect 带入登录页', async () => {
    h.route.query = { token: LONG_TOKEN, redirect: '//evil.example/phish' };
    h.route.hash = '#token=zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz';
    const w = mountReset();
    await submitReset(w);
    expect(h.resetPassword).toHaveBeenCalledWith(LONG_TOKEN, 'NewPass123');
    expect(h.routerReplace).toHaveBeenCalledWith('/login');
  });

  it('短 token 仍显式提示链接无效，不渲染新密码表单也不发请求', async () => {
    h.route.query = { token: 'short-token' };
    const w = mountReset();
    expect(w.find('[role="alert"]').text()).toContain('链接无效或已过期');
    expect(w.find('#reset-new-password').exists()).toBe(false);
    await w.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.resetPassword).not.toHaveBeenCalled();
  });
});