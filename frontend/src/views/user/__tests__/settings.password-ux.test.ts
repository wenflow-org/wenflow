/**
 * 设置页 · 修改密码与注销（2026-11-11 走查）
 *
 * ① 三个密码框校验失败只弹 toast：「哪个框错了」在提示消失后就丢了，焦点也不跟过去。
 *    改为字段下就地报错 + 自动聚焦到出错字段，Enter 可提交，提交中按钮锁住防重复。
 * ② 密码没有可见切换；浏览器密码管理器也认不出当前/新密码（缺 autocomplete）。
 * ③ 注销按钮在密码为空时也能点，点完才报错；危险卡与左侧安全表单视觉上几乎同权。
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
const userStore = vi.hoisted(() => ({ logout: vi.fn(async () => true) }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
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
vi.mock('vue-router', () => ({ useRouter: () => router }));
vi.mock('@/stores/user', () => ({ useUserStore: () => userStore }));

import Settings from '../Settings.vue';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../Settings.vue'), 'utf8');
const template = source.slice(0, source.indexOf('<script'));

async function mountSettings() {
  // 焦点断言要求节点真的在 document 里（默认 mount 是游离节点）
  const w = mount(Settings, { attachTo: document.body });
  await flushPromises();
  return w;
}

function pwdInputs(w: Awaited<ReturnType<typeof mountSettings>>) {
  return w.findAll<HTMLInputElement>('.pwd-grid input');
}

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: {} });
});

describe('设置页：修改密码', () => {
  it('进入页面不自动抢占焦点（2026-12-21 R11：切进设置页不再 focus 当前密码）', async () => {
    const w = await mountSettings();
    expect(document.activeElement).not.toBe(pwdInputs(w)[0].element);
    // 不主动抢焦点：用户还没做任何操作时焦点留在 body（由用户自己决定 Tab / 点击）
    expect(document.activeElement).toBe(document.body);
    w.unmount();
  });

  it('密码框带 autocomplete，密码管理器能区分当前/新密码；改密前说明所有设备会退出', () => {
    expect(template).toContain('autocomplete="current-password"');
    expect(template.match(/autocomplete="new-password"/g)!.length).toBe(2);
    expect(template).toContain('修改后所有设备（含当前设备）会退出登录，需用新密码重新登录。');
  });

  it('每个密码框都能切换可见性，且切换不改变值与校验状态', async () => {
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[1].setValue('abcd1234');
    expect(inputs[1].attributes('type')).toBe('password');

    await w.findAll('.pwd-grid .uc-field__eye')[1].trigger('click');
    expect(inputs[1].attributes('type')).toBe('text');
    expect((inputs[1].element as HTMLInputElement).value).toBe('abcd1234');
    w.unmount();
  });

  it('新密码过短：错误贴在字段下、焦点回到新密码，不发请求', async () => {
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[0].setValue('oldpass');
    await inputs[1].setValue('short');
    await inputs[2].setValue('short');
    await inputs[0].trigger('keydown.enter');
    await flushPromises();

    expect(w.text()).toContain('新密码至少 8 位');
    expect(w.find('#pwd-new-error').attributes('role')).toBe('alert');
    expect(inputs[1].attributes('aria-invalid')).toBe('true');
    expect(inputs[1].attributes('aria-describedby')).toBe('pwd-new-error');
    expect(document.activeElement).toBe(inputs[1].element);
    expect(post).not.toHaveBeenCalled();
    w.unmount();
  });

  it('字母数字不齐：说明缺什么，不发请求', async () => {
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[0].setValue('oldpass');
    await inputs[1].setValue('abcdefgh');
    await inputs[2].setValue('abcdefgh');
    await inputs[0].trigger('keydown.enter');
    await flushPromises();

    expect(w.text()).toContain('新密码需同时包含字母和数字');
    expect(post).not.toHaveBeenCalled();
    w.unmount();
  });

  it('两次新密码不一致：错误落在确认框并聚焦它', async () => {
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[0].setValue('oldpass');
    await inputs[1].setValue('abcd1234');
    await inputs[2].setValue('abcd12345');
    await inputs[0].trigger('keydown.enter');
    await flushPromises();

    expect(w.text()).toContain('两次输入的新密码不一致');
    expect(w.find('#pwd-confirm-error').attributes('role')).toBe('alert');
    expect(inputs[2].attributes('aria-invalid')).toBe('true');
    expect(inputs[2].attributes('aria-describedby')).toBe('pwd-confirm-error');
    expect(document.activeElement).toBe(inputs[2].element);
    expect(post).not.toHaveBeenCalled();
    w.unmount();
  });

  it('校验通过后提交，提交中不重复发请求', async () => {
    let resolvePost: (value: unknown) => void = () => {};
    post.mockReturnValue(new Promise((resolve) => { resolvePost = resolve; }));
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[0].setValue('oldpass');
    await inputs[1].setValue('abcd1234');
    await inputs[2].setValue('abcd1234');

    const submit = w.findAll('button').find((b) => b.text().includes('修改密码'))!;
    await submit.trigger('click');
    await submit.trigger('click');

    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/auth/change-password', {
      oldPassword: 'oldpass',
      newPassword: 'abcd1234'
    });

    resolvePost({ data: {} });
    await flushPromises();
    expect(toast.success).toHaveBeenCalledWith('密码已更新，所有设备已退出登录，请用新密码重新登录');
    expect(userStore.logout).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/login');
    w.unmount();
  });

  it('服务端拒绝时错误留在卡内可见（不是一闪而过的 toast）', async () => {
    post.mockRejectedValue({ response: { data: { error: { message: '当前密码不正确' } } } });
    const w = await mountSettings();
    const inputs = pwdInputs(w);
    await inputs[0].setValue('wrong');
    await inputs[1].setValue('abcd1234');
    await inputs[2].setValue('abcd1234');
    await w.findAll('button').find((b) => b.text().includes('修改密码'))!.trigger('click');
    await flushPromises();

    expect(w.text()).toContain('当前密码不正确');
    expect(w.find('.uc-card--pwd [role="alert"]').text()).toContain('当前密码不正确');
    w.unmount();
  });
});

describe('设置页：停用账号危险区', () => {
  it('密码为空时停用按钮不可点，输入后才可用', async () => {
    const w = await mountSettings();
    const dangerButton = w.findAll('button').find((b) => b.text().includes('停用账号'))!;
    expect(dangerButton.attributes('disabled')).toBeDefined();

    const dangerInput = w.find('input[aria-label="当前密码（确认停用）"]');
    expect(dangerInput.attributes('placeholder')).toBe('输入当前密码确认停用');
    await dangerInput.setValue('oldpass');
    expect(dangerButton.attributes('disabled')).toBeUndefined();
    w.unmount();
  });

  it('危险卡标注会立即退出且可恢复、与常规设置分层（后端是软删，写「不可撤销」会自相矛盾）', () => {
    expect(template).toContain('停用后当前账号会立即退出登录，数据保留；恢复请联系平台管理员。');
    expect(template).toContain('class="danger-tag">可联系管理员恢复');
    expect(template).not.toContain('不可撤销');
    expect(source).toMatch(/\.uc-card--danger \{[^}]*background:\s*color-mix/);
    expect(source).toMatch(/\.uc-card--danger \.uc-card__head h3 \{[^}]*color:\s*var\(--red-ink\)/);
    // 整张危险区的动词统一为「停用」，不能标题停用、输入框/悬停/报错仍写「注销」。
    expect(template).not.toContain('确认注销');
    expect(template).not.toContain('永久注销');
    expect(source).not.toContain('确认注销');
    expect(source).not.toContain('注销失败');
  });

  it('账号安全分区有可见标题', () => {
    expect(template).toContain('class="settings-sec__title">账号安全');
  });
});