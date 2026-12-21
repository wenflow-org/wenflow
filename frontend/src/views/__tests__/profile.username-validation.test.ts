/**
 * R14 /user/account 行内改用户名：前端校验 + 可访问性 + 保存门禁。
 *
 * 修复前：只有提交后的 toast（空/非法字符），单字符 a 无任何提示且能提交；
 * 保存按钮不看校验/未变更；无 aria-invalid / aria-describedby；无失焦校验。
 * 现与后端 username-policy（trim 后 2–64、Unicode 字母数字/_/-）同规则。
 */
import { nextTick } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const user = {
    name: '123',
    email: '123@wenflow.local',
    xp: 1840,
    level: 5,
    role: 'user',
    createdAt: '2026-12-17T02:00:58.665Z',
    lastLoginAt: '2026-12-21T05:10:47.072Z'
  };
  return {
    user,
    updateProfile: vi.fn(),
    get: vi.fn(async () => ({ data: [] })),
    toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
  };
});

vi.mock('../../stores/user', () => ({
  useUserStore: () => ({
    user: mocks.user,
    fetchProfile: vi.fn(async () => mocks.user),
    updateProfile: mocks.updateProfile
  })
}));
vi.mock('@/utils/api', () => ({ default: { get: mocks.get } }));
vi.mock('@/api/learning', () => ({ learningAPI: { getConceptGraph: vi.fn(async () => ({ nodes: [] })) } }));
vi.mock('@/utils/toast', () => ({ toast: mocks.toast }));
vi.mock('@/components/user/CapabilityShell.vue', () => ({ default: { template: '<div><slot /></div>' } }));

import Profile from '../Profile.vue';

const originalName = '123';

function findSaveButton(wrapper: VueWrapper) {
  const btn = wrapper.findAll('.profile-name-row button').find((b) => b.text().startsWith('保存'));
  if (!btn) throw new Error('未找到保存按钮');
  return btn;
}

async function mountProfile() {
  const wrapper = mount(Profile, {
    global: { stubs: { 'router-link': { props: ['to'], template: '<a :href="to"><slot /></a>' } } }
  });
  await flushPromises();
  return wrapper;
}

async function openEditor(wrapper: VueWrapper) {
  await wrapper.find('button[aria-label="编辑用户名"]').trigger('click');
  await nextTick();
  return wrapper.find('input.profile-name-input');
}

function inlineError(wrapper: VueWrapper): string {
  const el = wrapper.find('#profile-name-error');
  return el.exists() ? el.text() : '';
}

