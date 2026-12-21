<template>
  <div
    ref="rootEl"
    class="pcard__confirm"
    role="group"
    :aria-label="ariaLabel"
    :aria-busy="busy ? 'true' : undefined"
    tabindex="-1"
    :data-path-confirm="`${kind}:${cardId}`"
    @click.stop
    @keydown="onKeydown"
  >
    <span class="pcard__confirm-msg"><template v-if="kind === 'delete'">确认删除这条路径<span class="pcard__confirm-name">「<strong class="pcard__confirm-title" :title="title">{{ title }}</strong>」</span>？<template v-if="scaleText">含 {{ scaleText }}。</template>删除后不可自行恢复。</template><template v-else>归档路径<span class="pcard__confirm-name">「<strong class="pcard__confirm-title" :title="title">{{ title }}</strong>」</span>？{{ message }}</template></span>
    <span class="pcard__confirm-actions">
      <button
        type="button"
        class="pcard__confirm-yes"
        :class="{ 'pcard__confirm-yes--archive': kind === 'archive' }"
        :disabled="busy"
        @click="onConfirm"
      >{{ busy ? busyText : confirmText }}</button>
      <button ref="cancelEl" type="button" class="pcard__confirm-no" :disabled="busy" @click="onCancel">取消</button>
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useEscape } from '@/views/admin/useEscape';
import { buildDeletePathScaleText } from './pathInlineConfirm';

/**
 * 路径卡片内联确认条（删除 / 归档共用）：
 * - 文案写明具体路径标题（可截断 + title 全文）与删除规模（节课 / 阶段，数据可得才写）；
 * - 打开时聚焦安全按钮「取消」；Tab 在确认条内循环，不落到危险操作或卡片外；
 * - Esc 关闭（useEscape 栈，提交中不响应），由父组件关闭后把焦点还给 ⋯ 触发器；
 * - 提交中按钮 disabled + aria-busy，焦点留在确认条容器上不丢到 body。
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
const ariaLabel = computed(() => `${props.kind === 'delete' ? '确认删除路径' : '确认归档路径'}：${props.title}`);
const confirmText = computed(() => (props.kind === 'delete' ? '删除' : '归档'));
const busyText = computed(() => (props.kind === 'delete' ? '删除中…' : '归档中…'));

function focusCancel() {
  cancelEl.value?.focus({ preventScroll: true });
}

onMounted(() => {
  void nextTick(focusCancel);
});

/* 提交中按钮被禁用会让焦点掉到 body：先把焦点收到确认条容器上，Tab 也不会逃出。 */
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

/** Tab 圈定：只在确认条内可用按钮间循环；提交中无可用按钮时停在容器上。 */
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
.pcard__confirm {
  display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap;
  font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted);
  background: var(--canvas); border: 1px dashed var(--line);
  border-radius: var(--wf-radius-lg); padding: 9px 11px;
}
.pcard__confirm:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
/* 文案独占一行，标题连引号整体截断、悬停 title 看全文（读屏仍读完整 DOM 文本）；按钮右对齐下一行。 */
.pcard__confirm-msg { flex: 1 1 100%; min-width: 0; line-height: 1.55; }
.pcard__confirm-name {
  display: inline-block; max-width: 100%; vertical-align: bottom;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.pcard__confirm-title {
  color: var(--ink); font-weight: 800;
}
.pcard__confirm-actions { display: flex; gap: var(--wf-space-2); margin-left: auto; }
/* 防误触重设计（2026-09-27）：原来「删除/取消」是两粒挨着的小字，一记快 tap 就能
   确认销毁。改成实体按钮——「删除」实底红、「取消」描边 ghost，中间留 8px 间隔，
   高度 36 进触控带；文案补一句后果说明（不可自行恢复），给用户一次真正的阅读机会。 */
/* 卡内确认按钮（2026-11-06 §1）：与上方内嵌按钮同一档——8px 同心圆角、32 高、13 字；
   原来是 999 胶囊 + 36 高，与卡片 16 圆角不同心。≤1100 由媒体块抬回 40 触控带。 */
.pcard__confirm-yes {
  min-height: 32px; padding: 0 14px;
  border: 0; border-radius: var(--wf-radius-md);
  background: var(--red); color: var(--text-on-primary);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 800; cursor: pointer;
  transition: filter 0.15s ease;
}
.pcard__confirm-yes:hover { filter: brightness(1.06); }
.pcard__confirm-no {
  min-height: 32px; padding: 0 12px;
  border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  background: var(--surface); color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease;
}
.pcard__confirm-no:hover { color: var(--ink); border-color: color-mix(in srgb, var(--ink) 30%, transparent); }
/* 归档≠删除：确认主按钮用品牌蓝（数据保留、仅从列表隐藏），与红色的删除区分 */
.pcard__confirm-yes--archive { background: var(--blue-deep); }
.pcard__confirm-yes:disabled,
.pcard__confirm-no:disabled { opacity: 0.6; cursor: not-allowed; }
@media (max-width: 1023px) {
  /* 删除确认按钮同档：36 触控下沿（不回到 40，避免与同卡 32/36 的两套尺寸并存） */
  .pcard__confirm-yes,
  .pcard__confirm-no { min-height: 36px; }
}
</style>
