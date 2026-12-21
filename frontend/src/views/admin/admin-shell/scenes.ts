/**
 * 管理端场景注册表（路由 / 壳层共用的单源）
 *
 * Phase 3.1.2：管理控制台从「单条 /admin/:page? + 组件内 scene 状态」改为 Vue Router 嵌套路由。
 * 骨架拆分后仍需要一个「id → 组件」的单一注册点：
 * - router/adminRoutes.ts 用它生成子路由（每场景一条，路径 = 现有 URL 段）；
 * - AdminShell.vue 用它渲染详情二级页、侧栏高亮与面包屑；
 * - 冒烟测试用它断言「manifest 每项都有注册组件、注册表无孤儿」。
 *
 * 场景顺序 / 分组 / 隐藏标记仍以 ../manifest.ts 的 ADMIN_SCENES 为准（侧栏顺序不变），
 * 这里只在它之上补组件加载器与详情页类型，避免出现第二份导航清单。
 */
import { defineAsyncComponent, defineComponent, h, type Component } from 'vue'
import { RouterView } from 'vue-router'
import { ADMIN_SCENES as NAV_SCENES } from '../manifest'
import AdminSkeletonTable from '../SkeletonTable.vue'
import type { SubPageView } from '../store'
import { detailSegmentsFor } from './detailPaths'

// 子页面按需加载（拍板 2026-08-21）：静态全量引入曾把整个管理台打成单个 696KB 路由包；
// 异步化后各 tab 首次点击时加载，显著缩小首包。
// asyncPage 封装 defineAsyncComponent 的 loading/error 兜底：
// 200ms 延迟避免缓存命中闪烁；部署更新后旧 chunk 404 自动重试一次；
// 不可恢复时展示「刷新页面」按钮（人工 reload 绕过 CDN 缓存）。
function asyncPage(loader: () => Promise<{ default: Component }>) {
  return defineAsyncComponent({
    loader,
    // 统一加载态：表格骨架屏（与页面自身骨架同源同观感；原 spinner 与骨架体系割裂且切换观感差）
    loadingComponent: h(AdminSkeletonTable, { rows: 7, cols: 6 }),
    delay: 200,
    errorComponent: {
      setup() {
        // 错误面统一 mk-alert--row（原 errorbar 是零定义死类，渲染成无样式裸文字）
        return () => h('div', { class: 'admin-page-error' }, [
          h('div', { class: 'mk-alert mk-alert--row' }, [
            h('div', { class: 'mk-alert__msg' }, [
              h('strong', { style: 'margin-right: 8px' }, '页面加载失败'),
              h('span', '页面资源加载失败，请刷新页面重试。'),
            ]),
            h('div', { class: 'mk-alert__act' }, [
              h('button', { type: 'button', class: 'mk-btn mk-btn--sm', onClick: () => window.location.reload() }, '刷新页面'),
            ]),
          ]),
        ]);
      }
    },
    onError(error, retry, fail, attempts) {
      // 宽化重试匹配：动态 import 的失败信息随浏览器/打包器而异（Failed to fetch /
      // error loading dynamically imported module / Importing a module script failed / Loading chunk X failed），
      // 只精确匹配 'Failed to fetch' 会漏掉部署更新后 chunk 404 的主流报错，重试机制形同虚设
      // attempts 封顶 3（回归 R1）：持久性 chunk 404（部署更新后旧文件已消失）重试永远不会成功，
      // 不封顶会无限重试打爆网络与控制台；到顶 fail() 交错误面，由用户点「刷新页面」人工 reload
      if (attempts < 3 && /failed to fetch|module|import|load/i.test(String(error?.message || error || ''))) { retry(); } else { fail(); }
    }
  });
}

