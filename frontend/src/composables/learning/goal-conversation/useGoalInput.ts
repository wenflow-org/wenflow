/**
 * 目标规划页输入区状态：输入值、自增高、草稿持久化、快捷补充选择。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，行为与文案不变。
 */
import { computed, nextTick, ref, watch } from 'vue';
import type { RouteLocationNormalizedLoaded } from 'vue-router';
import type { useGoalLive } from '@/views/learner/useGoalLive';
import { localStorageSafe } from '@/utils/storage';

export function useGoalInput(
  live: ReturnType<typeof useGoalLive>,
  route: RouteLocationNormalizedLoaded
) {
  const input = ref('');
  /* 会话态输入框的 DOM 引用：autogrow 用；入口态的输入框在 GoalEntryState 内部自管 */
  const chatInputEl = ref<HTMLTextAreaElement | null>(null);

  /** 自增高（移植自增高输入框 autogrow）：rows=1 固定单行时 max-height:120px 是死样式，
      多行输入被裁。内容变化后按 scrollHeight 重设高度，上限 120 */
  function autogrow(el: HTMLTextAreaElement | null) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }
  // 走 watch 而非 @input：点选快选/发送后清空是程序改值，不触发 input 事件
  watch(input, () => {
    void nextTick(() => autogrow(chatInputEl.value));
  });

  /* 草稿持久化（EG14）：长草稿刷新即丢。按会话键写 localStorage，防抖保存、发送后清除、
     刷新回填并聚焦。无会话时用 'entry' 键承接初始态草稿。 */
  const DRAFT_PREFIX = 'wf_goal_draft:';
  function draftKey(): string {
    const cid = live.conversationId
      || (typeof route.params.conversationId === 'string' ? route.params.conversationId : '')
      || 'entry';
    return DRAFT_PREFIX + cid;
  }
  function saveDraft() {
    try {
      if (input.value.trim()) localStorageSafe.setItem(draftKey(), input.value);
      else localStorageSafe.removeItem(draftKey());
    } catch { /* 隐私模式忽略 */ }
  }
  function clearDraft() {
    try { localStorageSafe.removeItem(draftKey()); } catch { /* 忽略 */ }
  }
  /** 回填草稿；命中时返回 true（决定是否聚焦） */
  function restoreDraft(): boolean {
    try {
      const v = localStorageSafe.getItem(draftKey());
      if (!v) return false;
      input.value = v;
      return true;
    } catch { return false; }
  }
  let draftTimer = 0;
  watch(input, () => {
    window.clearTimeout(draftTimer);
    draftTimer = window.setTimeout(saveDraft, 400);
  });
  function stopDraftTimer() { window.clearTimeout(draftTimer); }

  /** 当前展示轮的快捷补充入口（快选为勾选语义：全部常驻，点选打勾，再点取消） */
  const currentQuickReplies = ref<Array<{ text: string; icon?: string }>>([]);
  // 快捷补充：新快选到达时刷新（数组换新视为新一轮）
  watch(
    () => live.quickReplies,
    (replies) => {
      currentQuickReplies.value = [...replies];
    },
    { deep: true, immediate: true }
  );

  /** 从 input 中把某行追加/取消；为保持展示层薄，纯组件内实现 */
  function toggleReply(text: string) {
    const t = text.trim();
    const cur = input.value.split('\n').map((s) => s.trim()).filter(Boolean);
    if (cur.includes(t)) {
      input.value = cur.filter((x) => x !== t).join('\n');
    } else {
      cur.push(t);
      input.value = cur.join('\n');
    }
  }
  /** 面板选项 = 当前轮全部快选，常驻展示（不随选中隐藏，保证再点可取消） */
  const availableReplies = computed(() => currentQuickReplies.value);
  /** 已选中的快选文本集合（驱动勾选态样式） */
  const pickedReplySet = computed(() => new Set(input.value.split('\n').map((s) => s.trim()).filter(Boolean)));

  return {
    input,
    chatInputEl,
    autogrow,
    saveDraft,
    clearDraft,
    restoreDraft,
    stopDraftTimer,
    currentQuickReplies,
    toggleReply,
    availableReplies,
    pickedReplySet
  };
}
