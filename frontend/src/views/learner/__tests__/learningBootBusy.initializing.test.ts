/**
 * 2026-12-20 r3：新开课首开「正在准备本节内容…」很慢（开场 LLM 4–46s）。
 *  - 用户 20s 点「重新尝试」或 60s 看门狗自动重试时，第一次 startSession 可能仍在 initializing：
 *    新尝试撞 409 BUSY。旧 discoverProbe 只查 getActiveSessions（只含 active/paused/timeout），
 *    看不到 initializing 的会话 → 只能盲退避重打 startSession。
 *  - 现在用 getHistory 找仍在 initializing 的会话，只读等它 active（或 revision 前进）后立刻 resume。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getActiveSessions: vi.fn(),
  getHistory: vi.fn(),
  getSessionDetail: vi.fn(),
}));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: api }));

import { createBootBusyWaiter } from '../learningBootBusy';

const hist = (id: string, status: string) => ({ id, subject: '', topic: '', startTime: '', endTime: null, duration: null, status, messageCount: 0 });

describe('learningBootBusy：initializing 首开会话的只读探测（2026-12-20 r3）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    api.getActiveSessions.mockResolvedValue([]);
    api.getHistory.mockResolvedValue([hist('s_init', 'initializing')]);
  });
  afterEach(() => vi.useRealTimers());

  it('active 端点看不到 initializing → 用 history 找到它，等 active 后立刻 onRetry 恢复', async () => {
    let calls = 0;
    api.getSessionDetail.mockImplementation(async (id: string) => {
      calls += 1;
      if (calls === 1) return { id, taskId: 'task_1', status: 'initializing', revision: 0, messages: [] };
      return { id, taskId: 'task_1', status: 'active', revision: 1, messages: [{ role: 'assistant', content: '开场白' }] };
    });
    const onRetry = vi.fn();
    const onGiveUp = vi.fn();
    const waiter = createBootBusyWaiter({ taskId: () => 'task_1', isIniting: () => true, onRetry, onGiveUp });

    expect(await waiter.schedule()).toBe(true);
    expect(api.getHistory).toHaveBeenCalledTimes(1);
    expect(onRetry, '探测到 initializing 时先不盲重试').not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1500);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onGiveUp).not.toHaveBeenCalled();
    waiter.reset();
  });

  it('history 里是别任务的 initializing 会话 → 不误当本节探测（继续退避重试）', async () => {
    api.getHistory.mockResolvedValue([hist('s_other', 'initializing')]);
    api.getSessionDetail.mockResolvedValue({ id: 's_other', taskId: 'task_other', status: 'initializing', revision: 0, messages: [] });
    const onRetry = vi.fn();
    const waiter = createBootBusyWaiter({ taskId: () => 'task_1', isIniting: () => true, onRetry, onGiveUp: vi.fn() });

    await waiter.schedule();
    expect(onRetry).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(onRetry).toHaveBeenCalledTimes(1);
    waiter.reset();
  });
});