const Overview = asyncPage(() => import('../Overview.vue'));
const People = asyncPage(() => import('../People.vue'));
// 2026-10-04 用户拍板拆回独立页：学习状态从 people 宿主 tab 释放（组件沿用 LearnerCenter.vue，转正为页面）
const LearnerState = asyncPage(() => import('../LearnerCenter.vue'));
// 2026-09-29 用户拍板拆回独立页：「学习会话」合并宿主退役，教学会话/目标对话/学习路径各自成页
const TeachingSessions = asyncPage(() => import('../TeachingSessions.vue'));
const GoalConversations = asyncPage(() => import('../GoalConversations.vue'));
const LearningPaths = asyncPage(() => import('../OpsContent.vue'));
const VirtualLearners = asyncPage(() => import('../VirtualLearners.vue'));
const VirtualLearnerCards = asyncPage(() => import('../VirtualLearnerCards.vue'));
const Skills = asyncPage(() => import('../Skills.vue'));
const Orchestrator = asyncPage(() => import('../Orchestrator.vue'));
const ExecLogs = asyncPage(() => import('../ExecLogs.vue'));
// C7 答案暴露日志（只读）：GET /api/admin/ops/answer-exposure-logs
const AnswerExposureLogs = asyncPage(() => import('../AnswerExposureLogs.vue'));
// 2026-09-29 拆回独立页：成本分析从执行日志宿主释放
const TokenCost = asyncPage(() => import('../TokenCost.vue'));
const AuditLogs = asyncPage(() => import('../AuditLogs.vue'));
// 系统设置（2026-11-01）：模型与接入 + 运营中心原系统运维四页签合并（用户「这四个拆出来，
// 和模型与接入作为一个页面，但是模型与接入要改名字了」）。模型与接入降为该页首屏页签，
// 不再作为独立场景注册——旧 id api-config 的 URL 在 router 改投过来。
const SystemSettings = asyncPage(() => import('../SystemSettings.vue'));
const PromptWorkbench = asyncPage(() => import('../PromptWorkbench.vue'));
// 运营术语表（2026-10-10 抽屉退役改整页）：壳层帮助按钮跳转的隐藏场景，不进侧栏
const AdminGlossary = asyncPage(() => import('../AdminGlossary.vue'));
const OpsHub = asyncPage(() => import('../OpsHub.vue'));
const LearnerDetail = asyncPage(() => import('../LearnerDetail.vue'));
const VirtualProfile = asyncPage(() => import('../VirtualProfile.vue'));
const PathDetail = asyncPage(() => import('../PathDetail.vue'));
// 技能详情二级页（原型 renderSkillDetail 落点；Skill 目录行 / 编排图节点下钻）。
// 2026-10-15 用户拍板：独立「Skill 设计页」退役，其可编辑六页签内容平铺进本页各页签
// （只读概览在上、设计区块在下），故不再有单独的 design 子页。
const SkillDetail = asyncPage(() => import('../SkillDetail.vue'));
// 卡库二级页（2026-10-06 抽屉退役：卡详情/导入卡从 mk-drawer 迁标准二级页）
const CardDetailPage = asyncPage(() => import('../CardDetailPage.vue'));
const CardImportPage = asyncPage(() => import('../CardImportPage.vue'));
const SessionCockpit = asyncPage(() => import('../SessionCockpit.vue'));
// 会话评审报告（2026-11-22 UX 走查 P2.1）：裁判/角色审计 2026-09-27 拆独立 API 面后无页面
// 消费，本场景补上只读报告页（?session= 深链 + 画像页运行记录「评审报告」入口）
const SessionAudit = asyncPage(() => import('../SessionAudit.vue'));
/* 记忆与复习（2026-10-12 两段拍板）：独立页先退役并入学习者详情页签，同日恢复**跨用户总览**
 * （MemoryReviewOverview：按待复习量排序的用户列表 + 到期时间轴）；单用户明细留在
 * 学习者详情「记忆与复习 / 记忆调度」页签，?userId= 旧深链由总览页转发过去 */
const MemoryReview = asyncPage(() => import('../MemoryReviewOverview.vue'));
const HealthCenter = asyncPage(() => import('../HealthCenter.vue'));

/**
 * 场景 id → 一级页面组件。
 * 场景 id 与 URL 段完全一致（/admin/<id>），旧深链/书签不需要任何改写。
 * skill-workbench 有意不在 manifest 侧栏（帮助/健康中心深链入口），故单独补一行。
 */
