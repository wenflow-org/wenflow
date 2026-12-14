/**
 * 管理端详情页路径表（Phase 3.1.2 收尾）
 *
 * 详情从 `?view=<type>&id=<id>` 迁到路径参数后，所有「类型 → 路径」的推导集中在这里，
 * 供三处共用，避免出现第二份 URL 规则：
 * - router/adminRoutes.ts：为每个场景生成详情子路由；
 * - views/admin/store.ts：openSubPage / closeSubPage 构造新路径；
 * - router/index.ts：旧 query 深链（?view=&id=、?skill=）重定向到新路径。
 *
 * 只依赖 store 的 **类型**（type-only），不引入运行时值，避免 store ↔ scenes 循环依赖。
 */
import type { SubPageView } from '../store'

/** 全部详情类型（与 store.SubPageView 同源，运行时枚举用于校验旧链接） */
export const SUBPAGE_VIEWS = [
  'learner',
  'virtual',
  'user',
  'session',
  'session-real',
  'path',
  'skill',
  'card',
  'card-import',
] as const satisfies readonly SubPageView[]

/** 不带实体 id 的详情（导入卡是纯表单页，路径本身不占 id 段） */
export const IDLESS_SUBPAGE_VIEWS: ReadonlySet<SubPageView> = new Set(['card-import'])

export function isSubPageView(value: unknown): value is SubPageView {
  return typeof value === 'string' && (SUBPAGE_VIEWS as readonly string[]).includes(value)
}

/**
 * 详情相关 query 键。
 * 迁移后 `view` / `id` / `skill` 只作为旧链接输入，不再出现在新地址里；
 * includeTest / stage / tab / skdTab / from* 仍是合法的伴随参数，重定向与打开/关闭都要保留。
 */
export const DETAIL_QUERY_KEYS = [
  'view',
  'id',
  'skill',
  'includeTest',
  'stage',
  'tab',
  'skdTab',
  'fromView',
  'fromId',
  'fromLabel',
  'fromStage',
  'fromTab',
] as const

/**
 * 各类型的默认详情子路径（挂在场景路由下）。
 * 参数统一用 `:id`：路径形状才是对外契约，参数名不影响 URL。
 */
const DETAIL_PATH_SEGMENTS: Readonly<Record<SubPageView, string>> = {
  learner: 'learners/:id',
  user: 'users/:id',
  virtual: 'virtual/:id',
  session: 'sessions/:id',
  'session-real': 'real-sessions/:id',
  path: 'paths/:id',
  skill: 'skills/:id',
  card: 'cards/:id',
  'card-import': 'card-import',
}

/**
 * 场景内的短路径覆盖：当详情类型就是该场景的主题时，省掉类型段。
 * 例：/admin/people/:id（学习者）、/admin/skills/:id、/admin/learning-paths/:id、
 * /admin/virtual-learners/:id（画像）、/admin/virtual-learner-cards/:id（卡）。
 *
 * 注意：不要给 skill-workbench 配 `skill: ':id'` —— 旧的
 * /admin/skill-workbench/:agentId 兼容重定向仍是两段式，会和真实详情路由抢匹配。
 */
const SCENE_SHORT_DETAILS: Readonly<Record<string, Partial<Record<SubPageView, string>>>> = {
  people: { learner: ':id' },
  'learner-state': { learner: ':id' },
  skills: { skill: ':id' },
  'learning-paths': { path: ':id' },
  'virtual-learners': { virtual: ':id' },
  'virtual-learner-cards': { card: ':id' },
  'teaching-sessions': { 'session-real': ':id' },
  'goal-conversations': { 'session-real': ':id' },
}

/** 场景 + 详情类型 → 相对子路径（含 `:id` 占位；card-import 无占位） */
export function detailSegmentsFor(sceneId: string, view: SubPageView): string {
  return SCENE_SHORT_DETAILS[sceneId]?.[view] ?? DETAIL_PATH_SEGMENTS[view]
}

/** 场景 + 详情类型 + 实体 id → 完整新路径 */
export function detailPathOf(sceneId: string, view: SubPageView, id: string): string {
  const segments = detailSegmentsFor(sceneId, view)
  if (!segments.includes(':id')) return `/admin/${sceneId}/${segments}`
  return `/admin/${sceneId}/${segments.replace(':id', encodeURIComponent(id))}`
}

/**
 * 详情内部页签落点的 URL 键。
 * Skill 详情用独立键 skdTab：宿主列表（Skills / Orchestrator）自己的 ?tab= 不能被详情覆盖。
 */
export function detailTabKeyOf(view: SubPageView): 'skdTab' | 'tab' {
  return view === 'skill' ? 'skdTab' : 'tab'
}
