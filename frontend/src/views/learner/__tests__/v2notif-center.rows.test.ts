/**
 * 通知面板行语义 / 默认页签（2026-11-11 用户侧走查）
 *
 * ① 有未读通知时，铃铛默认落在「通知」页签（此前只要存在已完成 AI 任务就落 AI 任务，
 *    未读通知被藏在后面）。
 * ② 有目标链接的通知行才带 button 语义与 ›；没有链接的是纯信息行，不再渲染 role=button
 *    （避免键盘焦点落进死行）。
 * ③ 已完成 AI 任务行只在 metadata 给出 pathId/taskId 时才可点，否则保持记录形态。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const learning = vi.hoisted(() => ({ getPathsOverview: vi.fn() }));
const aiTeaching = vi.hoisted(() => ({ getActiveSessions: vi.fn() }));
const getAgentLogs = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));

vi.mock('@/utils/api', () => ({ default: api, API_BASE_URL: '/api' }));
vi.mock('@/api/learning', () => ({ learningAPI: learning }));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: aiTeaching }));
vi.mock('@/api/userCustom', () => ({ getAgentLogs }));
vi.mock('@/views/admin/live', () => ({ timeAgo: () => '刚刚' }));
vi.mock('@/utils/toast', () => ({ toast }));
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>();
  return { ...actual, useRouter: () => ({ push: vi.fn() }), useRoute: () => ({ path: '/library' }) };
});

import V2NotifCenter from '../V2NotifCenter.vue';

const NOTIFS = [
  {
    id: 'n1', title: '学习路径已生成', body: '点这里查看新路径', kind: 'path',
    link: '/learning-path/p1', isRead: false, createdAt: '2026-11-11T08:00:00Z'
  },
  {
    id: 'n2', title: '系统维护提醒', body: '本周日凌晨维护', kind: 'system',
    link: null, isRead: true, createdAt: '2026-11-10T08:00:00Z'
  }
];

async function mountCenter(attachTo?: HTMLElement) {
  const linkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' };
  const w = mount(V2NotifCenter, {
    attachTo,
    global: { stubs: { 'router-link': linkStub, RouterLink: linkStub } }
  });
  await flushPromises();
  await flushPromises();
  return w;
}

describe('V2NotifCenter 通知行与默认页签', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockImplementation((url: string, cfg?: { params?: { limit?: number } }) => {
      if (String(url).includes('/notifications')) {
        if (cfg?.params?.limit === 1) return Promise.resolve({ data: { unread: 1 } });
        return Promise.resolve({
          data: { items: NOTIFS, pagination: { total: NOTIFS.length }, unread: 1 }
        });
      }
      return Promise.resolve({ data: {} });
    });
    api.post.mockResolvedValue({ data: {} });
    learning.getPathsOverview.mockResolvedValue([]);
    aiTeaching.getActiveSessions.mockResolvedValue([]);
    getAgentLogs.mockResolvedValue({
      data: {
        logs: [{
          id: 'L1', agentId: 'path-agent', success: true, calledAt: '2026-11-11T07:00:00Z',
          metadata: JSON.stringify({ pathId: 'p1', subject: '多元积分' })
        }]
      }
    });
  });

  it('铃铛闭合时不拉调用日志，打开面板才懒加载（每页挂载不再付 55KB/1.1s）', async () => {
    const w = await mountCenter();
    expect(getAgentLogs).not.toHaveBeenCalled();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    expect(getAgentLogs).toHaveBeenCalledTimes(1);
  });

  it('有未读通知时默认打开「通知」页签', async () => {
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();

    const tabs = w.findAll('.nc__tab');
    expect(tabs[0].classes()).toContain('nc__tab--on');
    expect(tabs[0].text()).toContain('1 未读');
    expect(w.text()).toContain('学习路径已生成');
  });

  it('通知标题统一单行省略，完整标题仍在文本与 title 里', async () => {
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();

    const row = w.findAll('.nc__item').find((r) => r.text().includes('学习路径已生成'))!;
    const title = row.find('.nc__item-main strong');
    expect(title.classes()).toContain('notice-title');
    expect(title.attributes('title')).toBe('学习路径已生成');
    expect(title.text()).toBe('学习路径已生成');
  });

  it('有链接的通知行是 button 语义并带 ›；无链接行不进焦点序列', async () => {
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();

    const rows = w.findAll('.nc__item');
    const linked = rows.find((r) => r.text().includes('学习路径已生成'))!;
    const plain = rows.find((r) => r.text().includes('系统维护提醒'))!;
    expect(linked.attributes('role')).toBe('button');
    expect(linked.attributes('tabindex')).toBe('0');
    expect(linked.find('.nc__item-go').exists()).toBe(true);
    expect(plain.attributes('role'), '无目标的通知不该装成按钮').toBeUndefined();
    expect(plain.attributes('tabindex')).toBeUndefined();
    expect(plain.find('.nc__item-go').exists()).toBe(false);
  });

  it('AI 任务行有 pathId 时可点进路径，且默认收起面向开发者的「全部调用日志」出口', async () => {
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();

    const link = w.find('.nc__task-content--link');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toContain('/learning-path/p1');
    expect(w.find('.nc__all-logs').exists()).toBe(false);
  });

  it('全部已读：提交中禁用并显示进度；失败提示且未读状态不丢', async () => {
    let rejectPost!: (reason?: unknown) => void;
    api.post.mockImplementationOnce(() => new Promise((_, reject) => { rejectPost = reject; }));
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    const button = w.find('.nc__readall');
    expect(button.text()).toBe('全部已读');
    await button.trigger('click');
    await flushPromises();
    expect(button.attributes('disabled')).toBeDefined();
    expect(button.text()).toBe('标记已读中…');

    rejectPost(new Error('network'));
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith('标记已读失败，未读状态没有保存，请重试。');
    expect(w.find('.nc__readall').attributes('disabled')).toBeUndefined();
    expect(w.find('.nc__readall').text()).toBe('全部已读');
    expect(w.find('.nc__tab').text()).toContain('1 未读');
    expect(w.findAll('.nc__item--unread').length).toBe(1);
  });

  it('单条通知：成功后才标已读；失败提示本条仍为未读', async () => {
    api.get.mockImplementation((url: string, cfg?: { params?: { limit?: number } }) => {
      if (String(url).includes('/notifications')) {
        if (cfg?.params?.limit === 1) return Promise.resolve({ data: { unread: 1 } });
        return Promise.resolve({
          data: {
            items: [{ id: 'n9', title: '未读公告', body: '正文', kind: 'system', link: null, isRead: false, createdAt: '2026-11-11T08:00:00Z' }],
            pagination: { total: 1 },
            unread: 1,
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    api.post.mockRejectedValueOnce(new Error('network'));
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    const row = w.findAll('.nc__item').find((r) => r.text().includes('未读公告'))!;
    expect(row.classes()).toContain('nc__item--unread');
    await row.trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/notifications/n9/read');
    expect(toast.error).toHaveBeenCalledWith('标记已读失败，本条仍为未读，请重试。');
    expect(w.findAll('.nc__item--unread').length).toBe(1);
    expect(w.find('.nc__tab').text()).toContain('1 未读');

    api.post.mockResolvedValueOnce({ data: {} });
    await w.findAll('.nc__item').find((r) => r.text().includes('未读公告'))!.trigger('click');
    await flushPromises();
    expect(w.findAll('.nc__item--unread').length).toBe(0);
    expect(w.find('.nc__readall').exists()).toBe(false);
  });

  it('× 同级的操作有明确文本（title/aria-label 说「移除」）', async () => {
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();

    const x = w.find('.nc__task-dismiss');
    expect(x.attributes('title')).toBe('移除');
    expect(x.attributes('aria-label')).toBe('移除这条动态');
  });

  it('路径行用主题名，内部调用次数与逐条流水不上屏', async () => {
    learning.getPathsOverview.mockResolvedValue([{ id: 'p1', title: '多元积分' }]);
    getAgentLogs.mockResolvedValue({
      data: {
        logs: [{
          id: 'L2', agentId: 'skill:path-planning', success: true,
          calledAt: '2026-11-11T07:00:00Z',
          metadata: JSON.stringify({ pathId: 'p1', conversationId: 'gc1' }),
          groupCount: 13,
          groupItems: [{ id: 'L2a', agentId: 'path-agent', calledAt: '2026-11-11T07:00:00Z', success: true }]
        }]
      }
    });
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();

    expect(w.text()).toContain('多元积分');
    expect(w.text(), '内部阶段次数不该透传给学习者').not.toContain('共 13 次');
    expect(w.find('.nc__task-times').exists()).toBe(false);
    expect(w.find('.nc__task-expand').exists(), '内部流水不再提供展开入口').toBe(false);
    expect(w.find('.nc__task-content--link').attributes('href')).toContain('/learning-path/p1');
  });

  it('失败记录归入「未完成」并标「已中断」，可点回目标对话', async () => {
    getAgentLogs.mockResolvedValue({
      data: {
        logs: [
          {
            id: 'L3', agentId: 'skill:goal-conversation', success: false,
            calledAt: '2026-11-11T07:10:00Z',
            metadata: JSON.stringify({ conversationId: 'gc9' })
          },
          {
            id: 'L4', agentId: 'path-agent', success: true,
            calledAt: '2026-11-11T07:00:00Z',
            metadata: JSON.stringify({ pathId: 'p1', subject: '多元积分' })
          }
        ]
      }
    });
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();

    const labels = w.findAll('.nc__section-label').map((e) => e.text());
    expect(labels).toContain('未完成 · 1 条');
    expect(labels).toContain('已完成 · 1 条');
    const failedRow = w.findAll('.nc__task').find((r) => r.text().includes('已中断'))!;
    expect(failedRow.text()).toContain('已中断');
    expect(failedRow.find('.nc__task-content--link').attributes('href')).toBe('/goal-conversation/gc9');
  });

  it('日志接口失败时给错误态与重试，不读成「暂无 AI 任务」', async () => {
    getAgentLogs.mockRejectedValue(new Error('boom'));
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();

    expect(w.text()).toContain('AI 任务记录加载失败');
    expect(w.find('.nc__empty--error .nc__retry').exists()).toBe(true);
    expect(w.text()).not.toContain('暂无 AI 任务');
  });

  it('加载更多时被点的 .nc__more 被 loading 移出 DOM，点外关闭不应误关面板', async () => {
    const page = (from: number) => Array.from({ length: 10 }, (_, i) => ({
      id: `n${from + i}`, title: `通知 ${from + i}`, body: '正文', kind: 'system',
      link: null, isRead: true, createdAt: '2026-11-11T08:00:00Z'
    }));
    api.get.mockImplementation((url: string, cfg?: { params?: { page?: number; limit?: number } }) => {
      if (String(url).includes('/notifications')) {
        if (cfg?.params?.limit === 1) return Promise.resolve({ data: { unread: 1 } });
        return Promise.resolve({
          data: { items: (cfg?.params?.page ?? 1) === 1 ? page(0) : page(10), pagination: { total: 20 }, unread: 1 }
        });
      }
      return Promise.resolve({ data: {} });
    });
    const w = await mountCenter(document.body);
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    expect(w.find('.nc__panel').exists()).toBe(true);
    expect(w.find('.nc__more').exists()).toBe(true);

    // 真实浏览器里 Vue 的 loading 更新会在目标事件与 document 冒泡监听之间移除 .nc__more；
    // 这里用 root 冒泡监听移除被点的子元素，模拟“事件路径已固定、e.target 已脱离 DOM”。
    const more = w.find('.nc__more').element as HTMLElement;
    const root = w.find('.nc').element as HTMLElement;
    const inner = document.createElement('span');
    more.appendChild(inner);
    root.addEventListener('click', () => inner.remove(), { once: true });
    inner.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    await flushPromises();
    await flushPromises();
    expect(w.find('.nc__panel').exists(), '加载更多不应把面板关掉').toBe(true);

    // 真正的点外仍然关闭（不能为了修这个问题把文档点击全吞掉）
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.click();
    await flushPromises();
    expect(w.find('.nc__panel').exists()).toBe(false);
    outside.remove();
    w.unmount();
  });

  it('同一任务的多次课堂回合合并成一条并标次数，不再一屏 8 条同名记录', async () => {
    const turns = Array.from({ length: 8 }, (_, i) => ({
      id: `T${i}`, agentId: 'skill:teaching-turn', success: true,
      calledAt: new Date(Date.UTC(2026, 10, 11, 7, i)).toISOString(),
      metadata: JSON.stringify({ taskId: 'st_shared', sessionId: 'sess-1' }),
    }));
    getAgentLogs.mockResolvedValue({ data: { logs: turns } });
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();

    const rows = w.findAll('.nc__feed .nc__task');
    expect(rows, '8 条同任务回合应只为 1 条').toHaveLength(1);
    expect(rows[0].text()).toContain('课堂互动处理');
    expect(rows[0].find('.nc__task-count').text()).toBe('8 次');
    expect(rows[0].find('.nc__task-content').attributes('href')).toBe('/learn/st_shared');
    expect(w.text()).toContain('已完成 · 1 条');
  });

  it('不同任务分开合并；失败回合仍逐条留在「未完成」里', async () => {
    const turn = (id: string, taskId: string, success: boolean) => ({
      id, agentId: 'skill:teaching-turn', success, calledAt: '2026-11-11T07:00:00Z',
      metadata: JSON.stringify({ taskId, sessionId: 'sess-1' }),
    });
    getAgentLogs.mockResolvedValue({ data: { logs: [
      turn('A1', 'st_a', true), turn('A2', 'st_a', true),
      turn('B1', 'st_b', true), turn('B2', 'st_b', true), turn('B3', 'st_b', true),
      turn('A3', 'st_a', false),
    ] } });
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();

    const labels = w.findAll('.nc__section-label').map((e) => e.text());
    expect(labels).toContain('未完成 · 1 条');
    expect(labels).toContain('已完成 · 2 条');
    const rows = w.findAll('.nc__feed .nc__task');
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.text().includes('已中断'))).toHaveLength(1);
    const doneCounts = rows
      .filter((r) => !r.text().includes('已中断'))
      .map((r) => r.find('.nc__task-count').text())
      .sort();
    expect(doneCounts).toEqual(['2 次', '3 次']);
  });

  it('移除合并后的课堂记录后，重开面板（重新拉日志）也不再出现', async () => {
    getAgentLogs.mockResolvedValue({ data: { logs: [
      { id: 'C1', agentId: 'skill:teaching-turn', success: true, calledAt: '2026-11-11T07:00:00Z', metadata: JSON.stringify({ taskId: 'st_c' }) },
      { id: 'C2', agentId: 'skill:teaching-turn', success: true, calledAt: '2026-11-11T07:01:00Z', metadata: JSON.stringify({ taskId: 'st_c' }) },
    ] } });
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();
    expect(w.findAll('.nc__feed .nc__task')).toHaveLength(1);
    await w.find('.nc__task-dismiss').trigger('click');
    await flushPromises();
    expect(w.findAll('.nc__feed .nc__task')).toHaveLength(0);
    await w.find('.nc__bell').trigger('click');
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    if (w.findAll('.nc__tab').length && !w.findAll('.nc__tab')[1].classes().includes('nc__tab--on')) {
      await w.findAll('.nc__tab')[1].trigger('click');
      await flushPromises();
    }
    expect(w.findAll('.nc__feed .nc__task')).toHaveLength(0);
  });

  /** 2026-12-21 R11：/library 点开铃铛，加载前停「通知」，0 条通知加载完也不能自动跳「AI 任务」。
      首次打开稳定停在通知空态；只有用户手动切 tab，或显式 ?notifTab= 深链才改变落点。 */
  it('0 条站内通知 + 有 AI 任务内容：首次打开稳定停在通知空态，加载完不自动跳 AI 任务', async () => {
    api.get.mockImplementation((url: string, cfg?: { params?: { limit?: number } }) => {
      if (String(url).includes('/notifications')) {
        if (cfg?.params?.limit === 1) return Promise.resolve({ data: { unread: 0 } });
        return Promise.resolve({ data: { items: [], pagination: { total: 0 }, unread: 0 } });
      }
      return Promise.resolve({ data: {} });
    });
    aiTeaching.getActiveSessions.mockResolvedValue([
      { sessionId: 's_paused', subject: '心理学', topic: '五大流派', status: 'paused', startTime: '2026-11-11T07:00:00Z', messageCount: 3, lastActiveAt: '2026-11-11T07:30:00Z', activity: 'active' },
    ]);
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    await flushPromises();
    await flushPromises();
    // 等异步的课堂/记录/通知刷新全部落定：仍停在「通知」
    await new Promise((resolve) => setTimeout(resolve, 30));
    await flushPromises();
    expect(w.findAll('.nc__tab')[0].classes()).toContain('nc__tab--on');
    expect(w.text()).toContain('暂无通知');
    expect(w.text()).not.toContain('可继续的课堂');
    expect(w.text()).not.toContain('五大流派');

    // 用户手动切到 AI 任务后才看到课堂；关掉重开仍尊重用户的手动选择
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();
    expect(w.findAll('.nc__tab')[1].classes()).toContain('nc__tab--on');
    expect(w.text()).toContain('五大流派');
    await w.find('.nc__bell').trigger('click');
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    expect(w.findAll('.nc__tab')[1].classes(), '重开不得按内容把用户手动选的页签改掉').toContain('nc__tab--on');
  });

  it('深链 ?notifTab=tasks 首次打开直接落 AI 任务；之后用户手动切回通知，重开保持通知', async () => {
    window.history.replaceState({}, '', '/library?notifTab=tasks');
    try {
      const w = await mountCenter();
      await w.find('.nc__bell').trigger('click');
      await flushPromises();
      await flushPromises();
      expect(w.findAll('.nc__tab')[1].classes()).toContain('nc__tab--on');
      await w.findAll('.nc__tab')[0].trigger('click');
      await flushPromises();
      await w.find('.nc__bell').trigger('click');
      await w.find('.nc__bell').trigger('click');
      await flushPromises();
      expect(w.findAll('.nc__tab')[0].classes(), '用户手动选择优先于深链').toContain('nc__tab--on');
    } finally {
      window.history.replaceState({}, '', '/library');
    }
  });
});
