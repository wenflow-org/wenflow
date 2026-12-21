/**
 * R13：通知铃铛空态的「去学习台」出口——当前已在 /dashboard 时隐藏这个原地链接，
 * 两个空态（通知 / AI 任务）都保留「查看学习路径」；其它页面仍保留两个出口。
 * 另验证同一挂载实例上 SPA 路由切换时出口会跟着恢复（route 是响应式依赖）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const learning = vi.hoisted(() => ({ getPathsOverview: vi.fn() }));
const aiTeaching = vi.hoisted(() => ({ getActiveSessions: vi.fn() }));
const getAgentLogs = vi.hoisted(() => vi.fn());
const routeHolder = vi.hoisted(() => ({ current: { path: '/dashboard' } as { path: string } }));

vi.mock('@/utils/api', () => ({ default: api, API_BASE_URL: '/api' }));
vi.mock('@/api/learning', () => ({ learningAPI: learning }));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: aiTeaching }));
vi.mock('@/api/userCustom', () => ({ getAgentLogs }));
vi.mock('@/views/admin/live', () => ({ timeAgo: () => '刚刚' }));
vi.mock('@/views/user/settings-features', () => ({ SHOW_USER_AGENT_LOGS: false }));
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>();
  return { ...actual, useRouter: () => ({ push: vi.fn() }), useRoute: () => routeHolder.current };
});

import V2NotifCenter from '../V2NotifCenter.vue';

const linkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' };

async function mountCenter() {
  const w = mount(V2NotifCenter, { global: { stubs: { 'router-link': linkStub, RouterLink: linkStub } } });
  await flushPromises();
  await flushPromises();
  return w;
}
async function openNotif(w: Awaited<ReturnType<typeof mountCenter>>) {
  await w.find('.nc__bell').trigger('click');
  await flushPromises();
  await flushPromises();
}
async function openTasks(w: Awaited<ReturnType<typeof mountCenter>>) {
  await openNotif(w);
  await w.findAll('.nc__tab')[1].trigger('click');
  await flushPromises();
}

function links(w: Awaited<ReturnType<typeof mountCenter>>) {
  return w.findAll('.nc__empty-links a').map((a) => ({ text: a.text(), href: a.attributes('href') }));
}

describe('R13 通知中心空态出口', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeHolder.current = reactive({ path: '/dashboard' });
    api.get.mockImplementation((url: string, cfg?: { params?: { limit?: number } }) => {
      if (String(url).includes('/notifications')) {
        if (cfg?.params?.limit === 1) return Promise.resolve({ data: { unread: 0 } });
        return Promise.resolve({ data: { items: [], pagination: { total: 0 }, unread: 0 } });
      }
      return Promise.resolve({ data: {} });
    });
    api.post.mockResolvedValue({ data: {} });
    learning.getPathsOverview.mockResolvedValue([]);
    aiTeaching.getActiveSessions.mockResolvedValue([]);
    getAgentLogs.mockResolvedValue({ data: { logs: [] } });
  });

  it('/dashboard：通知空态隐藏「去学习台」，保留「查看学习路径」', async () => {
    const w = await mountCenter();
    await openNotif(w);
    expect(w.text()).toContain('暂无通知');
    expect(links(w)).toEqual([{ text: '查看学习路径', href: '/learning-paths' }]);
    expect(w.find('.nc__empty-links').text()).not.toContain('去学习台');
  });

  it('/dashboard：AI 任务空态隐藏「去学习台」，保留「查看学习路径」', async () => {
    const w = await mountCenter();
    await openTasks(w);
    expect(w.text()).toContain('暂无 AI 任务');
    expect(links(w)).toEqual([{ text: '查看学习路径', href: '/learning-paths' }]);
    expect(w.find('.nc__empty-links').text()).not.toContain('去学习台');
  });

  it('其它页面（/library）：通知空态仍保留「去学习台」与「查看学习路径」', async () => {
    routeHolder.current.path = '/library';
    const w = await mountCenter();
    await openNotif(w);
    expect(w.text()).toContain('暂无通知');
    expect(links(w)).toEqual([
      { text: '去学习台', href: '/dashboard' },
      { text: '查看学习路径', href: '/learning-paths' },
    ]);
  });

  it('其它页面（/library）：AI 任务空态仍保留「去学习台」与「查看学习路径」', async () => {
    routeHolder.current.path = '/library';
    const w = await mountCenter();
    await openTasks(w);
    expect(w.text()).toContain('暂无 AI 任务');
    expect(links(w)).toEqual([
      { text: '去学习台', href: '/dashboard' },
      { text: '查看学习路径', href: '/learning-paths' },
    ]);
  });

  it('同一挂载实例：SPA 从 /dashboard 切到 /library，已打开的空态恢复「去学习台」', async () => {
    const w = await mountCenter();
    await openNotif(w);
    expect(links(w)).toEqual([{ text: '查看学习路径', href: '/learning-paths' }]);
    routeHolder.current.path = '/library';
    await nextTick();
    expect(links(w)).toEqual([
      { text: '去学习台', href: '/dashboard' },
      { text: '查看学习路径', href: '/learning-paths' },
    ]);
    routeHolder.current.path = '/dashboard';
    await nextTick();
    expect(links(w)).toEqual([{ text: '查看学习路径', href: '/learning-paths' }]);
  });
});
