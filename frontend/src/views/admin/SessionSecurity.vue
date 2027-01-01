<template>
  <div :class="embedded ? 'mk-page--fill ss-embedded' : 'mk-page'">
    <!-- 状态条：管理员会话全量统计 + 刷新（embedded 时由系统设置宿主承载计数） -->
    <div v-if="!embedded" class="mk-status" :class="`mk-status--${statusTone}`">
      <span class="mk-status__dot"></span>
      <strong class="mk-status__title" title="管理员后台登录凭证，不含学习者账号">管理员会话</strong>
      <span class="mk-status__sep"></span>
      <span class="mk-status__meta mono">{{ totalCount }} 个会话</span>
      <span v-if="totalCount" class="mk-status__meta mono">活跃 {{ activeCount }}</span>
      <span v-if="expiredCount" class="mk-status__meta mono">已过期 {{ expiredCount }}</span>
      <span v-if="revokedCount" class="mk-status__meta mono">已撤销 {{ revokedCount }}</span>
      <button type="button" class="mk-status__action" :disabled="loading" @click="applyFilters">
        {{ loading ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <!-- 审计日志深链横幅（?user=用户名 → 只看该管理员的会话） -->
    <div
      v-if="deepLinkUser"
      class="mk-alert mk-alert--info ss-deeplink"
      :title="DEEPLINK_SCOPE_HINT"
    >
      <div class="ss-deeplink__text">
        <strong>来自审计日志 · 查看「{{ deepLinkUser }}」的登录会话</strong>
        <span><button type="button" class="mk-link" @click="goAuditLogs">{{ AUDIT_LINK_LABEL }}</button></span>
      </div>
      <button type="button" class="mk-link ss-deeplink__clear" @click="clearDeepLink">× 清除筛选</button>
    </div>

    <!-- 加载失败错误态：整页无数据可显示时走整页错误；有旧行时走卡内行内 alert -->
    <MkEmptyState
      v-if="loadError && !sessions.length"
      min
      tone="error"
      title="会话列表加载失败"
      :description="loadError"
      action-text="重试"
      @action="applyFilters"
    />

    <div v-else class="mk-card mk-card--fill ss-card">
      <div v-if="loadError" class="mk-alert mk-alert--row ss-stale-alert" role="alert">
        <div class="mk-alert__msg">{{ loadError }}</div>
        <div class="mk-alert__act">
          <button type="button" class="mk-btn mk-btn--sm" :disabled="loading" @click="applyFilters">重试</button>
        </div>
      </div>

      <div class="mk-card__head">
        <div class="mk-filter ss-toolbar">
          <MkPillSelect
            v-model="statusSelect"
            label="状态"
            aria-label="按状态筛选"
            :options="statusSelectOptions"
            :active="!!statusFilter"
          />
          <span class="ss-search">
            <MkFilterSearch
              v-model="searchQuery"
              type="search"
              placeholder="搜索账号 / IP"
              aria-label="搜索账号或 IP"
            />
          </span>
          <!-- 2026-12-09 文案降噪：原有一枚「仅管理员后台登录」常驻在搜索框右边——
               页名 title 已写「管理员后台登录凭证，不含学习者账号」，这枚是同一句的第二遍，
               且贴在搜索框后像给输入框加的注释。 -->
        </div>
        <div class="mk-card__head-right ss-head-acts">
          <span class="mk-card__meta ss-tz-note">{{ timeZoneNote }}</span>
          <button
            v-if="bulkCleanupCount"
            type="button"
            class="mk-btn mk-btn--sm"
            title="清理全部管理员已过期 / 已下线的历史会话"
            @click="cleanupAllHistory"
          >清理全部历史（{{ bulkCleanupCount }}）</button>
          <button
            v-if="myOtherActiveCount"
            type="button"
            class="mk-btn mk-btn--danger-ghost mk-btn--sm"
            title="下线当前管理员账号除本设备外的其他活跃会话（本机当前会话不会被下线）"
            @click="revokeMyOtherSessions"
          >下线我的其他设备（{{ myOtherActiveCount }}）</button>
        </div>
      </div>

      <p class="ss-swipe-hint" aria-hidden="true">左右滑动查看全部列（操作已固定在右侧）</p>
      <AdminSkeletonTable v-if="loading && !sessions.length" :cols="8" :rows="6" flat />

      <div v-else-if="sortedRows.length" class="mk-table-scroll">
        <table class="mk-table mk-table--fixed ss-table">
          <colgroup>
            <col class="ss-col--account">
            <col class="ss-col--device">
            <col class="ss-col--ip">
            <col class="ss-col--time">
            <col class="ss-col--time">
            <col class="ss-col--time">
            <col class="ss-col--status">
            <col class="ss-col--act">
          </colgroup>
          <thead>
            <tr>
              <th scope="col">账号</th>
              <th scope="col">设备 / 客户端</th>
              <th scope="col">IP</th>
              <th scope="col">登录时间</th>
              <th scope="col">最后活跃</th>
              <th scope="col">过期时间</th>
              <th scope="col">状态</th>
              <th class="mk-th--right mk-c-act" scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="s in pagedRows"
              :key="s.id"
              class="ss-tr"
              :class="{ 'ss-tr--current': s.id === currentId }"
            >
              <td :title="adminTitle(s)">
                <div class="mk-cell-main">
                  <strong class="ss-account">{{ adminNameOf(s) }}</strong>
                  <span v-if="adminEmailOf(s)" class="mk-cell-sub mono">{{ adminEmailOf(s) }}</span>
                </div>
              </td>
              <td :title="uaFull(s)">
                <div class="mk-cell-main">
                  <strong class="ss-device">
                    <span class="ss-dot" :class="`ss-dot--${deviceOf(s).kind}`" aria-hidden="true"></span>
                    <span class="ss-browser">{{ deviceOf(s).browser }}</span>
                    <span v-if="s.id === currentId" class="mk-badge mk-badge--sm mk-badge--self" :title="CURRENT_TAB_HINT">当前</span>
                  </strong>
                  <span class="mk-cell-sub">{{ deviceOf(s).os || '未知系统' }}<template v-if="s.remember"> · 记住我</template></span>
                </div>
              </td>
              <td class="ss-ip mono" :title="s.ip || ''"><span class="ss-ip__addr">{{ ipAddr(s.ip) }}</span><span v-if="isLocalIp(s.ip)" class="ss-ip__tag">（本机）</span></td>
              <td class="ss-time mono" :title="fmtFull(s.issuedAt)">{{ fmtDateTime(s.issuedAt) }}</td>
              <td class="ss-time mono" :title="lastSeenTitle(s)">
                <span
                  v-if="s.lastSeenAt"
                  class="mk-fresh"
                  :class="lastSeenFreshTone(s)"
                  style="justify-content: flex-end"
                >{{ fmtDateTime(s.lastSeenAt) }}</span>
                <span v-else class="ss-na">—</span>
              </td>
              <td class="ss-time mono" :class="{ 'ss-time--soon': expiringSoon(s) }" :title="expiryTitle(s)">
                <div class="mk-cell-main">
                  <span>{{ fmtDateTime(s.expiresAt) }}</span>
                  <span v-if="expiringSoon(s)" class="ss-expiry-soon">剩 {{ remainText(s) }}</span>
                </div>
              </td>
              <td><span class="mk-badge" :class="statusClass(s)">{{ statusTextOf(s) }}</span></td>
              <td class="mk-th--right">
                <div class="mk-actions">
                  <button
                    v-if="s.id !== currentId && statusOf(s) === 'active'"
                    type="button"
                    class="mk-btn mk-btn--danger-ghost mk-btn--sm"
                    @click="revoke(s)"
                  >强制下线</button>
                  <span v-else class="ss-na">—</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <MkEmptyState
        v-else
        min
        :title="hasFilter ? '当前筛选无会话' : '暂无管理员会话'"
        :action-text="hasFilter ? '清除筛选' : ''"
        @action="clearFilters"
      >
        <template #icon><Lock :size="24" :stroke-width="1.5" aria-hidden="true" /></template>
      </MkEmptyState>

      <Pagination
        v-if="sortedRows.length && ssPages > 1"
        v-model:page="page"
        v-model:pageSize="pageSize"
        :total="sortedRows.length"
        :loading="loading"
        :note="paginationNote"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { adminAuthApi, adminSessionsApi } from '@/api/adminApi'
import { errMsg } from './live'
import { ipText } from './statusText'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import { Lock } from 'lucide-vue-next'
import Pagination from './Pagination.vue'
import AdminSkeletonTable from './SkeletonTable.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import { appTimeZoneNote, formatAppDateTime } from './appClock'
import './session-security-mobile.css'

/** 嵌入模式：作为「系统设置」页「会话安全」tab 渲染（仅去掉外层状态条；宿主承载刷新）。 */
withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

/* 文案单源（R6 复读单源化）：审计深链横幅与常驻分工说明的同一跳转钮、表格/卡片两种视图的同一「当前」标 */
const AUDIT_LINK_LABEL = '审计日志 · 登录审计 →'
/* 深链横幅卡根释义（2026-11-02 收进 title）：本页只列成功登录产生的会话，审计日志含失败尝试。 */
const DEEPLINK_SCOPE_HINT = '仅列登录成功产生的会话（审计日志的登录尝试含失败，两页计数不同源）'
const CURRENT_TAB_HINT = '当前登录标签页的会话，不可下线'

/* 2026-12-18 B-DESKTOP-01：IP 列把地址与「（本机）」拆成两段各自不换行——地址不再被末位折断。 */
function ipAddr(ip?: string | null): string { return ipText(ip).replace('（本机）', '') }
function isLocalIp(ip?: string | null): boolean { return ipText(ip).endsWith('（本机）') }

/** admin_sessions 行（与后端 Prisma 模型一致 + adminName/adminEmail 联查字段） */
interface AdminSessionRow {
  id: string
  adminId: string
  jti: string
  ip?: string | null
  userAgent?: string | null
  remember: boolean
  issuedAt: string
  expiresAt: string
  lastSeenAt?: string | null
  revokedAt?: string | null
  createdAt: string
  adminName?: string | null
  adminEmail?: string | null
  /** 后端按请求者的 jti 精确计算：这一行就是当前标签页自身的会话 */
  isCurrent?: boolean
}

type SessionStatus = 'active' | 'expired' | 'revoked'

/** UA 解析：浏览器 / 系统 / 平台色点分类（原始 UA 完整值保留在单元格 title） */
interface DeviceInfo {
  browser: string
  os: string
  kind: 'windows' | 'mac' | 'linux' | 'android' | 'ios' | 'other'
}
/** 版本号只显示主版本（完整 UA / 完整版本留在单元格 title），避免设备列被长版本号挤成省略号 */
const fmtVer = (v: string) => v.split('.')[0] || v
function deviceOf(s: AdminSessionRow): DeviceInfo {
  const ua = s.userAgent || ''
  const out: DeviceInfo = { browser: '未知', os: '', kind: 'other' }
  if (!ua) return out
  let m: RegExpMatchArray | null
  if ((m = ua.match(/Edg(?:e|A)?\/([\d.]+)/))) out.browser = `Edge ${fmtVer(m[1])}`
  else if ((m = ua.match(/OPR\/([\d.]+)/))) out.browser = `Opera ${fmtVer(m[1])}`
  else if ((m = ua.match(/HeadlessChrome\/([\d.]+)/))) out.browser = `Headless Chrome ${fmtVer(m[1])}`
  else if ((m = ua.match(/Chrome\/([\d.]+)/))) out.browser = `Chrome ${fmtVer(m[1])}`
  else if ((m = ua.match(/Firefox\/([\d.]+)/))) out.browser = `Firefox ${fmtVer(m[1])}`
  else if ((m = ua.match(/Version\/([\d.]+).*Safari/))) out.browser = `Safari ${fmtVer(m[1])}`
  else if (/WindowsPowerShell/i.test(ua)) out.browser = 'PowerShell'
  else if (/curl\//.test(ua)) out.browser = 'curl'
  else if (/PostmanRuntime/.test(ua)) out.browser = 'Postman'
  else if (/python-requests/.test(ua)) out.browser = 'Python requests'
  else if (/Python-urllib/.test(ua)) out.browser = 'Python urllib'
  else if (/axios/.test(ua)) out.browser = 'axios'
  else if (/Playwright/.test(ua)) out.browser = 'Playwright'
  else if (/Go-http-client/.test(ua)) out.browser = 'Go http client'
  else if (/okhttp/.test(ua)) out.browser = 'OkHttp'
  else if (/Java\//.test(ua)) out.browser = 'Java'
  else if (/node/i.test(ua)) out.browser = 'Node.js'
  // 解析失败：降级展示原始 UA 片段（去 Mozilla 前缀），而不是对判断无信息的「未知」
  if (out.browser === '未知') {
    const snippet = ua.replace(/^Mozilla\/5\.0\s*/i, '').slice(0, 48)
    if (snippet) out.browser = snippet
  }
  if (/Windows NT 10\.0/.test(ua)) { out.os = 'Windows 10/11'; out.kind = 'windows' }
  else if (/Windows NT 6\.[13]/.test(ua)) { out.os = 'Windows 7/8'; out.kind = 'windows' }
  else if (/Mac OS X/.test(ua)) { out.os = 'macOS'; out.kind = 'mac' }
  else if (/Android/.test(ua)) { out.os = 'Android'; out.kind = 'android' }
  else if (/iPhone|iPad|iPod/.test(ua)) { out.os = 'iOS'; out.kind = 'ios' }
  else if (/CrOS/.test(ua)) { out.os = 'ChromeOS'; out.kind = 'linux' }
  else if (/Linux/.test(ua)) { out.os = 'Linux'; out.kind = 'linux' }
  return out
}

const sessions = ref<AdminSessionRow[]>([])
/** 后端全量口径计数（非行窗口）：GET /admin/sessions 的 data.counts。
    行窗口（limit 默认 100）只约束列表行，页面统计/批量下线一律以本组值为准
    （运营走查 B13 F6-1：原实现把 100 行窗口读成全量）。 */
const counts = ref<{ total: number; active: number; expired: number; revoked: number } | null>(null)
/** 每管理员全量计数：adminId → { total, active, expired, revoked } */
const adminCounts = ref(new Map<string, { total: number; active: number; expired: number; revoked: number }>())
/** 行窗口是否被后端 limit 截断（全量总数 > 已加载行数）→ 显式披露「仅显示最近 N 条」 */
const truncated = computed(() => !!counts.value && counts.value.total > sessions.value.length)
/** 是否至少成功加载过一次（宿主计数的就绪门：未就绪上报 -1，宿主渲染「未加载」而非 0） */
const loaded = ref(false)
const loading = ref(false)
const loadError = ref('')
const statusFilter = ref<'active' | 'ended' | ''>('active')
/** 账号 / IP 搜索（服务端只返回最近 100 行，搜索在已加载行内进行） */
const searchQuery = ref('')
const myId = ref('')
let fetching = false

const route = useRoute()
const router = useRouter()
/** 审计日志深链：?user=用户名 → 仅展示该管理员的会话组 */
const deepLinkUser = computed(() => String(route.query.user || '').trim())
function clearDeepLink() {
  // 仅移除 user 筛选，保留宿主 tab 查询（嵌入「运营中心」页时 ?tab=security 不可被清掉）
  const q = { ...route.query }
  delete q.user
  void router.replace({ query: q })
}
/** 反向跳转：审计日志 · 登录审计 tab */
function goAuditLogs() {
  void router.push('/admin/audit-logs?tab=login')
}

/** 卡头「状态」下拉：默认只看活跃，已结束 = 已过期 + 已撤销。 */
const statusSelect = computed({
  get: () => statusFilter.value,
  set: (v: string) => { statusFilter.value = (v as 'active' | 'ended' | '') }
})
const statusSelectOptions = computed(() => [
  { value: 'active', label: loaded.value ? `活跃（${activeCount.value}）` : '活跃' },
  { value: 'ended', label: loaded.value ? `已结束（${endedCount.value}）` : '已结束' },
  { value: '', label: loaded.value ? `全部（${totalCount.value}）` : '全部' },
])

function statusOf(s: AdminSessionRow): SessionStatus {
  if (s.revokedAt) return 'revoked'
  if (new Date(s.expiresAt).getTime() <= Date.now()) return 'expired'
  return 'active'
}
const statusTextOf = (s: AdminSessionRow) => (statusOf(s) === 'active' ? '活跃' : statusOf(s) === 'expired' ? '已过期' : '已撤销')
function statusClass(s: AdminSessionRow): string {
  if (statusOf(s) === 'active') return 'mk-badge--ok'
  if (statusOf(s) === 'expired') return 'mk-badge--muted'
  return 'mk-badge--bad'
}

/** 当前会话：后端按请求 token 的 jti 精确标记的那一行（不再按「同 adminId 最新创建」推断——
    多标签/多设备/脚本登录时最新创建的行未必是当前标签页，见 2026-10-15 走查 #28）。 */
const currentId = computed(() => sessions.value.find((s) => s.isCurrent)?.id ?? '')

/** 当前标签页会话所属账号。优先取 getMe，失败时回落到会话行上的 adminId。 */
const currentSession = computed(() => sessions.value.find((s) => s.isCurrent))
const myAdminId = computed(() => myId.value || currentSession.value?.adminId || '')

/** 「下线我的其他设备」的条数：当前账号全量活跃数减去本机当前会话。
    条数读后端 adminCounts（全量），缺失时回落已加载行。 */
const myOtherActiveCount = computed(() => {
  const id = myAdminId.value
  if (!id) return 0
  const full = adminCounts.value.get(id)
  const active = full?.active ?? sessions.value.filter((s) => s.adminId === id && statusOf(s) === 'active').length
  return Math.max(0, active - (currentId.value ? 1 : 0))
})

/** 全量统计四口径：后端 counts 缺失（旧响应/mock）时回落窗口内计数。
    有值时统计条 / 状态下拉 / 批量动作都读它，保证「全量」自称成立。 */
const activeCount = computed(() => (counts.value ? counts.value.active : sessions.value.filter((s) => statusOf(s) === 'active').length))
const expiredCount = computed(() => (counts.value ? counts.value.expired : sessions.value.filter((s) => statusOf(s) === 'expired').length))
const revokedCount = computed(() => (counts.value ? counts.value.revoked : sessions.value.filter((s) => statusOf(s) === 'revoked').length))
const totalCount = computed(() => (counts.value ? counts.value.total : sessions.value.length))
const statusTone = computed(() => {
  if (loadError.value) return 'bad'
  if (!totalCount.value) return 'muted'
  return activeCount.value ? 'ok' : 'warn'
})
/** 已结束 = 已过期 + 已撤销；「清理全部历史」按全站口径计数。 */
const endedCount = computed(() => expiredCount.value + revokedCount.value)
const bulkCleanupCount = computed(() => endedCount.value)

/* 扁平列表：账号 / IP 搜索 + 状态筛选 + 审计深链，均在已加载的行窗口内进行。
   当前会话固定置顶，其余活跃在前、已结束在后，各自按登录时间倒序。 */
const adminNameOf = (s: AdminSessionRow) => s.adminName || s.adminEmail || s.adminId
const adminEmailOf = (s: AdminSessionRow) => (s.adminEmail && s.adminEmail !== adminNameOf(s) ? s.adminEmail : '')
/* R21：native title 按宽度在 @/./ 处硬折词（admin@wenflow.lo / cal、Chrome / 156）；分隔符两侧加零宽 word joiner，每个字段独占一行。 */
const adminTitle = (s: AdminSessionRow) => [adminNameOf(s), adminEmailOf(s).replace(/([./@])/g, '\u2060$1\u2060'), s.adminId].filter(Boolean).join('\n')

function matchesSearch(s: AdminSessionRow, q: string): boolean {
  if (!q) return true
  /* 列表显示的是 ipText(ip)：::1 / ::ffff:127.0.0.1 / localhost 都写成「127.0.0.1（本机）」。
     只比原始 ip 时，用户照屏幕上的 IP 搜会漏掉 ::1 那行（2026-12-12 走查实测：
     两行同显 127.0.0.1，搜 127.0.0.1 只剩一行）。显示值与原值都进检索范围。 */
  return [s.adminName, s.adminEmail, s.adminId, s.ip, ipText(s.ip)].some((v) => (v || '').toLowerCase().includes(q))
}

const filteredRows = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return sessions.value.filter((s) => {
    if (statusFilter.value === 'active' && statusOf(s) !== 'active') return false
    if (statusFilter.value === 'ended' && statusOf(s) === 'active') return false
    if (deepLinkUser.value && !(s.adminName === deepLinkUser.value || s.adminEmail === deepLinkUser.value || s.adminId === deepLinkUser.value)) return false
    return matchesSearch(s, q)
  })
})

const sortedRows = computed(() => [...filteredRows.value].sort((a, b) => {
  const ac = a.id === currentId.value ? 0 : 1
  const bc = b.id === currentId.value ? 0 : 1
  if (ac !== bc) return ac - bc
  const aa = statusOf(a) === 'active' ? 0 : 1
  const ba = statusOf(b) === 'active' ? 0 : 1
  if (aa !== ba) return aa - ba
  return new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime()
}))

const page = ref(1)
const pageSize = ref(15)
const ssPages = computed(() => Math.max(1, Math.ceil(sortedRows.value.length / pageSize.value)))
const pagedRows = computed(() =>
  sortedRows.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)
)

/** 空态分两种：有筛选条件时提示清除筛选；全站本来就没有会话时如实说暂无。 */
const hasFilter = computed(() =>
  !!searchQuery.value || !!deepLinkUser.value || (!!statusFilter.value && totalCount.value > 0)
)
function clearFilters() {
  statusFilter.value = ''
  searchQuery.value = ''
}

/** 行窗口被截断时，页脚披露「已加载 / 全站」两个口径（搜索时只说明搜索范围）。 */
const paginationNote = computed(() => {
  if (!truncated.value) return ''
  if (searchQuery.value || deepLinkUser.value) {
    return `搜索范围为最近加载的 ${sessions.value.length} 条（全站 ${totalCount.value} 条）`
  }
  if (statusFilter.value === 'active') {
    const loaded = sessions.value.filter((s) => statusOf(s) === 'active').length
    return `全站活跃 ${activeCount.value} 条（已加载 ${loaded} 条）`
  }
  if (statusFilter.value === 'ended') {
    const loaded = sessions.value.filter((s) => statusOf(s) !== 'active').length
    return `全站已结束 ${endedCount.value} 条（已加载 ${loaded} 条）`
  }
  return `全站 ${totalCount.value} 条（已加载 ${sessions.value.length} 条）`
})

watch([statusFilter, deepLinkUser, searchQuery], () => { page.value = 1 })

/** 拉取会话：行（窗口）+ 后端全量统计（counts/adminCounts）。
    行用于列表渲染与客户端状态筛选；统计用于状态条/批量下线条数——两者口径分离，
    统计恒为全量（B13 F6-1），行窗口截断时由 truncated 显式披露。 */
async function applyFilters() {
  if (fetching) return
  fetching = true
  loadError.value = ''
  loading.value = true
  try {
    const res = await adminSessionsApi.getAdminSessions()
    const payload = res.data?.data ?? {}
    sessions.value = payload.sessions ?? []
    const serverCounts = payload.counts
    counts.value = serverCounts && typeof serverCounts.total === 'number' ? serverCounts : null
    const list: Array<{ adminId: string } & { total: number; active: number; expired: number; revoked: number }> =
      Array.isArray(payload.adminCounts) ? payload.adminCounts : []
    adminCounts.value = new Map(list.map((c) => [c.adminId, c]))
    loaded.value = true
  } catch (e) {
    loadError.value = errMsg(e)
  } finally {
    loading.value = false
    fetching = false
  }
}

/** 设备完整 UA（单元格 title / 下线确认弹窗用，不截断） */
function uaFull(s: AdminSessionRow): string {
  return String(s.userAgent || '未知设备').replace(/([./@])/g, '\u2060$1\u2060')
}

/** 即将过期的活跃会话高亮阈值（2026-11-09 设计语言收敛）。
    原为 24h：本页绝大多数会话就是 24h 到期，于是几乎每一行都被标成琥珀色，
    颜色不再是「注意这一行」的信号，而是整列底色。降到 2h —— 只剩真正快到期、
    需要管理员决定「续不续」的那几行才亮，其余走常规时间色。 */
const EXPIRING_SOON_MS = 2 * 60 * 60 * 1000
function expiringSoon(s: AdminSessionRow): boolean {
  if (statusOf(s) !== 'active') return false
  return new Date(s.expiresAt).getTime() - Date.now() <= EXPIRING_SOON_MS
}
/** 剩余时长（F6-5）：安全运维关心「还有多久过期」，给可读文字而非仅颜色差。
    <1h 按分钟（向上取整，最小 1 分钟，不出现「剩 0 小时」），其余按小时。 */
function remainText(s: AdminSessionRow): string {
  const ms = new Date(s.expiresAt).getTime() - Date.now()
  if (ms <= 0) return '已到期'
  const mins = Math.ceil(ms / 60_000)
  if (mins < 60) return `${mins} 分钟`
  return `${Math.ceil(mins / 60)} 小时`
}
/** 过期时间列 title：完整时间 + （即将过期时）剩余时长与高亮原因 */
function expiryTitle(s: AdminSessionRow): string {
  const full = fmtFull(s.expiresAt)
  return expiringSoon(s) ? `${full}（${remainText(s)}后过期）` : full
}
/* 批C：最后活跃新鲜度三档（mk-fresh 原语；24h 内=新鲜） */
function lastSeenFreshTone(s: AdminSessionRow): string {
  if (!s.lastSeenAt) return 'mk-fresh--never'
  return Date.now() - new Date(s.lastSeenAt).getTime() < 24 * 60 * 60 * 1000 ? 'mk-fresh--fresh' : ''
}

/** 「最后活跃」列的悬停释义（原卡下图例的上一半，2026-11-02 收进这里）：
    圆点=24 小时内有没有活动，绝对时间照旧供安全回溯。 */
function lastSeenTitle(s: AdminSessionRow): string {
  if (!s.lastSeenAt) return '该会话没有活跃记录'
  const fresh = Date.now() - new Date(s.lastSeenAt).getTime() < 24 * 60 * 60 * 1000
  return `${fmtFull(s.lastSeenAt)}（24 小时内${fresh ? '有过' : '没有'}活动）`
}

async function revoke(s: AdminSessionRow) {
  /* 设备读人话（浏览器 · 系统 · 记住我），不再塞整段原始 UA——
     确认框要的是「下线的是哪台设备」，UA 全文留在表格行悬停（deviceOf().uaFull 兜底） */
  const d = deviceOf(s)
  const confirmed = await askConfirm({
    title: '强制下线该会话',
    message: `确认强制下线此会话？\n设备：${[d.browser, d.os, s.remember ? '记住我' : ''].filter(Boolean).join(' · ')}\nIP：${ipText(s.ip)}\n登录时间：${fmtDateTime(s.issuedAt)}`,
    confirmText: '强制下线',
    busy: true,
  })
  if (!confirmed) return
  try {
    await adminSessionsApi.revokeAdminSession(s.id)
    // 行级乐观更新：本地即刻把该行移入历史，避免等重取回来才有反馈
    s.revokedAt = new Date().toISOString()
    toast.success('会话已强制下线')
    // 写后重取（#8）：卡头「活跃 N」/「N 个会话 · 活跃 N」/「下线全部（N）」读的是 counts /
    // adminCounts，而二者只在整表加载（applyFilters）时赋值——只改本地行不会刷新计数。
    // 收编到与「下线全部」同一条重取路径，不另造本地计数自减。
    await applyFilters()
    doneConfirm()
  } catch (e) {
    toast.error(`下线失败：${errMsg(e)}`)
    failConfirm()
  }
}

/** 下线当前管理员账号的其他设备：只作用于自己的其他活跃会话，本机当前会话保留。 */
async function revokeMyOtherSessions() {
  const adminId = myAdminId.value
  if (!adminId) {
    toast.error('无法识别当前管理员账号，请刷新后重试')
    return
  }
  const count = myOtherActiveCount.value
  const confirmed = await askConfirm({
    title: '下线我的其他设备',
    message: `将强制下线当前账号的其他活跃会话（共 ${count} 个，本机当前会话除外）。`,
    confirmText: '全部下线',
    busy: true,
  })
  if (!confirmed) return
  try {
    const res = await adminSessionsApi.revokeAllAdminSessions({ adminId, excludeCurrent: true })
    const revoked = res.data?.data?.count ?? count
    toast.success(`已下线 ${revoked} 个会话`)
    await applyFilters()
    doneConfirm()
  } catch (e) {
    toast.error(`下线失败：${errMsg(e)}`)
    failConfirm()
  }
}

/** 清理全部管理员的历史会话（已过期 / 已下线）：只删历史行，登录审计记录保留。 */
async function cleanupAllHistory() {
  const count = bulkCleanupCount.value
  const confirmed = await askConfirm({
    title: '清理全部历史会话',
    message: `将删除全部管理员的 ${count} 条已结束会话记录（已过期或已下线），登录审计记录保留。此操作不可撤销。`,
    confirmText: '清理全部',
    danger: true,
    busy: true,
  })
  if (!confirmed) return
  try {
    const res = await adminSessionsApi.cleanupAdminSessions({})
    toast.success(`已清理 ${res.data?.data?.count ?? count} 条历史会话`)
    await applyFilters()
    doneConfirm()
  } catch (e) {
    toast.error(`清理失败：${errMsg(e)}`)
    failConfirm()
  }
}

/* 时间列与总览/成本同源：应用时区（x-server-timezone）；页内可见标注防 PST 浏览器读成差 8h。 */
const timeZoneNote = appTimeZoneNote()
/* LY6（2026-10-05 布局方案 §4）曾在 ≤1599 档把可见时刻收成 `MM-DD HH:mm`。
   2026-11-11 时间口径审计撤除该降级：`11-09 23:53` 正是 BRIEF 明令禁止的格式，
   且同页出现两套写法。日期再挤也不省年份——列宽由 CSS 承担。 */
function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—'
  return formatAppDateTime(iso, { seconds: false }) || '—'
}
function fmtFull(iso?: string | null): string {
  if (!iso) return ''
  return formatAppDateTime(iso, { seconds: true })
}

