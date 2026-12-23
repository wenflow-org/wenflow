/**
 * 目标规划页视口适配：移动端断点 + iOS 键盘/缩放视觉高度。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，行为与文案不变。
 */
import { ref } from 'vue';

export function useGoalViewport() {
  /* 移动端信息清单折叠：桌面（>900px）恒展开，窄屏默认折叠，点击顶栏展开/收起 */
  const narrowMq = typeof window !== 'undefined' ? window.matchMedia('(max-width: 1100px)') : null;
  /* iOS 键盘 / 双指缩放只改 visualViewport，不改 layout viewport；锁高页要按可见高度收缩，
     否则输入框与底部动作被键盘盖住。--vvh 是视觉 px，CSS 里再除 --vp-zoom 折回逻辑 px。 */
  const vvh = ref(0);
  function syncVvh() {
    vvh.value = Math.round(window.visualViewport?.height ?? window.innerHeight);
  }
  const isNarrow = ref(narrowMq?.matches ?? false);
  function onNarrowChange(e: MediaQueryListEvent) {
    isNarrow.value = e.matches;
  }

  return { narrowMq, vvh, syncVvh, isNarrow, onNarrowChange };
}
