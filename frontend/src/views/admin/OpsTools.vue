<template>
  <!-- 运维工具（2026-12-16，D-02 / B-07+B-08）：两个人工处置面板同页：
       ① 后台任务队列：看状态计数/最近错误，重排 failed/cancelled、取消 pending；
       ② 结算失败重试：按会话 ID 重驱同一 finalize，409/404 业务门禁原样展示。
       2026-12-17：从「观测排查」侧栏收起，暂放「系统设置」的 tools 页签（embedded）；
       旧 /admin/ops-tools 路由改投 /admin/system-settings?tab=tools，会话座舱带 ?sessionId= 进来。
       解释说明占位段已去掉：操作边界由按钮 title / 确认弹窗 / 错误原文就地说明。 -->
  <div :class="embedded ? 'ot ot-body' : 'ot mk-page'">
    <MkPageHead v-if="!embedded" title="运维工具" />

    <!-- ===== ① 后台任务队列（B-07） ===== -->
    <section id="ot-jobs" class="mk-card ot-card" aria-labelledby="ot-jobs-title">
      <div class="mk-card__head ot-card__head">
        <div class="ot-card__titlewrap">
          <h3 id="ot-jobs-title" class="mk-card__title">后台任务队列</h3>
          <span
            v-if="jobsLoaded && counts.failed > 0"
            class="mk-badge mk-badge--bad"
            :title="'失败 ' + counts.failed + ' 条：失败是终态，worker 不再拾取，需要人工重排'"
          >失败 {{ counts.failed }}</span>
          <span
            v-else-if="jobsLoaded && counts.pending > 0"
            class="mk-badge mk-badge--muted"
            :title="'待执行 ' + counts.pending + ' 条：等待 worker 拾取'"
          >待执行 {{ counts.pending }}</span>
        </div>
      </div>
      <div class="ot-filters">
        <div class="ot-counts" role="group" aria-label="按状态筛选后台任务">
          <button
            v-for="opt in STATUS_FILTERS"
            :key="opt.value || 'all'"
            type="button"
            class="ot-count"
            :class="{
              'ot-count--on': statusFilter === opt.value,
              'ot-count--alert': opt.value === 'failed' && counts.failed > 0,
            }"
            :aria-pressed="statusFilter === opt.value"
            :title="opt.title"
            @click="applyStatus(opt.value)"
          >{{ opt.label }} <span class="ot-count__num">{{ countOf(opt.value) }}</span></button>
        </div>
        <form class="ot-typeform" role="search" @submit.prevent="applyJobType">
          <label class="mk-field__label ot-typeform__label" for="ot-jobtype">任务类型</label>
          <input
            id="ot-jobtype"
            v-model="jobTypeInput"
            class="mk-field__input ot-typeform__input mono"
            type="text"
            placeholder="如 path.stage-design"
            autocomplete="off"
            spellcheck="false"
            :disabled="jobsLoading && !jobsLoaded"
          />
          <button type="submit" class="mk-btn mk-btn--sm" :disabled="jobsLoading">筛选</button>
          <button
            v-if="jobTypeFilter || statusFilter"
            type="button"
            class="mk-link"
            :disabled="jobsLoading"
            @click="clearFilters"
          >清除筛选</button>
        </form>
      </div>

      <!-- 操作被业务门禁拒绝（409/404）或失败：保留列表，条内说明原因与错误码 -->
      <div v-if="actionError" class="mk-alert mk-alert--row ot-action-error" role="alert">
        <span class="mk-alert__msg">
          <strong>{{ actionError.title }}</strong>：{{ actionError.message }}
          <span v-if="actionError.meta" class="ot-err-meta mono">{{ actionError.meta }}</span>
        </span>
        <span class="mk-alert__act">
          <button type="button" class="mk-alert__btn" @click="actionError = null">关闭</button>
        </span>
      </div>

      <!-- 读取失败：保留已有行（若有），提示可重试；不伪装成「没有任务」 -->
      <div v-if="jobsError" class="mk-alert mk-alert--row ot-jobs-error" role="alert">
        <span class="mk-alert__msg">后台任务加载失败：{{ jobsError }}</span>
        <span class="mk-alert__act">
          <button type="button" class="mk-alert__btn" :disabled="jobsLoading" @click="loadJobs()">
            {{ jobsLoading ? '重试中…' : '重试' }}
          </button>
        </span>
      </div>

      <div v-if="jobsLoading && !jobsLoaded" class="ot-loading">
        <MkLoading text="正在读取后台任务队列…" />
      </div>
      <MkEmptyState
        v-else-if="!jobsError && jobsLoaded && jobs.length === 0"
        :title="hasJobFilters ? '当前筛选没有后台任务' : '暂无后台任务'"
        :description="emptyDescription"
        :action-text="hasJobFilters ? '清除筛选' : '刷新队列'"
        :action-busy="jobsLoading"
        action-busy-text="刷新中…"
        @action="hasJobFilters ? clearFilters() : loadJobs(true)"
      />
      <template v-else-if="jobs.length">
        <div class="mk-table-scroll" :aria-busy="jobsLoading">
          <table class="mk-table ot-table">
            <thead>
              <tr>
                <th scope="col">任务</th>
                <th scope="col">状态</th>
                <th class="mk-th--right" scope="col">重试</th>
                <th scope="col">最近更新</th>
                <th scope="col">最后错误</th>
                <th class="mk-th--right mk-c-act" scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in jobs" :key="row.id" :data-job-id="row.id">
                <td>
                  <div class="ot-job">
                    <span class="ot-job__type mono" :title="row.jobType">{{ row.jobType }}</span>
                    <span class="ot-job__id mono" :title="row.id">{{ shortId(row.id) }}</span>
                  </div>
                </td>
                <td>
                  <span class="mk-badge ot-job__badge" :class="statusBadge(row.status)" :title="'任务状态：' + statusText(row.status)">{{ statusText(row.status) }}</span>
                </td>
                <td class="mk-num">{{ row.attempts }}/{{ row.maxAttempts }}</td>
                <td :title="fmtAbsolute(row.updatedAt)">{{ timeAgo(row.updatedAt) }}</td>
                <td>
                  <span v-if="row.lastError" class="ot-job-error" :title="row.lastError">{{ row.lastError }}</span>
                  <span v-else class="mk-na">—</span>
                </td>
                <td>
                  <div class="mk-actions">
                    <button
                      v-if="row.status === 'failed' || row.status === 'cancelled'"
                      type="button"
                      class="mk-btn mk-btn--sm"
                      :disabled="!!actionBusy"
                      :title="'重新排队 ' + row.jobType + '：重置重试次数并清空最近错误'"
                      @click="requeueJob(row)"
                    >{{ actionBusy === row.id ? '处理中…' : '重新排队' }}</button>
                    <button
                      v-else-if="row.status === 'pending'"
                      type="button"
                      class="mk-btn mk-btn--sm mk-btn--danger-ghost"
                      :disabled="!!actionBusy"
                      :title="'取消尚未执行的 ' + row.jobType"
                      @click="cancelJob(row)"
                    >{{ actionBusy === row.id ? '处理中…' : '取消任务' }}</button>
                    <span v-else class="mk-na">—</span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="mk-list-more ot-list-more">
          <span>当前显示 {{ jobs.length }} 条 · 每次最多 {{ JOBS_LIMIT }} 条</span>
          <span v-if="activeFilterText" class="ot-list-more__filter">{{ activeFilterText }}</span>
        </div>
      </template>
    </section>

    <!-- ===== ② 结算失败重试（B-08） ===== -->
    <section id="ot-settlement" class="mk-card ot-card" aria-labelledby="ot-settlement-title">
      <div class="mk-card__head ot-card__head">
        <div class="ot-card__titlewrap">
          <h3 id="ot-settlement-title" class="mk-card__title">结算失败重试</h3>
        </div>
      </div>
      <form class="ot-retryform" @submit.prevent="retryFinalization">
        <label class="mk-field__label ot-retryform__label" for="ot-session-id">会话 ID</label>
        <input
          id="ot-session-id"
          ref="sessionInputEl"
          v-model="sessionInput"
          class="mk-field__input ot-retryform__input mono"
          type="text"
          placeholder="粘贴课堂会话 ID（teaching_sessions.id）"
          autocomplete="off"
          spellcheck="false"
          :disabled="retryBusy"
        />
        <button
          type="submit"
          class="mk-btn mk-btn--primary"
          :disabled="retryBusy || !sessionIdTrimmed"
          title="按失败步骤重新驱动这条会话的结算；同一 revision 重复提交只受理一次"
        >{{ retryBusy ? '提交中…' : '重试结算' }}</button>
      </form>

      <!-- 业务门禁（409/404）或 5xx：原样展示后端 message + 状态/错误码，保留输入便于修正后重试 -->
      <div v-if="retryError" class="mk-alert mk-alert--row ot-retry-error" role="alert">
        <span class="mk-alert__msg">
          <strong>{{ retryError.title }}</strong>：{{ retryError.message }}
          <span v-if="retryError.meta" class="ot-err-meta mono">{{ retryError.meta }}</span>
        </span>
      </div>
      <!-- 成功结果：动作、结束语义、受理状态与幂等 operationId -->
      <div v-if="retryResult" class="mk-alert mk-alert--ok ot-retry-result" role="status">
        <div class="ot-result">
          <strong class="ot-result__title">已提交结算重试</strong>
          <span class="ot-result__line">
            会话 <span class="mono">{{ shortId(retryResult.sessionId) }}</span>
            · 动作 {{ retryResult.action }}（{{ retryResult.actionLabel }}）
            · 结束原因 {{ retryResult.endReason }}
            · 受理状态 {{ retryResult.statusText }}
            · operationId <span class="mono">{{ retryResult.operationId }}</span>
          </span>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import { toast } from '@/utils/toast'
