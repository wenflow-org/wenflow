<template>
  <section class="ac">
    <!-- 启动失败（非 401；401 由路由守卫与拦截器导向登录页） -->
    <!-- 2026-11-04 用户「这个页面重新设计，诊断信息很奇怪的位置」：
         原先是一张居中排版的小卡，三个按钮横排，诊断信息作为一枚裸 <details> 挂在按钮下面——
         收起来只剩一个 ▸ 三角 + 一行灰字，展开后又把整块内容顶歪。现在按「错误页」该有的层级排：
         图标 + 标题 + 一句人话说明 + 两个动作（重试 / 退出登录），诊断信息收进卡内独立的
         带分隔线的区块（标题行右侧是复制），长文本限高滚动。
         2026-11-11 用户「优化错误面板 UI」：整页盖住控制台时先给品牌锚点；图标装进 tint 方块、
         标题与说明并排成一块；诊断信息默认折叠成一行「诊断信息」，不再让开发信息占据首屏。 -->
    <div v-if="bootError" class="ac-error">
      <div class="ac-error__card" role="alert" aria-labelledby="ac-error-title">
        <div class="ac-error__brand">
          <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="问流 WenFlow" />
          <span>管理控制台</span>
        </div>
        <div class="ac-error__head">
          <span class="ac-error__iconwrap" :class="{ 'ac-error__iconwrap--auth': bootErrorIsAuth }" aria-hidden="true">
            <TriangleAlert :size="22" :stroke-width="1.9" />
          </span>
          <div class="ac-error__headtext">
            <h1 id="ac-error-title" class="ac-error__title">{{ bootErrorTitle }}</h1>
            <p class="ac-error__lead">{{ bootErrorLead }}</p>
          </div>
        </div>
        <div class="ac-error__actions">
          <!-- 登录态问题重试修不了（会话已吊销不会自愈），只留「重新登录」一条出口；
               服务故障才给重试 + 退出登录两条路 -->
          <button v-if="!bootErrorIsAuth && !bootErrorIsPermission" type="button" class="mk-btn mk-btn--primary" @click="boot">重试</button>
          <button type="button" class="mk-btn" :class="{ 'mk-btn--primary': bootErrorIsAuth || bootErrorIsPermission }" @click="logoutFromError">
            {{ bootErrorIsAuth ? '重新登录' : bootErrorIsPermission ? '切换账号' : '退出登录' }}
          </button>
        </div>
        <div class="ac-error__diag">
          <div class="ac-error__diagrow">
            <button
              type="button"
              class="ac-error__diagtoggle"
              :aria-expanded="showDiagnostics"
              aria-controls="ac-error-diag"
              @click="showDiagnostics = !showDiagnostics"
            >
              <ChevronDown class="ac-error__chev" :class="{ 'ac-error__chev--open': showDiagnostics }" :size="14" :stroke-width="2" aria-hidden="true" />
              诊断信息
            </button>
            <button v-if="showDiagnostics" type="button" class="mk-link" @click="copyDiagnostics">复制</button>
          </div>
          <code v-if="showDiagnostics" id="ac-error-diag" class="ac-error__diag-code" tabindex="0">{{ bootError }}</code>
        </div>
      </div>
    </div>

    <!-- 面包屑回总览/上级由 crumb-click 承担；帮助按钮跳运营术语表整页（2026-10-10 抽屉退役） -->
    <!-- 启动失败时错误卡整页盖住控制台：inert 让底下的壳层与页面退出 Tab 序与读屏树，
         否则键盘用户会从错误卡的动作继续 Tab 进看不见的侧栏。 -->
    <Shell
      ref="shellRef"
      :current="sceneId"
      :crumb="crumbLabel"
      :crumb-title="crumbTitle"
      :crumb-clickable="!!subPage || sceneId === 'glossary'"
      :back-label="sceneId === 'glossary' ? '返回上一页' : undefined"
      :inert="bootError ? '' : undefined"
      release
      @navigate="navigate"
      @glossary="navigate('glossary')"
      @crumb-click="crumbBack"
    >
      <!-- 骨架补 .mk-page 容器（2026-10-06 审核）：骨架卡本身无 margin/padding，
           直接贴在内容区左上角；正式页面走 .mk-page 的 20/20 留白 —— 从加载态切到
           正式页面的瞬间整页内容会右移/下移 20px。包一层同款容器即对齐同一条竖线。 -->
      <div v-if="booting" class="mk-page">
        <AdminSkeletonTable :rows="7" :cols="6" />
      </div>
      <!-- 场景由路由表决定（router-view 渲染场景出口，详情是场景下的子路由）；详情已路径化，
           不再由壳层按 ?view=&id= 替换组件。:key=详情 id+includeTest（回归 R3）：两个实体
           深链间前进/后退时强制重建组件，否则同类型组件复用实例，旧实体的异步写入会串到
           新 id 的页面上；同 id 深链带/不带 includeTest 是两次不同取数（LearnerDetail 挂载时
           读 subPage.includeTest），仅 key=id 时 includeTest 变化不会重建组件。 -->
      <router-view v-else v-slot="{ Component }">
        <component :is="Component" :key="pageKey" />
      </router-view>
    </Shell>
  </section>
