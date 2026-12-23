<!--
  C 端「已了解的情况」管理台只读对照（2026-12-17）。
  C 端左栏 GoalInfoPanel 的字段、三态分组、计数与阶段状态字由
  components/goal/goalUnderstanding.ts 单源提供；本组件只管在目标页右栏的排版，
  不提供「开始新规划」等交互。
-->
<template>
  <section class="cp-goal-understood" aria-label="C 端已了解的情况">
    <div class="cp-goal-understood__head">
      <span class="cp-goal-understood__title">C 端已了解的情况</span>
      <span class="cp-goal-understood__count" :title="countTitle">
        <strong>{{ summary.filledCount }}</strong><span>/{{ summary.totalFields }}</span>
      </span>
    </div>
    <div
      class="cp-goal-understood__bar"
      role="progressbar"
      :title="barTitle"
      :aria-valuenow="summary.filledCount + summary.defaultCount"
      aria-valuemin="0"
      :aria-valuemax="summary.totalFields"
    >
      <i class="cp-goal-understood__bar-done" :style="{ width: pct(summary.filledCount) }"></i>
      <i class="cp-goal-understood__bar-default" :style="{ width: pct(summary.defaultCount) }"></i>
    </div>
    <div class="cp-goal-understood__stage">{{ summary.stageLabel }}</div>

    <ul class="cp-goal-understood__list">
      <li v-for="f in summary.doneFields" :key="f.key" class="up-field up-field--done">
        <span class="up-field__mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="10" height="10"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"></path></svg>
        </span>
        <div class="up-field__body">
          <div class="up-field__label">{{ f.label }}</div>
          <div v-if="f.value" class="up-field__value" :title="f.value">{{ f.value }}</div>
        </div>
      </li>
    </ul>

    <div v-if="summary.defaultFields.length" class="up-group">
      <div class="up-group__head">由导师为你安排（{{ summary.defaultFields.length }}）</div>
      <ul class="cp-goal-understood__list">
        <li v-for="f in summary.defaultFields" :key="f.key" class="up-field up-field--default">
          <span class="up-field__mark up-field__mark--default" aria-hidden="true">·</span>
          <div class="up-field__body">
            <div class="up-field__label">{{ f.label }}</div>
            <div v-if="f.value" class="up-field__value" :title="f.value">{{ f.value }}</div>
          </div>
        </li>
      </ul>
    </div>

    <div v-if="summary.todoFields.length && summary.entryState !== 'exploratory'" class="up-group">
      <div class="up-group__head">{{ summary.todoHeadLabel }}（{{ summary.todoFields.length }}）</div>
      <ul class="up-tags">
        <li v-for="f in summary.todoFields" :key="f.key" class="up-tag"><span aria-hidden="true">○</span>{{ f.label }}</li>
      </ul>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { GoalUnderstandingSummary } from '@/components/goal/goalUnderstanding'

type GoalUnderstoodSummary = GoalUnderstandingSummary & { stageLabel: string }
const props = defineProps<{ summary: GoalUnderstoodSummary }>()

const pct = (n: number) => `${Math.max(0, Math.min(100, (n / Math.max(1, props.summary.totalFields)) * 100))}%`
const countTitle = computed(() => {
  const s = props.summary
  return s.defaultCount
    ? `C 端已确认 ${s.filledCount} 项；另有 ${s.defaultCount} 项由导师先按默认填入，尚未经学习者确认。`
    : `C 端已确认 ${s.filledCount} 项（共 ${s.totalFields} 项）。`
})
const barTitle = computed(() => {
  const s = props.summary
  return s.defaultCount
    ? `蓝色 ${s.filledCount} 项已确认，灰色 ${s.defaultCount} 项由导师先按默认填`
    : `${s.filledCount} 项已确认`
})
</script>

<style scoped>
.cp-goal-understood {
  display: grid; align-content: start; gap: 10px; min-width: 0;
  padding: 14px 16px 16px;
  border-bottom: 1px solid var(--mk-line);
}
.cp-goal-understood__head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
}
.cp-goal-understood__title { font-size: var(--mk-admin-fs-body); font-weight: 600; color: var(--mk-ink); }
.cp-goal-understood__count {
  font-family: var(--mk-mono); font-variant-numeric: tabular-nums;
  font-size: var(--mk-fs-micro); color: var(--mk-faint);
}
.cp-goal-understood__count strong { color: var(--mk-blue-text); font-weight: 700; }
.cp-goal-understood__bar {
  display: flex; height: 5px; border-radius: 999px; overflow: hidden;
  background: var(--mk-line);
}
.cp-goal-understood__bar i { display: block; height: 100%; }
.cp-goal-understood__bar-done { background: var(--mk-blue); }
.cp-goal-understood__bar-default { background: var(--mk-muted); opacity: 0.55; }
.cp-goal-understood__stage { font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); }
.cp-goal-understood__list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.up-field { display: flex; align-items: flex-start; gap: 8px; min-width: 0; padding: 8px 10px; border-radius: var(--wf-radius-md); }
.up-field--done { background: var(--mk-surface-2); }
.up-field--default { border: 1px dashed var(--mk-line); }
.up-field__mark {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  width: 16px; height: 16px; margin-top: 1px; border-radius: 50%;
  background: color-mix(in srgb, var(--mk-green) 16%, transparent); color: var(--mk-green);
}
.up-field__mark--default { background: transparent; color: var(--mk-faint); font-weight: 700; }
.up-field__body { display: grid; gap: 2px; min-width: 0; }
.up-field__label { font-size: var(--mk-fs-micro); line-height: 1.45; color: var(--mk-muted); }
.up-field__value { font-size: var(--mk-fs-body); line-height: 1.55; color: var(--mk-ink); overflow-wrap: anywhere; white-space: pre-wrap; }
.up-group { display: grid; gap: 6px; }
.up-group__head { font-size: var(--mk-fs-micro); font-weight: 600; line-height: 1.5; color: var(--mk-muted); }
.up-tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.up-tag {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 4px 10px; border: 1px solid var(--mk-line); border-radius: var(--wf-radius-md);
  font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted);
}
@media (max-width: 1023px) {
  .cp-goal-understood { padding-top: 14px; border-top: 1px solid var(--mk-line); border-bottom: 0; }
}
</style>
