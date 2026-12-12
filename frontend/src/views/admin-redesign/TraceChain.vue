<template>
  <section class="trace-chain" aria-label="链路瀑布">
    <header class="trace-chain__head">
      <strong class="trace-chain__title">链路瀑布</strong>
      <span class="trace-chain__id mono" :title="traceId">{{ shortTrace(traceId) }}</span>
      <span v-if="!loading && !error" class="trace-chain__meta">{{ spans.length }} 个 span</span>
      <span v-if="!loading && !error" class="trace-chain__meta">总耗时 {{ fmtMs(totalDuration) }}</span>
      <span v-if="!loading && !error && errorCount" class="trace-chain__bad">{{ errorCount }} 失败</span>
    </header>

    <MkLoading v-if="loading" inline text="聚合该 Trace 下全部 span…" />
    <div v-else-if="error" class="trace-chain__state">
      <span>{{ error }}</span>
      <button type="button" class="mk-btn mk-btn--ghost mk-btn--sm" @click="load">重试</button>
    </div>
    <div v-else-if="spans.length" class="trace-chain__body">
      <div class="trace-chain__ruler" aria-hidden="true">
        <span class="trace-chain__ruler-label">分组 / Skill</span>
        <span class="trace-chain__ruler-track"></span>
        <span class="trace-chain__ruler-tail">耗时</span>
      </div>
      <div
        v-for="span in spans"
        :key="span.id"
        class="trace-chain__row"
        :class="{ 'trace-chain__row--current': span.id === currentSpanId, 'trace-chain__row--err': span.status === 'err' }"
      >
        <div class="trace-chain__label">
          <span class="trace-chain__dot" :class="`trace-chain__dot--${span.status}`" aria-hidden="true"></span>
          <span class="trace-chain__agent mono" :title="span.agent">{{ span.agent }}</span>
          <span class="trace-chain__start mono" :title="`距链路起点 ${fmtMs(span.startMs)} 开始`">+{{ fmtMs(span.startMs) }}</span>
          <span v-if="span.id === currentSpanId" class="trace-chain__current">当前</span>
        </div>
        <div class="trace-chain__track">
          <span
            class="trace-chain__bar"
            :class="`trace-chain__bar--${span.status}`"
            :style="{ left: barLeft(span), width: barWidth(span) }"
            :title="`${statusText[span.status]} · ${fmtMs(span.durationMs)}`"
          ></span>
        </div>
        <span class="trace-chain__dur mono">{{ fmtMs(span.durationMs) }}</span>
        <p v-if="span.errorCode || span.errorMessage || span.detail" class="trace-chain__err">
          <span v-if="span.errorCode" class="mono">{{ errorCodeLabel(span.errorCode) ?? span.errorCode }}</span>
          <span v-if="span.errorMessage || span.detail">{{ span.errorMessage || span.detail }}</span>
        </p>
      </div>
    </div>
    <p v-else class="trace-chain__empty">该 Trace 暂无可聚合的 span。</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import { adminAgentsApi } from '@/api/adminApi'
import { mapLogsToSpans, rebaseTraceStartMs, type RawLog } from './live'
import { errorCodeLabel, shortTrace } from './terms'
import type { TraceSpan } from './store'

const props = defineProps<{
  traceId: string
  currentSpanId?: string
  currentLog?: TraceSpan | null
}>()

const emit = defineEmits<{ loaded: [count: number] }>()

const spans = ref<TraceSpan[]>([])
const loading = ref(false)
const error = ref('')
let loadSeq = 0

const statusText: Record<TraceSpan['status'], string> = { ok: '成功', warn: '超时', err: '失败' }
const compareSpan = (a: TraceSpan, b: TraceSpan) => a.startMs - b.startMs || (a.ts ?? 0) - (b.ts ?? 0)

const maxEnd = computed(() => Math.max(1, ...spans.value.map((s) => s.startMs + s.durationMs)))
const totalDuration = computed(() => maxEnd.value)
const errorCount = computed(() => spans.value.filter((s) => s.status === 'err').length)

