/**
 * 2026-12-20 r3 P0：开课「正在准备本节内容…」卡住。
 *  - 开场 LLM 实测 4–46s，旧准备卡没有耗时，60s 才给重试，startSession 的 axios 超时高达 300s。
 *  - 现在：1s 真实计时「已等待 N 秒」；20s 亮「重新尝试」；单次等待 60s 看门狗换一次自动重试；
 *    第二次返回即正常开课（若首次仍在生成，新尝试撞 409 BUSY 由 learningBootBusy 只读等就绪）。```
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
  getActiveSessions: vi.fn().mockResolvedValue([]),
  getHistory: vi.fn().mockResolvedValue([]),
  getFinalization: vi.fn(),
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
    getActiveSessions: api.getActiveSessions,
    getHistory: api.getHistory,
    getFinalization: api.getFinalization,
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

async function settle(times = 5) {
  for (let i = 0; i < times; i += 1) await flushPromises();
}
async function mountPage() {
  const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } }, attachTo: document.body });
  await settle(6);
  return w;
}

describe('P0 开课准备卡：真实耗时 + 更早重试 + 看门狗自动恢复', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    api.requestGet.mockResolvedValue({ title: '理解函数作用域', pathTitle: 'Python 入门路径', learningPathId: 'lp_1' });
    api.getLatestTaskEvaluation.mockResolvedValue({});
    api.getSessionDetail.mockResolvedValue({ revision: 1, messages: [], taskId: 'task_1' });
    api.getActiveSessions.mockResolvedValue([]);
    api.getHistory.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('startSession 挂起：每秒报「已等待 N 秒」，20s 亮重试；返回后正常开课', async () => {
    let resolveStart!: (v: unknown) => void;
    api.startSession.mockImplementation(() => new Promise((resolve) => { resolveStart = resolve; }));

    vi.useFakeTimers();
    const w = await mountPage();
    expect(w.text()).toContain('正在准备本节内容');
    expect(w.text()).not.toContain('已等待');
    expect(w.findAll('button').some((b) => b.text().includes('重新尝试')), '20s 前不亮重试').toBe(false);

    await vi.advanceTimersByTimeAsync(3_000);
    await flushPromises();
    expect(w.text()).toContain('已等待 3 秒');

    await vi.advanceTimersByTimeAsync(17_000);
    await flushPromises();
    expect(w.text()).toContain('已等待 20 秒');
    expect(w.text()).toContain('加载时间超出预期');
    expect(w.findAll('button').some((b) => b.text().includes('重新尝试')), '20s 即应出现「重新尝试」').toBe(true);

    resolveStart({ sessionId: 's_slow', revision: 1, mode: 'new', opening: { message: '我们开始吧。' } });
    await settle(8);
    expect(w.find('textarea.composer__textarea').exists(), '开课后应进入课堂正文').toBe(true);
    expect(w.text()).toContain('我们开始吧。');
    expect(w.text()).not.toContain('正在准备本节内容');
    w.unmount();
    document.body.innerHTML = '';
  });

  it('单次等待 60s 看门狗：自动再试一次 startSession，第二次返回即恢复开课', async () => {
    let calls = 0;
    let resolveSecond!: (v: unknown) => void;
    api.startSession.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return new Promise(() => {});
      return new Promise((resolve) => { resolveSecond = resolve; });
    });

    vi.useFakeTimers();
    const w = await mountPage();
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1_500);
    await settle(4);
    expect(calls, '60s 到点应自动换一次新尝试').toBe(2);
    expect(w.text()).toContain('正在准备本节内容');

    resolveSecond({ sessionId: 's_retry', revision: 1, mode: 'new', opening: { message: '第二次开场白' } });
    await settle(8);
    expect(w.text()).toContain('第二次开场白');
    expect(w.find('textarea.composer__textarea').exists()).toBe(true);
    w.unmount();
    document.body.innerHTML = '';
  });

  it('看门狗连续两次超时 → 明确错误页 + 可重新尝试（不无限空等 300s）', async () => {
    api.startSession.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();
    const w = await mountPage();
    await vi.advanceTimersByTimeAsync(60_000 + 1_500 + 60_000 + 1_500);
    await settle(6);
    expect(api.startSession.mock.calls.length).toBeLessThanOrEqual(3);
    expect(w.text()).toContain('开课等待超时');
    expect(w.findAll('button').some((b) => b.text().includes('重新尝试'))).toBe(true);
    w.unmount();
    document.body.innerHTML = '';
  });
});
