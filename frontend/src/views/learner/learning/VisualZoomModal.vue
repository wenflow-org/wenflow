<template>
  <div class="visualmodal" role="dialog" aria-modal="true" aria-label="查看教学配图" @click.self="$emit('close')">
    <button type="button" class="visualmodal__close" aria-label="关闭图片" @click="$emit('close')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
    <img :src="zoom.url" :alt="zoom.caption || '教学配图'" />
    <p v-if="zoom.caption" class="visualmodal__caption">{{ zoom.caption }}</p>
  </div>
</template>

<script setup lang="ts">
/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * 只负责教学配图/用户图片的放大层展示；打开哪张图与关闭状态仍由主 SFC 维护。
 */
defineProps<{
  zoom: { url: string; caption?: string | null };
}>();
defineEmits<{ (e: 'close'): void }>();
</script>

<style scoped>
/* 配图放大层：与结构图/位置线图的放大口径一致，窄屏可看原图 */
.visualmodal {
  position: fixed; inset: 0; z-index: 96; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px; padding: 20px;
  background: rgba(15, 23, 42, .94);
  animation: v2-fade-in var(--wf-duration-fast) var(--wf-ease-out);
}
.visualmodal img {
  max-width: calc(94vw / var(--vp-zoom, 1)); max-height: calc(82vh / var(--vp-zoom, 1)); width: auto; height: auto;
  background: var(--surface); border-radius: var(--wf-radius-md); box-shadow: var(--wf-shadow-modal);
  animation: v2-modal-in var(--wf-duration-normal) var(--wf-ease-out);
}
.visualmodal__caption { margin: 0; max-width: 940px; color: var(--text-on-primary); font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.5; text-align: center; }
.visualmodal__close {
  position: absolute; top: 14px; right: 14px; width: 36px; height: 36px;
  border: 1px solid color-mix(in srgb, var(--text-on-primary) 35%, transparent); border-radius: 50%;
  background: rgba(15,23,42,.45); color: var(--text-on-primary); font-size: calc(16px * var(--mk-fs-scale)); cursor: pointer;
  transition: background var(--wf-duration-fast) var(--wf-ease-out), border-color var(--wf-duration-fast) var(--wf-ease-out);
}
.visualmodal__close:hover {
  background: rgba(15, 23, 42, 0.72);
  border-color: color-mix(in srgb, var(--text-on-primary) 60%, transparent);
}
</style>
