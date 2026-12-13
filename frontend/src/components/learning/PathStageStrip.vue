<template>
  <nav v-if="stages.length" class="path-strip" aria-label="路径阶段结构">
    <ol ref="listEl" class="path-strip__list" :class="{ 'path-strip__list--even': stages.length <= 6 }">
      <li
        v-for="item in stages"
        :key="item.index"
        class="path-strip__item"
        :class="`path-strip__item--${item.status}`"
      >
        <button
          type="button"
          class="path-strip__btn"
          :title="item.title"
          :aria-current="item.status === 'current' ? 'step' : undefined"
          @click="emit('select', item.index)"
        >
          <span class="path-strip__no">
            <svg v-if="item.status === 'done'" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
              <path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" />
            </svg>
            <template v-else>{{ item.number }}</template>
          </span>
          <span class="path-strip__title">{{ item.title }}</span>
          <span class="path-strip__state">{{ statusLabel(item.status) }}</span>
        </button>
      </li>
    </ol>
  </nav>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';

export interface PathStageStripItem {
  index: number;
  number: number;
  title: string;
  status: 'done' | 'current' | 'locked' | 'todo';
}

const props = defineProps<{
  stages: PathStageStripItem[];
}>();

const emit = defineEmits<{
  (e: 'select', index: number): void;
}>();

const listEl = ref<HTMLElement | null>(null);

function statusLabel(status: PathStageStripItem['status']): string {
  if (status === 'done') return '已完成';
  if (status === 'current') return '当前';
  if (status === 'locked') return '待解锁';
  return '可学习';
}

async function scrollCurrentIntoView() {
  await nextTick();
  const root = listEl.value;
  if (!root) return;
  const active = root.querySelector('.path-strip__item--current') as HTMLElement | null;
  if (active && typeof active.scrollIntoView === 'function') {
    active.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
}

onMounted(() => {
  void scrollCurrentIntoView();
});

watch(
  () => props.stages.map((s) => `${s.index}:${s.status}`).join(','),
  () => {
    void scrollCurrentIntoView();
  }
);
</script>

<style scoped>
.path-strip {
  margin: 14px 0 6px;
}

.path-strip__list {
  display: flex;
  align-items: stretch;
  gap: var(--wf-space-2);
  list-style: none;
  margin: 0;
  padding: 2px 0 6px;
  overflow-x: auto;
  /* 滚动条（2026-12-09 用户「横向滚动栏不要出现，好丑」）：这里不画任何滚动条。
     两条原因：① 原先写 scrollbar-width: thin，而 thin 在 Windows Chromium 上仍会渲染
     一条带上下三角箭头的原生槽（design-system.css 2026-11-05 已为此把全站 thin 改成 none）；
     ② 更隐蔽的是 Chromium 里 scrollbar-width 一旦非 auto，::-webkit-scrollbar 系列规则
     全部失效——本项目给 .v2-page * 画的 4px 半透明滑块因此落空，退化成原生粗槽。
     现在 none + 高度 0 彻底不画；滑动仍可用触控板横滚/Shift+滚轮，且
     scrollCurrentIntoView 会保证当前阶段始终滚进视口，不依赖滚动条提示「还有更多」。 */
  scrollbar-width: none;
}
.path-strip__list::-webkit-scrollbar {
  width: 0;
  height: 0;
}

/* 单项宽度（2026-12-05 走查）：原先固定 min 140 / max 240，3~4 个阶段时只占画布左半，
   右侧空出一大条；而每个标签又都被省略号截断。改成「跟着可用空间等分，但给下限」——
   横向放得下就等分吃满（标题不再被截），放不下就退回可滚动的最小档。 */
.path-strip__item {
  flex: 0 0 auto;
  min-width: 140px;
  max-width: 240px;
}
/* 只在「不超过 6 个阶段」的常见档等分：再多的长路径必须可滚动，强行等分会把标题挤没 */
@media (min-width: 900px) {
  .path-strip__list--even .path-strip__item {
    flex: 1 1 0;
    min-width: 0;
    max-width: none;
  }
}

.path-strip__btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 8px 11px;
  border-radius: var(--mk-radius-lg);
  border: 1px solid var(--line, rgba(15, 23, 42, 0.1));
  background: var(--surface, #fff);
  color: var(--ink, #0f172a);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.16s ease, background-color 0.16s ease, opacity 0.16s ease;
}

.path-strip__btn:hover {
  border-color: color-mix(in srgb, var(--blue, #2563eb) 45%, var(--line, #cbd5e1));
}

.path-strip__no {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: var(--mk-radius-pill);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  background: var(--mk-surface-2);
  color: var(--mk-muted);
}

.path-strip__title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--mk-fs-body);
  font-weight: 600;
  /* 2026-12-13 视觉回顾：1280 宽四阶段等分时，单行省略让四个阶段名都只剩半句
     （「拆出邮件句子的主干成…」），生命周期结构无法扫读。允许两行，仍超再省略。 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  white-space: normal;
  line-height: 1.35;
  /* 两行时避免「整段邮件逐句判断并修掉错 / 误」这种末行单字：优先均分两行 */
  text-wrap: balance;
  overflow: hidden;
}

.path-strip__state {
  flex: none;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}

.path-strip__item--current .path-strip__btn {
  border-color: color-mix(in srgb, var(--blue, #2563eb) 55%, var(--line, #cbd5e1));
  background: color-mix(in srgb, var(--blue, #2563eb) 8%, var(--surface, #fff));
}

.path-strip__item--current .path-strip__no {
  background: var(--blue, #2563eb);
  color: var(--mk-on-fill);
}

.path-strip__item--current .path-strip__state {
  color: var(--blue-deep, #2563eb);
  font-weight: 600;
}

.path-strip__item--done .path-strip__btn {
  opacity: 0.78;
}

.path-strip__item--done .path-strip__no {
  background: color-mix(in srgb, var(--green, #16a34a) 15%, var(--surface, #fff));
  color: var(--green, #16a34a);
}

.path-strip__item--locked .path-strip__btn,
.path-strip__item--todo .path-strip__btn {
  opacity: 0.72;
}
</style>