</template>

<script setup lang="ts">
/**
 * WenFlow Admin 壳层（Phase 3.1.2）
 *
 * 原 AdminConsole.vue 承担两件事：管理端外壳（侧栏/顶栏/内容滚动）+ 组件内 scene 状态。
 * 现在 scene 由 Vue Router 子路由决定（见 router/adminRoutes.ts），本组件只保留壳层职责：
 * - Shell（侧栏/顶栏/回到顶部）与内容容器；
 * - 一级页面与二级详情都由 <router-view /> 渲染（详情是场景下的子路由）；
 * - 启动取数 / 启动失败错误页 / 列表滚动记忆 / Esc 退出详情。
 *
 * 已删除：route.params.page → scene、scene → URL 两个互锁 watch（scene 状态不再存在）；
 * 以及 subPage → URL 的 query 同步（openSubPage / closeSubPage 现在直接构造路径）。
 * intent.scene 仍是页面之间「程序化跳转」的旧通道（部分组件只在单测里没有 router 上下文），
 * 这里保留「intent → 路由」的单向命令；反向只做 route → intent 归一，不形成回环。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { TriangleAlert, ChevronDown } from 'lucide-vue-next'
import Shell from './Shell.vue'
import AdminSkeletonTable from './SkeletonTable.vue'
import { intent, intentQueryParams, subPage, closeSubPage, liveSpans, bindSubPageRouter } from './store'
import { ADMIN_SCENES } from './manifest'
import { LIST_SCROLL_MEMORY, listScrollKeyOf, SCENE_COMPONENTS } from './admin-shell/scenes'
import { useSubPageRouteSync } from './admin-shell/useSubPageRouteSync'
import { loadLiveData, liveFailures } from './live'
import { clearAdminSession } from '@/api/adminApi'
import { useEscape } from './useEscape'
import { isAdminAuthError, isAdminNetworkRestricted, isAdminPermissionError } from './adminSessionError'
import { useIsDark } from '@/composables/useIsDark'
import { toast } from '@/utils/toast'
import { localStorageSafe, STORAGE_KEYS } from '@/utils/storage'
import '@/styles/mk-primitives.css'

const route = useRoute()
const router = useRouter()

/* openSubPage / closeSubPage 需要当前 router 来构造并推动路径。
   壳层挂载时注入、卸载时清掉——route 仍是唯一真相源，这里只保存导航句柄。 */
bindSubPageRouter(router)
onUnmounted(() => bindSubPageRouter(null))

/** 当前场景 id：唯一真相源 = 匹配到的子路由 meta（路径段与 id 一致） */
const sceneId = computed(() => String(route.meta.sceneId || ''))
const sceneIdSet = new Set(Object.keys(SCENE_COMPONENTS))

