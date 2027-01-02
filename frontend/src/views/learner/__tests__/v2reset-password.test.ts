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

/* 后端重置令牌固定为 64 位十六进制（randomBytes(32).toString('hex')）；PUB-08 起按该形状判定。
   旧夹具用 36 位样例，会被新的形状校验判为无效链接，故同步换成真实形状。 */
const LONG_TOKEN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2';

const RouterLinkStub = {
  props: {
    to: { type: [String, Object], required: true },
    replace: { type: Boolean, default: false },
  },
  template: '<a :href="typeof to === \'string\' ? to : to.path"><slot /></a>',
};

function mountReset(attachTo?: HTMLElement) {
  return mount(V2ResetPassword, {
    ...(attachTo ? { attachTo } : {}),
    global: {
      stubs: {
        V2AuthLayout: { template: '<div><slot /></div>' },
        RouterLink: RouterLinkStub,
        'router-link': RouterLinkStub,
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

  it('20–63 位伪造/截断 token 也显式提示链接无效，不渲染新密码表单（PUB-08）', async () => {
    h.route.query = { token: 'b'.repeat(20) };
    const w = mountReset();
    expect(w.find('[role="alert"]').text()).toContain('链接无效或已过期');
    expect(w.find('#reset-new-password').exists()).toBe(false);
    expect(w.find('h1').text()).toBe('找回密码');
    await w.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(h.resetPassword).not.toHaveBeenCalled();
  });

  it('64 位 token 提交后服务端判失效：错误提示获得焦点（不再落回 BODY，PUB-08）', async () => {
    h.route.query = { token: 'd'.repeat(64) };
    h.resetPassword.mockRejectedValueOnce({ message: '重置链接无效或已过期', status: 400 });
    const w = mountReset(document.body);
    await submitReset(w);
    expect(w.find('[role="alert"]').text()).toContain('重置链接无效或已过期');
    expect(document.activeElement).toBe(w.find('[role="alert"]').element);
    w.unmount();
  });

  it('无 token 时唯一 h1 为「找回密码」；用户名为空时提交按钮 disabled，填入后启用', async () => {
    const w = mountReset();
    expect(w.findAll('h1')).toHaveLength(1);
    expect(w.find('h1').text()).toBe('找回密码');
    const btn = w.find('button[type="submit"]');
    expect(btn.attributes('disabled')).toBeDefined();

    /* PUB-13 回归：空表单一加载就 autofocus，用户直接点走会触发 blur；空字段失焦不再立刻弹红字
       撑高布局导致点击落空，必填错误改由 submit 统一给出（下方用例验证）。 */
    await w.find('#reset-username').trigger('blur');
    expect(w.find('#reset-username-error').exists()).toBe(false);
    await w.find('#reset-username').setValue('demo-user');
    expect(w.find('#reset-username-error').exists()).toBe(false);
    expect(btn.attributes('disabled')).toBeUndefined();

    await w.find('#reset-username').setValue('');
    expect(btn.attributes('disabled')).toBeDefined();
  });

  it('带 token 时唯一 h1 为「设置新密码」；密码为空/不合规/两次不一致均 disabled，合规后启用', async () => {
    h.route.query = { token: LONG_TOKEN };
    const w = mountReset();
    expect(w.findAll('h1')).toHaveLength(1);
    expect(w.find('h1').text()).toBe('设置新密码');
    const btn = w.find('button[type="submit"]');
    expect(btn.attributes('disabled')).toBeDefined();

    await w.find('#reset-new-password').setValue('short');
    await w.find('#reset-confirm-password').setValue('short');
    expect(btn.attributes('disabled')).toBeDefined();
    await w.find('#reset-new-password').trigger('blur');
    expect(w.find('#reset-new-password-error').text()).toBe('密码至少 8 位，且需同时包含字母和数字');

    await w.find('#reset-new-password').setValue('NewPass123');
    expect(btn.attributes('disabled')).toBeDefined();
    await w.find('#reset-confirm-password').trigger('blur');
    expect(w.find('#reset-confirm-password-error').text()).toBe('两次输入的密码不一致');

    await w.find('#reset-confirm-password').setValue('NewPass123');
    expect(w.find('#reset-confirm-password-error').exists()).toBe(false);
    expect(btn.attributes('disabled')).toBeUndefined();
    // 只验证按钮可用，不点提交（不真实改密码）
    expect(h.resetPassword).not.toHaveBeenCalled();
  });

  it('绕过禁用按钮提交空表单仍保留字段校验错误、定位首个错误且不发请求', async () => {
    h.route.query = { token: LONG_TOKEN };
    const w = mountReset(document.body);
    await w.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(w.find('#reset-new-password-error').text()).toBe('请输入新密码');
    expect(w.find('#reset-confirm-password-error').text()).toBe('请再次输入新密码');
    expect(document.activeElement).toBe(w.find('#reset-new-password').element);
    expect(h.resetPassword).not.toHaveBeenCalled();
    w.unmount();

    h.route.query = {};
    const w2 = mountReset();
    await w2.find('form').trigger('submit.prevent');
    await flushPromises();
    expect(w2.find('#reset-username-error').text()).toBe('请输入用户名');
    expect(h.forgotPassword).not.toHaveBeenCalled();
  });

  it('「返回登录」是真 <a href>，保留安全 redirect 且 replace 语义不变', () => {
    h.route.query = { redirect: '/learning-paths?tab=active' };
    const w = mountReset();
    const link = w.find('.switch__link');
    expect(link.element.tagName).toBe('A');
    expect(link.attributes('href')).toBe('/login');
    expect(link.text()).toBe('返回登录');
    const stub = w.findComponent(RouterLinkStub);
    expect(stub.props('to')).toEqual({ path: '/login', query: { redirect: '/learning-paths?tab=active' } });
    expect(stub.props('replace')).toBe(true);
  });
});
