<template>
  <div class="mistakes-drawer">
    <div class="mistakes-drawer__head">
      <strong>本课错题回看</strong>
      <button type="button" class="mistakes-drawer__close" @click="$emit('close')">收起</button>
    </div>
    <ul class="mistakes-drawer__list">
      <li v-for="mk in mistakes" :key="mk.checkpointId" class="mistakes-drawer__item">
        <p class="mistakes-drawer__q">{{ mk.question || mk.title }}</p>
        <p class="mistakes-drawer__a">我的作答：{{ mk.userAnswer }}</p>
        <p v-if="mk.explanation" class="mistakes-drawer__e">{{ mk.explanation }}</p>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * 只负责阶段条「本课错题」抽屉的展示；开合状态与数据仍由主 SFC 维护。
 */
defineProps<{
  mistakes: Array<{
    checkpointId: string;
    question?: string;
    title?: string;
    userAnswer: string;
    explanation?: string | null;
  }>;
}>();
defineEmits<{ (e: 'close'): void }>();
</script>

<style scoped>
.mistakes-drawer {
  margin: 8px 16px 4px;
  padding: 10px 12px;
  border-radius: var(--mk-radius-lg);
  border: 1px solid color-mix(in srgb, var(--amber, #d97706) 35%, var(--line));
  background: color-mix(in srgb, var(--amber, #d97706) 4%, var(--surface));
}
.mistakes-drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: calc(12.5px * var(--mk-fs-scale));
  margin-bottom: 8px;
}
.mistakes-drawer__close {
  border: none;
  background: transparent;
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  cursor: pointer;
}
.mistakes-drawer__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--wf-space-2);
}
.mistakes-drawer__item {
  padding: 8px 10px;
  border-radius: var(--mk-radius-md);
  background: var(--surface);
  border: 1px solid var(--line);
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.5;
}
.mistakes-drawer__q { margin: 0 0 4px; font-weight: 600; color: var(--ink); }
.mistakes-drawer__a { margin: 0 0 4px; color: var(--red, #dc2626); }
.mistakes-drawer__e { margin: 0; color: var(--muted); }
</style>