/* 整页详情也走全站统一的 Esc 关浮层通道：LIFO 栈保证盖在详情上的
   抽屉/弹层先关，再按一次 Esc 才退出详情（与面包屑返回/浏览器后退同一出口语义）。
   详情页不是模态：焦点在输入框/下拉里时，Esc 只退出该控件（blur），不能连带退掉整页——
   否则在详情页的搜索框里按 Esc 会直接回到列表，用户以为筛掉了内容。 */
useEscape(() => !!subPage.value, () => {
  const active = document.activeElement as HTMLElement | null
  const tag = active?.tagName
  if (active && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable)) {
    active.blur()
    return
  }
  closeSubPage()
})

const booting = ref(true)
const bootError = ref('')
/** 诊断信息默认折叠：首屏只留「出了什么事 + 怎么办」，开发信息要展开才出现 */
const showDiagnostics = ref(false)
const isDark = useIsDark()
/* 失败原因分两类：会话失效（401/403、会话吊销或过期）与数据服务不可用。
   前者重试没用、重新登录才有用，所以标题、文案与按钮都要跟着换（2026-11-04 实机踩到；
   2026-11-11 用户截图：诊断写「会话已吊销或过期」，正文却报成服务故障——判定收到
   adminSessionError 单源，文案按类分写）。 */
const bootErrorIsNetwork = computed(() => isAdminNetworkRestricted(bootError.value))
const bootErrorIsPermission = computed(() => isAdminPermissionError(bootError.value) && !bootErrorIsNetwork.value)
const bootErrorIsAuth = computed(() => !bootErrorIsNetwork.value && !bootErrorIsPermission.value && isAdminAuthError(bootError.value))
const bootErrorTitle = computed(() => (
  bootErrorIsNetwork.value ? '当前网络无法访问管理后台'
    : bootErrorIsPermission.value ? '当前账号无权访问'
      : bootErrorIsAuth.value ? '登录状态已过期'
        : '控制台暂时无法打开'
))
const bootErrorLead = computed(() => (
  bootErrorIsNetwork.value
    ? '管理后台仅允许本机或局域网访问，请更换网络或调整访问策略后重试。'
    : bootErrorIsPermission.value
      ? '当前账号未获得管理后台权限，请切换管理员账号。'
      : bootErrorIsAuth.value
        ? '请重新登录后继续。'
        : '数据服务未响应，请检查后端运行状态后重试。仍无法恢复时，请查看下方诊断信息。'
))

// 详情组件 key（回归 R3）：id + includeTest 二元化，includeTest 深链变化也强制重建详情组件。
// 详情已路径化：key 直接读路由（route.params.id），不再等 subPage 归一后才有值。
const pageKey = computed(() => {
  const view = route.meta.subPageView
  if (!view) return undefined
  return `${sceneId.value}:${String(view)}:${String(route.params.id || '')}:${String(route.query.includeTest || '')}`
})

/* 面包屑：二级页优先显示中文名/短标识（label），未设置时回退 ID 截断；title 始终给全 ID。
   2026-10-24：from 支持 parent 链（二级 → 三级 → 四级），逐层拼出完整路径；
   超过 3 段时保留最近 3 段并用「…」占位，避免顶栏被长链撑爆。 */
const CRUMB_MAX_DEPTH = 3
/* 不截断实体名：teaching-turn 这类 13 字符标识按「前 8 + … + 后 4」反而更长，
   顶栏右侧留白足够，交给 CSS ellipsis 处理（2026-10-30 外部评审）。 */
function crumbPart(label?: string, id?: string): string {
  return label || id || ''
}
/** 面包屑链去重：同一实体名在历史链里出现两次时只保留最近一次。
 *  2026-12-10 实测：画像 → 会话的一条链是「目标名 / 学习者 / 目标名」——
 *  from.parent 记下了更早的同名页，顶栏于是把当前页名印了两遍。 */
function dedupeCrumbChain(parts: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i]
    if (!part || seen.has(part)) continue
    seen.add(part)
    out.unshift(part)
  }
  return out
}

