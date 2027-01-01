/**
 * 管理端嵌套路由（Phase 3.1.2）
 *
 * 对外 URL：场景保持 /admin/<scene> 不变；详情从 `?view=<type>&id=<id>` 改为
 * 场景路径下的稳定子路径（如 /admin/people/:id、/admin/skills/:id、
 * /admin/virtual-learners/sessions/:id，完整路径表见 admin-shell/detailPaths.ts）。
 *
 * 结构：/admin（AdminShell）→ 场景父路由（AdminSceneOutlet，只放 <router-view>）
 *      → 列表页（空子路径）/ 详情页（:id 子路由）。详情因此仍渲染在当前场景壳层内。
 *
 * 兼容：旧 `?view=&id=`（以及 ?skill=）在进入场景路由时由 legacyDetailGuard
 * 重定向到新路径，并保留 includeTest/stage/tab/from* 等伴随 query。
 */
import type { LocationQueryRaw, RouteLocationNormalized, RouteLocationRaw, RouteRecordRaw } from 'vue-router'
import { ADMIN_SCENES, AdminSceneOutlet, detailRoutesOf, type AdminSceneRouteDef } from '@/views/admin/admin-shell/scenes'
import { detailPathOf, isSubPageView } from '@/views/admin/admin-shell/detailPaths'
import { toast } from '@/utils/toast'

function queryString(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return ''
}

/**
 * 旧详情 query → 新路径（兼容层）。
 *
 * 命中条件：/admin 场景路由上带 ?view=<SubPageView>&id=<id>（或旧 ?skill=<id>）。
 * 其余 query（includeTest / stage / tab / skdTab / from* / 列表筛选）原样带走；
 * 只删掉已路径化的 view / id / skill。
 */
export function adminLegacyDetailRedirect(to: RouteLocationNormalized): RouteLocationRaw | null {
  if (!to.path.startsWith('/admin/') || to.path === '/admin/login') return null
  const sceneId = String(to.meta.sceneId || '')
  if (!sceneId) return null

  const rawView = queryString(to.query.view)
  const rawSkill = queryString(to.query.skill)
  const view = isSubPageView(rawView) ? rawView : (rawSkill ? 'skill' : null)

  const query: LocationQueryRaw = { ...to.query }
  if (!view) {
    // 没有详情键就什么都不做；带了非法 view 则清掉它，避免旧脏参数留在场景 URL 上
    if (!rawView && !rawSkill) return null
    delete query.view
    delete query.id
    delete query.skill
    return { path: `/admin/${sceneId}`, query, replace: true }
  }

  const rawId = queryString(to.query.id) || (view === 'skill' ? rawSkill : '')
  // 导入卡是无 id 表单页：旧深链 ?view=card-import 也要能落到新路径
  const id = view === 'card-import' ? 'new' : rawId
  delete query.view
  delete query.id
  delete query.skill

  // 其余详情类型没有 id 时等同「关闭详情」，回到场景根（与旧行为一致）
  if (!id) return { path: `/admin/${sceneId}`, query, replace: true }
  return { path: detailPathOf(sceneId, view, id), query, replace: true }
}

/** 场景子路由的 beforeEnter：旧 query 深链在进入时改投新路径 */
export function legacyDetailGuard(to: RouteLocationNormalized): RouteLocationRaw | void {
  return adminLegacyDetailRedirect(to) || undefined
}

/**
 * 旧 `/admin/skills/<id>?tab=<tab>` 与新详情路径同形，无法靠 path 区分新旧。
 * Skill 详情页的落点页签在 URL 里用独立键 skdTab（避免和列表 ?tab= 串键），
 * 这里把旧链接的 tab 映射过去；已有 skdTab 时以新键为准。
 */
export function skillDetailTabGuard(to: RouteLocationNormalized): RouteLocationRaw | void {
  if (to.meta.subPageView !== 'skill') return undefined
  const tab = queryString(to.query.tab)
  if (!tab || queryString(to.query.skdTab)) return undefined
  const query: LocationQueryRaw = { ...to.query, skdTab: tab }
  delete query.tab
  return { path: to.path, query, replace: true }
}

/** 详情类型 → 浏览器标签可读名（SH-08：子路由 meta.title 覆盖父级「管理控制台」） */
const DETAIL_TITLES: Record<string, string> = {
  learner: '学习者详情',
  user: '用户详情',
  virtual: '虚拟学习者详情',
  session: '会话监控',
  'session-real': '课堂详情',
  path: '学习路径详情',
  skill: 'Skill 详情',
  card: '学习者卡详情',
  'card-import': '导入学习者卡',
}

