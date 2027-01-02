<template>
  <section class="mk-card ijt-card" id="hc-infra-judge" aria-label="基础设施模型观测">
    <div class="mk-card__head ijt-head">
      <div class="ijt-head__main">
        <h3 class="mk-card__title">基础设施模型观测（决策 Judge · 近 {{ data.days }} 天）</h3>
        <span class="ijt-head__sub">Decision / Embedding / Rerank 不走对话网关，独立分轨观测（本卡读取 judge_call_logs）</span>
      </div>
      <div class="ijt-head__acts">
        <RouterLink to="/admin/settings?tab=api" class="mk-link">基础设施模型配置</RouterLink>
        <button type="button" class="mk-btn mk-btn--sm" :disabled="loading" @click="load">
          {{ loading ? '刷新中…' : '刷新' }}
        </button>
      </div>
    </div>

    <div v-if="error" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">{{ error }}</span>
      <button type="button" class="mk-alert__btn" @click="load">重试</button>
    </div>

    <div v-else-if="loading && !loaded" class="ijt-empty">正在读取决策模型调用记录…</div>

    <div v-else-if="data.totalCalls === 0" class="ijt-empty">
      近 {{ data.days }} 天暂无决策模型调用记录（未启用、未触发或尚未产生真实判定）。
    </div>

    <template v-else>
      <div class="ijt-summary">
        <span>总调用 <b>{{ data.totalCalls }}</b></span>
        <span>成功率 <b>{{ formatRate(data.successRate) }}</b></span>
        <span>平均耗时 <b>{{ data.avgLatencyMs }}ms</b></span>
        <span>P95 耗时 <b>{{ data.p95LatencyMs }}ms</b></span>
      </div>

      <div class="ijt-table-wrap">
        <table class="ijt-table">
          <thead>
            <tr>
              <th>Judge ID</th>
              <th>调用</th>
              <th>成功率</th>
              <th>平均 / P95</th>
              <th>模型</th>
              <th>最近调用</th>
              <th>最近失败原因</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in data.byJudge" :key="row.judgeId">
              <td class="mono">{{ row.judgeId }}</td>
              <td>{{ row.calls }}</td>
              <td :class="row.failedCalls > 0 ? 'ijt-warn' : 'ijt-ok'">{{ formatRate(row.successRate) }}</td>
              <td class="mono">{{ row.avgLatencyMs }}ms / {{ row.p95LatencyMs }}ms</td>
              <td class="mono ijt-muted">{{ row.models.length ? row.models.join(', ') : '—' }}</td>
              <td class="mono ijt-muted">{{ formatTime(row.lastCalledAt) }}</td>
              <td class="ijt-err" :title="row.lastError || ''">{{ row.lastError || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { adminFieldRoutingsApi } from '@/api/admin/skills'

interface JudgeTelemetryRow {
  judgeId: string
  calls: number
  okCalls: number
  failedCalls: number
  successRate: number | null
  avgLatencyMs: number
  p95LatencyMs: number
  models: string[]
  lastCalledAt: string | null
  lastError: string | null
}

interface JudgeTelemetryData {
  days: number
  totalCalls: number
  okCalls: number
  failedCalls: number
  successRate: number | null
  avgLatencyMs: number
  p95LatencyMs: number
  byJudge: JudgeTelemetryRow[]
}

const loading = ref(false)
const loaded = ref(false)
const error = ref('')
const data = ref<JudgeTelemetryData>({
  days: 7,
  totalCalls: 0,
  okCalls: 0,
  failedCalls: 0,
  successRate: null,
  avgLatencyMs: 0,
  p95LatencyMs: 0,
  byJudge: [],
})

function formatRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '—'
  return `${(rate * 100).toFixed(1)}%`
}

function formatTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const fn = adminFieldRoutingsApi?.getJudgeTelemetry
    if (typeof fn !== 'function') return
    const res = await fn(7)
    const payload = (res as { data?: { data?: JudgeTelemetryData } | JudgeTelemetryData })?.data
    const next = (payload && 'data' in payload && payload.data) ? payload.data : (payload as JudgeTelemetryData | undefined)
    if (next && typeof next.totalCalls === 'number') {
      data.value = next
    }
    loaded.value = true
  } catch {
    error.value = '决策模型观测数据读取失败'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<style scoped>
.ijt-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.ijt-head__main { display: grid; gap: 2px; }
.ijt-head__sub { font-size: var(--mk-fs-micro, 12px); color: var(--mk-muted); }
.ijt-head__acts { display: flex; align-items: center; gap: 10px; }
.ijt-empty { padding: 14px 0 4px; color: var(--mk-muted); font-size: 13px; }
.ijt-summary { display: flex; flex-wrap: wrap; gap: 18px; padding: 8px 0 12px; font-size: 13px; color: var(--mk-muted); }
.ijt-summary b { color: var(--mk-ink); font-variant-numeric: tabular-nums; }
.ijt-table-wrap { overflow-x: auto; }
.ijt-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.ijt-table th, .ijt-table td { text-align: left; padding: 8px 10px; border-top: 1px solid var(--mk-line, var(--line)); white-space: nowrap; }
.ijt-table th { color: var(--mk-muted); font-weight: 600; border-top: none; }
.ijt-ok { color: var(--mk-green, #16a34a); font-weight: 600; }
.ijt-warn { color: var(--mk-amber, #d97706); font-weight: 600; }
.ijt-muted { color: var(--mk-muted); }
.ijt-err { max-width: 260px; overflow: hidden; text-overflow: ellipsis; color: var(--mk-muted); }
</style>