/** 从当前 subPage 往上取完整链路（最外层在前） */
function crumbChain(): string[] {
  const sp = subPage.value
  if (!sp) return []
  const chain: string[] = [crumbPart(sp.label, sp.id)]
  let from = sp.from
  while (from) {
    chain.unshift(crumbPart(from.label, from.id))
    from = from.parent
  }
  /* 同一名称重复出现（历史链绕回当前页）只留最近一次 */
  const deduped = dedupeCrumbChain(chain)
  chain.splice(0, chain.length, ...deduped)
  /* 2026-11-09 走查（面包屑与左侧菜单对不上）：链根若不是当前栏目，就把当前栏目接到最前。
     典型是「会话监控」——它是一个下钻页，左侧菜单里根本没有这一栏，于是顶栏副行写着
     「会话监控」而菜单高亮「目标对话」，读者不知道自己在哪一节。顶栏副行读的就是链首，
     补上栏目后两处一致；返回目标仍是链尾那条真实来源页（from 没动）。
     链已经到 CRUMB_MAX_DEPTH 时不补——否则三级链会被挤成「… / x / y」，把有用的层级挤掉。 */
  const sectionLabel = ADMIN_SCENES.find((s) => s.id === sceneId.value)?.label
  if (sectionLabel && chain[0] !== sectionLabel && chain.length < CRUMB_MAX_DEPTH) {
    chain.unshift(sectionLabel)
  }
  return chain
}
const crumbLabel = computed(() => {
  const chain = crumbChain()
  if (!chain.length) return ''
  if (chain.length > CRUMB_MAX_DEPTH) {
    return ['…', ...chain.slice(chain.length - CRUMB_MAX_DEPTH)].join(' / ')
  }
  return chain.join(' / ')
})
const crumbTitle = computed(() => {
  const sp = subPage.value
  if (!sp) return ''
  // label 回填后 tooltip 也应显示中文名（除名，避免裸 UUID）；深链瞬间 label 未到，回退 id
  const chain: string[] = [sp.label || sp.id]
  let from = sp.from
  while (from) {
    chain.unshift(from.label || from.id)
    from = from.parent
  }
  return dedupeCrumbChain(chain).join(' / ')
})

/* —— 详情路由 → subPage ——
   详情已路径化：route.meta.subPageView + route.params.id 是唯一来源。
   顺序有意保持：先 route→subPage（深链恢复），再注册列表滚动记忆。
   打开详情的那一帧 DOM 还是列表页，滚动记忆必须抢在路由切换完成前读到位置。 */
useSubPageRouteSync()

/* —— 列表滚动位置：打开二级页时记下当前列表位置；关闭后等异步页面挂载再回填 ——
   监听 subPage 用 pre flush：打开的那一帧 DOM 还是列表页，能读到离开前的 scrollTop；
   回填推迟到 nextTick，此时详情已卸载、列表（或它的骨架）已挂载。 */
const shellRef = ref<{ $el?: Element } | null>(null)
function currentListPage(): HTMLElement | null {
  const root = shellRef.value?.$el
  if (!(root instanceof HTMLElement)) return null
  return root.querySelector<HTMLElement>('.mshell__content > .mk-page')
}
function restoreListScroll(key: string) {
  const saved = LIST_SCROLL_MEMORY.get(key)
  if (!saved) return
  LIST_SCROLL_MEMORY.delete(key)
  if (saved.page <= 0 && saved.table <= 0) return
  /* 返回的列表是异步 chunk：骨架没有内容高度时写 scrollTop 会被钳回 0。
     逐帧重试到写入生效（10s 上限，同 router 的 applyDockScrollTop；CI 覆盖率插桩下
     列表 chunk 挂载可能 >1.5s，时限太短会永远等不到可写节点）。 */
  const targetScene = sceneId.value
  const deadline = Date.now() + 10000
  const attempt = () => {
    /* 等待期间用户又切走/进了别的二级页：不能把旧位置写到新页面上 */
    if (sceneId.value !== targetScene || subPage.value) return
    const page = currentListPage()
    if (!page || !page.isConnected || Date.now() > deadline) return
    if (saved.page > 0) page.scrollTop = saved.page
    const table = page.querySelector<HTMLElement>('.mk-table-scroll')
    if (table && saved.table > 0) table.scrollTop = saved.table
    const pageSettled = saved.page <= 0 || page.scrollTop > 0
    const tableSettled = saved.table <= 0 || (!!table && table.scrollTop > 0)
    if (!pageSettled || !tableSettled) requestAnimationFrame(attempt)
  }
  void nextTick(() => requestAnimationFrame(attempt))
}

