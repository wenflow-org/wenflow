<template>
  <section v-if="visible" class="probe">
    <div class="probe__head">
      <div class="probe__heading">
        <span class="probe__eyebrow">隔日小测</span>
        <span class="probe__sub">检验近期所学，答错不影响进度</span>
      </div>
      <div class="probe__headright">
        <span v-if="!error && items.length" class="probe__count">
          {{ done ? '已完成' : `${pendingCount} 题待答` }}
        </span>
        <button
          v-if="!error && items.length"
          type="button"
          class="probe__toggle"
          :aria-expanded="expanded"
          @click="toggle"
        >{{ expanded ? '收起' : (done ? '查看' : '开始小测') }}</button>
      </div>
    </div>

    <p v-if="!error && !expanded && sourceSummary" class="probe__source">{{ sourceSummary }}</p>

    <div v-if="error" class="probe__error" role="alert">
      <span>到期小测暂时取不到，稍后再来。</span>
      <button type="button" class="probe__linkbtn" @click="load">重试</button>
    </div>

    <template v-else-if="expanded && current">
      <div class="probe__progress">
        <span>第 {{ index + 1 }} / {{ items.length }} 题</span>
        <span v-if="currentResult" :class="currentResult.passed ? 'probe__ok' : 'probe__miss'">
          {{ currentResult.passed ? '答对了' : '这次没答对' }}
        </span>
      </div>
      <div class="probe__item">
        <p class="probe__q"><b>{{ current.label }}</b>：{{ current.question.question }}</p>
        <p v-if="currentSource" class="probe__qsource">来自：{{ currentSource }}</p>
        <template v-if="currentResult">
          <p class="probe__verdict" :class="currentResult.passed ? 'probe__verdict--ok' : 'probe__verdict--miss'">
            {{ currentResult.passed ? '还记得：' : '这次没答对：' }}{{ currentResult.detail }}
          </p>
          <div class="probe__actions">
            <button type="button" class="probe__next" @click="next">{{ isLast ? '完成' : '下一题' }}</button>
          </div>
        </template>
        <template v-else>
          <div v-if="current.question.type !== 'short_answer'" class="probe__options">
            <button
              v-for="opt in (current.question.options || [])"
              :key="opt.id"
              type="button"
              class="probe__opt"
              :disabled="submitting"
              @click="answer(opt.id)"
            >{{ opt.text }}</button>
          </div>
          <div v-else class="probe__answer">
            <input
              v-model="shortAnswer"
              class="probe__input"
              placeholder="写下你的答案…"
              :disabled="submitting"
              @keydown.enter.prevent="submitShortAnswer"
            />
            <button
              type="button"
              class="probe__next"
              :disabled="submitting || !shortAnswer.trim()"
              @click="submitShortAnswer"
            >提交</button>
          </div>
          <p v-if="current.attempts > 0" class="probe__meta" title="以最新一次作答为准">第 {{ current.attempts + 1 }} 次作答</p>
        </template>
      </div>
    </template>

    <p v-else-if="expanded && done" class="probe__done">今天到期的 {{ items.length }} 道小测已答完，答错不影响学习进度。</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { aiTeachingAPI, type RetentionProbeDueItem } from '@/api/aiTeaching';
import { toast } from '@/utils/toast';
import { describeRequestError } from '@/utils/httpError';

/* 隔日小测 = 延迟保持探针的到期题。此前一次性把 3 道题铺在左栏，把右栏周节奏
   拉到同高、留下大片空洞（2026-12-19 宽屏走查）。收成折叠入口，一次只答一题；
   题目带来源课程，孤儿题与同概念重复由后端 listDue 过滤。 */
const items = ref<RetentionProbeDueItem[]>([]);
const error = ref(false);
const expanded = ref(false);
const index = ref(0);
const results = ref<Record<number, { passed: boolean; detail: string }>>({});
const shortAnswer = ref('');
const submitting = ref(false);

const visible = computed(() => error.value || items.value.length > 0);
const current = computed(() => items.value[index.value] ?? null);
const currentResult = computed(() => results.value[index.value] ?? null);
const pendingCount = computed(() => items.value.filter((_, i) => !results.value[i]).length);
const done = computed(() => items.value.length > 0 && pendingCount.value === 0);
const isLast = computed(() => index.value >= items.value.length - 1);
const sources = computed(() => [...new Set(items.value.map((p) => p.subject || p.taskTitle || '').filter(Boolean))]);
const sourceSummary = computed(() => {
  if (!sources.value.length) return '';
  if (sources.value.length === 1) return `来自「${sources.value[0]}」`;
  return `来自 ${sources.value.length} 个学习主题`;
});
const currentSource = computed(() => current.value?.subject || current.value?.taskTitle || '');

