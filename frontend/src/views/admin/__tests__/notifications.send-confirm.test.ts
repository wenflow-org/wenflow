import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import Notifications from '../Notifications.vue';

const {
  askConfirmMock,
  doneConfirmMock,
  failConfirmMock,
  toastSuccessMock,
  listMock,
  sendMock,
  getUsersMock,
} = vi.hoisted(() => ({
  askConfirmMock: vi.fn(async (_opts: { title?: string; message?: string }) => true),
  doneConfirmMock: vi.fn(),
  failConfirmMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  listMock: vi.fn(),
  sendMock: vi.fn(),
  getUsersMock: vi.fn(),
}));

vi.mock('../live', () => ({ errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock('../useConfirm', () => ({
  askConfirm: askConfirmMock,
  doneConfirm: doneConfirmMock,
  failConfirm: failConfirmMock,
}));
vi.mock('@/api/adminApi', () => ({
  adminNotificationsApi: { list: listMock, send: sendMock, markRead: vi.fn(), remove: vi.fn() },
  adminUsersApi: { getUsers: getUsersMock, getUser: vi.fn() },
}));
vi.mock('@/utils/toast', () => ({
  toast: { success: toastSuccessMock, error: vi.fn(), warning: vi.fn() },
}));

const candidates = [
  { id: 'u1', name: '张三', email: 'zhang@example.com', isAdmin: false, isTestAccount: false, isVirtualLearner: false },
  { id: 'a1', name: '系统管理员', email: 'admin@example.com', isAdmin: true, isTestAccount: false, isVirtualLearner: false },
  { id: 't1', name: '测试号', email: 'qa@test.local', isAdmin: false, isTestAccount: true, isVirtualLearner: false },
];

function openSendModal(w: ReturnType<typeof mount>): void {
  (w.vm as unknown as { openSend: () => void }).openSend();
}

function fillTitle(title: string): void {
  const input = document.body.querySelector<HTMLInputElement>('.mk-modal .mk-field__input');
  expect(input).toBeTruthy();
  input!.value = title;
  input!.dispatchEvent(new Event('input', { bubbles: true }));
}

function clickSend(): void {
  const btn = [...document.body.querySelectorAll<HTMLButtonElement>('.mk-modal__foot button')]
    .find((b) => b.textContent?.trim() === '发送');
  expect(btn).toBeTruthy();
  btn!.click();
}

describe('站内通知发送：确认与收件人类型（H-09）', () => {
  beforeEach(() => {
    askConfirmMock.mockClear();
    askConfirmMock.mockResolvedValue(true);
    doneConfirmMock.mockClear();
    failConfirmMock.mockClear();
    toastSuccessMock.mockClear();
    listMock.mockReset();
    listMock.mockResolvedValue({ data: { data: { items: [], pagination: { total: 0 }, unreadTotal: 0 } } });
    sendMock.mockReset();
    sendMock.mockResolvedValue({ data: { data: { sent: 2 } } });
    getUsersMock.mockReset();
    getUsersMock.mockResolvedValue({ data: { data: { users: candidates } } });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('全体发送：二次确认列明真实学习者范围、立即生效与无法整批撤回', async () => {
    const w = mount(Notifications);
    await flushPromises();
    openSendModal(w);
    await nextTick();
    fillTitle('学习周报');
    await nextTick();
    clickSend();
    await flushPromises();
    await nextTick();

    expect(askConfirmMock).toHaveBeenCalledTimes(1);
    const opts = askConfirmMock.mock.calls[0]?.[0] as { title: string; message: string; confirmText: string; busy: boolean };
    expect(opts.title).toBe('发送通知');
    expect(opts.confirmText).toBe('发送');
    expect(opts.busy).toBe(true);
    expect(opts.message).toContain('发送「学习周报」给全体真实学习者（不含管理员、测试/虚拟账号），每人一条。');
    expect(opts.message).not.toContain('确认发送');
    expect(opts.message).toContain('发送后立即生效，无法整批撤回，只能逐条删除。');
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0]?.[0]).toMatchObject({ title: '学习周报', scope: 'all', userId: undefined });
    expect(doneConfirmMock).toHaveBeenCalledTimes(1);
    expect(toastSuccessMock).toHaveBeenCalledWith('已发送给 2 名学习者');
    w.unmount();
  });

  it('定向账号：候选与确认框显示姓名/邮箱/类型，成功 toast 带收件人', async () => {
    const w = mount(Notifications);
    await flushPromises();
    openSendModal(w);
    await nextTick();
    const body = document.body.querySelector('.mk-modal')!;
    const scopeBtn = [...body.querySelectorAll<HTMLButtonElement>('.nt-scope button')]
      .find((b) => b.textContent?.includes('定向账号'));
    expect(scopeBtn).toBeTruthy();
    scopeBtn!.click();
    await nextTick();
    expect(body.textContent).toContain('选择收件人');
    fillTitle('提醒');
    await nextTick();

    const search = body.querySelector<HTMLInputElement>('input[placeholder="搜索用户名 / 邮箱"]');
    expect(search).toBeTruthy();
    search!.value = '测试';
    search!.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 340));
    await flushPromises();
    await nextTick();

    const items = [...document.body.querySelectorAll<HTMLButtonElement>('.nt-candidate')];
    expect(items.length).toBe(3);
    expect(items.map((b) => b.textContent).join(' ')).toContain('管理员');
    expect(items.map((b) => b.textContent).join(' ')).toContain('测试账号');
    expect(items.map((b) => b.textContent).join(' ')).toContain('学习者');
    const adminItem = items.find((b) => b.textContent?.includes('admin@example.com'));
    expect(adminItem).toBeTruthy();
    adminItem!.click();
    await nextTick();
    expect(document.body.querySelector('.mk-modal')!.textContent).toContain('已选收件人：「系统管理员」（admin@example.com · 管理员）');

    clickSend();
    await flushPromises();
    await nextTick();
    const opts = askConfirmMock.mock.calls[0]?.[0] as { message: string };
    expect(opts.message).toContain('发送「提醒」给「系统管理员」（admin@example.com · 管理员）。');
    expect(opts.message).toContain('发送后立即生效，无法整批撤回，只能逐条删除。');
    expect(sendMock.mock.calls[0]?.[0]).toMatchObject({ title: '提醒', scope: 'user', userId: 'a1' });
    expect(toastSuccessMock).toHaveBeenCalledWith('已发送给「系统管理员」（admin@example.com · 管理员）');
    expect(doneConfirmMock).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('取消确认不发送；发送失败走 failConfirm 并保留弹窗显示错误', async () => {
    askConfirmMock.mockResolvedValueOnce(false);
    const w = mount(Notifications);
    await flushPromises();
    openSendModal(w);
    await nextTick();
    fillTitle('不发');
    await nextTick();
    clickSend();
    await flushPromises();
    expect(sendMock).not.toHaveBeenCalled();
    expect(doneConfirmMock).not.toHaveBeenCalled();
    expect(failConfirmMock).not.toHaveBeenCalled();

    askConfirmMock.mockResolvedValueOnce(true);
    sendMock.mockRejectedValueOnce(new Error('网络中断'));
    clickSend();
    await flushPromises();
    await nextTick();
    expect(failConfirmMock).toHaveBeenCalledTimes(1);
    expect(doneConfirmMock).not.toHaveBeenCalled();
    const panel = document.body.querySelector('.mk-modal');
    expect(panel).toBeTruthy();
    expect(panel!.textContent).toContain('网络中断');
    w.unmount();
  });
});
