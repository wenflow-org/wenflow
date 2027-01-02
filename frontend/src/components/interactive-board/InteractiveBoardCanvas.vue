<template>
  <div class="wfi-root" :class="{ 'wfi-root--dark': dark }" :data-board-kind="board.kind">
    <!-- 1. param-explorer -->
    <template v-if="board.kind === 'param-explorer'">
      <div v-if="board.chart && chartData" class="wfi-chart">
        <svg viewBox="0 0 460 190" role="img" :aria-label="board.title">
          <line x1="48" y1="16" x2="48" y2="160" stroke="var(--wf-border)" stroke-width="1.2" />
          <line x1="48" y1="160" x2="442" y2="160" stroke="var(--wf-border)" stroke-width="1.2" />
          <text x="42" y="25" text-anchor="end" font-size="10" fill="var(--wf-muted)">{{ chartData.maxLabel }}</text>
          <text x="42" y="160" text-anchor="end" font-size="10" fill="var(--wf-muted)">{{ chartData.minLabel }}</text>
          <text x="48" y="174" font-size="10" fill="var(--wf-muted)">{{ chartData.xMin }}</text>
          <text x="442" y="174" text-anchor="end" font-size="10" fill="var(--wf-muted)">{{ chartData.xMax }}</text>
          <text x="245" y="186" text-anchor="middle" font-size="11" fill="var(--wf-muted)">{{ chartData.xLabel }}</text>
          <text x="48" y="11" font-size="10.5" fill="var(--wf-muted)">{{ chartData.yLabel }}</text>
          <path :d="chartData.pathD" fill="none" stroke="var(--wf-accent)" stroke-width="2.4" stroke-linecap="round" />
          <template v-if="chartData.basePt">
            <circle :cx="chartData.basePt.x" :cy="chartData.basePt.y" r="4" fill="none" stroke="var(--wf-muted)" stroke-width="1.6" stroke-dasharray="2 2" />
          </template>
          <template v-if="chartData.curPt">
            <line :x1="chartData.curPt.x" :y1="chartData.curPt.y" :x2="chartData.curPt.x" y2="160" stroke="var(--wf-warm)" stroke-dasharray="3 3" />
            <circle :cx="chartData.curPt.x" :cy="chartData.curPt.y" r="5.5" fill="var(--wf-warm)" stroke="var(--wf-bg)" stroke-width="2" />
          </template>
        </svg>
      </div>
      <div class="wfi-metrics">
        <div v-for="o in board.outputs" :key="o.id" class="wfi-card">
          <div class="wfi-card__label">{{ o.label }}</div>
          <div class="wfi-card__val" :data-wf-metric="o.label">{{ formatOutput(o) }}</div>
        </div>
      </div>
      <div class="wfi-controls">
        <label v-for="c in board.controls" :key="c.id" class="wfi-ctrl">
          <span class="wfi-ctrl__head">
            <span>{{ c.label }}</span>
            <span class="wfi-ctrl__val">{{ paramState[c.id] }}{{ c.unit || '' }}</span>
          </span>
          <input
            type="range"
            :min="c.min"
            :max="c.max"
            :step="c.step"
            :value="paramState[c.id]"
            :aria-label="c.label"
            :data-wf-ctrl="c.id"
            @input="onParamInput(c.id, ($event.target as HTMLInputElement).value)"
          />
        </label>
        <div class="wfi-ctrl__foot">
          <button type="button" class="wfi-reset" @click="resetParams">重置参数</button>
        </div>
      </div>
    </template>

    <!-- 2. case-switcher -->
    <template v-else-if="board.kind === 'case-switcher'">
      <div class="wfi-tabs" role="tablist">
        <button
          v-for="c in board.cases"
          :key="c.id"
          type="button"
          role="tab"
          class="wfi-tab"
          :class="{ 'is-active': activeCaseId === c.id }"
          :aria-selected="activeCaseId === c.id"
          :aria-pressed="activeCaseId === c.id"
          @click="selectCase(c.id)"
        >{{ c.label }}</button>
      </div>
      <div v-if="activeCase" class="wfi-panel">
        <div class="wfi-metrics">
          <div v-for="(m, idx) in activeCase.metrics" :key="idx" class="wfi-card" :class="`wfi-tone--${m.tone || 'neutral'}`">
            <div class="wfi-card__label">{{ m.label }}</div>
            <div class="wfi-card__val">{{ m.value }}</div>
          </div>
        </div>
        <ul v-if="activeCase.notes?.length" class="wfi-notes">
          <li v-for="(n, idx) in activeCase.notes" :key="idx">{{ n }}</li>
        </ul>
      </div>
    </template>

    <!-- 3. step-stepper -->
    <template v-else-if="board.kind === 'step-stepper'">
      <div class="wfi-step-nav">
        <button type="button" class="wfi-btn" :disabled="stepIdx <= 0" @click="goStep(stepIdx - 1)">上一步</button>
        <div class="wfi-step-dots">
          <button
            v-for="(s, idx) in board.steps"
            :key="s.id"
            type="button"
            class="wfi-dot"
            :class="{ 'is-active': idx === stepIdx }"
            :aria-pressed="idx === stepIdx"
            @click="goStep(idx)"
          >{{ idx + 1 }}</button>
        </div>
        <button type="button" class="wfi-btn" :disabled="stepIdx >= board.steps.length - 1" @click="goStep(stepIdx + 1)">下一步</button>
      </div>
      <div v-if="activeStep" class="wfi-panel">
        <div class="wfi-step-title">{{ stepIdx + 1 }}. {{ activeStep.label }}</div>
        <div class="wfi-step-summary">{{ activeStep.summary }}</div>
        <div v-if="activeStep.vars?.length" class="wfi-vars">
          <div v-for="(v, idx) in activeStep.vars" :key="idx" class="wfi-var">
            <span>{{ v.label }}</span>
            <strong>{{ v.value }}</strong>
          </div>
        </div>
      </div>
    </template>

    <!-- 4. hypothesis-toggle -->
    <template v-else-if="board.kind === 'hypothesis-toggle'">
      <div class="wfi-toggles">
        <label v-for="t in board.toggles" :key="t.id" class="wfi-toggle">
          <input
            type="checkbox"
            :checked="toggleState[t.id]"
            :data-wf-toggle="t.id"
            @change="onToggleChange(t.id, ($event.target as HTMLInputElement).checked)"
          />
          <span>{{ t.label }}</span>
        </label>
      </div>
      <div v-if="matchedOutcome" class="wfi-panel">
        <div class="wfi-metrics">
          <div v-for="(m, idx) in matchedOutcome.metrics" :key="idx" class="wfi-card" :class="`wfi-tone--${m.tone || 'neutral'}`">
            <div class="wfi-card__label">{{ m.label }}</div>
            <div class="wfi-card__val">{{ m.value }}</div>
          </div>
        </div>
        <div v-if="matchedOutcome.observation" class="wfi-obs">{{ matchedOutcome.observation }}</div>
      </div>
    </template>

    <!-- 5. criteria-matrix -->
    <CriteriaMatrixBoard
      v-else-if="board.kind === 'criteria-matrix'"
      :board="board"
      @interact="onChildInteract"
    />

    <!-- 6. text-anatomy -->
    <TextAnatomyBoard
      v-else-if="board.kind === 'text-anatomy'"
      :board="board"
      @interact="onChildInteract"
    />

    <!-- 7. viewpoint-clash -->
    <ViewpointClashBoard
      v-else-if="board.kind === 'viewpoint-clash'"
      :board="board"
      @interact="onChildInteract"
    />

    <!-- 操作后仅显示轻量动作按钮，不常驻解释文字 -->
    <div v-if="syncedHint" class="wfi-sync">
      <button
        type="button"
        class="wfi-send-state"
        @click="onSendStateToTeacher"
      >发给老师看</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  evaluateSafeMathExpr,
  type InteractiveBoardV1,
  type InteractiveOutput,
} from '@/utils/interactiveBoardMath';
import CriteriaMatrixBoard from '@/components/interactive-board/CriteriaMatrixBoard.vue';
import TextAnatomyBoard from '@/components/interactive-board/TextAnatomyBoard.vue';
import ViewpointClashBoard from '@/components/interactive-board/ViewpointClashBoard.vue';
import { lastBoardTelemetry, recordBoardInteraction, requestBoardSubmit } from '@/utils/boardTelemetry';

