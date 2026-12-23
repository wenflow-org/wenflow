/**
 * 2026-12-22 r15：开课「正在准备本节内容…」多次撞 20/21s 墙。
 *  - 旧：1s tick 到 20s 就置 initStuck→「加载时间超出预期」+「重新尝试」；点重试/刷新后 boot 重开计时，
 *    新 startSession 撞 409 BUSY 立刻「正在重试」，busy waiter 其实还在等，20s 又撞一次墙；60s 看门狗还会
 *    抛弃原请求自动再开一次。
 *  - 新：20s 起只温和说明「首次准备可能需要 40–60 秒，还在生成，会自动继续…」；90s 才给「重新尝试」，
 *    它只读重新探测/接回在途 initializing 生成（不重开计时、不取消后台生成）；刷新撞 409 继续等既有任务；
 *    只有真正失败（500/非 BUSY 409）或 5 分钟硬上限到点才给错误页。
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

const OPENING = '我们开始吧。先说说你怎么判断一个教学方法适不适合。';
const initDetail = (over: Record<string, unknown> = {}) => ({
  id: 's_init', taskId: 'task_1', status: 'initializing', revision: 0, messages: [], ...over,
});
const activeDetail = (message = OPENING) => ({
  id: 's_init', taskId: 'task_1', status: 'active', revision: 1, pendingCheckpoint: null, knowledgePoints: [],
  messages: [{ role: 'assistant', content: message, timestamp: '2026-12-22T00:00:00.000Z' }],
});
const hist = (id: string, status: string) => ({
  id, subject: '', topic: '', startTime: '2026-12-22T00:00:00.000Z', endTime: null, duration: null, status, messageCount: 0,
});
const busyError = () => Object.assign(new Error('课堂正在启动或结束，请稍后重试'), {
  response: { status: 409, data: { error: { code: 'TEACHING_SESSION_BUSY', message: '课堂正在启动或结束，请稍后重试' } } },
});
const retryButton = (w: ReturnType<typeof mount>) => w.findAll('button').find((b) => b.text().includes('重新尝试'));

async function settle(times = 5) {
  for (let i = 0; i < times; i += 1) await flushPromises();
}
async function mountPage() {
  const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } }, attachTo: document.body });
  await settle(6);
  return w;
}

describe('R15 开课准备卡：慢开场不是失败墙，重试/刷新接回既有生成', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    api.requestGet.mockResolvedValue({ title: '理解函数作用域', pathTitle: 'Python 入门路径', learningPathId: 'lp_1' });
    api.getLatestTaskEvaluation.mockResolvedValue({});
    api.getSessionDetail.mockResolvedValue(initDetail());
    api.getActiveSessions.mockResolvedValue([]);
    api.getHistory.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('慢开场 25s：20s 只温和说明还在生成，不弹墙不亮重试；25s 返回自动就绪', async () => {
    let resolveStart!: (v: unknown) => void;
    api.startSession.mockImplementation(() => new Promise((resolve) => { resolveStart = resolve; }));
    vi.useFakeTimers();
    const w = await mountPage();
    expect(w.text()).toContain('正在准备本节内容');
    expect(w.text()).not.toContain('已等待');

    await vi.advanceTimersByTimeAsync(20_000);
    await settle();
    expect(w.text()).toContain('已等待 20 秒');
    expect(w.text()).toContain('首次准备可能需要 40–60 秒');
    expect(w.text()).toContain('还在生成，会自动继续');
    expect(w.text()).not.toContain('加载时间超出预期');
    expect(w.text()).not.toContain('正在重试');
    expect(retryButton(w), '20s 不应把慢等待当失败给重试').toBeUndefined();

    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(w.text(), '25s 仍未返回也还只是温和说明').not.toContain('加载时间超出预期');
    expect(retryButton(w)).toBeUndefined();

    resolveStart({ sessionId: 's_slow', revision: 1, mode: 'new', opening: { message: '25s 后的开场白。' } });
    await settle(8);
    expect(w.find('textarea.composer__textarea').exists(), '开课后应进入课堂正文').toBe(true);
    expect(w.text()).toContain('25s 后的开场白。');
    expect(w.text()).not.toContain('正在准备本节内容');
    expect(api.startSession).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('慢开场 45s：全程不把等待当失败（不弹墙/不重发），45s 返回自动就绪', async () => {
    let resolveStart!: (v: unknown) => void;
    api.startSession.mockImplementation(() => new Promise((resolve) => { resolveStart = resolve; }));
    vi.useFakeTimers();
    const w = await mountPage();
    await vi.advanceTimersByTimeAsync(44_000);
    await settle();
    expect(w.text()).toContain('已等待 44 秒');
    expect(w.text()).toContain('首次准备可能需要 40–60 秒');
    expect(w.text()).not.toContain('加载时间超出预期');
    expect(w.text()).not.toContain('正在重试');
    expect(retryButton(w)).toBeUndefined();
    expect(api.startSession).toHaveBeenCalledTimes(1);

    resolveStart({ sessionId: 's_slow45', revision: 1, mode: 'new', opening: { message: '45s 后的开场白。' } });
    await settle(8);
    expect(w.find('textarea.composer__textarea').exists()).toBe(true);
    expect(w.text()).toContain('45s 后的开场白。');
    w.unmount();
  });

  it('90s 才亮「重新尝试」；点它只读接回在途 initializing 生成（不立刻重发 startSession、不重置等待、不再撞墙）', async () => {
    api.startSession.mockImplementationOnce(() => new Promise(() => {}));
    api.startSession.mockResolvedValue({ sessionId: 's_init', revision: 1, mode: 'resumed', opening: { message: '接回来的开场白。' } });
    api.getActiveSessions.mockResolvedValue([]);
    api.getHistory.mockResolvedValue([hist('s_init', 'initializing')]);
    let detailCalls = 0;
    api.getSessionDetail.mockImplementation(async () => {
      detailCalls += 1;
      return detailCalls === 1 ? initDetail() : activeDetail('接回来的开场白。');
    });
    vi.useFakeTimers();
    const w = await mountPage();
    await vi.advanceTimersByTimeAsync(89_000);
    await settle();
    expect(retryButton(w), '90s 前不给「重新尝试」').toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(w.text()).toContain('已等待 90 秒');
    expect(w.text()).toContain('已等待较久，可能仍在生成');
    expect(w.text()).not.toContain('加载时间超出预期');
    expect(retryButton(w), '90s 给出口').toBeDefined();

    await retryButton(w)!.trigger('click');
    await settle(8);
    expect(api.startSession, '重新尝试先只读探测，不立刻重打 startSession').toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('正在接回本次生成');
    expect(w.text()).not.toContain('正在重试');
    expect(w.text(), '等待计时不因重试归零').toContain('已等待 90 秒');
    expect(w.text()).not.toContain('加载时间超出预期');

    await vi.advanceTimersByTimeAsync(1_600);
    await settle(10);
    expect(api.startSession, '探测到就绪后自动 resume').toHaveBeenCalledTimes(2);
    expect(w.find('textarea.composer__textarea').exists()).toBe(true);
    expect(w.text()).toContain('接回来的开场白。');
    expect(w.text()).not.toContain('正在准备本节内容');
    w.unmount();
  });

  it('刷新撞 409 BUSY（既有 initializing 在途）：继续等既有任务，20s 只温和提示、不亮「正在重试」，就绪后自动 resume', async () => {
    let ready = false;
    api.startSession.mockImplementation(async () => {
      if (!ready) throw busyError();
      return { sessionId: 's_init', revision: 1, mode: 'resumed', opening: { message: OPENING }, scene: { kind: 'resume', title: '接着上次' } };
    });
    api.getActiveSessions.mockResolvedValue([]);
    api.getHistory.mockResolvedValue([hist('s_init', 'initializing')]);
    api.getSessionDetail.mockImplementation(async () => (ready ? activeDetail() : initDetail()));
    vi.useFakeTimers();
    const w = await mountPage();
    expect(api.startSession).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('正在准备本节内容');
    expect(w.text(), '刷新 409 不应立刻「正在重试」').not.toContain('正在重试');

    await vi.advanceTimersByTimeAsync(20_000);
    await settle(8);
    expect(w.text()).toContain('正在准备本节内容');
    expect(w.text()).toContain('已等待 20 秒');
    expect(w.text()).toContain('首次准备可能需要 40–60 秒');
    expect(w.text()).not.toContain('加载时间超出预期');
    expect(w.text()).not.toContain('正在重试');
    expect(retryButton(w), '刷新接续 20s 不给失败出口').toBeUndefined();

    ready = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await settle(12);
    expect(api.startSession.mock.calls.length, '就绪后应自动 resumed').toBeGreaterThanOrEqual(2);
    expect(w.find('textarea.composer__textarea').exists()).toBe(true);
    expect(w.text()).toContain(OPENING);
    expect(w.text()).not.toContain('本节暂时开不了课');
    w.unmount();
  });

  it('真正失败（500）立即给错误页 + 重新尝试，不误入等待/不自动重发', async () => {
    api.startSession.mockRejectedValue(Object.assign(new Error('模型服务暂不可用，请稍后重试'), {
      response: { status: 500, data: { error: { message: '模型服务暂不可用，请稍后重试' } } },
    }));
    vi.useFakeTimers();
    const w = await mountPage();
    expect(w.text()).toContain('本节暂时开不了课');
    expect(w.text()).toContain('模型服务暂不可用，请稍后重试');
    expect(w.text()).not.toContain('正在准备本节内容');
    expect(retryButton(w)).toBeDefined();
    expect(api.getActiveSessions, '非 BUSY 不进入等待探测').not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(api.startSession).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('模型服务暂不可用，请稍后重试');
    w.unmount();
  });

  it('硬上限 5 分钟才落错误页（不自动重发/不取消）；错误页「重新尝试」可重新开课', async () => {
    let calls = 0;
    api.startSession.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return new Promise(() => {});
      return Promise.resolve({ sessionId: 's_after', revision: 1, mode: 'new', opening: { message: '超时后重试成功。' } });
    });
    vi.useFakeTimers();
    const w = await mountPage();
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(api.startSession, '60s 不再抛弃原请求自动重发').toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('正在准备本节内容');
    await vi.advanceTimersByTimeAsync(240_000);
    await settle(8);
    expect(w.text()).toContain('开课等待超时');
    expect(w.text()).toContain('本节暂时开不了课');
    expect(api.startSession).toHaveBeenCalledTimes(1);
    await retryButton(w)!.trigger('click');
    await settle(8);
    expect(api.startSession).toHaveBeenCalledTimes(2);
    expect(w.find('textarea.composer__textarea').exists()).toBe(true);
    expect(w.text()).toContain('超时后重试成功。');
    w.unmount();
  });
});