function fmtMs(ms: number): string {
  const n = Number.isFinite(ms) ? Math.max(0, ms) : 0
  return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`
}
function barLeft(span: TraceSpan): string {
  return `${Math.min(100, (span.startMs / maxEnd.value) * 100)}%`
}
/** 条形宽度（2026-12-09 抽屉审计）：原先 left 与 width 各自 min(100, …)，
 *  末端 span 的 left 已接近 100%，再叠一个百分比宽度就越过右边界，被 overflow:hidden
 *  裁掉——链路最后一跳几乎看不见。宽度改为「余下可用比例」封顶。 */
function barWidth(span: TraceSpan): string {
  const total = maxEnd.value || 1
  const leftPct = Math.min(100, (span.startMs / total) * 100)
  const pct = (Math.max(1, span.durationMs) / total) * 100
  const room = Math.max(0.6, 100 - leftPct)
  return `${Math.min(room, Math.max(0.6, pct))}%`
}

/** 合成 traceId（没有链路 ID 的日志在表格里显示 log:<id>）：没有可聚合链路，只展示当前行 */
function fallbackSpans(): TraceSpan[] {
  return props.currentLog ? [props.currentLog] : []
}

async function load(): Promise<void> {
  const seq = ++loadSeq
  const traceId = props.traceId.trim()
  if (!traceId || traceId.startsWith('log:')) {
    spans.value = fallbackSpans()
    emit('loaded', spans.value.length)
    return
  }
  loading.value = true
  error.value = ''
  try {
    const res = await adminAgentsApi.getLogs({ traceId, timeRange: 'all', limit: 200, page: 1 })
    if (seq !== loadSeq) return
    const body = res.data?.data ?? res.data ?? {}
    const items: RawLog[] = Array.isArray(body) ? body : body.items || body.logs || []
    const mapped = rebaseTraceStartMs(mapLogsToSpans(items))
    const exact = mapped.filter((s) => s.traceId === traceId)
    spans.value = (exact.length ? exact : mapped).sort(compareSpan)
    if (!spans.value.length) spans.value = fallbackSpans().sort(compareSpan)
    emit('loaded', spans.value.length)
  } catch (e) {
    if (seq !== loadSeq) return
    error.value = `链路聚合失败：${e instanceof Error ? e.message : String(e)}`
    spans.value = fallbackSpans()
    emit('loaded', spans.value.length)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(() => [props.traceId, props.currentLog?.id], () => { void load() }, { immediate: true })
</script>

<style scoped>
.trace-chain {
  display: grid;
  gap: var(--wf-space-2);
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
}
.trace-chain__head {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  min-width: 0;
}
.trace-chain__title { font-size: var(--mk-fs-body); font-weight: 700; color: var(--mk-ink); }
.trace-chain__id {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 260px;
}
.trace-chain__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.trace-chain__bad { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-red); }
.trace-chain__state {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-red);
}
.trace-chain__body { display: grid; gap: 2px; min-width: 0; }
.trace-chain__ruler,
.trace-chain__row {
  display: grid;
  grid-template-columns: minmax(180px, 250px) minmax(120px, 1fr) 68px;
  align-items: center;
  gap: var(--wf-space-2);
  min-width: 0;
}
.trace-chain__ruler { padding-bottom: 2px; border-bottom: 1px dashed var(--mk-line); }
.trace-chain__ruler-label,
.trace-chain__ruler-tail {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.trace-chain__ruler-tail { text-align: right; }
.trace-chain__row { padding: 5px 0; border-radius: var(--mk-radius-sm); }
.trace-chain__row--current { background: var(--mk-surface); }
.trace-chain__label {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  min-width: 0;
}
.trace-chain__dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--mk-muted); }
.trace-chain__dot--ok { background: var(--mk-green); }
.trace-chain__dot--warn { background: var(--mk-amber); }
.trace-chain__dot--err { background: var(--mk-red); }
.trace-chain__agent {
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trace-chain__start { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
.trace-chain__current {
  padding: 0 5px;
  border-radius: var(--mk-radius-pill);
  background: var(--mk-surface-3);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  white-space: nowrap;
}
.trace-chain__track {
  position: relative;
  height: 8px;
  border-radius: var(--mk-radius-pill);
  background: var(--mk-surface-3);
  overflow: hidden;
}
.trace-chain__bar {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 3px;
  border-radius: var(--mk-radius-pill);
  background: var(--mk-green);
}
.trace-chain__bar--warn { background: var(--mk-amber); }
.trace-chain__bar--err { background: var(--mk-red); }
.trace-chain__dur { font-size: var(--mk-fs-micro); color: var(--mk-muted); text-align: right; }
.trace-chain__err {
  grid-column: 1 / -1;
  margin: 0 0 2px 12px;
  display: flex;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-red);
  overflow-wrap: anywhere;
}
.trace-chain__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }

@media (max-width: 720px) {
  .trace-chain__ruler,
  .trace-chain__row { grid-template-columns: minmax(120px, 1fr) minmax(80px, 1fr) 56px; }
}
</style>