/**
 * 二级详情页（?view=&id=）与 URL 的双向同步
 *
 * Phase 3.1.2 只收敛「scene ↔ /admin/:page」这一层；详情页 URL 形态本轮不动，
 * 因此仍需要这套 query 同步。原先它和 scene 状态挤在 AdminConsole 里，现在抽成 composable：
 * - useSubPageRouteSync：URL（深链/刷新/前进后退）→ subPage；旧 ?skill= 深链翻译；
 * - useSubPageUrlSync：subPage（页面调用 openSubPage/closeSubPage）→ URL。
 *
 * 两个函数分开注册，是为了保留旧组件里的 watcher 顺序：打开详情时先让「列表滚动记忆」
 * 读到离开前的 DOM 位置，再由 URL writer 推 query（见 AdminShell.vue）。
 */
import { watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  asSubPageStage, closeSubPage, subPage,
  type SubPageFrom, type SubPageStage, type SubPageView
} from '../store'

const SUBPAGE_VIEWS = ['learner', 'virtual', 'user', 'session', 'session-real', 'path', 'skill', 'card', 'card-import']
/* 没有实体 id 的二级视图：导入卡是纯表单页，本身不带 id（CardImportPage.vue 文件头
   写明的深链就是 ?view=card-import）。守卫此前要求 view 与 id 同时非空，这种写法会
   落到「无 id 即关闭二级页」分支、渲染回场景页（卡墙）——导入页只有带哨兵 id
   才进得去（应用内入口 VirtualLearnerCards 正是 openSubPage('card-import','new')）。
   给它一个默认 id，让「手敲深链」与「应用内入口」两种写法等价。 */
const IDLESS_SUBPAGE_VIEWS = ['card-import']