import { adminBackgroundJobsApi, adminSessionRecoveryApi } from '@/api/adminApi'
import type {
  AdminBackgroundJobCounts,
  AdminBackgroundJobRow,
  AdminBackgroundJobStatus,
  AdminFinalizationRetryResult,
} from '@/api/adminApi'
import { askConfirm } from './useConfirm'
import { liveRefreshSeq, shortId, timeAgo } from './live'

/** 2026-12-17：系统设置宿主内嵌时不再渲染自己的 MkPageHead / 页面内衬；独立旧入口仍可整页渲染。 */
withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

/* ===== 后端契约（见 backend/src/routes/admin/background-jobs.ts 与 session-finalization-recovery.ts） =====
   列表只回排障列（不含 payloadJson）；重排仅 failed/cancelled，取消仅 pending；
   结算重试仅对持久化失败步骤生效，409/404 为业务门禁。 */

type StatusFilter = '' | AdminBackgroundJobStatus

const JOBS_LIMIT = 50

const STATUS_LABEL: Record<AdminBackgroundJobStatus, string> = {
  pending: '待执行',
  running: '执行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: string; title: string }> = [
  { value: '', label: '全部', title: '不按状态筛选，显示全部状态的任务' },
  { value: 'pending', label: '待执行', title: '等待 worker 拾取；可取消' },
  { value: 'running', label: '执行中', title: '正在执行；不可重排或取消，需等租约过期回收' },
  { value: 'completed', label: '已完成', title: '已完成；不允许重排，避免重复副作用' },
  { value: 'failed', label: '失败', title: '失败是终态；可重新排队' },
  { value: 'cancelled', label: '已取消', title: '人工取消；可重新排队' },
]