const props = withDefaults(defineProps<{ board: InteractiveBoardV1; dark?: boolean }>(), { dark: false });

const paramState = reactive<Record<string, number>>({});
const activeCaseId = ref('');
const stepIdx = ref(0);
const toggleState = reactive<Record<string, boolean>>({});
const localDirty = ref(false);

const syncedHint = computed(() => localDirty.value && Boolean(lastBoardTelemetry.value));

function initFromBoard() {
  localDirty.value = false;
  if (props.board.kind === 'param-explorer') {
    for (const k of Object.keys(paramState)) delete paramState[k];
    for (const c of props.board.controls) paramState[c.id] = c.value;
  } else if (props.board.kind === 'case-switcher') {
    activeCaseId.value = props.board.cases[0]?.id || '';
  } else if (props.board.kind === 'step-stepper') {
    stepIdx.value = 0;
  } else if (props.board.kind === 'hypothesis-toggle') {
    for (const k of Object.keys(toggleState)) delete toggleState[k];
    for (const t of props.board.toggles) toggleState[t.id] = t.defaultOn;
  }
}

watch(() => JSON.stringify(props.board), initFromBoard, { immediate: true });

function formatOutput(o: InteractiveOutput): string {
  const v = evaluateSafeMathExpr(o.expr, paramState);
  return v === null ? '--' : `${v.toFixed(o.precision ?? 1)}${o.unit ? ` ${o.unit}` : ''}`;
}

