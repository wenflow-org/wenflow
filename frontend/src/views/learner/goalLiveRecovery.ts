/**
 * 目标规划「可恢复回合」：刷新/重进时把服务端快照里的未完成回合（尾随 user）恢复成可重试态，
 * 以及无 conversationId 的首轮 start 出站记录恢复。2026-12-20 从 useGoalLive.ts 抽出（文件体积棘轮）。
 */
import type { Ref } from 'vue';
import { getGoalConversation, type GoalConversationEnvelope } from '@/api/goalConversation';
import {
  getGoalConversationMsgs,
  getGoalPendingStart,
  setGoalConversationMsgs,
} from '@/utils/sessionCleanup';
import { nowTime } from './learningChat';

type GoalFailedAction = 'start' | 'reply' | 'confirm' | 'supplement' | 'resume' | '';
type GoalStoppedAction = 'start' | 'reply' | 'confirm' | 'supplement' | '';
type GoalFailureKind = 'configuration' | 'transport' | 'timeout' | '';
type GoalRunAction = 'start' | 'reply' | 'confirm' | 'supplement';

interface RecoveryMessage {
  role: 'user' | 'ai';
  content: string;
  time: string;
  failed?: boolean;
  id?: string;
  quickReplies?: Array<{ text: string; icon?: string }>;
}

export interface PendingRecovery {
  text: string;
  key: string;
  action: 'start' | 'reply' | 'supplement';
  status: 'generating' | 'failed';
}

export interface GoalLiveRecoveryDeps {
  conversationId: Ref<string>;
  messages: Ref<RecoveryMessage[]>;
  streamingText: Ref<string>;
  started: Ref<boolean>;
  failed: Ref<GoalFailedAction>;
  stopped: Ref<GoalStoppedAction>;
  failureKind: Ref<GoalFailureKind>;
  pendingStatus: Ref<'generating' | 'failed' | ''>;
  lastPayload: Ref<string>;
  getGeneration: () => number;
  isSending: () => boolean;
  setLastRunKey: (entry: { key: string; action: GoalRunAction; text: string; conversationId: string }) => void;
  pushMessage: (m: { role: 'user' | 'ai'; content: string; time: string; failed?: boolean }) => void;
  applySnapshot: (env: GoalConversationEnvelope, gen: number) => void;
}

/** 从 GET 快照识别可恢复的未完成回合（优先服务端 pendingTurn；旧数据回退到「最后一条是 user」）。 */
export function pendingTurnFromSnapshot(env: GoalConversationEnvelope): PendingRecovery | null {
  if (env.internal?.core?.isCompleted) return null;
  const pending = env.meta?.pendingTurn;
  if (pending && typeof pending.text === 'string' && pending.text.trim()) {
    const action = pending.action === 'start' ? 'start' : pending.action === 'regenerate' ? 'supplement' : 'reply';
    return { text: pending.text, key: pending.idempotencyKey || '', action, status: pending.status === 'generating' ? 'generating' : 'failed' };
  }
  const msgs = env.meta?.messages;
  if (Array.isArray(msgs) && msgs.length) {
    const last = msgs[msgs.length - 1];
    if (last?.role === 'user' && typeof last.content === 'string' && last.content.trim()) {
      const userCount = msgs.filter((m) => m.role === 'user').length;
      return { text: last.content, key: '', action: userCount <= 1 ? 'start' : 'reply', status: 'failed' };
    }
  }
  return null;
}

export function createGoalLiveRecovery(deps: GoalLiveRecoveryDeps) {
  let pollTimer: number | null = null;
  const clearPoll = (): void => {
    if (pollTimer !== null) { window.clearTimeout(pollTimer); pollTimer = null; }
  };

  function restorePendingTurn(env: GoalConversationEnvelope, cid: string): void {
    const pending = pendingTurnFromSnapshot(env);
    if (!pending) return;
    deps.lastPayload.value = pending.text;
    deps.failed.value = pending.action;
    deps.pendingStatus.value = pending.status;
    deps.failureKind.value = '';
    deps.setLastRunKey({ key: pending.key, action: pending.action, text: pending.text, conversationId: cid });
    if (pending.action !== 'start' && !deps.messages.value.some((m) => m.failed)) {
      const content = pending.status === 'generating'
        ? '回复仍在生成中，稍候会自动同步，也可点击重试继续。'
        : pending.action === 'supplement'
          ? '上一条补充尚未完成，可点击重试继续。'
          : '上一条回复尚未完成，可点击重试继续。';
      deps.pushMessage({ role: 'ai', content, time: nowTime(), failed: true });
    }
    setGoalConversationMsgs(JSON.stringify(deps.messages.value.slice(-60)));
    // start 也自动对账（早推 cid 后刷新：GET 已有 pending=generating；到点自动同步，不必等用户点重试）。
    if (pending.status === 'generating') schedulePoll(cid, deps.getGeneration());
  }

  /** 未完成回合自动对账：仍在生成时每 4s 回读 GET，AI 落库后自动刷新整页；失败/超时停在可重试态。 */
  function schedulePoll(cid: string, gen: number, attempt = 0): void {
    clearPoll();
    if (attempt >= 45) return;
    pollTimer = window.setTimeout(async () => {
      pollTimer = null;
      if (gen !== deps.getGeneration() || deps.isSending() || !deps.failed.value) return;
      try {
        const env = await getGoalConversation(cid);
        if (gen !== deps.getGeneration() || deps.isSending() || !deps.failed.value) return;
        const stillPending = pendingTurnFromSnapshot(env);
        if (!stillPending) {
          deps.failed.value = '';
          deps.stopped.value = '';
          deps.failureKind.value = '';
          deps.pendingStatus.value = '';
          deps.applySnapshot(env, gen);
          return;
        }
        restorePendingTurn(env, cid);
        if (stillPending.status === 'generating') schedulePoll(cid, gen, attempt + 1);
      } catch {
        /* 网络抖动：保留重试入口，下一轮再对账 */
        if (gen === deps.getGeneration() && deps.failed.value) schedulePoll(cid, gen, attempt + 1);
      }
    }, 4000);
  }

  /** 刷新/重进时恢复未完成的首轮 start（拿到 conversationId 前失败或刷新）：用户气泡 + 重试入口。 */
  function restorePendingStart(): boolean {
    if (deps.conversationId.value) return false;
    const pending = getGoalPendingStart();
    if (!pending) return false;
    let cached: RecoveryMessage[] = [];
    try {
      const raw = getGoalConversationMsgs();
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) cached = parsed as RecoveryMessage[];
      }
    } catch { /* 缓存损坏：忽略，按出站记录恢复单条用户气泡 */ }
    const last = cached[cached.length - 1];
    deps.messages.value = last?.role === 'user' && last.content === pending.text
      ? cached
      : [{ role: 'user', content: pending.text, time: nowTime(), id: `p_${Date.now().toString(36)}` }];
    deps.streamingText.value = '';
    deps.pendingStatus.value = '';
    deps.started.value = true;
    deps.failed.value = 'start';
    deps.stopped.value = '';
    deps.failureKind.value = '';
    deps.lastPayload.value = pending.text;
    deps.setLastRunKey({ key: pending.key, action: 'start', text: pending.text, conversationId: '' });
    setGoalConversationMsgs(JSON.stringify(deps.messages.value.slice(-60)));
    return true;
  }

  return { clearPoll, restorePendingTurn, restorePendingStart };
}