export function useSubPageRouteSync() {
  const route = useRoute()
  const router = useRouter()
  /* 当前详情所属的场景：用于区分「同场景后退关闭详情」与「切场景离开详情」。
     后者必须直接清空 subPage（不能走 closeSubPage 的 from 回退，否则会在新场景下
     把来源详情重新打开），与旧 AdminConsole 的 scene watch 语义一致。 */
  let detailScene = ''

  /* 来源链持久化（2026-11-11）：?fromView=&fromId=&fromLabel=(&fromStage=&fromTab=)。
     刷新/深链/前进后退后 subPage.from 不再丢失：面包屑保留「用户账号 / cs / 课堂」，
     返回键回到学习者详情而不是一级列表。只在 from 存在时写这几个键，不污染无关页面。 */
  function fromQueryOf(): SubPageFrom | undefined {
    const view = typeof route.query.fromView === 'string' ? route.query.fromView : ''
    const id = typeof route.query.fromId === 'string' ? route.query.fromId : ''
    if (!view || !id || !SUBPAGE_VIEWS.includes(view)) return undefined
    const from: SubPageFrom = { view: view as SubPageView, id }
    const label = typeof route.query.fromLabel === 'string' ? route.query.fromLabel : ''
    if (label) from.label = label
    const stage = asSubPageStage(route.query.fromStage)
    if (stage) from.stage = stage
    const tab = typeof route.query.fromTab === 'string' ? route.query.fromTab : ''
    if (tab) from.tab = tab
    return from
  }

  /* URL → subPage（深链/刷新/前进后退）；includeTest 透传（虚拟学习者/测试账号深链可查）
     stage 透传（2026-10-12）：座舱落点页签（?view=session-real&id=..&stage=path），刷新/深链保持落点
     from* 透传（2026-11-11）：刷新后保留来源页（学习者详情），面包屑与返回键同源。
     2026-12 Phase 3.1.2：source 里加入 route.path——场景切换后目标 URL 若不再带 view/id，
     这里就是「关掉上一个场景详情」的唯一出口（原先由 AdminConsole 的 scene watch 负责）。 */
  watch(
    () => [
      route.path,
      route.query.view, route.query.id, route.query.includeTest, route.query.stage,
      route.query.fromView, route.query.fromId, route.query.fromLabel, route.query.fromStage, route.query.fromTab
    ] as [unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown],
    ([, v, id, includeTest, stage]) => {
      const view = typeof v === 'string' ? v : ''
      const sid = typeof id === 'string' ? id : ''
      const it = String(includeTest || '') === 'true'
      const st = asSubPageStage(stage)
      const sceneId = String(route.meta.sceneId || '')
      if ((sid || IDLESS_SUBPAGE_VIEWS.includes(view)) && SUBPAGE_VIEWS.includes(view)) {
        detailScene = sceneId
        const nextId = sid || 'new'
        const next: { view: SubPageView; id: string; includeTest?: boolean; stage?: SubPageStage; from?: SubPageFrom } =
          it ? { view: view as SubPageView, id: nextId, includeTest: true } : { view: view as SubPageView, id: nextId }
        if (st) next.stage = st
        const cur = subPage.value
        const from = fromQueryOf()
        if (from) next.from = from
        /* URL 只持久化一层来源；内存里同源的 parent 链要补回去，避免任何 query 变化
           把「列表 → 学习者 → 课堂」的完整链路冲成一层。URL 没带 from 且 view/id 没变时
           也保留内存来源（载荷反查出来的 from 先于 URL 同步存在）。 */
        if (from && cur?.from && cur.from.view === from.view && cur.from.id === from.id && cur.from.parent) {
          next.from = { ...from, parent: cur.from.parent }
        } else if (!from && cur?.from && cur.view === next.view && cur.id === next.id) {
          next.from = cur.from
        }
        const fromChanged = JSON.stringify(cur?.from ?? null) !== JSON.stringify(next.from ?? null)
        if (!cur || cur.view !== next.view || cur.id !== next.id || !!cur.includeTest !== it || cur.stage !== next.stage || fromChanged) {
          subPage.value = next
        }
      } else if (!sid) {
        // 浏览器后退 / 场景切换：URL 里的 view/id 消失 → 关闭二级页（此前缺这条
        // else 分支，后退只改 query、详情残留，URL 与渲染脱节）。
        if (!subPage.value) return
        if (detailScene && detailScene !== sceneId) {
          // 切到别的场景：详情属于上一个场景，直接清空，不回退到 from 页
          subPage.value = null
          detailScene = ''
          return
        }
        /* 评审报告深链（/admin/session-audit?session=…）是场景级目标，不是「从二级页退回来源」：
           操控台/画像开着时点「评审报告」会 push 这份 query，若按 from 回退，页面会被带回
           来源画像、报告被藏在后面。这里直接收掉二级页，让报告场景按 session 生成报告。
           其余场景仍走 closeSubPage()，保留「返回上一级」回来源页的语义。 */
        const reportDeepLink = String(route.meta.sceneId || '') === 'session-audit'
          && typeof route.query.session === 'string'
          && !!route.query.session.trim()
        if (reportDeepLink) subPage.value = null
        else closeSubPage()
        if (!subPage.value) detailScene = ''
      }
    },
    { immediate: true }
  )

  /* 旧 ?skill=<id> 深链（健康中心「查看 →」等外部入口）翻译成二级页规范形 ?view=skill&id=<id>，
     之后全部走「URL → subPage」标准机制：刷新恢复、前进后退、场景切换清理都免特判。
     （抽屉已退役：原型 open-skill 是 go("skill") 跳页，详情=SkillDetail 二级页，弹层只留子实体） */
  watch(
    () => route.query.skill,
    (s) => {
      const sid = typeof s === 'string' ? s : ''
      if (sid && !(route.query.view === 'skill' && route.query.id === sid)) {
        const q = { ...route.query }
        delete q.skill
        q.view = 'skill'
        q.id = sid
        void router.replace({ query: q })
      }
    },
    { immediate: true }
  )
}