/* 列表 key 只在「URL 已退回列表形」时才算数：关闭详情的那一刻路由可能还停在详情子路径
   （以及详情自己的落点页签），拿它拼 key 会把列表自己的 ?tab= 一起误伤。
   所以关闭时先记下打开时那份列表 key，等路由收干净再比对——相等才恢复。 */
let activeListKey: string | null = null
let pendingListRestoreKey: string | null = null
function maybeRestoreListScroll() {
  const key = pendingListRestoreKey
  if (!key || subPage.value) return
  // 仍停在详情子路由：等路由真正回到场景根路径
  if (route.meta.subPageView) return
  pendingListRestoreKey = null
  if (key !== listScrollKeyOf(sceneId.value, route.query as Record<string, unknown>)) return
  restoreListScroll(key)
}
watch(
  subPage,
  (next, prev) => {
    // 详情 ↔ 详情（parent 链）不涉及列表，不做记忆
    if (!!next === !!prev) return
    if (next) {
      const page = currentListPage()
      const pageTop = page?.scrollTop ?? 0
      const tableTop = page?.querySelector<HTMLElement>('.mk-table-scroll')?.scrollTop ?? 0
      activeListKey = (pageTop > 0 || tableTop > 0)
        ? listScrollKeyOf(sceneId.value, route.query as Record<string, unknown>)
        : null
      if (activeListKey) LIST_SCROLL_MEMORY.set(activeListKey, { page: pageTop, table: tableTop })
      return
    }
    pendingListRestoreKey = activeListKey
    activeListKey = null
    maybeRestoreListScroll()
  },
  { flush: 'pre' }
)
/* 关闭详情已由 closeSubPage 直接 replace 到场景根路径；等它落地再恢复列表位置 */
watch(() => route.fullPath, () => maybeRestoreListScroll())

/* —— route → intent 归一（URL 为唯一权威）——
   页面组件仍会把 intent.scene 当「请跳到这里」的旧通道（部分调用点没有 router 上下文）。
   路由变化后同步 intent.scene，避免残留的跨页意图在下次导航时反向覆盖当前 URL（QA ISSUE-001）。 */
watch(sceneId, (id) => {
  if (id && intent.scene !== id) intent.scene = id
}, { immediate: true })

/* —— intent → route：单向命令，不是 scene 状态同步 ——
   只有目标与当前路由不同且确实是注册场景时才导航；否则忽略（URL 始终是真相源）。 */
watch(
  () => intent.scene,
  (id) => {
    if (!id || id === sceneId.value || !sceneIdSet.has(id)) return
    const query = intentQueryParams(id)
    if (Object.keys(query).length) void router.push({ path: `/admin/${id}`, query })
    else void router.push(`/admin/${id}`)
  }
)

function navigate(id: string, query?: Record<string, string>) {
  // 相同 scene 再点击：详情页必须回到场景根（列表）——URL 是唯一权威，
  // 只清 subPage 不导航会让 URL/详情页留在 :id，而面包屑/状态已按列表渲染。
  if (id === sceneId.value) {
    if (route.meta.subPageView) {
      void router.push({ path: `/admin/${id}`, query: query || {} })
      return
    }
    subPage.value = null
    /* 带预筛的同页点击（如已在执行日志再点角标）：直接 push 到该筛选，
       否则「点了没反应」。 */
    if (query) void router.push({ path: `/admin/${id}`, query })
    return
  }
  /* 跨场景：排查动线（intent 筛选）随跳转进 URL，可刷新/分享/前进后退还原；
     只带 intent 参数与本次点击的预筛，不透传当前页 query（避免详情参数漏进目标页）。 */
  const nextQuery = { ...intentQueryParams(id), ...(query || {}) }
  if (Object.keys(nextQuery).length) void router.push({ path: `/admin/${id}`, query: nextQuery })
  else void router.push(`/admin/${id}`)
}