function sceneRoute(scene: AdminSceneRouteDef): RouteRecordRaw {
  return {
    path: scene.id,
    component: AdminSceneOutlet,
    meta: {
      sceneId: scene.id,
      // SH-08：每个场景自带标题，多标签页并行处置时可按页区分（此前统一「管理控制台」）
      title: scene.label,
      // 隐藏场景（glossary / skill-workbench）只在路由表里，侧栏仍由 manifest 决定
      hidden: scene.hidden,
      detailViews: scene.detailViews
    },
    children: [
      {
        path: '',
        name: `Admin:${scene.id}`,
        component: scene.component,
        // 直接打开/刷新旧 ?view=&id= 深链时在这里完成改投；生产环境还有全局 beforeEach 兜底
        beforeEnter: legacyDetailGuard
      },
      ...detailRoutesOf(scene.id).map<RouteRecordRaw>((detail) => ({
        path: detail.path,
        name: `Admin:${scene.id}:${detail.view}`,
        component: detail.component,
        // Skill 详情兼容旧 ?tab=（新键 skdTab）；其余详情不设守卫
        beforeEnter: detail.view === 'skill' ? skillDetailTabGuard : undefined,
        meta: {
          subPageView: detail.view,
          // SH-08：详情页也带「详情名 · 场景名」，不再和列表页共用一个标签标题
          title: `${DETAIL_TITLES[detail.view] || '详情'} · ${scene.label}`
        }
      }))
    ]
  }
}

/** 单段未知 page 的兜底（与旧 /admin/:page? 行为一致：提示后归一 URL，不静默改地址） */
const unknownSceneRoute: RouteRecordRaw = {
  path: ':page',
  name: 'AdminUnknown',
  // 仅为满足 RouteRecordRaw 的联合类型；beforeEnter 一定会改投总览，本组件不会被渲染。
  component: { render: () => null },
  // 放在所有场景子路由之后：具体场景优先，只有完全不认识的单段路径才落到这里。
  beforeEnter: (to) => {
    const raw = to.params.page
    const page = Array.isArray(raw) ? String(raw[0] || '') : String(raw || '')
    toast.warning(`未知管理页「${page}」，已回到总览`)
    return { path: '/admin/overview', replace: true }
  }
}

/**
 * 多段未知管理路径的兜底（SH-06，2027-01-01）：
 * 原先 /admin/foo/bar 匹配不到任何管理端路由，掉到全局 NotFound（用户侧 404 卡片，
 * 没有侧栏/顶栏/术语表/页面搜索）；而单段未知路径会 toast + 回总览。两者口径不一致。
 * 现在在管理端布局路由内补一条 catch-all：同样提示未知管理页并 replace 到 /admin/overview，
 * 保留管理壳层；真正的管理端静态路由/场景详情更具体，始终优先命中。
 * 放在 :page 之后；若 :page 已命中单段路径，则不会走到这里。
 */
const unknownDeepSceneRoute: RouteRecordRaw = {
  path: ':pathMatch(.*)*',
  name: 'AdminUnknownDeep',
  component: { render: () => null },
  beforeEnter: (to) => {
    const raw = to.params.pathMatch
    const page = (Array.isArray(raw) ? raw : [raw]).map((part) => String(part || '')).filter(Boolean).join('/')
    toast.warning(`未知管理页「${page}」，已回到总览`)
    return { path: '/admin/overview', replace: true }
  }
}

const adminLayoutRoute: RouteRecordRaw = {
  path: '/admin',
  // 父记录不取名：空路径子记录是 redirect，Vue Router 会对「有名父 + 无名空子」发警告
  component: () => import('@/views/admin/AdminShell.vue'),
  meta: { title: '管理控制台', requiresAdminAuth: true },
  children: [
    // /admin 与 /admin/ 都归一到总览（与旧静态 redirect 一致）
    { path: '', redirect: '/admin/overview' },
    ...ADMIN_SCENES.map<RouteRecordRaw>(sceneRoute),
    unknownSceneRoute,
    unknownDeepSceneRoute
  ]
}

/** 供 router/index.ts 展开；保持数组形态，便于以后按需追加管理端独立页（如登录页） */
export const adminRoutes: RouteRecordRaw[] = [adminLayoutRoute]

/** 场景 id 集合（程序化导航 intent 校验用，避免把 intent 写成不存在的路由） */
export const ADMIN_SCENE_IDS: ReadonlySet<string> = new Set(ADMIN_SCENES.map((s) => s.id))