/** 宿主刷新联动（运营中心宿主「刷新」按钮 → 重拉会话列表） */
defineExpose({ refresh: () => { void applyFilters() } })

onMounted(async () => {
  // 取当前管理员 id，用于标记「当前会话」
  try {
    const res = await adminAuthApi.getMe()
    myId.value = res.data?.data?.id ?? ''
  } catch {
    // getMe 失败不阻塞会话列表
  }
  // 审计深链是「查看该管理员的登录会话」，默认展开全部状态而不是只看活跃
  if (deepLinkUser.value) statusFilter.value = ''
  await applyFilters()
})
</script>

<style scoped>
/* 嵌入模式（系统设置宿主 flex 列内）：卡片按内容收口，行多时表体内滚 */
.ss-embedded { flex: 1; min-height: 0; overflow: hidden; }
/* 状态条走全局 mk-status 体系（shared.css）；此处不再 scoped 覆盖，
   避免遮蔽全局升级（此前重定义导致 mk-status__actions 等新类不生效） */

/* 审计日志深链横幅（常驻说明条与卡头审计跳转均已撤，2026-10-27） */
/* 深链横幅：底色/字色/圆角由 .mk-alert--info 承担，这里只补行内布局 */
.ss-deeplink {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  border-radius: var(--wf-radius-xl);
  font-size: var(--mk-fs-micro);
}
/* 标题一句、说明一句，各自成行（原先四处内容挤在一行里连读） */
.ss-deeplink__text { display: grid; gap: var(--wf-space-1); min-width: 0; }
.ss-deeplink strong { font-weight: 700; color: var(--mk-ink); }
.ss-deeplink__clear { color: var(--mk-muted); }
/* 加载失败错误态走 MkEmptyState（模板内），此处不再自建错误卡 */