interface ActionErrorInfo {
  title: string
  message: string
  meta: string
}

interface RetryResultView {
  sessionId: string
  action: string
  actionLabel: string
  endReason: string
  statusText: string
  operationId: string
}

/* ----- 路由：?sessionId= 预填重试输入框（座舱 finalization_failed 入口带过来；不自动执行写操作） ----- */
const route = useRoute()
function routeSessionId(): string {
  const raw = (route?.query || {}).sessionId
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' ? value.trim() : ''
}

const sessionInput = ref(routeSessionId())
const sessionInputEl = ref<HTMLInputElement | null>(null)
const sessionIdTrimmed = computed(() => sessionInput.value.trim())

watch(
  () => (route?.query || {}).sessionId,
  () => {
    const next = routeSessionId()
    if (next) sessionInput.value = next
  },
)

/* ----- API 错误归一化：后端 { success:false, error:{ message, code, status } }；兼容拦截器归一化后的 { message, status, response } ----- */
function apiErrorInfo(e: unknown, fallback: string): { status: number | null; code: string; message: string } {
  const err = e as {
    status?: unknown
    code?: unknown
    message?: unknown
    response?: { status?: unknown; data?: { error?: { message?: unknown; code?: unknown; status?: unknown } | string; message?: unknown } }
  }
  const payload = err?.response?.data
  const raw = payload?.error
  const rawObj = raw && typeof raw === 'object' ? raw : null
  const rawStatus = err?.response?.status ?? rawObj?.status ?? err?.status
  const status = typeof rawStatus === 'number' && rawStatus >= 400 ? rawStatus : null
  const codeRaw = rawObj?.code ?? err?.code
  const code = typeof codeRaw === 'string' ? codeRaw.trim() : ''
  const msgRaw = typeof raw === 'string'
    ? raw
    : rawObj?.message ?? payload?.message ?? err?.message
  const message = typeof msgRaw === 'string' && msgRaw.trim() ? msgRaw.trim() : fallback
  return { status, code, message }
}

