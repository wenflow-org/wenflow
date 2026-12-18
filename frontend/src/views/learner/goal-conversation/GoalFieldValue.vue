<!--
  目标规划左栏「已了解的情况」字段值（C-DESKTOP-04）：
  默认 5 行封顶（手机抽屉 4 行），实际被裁才给「展开全文」；复用 useClampedText 的实测逻辑。
  展开按钮是原生 button，键盘/触屏可达，完整文本不再只藏在 title 里。
-->
<template>
  <div class="field__value-wrap">
    <div
      ref="valueRef"
      class="field__value"
      :class="{ 'field__value--expanded': expanded }"
      :title="value"
    >{{ value }}</div>
    <button
      v-if="overflow"
      type="button"
      class="field__value-toggle"
      :aria-expanded="expanded"
      @click="toggle"
    >{{ expanded ? '收起' : '展开全文' }}</button>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, watch } from 'vue';
import { useClampedText } from '@/composables/learning/useClampedText';

const props = defineProps<{ value: string }>();
const clamp = useClampedText(() => props.value);
const { expanded, overflow, measure, toggle } = clamp;
const valueRef = clamp.el;
let observer: ResizeObserver | null = null;

/* 面板在 ≤1100 是折叠抽屉：挂载时 display:none 会让首次测量得到 0 高；
   ResizeObserver 在展开（0 → 有高）时补测；只在未展开态测量，避免把「收起」按钮测没。 */
function remeasure() { if (!expanded.value) measure(); }
onMounted(() => {
  nextTick(remeasure);
  if (valueRef.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(remeasure);
    observer.observe(valueRef.value);
  }
});
onBeforeUnmount(() => observer?.disconnect());
watch(() => props.value, remeasure);
</script>

<style scoped>
/* 覆盖 .goal .field__value 的 2 行 clamp：桌面 5 行、手机抽屉 4 行，仍保留省略号提示。 */
.goal .field__value { -webkit-line-clamp: 5; }
.goal .field__value--expanded { display: block; -webkit-line-clamp: unset; overflow: visible; }
.goal .field__value-wrap { min-width: 0; }
.goal .field__value-toggle {
  display: inline-flex; align-items: center; min-height: 28px;
  margin: 2px 0 0 -6px; padding: 2px 6px; border: 0; border-radius: var(--wf-radius-sm);
  background: none; color: var(--blue-deep);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.4; cursor: pointer;
}
.goal .field__value-toggle:hover { background: color-mix(in srgb, var(--blue) 8%, transparent); }
.goal .field__value-toggle:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
@media (max-width: 1100px) {
  .goal .field__value { -webkit-line-clamp: 4; }
}
</style>