/* 有旧行时刷新失败的行内 alert（审核 #179）：贴卡头下方，保留表格可读 */
.ss-stale-alert { margin: 10px 14px 0; }

/* 扁平表：只保留一层卡，不再有分组/折叠历史带来的贴底空白 */
/* 不把卡片强行拉满可视高度：行少时按内容收口，行多时才在表体内滚动。
   保留 mk-card--fill 是为了让它对直接子级 .mk-table-scroll 的 flex 规则继续生效。 */
.ss-card { flex: 0 1 auto; max-height: 100%; min-height: 0; }
.ss-toolbar { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.ss-search { width: 180px; }
.ss-search :deep(.mk-filter__input) { width: 100%; font-size: var(--mk-fs-micro); }

/* 卡头右组：两枚批量动作（清理全站历史 / 只下线当前账号的其他设备） */
.ss-head-acts { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; justify-content: flex-end; }

/* 表格内自定义单元格 */
/* R18：账号列右内衬收 10px，让 admin@wenflow.local 在 1440 单行完整显示（原差 3px 被省略）。 */
.ss-table th:first-child, .ss-table td:first-child { padding-right: 6px; }
.ss-tr--current td { background: var(--mk-blue-bg); }
.ss-tr--current:hover td { background: color-mix(in srgb, var(--mk-blue-bg) 75%, var(--mk-line)); }
/* 当前行次要文字用 muted 而非 faint：暗色下 faint 叠 16% 蓝行底仅 4.22:1（<4.5 AA） */
.ss-tr--current .mk-cell-sub { color: var(--mk-muted); }
.ss-device { display: flex; align-items: center; gap: var(--wf-space-1); min-width: 0; }
.ss-browser {
  flex: 0 1 auto; min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.3;
}
.ss-table .mk-cell-sub { white-space: normal; overflow-wrap: anywhere; overflow: visible; text-overflow: clip; line-height: 1.3; }
/* 平台色点（语义中立 token，亮暗两档随主题；平台识别仍以文字为准，色点只作辅助）。
   映射：windows=蓝、mac=灰蓝、linux=青、android=紫、ios=中性灰、other=浅灰（未知平台弱化）。 */
.ss-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.ss-dot--windows { background: var(--mk-blue); }
.ss-dot--mac { background: var(--mk-faint); }
.ss-dot--linux { background: var(--mk-teal); }
.ss-dot--android { background: var(--mk-purple); }
.ss-dot--ios { background: var(--mk-muted); }
.ss-dot--other { background: var(--mk-badge-virtual-line); }
/* 2026-12-18 B-DESKTOP-01：地址与「（本机）」各自不换行（旧版 106px 列把 192.168.66.42 末位折断）。
   两段 inline-block：放不下时「（本机）」整段换行，地址不腰斩；长 IPv6 仍由 break-word 兜底。 */
.ss-ip { color: var(--mk-muted); font-size: var(--mk-fs-micro); overflow-wrap: break-word; }
.ss-ip__addr, .ss-ip__tag { display: inline-block; white-space: nowrap; }
.ss-time {
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ss-time--soon { color: var(--mk-amber, #b45309); font-weight: 700; }
/* F6-5：24h 内过期行的可读剩余时长副行（主行仍是绝对时间；颜色 + 文字双通道，
   不再要求运维对着两个日期心算）。行高与设备列的两行结构同档，不新增撑高。 */
.ss-expiry-soon {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-amber, #b45309);
  white-space: nowrap;
}
/* LY6（2026-10-05 布局方案 §4；2026-11-19 修正）：≤1599 档不能按「MM-DD HH:mm」估宽——
   2026-11-11 时间口径审计已要求保留年份（完整 YYYY-MM-DD HH:mm），112px 会让三列时刻
   压进相邻列（1280 实测最后活跃与过期时间叠字）。改为 160px，并给表格最小宽度，
   窄屏走 .mk-table-scroll 横滚，而不是把内容挤出单元格。 */
.ss-col--account { width: 200px; }
.ss-col--time { width: var(--mk-col-datetime); }
.ss-col--device { width: var(--mk-col-text); }
.ss-col--ip { width: var(--mk-col-id); }
.ss-col--act { width: var(--mk-col-actions-wide); }
.ss-account {
  color: var(--mk-ink);
  font-size: var(--mk-fs-body);
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.3;
}
.ss-table { min-width: 1120px; }
/* 窄桌面档：账号 / 设备各收一档，合计 1012px（1280 内容区 1026）；IP 保持 150px 以容下
    「127.0.0.1（本机）」单行（2026-12-18 走查），时间 132px 不动。此前合计 1072，最右
    「强制下线」在 1280 首屏被裁成「强…」。操作列内容区 = 96-20=76 > 68 的按钮。 */
@media (max-width: 1599px) {
  .ss-table { min-width: 1000px; }
  .ss-col--account { width: 140px; }
  .ss-col--device { width: 150px; }
  .ss-col--ip { width: 150px; }
  .ss-col--time { width: 132px; }
  .ss-col--status { width: 80px; }
  .ss-col--act { width: 96px; }
  .ss-table th:last-child, .ss-table td:last-child { padding-left: 10px; padding-right: 10px; }
}
/* 1920 档：默认 token 的 IP 列放不下「127.0.0.1（本机）」，9/11 行折成两行并把行高撑到 66px。
   150px 可单行；4K 若 token 本身更宽则继续用 token。 */
@media (min-width: 1600px) {
  .ss-col--ip { width: max(var(--mk-col-id), 150px); }
}
/* 状态列要容得下「已过期 / 已撤销」3 字徽章：max(token, 88px = 54 + 32 内衬 + 2px 余量)。 */
.ss-col--status { width: max(var(--mk-col-badge), 88px); }
@media (max-width: 1599px) {
  .ss-time { font-size: var(--mk-fs-micro); }
}
.ss-na { color: var(--mk-faint); font-size: var(--mk-fs-micro); }

/* 大屏/4K 适配（全站 mk 体系档位；表格与状态条由 shared.css 档位覆盖）。 */
@media (min-width: 2000px) {
  .ss-na { font-size: var(--mk-fs-micro); }
  .ss-time--soon { font-size: var(--mk-fs-micro); }
  .ss-ip { font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
  .ss-na { font-size: var(--mk-fs-micro); }
  .ss-time,
  .ss-time--soon { font-size: var(--mk-fs-micro); }
  .ss-ip { font-size: var(--mk-fs-micro); }
}
@media (min-width: 3600px) {
  .ss-na { font-size: var(--mk-fs-body); }
  .ss-time--soon { font-size: var(--mk-fs-micro); }
  .ss-ip { font-size: var(--mk-fs-body); }
}
</style>
