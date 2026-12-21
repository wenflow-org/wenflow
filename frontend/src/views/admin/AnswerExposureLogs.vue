<template>
  <!-- C7 答案暴露日志（管理端只读）：GET /api/admin/ops/answer-exposure-logs。
       仅元数据/hash/诊断（不含学习者原文）；payload 不在此页展示，避免泄漏引文/诊断细节。 -->
  <div class="mk-page mk-page--fill ael-page">
    <MkPageHead title="答案暴露日志">
      <template #actions>
        <button type="button" class="mk-btn mk-btn--sm ael-refresh" :disabled="loading" @click="refresh">
          {{ loading ? '刷新中…' : '刷新' }}
        </button>
      </template>
    </MkPageHead>

    <div class="mk-card mk-card--fill">
      <div class="mk-card__head ael-head">
        <form class="mk-filter ael-filters" aria-label="答案暴露日志筛选" @submit.prevent="applyFilters">
          <label class="ael-field">
            <span class="mk-cell-sub">用户 ID</span>
            <input v-model="draftUserId" type="text" class="mk-filter__input ael-user-input" placeholder="userId（可选）" aria-label="按用户 ID 筛选" autocomplete="off" spellcheck="false" />
          </label>
          <label class="ael-field">
            <span class="mk-cell-sub">路径 ID</span>
            <input v-model="draftPathId" type="text" class="mk-filter__input ael-path-input" placeholder="pathId（可选）" aria-label="按学习路径 ID 筛选" autocomplete="off" spellcheck="false" />
          </label>
          <label class="ael-field">
            <span class="mk-cell-sub">会话 ID</span>
            <input v-model="draftSessionId" type="text" class="mk-filter__input ael-session-input" placeholder="sessionId（可选）" aria-label="按会话 ID 筛选" autocomplete="off" spellcheck="false" />
          </label>
          <label class="ael-field ael-field--limit">
            <span class="mk-cell-sub">返回上限</span>
            <input v-model="draftLimit" type="text" inputmode="numeric" class="mk-filter__input ael-limit-input" placeholder="1–200" aria-label="返回条数上限（1 到 200）" :aria-invalid="limitError ? 'true' : undefined" :aria-describedby="limitError ? 'ael-limit-error' : undefined" autocomplete="off" />
          </label>
          <button type="submit" class="mk-btn mk-btn--sm ael-query">查询</button>
          <button v-if="isFiltered" type="button" class="mk-link ael-clear" @click="clearFilters">清空筛选</button>
        </form>
        <div class="mk-card__head-right">
          <span class="mk-card__meta ael-count" role="status" aria-live="polite">{{ countText }}</span>
        </div>
      </div>
      <p v-if="limitError" id="ael-limit-error" class="mk-field__err ael-limit-err" role="alert">{{ limitError }}</p>

      <!-- 区块级失败：保留旧行并给就地重试（不把「加载失败」写成「暂无数据」） -->
      <div v-if="error && items.length" class="mk-alert mk-alert--row ael-error-banner" role="alert">
        <span class="mk-alert__msg">{{ error }}</span>
        <span class="mk-alert__act">
          <button type="button" class="mk-alert__btn" :disabled="loading" @click="refresh">{{ loading ? '重试中…' : '重试' }}</button>
        </span>
      </div>

      <MkEmptyState
        v-if="error && !items.length"
        class="ael-error-state"
        min
        tone="error"
        title="答案暴露日志加载失败"
        :description="error"
        action-text="重试"
        :action-busy="loading"
        action-busy-text="重试中…"
        @action="refresh"
      />
      <AdminSkeletonTable v-else-if="loading && !items.length" class="ael-skeleton" :rows="8" :cols="8" flat />
      <MkEmptyState
        v-else-if="!loading && !items.length"
        class="ael-empty"
        min
        :title="isFiltered ? '当前筛选下没有答案暴露日志' : '暂无答案暴露日志'"
        :description="emptyDescription"
        :action-text="isFiltered ? '清空筛选' : '刷新'"
        @action="isFiltered ? clearFilters() : refresh()"
      />
      <div v-else class="mk-table-scroll ael-tablewrap" :aria-busy="loading || undefined">
        <table class="mk-table ael-table" aria-label="答案暴露日志列表">
          <thead>
            <tr>
              <th scope="col">发生时间</th>
              <th scope="col">用户 ID</th>
              <th scope="col">路径 ID</th>
              <th scope="col">会话 ID</th>
              <th scope="col" class="mk-num">消息 ID</th>
              <th scope="col" title="mode">模式</th>
              <th scope="col" title="decisionSource">决策来源</th>
              <th scope="col" title="cap">上限</th>
              <th scope="col" title="lexicalCap">词法上限</th>
              <th scope="col" title="semanticCap">语义上限</th>
              <th scope="col" title="semanticOk">语义判定</th>
              <th scope="col" title="exposureUnavailable">暴露不可用</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in items" :key="row.id || row.eventId" class="ael-row" :data-event-id="row.eventId">
              <td class="ael-c-time" :title="row.occurredAt">{{ fmtTime(row.occurredAt) }}</td>
              <td class="ael-c-user mono" :title="row.userId || ''"><span class="ael-id">{{ row.userId || '—' }}</span></td>
              <td class="ael-c-path mono" :title="row.pathId || ''"><span class="ael-id">{{ row.pathId || '—' }}</span></td>
              <td class="ael-c-session mono" :title="row.sessionId || ''"><span class="ael-id">{{ row.sessionId || '—' }}</span></td>
              <td class="ael-c-message mk-num">{{ row.messageId }}</td>
              <td class="ael-c-mode"><span class="mk-badge mk-badge--sm mk-badge--muted">{{ row.mode || '—' }}</span></td>
              <td class="ael-c-source"><span class="mk-badge mk-badge--sm" :class="sourceBadge(row.decisionSource)">{{ row.decisionSource || '—' }}</span></td>
              <td class="ael-c-cap"><span class="mk-badge mk-badge--sm" :class="capBadge(row.cap)">{{ row.cap || '—' }}</span></td>
              <td class="ael-c-lexical"><span class="mk-badge mk-badge--sm" :class="capBadge(row.lexicalCap)">{{ row.lexicalCap || '—' }}</span></td>
              <td class="ael-c-semantic">
                <span v-if="row.semanticCap" class="mk-badge mk-badge--sm" :class="capBadge(row.semanticCap)">{{ row.semanticCap }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td class="ael-c-semantic-ok">
                <span v-if="row.semanticOk === true" class="mk-badge mk-badge--ok mk-badge--sm" title="semanticOk=true：语义裁判成功">true</span>
                <span v-else-if="row.semanticOk === false" class="mk-badge mk-badge--bad mk-badge--sm" title="semanticOk=false：语义裁判失败或无有效判决">false</span>
                <span v-else class="mk-na" title="semanticOk=null：未运行语义裁判">—</span>
              </td>
              <td class="ael-c-unavailable">
                <span v-if="row.exposureUnavailable" class="mk-badge mk-badge--warn mk-badge--sm" title="exposureUnavailable=true：语义裁判不可用，按 fail-open 记 none">true</span>
                <span v-else class="mk-badge mk-badge--muted mk-badge--sm" title="exposureUnavailable=false">false</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="mk-card__foot ael-foot">
        <span class="mk-card__meta">只读 · 仅元数据 / hash / 诊断，不含学习者原文；payload 不在此页展示 · 按发生时间倒序</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * C7 答案暴露日志（管理端只读）。
 * 数据：GET /api/admin/ops/answer-exposure-logs（admin 鉴权；userId/pathId/sessionId/limit）。
 * 过滤条件写进 URL query（默认 limit=50 不写）；刷新/深链/前进后退保持当前筛选。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter, type LocationQuery } from 'vue-router'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import AdminSkeletonTable from './SkeletonTable.vue'
