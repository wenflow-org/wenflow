<template>
  <Teleport to="body">
    <div v-if="open" class="ach-modal" @mousedown.self="emit('close')">
      <div
        ref="panelEl"
        class="ach-modal__panel"
        :class="panelClass"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="labelledby"
        tabindex="-1"
        @keydown="onKeydown"
      >
        <button type="button" class="ach-modal__close" :aria-label="closeLabel" @click="emit('close')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
        <slot />
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';

/**
 * 成就详情/分享共用的模态壳：Teleport + 遮罩 + role=dialog/aria-modal + 焦点圈定。
 * 打开时把焦点移到面板，关闭时还给触发元素；Esc 关闭、点遮罩关闭、Tab 在面板内循环。
 * 详情里再开分享时两层各自独立：分享层后挂载，DOM 顺序靠后，叠在详情之上。
 */
const props = withDefaults(defineProps<{
  open: boolean;
  labelledby: string;
  closeLabel?: string;
  panelClass?: string;
}>(), { closeLabel: '关闭', panelClass: '' });
const emit = defineEmits<{ close: [] }>();

const panelEl = ref<HTMLElement | null>(null);
let previousFocus: HTMLElement | null = null;

function focusables(): HTMLElement[] {
  const root = panelEl.value;
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [href], select:not([disabled])'
  ));
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('close');
    return;
  }
  if (event.key !== 'Tab') return;
  const root = panelEl.value;
  if (!root) return;
  const list = focusables();
  if (!list.length) { event.preventDefault(); return; }
  const first = list[0];
  const last = list[list.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || active === root || !root.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last || active === root) {
    event.preventDefault();
    first.focus();
  }
}

watch(() => props.open, async (open) => {
  if (open) {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    await nextTick();
    panelEl.value?.focus();
  } else {
    const target = previousFocus;
    previousFocus = null;
    if (target && target.isConnected) target.focus();
  }
}, { immediate: true });

onBeforeUnmount(() => {
  const target = previousFocus;
  previousFocus = null;
  if (target && target.isConnected) target.focus();
});
</script>

<style scoped>
.ach-modal {
  position: fixed; inset: 0; z-index: 80;
  display: grid; place-items: center;
  padding: 16px;
  /* 2026-12-21 R11：原 --ink 45% 遮罩在暗色下反向变成亮灰雾面（ink 翻成浅色，叠在深色页上发白）。
     对齐全局 .mk-modal：统一走 --wf-overlay（浅色 rgba(15,23,42,.45) / 暗色 rgba(3,7,14,.62)）。 */
  background: var(--wf-overlay);
}
.ach-modal__panel {
  position: relative;
  width: min(480px, 100%);
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  display: grid; gap: 14px;
  padding: 22px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  box-shadow: var(--wf-shadow-modal);
  outline: none;
}
.ach-modal__panel:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.ach-modal__close {
  position: absolute; top: 10px; right: 10px;
  width: 36px; height: 36px;
  border: 0; border-radius: var(--wf-radius-md);
  background: transparent; color: var(--muted);
  display: grid; place-items: center;
  cursor: pointer;
}
.ach-modal__close:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); color: var(--ink); }
.ach-modal__close:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
@media (prefers-reduced-motion: no-preference) {
  /* 2026-12-21 R11：遮罩不做 opacity 淡入（首帧须到位，对齐 mk-modal 12-21 修复）；
     面板入场只做位移+缩放，不动 opacity（否则首帧半透明会透出底页）。 */
  .ach-modal__panel { animation: ach-panel-in 0.18s var(--wf-ease-out, ease) both; }
}
@keyframes ach-panel-in { from { transform: translateY(6px) scale(0.98); } to { transform: none; } }
@media (max-width: 640px) {
  .ach-modal { padding: 10px; align-items: end; }
  .ach-modal__panel { width: 100%; max-height: calc(100vh - 20px); padding: 18px 16px; }
}
</style>
