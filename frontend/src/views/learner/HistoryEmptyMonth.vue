<!-- 学习历史「空月」提示（2026-12-21 R10 从 V2LearningHistory.vue 拆出，压低单文件体积）：
     已有历史、只是当前月份没有会话时，说清「这个月没有记录」并给回最近有记录月份的出口，
     不套用整页「还没有学习记录」，也不与左侧 0 分钟月历一起误导成有记录。 -->
<template>
  <div class="history__empty-wrap history__empty-month" role="status">
    <strong class="history__empty-month-title">{{ monthLabel }}没有学习记录</strong>
    <p class="history__empty-month-desc">这个月没有可展示的学习会话。可以切换上方月份回看，或回到最近有记录的月份。</p>
    <button
      v-if="latestMonthLabel"
      type="button"
      class="history__empty-month-go"
      @click="$emit('go-latest')"
    >查看 {{ latestMonthLabel }} 的学习记录 ›</button>
  </div>
</template>

<script setup lang="ts">
defineProps<{ monthLabel: string; latestMonthLabel: string }>();
defineEmits<{ (e: 'go-latest'): void }>();
</script>

<style scoped>
/* 空月（该月无会话但用户有历史）：说清是「这个月没有记录」并给回最近有记录月份的出口；
   不套用整页「还没有学习记录」，也不与左侧 0 分钟月历一起误导成有记录 */
.history__empty-wrap { display: grid; }
.history__empty-month {
  justify-items: start;
  align-content: start;
  gap: 6px;
  padding: 20px 22px;
  border: 1px dashed var(--line);
  border-radius: var(--wf-radius-lg);
  background: var(--surface);
}
.history__empty-month-title {
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}
.history__empty-month-desc {
  margin: 0;
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.65;
  color: var(--muted);
}
.history__empty-month-go {
  margin-top: 6px;
  min-height: 44px;
  padding: 0 2px;
  border: 0;
  background: none;
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  cursor: pointer;
}
.history__empty-month-go:hover { text-decoration: underline; }
</style>
