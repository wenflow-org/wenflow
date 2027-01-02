<template>
  <div class="ready" :class="{ 'ready--blocked': blocked }" role="region" aria-label="本节完成提示">
    <div class="ready__body">
      <strong>{{ title }}</strong>
      <span v-if="blocked">{{ text }}</span>
    </div>
    <div class="ready__actions">
      <button
        v-if="secondaryLabel"
        type="button"
        class="ready__secondary"
        :disabled="secondaryDisabled"
        @click="$emit('secondary')"
      >{{ secondaryLabel }}</button>
      <button
        type="button"
        :class="[blocked ? 'btn-ghost' : 'btn-primary', 'ready__go']"
        @click="$emit('action')"
      >{{ actionLabel }}</button>
    </div>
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
  /** 可选的次要出口（如：提前结束不计完成）；不给就不渲染 */
  secondaryLabel?: string;
  secondaryDisabled?: boolean;
}>();
defineEmits<{ (e: 'action'): void; (e: 'secondary'): void }>();
</script>

<style scoped>
/* 结束提示条：完成条件满足后常驻在输入区上方，用成功色轻提示，不抢小测/门禁。
   2027-01-02 用户「反馈和对话叠起来了」：底部留 8px，不再让条底边与输入区 border-top
   叠在同一条线上（原先 margin-bottom 0，条像压在输入框上）。 */
.ready {
  margin: 8px 16px 8px;
  padding: 9px 12px;
  display: flex; align-items: center; gap: var(--wf-space-3);
  border: 1px solid color-mix(in srgb, var(--green) 32%, var(--line));
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--green) 7%, var(--surface));
  flex: 0 0 auto;
}
@media (max-width: 900px) { .ready { margin: 8px 14px 8px; } }
.ready__body { flex: 1 1 auto; min-width: 0; display: grid; gap: 2px; }
.ready__body strong { font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink); }
.ready__body span { font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--muted); }
.ready__actions { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 6px; }
.ready__go { flex: 0 0 auto; }
.ready__secondary {
  flex: 0 0 auto; min-height: 32px; padding: 4px 8px;
  border: 0; background: transparent; color: var(--muted);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600;
  text-decoration: underline; text-underline-offset: 3px; cursor: pointer;
}
.ready__secondary:hover:not(:disabled) { color: var(--ink); }
.ready__secondary:disabled { opacity: 0.5; cursor: default; }
.ready__secondary:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; border-radius: 6px; }
/* 契约未过：用暖色说明「还差终检」，但不给会失败的完成动作 */
.ready--blocked {
  border-color: color-mix(in srgb, var(--amber) 35%, var(--line));
  background: color-mix(in srgb, var(--amber) 7%, var(--surface));
}
.ready--blocked .ready__body strong { color: var(--amber-ink); }
</style>