export const SCENE_COMPONENTS: Readonly<Record<string, Component>> = {
  'overview': Overview,
  'health-center': HealthCenter,
  'people': People,
  'learner-state': LearnerState,
  'teaching-sessions': TeachingSessions,
  'goal-conversations': GoalConversations,
  'learning-paths': LearningPaths,
  'virtual-learners': VirtualLearners,
  // 会话评审报告（2026-11-22）：黑盒运行双评估（裁判终局评审 + 角色保真审计）的唯一查看面
  'session-audit': SessionAudit,
  // 学习者卡库（2026-10-01，2026-10-29 修正）：角色卡结构化导入/导出，卡=纯档案+故事池（不建账号），不经编译链
  'virtual-learner-cards': VirtualLearnerCards,
  'skills': Skills,
  'orchestrator': Orchestrator,
  'execution-logs': ExecLogs,
  'answer-exposure-logs': AnswerExposureLogs,
  'token-cost': TokenCost,
  'memory-review': MemoryReview,
  'audit-logs': AuditLogs,
  'system-settings': SystemSettings,
  // 隐藏场景（不在 manifest 侧栏）：PromptWorkbench 是「新建 Skill」骨架生成的唯一入口，
  // 健康中心 hash/yaml 跳转深链至此，勿删注册
  'skill-workbench': PromptWorkbench,
  // 运营术语表（manifest hidden: true）：壳层帮助按钮 → /admin/glossary 整页
  'glossary': AdminGlossary,
  'ops-hub': OpsHub
};

/**
 * 二级详情页注册表（路径化后的组件映射）。
 *
 * Phase 3.1.2 收尾：详情 URL 从 `?view=&id=` 改为场景路由下的子路径
 * （见 ./detailPaths.ts 的路径表），这里只负责「详情类型 → 组件」。
 * 所有详情类型都会挂到每个场景下，旧书签（任意场景 + 任意 view）仍可直达。
 */
export const DETAIL_COMPONENTS: Readonly<Record<string, Component>> = {
  learner: LearnerDetail,
  virtual: VirtualProfile,
  // 人员详情合并（2026-10-03）：?view=user 深链别名 = LearnerDetail（账号信息已并入概览右栏）
  user: LearnerDetail,
  session: SessionCockpit,
  'session-real': SessionCockpit,
  // 路径深链适配层（2026-10-12 拍板：路径不再有独立详情页；由它反查对话后换开座舱 Path 页签）
  path: PathDetail,
  // 技能详情二级页（原型 renderSkillDetail 落点；Skill 目录行/编排图节点下钻，替代 SkillDrawer 打开）。
  // 设计页能力已平铺进本页（2026-10-15），Skill 列表行点击、编排图节点下钻都落这里。
  skill: SkillDetail,
  // 卡库二级页（卡墙点卡 / 页头「导入卡」）
  card: CardDetailPage,
  'card-import': CardImportPage
};

export interface AdminDetailRouteDef {
  /** 相对场景路由的子路径（含 `:id` 占位；card-import 无占位） */
  path: string
  /** 详情类型：写进路由 meta.subPageView，作为 route → subPage 的唯一来源 */
  view: SubPageView
  component: Component
}

/**
 * 为场景生成全部详情子路由。
 *
 * 有意不按 SCENE_DETAIL_VIEWS 裁剪：旧深链允许「任意场景 + 任意 view」，
 * 少注册一条就会出现「旧链接打不开」。路由层只负责把类型映射到组件，
 * 具体入口仍由各业务页面决定。
 */
export function detailRoutesOf(sceneId: string): AdminDetailRouteDef[] {
  return (Object.keys(DETAIL_COMPONENTS) as SubPageView[]).map((view) => ({
    path: detailSegmentsFor(sceneId, view),
    view,
    // 与场景组件同一套包装：路由记录里放普通组件，避免 Router 对 defineAsyncComponent 发警告
    component: routeComponentOfDetail(view)
  }))
}

/** 详情组件包装（同 routeComponentOf：保留 asyncPage 的骨架/重试兜底） */
function routeComponentOfDetail(view: SubPageView): Component {
  const page = DETAIL_COMPONENTS[view]
  return defineComponent({
    name: `AdminDetail_${view}`,
    setup: () => () => h(page)
  })
}

/**
 * 场景父路由的出口组件：只渲染 <router-view>，让列表页与详情页成为它的子路由。
 * 详情因此仍挂在场景路径下（/admin/<scene>/…），AdminShell 只保留一份壳层。
 */
export const AdminSceneOutlet = defineComponent({
  name: 'AdminSceneOutlet',
  setup: () => () => h(RouterView)
})

/**
 * 各场景会打开的详情页类型（只做注册/文档用途，不限制其它场景的深链——旧书签必须继续可达）。
 * 放在路由 meta 里，便于排查「这个页面能下钻到哪些二级页」。
 */
