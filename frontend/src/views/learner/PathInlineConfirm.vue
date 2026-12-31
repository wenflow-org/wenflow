<template>
  <Teleport to="body">
    <div
      class="v2-portal pcard-confirm-mask"
      @mousedown.self="onCancel"
      @click.stop
    >
      <div
        ref="rootEl"
        class="pcard__confirm"
        role="dialog"
        aria-modal="true"
        :aria-label="ariaLabel"
        :aria-busy="busy ? 'true' : undefined"
        tabindex="-1"
        :data-path-confirm="`${kind}:${cardId}`"
        @click.stop
        @keydown="onKeydown"
      >
        <h2 class="pcard__confirm-heading">{{ headingText }}</h2>
        <p class="pcard__confirm-msg">
          <template v-if="kind === 'delete'">删除<span class="pcard__confirm-name">「<strong class="pcard__confirm-title" :title="title">{{ title }}</strong>」</span>？<template v-if="scaleText">含 {{ scaleText }}。</template>这条路径及学习进度、掌握记录、知识图谱关联将永久删除，无法恢复；历史课堂记录保留在学习历史。</template>
          <template v-else>归档路径<span class="pcard__confirm-name">「<strong class="pcard__confirm-title" :title="title">{{ title }}</strong>」</span>？{{ message }}</template>
        </p>
        <div class="pcard__confirm-actions">
          <button ref="cancelEl" type="button" class="pcard__confirm-no" :disabled="busy" @click="onCancel">取消</button>
          <button
            type="button"
            class="pcard__confirm-yes"
            :class="{ 'pcard__confirm-yes--archive': kind === 'archive' }"
            :disabled="busy"
            @click="onConfirm"
          >{{ busy ? busyText : confirmText }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useEscape } from '@/views/admin/useEscape';
import { buildDeletePathScaleText } from './pathInlineConfirm';

/**
 * 路径操作确认弹窗（删除 / 归档共用）：
 * - 通过 Teleport 挂载到 body（带 v2-portal 令牌与高于公告栏的模态层 z-index），不撑高卡片网格；
 * - 文案写明具体路径标题（可截断 + title 全文）与删除规模（节课 / 阶段，数据可得才写）；
 * - 打开时聚焦安全按钮「取消」；Tab 在弹层内循环，不落到危险操作或背景卡片；
 * - Esc（useEscape 栈）或点遮罩取消（提交中不响应），由父组件关闭后把焦点还给 ⋯ 触发器；
 * - 提交中按钮 disabled + aria-busy，焦点留在弹层容器上不丢到 body。
 */
const props = defineProps<{
  cardId: string;
  title: string;
  kind: 'delete' | 'archive';
  busy: boolean;
  lessons?: number;
  stages?: number;
  message?: string;
}>();
const emit = defineEmits<{ confirm: []; cancel: [] }>();

const rootEl = ref<HTMLElement | null>(null);
const cancelEl = ref<HTMLButtonElement | null>(null);
const scaleText = computed(() => buildDeletePathScaleText({ lessons: props.lessons, stages: props.stages }));
const headingText = computed(() => (props.kind === 'delete' ? '删除学习路径' : '归档学习路径'));
const ariaLabel = computed(() => `${props.kind === 'delete' ? '确认删除路径' : '确认归档路径'}：${props.title}`);
const confirmText = computed(() => (props.kind === 'delete' ? '永久删除' : '归档'));
const busyText = computed(() => (props.kind === 'delete' ? '删除中…' : '归档中…'));

function focusCancel() {
  cancelEl.value?.focus({ preventScroll: true });
}

onMounted(() => {
  void nextTick(focusCancel);
});

/* 提交中按钮被禁用会让焦点掉到 body：先把焦点收到弹层容器上，Tab 也不会逃出。 */
watch(() => props.busy, async (busy) => {
  if (!busy) return;
  await nextTick();
  rootEl.value?.focus({ preventScroll: true });
});

function onConfirm() {
  if (props.busy) return;
  emit('confirm');
}
function onCancel() {
  if (props.busy) return;
  emit('cancel');
}

/* Esc 用全站 useEscape 栈：只关最上层；关闭动作交给父组件（同时负责还焦点）。 */
useEscape(() => true, () => {
  if (!props.busy) emit('cancel');
});

/** Tab 圈定：只在弹层内可用按钮间循环；提交中无可用按钮时停在容器上。 */
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Tab') return;
  event.preventDefault();
  const items = Array.from(rootEl.value?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []);
  if (!items.length) {
    rootEl.value?.focus({ preventScroll: true });
    return;
  }
  const active = document.activeElement;
  const at = items.indexOf(active as HTMLButtonElement);
  const next = at < 0 ? (event.shiftKey ? items.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + items.length) % items.length;
  items[next]?.focus({ preventScroll: true });
}
</script>

<style scoped>
.pcard-confirm-mask {
  position: fixed;
  inset: 0;
  z-index: calc(var(--mk-z-modal, 300) + 10);
  display: grid;
  place-items: center;
  padding: 16px;
  background: var(--wf-overlay, rgba(15, 23, 42, 0.56));
  backdrop-filter: blur(2px);
}
@media (prefers-reduced-motion: no-preference) {
  .pcard-confirm-mask { animation: pcard-confirm-mask-in 0.16s ease both; }
  .pcard__confirm { animation: pcard-confirm-in 0.18s var(--wf-ease-out, ease) both; }
}
@keyframes pcard-confirm-mask-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes pcard-confirm-in { from { opacity: 0; transform: translateY(6px) scale(0.98); } to { opacity: 1; transform: none; } }

.pcard__confirm {
  width: min(440px, 100%);
  max-height: calc(100vh - 32px);
  overflow: auto;
  display: grid;
  gap: 10px;
  padding: 20px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  box-shadow: var(--shadow-md);
}
.pcard__confirm:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.pcard__confirm-heading {
  margin: 0;
  font-size: calc(17px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--ink);
}
/* 文案独占一行，标题连引号整体截断、悬停 title 看全文（读屏仍读完整 DOM 文本）。 */
.pcard__confirm-msg {
  margin: 0;
  min-width: 0;
  font-size: calc(13.5px * var(--mk-fs-scale));
  line-height: 1.65;
  color: var(--muted);
}
.pcard__confirm-name {
  display: inline-block;
  max-width: 100%;
  vertical-align: bottom;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pcard__confirm-title {
  color: var(--ink);
  font-weight: 800;
}
.pcard__confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
.pcard__confirm-yes,
.pcard__confirm-no {
  min-height: 40px;
  padding: 0 16px;
  border-radius: var(--wf-radius-md);
  font-family: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 800;
  cursor: pointer;
  transition: filter 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.pcard__confirm-yes {
  border: 0;
  background: var(--red);
  color: var(--text-on-primary);
}
.pcard__confirm-yes:hover { filter: brightness(1.06); }
.pcard__confirm-no {
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--muted);
}
.pcard__confirm-no:hover { color: var(--ink); border-color: color-mix(in srgb, var(--ink) 30%, transparent); }
/* 归档≠删除：确认主按钮用品牌蓝（数据保留、仅从列表隐藏），与红色的删除区分 */
.pcard__confirm-yes--archive { background: var(--blue-deep); }
.pcard__confirm-yes:disabled,
.pcard__confirm-no:disabled { opacity: 0.55; cursor: not-allowed; }
.pcard__confirm-yes:focus-visible,
.pcard__confirm-no:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
@media (max-width: 1023px) {
  .pcard__confirm-yes,
  .pcard__confirm-no { min-height: 44px; }
}
</style>