import { adminAnswerExposureLogsApi, type AnswerExposureLogItem, type AnswerExposureLogQuery } from '@/api/adminApi'
import { errMsg } from './live/core'

const PAGE_PATH = '/admin/answer-exposure-logs'
const FILTER_KEYS = ['userId', 'pathId', 'sessionId', 'limit'] as const
const DEFAULT_LIMIT = 50
const LIMIT_MIN = 1
const LIMIT_MAX = 200

interface AppliedFilters { userId: string; pathId: string; sessionId: string; limit: number }

const route = useRoute()
const router = useRouter()

const applied = ref<AppliedFilters>({ userId: '', pathId: '', sessionId: '', limit: DEFAULT_LIMIT })
const draftUserId = ref('')
const draftPathId = ref('')
const draftSessionId = ref('')
const draftLimit = ref(String(DEFAULT_LIMIT))
const items = ref<AnswerExposureLogItem[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
let requestSeq = 0
let disposed = false

function queryText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim()
  return ''
}

function readFilters(query: LocationQuery): AppliedFilters {
  const rawLimit = Number(queryText(query.limit))
  const limit = Number.isInteger(rawLimit) && rawLimit >= LIMIT_MIN && rawLimit <= LIMIT_MAX ? rawLimit : DEFAULT_LIMIT
  return { userId: queryText(query.userId), pathId: queryText(query.pathId), sessionId: queryText(query.sessionId), limit }
}

