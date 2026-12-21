/**
 * #111 空 delta 击穿停滞看门狗回归（2026-10-20）：
 *
 * 看门狗口径是「90s 无**可见**进展即中止」。旧实现把任意 delta（含空文本）都当进展——
 * 网关吐一个空 chunk 心跳就能永久喂住看门狗：AI 气泡是空的、无失败提示、发送键一直
 * 卡「停止生成」，用户只能刷新（刷新后服务端已完成的回复才出现）。
 *
 * 钉住：空 delta 不建气泡、不喂狗；90s 到点真正 abort，落「回复超时」失败气泡并复位发送键。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  requestGet: vi.fn(),
  startSession: vi.fn(),
  getSessionDetail: vi.fn(),
  getLatestTaskEvaluation: vi.fn(),
  streamSendMessage: vi.fn(),
  sendMessage: vi.fn(),
  pauseSession: vi.fn().mockResolvedValue(1),
}));

vi.mock('@/utils/api', () => ({
  default: { get: api.requestGet, post: vi.fn() },
  API_BASE_URL: '/api',
}));

vi.mock('@/api/aiTeaching', () => ({
  createTeachingIdempotencyKey: (scope: string) => `test-${scope}`,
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
    finalizeSessionReliably: vi.fn(),
    pauseSession: api.pauseSession,
    resumeSession: vi.fn(),
    resetSession: vi.fn(),
    streamSendPeerMessage: vi.fn(),
    sendPeerMessage: vi.fn(),
  },
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 'task_1' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import V2LearningPage from '../V2LearningPage.vue';

async function mountPage() {
  const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } } });
  await flushPromises();
  await flushPromises();
  await flushPromises();
  return w;
}

describe('#111 空 delta 不喂停滞看门狗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    api.requestGet.mockResolvedValue({
      title: '理解函数作用域',
      pathTitle: 'Python 入门路径',
      learningPathId: 'lp_1',
    });
    api.getLatestTaskEvaluation.mockResolvedValue({});
    api.startSession.mockResolvedValue({
      sessionId: 's_stall',
      revision: 1,
      mode: 'new',
      opening: { message: '我们开始吧。' },
    });
  });

  it('空文本 delta 不建气泡也不重置看门狗；240s 到点中止，持续同步窗口耗尽后落「回复超时」', async () => {
    const w = await mountPage();

    let onDeltaRef: ((t: string) => void) | null = null;
    let streamSignal: AbortSignal | null = null;
    api.streamSendMessage.mockImplementation((_sid: string, _text: string, _rev: number, handlers: { onDelta: (t: string) => void; signal?: AbortSignal }) => {
      onDeltaRef = handlers.onDelta;
      streamSignal = handlers.signal ?? null;
      // 模拟真实 fetch：signal 中止即 reject（AbortError），不 abort 就永远挂起
      return new Promise((_resolve, reject) => {
        handlers.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    });

    await w.find('.composer__textarea').setValue('第五条消息');
    // 看门狗在 doSend 里同步创建：fake timers 必须先于发送启用
    vi.useFakeTimers();
    await w.find('.composer__textarea').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(onDeltaRef).toBeTruthy();
    expect(w.find('.composer__send--stop').exists(), '发送中显示停止键').toBe(true);

    try {
      // t=239s：网关吐空 chunk（旧实现此刻会建出空气泡并把看门狗续命）
      await vi.advanceTimersByTimeAsync(239_000);
      onDeltaRef!('');
      await flushPromises();
      // 未建内容气泡：typing 指示器仍在（若建了气泡，指示器会被 v-if 撤掉）
      expect(w.find('.msg__bubble--typing').exists(), '空 delta 不得建空气泡').toBe(true);

      // t=241s：看门狗到点（2026-12-20 r2 起 240s，高于后端回合预算；未被空 delta 续命）
      await vi.advanceTimersByTimeAsync(2_000);
      expect(streamSignal!.aborted, '看门狗应真正中止流式请求').toBe(true);
      await flushPromises();
      // 2026-12-20 r2：中止后进入 5 分钟只读同步轮询（2.5s/次，getSessionDetail 无结果）→ 窗口耗尽才报败
      await vi.advanceTimersByTimeAsync(302_000);
      await flushPromises();

      const failed = w.findAll('.msg--ai').filter((m) => m.text().includes('回复超时'));
      expect(failed, '应落可见的超时失败气泡').toHaveLength(1);
      expect(w.find('.composer__send--stop').exists(), '发送键必须复位，不再卡「停止生成」').toBe(false);
    } finally {
      vi.useRealTimers();
    }

    w.unmount();
  });

  /**
   * 2026-12-01 P0-3：教学回合在后台已落库，但流在 final 前被看门狗掐断。
   * 旧实现只落「回复超时」；现在先按数据库对账，把已完成的回复补拉出来。
   */
  it('看门狗超时但后台已落库：自动补拉回复，不落失败气泡', async () => {
    const w = await mountPage();
    api.getSessionDetail.mockResolvedValue({
      revision: 2,
      pendingCheckpoint: null,
      knowledgePoints: [],
      messages: [
        { role: 'assistant', content: '我们开始吧。', timestamp: '2026-12-01T09:39:00.000Z' },
        { role: 'user', content: '从背景和核心概念讲起', timestamp: '2026-12-01T09:43:04.000Z' },
        { role: 'assistant', content: '后台已经写完的完整讲解。', timestamp: '2026-12-01T09:46:10.000Z' },
      ],
    });
    api.streamSendMessage.mockImplementation((_sid: string, _text: string, _rev: number, handlers: { onDelta: (t: string) => void; signal?: AbortSignal }) => {
      return new Promise((_resolve, reject) => {
        handlers.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    });

    await w.find('.composer__textarea').setValue('从背景和核心概念讲起');
    vi.useFakeTimers();
    try {
      await w.find('.composer__textarea').trigger('keydown', { key: 'Enter' });
      await flushPromises();
      await vi.advanceTimersByTimeAsync(241_000);
      await flushPromises();
      await flushPromises();

      expect(w.text()).toContain('后台已经写完的完整讲解。');
      expect(w.findAll('.msg--ai').filter((m) => m.text().includes('回复超时'))).toHaveLength(0);
      expect(w.find('.composer__send--stop').exists(), '补拉后发送键必须复位').toBe(false);
    } finally {
      vi.useRealTimers();
    }

    w.unmount();
  });

  /**
   * 2026-12-20 r3：已出 delta 后 sse idle 超时（transport=true + partialStream=true）。
   * 旧实现只看 transport 就回退非流式：删掉已上屏正文、置 streamingBubbleIndex=-1（只剩三个点、
   * 没有「本回合仍在生成…」），还会用同 key 再打一次非流式、整套重跑模型。
   * 已有内容按 partialStream 契约不重发：交给 doSend 的持续只读对账，落库后还原完整回复。
   */
  it('已出 delta 后 idle 超时（transport+partialStream）：不回退重跑，只读对账还原已落库回复', async () => {
    const w = await mountPage();
    api.streamSendMessage.mockImplementation((_sid: string, _text: string, _rev: number, handlers: { onDelta: (t: string) => void }) => {
      handlers.onDelta('已经流出的正文');
      return Promise.reject(Object.assign(new Error('连接空闲超时，请重试'), { transport: true, partialStream: true }));
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 3,
      pendingCheckpoint: null,
      knowledgePoints: [],
      messages: [
        { role: 'assistant', content: '我们开始吧。', timestamp: '2026-12-20T09:39:00.000Z' },
        { role: 'user', content: '从背景和核心概念讲起', timestamp: '2026-12-20T09:43:04.000Z' },
        { role: 'assistant', content: '后台已经写完的完整讲解。', timestamp: '2026-12-20T09:46:10.000Z' },
      ],
    });

    await w.find('.composer__textarea').setValue('从背景和核心概念讲起');
    await w.find('.composer__textarea').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(api.sendMessage, '已有内容不得回退非流式重跑').not.toHaveBeenCalled();
    expect(w.text(), '对账后应还原落库的完整回复').toContain('后台已经写完的完整讲解。');
    expect(w.findAll('.msg--ai').filter((m) => m.text().includes('这次回复失败了'))).toHaveLength(0);
    expect(w.find('.composer__send--stop').exists(), '收尾后发送键必须复位').toBe(false);

    w.unmount();
  });
});
