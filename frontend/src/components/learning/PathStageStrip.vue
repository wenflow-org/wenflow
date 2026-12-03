<template>
  <nav v-if="stages.length" class="path-strip" aria-label="路径阶段结构">
    <ol ref="listEl" class="path-strip__list">
      <li
        v-for="item in stages"
        :key="item.index"
        class="path-strip__item"
        :class="`path-strip__item--${item.status}`"
      >
        <button
          type="button"
          class="path-strip__btn"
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
  gap: 8px;
  list-style: none;
  margin: 0;
  padding: 2px 0 6px;
  overflow-x: auto;
  scrollbar-width: thin;
}

.path-strip__item {
  flex: 0 0 auto;
  min-width: 140px;
  max-width: 240px;
}

.path-strip__btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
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
  border-radius: 999px;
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
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
  color: var(--blue, #2563eb);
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
