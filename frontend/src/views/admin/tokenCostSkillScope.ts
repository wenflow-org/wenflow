/** R21：成本明细的 Skill 口径徽标（目录内 / 目录外 / 编排器）。
 *  成本按真实 LLM 调用方归因，天然含 handler-only、实验任务与编排器；
 *  目录页只列主目录 Skill（35 个注册 − 外挂能力 3 = 32）。两者不能互相冒充。 */
import { EXTRA_COMPONENT_VISIBLE_SKILLS } from './capabilityCatalog'

export type SkillScope = 'in' | 'out' | 'orchestrator' | 'unknown'

/** 从 /admin/skills 列表构造目录集合：去掉外挂能力（web-search / web-fetch / path-material-collect）。 */
export function directoryIdsFromSkillItems(items: Array<{ name?: string }>): Set<string> {
  return new Set(items.map((s) => s.name || '').filter((n) => n && !EXTRA_COMPONENT_VISIBLE_SKILLS.has(n)))
}

export function skillScopeOf(key: string, ids: Set<string>, ready: boolean): SkillScope {
  if (!ready) return 'unknown'
  if (ids.has(key)) return 'in'
  return /-agent$/.test(key) ? 'orchestrator' : 'out'
}

export function skillScopeLabelOf(key: string, ids: Set<string>, ready: boolean): string {
  return skillScopeOf(key, ids, ready) === 'orchestrator' ? '编排器' : '目录外'
}

export function skillScopeTitleOf(key: string, ids: Set<string>, ready: boolean): string {
  return skillScopeOf(key, ids, ready) === 'orchestrator'
    ? '编排器调用：未归因到单个 Skill（如 profile-agent），不计入 Skill 目录数'
    : '目录外调用方：handler-only/实验/后台任务，不在 Skill 目录，也不计入目录数'
}

export function skillScopeHintOf(ids: Set<string>, ready: boolean): string {
  if (!ready) return '成本明细按实际 LLM 调用方归因'
  return `Skill 目录 ${ids.size} 个；成本明细还含目录外 handler-only/实验调用方与编排器（逐行标注，不计入目录数）`
}

export function skillScopeMetaOf(rows: Array<{ key: string }>, ids: Set<string>, ready: boolean): string {
  if (!ready) return `${rows.length} 个调用方`
  const inCat = rows.filter((r) => ids.has(r.key)).length
  const out = rows.length - inCat
  return out ? `目录内 ${inCat} 个 · 目录外 ${out} 个调用方` : `${inCat} 个 Skill`
}
