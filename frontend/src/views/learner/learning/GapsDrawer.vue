<template>
  <div class="gaps-drawer">
    <div class="gaps-drawer__head">
      <strong>待自测的要点</strong>
      <button type="button" class="gaps-drawer__close" @click="$emit('close')">收起</button>
    </div>
    <ul class="gaps-drawer__list">
      <li v-for="kc in gapKcs" :key="kc" class="gaps-drawer__chip">{{ kc }}</li>
    </ul>
    <div class="gaps-drawer__actions">
      <button
        v-if="phase === 'orient' || phase === 'build'"
        type="button"
        class="gaps-drawer__btn"
        :disabled="disabled"
        @click="$emit('send', '跳过讲解，直接考我')"
      >跳过讲解，直接考我</button>
      <button
        v-if="(phase === 'integrate' || phase === 'transfer' || phase === 'audit') && !scaffoldReclaimed"
        type="button"
        class="gaps-drawer__btn"
        :disabled="disabled"
        @click="$emit('send', '有点乱，你带我一步步理一下')"
      >有点乱，带我理一下</button>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * 只负责阶段条「待自测」抽屉的展示与两条快捷动作；
 * 开合状态、显示条件与发送动作仍由主 SFC / 布局组合式函数维护。
 */
defineProps<{
  gapKcs: string[];
  phase: string | undefined;
  scaffoldReclaimed: boolean | undefined;
  disabled: boolean;
}>();
defineEmits<{
  (e: 'close'): void;
  (e: 'send', text: string): void;
}>();
</script>

<style scoped>
.gaps-drawer {
  margin: 8px 16px 4px;
  padding: 10px 12px;
  border-radius: var(--wf-radius-lg);
  border: 1px solid color-mix(in srgb, var(--blue) 28%, var(--line));
  background: color-mix(in srgb, var(--blue) 4%, var(--surface));
}
.gaps-drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: calc(12.5px * var(--mk-fs-scale));
  margin-bottom: 8px;
}
.gaps-drawer__close {
  border: 0;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  cursor: pointer;
}
.gaps-drawer__list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.gaps-drawer__chip {
  padding: 2px 9px;
  border-radius: var(--wf-radius-pill);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
  font-size: calc(12px * var(--mk-fs-scale));
}
.gaps-drawer__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-2);
  margin-top: 8px;
}
.gaps-drawer__btn {
  min-height: 28px;
  padding: 3px 10px;
  /* 2026-12-16 设计契约：动作按钮走 8px 控件档；上方 .gaps-drawer__chip 是轻量 tag，继续 pill。 */
  border-radius: var(--wf-radius-md);
  border: 1px solid color-mix(in srgb, var(--blue) 35%, var(--line));
  background: var(--surface);
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 500;
  cursor: pointer;
}
.gaps-drawer__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
