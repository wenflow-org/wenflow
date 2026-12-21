/**
 * 2026-12-20 P0 课堂流收尾 / 刷新恢复回归：
 *
 * A. 流已出 delta 后断流（partialStream），服务端其实已原子落库完整回复——本地此时
 *    「乐观 user + 流式 AI 气泡」条数正好等于服务端，旧对账只看条数会判「没有新回复」，
 *    误弹失败气泡。现在按末条助手正文判断，必须还原完整回复。
 * B. 客户端 90s 看门狗中止与后端 commit 同秒赛跑：首次对账读不到刚落库的回复，短延迟
 *    二次对账必须把它捞回来，不能落「回复超时」失败气泡。
 * C. 刷新撞 409 TEACHING_SESSION_BUSY（上一轮回合仍在途/结算中）：旧实现只退避重试 8 次
 *    （~34s）就丢错误页；现在只读轮询 detail.revision，前进后立刻 resume 并回填完整历史。
 * D. 非 BUSY 的 409（如 PATH_NOT_STARTABLE）不得被当 BUSY 反复重试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  requestGet: vi.fn(),
  startSession: vi.fn(),
  getSessionDetail: vi.fn(),
  getActiveSessions: vi.fn(),
  getHistory: vi.fn(),
  getLatestTaskEvaluation: vi.fn(),
  streamSendMessage: vi.fn(),
  streamContinueSession: vi.fn(),
  sendMessage: vi.fn(),
  pauseSession: vi.fn().mockResolvedValue(1),
}));

vi.mock('@/utils/api', () => ({
  default: { get: api.requestGet, post: vi.fn() },
  API_BASE_URL: '/api',
}));

vi.mock('@/api/aiTeaching', () => ({
  createTeachingIdempotencyKey: (scope: string) => `${scope}:test-key`,
  aiTeachingAPI: {
    startSession: api.startSession,
    startReviewSession: vi.fn(),
    startExtensionSession: vi.fn(),
    getSessionDetail: api.getSessionDetail,
    getActiveSessions: api.getActiveSessions,
    getHistory: api.getHistory,
    getLatestTaskEvaluation: api.getLatestTaskEvaluation,
    streamSendMessage: api.streamSendMessage,
    sendMessage: api.sendMessage,
    streamContinueSession: api.streamContinueSession,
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

const OPENING = '我们开始吧。';
const USER_TEXT = '从背景和核心概念讲起';
const SAVED_REPLY = '后台已经写完并落库的完整讲解。';

function fullDetail() {
  return {
    revision: 3,
    pendingCheckpoint: null,
    knowledgePoints: [],
    messages: [
      { role: 'assistant', content: OPENING, timestamp: '2026-12-20T09:39:00.000Z' },
      { role: 'user', content: USER_TEXT, timestamp: '2026-12-20T09:43:04.000Z' },
      { role: 'assistant', content: SAVED_REPLY, timestamp: '2026-12-20T09:46:10.000Z' },
    ],
  };
}

async function settle(times = 4) {
  for (let i = 0; i < times; i += 1) await flushPromises();
}

async function mountPage() {
  const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } } });
  await settle(6);
  return w;
}

function busyError() {
  return Object.assign(new Error('课堂正在处理另一项操作，请稍后重试'), {
    response: { status: 409, data: { error: { code: 'TEACHING_SESSION_BUSY', message: '课堂正在处理另一项操作，请稍后重试' } } },
  });
}

describe('P0 课堂流收尾 / 刷新恢复', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    api.requestGet.mockResolvedValue({ title: '理解函数作用域', pathTitle: 'Python 入门路径', learningPathId: 'lp_1' });
    api.getLatestTaskEvaluation.mockResolvedValue({});
    api.getActiveSessions.mockResolvedValue([]);
    api.getHistory.mockResolvedValue([]);
    api.pauseSession.mockResolvedValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('A: 流已出 delta 后断流，服务端已落库同条数回复 → 对账还原完整回复，不弹失败气泡', async () => {
    api.startSession.mockResolvedValue({ sessionId: 's_rec', revision: 1, mode: 'new', opening: { message: OPENING } });
    api.streamSendMessage.mockImplementation((_sid: string, _text: string, _rev: number, handlers: { onDelta: (t: string) => void }) => {
      handlers.onDelta('流式半截');
      return Promise.reject(Object.assign(new Error('未收到最终结果'), { partialStream: true }));
    });
    api.getSessionDetail.mockResolvedValue(fullDetail());

    const w = await mountPage();
    await w.find('.composer__textarea').setValue(USER_TEXT);
    await w.find('.composer__textarea').trigger('keydown', { key: 'Enter' });
    await settle(4);

    expect(w.text(), '应还原服务端已落库的完整回复').toContain(SAVED_REPLY);
    expect(w.findAll('.msg--ai').filter((m) => m.text().includes('这次回复失败')), '不得误弹失败气泡').toHaveLength(0);
    expect(w.find('.composer__send--stop').exists(), 'typing 必须复位').toBe(false);

    w.unmount();
  });

  it('B: 看门狗 240s 中止与后端 commit 同秒赛跑 → 同步轮询二次对账捞回完整回复，不落超时气泡', async () => {
    api.startSession.mockResolvedValue({ sessionId: 's_race', revision: 1, mode: 'new', opening: { message: OPENING } });
    let detailCalls = 0;
    api.getSessionDetail.mockImplementation(async () => {
      detailCalls += 1;
      // 首次对账：后端还没提交（只有开场白 + 学生消息）；第二次：commit 已落库
      if (detailCalls === 1) {
        return {
          revision: 2, pendingCheckpoint: null, knowledgePoints: [],
          messages: [
            { role: 'assistant', content: OPENING, timestamp: '2026-12-20T09:39:00.000Z' },
            { role: 'user', content: USER_TEXT, timestamp: '2026-12-20T09:43:04.000Z' },
          ],
        };
      }
      return fullDetail();
    });
    api.streamSendMessage.mockImplementation((_sid: string, _text: string, _rev: number, handlers: { signal?: AbortSignal }) => {
      return new Promise((_resolve, reject) => {
        handlers.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    });

    const w = await mountPage();
    await w.find('.composer__textarea').setValue(USER_TEXT);
    vi.useFakeTimers();
    await w.find('.composer__textarea').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    try {
      await vi.advanceTimersByTimeAsync(241_000);
      await flushPromises();
      await vi.advanceTimersByTimeAsync(3_000);
      await flushPromises();
      await flushPromises();

      expect(detailCalls, '必须发生二次对账').toBeGreaterThanOrEqual(2);
      expect(w.text()).toContain(SAVED_REPLY);
      expect(w.findAll('.msg--ai').filter((m) => m.text().includes('回复超时')), '不得误报超时').toHaveLength(0);
      expect(w.find('.composer__send--stop').exists(), 'typing 必须复位').toBe(false);
    } finally {
      vi.useRealTimers();
    }

    w.unmount();
  });

  it('C: 刷新撞 409 BUSY（上一轮仍在途）→ 只读轮询 revision 前进后 resume，直接回填已落库完整回复', async () => {
    let detailCalls = 0;
    api.getActiveSessions.mockResolvedValue([{ sessionId: 's_busy', activity: 'active', messageCount: 2 }]);
    api.getSessionDetail.mockImplementation(async () => {
      detailCalls += 1;
      if (detailCalls === 1) {
        // 探测基线：回合尚未提交（只有开场白 + 学生消息）
        return {
          revision: 1, pendingCheckpoint: null, knowledgePoints: [],
          messages: [
            { role: 'assistant', content: OPENING, timestamp: '2026-12-20T09:39:00.000Z' },
            { role: 'user', content: USER_TEXT, timestamp: '2026-12-20T09:43:04.000Z' },
          ],
        };
      }
      return fullDetail();
    });
    api.startSession
      .mockRejectedValueOnce(busyError())
      .mockResolvedValue({ sessionId: 's_busy', revision: 3, mode: 'resumed', scene: { kind: 'resume', title: '接着上次' } });

    const w = await mountPage();
    expect(w.text(), 'BUSY 等待期应显示正在准备').toContain('正在准备本节内容');
    expect(w.text()).not.toContain('本节暂时开不了课');

    // 只读轮询间隔 1.5s：等到 revision 前进后自动 re-boot → startSession(resumed) → 回填 detail
    await new Promise((resolve) => setTimeout(resolve, 1_750));
    await settle(8);
    expect(api.startSession.mock.calls.length, 'BUSY 后应自动重新开课').toBeGreaterThanOrEqual(2);
    expect(w.text()).toContain(SAVED_REPLY);
    expect(w.text()).not.toContain('本节暂时开不了课');

    w.unmount();
  });

  it('D: 非 BUSY 的 409（PATH_NOT_STARTABLE）立即失败，不再当 BUSY 循环重试', async () => {
    api.startSession.mockRejectedValue(Object.assign(new Error('学习内容还在准备中，暂不能开始学习'), {
      response: { status: 409, data: { error: { code: 'PATH_NOT_STARTABLE', message: '学习内容还在准备中，暂不能开始学习' } } },
    }));

    const w = await mountPage();
    expect(api.startSession).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('本节暂时开不了课');

    vi.useFakeTimers();
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      await flushPromises();
      expect(api.startSession, '非 BUSY 的 409 不得被重试').toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    w.unmount();
  });

  /**
   * 2026-12-20 r2：长回合（实测 169–269s）里流在 final 前被断掉，服务端要过几秒才 commit。
   * 旧实现 2.4s 后就落失败；现在保持「同步中」每 2.5s 只读对账，直到服务端落库 → 自动收尾、不报失败。
   */
  it('E: 流已出 delta 后被截断且后端延迟落库 → 2.5s 持续对账多轮后自动收尾，不落失败气泡', async () => {
    api.startSession.mockResolvedValue({ sessionId: 's_long', revision: 1, mode: 'new', opening: { message: OPENING } });
    let detailCalls = 0;
    api.getSessionDetail.mockImplementation(async () => {
      detailCalls += 1;
      if (detailCalls <= 2) {
        // 前两轮（即时 + 首次 2.5s 轮询）：后端尚未 commit
        return {
          revision: 2, pendingCheckpoint: null, knowledgePoints: [],
          messages: [
            { role: 'assistant', content: OPENING, timestamp: '2026-12-20T09:39:00.000Z' },
            { role: 'user', content: USER_TEXT, timestamp: '2026-12-20T09:43:04.000Z' },
          ],
        };
      }
      return fullDetail();
    });
    api.streamSendMessage.mockImplementation((_sid: string, _text: string, _rev: number, handlers: { onDelta: (t: string) => void }) => {
      handlers.onDelta('流式半截');
      return Promise.reject(Object.assign(new Error('未收到最终结果'), { partialStream: true }));
    });

    const w = await mountPage();
    await w.find('.composer__textarea').setValue(USER_TEXT);
    vi.useFakeTimers();
    try {
      await w.find('.composer__textarea').trigger('keydown', { key: 'Enter' });
      await flushPromises();
      // 即时对账落空：仍在「同步中」（停止键/typing 仍在），不得立刻报失败
      await flushPromises();
      expect(w.findAll('.msg--ai').filter((m) => m.text().includes('这次回复失败'))).toHaveLength(0);
      expect(w.find('.composer__send--stop').exists(), '同步中保持 typing（可停止）').toBe(true);
      // 2.5s 后第一轮仍落空 → 继续等；再过 2.5s 后端落库 → 自动收尾
      await vi.advanceTimersByTimeAsync(3_000);
      await flushPromises();
      expect(w.find('.composer__send--stop').exists(), '第一轮落空后仍应继续同步而非报败').toBe(true);
      await vi.advanceTimersByTimeAsync(3_000);
      await flushPromises();
      await flushPromises();

      expect(detailCalls, '应进行多轮只读对账').toBeGreaterThanOrEqual(3);
      expect(w.text()).toContain(SAVED_REPLY);
      expect(w.findAll('.msg--ai').filter((m) => m.text().includes('这次回复失败'))).toHaveLength(0);
      expect(w.find('.composer__send--stop').exists(), '收尾后 typing 必须复位').toBe(false);
    } finally {
      vi.useRealTimers();
    }

    w.unmount();
  });

  /**
   * 2026-12-20 r3：续讲流（/continue）旧实现没有任何看门狗/总闸——sse 的 120s idle 会被服务端
   * 15s 一条心跳一直续命，任务在服务端永挂（心跳持续、无 final）时 typing 永远为 true、停止键
   * 常驻。现在与 doSend 同口径：240s 停滞/300s 总闸中止后走持续只读对账，落库即收尾。
   */
  it('F: 续讲流无 final 且心跳续命 → 240s 看门狗中止后只读对账收尾，不停在 typing', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_cont', revision: 3, mode: 'resumed', scene: { kind: 'resume', title: '接着上次' },
    });
    let committed = false;
    const unanswered = {
      revision: 4, pendingCheckpoint: null, knowledgePoints: [],
      messages: [
        // 近时间戳：短中断才走细条幅（旧时间会出长回归大卡，没有 .tutor__resume-go）
        { role: 'assistant', content: OPENING, timestamp: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
        { role: 'user', content: '捕获了外层的变量。', timestamp: new Date(Date.now() - 5 * 60 * 1000).toISOString() },
      ],
    };
    api.getSessionDetail.mockImplementation(async () => (committed ? fullDetail() : unanswered));
    const captured: { signal?: AbortSignal } = {};
    api.streamContinueSession.mockImplementation((_sid: string, _rev: number, handlers: { signal?: AbortSignal; onActivity?: () => void }) => {
      captured.signal = handlers.signal;
      // 模拟「心跳持续续命、但永远没有 final」的挂死服务端：只有被 abort 才 reject
      handlers.onActivity?.();
      return new Promise((_resolve, reject) => {
        handlers.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('已停止'), { name: 'AbortError', cancelled: true }));
        }, { once: true });
      });
    });

    const w = await mountPage();
    expect(w.find('.tutor__resume-go').text(), '末尾是未获回复的学生消息 → 接着讲').toBe('接着讲');
    vi.useFakeTimers();
    try {
      await w.find('.tutor__resume-go').trigger('click');
      await flushPromises();
      expect(api.streamContinueSession).toHaveBeenCalledTimes(1);
      expect(w.find('.composer__send--stop').exists(), '续讲中显示停止键').toBe(true);
      committed = true;
      await vi.advanceTimersByTimeAsync(241_000);
      await flushPromises();
      await flushPromises();
      expect(captured.signal?.aborted, '看门狗必须真正中止续讲流').toBe(true);
      expect(api.getSessionDetail.mock.calls.length, '中止后必须按数据库对账').toBeGreaterThanOrEqual(2);
      expect(w.text(), '应还原已落库的完整回复').toContain(SAVED_REPLY);
      expect(w.find('.composer__send--stop').exists(), '对账收尾后 typing 必须复位').toBe(false);
    } finally {
      vi.useRealTimers();
    }
    w.unmount();
  });


  /**
   * 2026-12-21 真机：发送后切走再切回（服务端回合尚未提交、只有旧消息）→ 切回对账不能把
   * 本地乐观 user 气泡 + 流式 AI 气泡清掉；final 到达后三条消息要都在（用户亲眼看到「消息丢了」）。
   */
  it('G: 流式生成中切走再切回（服务端只有旧消息）→ 对账不得清掉乐观 user，final 后消息仍完整', async () => {
    api.startSession.mockResolvedValue({ sessionId: 's_hidden', revision: 1, mode: 'new', opening: { message: OPENING } });
    api.getSessionDetail.mockResolvedValue({
      revision: 1, pendingCheckpoint: null, knowledgePoints: [],
      messages: [{ role: 'assistant', content: OPENING, timestamp: '2026-12-20T09:39:00.000Z' }],
    });
    let resolveStream!: (v: unknown) => void;
    api.streamSendMessage.mockImplementation((_sid: string, _text: string, _rev: number, handlers: { onDelta: (t: string) => void }) => {
      handlers.onDelta('流式半截');
      return new Promise((resolve) => { resolveStream = resolve; });
    });
    let hiddenFlag = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenFlag });
    try {
      const w = await mountPage();
      await w.find('.composer__textarea').setValue(USER_TEXT);
      await w.find('.composer__textarea').trigger('keydown', { key: 'Enter' });
      await settle(4);
      expect(w.findAll('.msg--user')).toHaveLength(1);
      hiddenFlag = true; document.dispatchEvent(new Event('visibilitychange')); await settle(4);
      hiddenFlag = false; document.dispatchEvent(new Event('visibilitychange')); await settle(6);
      expect(w.findAll('.msg--user'), '对账不得清掉乐观 user 气泡').toHaveLength(1);
      expect(w.text(), '流式气泡不能被对账抹掉').toContain('流式半截');
      resolveStream({ aiResponse: SAVED_REPLY, revision: 2, knowledgePoints: [] });
      await settle(6);
      expect(w.findAll('.msg--user')).toHaveLength(1);
      expect(w.text()).toContain(USER_TEXT);
      expect(w.text()).toContain(SAVED_REPLY);
      expect(w.findAll('.msg--ai')).toHaveLength(2);
      w.unmount();
    } finally {
      delete (document as unknown as { hidden?: boolean }).hidden;
    }
  });
});
