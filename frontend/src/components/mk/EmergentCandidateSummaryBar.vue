<template>
  <div v-if="count > 0" class="km__emergent-bar">
    <p class="km__emergent-summary">
      <strong>课堂延伸发现</strong>
      <span class="km__emergent-pending">待验证</span>
      <span class="km__emergent-count">{{ count }} 条线索</span>
    </p>
    <p class="km__emergent-note">只读线索，不计入图谱节点与掌握度</p>
    <button
      type="button"
      class="km__emergent-toggle"
      :aria-expanded="expanded"
      :aria-controls="controlsId"
      @click="emit('toggle')"
    >{{ expanded ? '收起线索' : '展开线索' }}</button>
  </div>
</template>

<script setup lang="ts">
defineProps<{ count: number; expanded: boolean; controlsId: string }>();
const emit = defineEmits<{ toggle: [] }>();
</script>

<style scoped>
/* 候选层摘要条（A11）：标题 + 待验证徽章 + 条数 + 只读说明 + 展开/收起；虚线只表示未验证候选关系。 */
.km__emergent-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin-top: var(--mk-space-4);
  padding: 8px 12px;
  border: 1px dashed var(--line);
  border-radius: var(--wf-radius-lg);
  background: var(--surface);
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}
.km__emergent-summary { display: inline-flex; align-items: center; gap: 6px; margin: 0; color: var(--ink); }
.km__emergent-summary strong { font-weight: 700; }
.km__emergent-pending { padding: 0 6px; border: 1px dashed var(--muted); border-radius: var(--wf-radius-xs); font-size: 11px; color: var(--muted); white-space: nowrap; }
.km__emergent-count { color: var(--muted); white-space: nowrap; }
.km__emergent-note { margin: 0; color: var(--muted); }
.km__emergent-toggle {
  margin-left: auto;
  padding: 2px 10px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-pill);
  background: var(--surface);
  color: var(--ink);
  font: inherit;
  cursor: pointer;
}
.km__emergent-toggle:focus-visible { outline: 2px solid var(--wf-border-focus, var(--line)); outline-offset: 2px; }
@media (max-width: 720px) {
  .km__emergent-bar { margin-top: var(--mk-space-3); padding: 8px 10px; }
  .km__emergent-toggle { margin-left: 0; }
}
</style>