/** subPage → URL（打开用 push：浏览器后退可回到列表；关闭用 replace：不污染历史栈） */
export function useSubPageUrlSync() {
  const route = useRoute()
  const router = useRouter()

  watch(
    subPage,
    (sp) => {
      const curView = typeof route.query.view === 'string' ? route.query.view : ''
      const curId = typeof route.query.id === 'string' ? route.query.id : ''
      if (sp) {
        const q: Record<string, string | (string | null)[]> = { ...route.query, view: sp.view, id: sp.id } as Record<string, string | (string | null)[]>
        if (sp.includeTest) q.includeTest = 'true'
        else delete q.includeTest
        if (sp.stage) q.stage = sp.stage
        else delete q.stage
        /* 来源页并进 URL（2026-11-11）：刷新/深链/前进后退后 from 不丢。只持久化一跳；
           parent 链仍在内存里，URL 回填时由上方 URL→subPage 补回。 */
        if (sp.from) {
          q.fromView = sp.from.view
          q.fromId = sp.from.id
          if (sp.from.label) q.fromLabel = sp.from.label
          else delete q.fromLabel
          if (sp.from.stage) q.fromStage = sp.from.stage
          else delete q.fromStage
          if (sp.from.tab) q.fromTab = sp.from.tab
          else delete q.fromTab
        } else {
          delete q.fromView
          delete q.fromId
          delete q.fromLabel
          delete q.fromStage
          delete q.fromTab
        }
        /* 详情内部页签落点（learner）：并进同一次 push，详情挂载即从 ?tab= 取到落点。
           不让详情挂载后再补一笔 replace——两笔导航互相竞态时，补参数那笔会把 view/id 冲掉，
           二级页被自己的 URL 同步当场关掉。离开 learner 详情时顺手清掉它，避免列表 URL 上
           留一个无主 tab（skills 宿主的 ?tab= 不受影响：只在 curView=learner 时清）。 */
        /* Skill 详情的页签用独立键 skdTab：?tab= 归宿主列表（Skills/Orchestrator），
           两边共用会互相覆盖（2026-10-24 层级收口）。 */
        if (sp.tab) {
          if (sp.view === 'skill') q.skdTab = sp.tab
          else q.tab = sp.tab
        } else {
          if (curView === 'learner') delete q.tab
          if (sp.view === 'skill') delete q.skdTab
        }
        const urlFrom = sp.from
          ? {
              view: sp.from.view,
              id: sp.from.id,
              label: sp.from.label || '',
              stage: sp.from.stage || '',
              tab: sp.from.tab || ''
            }
          : { view: '', id: '', label: '', stage: '', tab: '' }
        const curFrom = {
          view: typeof route.query.fromView === 'string' ? route.query.fromView : '',
          id: typeof route.query.fromId === 'string' ? route.query.fromId : '',
          label: typeof route.query.fromLabel === 'string' ? route.query.fromLabel : '',
          stage: typeof route.query.fromStage === 'string' ? route.query.fromStage : '',
          tab: typeof route.query.fromTab === 'string' ? route.query.fromTab : ''
        }
        const fromChanged = urlFrom.view !== curFrom.view || urlFrom.id !== curFrom.id
          || urlFrom.label !== curFrom.label || urlFrom.stage !== curFrom.stage || urlFrom.tab !== curFrom.tab
        if (curView !== sp.view || curId !== sp.id || (sp.includeTest ? route.query.includeTest !== 'true' : route.query.includeTest != null)) {
          void router.push({ query: q })
        } else if (fromChanged) {
          /* 只是补/更新来源参数（载荷反查）→ replace：不为同一实体多造一条历史记录，
             否则返回键会先退到「无 from 的同一课堂」。 */
          void router.replace({ query: q })
        }
      } else if (curView || curId) {
        // 场景切换不需要额外判据：route 已是匹配到的目标场景，清 query 不会覆盖待处理导航
        const q = { ...route.query }
        delete q.view
        delete q.id
        delete q.includeTest
        delete q.stage
        delete q.fromView
        delete q.fromId
        delete q.fromLabel
        delete q.fromStage
        delete q.fromTab
        // 落点页签是详情自己的参数，随详情一起收（learner 用 ?tab=，skill 用 ?skdTab=）
        if (curView === 'learner') delete q.tab
        if (curView === 'skill') delete q.skdTab
        void router.replace({ query: q })
      }
    },
    { immediate: true }
  )
}
