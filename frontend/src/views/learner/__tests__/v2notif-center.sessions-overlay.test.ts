/**
 * ACC-01 / ACC-02 / ACC-03 / ACC-10（通知面板）：
 * - 「可继续的课堂」行是可点击/可键盘进入的 button，点击解析 taskId 后进入 /learn/:taskId；
 * - 已超时课堂单独成档并默认折叠（≤2 条时展开），不再把运行中/已完成挤出首屏；
 * - 带 link 的通知行 Enter/Space 都能激活；
 * - ≤1023.98px 打开面板时挂遮罩、锁背景滚动，点遮罩关闭并恢复；
 * - 设置页「打开通知中心」经 window 事件唤起面板。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const learning = vi.hoisted(() => ({ getPathsOverview: vi.fn() }));
const aiTeaching = vi.hoisted(() => ({ getActiveSessions: vi.fn(), getSessionDetail: vi.fn() }));
const logs = vi.hoisted(() => ({ getAgentLogs: vi.fn() }));
const push = vi.hoisted(() => vi.fn(async () => true));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));

vi.mock('@/utils/api', () => ({ default: api, API_BASE_URL: '/api' }));
vi.mock('@/api/learning', () => ({ learningAPI: learning }));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: aiTeaching }));
vi.mock('@/api/userCustom', () => ({ getAgentLogs: logs.getAgentLogs }));
vi.mock('@/utils/toast', () => ({ toast }));
vi.mock('@/views/admin/live', () => ({ timeAgo: () => '刚刚' }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push }), useRoute: () => ({ path: '/library' }) }));

import V2NotifCenter from '../V2NotifCenter.vue';

const ACTIVE = { sessionId: 's_1', subject: '英语', topic: '时态与语态', status: 'active', startTime: '2026-11-03T09:05:00.000Z', messageCount: 7, lastActiveAt: '2026-11-03T09:40:00.000Z' };
const PAUSED = { sessionId: 's_p', subject: '心理学', topic: '五大流派', status: 'paused', startTime: '2026-11-03T08:00:00.000Z', messageCount: 3, lastActiveAt: '2026-11-03T09:00:00.000Z' };
const TIMEOUT = (n: number) => ({ sessionId: 's_t' + n, subject: '物理', topic: '超时课' + n, status: 'timeout', startTime: '2026-11-02T08:00:00.000Z', messageCount: 8, lastActiveAt: '2026-11-03T01:00:00.000Z' });

async function mountCenter() {
  const w = mount(V2NotifCenter, { global: { stubs: { 'router-link': { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
  await flushPromises();
  await flushPromises();
  return w;
}
async function openTasks(w: Awaited<ReturnType<typeof mountCenter>>) {
  await w.find('.nc__bell').trigger('click');
  await flushPromises();
  await w.findAll('.nc__tab')[1].trigger('click');
  await flushPromises();
}

let mqMatches = false;
const originalMatchMedia = window.matchMedia;
function setNarrow(matches: boolean) {
  mqMatches = matches;
  window.matchMedia = vi.fn().mockImplementation(() => ({
    get matches() { return mqMatches; },
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  vi.clearAllMocks();
  setNarrow(false);
  api.get.mockResolvedValue({ data: { items: [], pagination: { total: 0 }, unread: 0 } });
  api.post.mockResolvedValue({ data: {} });
  learning.getPathsOverview.mockResolvedValue([]);
  logs.getAgentLogs.mockResolvedValue({ data: [] });
  aiTeaching.getActiveSessions.mockResolvedValue([]);
  aiTeaching.getSessionDetail.mockResolvedValue({ id: 's_1', taskId: 'task_1' });
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  document.querySelectorAll('.v2-page').forEach((el) => el.remove());
  document.documentElement.style.overflow = '';
  document.body.style.overflow = '';
});

describe('V2NotifCenter · 可继续的课堂（ACC-01 / ACC-03）', () => {
  it('进行中/已暂停是可点击的 button；已超时单独成档且 >2 条时默认折叠', async () => {
    aiTeaching.getActiveSessions.mockResolvedValue([ACTIVE, PAUSED, TIMEOUT(1), TIMEOUT(2), TIMEOUT(3)]);
    const w = await mountCenter();
    await openTasks(w);

    expect(w.text()).toContain('可继续的课堂');
    const currentRows = w.findAll('.nc__task--link');
    expect(currentRows).toHaveLength(2);
    expect(currentRows[0].element.tagName).toBe('BUTTON');
    expect(currentRows[0].attributes('aria-label')).toBe('继续课堂：时态与语态');
    expect(w.text()).toContain('最近的课堂 · 已超时 3 条');
    expect(w.text()).not.toContain('超时课1');

    await w.find('.nc__toggle').trigger('click');
    await flushPromises();
    expect(w.findAll('.nc__task--link')).toHaveLength(5);
    expect(w.text()).toContain('超时课1');
    expect(w.find('.nc__toggle').text()).toBe('收起');
    w.unmount();
  });

  it('点击课堂行：解析 taskId 后进入 /learn/:taskId 并关闭面板；解析不到落到学习历史', async () => {
    aiTeaching.getActiveSessions.mockResolvedValue([ACTIVE]);
    const w = await mountCenter();
    await openTasks(w);
    await w.find('.nc__task--link').trigger('click');
    await flushPromises();
    expect(aiTeaching.getSessionDetail).toHaveBeenCalledWith('s_1');
    expect(push).toHaveBeenCalledWith('/learn/task_1');
    expect(w.find('.nc__panel').exists()).toBe(false);

    aiTeaching.getSessionDetail.mockResolvedValueOnce(null);
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();
    await w.find('.nc__task--link').trigger('click');
    await flushPromises();
    expect(push).toHaveBeenLastCalledWith('/user/learning-history');
    w.unmount();
  });

  it('解析 taskId 失败时 toast 提示，不导航', async () => {
    aiTeaching.getActiveSessions.mockResolvedValue([ACTIVE]);
    aiTeaching.getSessionDetail.mockRejectedValueOnce(new Error('boom'));
    const w = await mountCenter();
    await openTasks(w);
    await w.find('.nc__task--link').trigger('click');
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith('无法打开课堂，请稍后重试');
    expect(push).not.toHaveBeenCalled();
    w.unmount();
  });

  it('已超时 ≤2 条时默认展开（少量不藏）', async () => {
    aiTeaching.getActiveSessions.mockResolvedValue([TIMEOUT(1), TIMEOUT(2)]);
    const w = await mountCenter();
    await openTasks(w);
    expect(w.findAll('.nc__task--link')).toHaveLength(2);
    expect(w.text()).not.toContain('可继续的课堂');
    expect(w.text()).toContain('最近的课堂 · 已超时 2 条');
    w.unmount();
  });
});

describe('V2NotifCenter · 通知行键盘（ACC-10）', () => {
  it('带 link 的通知行按 Space 与 Enter 一样跳转并关闭面板', async () => {
    api.get.mockImplementation((url: string, cfg?: { params?: { limit?: number } }) => {
      if (String(url).includes('/notifications')) {
        if (cfg?.params?.limit === 1) return Promise.resolve({ data: { unread: 1 } });
        return Promise.resolve({ data: { items: [{ id: 'n1', title: '路径已生成', body: '查看', kind: 'path', link: '/learning-path/p1', isRead: false, createdAt: '2026-11-11T08:00:00Z' }], pagination: { total: 1 }, unread: 1 } });
      }
      return Promise.resolve({ data: {} });
    });
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    const row = w.find('.nc__item--link');
    expect(row.attributes('role')).toBe('button');
    await row.trigger('keydown.space');
    await flushPromises();
    expect(push).toHaveBeenCalledWith('/learning-path/p1');
    expect(w.find('.nc__panel').exists()).toBe(false);
    w.unmount();
  });
});

describe('V2NotifCenter · 移动端遮罩与滚动锁（ACC-02）', () => {
  it('窄屏打开面板：显示遮罩、锁 .v2-page 滚动；点遮罩关闭并恢复', async () => {
    setNarrow(true);
    const page = document.createElement('div');
    page.className = 'v2-page';
    document.body.appendChild(page);
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await nextTick();

    expect(w.find('.nc__backdrop').exists()).toBe(true);
    expect(page.classList.contains('v2-page--overlay-lock')).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');

    await w.find('.nc__backdrop').trigger('click');
    await flushPromises();
    await nextTick();
    expect(w.find('.nc__panel').exists()).toBe(false);
    expect(page.classList.contains('v2-page--overlay-lock')).toBe(false);
    expect(document.body.style.overflow).toBe('');
    expect(document.documentElement.style.overflow).toBe('');
    w.unmount();
  });

  it('桌面档（>1023.98px）不锁滚动、不显示遮罩', async () => {
    setNarrow(false);
    const page = document.createElement('div');
    page.className = 'v2-page';
    document.body.appendChild(page);
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await nextTick();
    expect(w.find('.nc__backdrop').exists()).toBe(true); // DOM 存在，但 CSS 在桌面档 display:none
    expect(page.classList.contains('v2-page--overlay-lock')).toBe(false);
    expect(document.body.style.overflow).toBe('');
    w.unmount();
  });

  it('设置页偏好入口经 window 事件唤起面板', async () => {
    const w = await mountCenter();
    expect(w.find('.nc__panel').exists()).toBe(false);
    window.dispatchEvent(new CustomEvent('wf:open-notif-center'));
    // 组件故意把打开延后到本轮点击冒泡结束（setTimeout 0），避免 onDocClick 把刚开的浮层当成点外；
    // flushPromises 走 setImmediate，会先于 0ms timer 完成，这里显式等一拍计时器。
    await new Promise((resolve) => setTimeout(resolve, 10));
    await flushPromises();
    await nextTick();
    expect(w.find('.nc__panel').exists()).toBe(true);
    w.unmount();
  });

  it('设置页入口唤起面板：Esc 关闭后焦点回到唤起按钮，而不是顶栏铃铛', async () => {
    const btn = document.createElement('button');
    btn.className = 'pref-open';
    document.body.appendChild(btn);
    btn.focus();
    const w = await mountCenter();
    window.dispatchEvent(new CustomEvent('wf:open-notif-center'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    await flushPromises();
    await nextTick();
    expect(w.find('.nc__panel').exists()).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    await nextTick();
    await nextTick();
    expect(w.find('.nc__panel').exists()).toBe(false);
    expect(document.activeElement).toBe(btn);
    w.unmount();
    btn.remove();
  });
});
