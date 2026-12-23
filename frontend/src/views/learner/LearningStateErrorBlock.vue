<template>
  <div class="chart__empty" role="alert">
    <strong>{{ title }}</strong>
    <p>{{ message }}<span v-if="$slots.default" class="chart__empty-extra"><slot /></span></p>
    <button type="button" class="chart__retry" :disabled="busy" @click="emit('retry')">
      {{ busy ? '读取中…' : retryText }}
    </button>
  </div>
</template>

<script setup lang="ts">
/* 学习状态页内联错误块（2026-12-19 错误态走查）：统一标题/说明/重试按钮，
   不再让各数据源各写一套「取不到 / 重新读取 / 重试 / 刷新页面重试」的碎片文案。 */
withDefaults(defineProps<{ title: string; message?: string; busy?: boolean; retryText?: string }>(), {
  message: '网络或服务暂时不可用，稍后再试。',
  busy: false,
  retryText: '重新读取',
});
const emit = defineEmits<{ (e: 'retry'): void }>();
</script>

<style scoped>
/* 与学习状态页旧 .chart__empty / .chart__retry 同款；抽出后自带 scoped 样式，
   父页 .chart__empty（其余空态在用）保持不变。 */
.chart__empty {
  padding: 30px 0; text-align: center; color: var(--faint);
  font-size: calc(13px * var(--mk-fs-scale));
  border: 1px dashed var(--line); border-radius: var(--wf-radius-xl); background: var(--canvas);
}
.chart__empty strong { font-size: calc(14px * var(--mk-fs-scale)); color: var(--muted); display: block; margin-bottom: 6px; }
.chart__empty p { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--faint); }
.chart__empty-extra { margin-left: 4px; }
.chart__retry {
  margin-top: 10px; min-height: 36px;
  font: inherit; font-size: var(--mk-fs-12); font-weight: 800; color: var(--blue-deep);
  border: 1px solid color-mix(in srgb, var(--blue) 40%, transparent);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
  padding: 7px 14px; border-radius: var(--wf-radius-md); cursor: pointer;
  transition: background var(--wf-duration-fast, 120ms) ease;
}
.chart__retry:hover:not(:disabled) { background: color-mix(in srgb, var(--blue) 12%, transparent); }
.chart__retry:disabled { opacity: .6; cursor: default; }
@media (max-width: 1100px) { .chart__empty { padding: 24px 0; } }
</style>