function metaOf(info: { status: number | null; code: string }): string {
  return [info.status ? 'HTTP ' + info.status : '', info.code].filter(Boolean).join(' · ')
}

function errorTitle(info: { status: number | null }, conflictTitle: string, notFoundTitle: string, fallback: string): string {
  if (info.status === 409) return conflictTitle + '（409）'
  if (info.status === 404) return notFoundTitle + '（404）'
  if (info.status) return fallback + '（HTTP ' + info.status + '）'
  return fallback
}

/* ----- 后台任务队列状态 ----- */
const jobs = ref<AdminBackgroundJobRow[]>([])
const counts = ref<AdminBackgroundJobCounts>({ pending: 0, running: 0, completed: 0, failed: 0, cancelled: 0 })
const jobsLoading = ref(false)
const jobsLoaded = ref(false)
const jobsError = ref('')
const statusFilter = ref<StatusFilter>('')
const jobTypeInput = ref('')
const jobTypeFilter = ref('')
const actionBusy = ref('')
const actionError = ref<ActionErrorInfo | null>(null)

const totalCount = computed(() =>
  counts.value.pending + counts.value.running + counts.value.completed + counts.value.failed + counts.value.cancelled)

function countOf(status: StatusFilter): number {
  return status ? counts.value[status] : totalCount.value
}

function normalizeCounts(raw: unknown): AdminBackgroundJobCounts {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
  return {
    pending: num(src.pending),
    running: num(src.running),
    completed: num(src.completed),
    failed: num(src.failed),
    cancelled: num(src.cancelled),
  }
}

const hasJobFilters = computed(() => !!(statusFilter.value || jobTypeFilter.value))
const emptyDescription = computed(() =>
  hasJobFilters.value
    ? '当前状态或任务类型筛选下没有记录；可切换状态或清除筛选后再看。'
    : '队列里目前没有后台任务记录。')

const activeFilterText = computed(() => {
  const parts: string[] = []
  if (statusFilter.value) parts.push('状态「' + statusText(statusFilter.value) + '」')
  if (jobTypeFilter.value) parts.push('类型「' + jobTypeFilter.value + '」')
  return parts.length ? '当前筛选：' + parts.join(' · ') : ''
})

function statusText(status: unknown): string {
  const key = String(status || '')
  return Object.prototype.hasOwnProperty.call(STATUS_LABEL, key) ? STATUS_LABEL[key as AdminBackgroundJobStatus] : (key || '未知')
}

function statusBadge(status: unknown): string {
  if (status === 'failed') return 'mk-badge--bad'
  if (status === 'completed') return 'mk-badge--ok'
  if (status === 'running') return 'mk-badge--info'
  return 'mk-badge--muted'
}

function fmtAbsolute(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
}

/** clear=true 用于切换筛选：先清旧行，避免失败时把上一个筛选的结果当成本次结果。 */
async function loadJobs(clear = false) {
  if (clear) {
    jobs.value = []
    jobsLoaded.value = false
  }
  jobsLoading.value = true
  jobsError.value = ''
  try {
    const res = await adminBackgroundJobsApi.list({
      status: statusFilter.value || undefined,
      jobType: jobTypeFilter.value || undefined,
      limit: JOBS_LIMIT,
    })
    const data = res?.data?.data
    jobs.value = Array.isArray(data?.items) ? data.items as AdminBackgroundJobRow[] : []
    counts.value = normalizeCounts(data?.counts)
    jobsLoaded.value = true
  } catch (e) {
    const info = apiErrorInfo(e, '网络错误')
    jobsError.value = info.message + (info.status ? '（HTTP ' + info.status + '）' : '')
  } finally {
    jobsLoading.value = false
  }
}

