<template>
  <div class="mk-page mk-page--fill oh-host">
    <!-- 页头（newui/admin pagehead）：页名 + 页级读数的口径开关与刷新/重试
         （2026-10-04 状态条退役：整块下线，读数各归其位）
         2026-12-05 页头统一：口径开关与刷新钮都已撤除（前者随读数上行、后者走顶栏广播），
         这里不再留空的 #actions 槽——Vue 里空槽仍算「有 slot」，会渲染出一条空的右侧列，
         页头看着右边缺一块。 -->
    <MkPageHead title="运营中心" />

    <!-- 页签切换（2026-12-05 用户验收方案 A）：一级页签直接紧贴页头，四个页签共用同一
         顶边位置。原页级四张待办 KPI 卡撤除——四域平时全是 0，却把页签整体压下去近 90px，
         切到已无读数带的成就页时页签会往上跳；待办数改挂对应页签的轻量角标（为 0 不显示），
         各页签自己的计数汇总放回各自的工具栏。 -->
    <div class="tabs" role="tablist" aria-label="运营中心视图切换" @keydown="onTabKeydown">
      <button type="button" class="tab" role="tab" id="oh-tab-feedback" :ref="(el) => setTabRef(el, 0)" :tabindex="tab === 'feedback' ? 0 : -1" aria-controls="oh-panel-feedback" :aria-selected="tab === 'feedback'" @click="switchTab('feedback')">反馈<span v-if="feedbackBadge > 0" class="tab__count">{{ feedbackBadge }}</span></button>
      <button type="button" class="tab" role="tab" id="oh-tab-achievements" :ref="(el) => setTabRef(el, 1)" :tabindex="tab === 'achievements' ? 0 : -1" aria-controls="oh-panel-achievements" :aria-selected="tab === 'achievements'" @click="switchTab('achievements')">成就</button>
      <button type="button" class="tab" role="tab" id="oh-tab-announce" :ref="(el) => setTabRef(el, 2)" :tabindex="tab === 'announce' ? 0 : -1" aria-controls="oh-panel-announce" :aria-selected="tab === 'announce'" @click="switchTab('announce')">公告<span v-if="announceBadge > 0" class="tab__count">{{ announceBadge }}</span></button>
      <button type="button" class="tab" role="tab" id="oh-tab-inapp" :ref="(el) => setTabRef(el, 3)" :tabindex="tab === 'inapp' ? 0 : -1" aria-controls="oh-panel-inapp" :aria-selected="tab === 'inapp'" @click="switchTab('inapp')">站内通知</button>
      <!-- 2026-12-07 开放专题包：业务内容供给层（专题声明 + 私有资料池 + 验课 + 入口），
           与「系统设置」的纯运维配置解耦，故落在运营中心而非系统设置。 -->
      <button type="button" class="tab" role="tab" id="oh-tab-topic" :ref="(el) => setTabRef(el, 4)" :tabindex="tab === 'topic' ? 0 : -1" aria-controls="oh-panel-topic" :aria-selected="tab === 'topic'" @click="switchTab('topic')">平台方向</button>
      <!-- 2026-11-01 四个系统页签（运维工具/数据导出/会话安全/访问与注册）迁去「系统设置」。
           2026-11-09「运营待办」空壳页签下线；2026-12-05 页级 KPI 读数带整体撤除：
           反馈待办数挂「反馈」角标，草稿公告数挂「公告」角标，零值不占位。 -->
    </div>

    <!-- ===== Tab1: 反馈（Feedback embedded；口径开关已退役，默认全部非虚拟账号） =====
         2026-11-09 默认落点：进入运营中心直接看到反馈表并当场处理，不再隔一层「运营待办」。 -->
    <Feedback v-if="tab === 'feedback'" id="oh-panel-feedback" role="tabpanel" aria-labelledby="oh-tab-feedback" ref="feedbackRef" embedded @status="onFeedbackStatus" @count="onFeedbackCount" />
    <!-- ===== Tab2: 成就（OpsAchievements embedded） ===== -->
    <OpsAchievements v-else-if="tab === 'achievements'" id="oh-panel-achievements" role="tabpanel" aria-labelledby="oh-tab-achievements" ref="achievementsRef" embedded />
    <!-- ===== Tab3: 公告（Announcements embedded） =====
         2026-10-26 用户「重新设计一下，包括站内通知」：宿主不再单起一行工具行放主操作。
         原先页签条与卡片之间夹着一整行、只有一个靠右的「新建公告」，既不在卡里也不在页头，
         读起来像掉出来的一颗钮。主操作归位到子页卡头右组（搜索 → 主操作），
         嵌入/独立两种形态同一处出口。 -->
    <Announcements
      v-else-if="tab === 'announce'"
      id="oh-panel-announce"
      role="tabpanel"
      aria-labelledby="oh-tab-announce"
      ref="announceRef"
      embedded
    />
    <!-- ===== Tab4: 站内通知（Notifications embedded）=====
         与公告 tab 同判例：主操作「发送通知」由子页卡头自己给，宿主不再补工具行。 -->
    <Notifications
      v-else-if="tab === 'inapp'"
      id="oh-panel-inapp"
      role="tabpanel"
      aria-labelledby="oh-tab-inapp"
      ref="notifRef"
      embedded
    />
    <!-- ===== Tab5: 平台方向（TopicPacks embedded）=====
         专题包 = 范围与边界 + 私有资料池 + 验课 + 入口；页面自带顶栏与分区页签（资料池 / 验课 / 范围与入口）。 -->
    <TopicPacks
      v-else-if="tab === 'topic'"
      id="oh-panel-topic"
      role="tabpanel"
      aria-labelledby="oh-tab-topic"
      ref="topicRef"
      embedded
    />

  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { loadLiveData, liveFailures, errMsg, liveRefreshSeq, setLiveOpsPendingCounts } from './live'