/** 面包屑返回（2026-12-12 走查）：子页回上级列表；术语表是帮助页、没有「上一级」，
    按浏览器历史回退——从执行日志等深页点进术语表，原来的筛选与位置能原样回去。
    直接打开/刷新在术语表（history.state.back 为空或不在管理端）时回总览，不留死路。 */
function crumbBack() {
  if (subPage.value) { closeSubPage(); return }
  const back = window.history.state?.back
  if (typeof back === 'string' && back.startsWith('/admin') && !back.startsWith('/admin/glossary')) {
    router.back()
    return
  }
  navigate('overview')
}

/* 多标签页已删除（2026-09-19）：实测切标签不保状态（无 keep-alive，滚动/筛选被重置）、切走丢 URL 查询，
   却常驻 36px 并复制侧栏导航。子页/子标签现已全部 URL 直达，导航统一为「侧栏 + 面包屑 + 深链」。 */
try {
  localStorageSafe.removeItem(STORAGE_KEYS.WF_ADMIN_TABS)
  localStorageSafe.removeItem(STORAGE_KEYS.WF_ADMIN_PINNED_TABS)
} catch { /* 隐私模式忽略 */ }

async function boot() {
  // 非总览页直接挂载自身，不再被总览/日志门闩阻塞整页首屏；总览与侧栏徽章在后台并发水合。
  const blockOnBoot = sceneId.value === 'overview' && !subPage.value
  booting.value = blockOnBoot
  bootError.value = ''
  showDiagnostics.value = false
  await loadLiveData()
  booting.value = false
  if (blockOnBoot && liveFailures.value.spans && !(liveSpans.value && liveSpans.value.length)) {
    bootError.value = liveFailures.value.spans
  }
}

/** 复制诊断信息（bootError 原文，含后端 message）。
    此前 catch 里只有注释（静默失败），而文案明确要求用户「复制下方诊断信息发给研发」，
    用户会以为已复制（2026-10-06 审核）。成功/失败都给 toast 反馈。 */
async function copyDiagnostics() {
  try {
    await navigator.clipboard.writeText(`控制台数据加载失败：${bootError.value}`);
    toast.success('诊断信息已复制');
  } catch {
    toast.error('复制失败，请手动选中诊断信息');
  }
}

/** 错误卡「退出登录」：清会话后回登录页（长故障时不至于死路） */
function logoutFromError() {
  clearAdminSession();
  void router.push('/admin/login');
}

/* 字段流转首访冷加载优化（2026-12-04 走查）：该页按需 chunk 较大，开发态首编译
   叠加首轮取数可到 9–10 秒。管理台首屏数据落定后空闲预取 chunk，侧栏首次点击
   不再等编译/下载；页面数据仍由 Orchestrator 自己拉，不缓存业务读数。 */
function prefetchOrchestrator() {
  void import('./Orchestrator.vue')
}
function scheduleOrchestratorPrefetch() {
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(prefetchOrchestrator, { timeout: 3000 })
  } else {
    window.setTimeout(prefetchOrchestrator, 1500)
  }
}

onMounted(() => {
  // 首屏数据落定后再空闲预取字段流转 chunk，避免与 boot 取数抢首屏带宽/主线程。
  void boot().finally(scheduleOrchestratorPrefetch);
})
</script>

