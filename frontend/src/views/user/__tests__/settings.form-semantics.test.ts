/**
 * R13 设置页表单语义与无障碍（2026-12-22）：
 * ① 4 个密码框都有 id / name / <label for>（含停用确认框的读屏 label）；
 * ② 「当前密码」补 placeholder「输入当前密码」，与停用确认「输入当前密码确认停用」区分；
 * ③ 修改密码 / 停用账号改成真正的 form + type=submit；Enter 与 submit 都能提交，且不刷新、不重复提交；
 * ④ 「可联系管理员恢复」用通用文案指明联系平台管理员，不保留假邮箱/mailto；标题与按钮统一叫「修改密码」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
const confirmMocks = vi.hoisted(() => ({
  askConfirm: vi.fn(async () => false),
  doneConfirm: vi.fn(),
  failConfirm: vi.fn()
}));
const { toast } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}));
const userStore = vi.hoisted(() => ({ logout: vi.fn(async () => true) }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock('@/utils/api', () => ({ default: { post: (...args: unknown[]) => post(...args), get: vi.fn() } }));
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

async function mountSettings() {
  const w = mount(Settings, { attachTo: document.body });
  await flushPromises();
  return w;
}

function pwdInputs(w: Awaited<ReturnType<typeof mountSettings>>) {
  return w.findAll<HTMLInputElement>('.pwd-grid input');
}

function enter(el: Element): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  el.dispatchEvent(ev);
  return ev;
}

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: {} });
  document.body.innerHTML = '';
});

describe('R13 设置页：密码框语义与 placeholder', () => {
  it('4 个密码框都有 id / name，且各自关联到一个 label', async () => {
    const w = await mountSettings();
    const inputs = w.findAll<HTMLInputElement>('input.uc-field__input');
    expect(inputs.map((i) => i.attributes('id'))).toEqual([
      'pwd-old', 'pwd-new', 'pwd-confirm', 'deactivate-password'
    ]);
    expect(inputs.map((i) => i.attributes('name'))).toEqual([
      'oldPassword', 'newPassword', 'confirmPassword', 'deactivatePassword'
    ]);
    const expectedLabels = ['当前密码', '新密码', '确认新密码', '当前密码（确认停用）'];
    inputs.forEach((input, i) => {
      expect(input.element.labels?.length, `第 ${i + 1} 个密码框缺 label`).toBe(1);
      expect(input.element.labels?.[0].textContent).toContain(expectedLabels[i]);
      expect(input.element.labels?.[0].getAttribute('for')).toBe(input.attributes('id'));
    });
    // 三个改密 label 的 for 指向对应输入框
    for (const id of ['pwd-old', 'pwd-new', 'pwd-confirm']) {
      expect(w.find(`label[for="${id}"]`).exists()).toBe(true);
    }
    expect(w.find('label.visually-hidden[for="deactivate-password"]').exists()).toBe(true);
    w.unmount();
  });

  it('当前密码 placeholder 为「输入当前密码」，与停用确认的 placeholder 区分', async () => {
    const w = await mountSettings();
    const [oldPwd, newPwd, confirmPwd] = pwdInputs(w);
    expect(oldPwd.attributes('placeholder')).toBe('输入当前密码');
    expect(oldPwd.attributes('placeholder')).not.toContain('确认停用');
    expect(newPwd.attributes('placeholder')).toBe('输入新密码');
    expect(confirmPwd.attributes('placeholder')).toBe('再输入一次');
    const danger = w.find<HTMLInputElement>('#deactivate-password');
    expect(danger.attributes('placeholder')).toBe('输入当前密码确认停用');
    expect(danger.attributes('aria-label')).toBe('当前密码（确认停用）');
    // 眼睛切换与 label 文案保留
    expect(w.find('.pwd-grid .uc-field__eye').attributes('aria-label')).toBe('显示当前密码');
    w.unmount();
  });
});

describe('R13 设置页：form 语义、Enter 提交与防重复', () => {
  it('修改密码卡是 form，标题与提交按钮统一叫「修改密码」', async () => {
    const w = await mountSettings();
    const form = w.find('form.uc-card--pwd');
    expect(form.exists()).toBe(true);
    expect(form.attributes('novalidate')).toBeDefined();
    expect(form.attributes('aria-labelledby')).toBe('pwd-title');
    expect(w.find('#pwd-title').text()).toBe('修改密码');
    const submit = form.find<HTMLButtonElement>('button[type="submit"]');
    expect(submit.exists()).toBe(true);
    expect(submit.text()).toBe('修改密码');
    expect(form.text()).not.toContain('更新密码');
    w.unmount();
  });

  it('停用账号卡是 form + submit；恢复说明为通用文案，不保留假邮箱/mailto', async () => {
    const w = await mountSettings();
    const form = w.find('form.uc-card--danger');
    expect(form.exists()).toBe(true);
    expect(form.attributes('novalidate')).toBeDefined();
    const submit = form.find<HTMLButtonElement>('button[type="submit"]');
    expect(submit.exists()).toBe(true);
    expect(submit.text()).toBe('停用账号');
    expect(w.find('.danger-tag').text()).toBe('可联系管理员恢复');
    expect(w.find('#danger-desc').text()).toBe('停用后当前账号会立即退出登录，数据保留；恢复请联系平台管理员。');
    // 不再保留硬编码管理员邮箱 / 假 mailto 链接
    expect(w.find('.uc-card--danger a').exists()).toBe(false);
    expect(w.find('.uc-card--danger a[href^="mailto:"]').exists()).toBe(false);
    expect(form.text()).not.toContain('@');
    expect(form.html()).not.toContain('mailto:');
    w.unmount();
  });

  it('当前密码框按 Enter：阻止原生默认提交，走同一校验且只处理一次', async () => {
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[0].setValue('oldpass');
    await inputs[1].setValue('short');
    await inputs[2].setValue('short');
    const ev = enter(inputs[0].element);
    await flushPromises();
    expect(ev.defaultPrevented).toBe(true);
    expect(w.text()).toContain('新密码至少 8 位');
    expect(post).not.toHaveBeenCalled();
    w.unmount();
  });

  it('校验通过后按 Enter 只发一次请求', async () => {
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[0].setValue('oldpass');
    await inputs[1].setValue('abcd1234');
    await inputs[2].setValue('abcd1234');
    const ev = enter(inputs[1].element);
    await flushPromises();
    expect(ev.defaultPrevented).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/auth/change-password', {
      oldPassword: 'oldpass',
      newPassword: 'abcd1234'
    });
    expect(userStore.logout).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/login');
    w.unmount();
  });

  it('form submit（点击提交按钮）走同一处理器；提交中重复 submit 不重复发请求', async () => {
    let resolvePost: (value: unknown) => void = () => {};
    post.mockReturnValue(new Promise((resolve) => { resolvePost = resolve; }));
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[0].setValue('oldpass');
    await inputs[1].setValue('abcd1234');
    await inputs[2].setValue('abcd1234');
    const form = w.find('form.uc-card--pwd');
    await form.trigger('submit');
    await form.trigger('submit');
    expect(post).toHaveBeenCalledTimes(1);
    resolvePost({ data: {} });
    await flushPromises();
    expect(toast.success).toHaveBeenCalledWith('密码已更新，所有设备已退出登录，请用新密码重新登录');
    expect(userStore.logout).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/login');
    w.unmount();
  });

  it('停用确认框按 Enter：空密码只提示不弹确认；有密码时弹确认且阻止默认提交', async () => {
    const w = await mountSettings();
    const danger = w.find<HTMLInputElement>('#deactivate-password');
    enter(danger.element);
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith('请输入当前密码以确认停用');
    expect(confirmMocks.askConfirm).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();

    await danger.setValue('oldpass');
    const ev = enter(danger.element);
    await flushPromises();
    expect(ev.defaultPrevented).toBe(true);
    expect(confirmMocks.askConfirm).toHaveBeenCalledTimes(1);
    expect(confirmMocks.askConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '停用账号',
      message: '停用后当前账号会立即退出登录；数据保留，需要管理员操作才能恢复。',
      confirmText: '停用',
      danger: true,
      busy: true,
    }));
    expect(post).not.toHaveBeenCalled();
    w.unmount();
  });

  it('确认停用后提交停用、退出登录并跳转登录页', async () => {
    confirmMocks.askConfirm.mockResolvedValueOnce(true);
    const w = await mountSettings();
    await w.find<HTMLInputElement>('#deactivate-password').setValue('oldpass');
    await w.find('form.uc-card--danger').trigger('submit');
    await flushPromises();
    expect(post).toHaveBeenCalledWith('/users/me/deactivate', { password: 'oldpass' });
    expect(userStore.logout).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/login');
    w.unmount();
  });
});