import { intent } from './store'
import { adminFeedbackApi, adminLearningContentApi } from '@/api/adminApi'
import { announcementCounts } from './opsShared'
import Feedback from './Feedback.vue'
import OpsAchievements from './OpsAchievements.vue'
import Announcements from './Announcements.vue'
import Notifications from './Notifications.vue'
import TopicPacks from './TopicPacks.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'

/* ===== 宿主：反馈 · 成就 · 公告 · 站内通知 =====
   低频页折入 tab 宿主；?tab= 双向同步，深链/刷新/前进后退可寻址（对齐消息/用户宿主约定）。
   2026-10-16 用户拍板：「系统工具」（ops-center）场景解散并入本页。死信处置卡后来
   归入健康中心（运营中心不再承载），侧栏角标也随之一并归健康中心。
   原三页签整体迁入为 tools/export/security，旧深链 /admin/devtools|export-data|session-security
   在 router 重定向到对应 tab。
   2026-10-27 用户「这个页面转移到运营中心，作为一个 tab 页面」：访问与注册（原独立场景
   access-control）并入为 access 页签，旧深链 /admin/access-control 重定向过来。
   2026-11-09 用户「运营待办是空壳，直接砍掉」：顶部四张读数卡已经讲完待办数，原第一个页签
   只剩一个跳到隔壁「反馈」的按钮。删掉 todo，反馈成为默认落点；四张卡升级为快捷切换入口。 */
const OH_TABS = ['feedback', 'achievements', 'announce', 'inapp', 'topic'] as const

type OhTab = (typeof OH_TABS)[number]
const tab = ref<OhTab>('feedback')
const route = useRoute()
const router = useRouter()

/* 页签角标口径（2026-12-06 全站走查校正注释）：2026-10-27 曾「tab 里面的数字不要了」，
   把四域的计数整体挪进页级读数卡；2026-12-05 方案 A 又把**待办性质**的计数
   （待反馈 / 草稿公告）收回页签角标，因为它们是「这一页有事要做」的入口信号，
   只在读数卡里出现时，用户得先读 KPI 才知道该点哪个页签。
   现行口径：只有存在待办的页签才挂角标（零值不渲染），成就 / 站内通知没有待办概念，
   所以不挂——四签不等长是「有事才亮」，不是漏配。 */
const feedbackRef = ref<{ refresh?: () => void } | null>(null)
const achievementsRef = ref<{ refresh?: () => void } | null>(null)
const announceRef = ref<{ refresh?: () => void; openCreate?: () => void } | null>(null)
const notifRef = ref<{ reload?: () => void; openSend?: () => void } | null>(null)
const topicRef = ref<{ refresh?: () => void } | null>(null)
const refreshing = ref(false)
/* 顶栏刷新广播：与旧页头刷新钮同一入口（当前页签面板 + 待办读数带） */
watch(liveRefreshSeq, () => { void refreshActive() })

