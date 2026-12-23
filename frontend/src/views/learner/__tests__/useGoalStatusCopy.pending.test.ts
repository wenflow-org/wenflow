/**
 * r2：刷新恢复 GET pending=generating 时，状态文案必须把 generating 当等待态而非「首轮对话失败」。
 */
import { describe, expect, it } from 'vitest';
import { reactive, ref } from 'vue';
import { useGoalStatusCopy } from '@/composables/learning/goal-conversation/useGoalStatusCopy';

type Live = Parameters<typeof useGoalStatusCopy>[0];

function makeLive(overrides: Record<string, unknown> = {}): Live {
  return reactive({
    failed: '',
    stopped: '',
    pendingStatus: '',
    stage: 'understanding',
    isCompleted: false,
    hardBlocked: false,
    reopenableTerminal: false,
    learningPath: null,
    proposal: null,
    hasSession: () => true,
    ...overrides,
  }) as unknown as Live;
}

function makeStatus(overrides: Record<string, unknown> = {}) {
  return useGoalStatusCopy(makeLive(overrides), ref(false), ref(false), ref('preview'));
}

describe('useGoalStatusCopy：pending generating 优先于 failed', () => {
  it('start pending=generating：不是首轮失败、不禁用输入，显示仍在生成', () => {
    const status = makeStatus({ failed: 'start', pendingStatus: 'generating' });
    expect(status.pendingGenerating.value).toBe(true);
    expect(status.startFailed.value).toBe(false);
    expect(status.chatPlaceholder.value).toBe('回复仍在生成中，自动同步中…');
    expect(status.chatPlaceholder.value).not.toContain('首轮对话失败');
  });

  it('reply pending=generating：同样不显示失败文案', () => {
    const status = makeStatus({ failed: 'reply', pendingStatus: 'generating' });
    expect(status.startFailed.value).toBe(false);
    expect(status.chatPlaceholder.value).toBe('回复仍在生成中，自动同步中…');
  });

  it('只有服务端明确 failed/超时（pendingStatus=failed）才显示首轮失败+重试', () => {
    const status = makeStatus({ failed: 'start', pendingStatus: 'failed' });
    expect(status.pendingGenerating.value).toBe(false);
    expect(status.startFailed.value).toBe(true);
    expect(status.chatPlaceholder.value).toBe('首轮对话失败，请先重试');
  });

  it('无 pending 的普通 start 失败仍显示首轮失败', () => {
    const status = makeStatus({ failed: 'start', pendingStatus: '' });
    expect(status.startFailed.value).toBe(true);
    expect(status.chatPlaceholder.value).toBe('首轮对话失败，请先重试');
  });

  it('pending generating 时 stopped 分支仍优先于 generating（用户主动停止的既有语义）', () => {
    const status = makeStatus({ failed: 'start', pendingStatus: 'generating', stopped: 'start' });
    expect(status.startFailed.value).toBe(false);
    expect(status.chatPlaceholder.value).toBe('已停止等待，可查看最新进展或开始规划');
  });
});

describe('R13-B：停止等待文案依据真实是否已有会话', () => {
  it('已有会话：说明对话保留、可查看最新进展，不说「未创建会话」', () => {
    const status = makeStatus({ failed: 'start', stopped: 'start', hasSession: () => true });
    expect(status.stoppedWaitText.value).toContain('已创建的对话保留');
    expect(status.stoppedWaitText.value).toContain('查看最新进展');
    expect(status.stoppedWaitText.value).not.toContain('未创建会话');
    expect(status.stoppedRetryLabel.value).toBe('查看最新进展');
    expect(status.stoppedWaitText.value, '不得谎称已取消后台生成').toContain('后台可能仍在继续生成');
  });

  it('确实无会话：才显示「本轮未创建会话」+「重新开始」', () => {
    const status = makeStatus({ failed: 'start', stopped: 'start', hasSession: () => false });
    expect(status.stoppedWaitText.value).toBe('已停止等待，本轮未创建会话');
    expect(status.stoppedRetryLabel.value).toBe('重新开始');
    expect(status.chatPlaceholder.value).toBe('已停止等待，可重新开始或开始规划');
  });

  it('hasSession 是响应式的：会话从无到有时，已求值的 computed 文案必须跟着变', () => {
    const has = ref(false);
    const status = makeStatus({ failed: 'start', stopped: 'start', hasSession: () => has.value });
    expect(status.stoppedWaitText.value).toBe('已停止等待，本轮未创建会话');
    has.value = true;
    expect(status.stoppedWaitText.value).toContain('已创建的对话保留');
    expect(status.stoppedRetryLabel.value).toBe('查看最新进展');
  });
});
