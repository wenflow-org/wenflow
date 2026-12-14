/**
 * 管理端嵌套路由（Phase 3.1.2）
 *
 * 对外 URL 形态保持不变：/admin/<scene>、/admin/<scene>?view=<detail>&id=<id>，
 * 以及 legacyRedirects.ts 里的全部旧别名。这里只把「组件内 scene 状态」替换为
 * 「一条场景一条子路由」，scene 由匹配到的路由决定，不再需要 scene ↔ :page 双向同步。
 *
 * 父路由统一挂 AdminShell（侧栏 / 顶栏 / 内容滚动容器），子路由直接渲染场景页面；
 * 详情二级页仍由壳层按 ?view=&id= 在当前场景内替换渲染（本轮不改详情 URL）。
 */
import type { RouteRecordRaw } from 'vue-router'
import { ADMIN_SCENES } from '@/views/admin/admin-shell/scenes'
import { toast } from '@/utils/toast'

/** 单段未知 page 的兜底（与旧 /admin/:page? 行为一致：提示后归一 URL，不静默改地址） */
const unknownSceneRoute: RouteRecordRaw = {
  path: ':page',
  name: 'AdminUnknown',
  // 仅为满足 RouteRecordRaw 的联合类型；beforeEnter 一定会改投总览，本组件不会被渲染。
  component: { render: () => null },
  // 放在所有场景子路由之后：具体场景优先，只有完全不认识的单段路径才落到这里。
  // 多段未知路径不在此列（旧 /admin/:page? 同样匹配不到，交给全局 NotFound）。
  beforeEnter: (to) => {
    const raw = to.params.page
    const page = Array.isArray(raw) ? String(raw[0] || '') : String(raw || '')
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
    ...ADMIN_SCENES.map<RouteRecordRaw>((scene) => ({
      // 子路径就是场景 id：/admin/overview、/admin/people …，与既有深链/书签逐字一致
      path: scene.id,
      name: `Admin:${scene.id}`,
      component: scene.component,
      meta: {
        sceneId: scene.id,
        // 隐藏场景（glossary / skill-workbench）只在路由表里，侧栏仍由 manifest 决定
        hidden: scene.hidden,
        detailViews: scene.detailViews
      }
    })),
    unknownSceneRoute
  ]
}

/** 供 router/index.ts 展开；保持数组形态，便于以后按需追加管理端独立页（如登录页） */
export const adminRoutes: RouteRecordRaw[] = [adminLayoutRoute]

/** 场景 id 集合（程序化导航 intent 校验用，避免把 intent 写成不存在的路由） */
export const ADMIN_SCENE_IDS: ReadonlySet<string> = new Set(ADMIN_SCENES.map((s) => s.id))