async function load() {
  error.value = false;
  try {
    items.value = await aiTeachingAPI.getRetentionProbesDue();
    index.value = 0;
    results.value = {};
    shortAnswer.value = '';
    expanded.value = false;
  } catch {
    error.value = true;
    items.value = [];
  }
}

function toggle() {
  if (!expanded.value && done.value) index.value = 0;
  expanded.value = !expanded.value;
}

async function answer(raw: string) {
  const probe = current.value;
  const text = String(raw || '').trim();
  if (!probe || !text || submitting.value) return;
  submitting.value = true;
  try {
    const result = await aiTeachingAPI.answerRetentionProbe(probe.id, text);
    results.value = { ...results.value, [index.value]: { passed: result.passed, detail: result.detail } };
    shortAnswer.value = '';
  } catch (e) {
    toast.error(describeRequestError(e));
  } finally {
    submitting.value = false;
  }
}

function submitShortAnswer() {
  void answer(shortAnswer.value);
}

function next() {
  shortAnswer.value = '';
  if (isLast.value) expanded.value = false;
  else index.value += 1;
}

onMounted(() => { void load(); });
</script>

<style scoped>
.probe {
  display: grid; gap: var(--wf-space-3);
  padding: 14px 16px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
}
.probe__head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3); flex-wrap: wrap; }
.probe__heading { display: flex; align-items: center; gap: var(--wf-space-3); flex-wrap: wrap; min-width: 0; }
.probe__eyebrow { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: 0.06em; color: var(--blue-deep); }
.probe__sub { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint); }
.probe__headright { display: flex; align-items: center; gap: var(--wf-space-3); margin-left: auto; }
.probe__count { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); white-space: nowrap; }
.probe__toggle, .probe__next {
  min-height: 30px; padding: 4px 12px;
  border: 1px solid color-mix(in srgb, var(--blue) 35%, transparent);
  border-radius: var(--wf-radius-md);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  color: var(--blue-deep); font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; cursor: pointer;
}
.probe__toggle:hover, .probe__next:hover:not(:disabled) { background: color-mix(in srgb, var(--blue) 15%, transparent); }
.probe__toggle:disabled, .probe__next:disabled { opacity: .55; cursor: default; }
.probe__source { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.probe__error { display: flex; align-items: center; gap: var(--wf-space-2); font-size: calc(13px * var(--mk-fs-scale)); color: var(--red-ink); }
.probe__linkbtn { padding: 0; border: 0; background: none; color: var(--blue-deep); font-size: inherit; font-weight: 600; cursor: pointer; }
.probe__progress { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3); padding-top: 10px; border-top: 1px dashed var(--line); font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.probe__ok { color: var(--green-ink); }
.probe__miss { color: var(--amber-ink); }
.probe__item { padding: 2px 0 0; }
.probe__q { margin: 0 0 8px; font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.6; }
.probe__q b { font-weight: 600; }
.probe__qsource { margin: -2px 0 10px; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); overflow-wrap: anywhere; }
.probe__options { display: flex; flex-wrap: wrap; gap: var(--wf-space-2); }
.probe__opt { padding: 6px 12px; border: 1px solid var(--line); border-radius: var(--wf-radius-md); background: transparent; color: var(--ink); font-size: calc(13px * var(--mk-fs-scale)); cursor: pointer; text-align: left; }
.probe__opt:hover:not(:disabled) { border-color: var(--blue); color: var(--blue-deep); }
.probe__opt:disabled { opacity: .6; cursor: default; }
.probe__answer { display: flex; gap: var(--wf-space-2); }
.probe__input { flex: 1 1 auto; min-width: 0; padding: 6px 10px; border: 1px solid var(--line); border-radius: var(--wf-radius-md); background: var(--surface); color: var(--ink); font-size: calc(13px * var(--mk-fs-scale)); }
.probe__meta { margin: 6px 0 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.probe__verdict { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.6; }
.probe__verdict--ok { color: var(--green-ink); }
.probe__verdict--miss { color: var(--amber-ink); }
.probe__actions { display: flex; justify-content: flex-end; margin-top: 10px; }
.probe__done { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }
@media (max-width: 640px) {
  .probe { padding: 12px; }
  .probe__options { flex-direction: column; align-items: stretch; }
  .probe__opt { text-align: left; }
  .probe__source { white-space: normal; overflow-wrap: anywhere; }
}
</style>
