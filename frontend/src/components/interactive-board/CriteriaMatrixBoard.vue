<template>
  <div class="wfcm">
    <!-- 顶部标尺要件栏：始终钉在上方，点击高亮对应线索 -->
    <div class="wfcm__crits" role="group" aria-label="对照标尺">
      <span class="wfcm__label">标尺：</span>
      <button
        v-for="c in board.criteria"
        :key="c.id"
        type="button"
        class="wfcm__crit"
        :class="{ 'is-active': focusCritId === c.id }"
        :title="c.hint || c.label"
        :aria-pressed="focusCritId === c.id"
        @click="toggleFocusCrit(c.id)"
      >{{ c.label }}</button>
    </div>

    <!-- 下方全量摊开全部样本（绝不藏进 Tab，一眼扫全） -->
    <div class="wfcm__list">
      <article v-for="s in board.samples" :key="s.id" class="wfcm__card">
        <div class="wfcm__head">
          <strong class="wfcm__sample-label">{{ s.label }}</strong>
          <div v-if="board.selfCheck !== false" class="wfcm__marks">
            <button
              v-for="c in board.criteria"
              :key="c.id"
              type="button"
              class="wfcm__mark"
              :class="[`is-${getMark(s.id, c.id)}`, { 'is-focus': focusCritId === c.id }]"
              :title="`点击标记「${s.label}」对「${c.label}」的判断`"
              :data-wf-mark="`${s.id}:${c.id}`"
              @click="cycleMark(s.id, c.id, s.label, c.label)"
            >
              <span>{{ c.label }}</span>
              <b>{{ markSymbol(getMark(s.id, c.id)) }}</b>
            </button>
          </div>
        </div>
        <p class="wfcm__text">{{ s.text }}</p>
        <div v-if="focusCritId && s.cues?.[focusCritId]" class="wfcm__cue">
          线索：{{ s.cues[focusCritId] }}
        </div>
      </article>
    </div>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import type { InteractiveCriteriaItem, InteractiveSampleItem } from '@/utils/interactiveBoardMath';

type MarkState = 'none' | 'yes' | 'unsure' | 'no';
const ORDER: MarkState[] = ['none', 'yes', 'unsure', 'no'];

const props = defineProps<{
  board: {
    kind: 'criteria-matrix';
    title: string;
    criteria: InteractiveCriteriaItem[];
    samples: InteractiveSampleItem[];
    selfCheck?: boolean;
  };
}>();

const emit = defineEmits<{ (e: 'interact', summary: string): void }>();

const focusCritId = ref<string | null>(null);
const marks = reactive<Record<string, MarkState>>({});

watch(() => JSON.stringify(props.board), () => {
  focusCritId.value = null;
  for (const k of Object.keys(marks)) delete marks[k];
});

function getMark(sampleId: string, critId: string): MarkState {
  return marks[`${sampleId}::${critId}`] || 'none';
}

function markSymbol(m: MarkState): string {
  if (m === 'yes') return '✓';
  if (m === 'unsure') return '?';
  if (m === 'no') return '✗';
  return '○';
}

function markWord(m: MarkState): string {
  if (m === 'yes') return '具备';
  if (m === 'unsure') return '存疑';
  if (m === 'no') return '缺失';
  return '未标';
}

function toggleFocusCrit(id: string) {
  focusCritId.value = focusCritId.value === id ? null : id;
}

function cycleMark(sampleId: string, critId: string, sampleLabel: string, critLabel: string) {
  const key = `${sampleId}::${critId}`;
  const cur = marks[key] || 'none';
  const next = ORDER[(ORDER.indexOf(cur) + 1) % ORDER.length];
  marks[key] = next;
  emit('interact', `自标「${sampleLabel}」的「${critLabel}」=${markWord(next)}`);
}
</script>

<style scoped>
.wfcm { display: flex; flex-direction: column; gap: var(--wf-space-2); }
.wfcm__crits { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-2); }
.wfcm__label { font-size: var(--mk-fs-micro); color: var(--wf-muted); font-weight: 600; }
.wfcm__crit {
  font: inherit; font-size: var(--mk-fs-micro); font-weight: 600; padding: var(--wf-space-1) var(--wf-space-3); border-radius: var(--wf-radius-pill);
  border: 1px solid var(--wf-border); background: var(--wf-surface); color: var(--wf-ink); cursor: pointer;
}
.wfcm__crit.is-active { background: var(--wf-accent-soft); border-color: var(--wf-accent); color: var(--blue-deep); }
.wfcm__list { display: flex; flex-direction: column; gap: var(--wf-space-2); }
.wfcm__card {
  background: var(--wf-surface); border: 1px solid var(--wf-border); border-radius: var(--wf-radius-lg);
  padding: var(--wf-space-2) var(--wf-space-3); display: flex; flex-direction: column; gap: var(--wf-space-1);
}
.wfcm__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
.wfcm__sample-label { font-size: var(--mk-fs-micro); color: var(--wf-ink); }
.wfcm__marks { display: flex; flex-wrap: wrap; gap: 4px; }
.wfcm__mark {
  display: inline-flex; align-items: center; gap: 4px; font: inherit; font-size: var(--mk-fs-micro);
  min-height: 28px; padding: var(--wf-space-1) var(--wf-space-3); border-radius: var(--wf-radius-pill); border: 1px solid var(--wf-border);
  background: var(--wf-surface-2); color: var(--wf-muted); cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.wfcm__mark:hover { border-color: var(--wf-accent); color: var(--wf-ink); }
.wfcm__mark.is-focus { border-color: var(--wf-accent); }
.wfcm__mark.is-yes { border-color: var(--wf-ok); color: var(--wf-ok); background: color-mix(in srgb, var(--wf-ok) 12%, transparent); font-weight: 600; }
.wfcm__mark.is-unsure { border-color: var(--wf-warm); color: var(--wf-warm); background: var(--wf-warm-soft); font-weight: 600; }
.wfcm__mark.is-no { border-color: var(--red); color: var(--red); background: color-mix(in srgb, var(--red) 12%, transparent); font-weight: 600; }
.wfcm__text { margin: 0; font-size: var(--mk-fs-body); line-height: 1.55; color: var(--wf-ink); }
.wfcm__cue { font-size: var(--mk-fs-micro); color: var(--blue-deep); background: var(--wf-accent-soft); padding: var(--wf-space-1) var(--wf-space-2); border-radius: var(--wf-radius-sm); }
</style>