function filterSig(query: LocationQuery): string {
  const f = readFilters(query)
  return [f.userId, f.pathId, f.sessionId, f.limit].join('|')
}

function writeDrafts(f: AppliedFilters): void {
  draftUserId.value = f.userId
  draftPathId.value = f.pathId
  draftSessionId.value = f.sessionId
  draftLimit.value = String(f.limit)
}

function readFiltersFromRoute(): void {
  const f = readFilters(route.query)
  applied.value = f
  writeDrafts(f)
}

const limitError = computed(() => {
  const raw = draftLimit.value.trim()
  const n = Number(raw)
  return /^\d+$/.test(raw) && n >= LIMIT_MIN && n <= LIMIT_MAX ? '' : `返回上限需为 ${LIMIT_MIN}–${LIMIT_MAX} 的整数`
})

const isFiltered = computed(() => {
  const f = applied.value
  return Boolean(f.userId || f.pathId || f.sessionId || f.limit !== DEFAULT_LIMIT)
})

const countText = computed(() => {
  if (loading.value && !items.value.length) return '加载中…'
  if (error.value && !items.value.length) return ''
  return loading.value ? `共 ${total.value} 条 · 刷新中…` : `共 ${total.value} 条`
})

const emptyDescription = computed(() => {
  const f = applied.value
  const bits: string[] = []
  if (f.userId) bits.push(`用户 ${f.userId}`)
  if (f.pathId) bits.push(`路径 ${f.pathId}`)
  if (f.sessionId) bits.push(`会话 ${f.sessionId}`)
  if (f.limit !== DEFAULT_LIMIT) bits.push(`上限 ${f.limit} 条`)
  if (bits.length) return `当前筛选（${bits.join(' · ')}）下没有答案暴露日志。可放宽条件或清空筛选后重试。`
  return '还没有答案暴露日志。学习者发出消息并完成答案暴露判定后，这里会按发生时间倒序记录。'
})