const SCENE_DETAIL_VIEWS: Record<string, readonly SubPageView[]> = {
  overview: ['skill', 'session', 'session-real'],
  'ops-hub': ['session', 'session-real', 'learner', 'path'],
  'goal-conversations': ['session', 'session-real', 'learner', 'path'],
  'learning-paths': ['path', 'learner', 'session', 'session-real'],
  'teaching-sessions': ['learner', 'session', 'session-real'],
  'learner-state': ['learner', 'virtual', 'session', 'session-real', 'path', 'card'],
  'memory-review': ['learner', 'path'],
  'virtual-learner-cards': ['card', 'card-import', 'virtual', 'session', 'session-real'],
  'virtual-learners': ['virtual', 'session', 'session-real', 'learner', 'path', 'card'],
  'session-audit': ['session', 'session-real', 'virtual', 'learner'],
  orchestrator: ['skill'],
  skills: ['skill'],
  'health-center': ['skill', 'session', 'session-real'],
  'execution-logs': ['skill', 'session', 'session-real', 'virtual', 'learner', 'path'],
  'answer-exposure-logs': [],
  'token-cost': ['skill'],
  people: ['user', 'learner', 'session', 'session-real', 'path', 'skill', 'card', 'virtual'],
  'audit-logs': ['learner', 'session', 'session-real'],
  'system-settings': [],
  glossary: [],
  'skill-workbench': ['skill']
};

export interface AdminSceneRouteDef {
  id: string
  component: Component
  /** 不进侧栏（帮助页 / 深链入口） */
  hidden: boolean
  /** 该场景可下钻的二级页类型（注册信息，不参与 URL 拦截） */
  detailViews: readonly SubPageView[]
}

/**
 * 路由记录里放普通组件、内部再渲染 asyncPage 包装：
 * Vue Router 会对「路由组件本身是 defineAsyncComponent」发警告并要求改成 `() => import()`，
 * 但那样会丢掉 asyncPage 的骨架/失败重试兜底（2026-08-21 首包优化的一部分）。
 * 套一层同步组件既消警告，又保持页面在 RouterView 内的挂载语义不变。
 */
function routeComponentOf(id: string): Component {
  const page = SCENE_COMPONENTS[id]
  return defineComponent({
    name: `AdminScene_${id}`,
    setup: () => () => h(page)
  })
}

/**
 * 管理端路由场景清单（单一来源）。
 * 前半段由 manifest 生成，保证侧栏项与路由一一对应；末尾补隐藏场景 skill-workbench。
 */
export const ADMIN_SCENES: readonly AdminSceneRouteDef[] = [
  ...NAV_SCENES.map((scene) => ({
    id: scene.id,
    component: routeComponentOf(scene.id),
    hidden: !!scene.hidden,
    detailViews: SCENE_DETAIL_VIEWS[scene.id] || []
  })),
  {
    id: 'skill-workbench',
    component: routeComponentOf('skill-workbench'),
    hidden: true,
    detailViews: SCENE_DETAIL_VIEWS['skill-workbench']
  }
];

/* —— 列表滚动位置记忆（2026-11-11 二轮可用性 / Phase 3.1.2 迁移）——
   列表 → 详情 → 返回时把列表滚回原来的位置。key = scene + 列表 query（剔除二级页参数）：
   只有「同一 scene、同一 query」返回才恢复；切页面/改筛选不恢复（此时用户预期是新列表顶部）。
   记录对象是列表页根的 .mk-page；fill 列表（用户账号 / 教学会话等）实际滚动在卡内
   .mk-table-scroll，两条都记，否则「滚到第 30 行」在这类页面上仍然回顶部。 */
/* 只剔除详情身份/伴随参数；tab 是双用键（列表筛选 / learner 详情落点），
   不能全局剔除，否则同一场景不同列表页签会被当成同一个滚动位置。 */
const SUBPAGE_QUERY_KEYS = [
  'view', 'id', 'skill', 'includeTest', 'stage', 'skdTab',
  'fromView', 'fromId', 'fromLabel', 'fromStage', 'fromTab'
]
export interface ListScrollMemory { page: number; table: number }
export const LIST_SCROLL_MEMORY = new Map<string, ListScrollMemory>()
export function listScrollKeyOf(scene: string, query: Record<string, unknown>): string {
  const params = new URLSearchParams()
  for (const key of Object.keys(query).sort()) {
    if (SUBPAGE_QUERY_KEYS.includes(key)) continue
    const value = query[key]
    if (Array.isArray(value)) {
      for (const v of value) if (v != null) params.append(key, String(v))
    } else if (value != null) {
      params.append(key, String(value))
    }
  }
  const qs = params.toString()
  return qs ? `${scene}?${qs}` : scene
}
