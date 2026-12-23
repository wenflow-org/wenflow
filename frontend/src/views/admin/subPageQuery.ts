/**
 * 详情 URL 的 query 计算（2026-12-21 R10 从 store.ts 抽出，store 已逼近 500 行预算）。
 *
 * - queryWithoutDetail：去掉「随详情走」的 query，保留列表自己的筛选；
 *   size 是列表自己的每页条数，不属于学习路径 / 单会话详情的地址参数，统一剔除
 *   （返回列表时由 Pagination 的全局记忆 wf_page_size 恢复行数）。
 * - queryForSubPage：详情状态 → query（includeTest / stage / 落点页签 / 来源链）。
 */
import type { LocationQueryRaw } from 'vue-router'
import { detailTabKeyOf } from './admin-shell/detailPaths'
import type { SubPageState, SubPageView } from './store'

/**
 * 去掉「随详情走」的 query，保留列表自己的筛选。
 * tab 是双用键：learner/user 详情的落点页签归详情，其它场景的 ?tab= 归列表。
 */
export function queryWithoutDetail(query: LocationQueryRaw, currentView?: SubPageView): LocationQueryRaw {
  const next: LocationQueryRaw = { ...query }
  delete next.view
  delete next.id
  delete next.skill
  delete next.size
  delete next.includeTest
  delete next.stage
  delete next.fromView
  delete next.fromId
  delete next.fromLabel
  delete next.fromStage
  delete next.fromTab
  if (currentView === 'skill') delete next.skdTab
  else if (currentView === 'learner' || currentView === 'user') delete next.tab
  return next
}

/** 详情状态 → query（includeTest / stage / 落点页签 / 来源链）；身份由 path 承担 */
export function queryForSubPage(sp: SubPageState | null, base: LocationQueryRaw): LocationQueryRaw {
  const query = { ...base }
  if (!sp) return query
  if (sp.includeTest) query.includeTest = 'true'
  if (sp.stage) query.stage = sp.stage
  if (sp.tab) query[detailTabKeyOf(sp.view)] = sp.tab
  if (sp.from) {
    query.fromView = sp.from.view
    query.fromId = sp.from.id
    if (sp.from.label) query.fromLabel = sp.from.label
    if (sp.from.stage) query.fromStage = sp.from.stage
    if (sp.from.tab) query.fromTab = sp.from.tab
  }
  return query
}