function fmtTime(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function capBadge(value: string | null): string {
  if (value === 'told') return 'mk-badge--bad'
  if (value === 'cued') return 'mk-badge--warn'
  return 'mk-badge--muted'
}

function sourceBadge(value: string): string {
  if (value === 'semantic-llm') return 'mk-badge--info'
  if (value === 'unavailable') return 'mk-badge--warn'
  return 'mk-badge--muted'
}

/** 表单草稿 → 下一份 URL query（保留非筛选参数；默认值不写，空值删除）。 */
function buildQuery(): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(route.query)) {
    if (typeof value === 'string' && !(FILTER_KEYS as readonly string[]).includes(key)) next[key] = value
  }
  const userId = draftUserId.value.trim()
  const pathId = draftPathId.value.trim()
  const sessionId = draftSessionId.value.trim()
  const limit = Number(draftLimit.value.trim())
  if (userId) next.userId = userId
  if (pathId) next.pathId = pathId
  if (sessionId) next.sessionId = sessionId
  if (limit !== DEFAULT_LIMIT) next.limit = String(limit)
  return next
}

/** 请求参数只带已应用（URL）的筛选值；limit 始终携带（默认 50）。 */
function requestFilters(): AnswerExposureLogQuery {
  const f = readFilters(route.query)
  const params: AnswerExposureLogQuery = { limit: f.limit }
  if (f.userId) params.userId = f.userId
  if (f.pathId) params.pathId = f.pathId
  if (f.sessionId) params.sessionId = f.sessionId
  return params
}

async function load(options: { keepExisting?: boolean } = {}): Promise<void> {
  const ticket = ++requestSeq
  if (!options.keepExisting) { items.value = []; total.value = 0 }
  loading.value = true
  error.value = ''
  try {
    const res = await adminAnswerExposureLogsApi.list(requestFilters())
    if (disposed || ticket !== requestSeq) return
    const body = res?.data as { success?: boolean; data?: { items?: unknown; count?: unknown }; error?: { message?: string } | string } | undefined
    if (body && body.success === false) {
      const message = typeof body.error === 'string' ? body.error : body.error?.message
      throw { message: message || '读取答案暴露日志失败' }
    }
    const data = body?.data
    const list = Array.isArray(data?.items) ? (data.items as AnswerExposureLogItem[]) : []
    items.value = list
    total.value = typeof data?.count === 'number' ? data.count : list.length
  } catch (e) {
    if (disposed || ticket !== requestSeq) return
    error.value = errMsg(e) || '读取答案暴露日志失败'
  } finally {
    if (!disposed && ticket === requestSeq) loading.value = false
  }
}

/** 刷新当前已应用筛选（失败时保留旧行，由横幅/错误态就地重试）。 */
function refresh(): void {
  void load({ keepExisting: true })
}

async function applyFilters(): Promise<void> {
  if (limitError.value) return
  const next = buildQuery()
  if (filterSig(next) === filterSig(route.query)) {
    readFiltersFromRoute()
    await load()
    return
  }
  await router.replace({ path: PAGE_PATH, query: next })
}

function clearFilters(): void {
  draftUserId.value = ''
  draftPathId.value = ''
  draftSessionId.value = ''
  draftLimit.value = String(DEFAULT_LIMIT)
  void applyFilters()
}

watch(
  () => filterSig(route.query),
  () => {
    if (route.path !== PAGE_PATH) return
    readFiltersFromRoute()
    void load()
  }
)

onMounted(() => {
  readFiltersFromRoute()
  void load()
})

onBeforeUnmount(() => {
  disposed = true
  requestSeq += 1
})
</script>

<style scoped>
.ael-head { gap: 8px; }
.ael-filters { align-items: flex-end; }
.ael-field { display: grid; gap: 4px; min-width: 0; }
.ael-field .mk-filter__input { min-width: 180px; }
.ael-field--limit .mk-filter__input { min-width: 86px; width: 96px; }
.ael-filters .mk-btn, .ael-clear { align-self: flex-end; }
.ael-clear { line-height: var(--mk-ctrl-h); }
.ael-limit-err { margin: 0; padding: 8px 16px 0; }
.ael-count { white-space: nowrap; font-variant-numeric: tabular-nums; }
.ael-id { display: inline-block; max-width: 190px; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; white-space: nowrap; }
.ael-table td { white-space: nowrap; }
.ael-foot { flex-wrap: wrap; }
</style>