async function refreshActive() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    /* 告警条的重试要清掉它展示的失败域：只刷当前页签会让公告等域的 liveFailures 常驻 */
    if (annFailed.value) void loadLiveData()
    if (tab.value === 'feedback') feedbackRef.value?.refresh?.()
    else if (tab.value === 'achievements') achievementsRef.value?.refresh?.()
    else if (tab.value === 'announce') announceRef.value?.refresh?.()
    else if (tab.value === 'inapp') notifRef.value?.reload?.()
    /* 平台方向（TopicPacks）自己 watch(liveRefreshSeq) 重拉：宿主不再经 topicRef 再刷一遍，
       否则同一次顶栏刷新会打两次请求。它独立挂载时也靠自己的 watch，不依赖宿主；
       这里只需保证 tab=topic 时不重复调 topicRef。 */
    /* 页级读数带在每个页签都可见（2026-10-18），所以待办域始终可刷：
       当前页签面板先刷，再补一次读数带——失败态下重试钮必须真的重拉读数带。 */
    await loadWorkbench()
  } finally {
    refreshing.value = false
  }
}

/* URL ↔ tab 双向同步：?tab=feedback|achievements|announce|inapp。
   2026-11-09 退役 todo：老深链 ?tab=todo 由 router 改投 ?tab=feedback（路由级，见 index.ts），
   本层再把任何不认识的 tab 静默回落到 feedback，避免无 router 的单测/嵌入场景落到空壳页签。 */
watch(
  () => route?.query?.tab,
  (t) => {
    const v = typeof t === 'string' && (OH_TABS as readonly string[]).includes(t) ? (t as OhTab) : null
    if (v && v !== tab.value) tab.value = v
    else if (!v && tab.value !== 'feedback') tab.value = 'feedback'
  },
  { immediate: true }
)
/** 切页签 + 写 URL。F5-3 审核：intent 直达必须与点页签同构——URL 才是可刷新/可复制/
    可后退的权威；原先 intent 路径只改 tab.value 不写 URL，地址栏停在旧页签。
    单测可无 router 挂载，故访问保持可选 */
/** 目标页签的 URL query：只保留与该页签有关的预筛键。
    2026-10-26：?status= 原样跨页签带走——从反馈（new）切到公告，公告把它当状态筛选，
    匹配不到任何枚举就渲染「没有匹配的公告」。离开反馈即清掉 status。 */
function queryFor(t: OhTab): Record<string, string | (string | null)[]> {
  const q: Record<string, string | (string | null)[]> = { ...route?.query, tab: t }
  if (t !== 'achievements') delete q.sub
  if (t !== 'feedback') delete q.status
  return q
}
function switchTab(t: OhTab) {
  tab.value = t
  // push：注释承诺「可后退」——从反馈切到公告后，后退应回反馈而不是离开运营中心（2026-10-24）
  if (route && router && route.query.tab !== t) void router.push({ query: queryFor(t) })
}
/** 反馈筛选（?status=）→ URL：由宿主统一写（Feedback 上报筛选值），tab 取本层权威的
    tab.value——子组件自己写会用旧 route.query.tab 覆盖在途的 ?tab= replace（F5-3 竞态）。
    值未变（URL 已是它、tab 也已对齐）时不重复导航。 */
function onFeedbackStatus(v: string) {
  if (!route || !router) return
  const cur = typeof route.query.status === 'string' ? route.query.status : ''
  if (cur === v && route.query.tab === tab.value) return
  const q: Record<string, string | (string | null)[]> = { ...route.query, tab: tab.value }
  if (v) q.status = v
  else delete q.status
  /* 显式带 path（2026-11-09）：无 path 的 replace 以「当前 route」解析——场景切换在途时会写回旧路径 */
  void router.replace({ path: OPS_HUB_PATH, query: q })
}

/* 页签键盘契约（审核 #167）：roving tabindex（仅选中项可 Tab 进入）+ 左右方向键循环切换并移动焦点，
   兑现 role=tablist/role=tab 的 ARIA tabs 语义（判例 HealthCenter.vue:471-490） */
const tabEls = ref<(HTMLButtonElement | null)[]>([])
function setTabRef(el: unknown, i: number) {
  tabEls.value[i] = (el as HTMLButtonElement) || null
}
function onTabKeydown(e: KeyboardEvent) {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End']
  if (!keys.includes(e.key)) return
  const n = OH_TABS.length
  const cur = OH_TABS.indexOf(tab.value)
  const from = cur >= 0 ? cur : 0
  let next = from
  if (e.key === 'ArrowRight') next = (from + 1) % n
  else if (e.key === 'ArrowLeft') next = (from - 1 + n) % n
  else if (e.key === 'Home') next = 0
  else next = n - 1
  e.preventDefault()
  switchTab(OH_TABS[next])
  void nextTick(() => tabEls.value[next]?.focus())
}

