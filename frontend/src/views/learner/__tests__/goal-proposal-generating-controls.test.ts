/**
 * P2（r2 外部实测）：新路径「确认后生成等待」的耗时 / 停止等待 / 重试状态机。
 *
 * 根因：useGoalProposalFlow.doConfirm 从未把 phase 设成 'generating'——GoalProposalOverlay 的
 * generating 分支（已等待/停止等待）不可达，确认中只剩预览按钮无限「正在创建路径…」。
 * 修法：确认即 generating；genWaitText 只读真实 waitTick 报「已等待 N 秒」；停止等待只停本页
 * 等待（无 C 端取消接口，不谎称取消）；失败/停止后回预览给重试；重试先 live.retry() 对账、
 * 同幂等键，不重复 confirm、不重复建路。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, reactive, ref } from 'vue';
import { mount } from '@vue/test-utils';
import type { Router } from 'vue-router';
import { useGoalProposalFlow } from '@/composables/learning/goal-conversation/useGoalProposalFlow';
import type { useGoalLive } from '@/views/learner/useGoalLive';
import type { GoalProposal } from '@/components/goal/goalProposal';

type LiveStub = {
  proposal: GoalProposal | null;
  sending: boolean;
  pendingStatus: 'generating' | 'failed' | '';
  failed: '' | 'start' | 'reply' | 'confirm' | 'supplement' | 'resume';
  failedMessage: string;
  stopped: '' | 'start' | 'reply' | 'confirm' | 'supplement';
  stage: 'understanding' | 'proposing' | 'ready' | 'completed' | '';
  isCompleted: boolean;
  started: boolean;
  conversationId: string;
  learningPath: { id: string } | null;
  getRetryKey: () => string | undefined;
  confirm: (retryKey?: string) => Promise<void>;
  retry: () => Promise<void>;
};

function makeHarness() {
  const live = reactive<LiveStub>({
    proposal: { title: '演示方案', outcome: '', stages: [], stageCount: 0 } as unknown as GoalProposal,
    sending: false,
    pendingStatus: '',
    failed: '',
    failedMessage: '',
    stopped: '',
    stage: 'proposing',
    isCompleted: false,
    started: true,
    conversationId: 'gc-1',
    learningPath: null,
    getRetryKey: () => undefined,
    confirm: vi.fn(async () => {}),
    retry: vi.fn(async () => {}),
  });
  let flow!: ReturnType<typeof useGoalProposalFlow>;
  const Harness = defineComponent({
    setup() {
      flow = useGoalProposalFlow(
        live as unknown as ReturnType<typeof useGoalLive>,
        { push: vi.fn() } as unknown as Router,
        ref(true),
        () => {}
      );
      return () => h('div');
    },
  });
  const wrapper = mount(Harness);
  return { live, flow: flow!, wrapper };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('路径生成等待态：耗时 / 停止等待 / 重试（2026-12-20 P2）', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('确认即进入 generating 面板；只读真实 waitTick 报「已等待 N 秒」；成功后 done 且计时器清理', async () => {
    const { live, flow, wrapper } = makeHarness();
    const gate = deferred();
    live.confirm = vi.fn(() => gate.promise);
    const pending = flow.doConfirm();
    await nextTick();

    expect(flow.phase.value).toBe('generating');
    expect(flow.confirming.value).toBe(true);
    expect(flow.showProposal.value).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    await nextTick();
    expect(flow.genWaitText.value).toContain('已等待 3 秒');
    // 不编造进度百分比/阶段，只报真实耗时
    expect(flow.genWaitText.value).not.toMatch(/\d+\s*%/);

    live.stage = 'completed';
    live.isCompleted = true;
    live.learningPath = { id: 'lp-1' };
    gate.resolve();
    await pending;
    await nextTick();

    expect(flow.phase.value).toBe('done');
    expect(flow.confirming.value).toBe(false);
    expect(flow.confirmError.value).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    wrapper.unmount();
  });

  it('确认失败回预览并保留错误原因；重试走 live.retry() 同幂等键，不重复 confirm', async () => {
    const { live, flow, wrapper } = makeHarness();
    live.getRetryKey = vi.fn(() => (live.failed === 'confirm' ? 'confirm-key-1' : undefined));
    live.confirm = vi.fn(async () => {
      live.failed = 'confirm';
      live.failedMessage = '服务端 409：已有进行中的课堂';
      throw new Error('boom');
    });
    live.retry = vi.fn(async () => {
      live.failed = '';
      live.failedMessage = '';
      live.stage = 'completed';
      live.isCompleted = true;
      live.learningPath = { id: 'lp-1' };
    });

    await flow.doConfirm();
    await nextTick();
    expect(flow.phase.value).toBe('preview');
    expect(flow.confirmError.value).toBe(true);
    expect(flow.confirmErrorText.value).toContain('已有进行中的课堂');
    expect(live.confirm).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    // 重试：只 live.retry()（服务端幂等重放），不再调 confirm、不重复建路
    await flow.doConfirm();
    await nextTick();
    expect(live.retry).toHaveBeenCalledTimes(1);
    expect(live.confirm).toHaveBeenCalledTimes(1);
    expect(flow.phase.value).toBe('done');
    expect(flow.confirmError.value).toBe(false);
    expect(flow.confirming.value).toBe(false);
    wrapper.unmount();
  });

  it('停止等待：回预览并诚实说明后台可能继续（不谎称已取消）；重试先对账不自动重放；再确认沿用同幂等键', async () => {
    const { live, flow, wrapper } = makeHarness();
    const gate = deferred();
    const confirmMock = vi.fn((_key?: string) => gate.promise);
    live.confirm = confirmMock;
    live.getRetryKey = vi.fn(() => (live.failed === 'confirm' ? 'confirm-key-stop' : undefined));
    live.retry = vi.fn(async () => {
      // 模拟 resumeById：GET 快照成功 → 清 stopped/failed；服务端尚未生成路径
      live.stopped = '';
      live.failed = '';
      live.stage = 'proposing';
      live.isCompleted = false;
      live.learningPath = null;
    });

    const pending = flow.doConfirm();
    await nextTick();
    expect(flow.phase.value).toBe('generating');
    await vi.advanceTimersByTimeAsync(2000);
    await nextTick();
    expect(flow.genWaitText.value).toContain('已等待 2 秒');

    // 用户点「停止等待」：真实 live.stop() abort SSE → live.confirm resolve（不抛错），停止态置位
    live.stopped = 'confirm';
    live.failed = 'confirm';
    live.failedMessage = '';
    live.sending = false;
    gate.resolve();
    await pending;
    await nextTick();

    expect(flow.phase.value).toBe('preview');
    expect(flow.confirmError.value).toBe(true);
    expect(flow.confirmErrorText.value).toContain('已停止等待');
    expect(flow.confirmErrorText.value).toContain('后台可能仍在继续');
    expect(flow.confirmErrorText.value).not.toContain('已取消');
    expect(vi.getTimerCount()).toBe(0);

    // 重试 = 先对账（live.retry）；快照仍未生成 → 回正常预览，不自动重放确认
    await flow.doConfirm();
    await nextTick();
    expect(live.retry).toHaveBeenCalledTimes(1);
    expect(live.confirm).toHaveBeenCalledTimes(1);
    expect(flow.phase.value).toBe('preview');
    expect(flow.confirmError.value).toBe(false);

    // 再次点确认：复用停止前同一幂等键，服务端重放而非重复建路
    const gate2 = deferred();
    const confirmAgain = vi.fn((_key?: string) => gate2.promise);
    live.confirm = confirmAgain;
    const pending2 = flow.doConfirm();
    await nextTick();
    expect(flow.phase.value).toBe('generating');
    expect(confirmAgain).toHaveBeenCalledTimes(1);
    expect(confirmAgain.mock.calls[0]?.[0]).toBe('confirm-key-stop');
    live.stage = 'completed';
    live.isCompleted = true;
    live.learningPath = { id: 'lp-1' };
    gate2.resolve();
    await pending2;
    await nextTick();
    expect(flow.phase.value).toBe('done');
    expect(vi.getTimerCount()).toBe(0);
    wrapper.unmount();
  });

  it('D2-01：确认回包非终局（isCompleted=false）→ 不进 done 面板；再次确认用新 key 重新提交', async () => {
    const { live, flow, wrapper } = makeHarness();
    live.confirm = vi.fn(async () => {
      // 服务端 D2-01 可重试信封：CAS 落败且赢家未绑路径，会话仍在 proposing、无 learningPath
      live.stage = 'proposing';
      live.isCompleted = false;
      live.learningPath = null;
    });

    await flow.doConfirm();
    await nextTick();

    expect(flow.phase.value).toBe('preview');
    expect(flow.confirming.value).toBe(false);
    expect(flow.confirmError.value).toBe(true);
    expect(flow.confirmErrorText.value).toContain('再确认一次');
    expect(flow.showProposal.value).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    // 再次确认：live.failed 为空（不是失败动作），应重新 confirm（全新幂等键），而不是重放旧动作
    const confirmAgain = vi.fn(async (_key?: string) => {
      live.stage = 'completed';
      live.isCompleted = true;
      live.learningPath = { id: 'lp-1' };
    });
    live.confirm = confirmAgain;
    await flow.doConfirm();
    await nextTick();
    expect(confirmAgain).toHaveBeenCalledTimes(1);
    expect(confirmAgain.mock.calls[0]?.[0]).toBeUndefined();
    expect(flow.phase.value).toBe('done');
    expect(flow.confirmError.value).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    wrapper.unmount();
  });

  it('卸载时清理等待计时器（无残余 interval）', async () => {
    const { live, wrapper } = makeHarness();
    live.sending = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(2000);
    await nextTick();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
