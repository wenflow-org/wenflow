<template>
  <div class="ready" :class="{ 'ready--blocked': blocked }" role="region" aria-label="本节完成提示">
    <div class="ready__body">
      <strong>{{ title }}</strong>
      <span v-if="blocked">{{ text }}</span>
    </div>
    <button
      type="button"
      :class="[blocked ? 'btn-ghost' : 'btn-primary', 'ready__go']"
      @click="$emit('action')"
    >{{ actionLabel }}</button>
  </div>
</template>

<script setup lang="ts">
/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * 只负责「本节可以收课」/「还差课末检查」两种常驻提示条的展示；
 * 是否出现与动作去向仍由主 SFC 的 computed / handler 决定。
 */
defineProps<{
  blocked: boolean;
  title: string;
  text: string;
  actionLabel: string;
}>();
defineEmits<{ (e: 'action'): void }>();
</script>

<style scoped>
/* 结束提示条：完成条件满足后常驻在输入区上方，用成功色轻提示，不抢小测/门禁 */
.ready {
  margin: 8px 14px 0;
  padding: 9px 12px;
  display: flex; align-items: center; gap: var(--wf-space-3);
  border: 1px solid color-mix(in srgb, var(--green) 32%, var(--line));
  border-radius: var(--mk-radius-lg);
  background: color-mix(in srgb, var(--green) 7%, var(--surface));
  flex: 0 0 auto;
}
.ready__body { flex: 1 1 auto; min-width: 0; display: grid; gap: 2px; }
.ready__body strong { font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink); }
.ready__body span { font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--muted); }
.ready__go { flex: 0 0 auto; }
/* 契约未过：用暖色说明「还差终检」，但不给会失败的完成动作 */
.ready--blocked {
  border-color: color-mix(in srgb, var(--amber) 35%, var(--line));
  background: color-mix(in srgb, var(--amber) 7%, var(--surface));
}
.ready--blocked .ready__body strong { color: var(--amber-ink); }
</style>
