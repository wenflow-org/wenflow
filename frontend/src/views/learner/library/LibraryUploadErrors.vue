<template>
  <!-- GL-06（2027-01-01）：上传校验错误从「页头下一段裸文字」改为独立警示卡：图标 + 标题 + 逐条原因 + 关闭。
       出现时若不在可视区自动滚到错误条，避免用户在页面下方拖拽上传后完全看不到反馈。 -->
  <div v-if="errors.length" ref="root" class="lib-upload-error" role="alert">
    <span class="lib-upload-error__icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
    </span>
    <div class="lib-upload-error__body">
      <strong class="lib-upload-error__title">有 {{ errors.length }} 个文件未上传</strong>
      <ul class="lib-upload-error__list">
        <li v-for="(message, index) in errors" :key="index">{{ message }}</li>
      </ul>
    </div>
    <button type="button" class="lib-upload-error__close" aria-label="关闭上传错误提示" @click="emit('dismiss')">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
    </button>
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';

const props = defineProps<{ errors: string[] }>();
const emit = defineEmits<{ dismiss: [] }>();
const root = ref<HTMLElement | null>(null);

watch(() => props.errors, async (list) => {
  if (!list.length) return;
  await nextTick();
  const el = root.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  /* 顶栏 61px 内不遮挡才算可见；在页面下方拖拽/选择文件时错误条可能在首屏之外，滚到它。 */
  if (rect.top < 76 || rect.bottom > window.innerHeight - 12) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}, { deep: true });
</script>

<style scoped>
.lib-upload-error {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 12px 12px 14px;
  border: 1px solid color-mix(in srgb, var(--red) 32%, var(--line));
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--red) 6%, var(--surface));
  color: var(--red-ink);
}
.lib-upload-error__icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--red) 12%, transparent);
  color: var(--red);
}
.lib-upload-error__body { flex: 1; min-width: 0; }
.lib-upload-error__title {
  display: block;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--red-ink);
  line-height: 1.5;
}
.lib-upload-error__list {
  margin: 4px 0 0;
  padding-left: 18px;
  display: grid;
  gap: 3px;
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.65;
  color: var(--muted);
}
.lib-upload-error__close {
  flex: none;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  margin: -4px -4px 0 0;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: none;
  color: var(--muted);
  cursor: pointer;
}
.lib-upload-error__close:hover { color: var(--ink); background: color-mix(in srgb, var(--ink) 6%, transparent); }
@media (max-width: 640px) {
  .lib-upload-error { gap: 8px; padding: 10px 8px 10px 10px; }
  .lib-upload-error__icon { width: 26px; height: 26px; }
  .lib-upload-error__close { width: 40px; height: 40px; margin: -6px -4px 0 0; }
}
</style>