describe('/user/account 行内改用户名校验', () => {
  beforeEach(() => {
    mocks.user.name = originalName;
    mocks.user.email = '123@wenflow.local';
    mocks.updateProfile.mockReset();
    mocks.updateProfile.mockImplementation(async (data: { name: string }) => ({ ...mocks.user, ...data }));
    mocks.get.mockClear();
    mocks.toast.success.mockClear();
    mocks.toast.error.mockClear();
  });

  it('进入编辑：名字合法但未变更 → 保存禁用，无错误，aria 关联提示', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    expect((input.element as HTMLInputElement).value).toBe('123');
    expect(inlineError(wrapper)).toBe('');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeDefined();
    expect(input.attributes('aria-invalid')).toBe('false');
    expect(input.attributes('aria-describedby')).toBe('profile-name-hint');
    expect(wrapper.find('#profile-name-hint').text()).toContain('2–64');
    wrapper.unmount();
  });

  it('空值：输入即显示内联错误（role=alert），aria-invalid/describedby 关联，保存禁用，Enter 不提交并回焦', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    const focusSpy = vi.spyOn(input.element as HTMLInputElement, 'focus');
    await input.setValue('');
    await nextTick();
    expect(inlineError(wrapper)).toBe('用户名不能为空');
    expect(wrapper.find('#profile-name-error').attributes('role')).toBe('alert');
    expect(input.attributes('aria-invalid')).toBe('true');
    expect(input.attributes('aria-describedby')).toBe('profile-name-error');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeDefined();
    await input.trigger('keyup.enter');
    await flushPromises();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    expect(wrapper.find('input.profile-name-input').exists()).toBe(true);
    expect(focusSpy).toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('纯空格：trim 后为空 → 内联错误 + 保存禁用 + 不提交', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    await input.setValue('   ');
    await nextTick();
    expect(inlineError(wrapper)).toBe('用户名不能为空');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeDefined();
    await input.trigger('keyup.enter');
    await flushPromises();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('单字符 a（含首尾空格）：与注册 min(2) 对齐 → 内联错误「用户名至少 2 位」+ 保存禁用', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    await input.setValue('a');
    await nextTick();
    expect(inlineError(wrapper)).toBe('用户名至少 2 位');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeDefined();
    await input.setValue(' a ');
    await nextTick();
    expect(inlineError(wrapper)).toBe('用户名至少 2 位');
    await input.trigger('keyup.enter');
    await flushPromises();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    await input.trigger('keydown.enter');
    await flushPromises();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('非法字符：空格/标点/HTML 被拒绝，内联错误 + 保存禁用', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    for (const bad of ['bad name!', '<script>', 'a@b']) {
      await input.setValue(bad);
      await nextTick();
      expect(inlineError(wrapper)).toBe('用户名仅支持字母、数字、下划线和连字符');
      expect(findSaveButton(wrapper).attributes('disabled')).toBeDefined();
    }
    await input.trigger('keyup.enter');
    await flushPromises();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('最大长度：64 位合法可保存；65 位报错且禁用；64 位可通过 Enter 提交', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    const maxName = 'a'.repeat(64);
    await input.setValue(maxName);
    await nextTick();
    expect(inlineError(wrapper)).toBe('');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeUndefined();
    await input.setValue('a'.repeat(65));
    await nextTick();
    expect(inlineError(wrapper)).toBe('用户名最长 64 位');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeDefined();
    await input.setValue(maxName);
    await nextTick();
    await input.trigger('keyup.enter');
    await flushPromises();
    expect(mocks.updateProfile).toHaveBeenCalledTimes(1);
    expect(mocks.updateProfile).toHaveBeenCalledWith({ name: maxName });
    expect(wrapper.find('input.profile-name-input').exists()).toBe(false);
    expect(wrapper.find('.profile-name-row h2').text()).toBe(maxName);
    wrapper.unmount();
  });

  it('合法变更：trim 后提交，成功后退出编辑并 toast；保存按钮点击与 Enter 等价', async () => {
    const wrapper = await mountProfile();
    let input = await openEditor(wrapper);
    await input.setValue('  alice_01-x  ');
    await nextTick();
    expect(inlineError(wrapper)).toBe('');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeUndefined();
    await findSaveButton(wrapper).trigger('click');
    await flushPromises();
    expect(mocks.updateProfile).toHaveBeenCalledWith({ name: 'alice_01-x' });
    expect(wrapper.find('input.profile-name-input').exists()).toBe(false);
    expect(wrapper.find('.profile-name-row h2').text()).toBe('alice_01-x');
    expect(mocks.toast.success).toHaveBeenCalledWith('用户名已更新');
    // 再来一次：keydown.enter 提交等价
    input = await openEditor(wrapper);
    await input.setValue('  bob-2  ');
    await nextTick();
    await input.trigger('keydown.enter');
    await flushPromises();
    expect(mocks.updateProfile).toHaveBeenLastCalledWith({ name: 'bob-2' });
    expect(wrapper.find('.profile-name-row h2').text()).toBe('bob-2');
    // keyup.enter 同样等价
    input = await openEditor(wrapper);
    await input.setValue('carol-3');
    await nextTick();
    await input.trigger('keyup.enter');
    await flushPromises();
    expect(mocks.updateProfile).toHaveBeenLastCalledWith({ name: 'carol-3' });
    expect(wrapper.find('.profile-name-row h2').text()).toBe('carol-3');
    wrapper.unmount();
  });

  it('合法但未变更（含 trim 后相同）：无错误且保存禁用；Enter 不提交', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    await input.setValue(' 123 ');
    await nextTick();
    expect(inlineError(wrapper)).toBe('');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeDefined();
    await input.trigger('keyup.enter');
    await flushPromises();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('Esc 取消：丢弃非法草稿、清除错误、不提交（仍正常）', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    await input.setValue('a');
    await nextTick();
    expect(inlineError(wrapper)).toBe('用户名至少 2 位');
    await input.trigger('keyup.esc');
    await nextTick();
    expect(wrapper.find('input.profile-name-input').exists()).toBe(false);
    expect(wrapper.find('.profile-name-row h2').text()).toBe(originalName);
    expect(wrapper.find('#profile-name-error').exists()).toBe(false);
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    // keyup.esc 也保持取消
    const input2 = await openEditor(wrapper);
    await input2.setValue('b');
    await nextTick();
    await input2.trigger('keyup.esc');
    await nextTick();
    expect(wrapper.find('input.profile-name-input').exists()).toBe(false);
    expect(wrapper.find('.profile-name-row h2').text()).toBe(originalName);
    wrapper.unmount();
  });

  it('点击取消：非法草稿下（先失焦显示错误）仍可取消，不提交、清除错误', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    await input.setValue('a');
    await nextTick();
    const cancel = wrapper.findAll('.profile-name-row button').find((b) => b.text() === '取消');
    expect(cancel).toBeTruthy();
    await cancel!.trigger('click');
    await nextTick();
    expect(wrapper.find('input.profile-name-input').exists()).toBe(false);
    expect(wrapper.find('.profile-name-row h2').text()).toBe(originalName);
    expect(wrapper.find('#profile-name-error').exists()).toBe(false);
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('失焦：未输入过也校验（历史非法名字）→ 错误出现且保存禁用', async () => {
    mocks.user.name = 'a';
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    expect(inlineError(wrapper)).toBe('');
    await input.trigger('blur');
    await nextTick();
    expect(inlineError(wrapper)).toBe('用户名至少 2 位');
    expect(input.attributes('aria-invalid')).toBe('true');
    expect(findSaveButton(wrapper).attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('服务端拒绝：内联显示错误、保持编辑可重试、焦点回输入；重试成功退出', async () => {
    const wrapper = await mountProfile();
    const input = await openEditor(wrapper);
    const focusSpy = vi.spyOn(input.element as HTMLInputElement, 'focus');
    mocks.updateProfile.mockRejectedValueOnce({ response: { data: { error: { message: '用户名已被占用' } } } });
    await input.setValue('valid-name');
    await nextTick();
    focusSpy.mockClear();
    await findSaveButton(wrapper).trigger('click');
    await flushPromises();
    await nextTick();
    expect(inlineError(wrapper)).toBe('用户名已被占用');
    expect(wrapper.find('input.profile-name-input').exists()).toBe(true);
    expect(wrapper.find('input.profile-name-input').attributes('aria-invalid')).toBe('true');
    expect(focusSpy).toHaveBeenCalled();
    expect(findSaveButton(wrapper).attributes('disabled')).toBeUndefined();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    await findSaveButton(wrapper).trigger('click');
    await flushPromises();
    expect(mocks.updateProfile).toHaveBeenCalledTimes(2);
    expect(wrapper.find('input.profile-name-input').exists()).toBe(false);
    wrapper.unmount();
  });
});
