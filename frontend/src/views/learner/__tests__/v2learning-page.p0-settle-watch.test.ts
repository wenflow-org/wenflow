/**
 * 2026-12-20 r2 P0 结算弹窗 × visibilitychange 回归：
 *  - 结算在途（finalizing=true）时切走/切回不得 pause/resume/recover（旧实现切回 resume 撞 STALE →
 *    recoverSession → startSession 在已完成任务上返回 mode='completed' → 走「重新开课」清空整页）；
 *    切回只做只读 detail 对账，结算浮层保持不变。
 *  - 非结算期 resume 失败、startSession 返回 mode='completed' 时也不得清空消息/终态（保留历史并落 completed）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  requestGet: vi.fn(),
  startSession: vi.fn(),
  getSessionDetail: vi.fn(),
  getLatestTaskEvaluation: vi.fn(),
  streamSendMessage: vi.fn(),
  sendMessage: vi.fn(),
  finalizeSessionReliably: vi.fn(),
  pauseSession: vi.fn().mockResolvedValue(1),
  resumeSession: vi.fn(),
  resetSession: vi.fn(),
}));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const askConfirm = vi.hoisted(() => vi.fn(async () => true));

vi.mock('@/utils/api', () => ({
  default: { get: api.requestGet, post: vi.fn() },
  API_BASE_URL: '/api',
}));

vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: {
    startSession: api.startSession,
    startReviewSession: vi.fn(),
    startExtensionSession: vi.fn(),
    getSessionDetail: api.getSessionDetail,
    getLatestTaskEvaluation: api.getLatestTaskEvaluation,
    streamSendMessage: api.streamSendMessage,
    sendMessage: api.sendMessage,
    streamContinueSession: vi.fn(),
    streamSubmitCheckpoint: vi.fn(),
    submitCheckpoint: vi.fn(),
    finalizeSessionReliably: api.finalizeSessionReliably,
    pauseSession: api.pauseSession,
    resumeSession: api.resumeSession,
    resetSession: api.resetSession,
    streamSendPeerMessage: vi.fn(),
    sendPeerMessage: vi.fn(),
  },
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 'task_1' }, query: {} }),
  useRouter: () => router,
}));

vi.mock('@/views/admin/useConfirm', () => ({ askConfirm }));

import V2LearningPage from '../V2LearningPage.vue';

let hiddenFlag = false;
function setHidden(value: boolean) {
  hiddenFlag = value;
  document.dispatchEvent(new Event('visibilitychange'));
}

async function settle(times = 4) {
  for (let i = 0; i < times; i += 1) await flushPromises();
}

async function mountPage() {
  const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } }, attachTo: document.body });
  await settle(6);
  return w;
}

async function clickCompleteAndSettle(w: Awaited<ReturnType<typeof mountPage>>) {
  const btn = w.find('.learn__finishbtn');
  expect(btn.exists(), '顶栏应有「完成本节」结算入口').toBe(true);
  await btn.trigger('click');
  await settle(4);
}

describe('P0 结算弹窗 × visibilitychange', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    hiddenFlag = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenFlag });
    api.requestGet.mockResolvedValue({ title: '理解函数作用域', pathTitle: 'Python 入门路径', learningPathId: 'lp_1' });
    api.getLatestTaskEvaluation.mockResolvedValue({});
    api.getSessionDetail.mockResolvedValue({
      revision: 1,
      pendingCheckpoint: null,
      knowledgePoints: [],
      messages: [{ role: 'assistant', content: '我们开始吧。', timestamp: '2026-12-20T09:39:00.000Z' }],
    });
    api.startSession.mockResolvedValue({ sessionId: 's_watch', revision: 1, mode: 'new', opening: { message: '我们开始吧。' } });
    api.finalizeSessionReliably.mockReturnValue(new Promise(() => {}));
    askConfirm.mockResolvedValue(true);
  });

  afterEach(() => {
    delete (document as unknown as { hidden?: boolean }).hidden;
    document.body.innerHTML = '';
  });

  it('结算在途时切走/切回：不 pause、不 resume、不重新开课；切回只读 detail 对账，结算浮层仍在', async () => {
    const w = await mountPage();
    await clickCompleteAndSettle(w);
    expect(w.find('.settle').exists(), '结算浮层应已出现').toBe(true);
    const detailBefore = api.getSessionDetail.mock.calls.length;
    const startBefore = api.startSession.mock.calls.length;

    setHidden(true);
    await settle(4);
    expect(api.pauseSession, 'finalizing 期间不得 pause（必 409 且打乱结算）').not.toHaveBeenCalled();

    setHidden(false);
    await settle(5);
    expect(api.resumeSession, 'finalizing 期间不得 resume').not.toHaveBeenCalled();
    expect(api.startSession, '不得触发 recoverSession/重新开课').toHaveBeenCalledTimes(startBefore);
    expect(api.getSessionDetail.mock.calls.length, '切回前台应做一次只读 detail 对账').toBeGreaterThan(detailBefore);
    expect(w.find('.settle').exists(), '结算浮层必须保持，不能被切屏清掉').toBe(true);
    expect(w.text()).not.toContain('已重新开课');

    w.unmount();
    document.body.innerHTML = '';
  });

  it('非结算期 resume 失败且 startSession 返回 mode=completed → 保留历史并落 completed，不再清空重开', async () => {
    const w = await mountPage();
    expect(w.findAll('.msg--ai')).toHaveLength(1);
    api.resumeSession.mockRejectedValueOnce(Object.assign(new Error('stale'), { response: { status: 409 } }));
    api.startSession.mockResolvedValueOnce({ sessionId: 's_watch', revision: 5, mode: 'completed', opening: undefined });

    setHidden(true);
    await settle(4);
    setHidden(false);
    await settle(6);

    expect(api.startSession.mock.calls.length, '触发 recoverSession 的 startSession').toBeGreaterThanOrEqual(2);
    expect(w.findAll('.msg--ai'), '旧实现会把消息清空，重新开课只剩空白/开场').toHaveLength(1);
    expect(w.find('.finish').exists(), '服务端已 completed 时应进入完成态').toBe(true);
    expect(w.text()).not.toContain('已重新开课');

    w.unmount();
    document.body.innerHTML = '';
  });
});