/* intent 深链：跨页跳转带 tab（待处理反馈 → feedback / 公告管理 → announce）。
   F5-3：消费时走 switchTab 写 URL——原先只改 tab.value，地址栏停在旧页签，刷新/复制链接
   落回已删除的空壳页签。2026-11-09：老调用方仍可能传 todo，一律归一到默认 feedback。
   （反馈的预筛不在此处：goFeedbackPending 与 tab 同一次 replace 落定，见下——
   两个写入者各写一半会互相覆盖：子组件此刻读到的 route 仍是旧 tab。） */
watch(
  () => intent.tab,
  (t) => {
    const v: OhTab | null = t === 'todo' ? 'feedback'
      : t && (OH_TABS as readonly string[]).includes(t) ? (t as OhTab) : null
    if (v) {
      intent.tab = ''
      switchTab(v)
    }
  },
  { immediate: true }
)
/* intent 快捷动作「新建公告」：本层只负责切到公告 tab；打开新建弹窗与清空 quickAction
   由 Announcements 自己的 watcher 消费（已在 announce tab 时也由其触发，无需重复处理） */
watch(
  () => intent.quickAction,
  (a) => {
    if (a === 'create-announcement' && tab.value !== 'announce') switchTab('announce')
  },
  { immediate: true }
)

/* ===== 运营待办读数：反馈待处理 / 失败路径 ===== */
/* 口径开关已退役（2026-10-21 用户拍板「没有测试，测试只是备注」）：
   反馈与失败路径按全部非虚拟账号计数。
   2026-12-11 走查：死信不属于本页——处置卡在健康中心，侧栏角标也由健康中心承载
   （health.abnormal 的 runtime-outbox-dead 项）。这里不再拉 outbox 死信，
   避免运营中心角标出现一个点进来找不到对应的「1」。 */
const wbPendingFeedback = ref(0)
const wbFailedPaths = ref(0)
const wbLoading = ref(false)

/**
 * 反馈组件上报待处理数（2026-11-29 运营走查）：此前 Feedback 已经 emit('count')，宿主没接——
 * 处理完一条反馈后，顶部「未处理反馈」和侧栏运营中心角标仍停在旧值，必须手动刷新才归零。
 * 这里把子组件的实时值接到同一份计数上（loadWorkbench 首次仍以后端 status=new 为准）。
 */
function onFeedbackCount(total: number) {
  const n = Number(total)
  if (!Number.isFinite(n) || n < 0) return
  wbPendingFeedback.value = n
  setLiveOpsPendingCounts({ feedback: n })
}
/**
 * 两个待办域各自的加载失败原因（键存在 = 该域失败）。
 * 失败必须显式暴露：原先 .catch 一律把计数写成 0，后端故障时本页会伪装成
 * 「全部已清零」——这是驾驶舱最不可接受的一种假信号（审计 §附 A #2）。
 */
const wbErrors = ref<Record<string, string>>({})

async function loadWorkbench() {
  if (wbLoading.value) return
  wbLoading.value = true
  const errors: Record<string, string> = {}
  const [feedbackR, statsR] = await Promise.allSettled([
    // 待处理反馈：后端 status=new 计数（与 Feedback 页口径一致）
    adminFeedbackApi.list({ limit: 1, status: 'new' }),
    // 失败路径：学习内容 stats（与内容管理页口径一致）
    adminLearningContentApi.getStats(),
  ])

  if (feedbackR.status === 'fulfilled') {
    /* D7：后端信封为 { success, data: [...], pagination: { total } }——pagination 与 data 平级，
       而非 data.pagination。原 `data?.data?.pagination` 恒 undefined → 真实 10 条待处理显示成 0。
       对齐 Feedback.vue:388 的 `res.data?.pagination?.total`。 */
    const body = feedbackR.value.data ?? {}
    wbPendingFeedback.value = Number(body.pagination?.total ?? 0)
    setLiveOpsPendingCounts({ feedback: wbPendingFeedback.value })
  } else {
    errors.feedback = errMsg(feedbackR.reason)
  }

  if (statsR.status === 'fulfilled') {
    const s = (statsR.value.data?.data ?? statsR.value.data) as { byStatus?: { failed?: number } } | null
    wbFailedPaths.value = s?.byStatus?.failed ?? 0
    setLiveOpsPendingCounts({ paths: wbFailedPaths.value })
  } else {
    errors.paths = errMsg(statsR.reason)
  }

  wbErrors.value = errors
  wbLoading.value = false
}