function emitParamTelemetry(tag: string) {
  if (props.board.kind !== 'param-explorer') return;
  const ctrls = props.board.controls.map((c) => `${c.label}=${paramState[c.id]}${c.unit || ''}`);
  const outs = props.board.outputs.slice(0, 3).map((o) => `${o.label}:${formatOutput(o)}`);
  recordBoardInteraction(props.board.title, `${tag} ${ctrls.join('，')}；${outs.join('，')}`);
  localDirty.value = true;
}

function onParamInput(id: string, raw: string) {
  paramState[id] = Number(raw);
  emitParamTelemetry('拖动');
}

function resetParams() {
  if (props.board.kind !== 'param-explorer') return;
  for (const c of props.board.controls) paramState[c.id] = c.value;
  emitParamTelemetry('重置');
}

const chartData = computed(() => {
  if (props.board.kind !== 'param-explorer' || !props.board.chart) return null;
  const chart = props.board.chart;
  const xc = props.board.controls.find((c) => c.id === chart.xControlId);
  const yo = props.board.outputs.find((o) => o.id === chart.yOutputId);
  if (!xc || !yo) return null;
  const pts: Array<[number, number]> = [];
  let minY = Infinity;
  let maxY = -Infinity;
  const N = 40;
  for (let i = 0; i <= N; i += 1) {
    const x = xc.min + (xc.max - xc.min) * (i / N);
    const v = evaluateSafeMathExpr(yo.expr, { ...paramState, [xc.id]: x });
    if (v !== null) {
      pts.push([x, v]);
      if (v < minY) minY = v;
      if (v > maxY) maxY = v;
    }
  }
  if (pts.length < 2) return null;
  if (maxY - minY < 1e-6) { minY -= 1; maxY += 1; }
  const sx = (x: number) => 48 + ((x - xc.min) / (xc.max - xc.min)) * 394;
  const sy = (y: number) => 160 - ((y - minY) / (maxY - minY)) * 144;
  const pathD = pts.map(([x, y], i) => `${i ? 'L ' : 'M '}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`).join(' ');
  const curY = evaluateSafeMathExpr(yo.expr, paramState);
  const baseY = evaluateSafeMathExpr(yo.expr, { ...paramState, [xc.id]: xc.value });
  const p = yo.precision ?? 1;
  return {
    pathD,
    minLabel: minY.toFixed(p),
    maxLabel: maxY.toFixed(p),
    xMin: xc.min,
    xMax: xc.max,
    xLabel: chart.xLabel || xc.label,
    yLabel: chart.yLabel || yo.label,
    curPt: curY === null ? null : { x: Number(sx(paramState[xc.id]).toFixed(1)), y: Number(sy(curY).toFixed(1)) },
    basePt: baseY === null ? null : { x: Number(sx(xc.value).toFixed(1)), y: Number(sy(baseY).toFixed(1)) },
  };
});

