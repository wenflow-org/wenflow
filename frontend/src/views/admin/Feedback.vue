<template>
  <div :class="embedded ? 'mk-page--fill fb-embedded' : 'mk-page mk-page--fill'">
    <!-- 状态条（embedded 时由运营中心宿主承载域计数，不再渲染） -->
    <div v-if="!embedded" class="mk-status" :class="pendingCount > 0 ? 'mk-status--warn' : 'mk-status--ok'">
      <span class="mk-status__dot"></span>
      <strong class="mk-status__title">反馈中心</strong>
      <span class="mk-status__sep"></span>
      <template v-if="isLive">
        <!-- 2026-12-09 文案降噪：原首项「总数 N」与卡头「共 N 条」、分页器「共 N 条」同屏三处。
             总数由分页器单源承担，状态条只留卡头没有的两项（待处理 / 近 30 天）。 -->
        <span class="mk-status__meta">待处理 {{ pendingCount }}</span>
        <span v-if="recent30 != null" class="mk-status__meta">近 30 天 {{ recent30 }}</span>
      </template>
      <span class="mk-status__actions">
        <button type="button" class="mk-status__action" :disabled="loading" @click="() => load(true)">
          {{ loading ? '刷新中…' : '刷新' }}
        </button>
      </span>
    </div>

    <!-- 刷新失败但仍有旧数据：轻量错误横幅（区别于首载失败全屏态） -->
    <div v-if="loadFailed && rows.length" class="mk-alert" role="alert">
      刷新失败，当前显示上次加载的数据。
      <button type="button" class="mk-link" @click="() => load(true)">重试</button>
    </div>

    <!-- 加载失败（首载无数据时优先于空态展示，含重试） -->
    <MkEmptyState
      v-if="loadFailed && !rows.length"
      tone="error"
      title="反馈数据加载失败"
      description="反馈列表加载失败，请重试。"
      action-text="重试"
      min
      @action="() => load(true)"
    />

    <template v-else>
      <!-- 列表 -->
      <div class="mk-card mk-card--fill">
        <div class="mk-card__head">
          <div class="mk-filter">
            <!-- 2026-10-27 筛选语法对齐教学会话（M3：同页 chip 组不得一组单选一组多选）：
                 状态一组单选、标志一组多选开关（激活前缀勾），两组各有 aria-label。 -->
          <MkPillSelect
            v-model="statusFilter"
            label="状态"
            aria-label="按状态筛选"
            :options="statusSelectOptions"
            :active="!!statusFilter"
          />
          <!-- 2026-10-27 用户「需要统一调整」：低分也归维度下拉——评分是一个维度，
               常驻 chip 组退场，计数进 option 文案（同一读数只出现一处）。 -->
          <MkPillSelect
            v-model="scoreSelect"
            label="评分"
            aria-label="按评分筛选"
            :options="scoreSelectOptions"
            :active="lowOnly"
          />
            <!-- 真实/测试互斥视角由宿主运营中心的页级开关统一承载（2026-10-23 走查：
                 卡内开关与页级开关同屏并列、却只各管一半——页级动 KPI、卡内动列表）。
                 这里不再放第二枚开关，视图随 :include-test 联动。 -->
          </div>
          <span class="mk-card__head-right">
            <!-- 2026-12-21 R11：卡头「共 N 条」与分页器「共 N 条 · 第 P / T 页」同屏复读同一个数
                 （未筛选时同源；筛选后又与「命中 x / y」叠成三套读法）。总数改由分页器单源承担，
                 卡头不再挂计数；筛选差异仍由下方「命中 x / y 条」交代。加载/失败时自然也不报旧数。 -->
            <!-- 搜索槽位统一（2026-10-15 用户拍板全站列表页）：搜索移到右组首位。
                 2026-12-21 R11：占位词只列真实可搜字段。列表没有独立的「任务」列，taskId 是
                 详情弹窗里可复制的「任务 ID」；写明「任务 ID」后不会再被读成「按任务标题搜」
                 而误判搜索失效（关键词匹配 userName / userEmail / comment / taskId）。 -->
            <MkFilterSearch v-model="keyword" placeholder="搜索学习者 / 评论 / 任务 ID" />
            <!-- 口径（真实/测试）由左侧开关自明，meta 只报「筛选命中 / 本页行数」这一个事实
                 （2026-10-19 用户走查「这个小文案不要」删掉前置的（真实）复读）。
                 2026-10-26 动线收口：只在真筛过（命中 < 已载入）时才出——未筛时它与分页器
                 「共 N 条」同数同源，同屏两个一样的数字。 -->
            <span v-if="filtered.length < rows.length" class="mk-card__meta" title="筛选命中条数 / 已载入条数">命中 {{ filtered.length }} / {{ rows.length }} 条</span>
          </span>
        </div>

        <MobileTableHint v-if="filtered.length" />
        <div v-if="filtered.length" class="mk-table-scroll">
        <!-- 固定列宽（2026-10-22 与教学组三表同判例）：用户/评论两列在 auto 布局下按当页最长
             内容分宽，翻页整表跳动；fixed 后按表头定死，余量按权重摊开。长评论仍由
             fb- 局部 max-width 截断兜底（全文在 title） -->
        <table class="mk-table mk-table--click mk-table--fixed mk-table--nowrap fb-table">
          <thead>
            <tr>
              <th
                scope="col"
                class="mk-th--sortable fb-c-user"
                :aria-sort="fbSortState('user')"
                @click="toggleFbSort('user')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleFbSort('user')">学习者<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                scope="col"
                class="mk-th--right mk-th--sortable fb-c-rating"
                :aria-sort="fbSortState('rating')"
                @click="toggleFbSort('rating')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleFbSort('rating')">评分<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="fb-c-comment">评论</th>
              <th scope="col" class="fb-c-node">节点</th>
              <th scope="col" class="fb-c-strategy">策略</th>
              <th
                scope="col"
                class="mk-th--sortable fb-c-status"
                :aria-sort="fbSortState('status')"
                @click="toggleFbSort('status')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleFbSort('status')">状态<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="fb-c-time">时间</th>
              <th scope="col" class="mk-th--right mk-c-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in paged" :key="r.id" class="fb-row" tabindex="0" @click="openDetail(r)" @keydown.enter="($event.target === $event.currentTarget) && openDetail(r)">
              <td>
                <!-- 学习者/邮箱口径与全站五张学习表一致（2026-12-05 验收）：
                     头像 + 昵称，邮箱只进 title，不再在格内重复一行。 -->
                <MkLearnerCell :name="r.userName" :email="r.userEmail" primary />
              </td>
              <td class="mk-num">
                <span class="fb-rating" :class="{ 'fb-rating--low': r.rating <= 2 }">
                  <span class="mk-dots" :class="{ 'mk-dots--warn': r.rating <= 2 }" role="img" :aria-label="`评分 ${r.rating}/5`">
                    <i v-for="d in 5" :key="d" :class="{ 'is-on': d <= r.rating }"></i>
                  </span>
                  <b class="mono">{{ r.rating }}</b>
                </span>
              </td>
              <td>
                <span v-if="r.comment" class="fb-comment" :title="r.comment">{{ r.comment }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <!-- 节点是内部 agentId、策略是后端枚举：上屏走中文名，原文进 title（2026-11-02 评审：
                   此前 snake_case 原样直出，读一屏要在脑子里做一次英中对照） -->
              <td>
                <span v-if="r.agentId" class="fb-agent" :title="r.agentId">{{ agentText(r.agentId) }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td>
                <span v-if="r.strategy" class="fb-strategy" :title="r.strategy">{{ strategyText(r.strategy) }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td><span class="mk-badge" :class="statusBadge(r.status)">{{ statusLabel(r.status) }}</span></td>
              <td><span class="mk-cell-sub mk-cell-value" :title="fmtAppDateFull(r.createdAtRaw)">{{ r.createdAt }}</span></td>
              <td>
                <div class="mk-actions">
                  <button type="button" class="mk-link" @click.stop="openDetail(r)">{{ r.status === 'resolved' || r.status === 'dismissed' ? '查看' : '处理' }}</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        </div>
        <!-- 加载态：与同单元另三张表同口径（骨架屏，非 spinner 文案）——审核 #170 -->
        <AdminSkeletonTable v-else-if="loading" :cols="8" flat />
        <MkEmptyState
          v-else-if="!loadFailed"
          min
          :title="isFiltered ? '当前筛选无匹配' : '暂无反馈'"
          :description="isFiltered ? '' : undefined"
          :action-text="isFiltered ? '清除筛选' : '刷新'"
          @action="isFiltered ? clearFilters() : load(true)"
        />
        <!-- 客户端分页（统一 mk-pagination 页码器）：筛选后按页切片。
             必须在 .mk-card--fill 卡内（尾部吸底），不能挂卡外（破坏吸底契约）。 -->
        <Pagination
          v-if="filtered.length"
          v-model:page="page"
          v-model:pageSize="pageSize"
          :total="filtered.length"
          :showTotal="true"
        />
      </div>
    </template>

    <!-- 处理面板（R10：详情弹窗拆为 FeedbackDetail.vue；列表页只负责开合与结果回写） -->
    <FeedbackDetail
      ref="detailRef"
      @saved="onDetailSaved"
      @refreshed="onDetailRefreshed"
      @open-session="onOpenSession"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { isLive, intent, openSubPage } from './store'
import { isPageCacheFresh, markPageFetched } from './live'
import { adminFeedbackApi } from '@/api/adminApi'
import { fmtAppDateFull } from './appDate'
import Pagination from './Pagination.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkLearnerCell from '@/components/mk/MkLearnerCell.vue'
import { useTableSort } from './useTableSort'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import AdminSkeletonTable from './SkeletonTable.vue'
import FeedbackDetail from './FeedbackDetail.vue'
import MobileTableHint from './MobileTableHint.vue'
import { detailFieldsOf, hasDetailFields, type FeedbackDetailFieldPatch, type FeedbackRow as Row, type FeedbackStatus } from './feedback/detail'
import { agentText, fmtDateTime, statusBadge, statusLabel, strategyText } from './feedback/text'

/** 嵌入模式：作为运营中心「反馈」tab 渲染（仅去掉外层状态条；宿主承载域计数）。
    count 事件：反馈总数上报（宿主「反馈 N」徽章）。
    includeTest：真实/测试视角由宿主页级开关下发（v-model:include-test），
    列表数据范围与宿主 KPI 同源，不再各用一份本地状态。 */
const props = withDefaults(defineProps<{ embedded?: boolean; includeTest?: boolean }>(), { embedded: false, includeTest: false })
const emit = defineEmits<{ (e: 'count', total: number): void; (e: 'status', status: string): void }>()

type Status = FeedbackStatus

const loading = ref(false)
/** live 拉取失败 → 行内错误态（区别于真正无数据的空态） */
const loadFailed = ref(false)
const rows = ref<Row[]>([])
const pendingCount = ref(0)
const recent30 = ref<number | null>(null)
/** 首次列表成功返回前不向宿主上报计数：initial pendingCount=0 只是 ref 默认值，
 *  若像旧实现那样 immediate emit，运营中心一挂载就会把侧栏已加载好的真实待办数
 *  （如 3）重置成 0/草稿数——实测角标先 3 后消失/变 1 再变回 3 的闪动（R11）。
 *  失败时同样不上报（保留上一次真实值，宿主有自己的失败态）。 */
const countReady = ref(false)

/** 宿主域计数徽章（embedded 才消费）：只报「待处理」——角标位天然被读作待办量，
    此前报总数（含已解决/已忽略），与运营待办的「待处理反馈」不同源。 */
watch([pendingCount, countReady], ([pending, ready]) => {
  if (ready) emit('count', pending)
})
const keyword = ref('')
const statusFilter = ref('')
const lowOnly = ref(false)
/* 真实/测试互斥视角（2026-10-10 拍板方言）：默认真实——后端列表口径同步改为仅真实。
   2026-10-23 起由宿主页级开关下发（见 props），本组件不再保留第二份本地状态；
   切换仍强制重拉（绕过页缓存）。 */
const scopeProp = computed(() => props.includeTest ?? false)
watch(scopeProp, () => {
  void load(true)
})
const detailRef = ref<InstanceType<typeof FeedbackDetail> | null>(null)
/** 打开详情弹窗（弹窗内部负责骨架/详情刷新/保存；保存与刷新结果回写本页列表与待处理计数） */
function openDetail(r: Row) {
  void detailRef.value?.open(r)
}
/** 弹窗后台详情刷新：把最新详情字段回写列表行，关掉弹窗后列表与弹窗仍是同一份数据 */
function onDetailRefreshed(payload: { id: string; fields: FeedbackDetailFieldPatch }) {
  const row = rows.value.find((x) => x.id === payload.id)
  if (row) Object.assign(row, payload.fields, { detailReady: true })
}
/** 弹窗保存状态成功：更新行状态与宿主「待处理」计数（按本次状态迁移增减，不能用筛选后的 rows 重算） */
function onDetailSaved(payload: { id: string; status: Status; prevStatus: Status }) {
  const row = rows.value.find((x) => x.id === payload.id)
  if (row) row.status = payload.status
  if (payload.prevStatus !== payload.status && (payload.prevStatus === 'new' || payload.status === 'new')) {
    pendingCount.value = Math.max(0, pendingCount.value + (payload.status === 'new' ? 1 : -1))
  }
}
/** 弹窗「查看会话」→ 只读会话座舱深链（与教学会话列表同一落点） */
function onOpenSession(sessionId: string) {
  openSubPage('session-real', sessionId)
}

const statusPills = computed(() => {
  const all = rows.value
  return [
    { id: 'new', label: '待处理', count: all.filter((r) => r.status === 'new').length },
    { id: 'triaged', label: '已分流', count: all.filter((r) => r.status === 'triaged').length },
    { id: 'resolved', label: '已解决', count: all.filter((r) => r.status === 'resolved').length },
    { id: 'dismissed', label: '已忽略', count: all.filter((r) => r.status === 'dismissed').length }
  ]
})
/** 卡头「状态」下拉：计数取当前已载入行 */
const statusSelectOptions = computed(() => [
  /* 「全部状态」→「全部」（2026-11-09 走查）：MkPillSelect 触发器把 label（状态）与选中项并排渲染，
     选项再写「全部状态」就是「状态 全部状态」——同一句话说了两遍。 */
  { value: '', label: '全部' },
  ...statusPills.value.map((p) => ({ value: p.id, label: `${p.label}（${p.count}）` }))
])

/** 低分（≤2）条数：供「仅低分」pill 计数 */
const lowCount = computed(() => rows.value.filter((r) => r.rating <= 2).length)
/** 评分维度（2026-10-27 统一）：低分从常驻 chip 迁入下拉，计数只在 option 文案里。 */
const scoreSelect = computed<string>({
  get: () => (lowOnly.value ? 'low' : ''),
  set: (v) => { lowOnly.value = v === 'low' }
})
const scoreSelectOptions = computed(() => [
  /* 与「状态」同一判例：「全部评分」在触发器上读成「评分 全部评分」。 */
  { value: '', label: '全部' },
  { value: 'low', label: `低分 ≤2（${lowCount.value}）` }
])

function mapRow(f: Record<string, unknown>): Row {
  const u = (f.user as Record<string, unknown>) || {}
  return {
    id: String(f.id),
    userName: String(u.name || f.userId || '—'),
    userEmail: String(u.email || ''),
    rating: Number(f.rating || 0),
    comment: String(f.comment || ''),
    agentId: String(f.agentId || ''),
    strategy: String(f.strategy || ''),
    uiType: String(f.uiType || ''),
    taskId: String(f.taskId || ''),
    sessionId: String(f.sessionId || ''),
    status: (f.status as Status) || 'new',
    /* 2026-12-21 R11：时间列统一为绝对时间 YYYY-MM-DD HH:mm（应用时区）——
       timeAgo 同列混「昨天 / 29 天前 / YYYY-MM-DD」无法核对，title 另给精确到秒的完整时刻。 */
    createdAt: fmtDateTime(String(f.createdAt || '')),
    createdAtRaw: String(f.createdAt || ''),
    /* 列表响应带齐详情字段时，弹窗可直接完整渲染（不再等 getDetail 再补字段） */
    ...detailFieldsOf(f),
    detailReady: hasDetailFields(f)
  }
}

/* 客户端排序：数据全量在客户端（全量拉取）→ 排序诚实；默认保持服务端顺序。 */
const {
  toggle: toggleFbSort, sortState: fbSortState, sortRows: sortFbRows,
} = useTableSort<Row>({
  accessors: {
    user: (r) => r.userName,
    rating: (r) => r.rating,
    status: (r) => r.status
  },
  storageKey: 'wf_feedback_sort'
})

const filtered = computed(() => {
  const k = keyword.value.trim().toLowerCase()
  return sortFbRows(rows.value.filter((r) => {
    if (statusFilter.value && r.status !== statusFilter.value) return false
    if (lowOnly.value && r.rating > 2) return false
    if (!k) return true
    return `${r.userName} ${r.userEmail} ${r.comment} ${r.taskId}`.toLowerCase().includes(k)
  }))
})

const isFiltered = computed(() => !!keyword.value.trim() || !!statusFilter.value || lowOnly.value)
function clearFilters() {
  keyword.value = ''
  statusFilter.value = ''
  lowOnly.value = false
}

/* 状态筛选 ↔ URL（?status=）（F5-3 审核）：URL → 筛选由本组件读取（刷新/后退/复制链接
   复原「待处理」预筛）；筛选 → URL 交由宿主统一写（emit('status')，见 OpsHub.onFeedbackStatus）——
   本组件自写会合并尚未落地的旧 route.query.tab，把宿主在途的 ?tab= replace 覆盖掉（实测竞态：
   地址栏最终停在旧页签值 + status=new，内容与地址脱节）。单测可无 router 挂载，访问保持可选 */
const route = useRoute()
const FB_STATUS_VALUES = ['new', 'triaged', 'resolved', 'dismissed'] as const
watch(
  () => route?.query?.status,
  (s) => {
    const v = typeof s === 'string' && (FB_STATUS_VALUES as readonly string[]).includes(s) ? s : ''
    if (v !== statusFilter.value) statusFilter.value = v
  },
  { immediate: true }
)
watch(statusFilter, (v) => emit('status', v))

/* 长列表分批渲染：每批 15 行 */
/* 客户端分页（P2：替代「加载更多」——统一 mk-pagination 页码器）：
   数据全量在客户端（live 拉取），筛选后按页切片；
   筛选/数据变化自动回第 1 页（watch filtered） */
const page = ref(1)
const pageSize = ref(15)
const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})
watch(filtered, () => {
  page.value = 1
})

async function load(force?: boolean) {
  if (loading.value) return
  if (!force && isPageCacheFresh('feedback') && rows.value.length) return
  loading.value = true
  loadFailed.value = false
  try {
    const scope = { includeTest: props.includeTest || undefined, testOnly: props.includeTest || undefined }
    const [listRes, newRes, trendRes] = await Promise.all([
      adminFeedbackApi.list({ limit: 1000, ...scope }),
      adminFeedbackApi.list({ limit: 1, status: 'new', ...scope }).catch(() => null),
      adminFeedbackApi.getTrend(30).catch(() => null)
    ])
    const body = listRes.data?.data ?? listRes.data ?? []
    rows.value = (Array.isArray(body) ? body : body.items || []).map(mapRow)
    pendingCount.value = Number(newRes?.data?.pagination?.total ?? rows.value.filter((r) => r.status === 'new').length)
    const trend = trendRes?.data?.data ?? trendRes?.data
    recent30.value = Array.isArray(trend) ? trend.reduce((s: number, d: Record<string, unknown>) => s + Number(d.count || d.total || 0), 0) : null
    /* 数据真正就位后才允许上报（watch 会在同一 flush 里带着最新 pendingCount 发一次） */
    countReady.value = true
  } catch (e) {
    loadFailed.value = true
  } finally {
    loading.value = false
    markPageFetched('feedback')
  }
}

/** 宿主刷新联动（运营中心宿主「刷新」按钮 → 强制重拉） */
defineExpose({ refresh: () => { void load(true) } })

onMounted(() => {
  /* 深链：运营中心「待处理反馈」→ 预筛待处理（消费后清空，避免菜单直达被残留污染；
     与 GoalConversations 消费 intent.statusFilter==='failed' 同构） */
  if (intent.statusFilter === 'new') {
    statusFilter.value = 'new'
    intent.statusFilter = ''
  }
  void load()
})
</script>

<style scoped>
/* 固定列宽（2026-10-22 与教学组三表同判例）：用户/评论两列在 auto 布局下按当页最长
   内容分宽，翻页整表跳动；fixed 后按表头定死，余量按权重摊开。宽度按 1280 校准，1200 无横滚。 */
.fb-c-user { width: 196px; }
.fb-c-rating { width: 76px; }
.fb-c-comment { width: 220px; }
.fb-c-node { width: 120px; }
/* 策略列显示中文（最长「启发提问 / 直接讲解」4 字），60px 只放得下 2 字 + 省略号 */
.fb-c-strategy { width: 84px; }
.fb-c-status { width: 84px; }
.fb-c-time { width: 80px; }
/* fixed 档列宽即契约：评论格 320px 上限会顶出本列，改成随列收缩 + 省略号 */
.fb-table .fb-comment { max-width: 100%; }

/* 嵌入模式（运营中心宿主 flex 列内）：占满剩余高度，表格区内滚（对齐 oc-embedded 先例） */
.fb-embedded { flex: 1; min-height: 0; overflow: hidden; }
.fb-row { cursor: pointer; }
/* 列表评分：点阵 + 数值必须保持一行。inline-flex 的 gap 让星星与数字留出间距（各星级一致）；
   nowrap 防止窄格把数值折到下一行。R10 走查：1 星曾是「●○○○○1」粘连。
   2026-12-22 R16：gap 4px → 6px（用户「评分数字紧贴圆点」），列表与详情保持同一值；
   弹窗内同一组规则在 feedback/detail.css（子组件 scoped）。 */
.fb-rating {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.fb-rating b { font-size: var(--mk-fs-micro); color: var(--mk-ink); }
.fb-rating--low, .fb-rating--low b { color: var(--mk-red); }
.fb-comment {
  display: inline-block;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
  color: var(--mk-muted);
}
.fb-agent {
  display: inline-block;
  /* fixed 档列宽即上限：160px 上限会顶出 120px 的节点列，改成随列收缩（同 .fb-comment 判例）；
     另补 white-space: nowrap——只有 overflow + text-overflow 时省略号不会出现，只是硬裁 */
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.fb-strategy {
  display: inline-block;
  /* 同上：200px 上限会顶出策略列，省略号改为按单元格宽度收 */
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}

</style>
