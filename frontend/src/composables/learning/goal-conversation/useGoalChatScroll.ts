/**
 * 目标规划页会话流滚动：贴底跟随、回到底部浮标、视口变化后重新贴底。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，贴底阈值与行为不变。
 */
import { nextTick, ref, watch, type Ref } from 'vue';
import type { useGoalLive } from '@/views/learner/useGoalLive';

export function useGoalChatScroll(
  live: ReturnType<typeof useGoalLive>,
  proposalInviteVisible: Ref<boolean>,
  syncVvh: () => void
) {
  const scrollEl = ref<HTMLElement | null>(null);

  async function scrollToBottom() {
    await nextTick();
    if (scrollEl.value) scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
    pinToBottom = true;
    atBottom.value = true;
  }

  watch(() => live.messages.length, scrollToBottom);
  watch(() => live.sending, scrollToBottom);
  // 是否跟随贴底：由滚动位置持续记账。手机键盘弹起时视口瞬间收缩，收缩后再量「离底多远」
  // 永远为真（键盘高度本身就超过阈值），所以必须用收缩前的状态判断，否则上翻阅读会被强行拽到底。
  let pinToBottom = true;
  /** 是否停在底部（驱动「回到底部」浮标）：与 pinToBottom 同源，但需要响应式才能在模板里显隐 */
  const atBottom = ref(true);
  function onScrollPin() {
    const el = scrollEl.value;
    if (!el) return;
    pinToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    atBottom.value = pinToBottom;
  }
  /** 长对话里上翻阅读后，给一颗明确的回到底部入口（与学习页同口径） */
  function jumpToLatest() {
    pinToBottom = true;
    void scrollToBottom();
  }
  /** 视口尺寸变化（键盘弹起/收起、横竖屏切换）后重新贴底，避免最新消息被挤到可视区外 */
  function onViewportResize() {
    syncVvh();
    if (!pinToBottom) return;
    // resize 到达时新尺寸可能尚未重排，补一次延时兜底（重复设 scrollTop 无副作用）
    requestAnimationFrame(() => { void scrollToBottom(); });
    window.setTimeout(() => { void scrollToBottom(); }, 150);
  }
  // 流式渐进渲染：delta 累积时持续贴底（仅近底时跟随，避免打断上翻阅读）
  watch(() => live.streamingText, () => {
    if (!live.sending || !scrollEl.value) return;
    const el = scrollEl.value;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (nearBottom) void scrollToBottom();
  });
  /* 底部「学习方案 · 待确认」条出现/消失时，滚动视口高度随之变化：若用户本就在贴底阅读，
     重新贴底让最新一条 AI 消息的末尾保持在可视区内（2026-11-06 审计 §4 遮挡修复）。 */
  watch(proposalInviteVisible, () => {
    if (pinToBottom) void scrollToBottom();
  });

  return { scrollEl, atBottom, scrollToBottom, onScrollPin, jumpToLatest, onViewportResize };
}