const activeCase = computed(() =>
  props.board.kind === 'case-switcher'
    ? props.board.cases.find((c) => c.id === activeCaseId.value) || props.board.cases[0]
    : null,
);

function selectCase(id: string) {
  activeCaseId.value = id;
  if (props.board.kind !== 'case-switcher') return;
  const item = props.board.cases.find((c) => c.id === id);
  if (!item) return;
  const ms = item.metrics.slice(0, 3).map((m) => `${m.label}:${m.value}`).join('，');
  recordBoardInteraction(props.board.title, `切换情境「${item.label}」（${ms}）`);
  localDirty.value = true;
}

const activeStep = computed(() =>
  props.board.kind === 'step-stepper' ? props.board.steps[stepIdx.value] || props.board.steps[0] : null,
);

function goStep(idx: number) {
  if (props.board.kind !== 'step-stepper') return;
  stepIdx.value = Math.max(0, Math.min(props.board.steps.length - 1, idx));
  const st = props.board.steps[stepIdx.value];
  if (!st) return;
  recordBoardInteraction(props.board.title, `推进到第 ${stepIdx.value + 1}/${props.board.steps.length} 步「${st.label}」`);
  localDirty.value = true;
}

const matchedOutcome = computed(() => {
  if (props.board.kind !== 'hypothesis-toggle') return null;
  return props.board.outcomes.find((o) =>
    Object.keys(o.when).every((k) => Boolean(toggleState[k]) === Boolean(o.when[k])),
  ) || props.board.outcomes[0] || null;
});

function onToggleChange(id: string, checked: boolean) {
  toggleState[id] = checked;
  if (props.board.kind !== 'hypothesis-toggle') return;
  const onLabels = props.board.toggles.map((t) => `${t.label}=${toggleState[t.id] ? '开' : '关'}`).join('，');
  const out = matchedOutcome.value?.metrics.slice(0, 2).map((m) => `${m.label}:${m.value}`).join('，') || '';
  recordBoardInteraction(props.board.title, `条件开关 ${onLabels}${out ? `；${out}` : ''}`);
  localDirty.value = true;
}

function onChildInteract(summary: string) {
  recordBoardInteraction(props.board.title, summary);
  localDirty.value = true;
}

function onSendStateToTeacher() {
  requestBoardSubmit();
}
</script>

