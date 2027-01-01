/**
 * ACC-07 / ACC-08 / ACC-13（设置页）：
 * - 停用失败：弹窗关闭后危险卡内保留 role=alert 错误、输入框 aria-invalid/aria-describedby、
 *   输入值不清空、焦点回到密码框；
 * - 改密服务端「当前密码不正确」归因到 #pwd-old（字段级错误 + aria-invalid + 焦点），
 *   非字段类服务端错误仍留在卡内 general；
 * - 偏好设置区有外观主题（亮/暗立即生效并写双 key）与通知中心入口。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { post: (...args: unknown[]) => post(...args), get: vi.fn() } }));
const { toast } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}));
const confirmMocks = vi.hoisted(() => ({
  askConfirm: vi.fn(async () => false),
  doneConfirm: vi.fn(),
  failConfirm: vi.fn()
}));
const userStore = vi.hoisted(() => ({ logout: vi.fn(async () => true) }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast }));
vi.mock('@/views/admin/useConfirm', () => confirmMocks);
vi.mock('@/api/userCustom', () => ({
  getUserApiConfig: vi.fn(async () => ({ data: {} })),
  updateUserApiConfig: vi.fn(async () => ({ data: {} })),
  disableUserApiConfig: vi.fn(async () => ({ data: {} })),
  testApiConnection: vi.fn(async () => ({ data: {} })),
  fetchApiModels: vi.fn(async () => ({ data: { models: [] } })),
  getUserMcpConfig: vi.fn(async () => ({ data: { tools: [] } })),
  updateUserMcpConfig: vi.fn(async () => ({ data: {} })),
  executeMcpTool: vi.fn(async () => ({ data: {} }))
}));
vi.mock('@/components/user/CapabilityShell.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('vue-router', () => ({ useRouter: () => router }));
vi.mock('@/stores/user', () => ({ useUserStore: () => userStore }));

import Settings from '../Settings.vue';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../Settings.vue'), 'utf8');
const template = source.slice(0, source.indexOf('<script'));

async function mountSettings() {
  const w = mount(Settings, { attachTo: document.body });
  await flushPromises();
  return w;
}

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: {} });
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('设置页 · 停用失败内联错误（ACC-07）', () => {
  it('服务端 400：错误留在危险卡内（role=alert），输入保留、aria-invalid、焦点回密码框、弹窗关闭', async () => {
    confirmMocks.askConfirm.mockResolvedValueOnce(true);
    post.mockRejectedValueOnce({ response: { data: { error: { message: '密码不正确' } } } });
    const w = await mountSettings();
    const input = w.find<HTMLInputElement>('#deactivate-password');
    await input.setValue('wrongpass');
    await w.find('form.uc-card--danger').trigger('submit');
    await flushPromises();
    await flushPromises();

    const err = w.find('#deactivate-error');
    expect(err.exists()).toBe(true);
    expect(err.attributes('role')).toBe('alert');
    expect(err.text()).toBe('密码不正确');
    expect(w.find('#deactivate-password').attributes('aria-invalid')).toBe('true');
    expect(w.find('#deactivate-password').attributes('aria-describedby')).toBe('deactivate-error');
    expect((w.find<HTMLInputElement>('#deactivate-password').element as HTMLInputElement).value).toBe('wrongpass');
    expect(confirmMocks.failConfirm).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('密码不正确');
    expect(document.activeElement).toBe(w.find('#deactivate-password').element);
    // 输入变化即清除旧错误
    await w.find('#deactivate-password').setValue('wrongpass2');
    expect(w.find('#deactivate-error').exists()).toBe(false);
    w.unmount();
  });
});

describe('设置页 · 改密服务端错误归因（ACC-08）', () => {
  it('PASSWORD_MISMATCH /「当前密码不正确」落到 #pwd-old 字段下并聚焦、标 aria-invalid', async () => {
    post.mockRejectedValueOnce({
      response: { data: { error: { message: '当前密码不正确', code: 'PASSWORD_MISMATCH' } } }
    });
    const w = await mountSettings();
    const inputs = w.findAll<HTMLInputElement>('.pwd-grid input');
    await inputs[0].setValue('wrongpass');
    await inputs[1].setValue('abcd1234');
    await inputs[2].setValue('abcd1234');
    await w.find('form.uc-card--pwd').trigger('submit');
    await flushPromises();
    await flushPromises();

    const oldErr = w.find('#pwd-old-error');
    expect(oldErr.exists()).toBe(true);
    expect(oldErr.text()).toBe('当前密码不正确');
    expect(w.find('#pwd-old').attributes('aria-invalid')).toBe('true');
    expect(w.find('#pwd-old').attributes('aria-describedby')).toBe('pwd-old-error');
    expect(w.find('.uc-card--pwd > .uc-field__error').exists(), '不该再挂到规则说明下方的 general 行').toBe(false);
    expect(document.activeElement).toBe(w.find('#pwd-old').element);
    w.unmount();
  });

  it('非字段类服务端错误仍留在卡内 general 行（role=alert）', async () => {
    post.mockRejectedValueOnce({ response: { data: { error: { message: '服务暂时不可用，请稍后再试' } } } });
    const w = await mountSettings();
    const inputs = w.findAll<HTMLInputElement>('.pwd-grid input');
    await inputs[0].setValue('oldpass');
    await inputs[1].setValue('abcd1234');
    await inputs[2].setValue('abcd1234');
    await w.find('form.uc-card--pwd').trigger('submit');
    await flushPromises();
    await flushPromises();
    const general = w.find('.uc-card--pwd > .uc-field__error');
    expect(general.exists()).toBe(true);
    expect(general.attributes('role')).toBe('alert');
    expect(general.text()).toBe('服务暂时不可用，请稍后再试');
    w.unmount();
  });
});

describe('设置页 · 偏好设置入口（ACC-13）', () => {
  it('渲染外观主题（亮/暗）与通知入口；切暗色写 html data-theme 与双 key', async () => {
    const w = await mountSettings();
    expect(w.text()).toContain('偏好设置');
    expect(w.text()).toContain('外观主题');
    expect(w.text()).toContain('通知与 AI 任务');
    const dark = w.findAll('.pref-seg__btn').find((b) => b.text() === '暗色')!;
    await dark.trigger('click');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('v2_theme')).toBe('dark');
    expect(localStorage.getItem('wenflow-theme')).toBe('dark');
    await w.findAll('.pref-seg__btn').find((b) => b.text() === '亮色')!.trigger('click');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('v2_theme')).toBe('light');
    w.unmount();
  });

  it('「打开通知中心」派发 window 事件', async () => {
    const w = await mountSettings();
    const spy = vi.fn();
    window.addEventListener('wf:open-notif-center', spy);
    await w.find('.pref-open').trigger('click');
    expect(spy).toHaveBeenCalledTimes(1);
    window.removeEventListener('wf:open-notif-center', spy);
    w.unmount();
  });

  it('设置页模板保留账号安全分区与两卡', () => {
    expect(template).toContain('class="settings-sec__title">账号安全');
    expect(template).toContain('class="uc-card uc-card--pwd"');
    expect(template).toContain('class="uc-card uc-card--danger"');
  });
});
