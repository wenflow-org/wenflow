/**
 * R13-A/B/C 行为回归（真实组件 + 真实 useGoalConversation，mock 掉网络与用户 store）：
 *  A. 点快捷词只预填并聚焦输入框，不自动发请求；可编辑后再发送。
 *  B. 会话已早推 id 后停止：文案按真实会话状态显示「已创建的对话保留」，不是「未创建会话」。
 *  C. 深链 / 「继续规划」恢复期间先显示骨架，不闪入口页（停止方块 + 指向自身的「上次规划」横幅）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';

const apiMock = vi.hoisted(() => ({
  streamStartGoalConversation: vi.fn(),
  streamReplyGoalConversation: vi.fn(),
  streamRegenerateGoalConversation: vi.fn(),
  startGoalConversation: vi.fn(),
  replyGoalConversation: vi.fn(),
  regenerateGoalConversation: vi.fn(),
  getGoalConversation: vi.fn(),
  deleteGoalConversation: vi.fn()
}));
vi.mock('@/api/goalConversation', () => apiMock);
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ hasSession: true, user: { id: 'u_r13' } }) }));

import V2GoalConversation from '../V2GoalConversation.vue';
import { useGoalLive } from '../useGoalLive';
import { GOAL_SCENE_POOL } from '../goal-conversation/useGoalScenes';
import { toast } from '@/utils/toast';

const UID = 'u_r13';
function envelope(cid = 'gc_1') {
  return {
    userVisible: '官方回复',
    internal: { core: { conversationId: cid, stage: 'understanding', confidence: 0.5, isCompleted: false }, ext: { goalConversation: { understanding: {}, quickReplies: [] } } },
    renderHints: { quickReplies: [] },
    schemaVersion: 'agent-output-v1',
    meta: { source: 'test', timestamp: new Date().toISOString(), messages: [] }
  };
}
function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/goal-conversation/:conversationId?', name: 'V2GoalConversation', component: { template: '<div />' } }]
  });
}
let wrapper: VueWrapper | null = null;
let router: ReturnType<typeof makeRouter>;

async function mountPage(path: string) {
  router = makeRouter();
  await router.push(path);
  await router.isReady();
  wrapper = mount(V2GoalConversation, {
    attachTo: document.body,
    global: {
      plugins: [router],
      stubs: { V2Nav: true, V2Footer: true, MaterialUploadArea: true, GoalInfoPanel: true, GoalProposalOverlay: true }
    }
  });
  await nextTick();
  return wrapper;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('user', JSON.stringify({ id: UID }));
  vi.clearAllMocks();
  useGoalLive().reset();
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.restoreAllMocks();
  useGoalLive().reset();
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('R13-A：快捷词只预填，不替用户发送', () => {
  it('点任意快捷词/换一批：不发请求、输入框得到 seed、焦点在输入框且可编辑；编辑后发送才 POST', async () => {
    const w = await mountPage('/goal-conversation');
    const cards = w.findAll('.scene-card');
    expect(cards.length).toBe(3);
    const seedByTitle = new Map(GOAL_SCENE_POOL.map((s) => [s.title, s.seed]));
    // 换一批：只换展示，不发请求、不改输入框
    await w.find('.cards-nav__btn').trigger('click');
    await nextTick();
    expect(apiMock.streamStartGoalConversation).not.toHaveBeenCalled();
    expect((w.find('#goal-entry-input').element as HTMLTextAreaElement).value).toBe('');
    // 三颗快捷词逐个点：只填入对应卡片的 seed
    for (let i = 0; i < 3; i += 1) {
      const card = w.findAll('.scene-card')[i];
      const title = card.find('strong').text();
      await card.trigger('click');
      await nextTick();
      const ta = w.find('#goal-entry-input').element as HTMLTextAreaElement;
      expect(ta.value).toBe(seedByTitle.get(title));
      expect(document.activeElement).toBe(ta);
      expect(ta.disabled).toBe(false);
      expect(ta.readOnly).toBe(false);
      expect(apiMock.streamStartGoalConversation).not.toHaveBeenCalled();
      expect(w.find('.work').exists()).toBe(false);
    }
    // 可编辑：改文案后再发送，只发一次，内容为编辑后的文本
    await w.find('#goal-entry-input').setValue('我自己改过的目标描述');
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(envelope('gc_sent'));
    await w.find('.composer__send').trigger('click');
    await flushPromises();
    await nextTick();
    expect(apiMock.streamStartGoalConversation).toHaveBeenCalledTimes(1);
    expect(apiMock.streamStartGoalConversation.mock.calls[0][0]).toBe('我自己改过的目标描述');
    expect(router.currentRoute.value.params.conversationId).toBe('gc_sent');
  });
});

describe('R13-C：恢复已有会话先骨架，不闪入口态', () => {
  it('深链已有 conversationId：GET 未回期间只有骨架，没有入口页/停止方块/自身「上次规划」横幅', async () => {
    localStorage.setItem('v2_goal_cid:' + UID, 'gc_deep');
    let resolveGet: (v: unknown) => void = () => undefined;
    apiMock.getGoalConversation.mockImplementationOnce(() => new Promise((resolve) => { resolveGet = resolve; }));
    const w = await mountPage('/goal-conversation/gc_deep');
    await nextTick();
    expect(apiMock.getGoalConversation).toHaveBeenCalledWith('gc_deep');
    expect(w.find('.goal-hydrating').exists()).toBe(true);
    expect(w.find('.goal-hydrating').text()).toContain('正在恢复上次的规划');
    expect(w.find('.entry').exists()).toBe(false);
    expect(w.find('.scene-card').exists()).toBe(false);
    expect(w.find('.composer__send--stop').exists()).toBe(false);
    expect(w.find('.resume').exists()).toBe(false);
    expect(w.find('.work').exists()).toBe(false);
    resolveGet(envelope('gc_deep'));
    await flushPromises();
    await nextTick();
    expect(w.find('.goal-hydrating').exists()).toBe(false);
    expect(w.find('.work').exists()).toBe(true);
    expect(w.find('.entry').exists()).toBe(false);
  });

  it('点「继续规划 ›」：立即切骨架，不出现入口页 + 停止方块 + 指向自身的恢复横幅', async () => {
    localStorage.setItem('v2_goal_cid:' + UID, 'gc_resume');
    const w = await mountPage('/goal-conversation');
    expect(w.find('.entry').exists()).toBe(true);
    expect(w.find('.resume').exists()).toBe(true);
    expect(w.find('.composer__send--stop').exists()).toBe(false);
    let resolveGet: (v: unknown) => void = () => undefined;
    apiMock.getGoalConversation.mockImplementationOnce(() => new Promise((resolve) => { resolveGet = resolve; }));
    await w.find('.resume').trigger('click');
    await nextTick();
    expect(w.find('.goal-hydrating').exists()).toBe(true);
    expect(w.find('.entry').exists()).toBe(false);
    expect(w.find('.resume').exists()).toBe(false);
    expect(w.find('.composer__send--stop').exists()).toBe(false);
    resolveGet(envelope('gc_resume'));
    await flushPromises();
    await nextTick();
    expect(w.find('.work').exists()).toBe(true);
    expect(w.find('.goal-hydrating').exists()).toBe(false);
  });
});

describe('R13-B：停止文案依据真实会话', () => {
  it('早推 conversationId 后点停止：显示对话保留 + 查看最新进展，不是未创建会话', async () => {
    const w = await mountPage('/goal-conversation');
    await w.find('#goal-entry-input').setValue('我想系统学习概率论与贝叶斯思维');
    apiMock.streamStartGoalConversation.mockImplementationOnce((_t: string, _o: unknown, handlers: { onConversation?: (cid: string) => void; signal?: AbortSignal }) => {
      handlers.onConversation?.('gc_early');
      return new Promise((_resolve, reject) => {
        handlers.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError', cancelled: true })));
      });
    });
    await w.find('.composer__send').trigger('click');
    await flushPromises();
    await nextTick();
    expect(w.find('.composer__send--stop').exists()).toBe(true);
    await w.find('.composer__send--stop').trigger('click');
    await flushPromises();
    await new Promise((r) => setTimeout(r, 20));
    await nextTick();
    const bar = w.find('.errorbar');
    expect(bar.exists()).toBe(true);
    expect(bar.text()).toContain('已创建的对话保留');
    expect(bar.text()).toContain('查看最新进展');
    expect(bar.text()).not.toContain('未创建会话');
    expect(bar.text()).toContain('后台可能仍在继续生成');
    expect(w.find('.errorbar__retry').text()).toBe('查看最新进展');
  });
});

describe('GL-03：恢复失败不再停在坏 URL / 只弹顶部 toast', () => {
  it('坏 cid：清掉地址栏坏 id、入口内联错误条 + 重试；重试按原 cid 重新拉取', async () => {
    const toastSpy = vi.spyOn(toast, 'error');
    apiMock.getGoalConversation.mockRejectedValueOnce({ status: 404 });
    const w = await mountPage('/goal-conversation/gc_missing_404');
    await flushPromises();
    await nextTick();
    expect(apiMock.getGoalConversation).toHaveBeenCalledWith('gc_missing_404');
    expect(w.find('.work').exists()).toBe(false);
    expect(w.find('.entry').exists()).toBe(true);
    expect(router.currentRoute.value.params.conversationId).toBeUndefined();
    const bar = w.find('.errorbar--resume');
    expect(bar.exists()).toBe(true);
    expect(bar.text()).toContain('原会话不存在或已被删除');
    expect(bar.find('.errorbar__retry').text()).toBe('重试');
    expect(toastSpy).not.toHaveBeenCalled();
    toastSpy.mockRestore();

    apiMock.getGoalConversation.mockResolvedValueOnce(envelope('gc_missing_404'));
    await bar.find('.errorbar__retry').trigger('click');
    await flushPromises();
    await nextTick();
    expect(apiMock.getGoalConversation).toHaveBeenLastCalledWith('gc_missing_404');
    expect(w.find('.work').exists()).toBe(true);
    expect(router.currentRoute.value.params.conversationId).toBe('gc_missing_404');
  });
});