/** 公告域失败标志来自 live 层：公告由 live 层加载而非本页 loadWorkbench，
    失败时草稿公告角标同样不可信，宁可不显示也不报假 0。 */
const annFailed = computed(() => !!liveFailures.value.announcements)
/* 公告三态计数（live 层共享，与侧栏徽章同源） */
const ann = announcementCounts

/* 页签角标（2026-12-05 方案 A）：待办数从页级 KPI 卡挪到对应页签标题右侧，
   为 0 不渲染；取数失败时同样不渲染，避免把「取不到」伪装成「已清零」。 */
const feedbackBadge = computed(() => (wbErrors.value.feedback ? 0 : wbPendingFeedback.value))
const announceBadge = computed(() => (annFailed.value ? 0 : ann.value.draft))

/* 状态面板：路径四态 + 公告三态（比例条 + 行式计数）——2026-10-26 撤除。
   页级读数带与四张 KPI 卡已于 2026-12-05 整体下线，计数改由页签角标与各页签工具栏承载。 */

/* 默认进入即拉取待办聚合（公告计数由 live 层加载）。 */
onMounted(() => {
  void loadWorkbench()
})

/** 本场景的规范路径（侧栏 id → URL 的唯一映射，见 AdminConsole 的 `scene → /admin/${s}`） */
const OPS_HUB_PATH = '/admin/ops-hub'

/* 默认落「反馈」页签，但**不预置筛选**（2026-12-05 走查）。
   此前裸进入会把 ?status=new 一并写进 URL（「进来直接看未处理那几条」）。实测两个后果：
   ① 一进页面左上角就是蓝激活的「状态 待处理」胶囊——用户没点过任何筛选，却像被替自己做了决定；
   ② 待处理为 0 时落到的不是「暂无反馈」，而是「当前筛选无匹配 + 清除筛选」的异常态，
      看上去像页面坏了。列表默认给全量（后端顺序=最新在前），要看未处理由用户自己点那一项。
   已有 ?tab / ?status 的深链不打扰（尊重调用方意图）。
   2026-11-09 走查修复（地址栏停在上一页）：原实现在 onMounted 里写，而场景切换是 AdminConsole 的
   scene watch 异步 push——挂载时 route 往往还停在上一页，**不带 path 的 replace 会以旧 path 解析**
   并把在途 push 顶掉，实测「总览 → 运营中心」地址栏留在 /admin/overview（刷新/分享/后退全落错页）。
   改为等路径真正落到本场景再写：此时 route 已是权威，且显式带上 path，不再有竞态窗口。 */
watch(
  () => route?.path,
  (p) => {
    if (!router || p !== OPS_HUB_PATH) return
    if (route?.query.tab || route?.query.status) return
    void router.replace({ path: OPS_HUB_PATH, query: { ...route.query, tab: 'feedback' } })
  },
  { immediate: true }
)
</script>

<style scoped>
/* ================= 宿主布局（嵌入子页占满剩余高度） ================= */
/* 视图切换（原型 .tabs 下划线页签）：样式 2026-10-05 CM1 收敛到全局 .tabs/.tab
   （含 __count 角标，mk-primitives.css），本页不再私持拷贝。 */
/* 子组件根节点（.mk-page--fill + 父级 scope 属性）：占满剩余高度。
   2026-11-09 原「运营待办」页签的 .oh-body 内滚容器与行动队列样式一并撤除——
   空壳页签下线后本页只剩嵌入子页，滚动由子页自己管。 */
.oh-host > .mk-page--fill { flex: 1 1 auto; min-height: 0; }
/* 2026-12-18 B-DESKTOP-02：空态页签（公告 / 平台方向；站内通知窄卡不受影响）的 .mk-empty--min
   原先在 ~650px 高 fill 卡里 place-content:center，工具条下留 250–300px 空白带。
   宽屏改为顶部对齐 + 紧凑上内距；有数据的页签不渲染空态，不受影响。 */
@media (min-width: 901px) {
  .oh-host :deep(.mk-card--fill > .mk-empty--min) {
    flex: 0 0 auto;
    place-content: start center;
    padding-top: 28px;
  }
}
/* 公告 / 站内通知页签此前各有一行 .oh-tabbar 只放主操作（2026-10-26 撤除：
   整行一颗钮夹在页签条与卡片之间，既不属于页头也不属于卡；主操作已归位到子页卡头右组）。 */
/* 页签栏与页头之间不再有读数带，四个 Tab 的顶边保持同一位置（2026-12-05 方案 A）；
   待办数走全局 .tab__count 角标，零值不渲染。 */
</style>