function applyStatus(value: StatusFilter) {
  if (statusFilter.value === value && jobsLoaded.value) return
  statusFilter.value = value
  actionError.value = null
  void loadJobs(true)
}

function applyJobType() {
  const next = jobTypeInput.value.trim()
  jobTypeInput.value = next
  if (jobTypeFilter.value === next && jobsLoaded.value) return
  jobTypeFilter.value = next
  actionError.value = null
  void loadJobs(true)
}

function clearFilters() {
  statusFilter.value = ''
  jobTypeFilter.value = ''
  jobTypeInput.value = ''
  actionError.value = null
  void loadJobs(true)
}

/* ----- 后台任务动作：都可回退/重做，但会触发真实业务副作用，先走统一确认 ----- */
async function requeueJob(row: AdminBackgroundJobRow) {
  if (actionBusy.value) return
  const ok = await askConfirm({
    title: '重新排队后台任务',
    message: '将把任务「' + row.jobType + '」（' + shortId(row.id) + '）重新排入队列：重试次数归零并清空最近错误。重排后会再次执行业务动作，可能产生重复副作用，请先确认根因已处理。',
    confirmText: '重新排队',
    danger: false,
  })
  if (!ok) return
  actionBusy.value = row.id
  actionError.value = null
  try {
    const res = await adminBackgroundJobsApi.requeue(row.id)
    const data = res?.data?.data
    toast.success('已重新排队：' + row.jobType + '（' + statusText(data?.status || 'pending') + '）')
    await loadJobs()
  } catch (e) {
    const info = apiErrorInfo(e, '重新排队失败')
    actionError.value = {
      title: errorTitle(info, '当前状态不能重新排队', '后台任务不存在', '重新排队失败'),
      message: info.message,
      meta: metaOf(info),
    }
  } finally {
    actionBusy.value = ''
  }
}

async function cancelJob(row: AdminBackgroundJobRow) {
  if (actionBusy.value) return
  const ok = await askConfirm({
    title: '取消待执行的后台任务',
    message: '任务「' + row.jobType + '」（' + shortId(row.id) + '）尚未执行，取消后将标记为已取消、不再被 worker 拾取；之后仍可重新排队。',
    confirmText: '取消任务',
    danger: true,
  })
  if (!ok) return
  actionBusy.value = row.id
  actionError.value = null
  try {
    const res = await adminBackgroundJobsApi.cancel(row.id)
    const data = res?.data?.data
    toast.success('已取消：' + row.jobType + '（' + statusText(data?.status || 'cancelled') + '）')
    await loadJobs()
  } catch (e) {
    const info = apiErrorInfo(e, '取消任务失败')
    actionError.value = {
      title: errorTitle(info, '当前状态不能取消', '后台任务不存在', '取消任务失败'),
      message: info.message,
      meta: metaOf(info),
    }
  } finally {
    actionBusy.value = ''
  }
}

/* ----- 结算失败重试 ----- */
const retryBusy = ref(false)
const retryError = ref<ActionErrorInfo | null>(null)
const retryResult = ref<RetryResultView | null>(null)

const ACTION_LABELS: Record<string, string> = {
  end_only: '收束课堂',
  complete_task: '完成任务结算',
  complete_review: '评审结算',
}

function actionLabelOf(action: unknown): string {
  const key = String(action || '')
  return ACTION_LABELS[key] || '结算步骤'
}

function retryStatusText(status: unknown): string {
  if (status === 'completed') return '已完成'
  if (status === 'processing') return '处理中（稍后刷新查看）'
  if (typeof status === 'string' && status) return status
  return '已受理'
}

async function retryFinalization() {
  const sessionId = sessionIdTrimmed.value
  if (!sessionId || retryBusy.value) return
  retryBusy.value = true
  retryError.value = null
  retryResult.value = null
  try {
    const res = await adminSessionRecoveryApi.retryFinalization(sessionId)
    const data = res?.data?.data as AdminFinalizationRetryResult | undefined
    const resultStatus = data?.result?.status
    retryResult.value = {
      sessionId,
      action: String(data?.action || '—'),
      actionLabel: actionLabelOf(data?.action),
      endReason: String(data?.endReason || '—'),
      statusText: retryStatusText(resultStatus),
      operationId: String(data?.operationId || '—'),
    }
    toast.success('已提交结算重试：' + (data?.action ? actionLabelOf(data?.action) : sessionId))
  } catch (e) {
    const info = apiErrorInfo(e, '重试结算失败')
    retryError.value = {
      title: errorTitle(info, '当前不能重试结算', '会话不存在', '重试结算失败'),
      message: info.message,
      meta: metaOf(info),
    }
  } finally {
    retryBusy.value = false
  }
}

