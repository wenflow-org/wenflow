/**
 * 详情页「路由 → subPage」单向同步（Phase 3.1.2 收尾）
 *
 * 详情已从 `?view=&id=` 迁到场景下的路径参数，URL 是唯一真相源：
 * - 类型来自 route.meta.subPageView（详情路由注册时写入）；
 * - 实体 id 来自 route.params.id（card-import 无 id，固定 'new'）；
 * - includeTest / stage / 落点页签 / from* 仍在 query 里，作为伴随参数读取。
 *
 * 旧 ?view=&id=（以及 ?skill=）不在这里处理：进入路由时已由
 * router/adminRoutes.ts 的 legacyDetailGuard / 全局 beforeEach 重定向到新路径。
 *
 * 原 useSubPageUrlSync（subPage → URL）已删除：openSubPage / closeSubPage 现在是
 * 唯一的 URL 构造入口（见 store.ts），不再需要第二个写入者。
 */
import { watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  asSubPageStage, subPage,
  type SubPageFrom, type SubPageState, type SubPageView
} from '../store'
import { IDLESS_SUBPAGE_VIEWS, detailTabKeyOf, isSubPageView } from './detailPaths'

/** 只有 LearnerDetail / SkillDetail 有页内落点页签；其它详情的 ?tab= 属于宿主列表 */
const TABBED_SUBPAGE_VIEWS: ReadonlySet<SubPageView> = new Set(['learner', 'user', 'skill'])

function queryString(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return ''
}

export function useSubPageRouteSync() {
  const route = useRoute()
  const router = useRouter()

  /* 来源链持久化（2026-11-11）：?fromView=&fromId=&fromLabel=(&fromStage=&fromTab=)。
     刷新/深链/前进后退后 subPage.from 不再丢失：面包屑保留「用户账号 / cs / 课堂」，
     返回键回到学习者详情而不是一级列表。只在 from 存在时写这几个键，不污染无关页面。 */
  function fromQueryOf(): SubPageFrom | undefined {
    const view = queryString(route.query.fromView)
    const id = queryString(route.query.fromId)
    if (!view || !id || !isSubPageView(view)) return undefined
    const from: SubPageFrom = { view, id }
    const label = queryString(route.query.fromLabel)
    if (label) from.label = label
    const stage = asSubPageStage(route.query.fromStage)
    if (stage) from.stage = stage
    const tab = queryString(route.query.fromTab)
    if (tab) from.tab = tab
    return from
  }

  watch(
    () => [
      route.path,
      route.params.id,
      route.meta.subPageView,
      route.query.includeTest,
      route.query.stage,
      route.query.tab,
      route.query.skdTab,
      route.query.fromView,
      route.query.fromId,
      route.query.fromLabel,
      route.query.fromStage,
      route.query.fromTab
    ],
    () => {
      const view = isSubPageView(route.meta.subPageView) ? route.meta.subPageView : null
      if (!view) {
        // 场景根路径：URL 没有详情 → 关闭详情（浏览器后退/侧栏切换都走这一条）
        if (subPage.value) subPage.value = null
        return
      }

      const pathId = queryString(route.params.id)
      const id = pathId || (IDLESS_SUBPAGE_VIEWS.has(view) ? 'new' : '')
      if (!id) {
        if (subPage.value) subPage.value = null
        return
      }

      /* 2026-12-22 R16：详情 URL 绝不携带列表的 ?size= —— 即便旧深链 / 站外链接 / 某条列表
         透传把 size 带进了详情地址，也在详情落定后按 subPageQuery 的清理口径原地摘掉
         （size 只属于列表路由）；其余筛选（q / page / tier / tab…）原样保留。 */
      if (route.query.size != null) {
        const q = { ...route.query }
        delete q.size
        void router.replace({ path: route.path, query: q })
      }

      const includeTest = String(route.query.includeTest || '') === 'true'
      const stage = asSubPageStage(route.query.stage)
      const tabRaw = TABBED_SUBPAGE_VIEWS.has(view) ? route.query[detailTabKeyOf(view)] : undefined
      const tab = typeof tabRaw === 'string' && tabRaw ? tabRaw : undefined

      const next: SubPageState = { view, id }
      if (includeTest) next.includeTest = true
      if (stage) next.stage = stage
      if (tab) next.tab = tab

      const from = fromQueryOf()
      const cur = subPage.value
      if (from) next.from = from

      /* URL 只持久化一层来源；内存里同源的 parent 链要补回去，避免任何 query 变化
         把「列表 → 学习者 → 课堂」的完整链路冲成一层。URL 没带 from 且 view/id 没变时
         也保留内存来源（载荷反查出来的 from 先于 URL 同步存在）。 */
      if (from && cur?.from && cur.from.view === from.view && cur.from.id === from.id && cur.from.parent) {
        next.from = { ...from, parent: cur.from.parent }
      } else if (!from && cur?.from && cur.view === view && cur.id === id) {
        next.from = cur.from
      }
      // 面包屑可读名只在内存里（不进 URL）：同一实体时保留
      if (cur && cur.view === view && cur.id === id && cur.label) next.label = cur.label

      const fromChanged = JSON.stringify(cur?.from ?? null) !== JSON.stringify(next.from ?? null)
      if (
        !cur || cur.view !== view || cur.id !== id
        || !!cur.includeTest !== includeTest
        || cur.stage !== stage
        || cur.tab !== tab
        || fromChanged
      ) {
        subPage.value = next
      }
    },
    { immediate: true }
  )
}