<style scoped>
.ac {
  --ink: var(--mk-ink);
  min-height: 100vh;
  background: var(--mk-bg, #f7f8fa);
  font-family: var(--mk-sans);
}
.ac :deep(.mshell) {
  min-height: 100vh;
}

.ac-error {
  position: fixed;
  inset: 0;
  /* 全屏兜底层：用 critical 档（500），此前 400 字面量与 toast 同档会互相抢占（2026-09-26 对齐） */
  z-index: var(--mk-z-critical, 500);
  /* 顶部轻微提亮：卡片浮在页面上，而不是贴在一块纯灰底上 */
  background: radial-gradient(120% 90% at 50% 0%, var(--mk-surface-3), var(--mk-bg, #f7f8fa) 62%);
  display: grid;
  place-items: center;
  padding: 24px;
}
/* 左对齐的单列卡：标题与说明读起来是一段话，而不是三行居中的标签 */
.ac-error__card {
  display: grid;
  gap: 18px;
  width: min(560px, 100%);
  padding: 26px 30px 22px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface);
  box-shadow: var(--mk-shadow-modal);
  /* 错误页出现时不弹跳，只做一次轻微的落位 */
  animation: ac-error-in 0.22s ease-out;
}
@keyframes ac-error-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .ac-error__card { animation: none; }
}
/* 品牌锚点：这一页盖住整个控制台，先说明「这是哪」，再谈出了什么事 */
.ac-error__brand {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding-bottom: 14px;
  border-bottom: 1px solid var(--mk-line);
}
.ac-error__brand img { display: block; height: 22px; width: auto; }
.ac-error__brand span {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  letter-spacing: 0.08em;
}
.ac-error__head { display: flex; align-items: flex-start; gap: var(--wf-space-3); min-width: 0; }
.ac-error__iconwrap {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: var(--wf-radius-md);
  background: var(--mk-red-bg);
  color: var(--mk-red);
}
/* 会话过期不是系统故障：降成琥珀，避免把「重新登录即可」读成事故 */
.ac-error__iconwrap--auth { background: var(--mk-amber-bg); color: var(--mk-amber); }
.ac-error__headtext { display: grid; gap: var(--wf-space-1); min-width: 0; }
.ac-error__title {
  margin: 0;
  font-size: var(--mk-fs-20);
  line-height: 1.35;
  font-weight: 700;
  color: var(--mk-ink);
}
.ac-error__lead {
  margin: 0;
  max-width: 46em;
  font-size: var(--mk-fs-body);
  line-height: 1.65;
  color: var(--mk-muted);
}
.ac-error__actions { display: flex; gap: var(--wf-space-2); flex-wrap: wrap; }
/* 诊断信息：卡内独立区块，与动作之间一条发丝线隔开；默认折叠成一行，点开才占高 */
.ac-error__diag {
  display: grid;
  gap: var(--wf-space-2);
  margin-top: 2px;
  padding-top: 14px;
  border-top: 1px solid var(--mk-line);
}
.ac-error__diagrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
}
.ac-error__diagtoggle {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  /* 桌面命中区：16px 诊断文本补 4px 透明内衬到 24px，负外边距抵消，行高不变 */
  padding: 4px 0;
  margin-block: -4px;
  border: 0;
  background: none;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.ac-error__diagtoggle:hover { color: var(--mk-ink); }
.ac-error__chev { transition: transform 0.16s ease; }
.ac-error__chev--open { transform: rotate(180deg); }
.ac-error__diag-code {
  display: block;
  max-height: 96px;
  overflow: auto;
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-3);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  word-break: break-all;
  white-space: pre-wrap;
}
@media (max-width: 640px) {
  .ac-error { padding: 16px; }
  .ac-error__card { gap: var(--wf-space-3); padding: 20px 18px 16px; }
  .ac-error__iconwrap { width: 36px; height: 36px; }
}

/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15） ========== */
@media (min-width: 2000px) {
  .ac-error__card { gap: var(--wf-space-5); padding: 32px 36px 26px; }
  .ac-error__title { font-size: var(--mk-fs-20); }
}
@media (min-width: 2800px) {
  .ac-error__card { gap: 22px; padding: 38px 42px 30px; }
  .ac-error__title { font-size: var(--mk-fs-20); }
}

/* 异步 tab 过渡态：错误卡（加载骨架已统一走 SkeletonTable） */
.admin-page-error {
  margin: 24px;
}
</style>