onMounted(() => {
  void loadJobs()
  if (sessionInput.value) {
    void nextTick(() => { sessionInputEl.value?.focus() })
  }
})

// 顶栏刷新（liveRefreshSeq）：重拉队列；不重放写操作、不清输入
watch(liveRefreshSeq, () => { void loadJobs() })
</script>

<style scoped>
.ot {
  display: grid;
  gap: var(--wf-space-3);
  align-content: start;
}
.ot-card { min-width: 0; }
.ot-card__head { align-items: center; }
.ot-card__titlewrap { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
/* ----- 状态计数筛选（按 status 即时重查） ----- */
.ot-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 0 16px 12px;
}
.ot-counts { display: flex; flex-wrap: wrap; gap: 6px; /* token-literal-ok */ min-width: 0; }
.ot-count {
  display: inline-flex;
  align-items: center;
  gap: 6px; /* token-literal-ok */
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface);
  color: var(--mk-muted);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.ot-count:hover { color: var(--mk-ink); }
.ot-count:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
.ot-count--on {
  background: var(--mk-surface-3);
  color: var(--mk-ink);
  border-color: color-mix(in srgb, var(--mk-ink) 32%, var(--mk-line));
}
.ot-count__num { font-variant-numeric: tabular-nums; }
.ot-count--alert .ot-count__num { color: var(--mk-red); }
.ot-count--alert.ot-count--on { border-color: color-mix(in srgb, var(--mk-red) 45%, var(--mk-line)); }
/* ----- 任务类型筛选 ----- */
.ot-typeform { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; margin-left: auto; }
.ot-typeform__label { white-space: nowrap; }
.ot-typeform__input { width: 240px; max-width: 100%; }
.ot-typeform .mk-link:disabled { opacity: 0.55; cursor: not-allowed; }
/* ----- 卡内提示条 ----- */
.ot-card .mk-alert { margin: 0 16px 12px; }
.ot-err-meta {
  display: inline-block;
  margin-left: 6px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  white-space: nowrap;
}
.ot-loading { padding: 8px 16px 18px; }
/* ----- 队列表 ----- */
.ot-table { width: 100%; }
.ot-job { display: grid; gap: 2px; /* token-literal-ok */ min-width: 0; }
.ot-job__type { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); overflow-wrap: anywhere; }
.ot-job__id { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
.ot-job__badge { white-space: nowrap; }
/* 最近错误：长错误折行显示完整内容（最多留合理列宽），title 仍保留全文便于复制 */
.ot-job-error {
  display: inline-block;
  max-width: calc(360px * var(--mk-fs-scale, 1));
  white-space: normal;
  overflow-wrap: anywhere;
  color: var(--mk-red);
  font-size: var(--mk-fs-micro);
  line-height: 1.55;
  vertical-align: bottom;
}
.ot-list-more {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--wf-space-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
.ot-list-more__filter { color: var(--mk-muted); }

/* ----- 结算失败重试 ----- */
.ot-retryform { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-2); padding: 0 16px 12px; }
.ot-retryform__label { white-space: nowrap; }
.ot-retryform__input { width: min(420px, 100%); min-width: 0; }
.ot-retryform .mk-btn { flex: none; }
.ot-result { display: grid; gap: 3px; /* token-literal-ok */ min-width: 0; }
.ot-result__title { font-size: var(--mk-fs-body); font-weight: 700; }
.ot-result__line {
  font-size: var(--mk-fs-micro);
  font-weight: 400;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

/* 窄屏：筛选与重试表单换行铺满，输入框吃掉剩余宽；表格由 .mk-table-scroll 横向滚动 */
@media (max-width: 860px) {
  .ot-typeform { margin-left: 0; width: 100%; }
  .ot-typeform__input { flex: 1 1 160px; width: auto; min-width: 0; }
  .ot-retryform__input { flex: 1 1 220px; width: auto; }
}
</style>