<style scoped>
.wfi-root {
  /* 2027-01-02 设计一致性：互动板不再自带一套 Tailwind 调色板，全部映射到平台 token；
     浅/深主题由 :root token 自动翻转，不再维护 .wfi-root--dark 的第二套色值。 */
  --wf-bg: var(--surface);
  --wf-surface: color-mix(in srgb, var(--ink) 3%, var(--surface));
  --wf-surface-2: color-mix(in srgb, var(--ink) 5%, var(--surface));
  --wf-border: var(--line);
  --wf-ink: var(--ink);
  --wf-muted: var(--muted);
  --wf-accent: var(--blue);
  --wf-accent-soft: color-mix(in srgb, var(--blue) 10%, transparent);
  --wf-warm: var(--amber);
  --wf-warm-soft: color-mix(in srgb, var(--amber) 12%, transparent);
  --wf-ok: var(--green);
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-2);
  padding: var(--wf-space-2) var(--wf-space-3) var(--wf-space-3);
  color: var(--wf-ink);
  font-size: var(--mk-fs-micro);
}
.wfi-chart { background: var(--wf-surface); border: 1px solid var(--wf-border); border-radius: var(--wf-radius-lg); padding: var(--wf-space-2); }
.wfi-chart svg { width: 100%; height: auto; display: block; }
.wfi-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(108px, 1fr)); gap: var(--wf-space-2); }
.wfi-card { background: var(--wf-surface); border: 1px solid var(--wf-border); border-radius: var(--wf-radius-md); padding: var(--wf-space-2) var(--wf-space-3); }
.wfi-tone--accent { border-color: var(--wf-accent); background: var(--wf-accent-soft); }
.wfi-tone--warm { border-color: var(--wf-warm); background: var(--wf-warm-soft); }
.wfi-tone--ok { border-color: var(--wf-ok); }
.wfi-card__label { font-size: var(--mk-fs-micro); color: var(--wf-muted); }
.wfi-card__val { font-size: var(--mk-fs-body); font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
.wfi-controls { display: flex; flex-direction: column; gap: var(--wf-space-2); padding: var(--wf-space-2) var(--wf-space-3); background: var(--wf-surface); border: 1px solid var(--wf-border); border-radius: var(--wf-radius-lg); }
.wfi-ctrl { display: flex; flex-direction: column; gap: var(--wf-space-1); }
.wfi-ctrl__head { display: flex; justify-content: space-between; font-size: var(--mk-fs-micro); }
.wfi-ctrl__val { font-weight: 600; color: var(--blue-deep); font-variant-numeric: tabular-nums; }
.wfi-ctrl input { width: 100%; accent-color: var(--wf-accent); cursor: pointer; }
.wfi-ctrl__foot { display: flex; justify-content: flex-end; }
.wfi-reset, .wfi-btn, .wfi-dot, .wfi-tab {
  font: inherit; font-size: var(--mk-fs-micro); padding: var(--wf-space-1) var(--wf-space-3); border-radius: var(--wf-radius-md);
  border: 1px solid var(--wf-border); background: var(--wf-surface); color: var(--wf-ink); cursor: pointer;
}
.wfi-reset:hover, .wfi-btn:hover:not(:disabled), .wfi-dot:hover, .wfi-tab:hover { border-color: var(--wf-accent); color: var(--blue-deep); }
.wfi-tab.is-active, .wfi-dot.is-active { background: var(--wf-accent-soft); border-color: var(--wf-accent); color: var(--blue-deep); font-weight: 600; }
.wfi-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.wfi-tabs, .wfi-step-nav, .wfi-step-dots, .wfi-toggles { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-2); }
.wfi-toggles { padding: var(--wf-space-2) var(--wf-space-3); background: var(--wf-surface); border: 1px solid var(--wf-border); border-radius: var(--wf-radius-lg); gap: var(--wf-space-3); }
.wfi-toggle { display: inline-flex; align-items: center; gap: var(--wf-space-2); font-size: var(--mk-fs-micro); cursor: pointer; }
.wfi-panel { display: flex; flex-direction: column; gap: var(--wf-space-2); padding: var(--wf-space-3); background: var(--wf-surface); border: 1px solid var(--wf-border); border-radius: var(--wf-radius-lg); }
.wfi-notes { margin: 0; padding-left: 18px; font-size: var(--mk-fs-micro); color: var(--wf-muted); line-height: 1.5; }
.wfi-step-title { font-weight: 650; font-size: var(--mk-fs-body); }
.wfi-step-summary, .wfi-obs { font-size: var(--mk-fs-micro); color: var(--wf-muted); line-height: 1.5; }
.wfi-vars { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: var(--wf-space-2); }
.wfi-var { background: var(--wf-surface-2); border: 1px solid var(--wf-border); border-radius: var(--wf-radius-sm); padding: var(--wf-space-1) var(--wf-space-2); display: flex; justify-content: space-between; font-size: var(--mk-fs-micro); }
.wfi-sync { display: flex; align-items: center; justify-content: flex-end; gap: var(--wf-space-2); padding-top: 2px; }
.wfi-send-state {
  font: inherit; font-size: var(--mk-fs-micro); font-weight: 600; padding: 3px 10px; border-radius: var(--wf-radius-pill);
  border: 1px solid var(--wf-ok); background: transparent; color: var(--wf-ok); cursor: pointer;
}
.wfi-send-state:hover { background: var(--wf-ok); color: var(--surface); }
</style>
