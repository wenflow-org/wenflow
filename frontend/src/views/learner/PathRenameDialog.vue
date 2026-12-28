<template>
  <Teleport to="body">
    <div v-if="open" class="v2-portal rename-mask" @mousedown.self="onCancel">
      <form
        ref="dialogEl"
        class="rename-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="path-rename-title"
        @submit.prevent="onSubmit"
        @keydown="onDialogKeydown"
      >
        <h2 id="path-rename-title" class="rename-dialog__title">重命名路径</h2>
        <p class="rename-dialog__desc">只改显示标题，不影响阶段、任务与学习记录。</p>
        <label class="rename-dialog__label" for="path-rename-input">路径标题</label>
        <input
          id="path-rename-input"
          ref="inputEl"
          v-model="draft"
          class="rename-dialog__input"
          type="text"
          :maxlength="MAX_LENGTH"
          autocomplete="off"
          :disabled="busy"
          :aria-invalid="shownError ? 'true' : undefined"
          aria-describedby="`path-rename-hint${shownError ? ' path-rename-error' : ''}`"
          @keydown.enter.prevent="onSubmit"
        />
        <p id="path-rename-hint" class="rename-dialog__hint">1–{{ MAX_LENGTH }} 个字符 · Enter 保存 · Esc 取消</p>
        <p v-if="shownError" id="path-rename-error" class="rename-dialog__error" role="alert">{{ shownError }}</p>
        <div class="rename-dialog__actions">
          <button type="button" class="rename-dialog__cancel" :disabled="busy" @click="onCancel">取消</button>
          <button type="submit" class="rename-dialog__save" :disabled="busy || !canSubmit">{{ busy ? '保存中…' : '保存' }}</button>
        </div>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

/**
 * 路径重命名弹层（可访问）：role=dialog + aria-modal + 焦点圈定 + 打开即聚焦/全选标题；
 * Enter 提交（form submit）、Esc 取消、点遮罩取消；提交中禁用按钮与键盘取消。
 * 父组件负责 API/提示：成功后 open=false 关闭；失败 keep open 并把 error 传进来展示。
 */
const props = defineProps<{
  open: boolean;
  initialTitle: string;
  busy: boolean;
  error: string;
}>();
const emit = defineEmits<{ submit: [title: string]; cancel: [] }>();

const MAX_LENGTH = 120;
const draft = ref('');
const localError = ref('');
const dialogEl = ref<HTMLFormElement | null>(null);
const inputEl = ref<HTMLInputElement | null>(null);
const shownError = computed(() => localError.value || props.error);
const canSubmit = computed(() => {
  const next = draft.value.trim();
  return next.length > 0 && next.length <= MAX_LENGTH && next !== props.initialTitle;
});

watch(() => props.open, async (open) => {
  if (!open) return;
  draft.value = props.initialTitle;
  localError.value = '';
  await nextTick();
  inputEl.value?.focus();
  inputEl.value?.select();
}, { immediate: true });
watch(() => props.error, () => { localError.value = ''; });
watch(draft, () => { localError.value = ''; });

function onCancel() {
  if (props.busy) return;
  emit('cancel');
}

function onSubmit() {
  if (props.busy) return;
  const title = draft.value.trim();
  if (!title) {
    localError.value = '路径标题不能为空';
    inputEl.value?.focus();
    return;
  }
  if (title.length > MAX_LENGTH) {
    localError.value = `路径标题不能超过 ${MAX_LENGTH} 个字符`;
    inputEl.value?.focus();
    return;
  }
  if (title === props.initialTitle) return;
  localError.value = '';
  emit('submit', title);
}

/** Esc 取消；Tab 在弹层内循环，避免焦点落到蒙层背后的卡片上。 */
function onDialogKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    onCancel();
    return;
  }
  if (event.key !== 'Tab') return;
  const root = dialogEl.value;
  if (!root) return;
  const focusable = Array.from(root.querySelectorAll<HTMLElement>(
    'input:not([disabled]), button:not([disabled]), [href], select:not([disabled]), textarea:not([disabled])'
  ));
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !root.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last) {
    event.preventDefault();
    first.focus();
  }
}
</script>

<style scoped>
.rename-mask {
  position: fixed; inset: 0; z-index: calc(var(--mk-z-modal, 300) + 10);
  display: grid; place-items: center;
  padding: 16px;
  background: var(--wf-overlay, rgba(15, 23, 42, 0.56));
  backdrop-filter: blur(2px);
}
@media (prefers-reduced-motion: no-preference) {
  .rename-mask { animation: rename-mask-in 0.16s ease both; }
  .rename-dialog { animation: rename-dialog-in 0.18s var(--wf-ease-out, ease) both; }
}
@keyframes rename-mask-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes rename-dialog-in { from { opacity: 0; transform: translateY(6px) scale(0.98); } to { opacity: 1; transform: none; } }
.rename-dialog {
  width: min(440px, 100%);
  max-height: calc(100vh - 32px);
  overflow: auto;
  display: grid; gap: 8px;
  padding: 20px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  box-shadow: var(--shadow-md);
}
.rename-dialog__title { margin: 0; font-size: calc(17px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink); }
.rename-dialog__desc { margin: 0 0 4px; font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.6; color: var(--muted); }
.rename-dialog__label { font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--muted); }
.rename-dialog__input {
  width: 100%; min-height: 44px; padding: 0 12px;
  border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  background: var(--canvas); color: var(--ink);
  font-family: inherit; font-size: 16px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.rename-dialog__input:focus {
  outline: none; border-color: var(--blue);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--blue) 18%, transparent);
}
.rename-dialog__input[aria-invalid='true'] { border-color: var(--red); }
.rename-dialog__input:disabled { opacity: 0.65; }
.rename-dialog__hint { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--faint); }
.rename-dialog__error { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.5; color: var(--red-ink, var(--red)); font-weight: 700; }
.rename-dialog__actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
.rename-dialog__cancel,
.rename-dialog__save {
  min-height: 40px; padding: 0 16px; border-radius: var(--wf-radius-md);
  font-family: inherit; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 800; cursor: pointer;
  transition: filter 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.rename-dialog__cancel {
  border: 1px solid var(--line); background: var(--surface); color: var(--muted);
}
.rename-dialog__cancel:hover { color: var(--ink); border-color: color-mix(in srgb, var(--ink) 30%, transparent); }
.rename-dialog__save { border: 0; background: var(--blue); color: var(--text-on-primary); }
.rename-dialog__save:hover { filter: brightness(1.06); }
.rename-dialog__cancel:disabled,
.rename-dialog__save:disabled { opacity: 0.55; cursor: not-allowed; }
.rename-dialog__cancel:focus-visible,
.rename-dialog__save:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
@media (max-width: 1023px) {
  .rename-dialog__cancel,
  .rename-dialog__save { min-height: 44px; }
}
</style>
