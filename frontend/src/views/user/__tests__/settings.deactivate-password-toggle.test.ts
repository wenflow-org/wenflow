/**
 * R12 · C 端设置页「停用账号」危险区密码框补「显示/隐藏」切换。
 * 复用修改密码区的 .uc-field__pwd / .uc-field__eye 样式与显隐模式：
 * type 在 password/text 间切换、值不变、aria-label/title 同步、type=button 不提交。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/utils/api', () => ({ default: { post: (...args: unknown[]) => post(...args), get: vi.fn() } }));
const { toast } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}));
vi.mock('@/utils/toast', () => ({ toast }));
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

import Settings from '../Settings.vue';

async function mountSettings() {
  const w = mount(Settings, { attachTo: document.body });
  await flushPromises();
  return w;
}

function dangerInput(w: Awaited<ReturnType<typeof mountSettings>>) {
  return w.find('input[aria-label="当前密码（确认停用）"]');
}

function dangerEye(w: Awaited<ReturnType<typeof mountSettings>>) {
  return w.find('.uc-card--danger .uc-field__eye');
}

function dangerSubmit(w: Awaited<ReturnType<typeof mountSettings>>) {
  return w.findAll('button').find((b) => b.text().includes('停用账号'))!;
}

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: {} });
});

describe('R12 设置页 · 停用账号密码显示切换', () => {
  it('默认隐藏：type=password，眼睛按钮为 type=button，带显示态 aria-label 与 title', async () => {
    const w = await mountSettings();
    const input = dangerInput(w);
    expect(input.exists()).toBe(true);
    expect(input.attributes('type')).toBe('password');
    expect(input.attributes('autocomplete')).toBe('current-password');
    // 复用修改密码区的显隐容器/按钮样式
    expect(w.find('.uc-card--danger .uc-field__pwd .uc-field__eye').exists()).toBe(true);
    const eye = dangerEye(w);
    expect(eye.attributes('type')).toBe('button');
    expect(eye.text()).toBe('显示');
    expect(eye.attributes('aria-label')).toBe('显示停用确认密码');
    expect(eye.attributes('title')).toBe('显示停用确认密码');
    w.unmount();
  });

  it('点击切换：password ↔ text，aria-label/title/文案同步，值不变，按钮可用态不变，不发请求', async () => {
    const w = await mountSettings();
    const input = dangerInput(w);
    const eye = dangerEye(w);
    await input.setValue('oldpass');
    expect(dangerSubmit(w).attributes('disabled')).toBeUndefined();

    await eye.trigger('click');
    expect(input.attributes('type')).toBe('text');
    expect((input.element as HTMLInputElement).value).toBe('oldpass');
    expect(eye.text()).toBe('隐藏');
    expect(eye.attributes('aria-label')).toBe('隐藏停用确认密码');
    expect(eye.attributes('title')).toBe('隐藏停用确认密码');
    expect(dangerSubmit(w).attributes('disabled')).toBeUndefined();
    expect(post).not.toHaveBeenCalled();

    await eye.trigger('click');
    expect(input.attributes('type')).toBe('password');
    expect((input.element as HTMLInputElement).value).toBe('oldpass');
    expect(eye.text()).toBe('显示');
    expect(eye.attributes('aria-label')).toBe('显示停用确认密码');
    expect(eye.attributes('title')).toBe('显示停用确认密码');
    expect(post).not.toHaveBeenCalled();
    w.unmount();
  });

  it('危险区切换与修改密码区互不影响：不改变改密输入 type/值，不触发校验或停用提交', async () => {
    const w = await mountSettings();
    const pwdInputs = w.findAll('.pwd-grid input');
    await pwdInputs[0].setValue('current-pass');
    await dangerInput(w).setValue('deactivate-pass');

    await dangerEye(w).trigger('click');
    expect(pwdInputs[0].attributes('type')).toBe('password');
    expect((pwdInputs[0].element as HTMLInputElement).value).toBe('current-pass');
    expect((dangerInput(w).element as HTMLInputElement).value).toBe('deactivate-pass');
    expect(w.findAll('.uc-field__error').length).toBe(0);
    expect(post).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    w.unmount();
  });
});
