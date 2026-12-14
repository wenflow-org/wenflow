/**
 * 折叠文本（line-clamp）测量：溢出才给「展开全文」。
 *
 * 从 V2LearningPathDetail.vue 抽出的通用小 composable；Hero 简介/交付物与
 * 「设计意图」标题各用一份，测量时机（挂载、文本变化、窗口缩放）与原页面一致。
 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

export function isClampedOverflow(el: HTMLElement | null): boolean {
  if (!el) return false;
  return el.scrollHeight > el.clientHeight + 1;
}

export function useClampedText(text: () => string) {
  const expanded = ref(false);
  const overflow = ref(false);
  const el = ref<HTMLElement | null>(null);

  function measure() {
    overflow.value = !expanded.value && isClampedOverflow(el.value);
  }

  function toggle() {
    expanded.value = !expanded.value;
    if (!expanded.value) nextTick(measure);
  }

  watch(text, () => {
    expanded.value = false;
    nextTick(measure);
  });

  onMounted(() => {
    nextTick(measure);
    window.addEventListener('resize', measure);
  });
  onBeforeUnmount(() => window.removeEventListener('resize', measure));

  return { expanded, overflow, el, measure, toggle };
}
