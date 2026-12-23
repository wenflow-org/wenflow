<template>
  <div class="supmodal" @click.self="$emit('close')">
    <div class="supmodal__card" role="dialog" aria-label="补充资料原文">
      <div class="supmodal__head">
        <strong>{{ preview.title }}</strong>
        <button ref="closeBtn" type="button" class="supmodal__close" aria-label="关闭" @click="$emit('close')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <div class="supmodal__body">
        <p v-if="preview.loading" class="supmodal__loading">正在读取原文…</p>
        <p v-else class="supmodal__text">{{ preview.text }}</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * 只负责教师补充材料原文弹层的展示；正文拉取、焦点归还与关闭逻辑仍由主 SFC 维护。
 * focusClose 供主 SFC 在打开后把焦点交给关闭键（与原 `supCloseBtn.value?.focus()` 等价）。
 */
import { ref } from 'vue';

defineProps<{
  preview: { open: boolean; loading: boolean; title: string; text: string };
}>();
defineEmits<{ (e: 'close'): void }>();

const closeBtn = ref<HTMLButtonElement | null>(null);
function focusClose() {
  closeBtn.value?.focus();
}
defineExpose({ focusClose });
</script>

<style scoped>
/* 补充材料弹层 */
.supmodal { position: fixed; inset: 0; z-index: 90; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--wf-overlay); animation: v2-fade-in var(--wf-duration-fast) var(--wf-ease-out); }
.supmodal__card { width: min(640px, 100%); max-height: calc(80vh / var(--vp-zoom, 1)); display: flex; flex-direction: column; background: var(--surface); border-radius: var(--wf-radius-xl); /* 圆角阶梯：弹层 */ box-shadow: var(--wf-shadow-modal); animation: v2-modal-in var(--wf-duration-normal) var(--wf-ease-out); }
.supmodal__head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3); padding: 12px 16px; border-bottom: 1px solid var(--line); }
.supmodal__head strong { font-size: calc(14px * var(--mk-fs-scale)); }
.supmodal__close { border: 0; border-radius: var(--wf-radius-sm); background: transparent; font-size: calc(14px * var(--mk-fs-scale)); cursor: pointer; color: var(--muted); transition: background var(--wf-duration-fast) var(--wf-ease-out), color var(--wf-duration-fast) var(--wf-ease-out); }
.supmodal__body { padding: 12px 16px 16px; overflow-y: auto; }
.supmodal__text, .supmodal__loading { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.7; white-space: pre-wrap; word-break: break-word; color: var(--ink); }
/* 补充资料弹窗已全部令牌化（--surface/--line/--muted/--ink），投影走 --wf-shadow-modal 自动翻转，
   原暗色逐条覆写块退役；仅保留关闭钮 hover 的暗色轻底 */
[data-theme='dark'] .supmodal__close:hover { background: color-mix(in srgb, var(--ink) 8%, transparent); }
</style>
