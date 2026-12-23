/**
 * live 数据层 · Skill 注册表
 * Skill 档案/统计口径、显示名解析与目录刷新。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { ref } from 'vue'
import { adminSkillsApi } from '@/api/adminApi'
import { liveSkillStatsMap, type SkillStat } from '../store'
import { EXTRA_COMPONENT_VISIBLE_SKILLS } from '../capabilityCatalog'
import { liveLoading, timeAgo } from './core'

/** 与生产 Skill 目录同口径：外挂能力 Skill 不在主目录展示（归外挂组件页） */
const isExtraSkill = (id: string) => EXTRA_COMPONENT_VISIBLE_SKILLS.has(id.replace(/^skill:/, ''))

/* ================= Skill 注册表 ================= */
type SkillStatSource = 'prompt_call_logs' | 'agent_call_logs' | 'none'

interface RawSkill {
  skillId?: string
  id?: string
  name?: string
  displayName?: string
  category?: string
  tier?: string
  description?: string
  agentId?: string | null
  agentName?: string | null
  stats?: { callCount?: number; successRate?: number; avgLatency?: number; lastCalledAt?: string; source?: SkillStatSource; excludedCallerAbort?: number; excludedUpstream?: number }
  runtime?: { stats?: { callCount?: number; successRate?: number; avgLatency?: number; lastCalledAt?: string; source?: SkillStatSource; excludedCallerAbort?: number; excludedUpstream?: number } }
}

export interface LiveSkillProfile {
  id: string
  name: string
  category: string
  agentId: string
  agentName?: string
}

export const liveSkillProfiles = ref<LiveSkillProfile[]>([])
/** 外挂能力 Skill 档案（主目录排除，但抽屉/外挂页需要名称等基本信息） */
export const liveExtraProfiles = ref<LiveSkillProfile[]>([])
/** Skill id → 目录里的中文显示名（2026-10-23 运营视角：总览/成本页此前直接印
    teaching-turn、simulation-goal-dialogue 这类内部 id）。
    目录未加载或未登记时回落 id 本身——宁可见旧读法，也不留空白。 */
export function skillDisplayName(idOrAgentId: string): string {
  const key = String(idOrAgentId || '').replace(/^(?:skill|agent):/, '')
  if (!key) return ''
  const hit = liveSkillProfiles.value.find((p) => p.id === key)
    || liveExtraProfiles.value.find((p) => p.id === key)
  return hit?.name && hit.name !== key ? hit.name : key
}

/** id 是否在 Skill 目录（含外挂能力）里——调用日志里的 agentId 不一定带 `skill:` 前缀：
    teaching-turn 这类「既是 Agent 又是 Skill」的调用方会记成裸 id，但它的 Skill 详情页
    真实存在（/admin/overview?view=skill&id=teaching-turn）。总览据此决定行能不能点。 */
export function isKnownSkillId(idOrAgentId: string): boolean {
  const key = String(idOrAgentId || '').replace(/^(?:skill|agent):/, '')
  if (!key) return false
  return liveSkillProfiles.value.some((p) => p.id === key)
    || liveExtraProfiles.value.some((p) => p.id === key)
}
/** Skill 目录统计时间窗口（默认 7d，历史失败不永久红点） */
export const liveSkillStatsRange = ref<'all' | '24h' | '7d' | '30d'>('7d')
/** 统计窗口的中文标签（Skill 详情 KPI、版本卡同 KPI 口径切换共用一套） */
export const SKILL_STATS_RANGE_LABELS: Record<string, string> = {
  '7d': '近 7 天', '24h': '近 24 小时', '30d': '近 30 天', all: '全部时间'
}

async function fetchLiveSkills(): Promise<Record<string, SkillStat>> {
  const res = await adminSkillsApi.getSkills({ range: liveSkillStatsRange.value })
  const body = res.data?.data ?? res.data ?? {}
  const items: RawSkill[] = Array.isArray(body) ? body : body.skills || body.items || []

  const statsMap: Record<string, SkillStat> = {}
  const profiles: LiveSkillProfile[] = []
  const extras: LiveSkillProfile[] = []

  for (const s of items) {
    const id = s.skillId || s.id || s.name || ''
    if (!id) continue
    const st = s.stats || s.runtime?.stats || {}
    const calls = Number(st.callCount || 0)
    const rate = Number(st.successRate ?? 1)
    statsMap[id] = {
      calls,
      errors: calls > 0 ? Math.round(calls * (1 - rate)) : 0,
      avgMs: Number(st.avgLatency || 0),
      lastAt: st.lastCalledAt ? timeAgo(st.lastCalledAt) : '从未',
      lastCalledAt: st.lastCalledAt ? String(st.lastCalledAt) : undefined,
      source: st.source,
      excludedCallerAbort: Number(st.excludedCallerAbort || 0),
      excludedUpstream: Number(st.excludedUpstream || 0)
    }
    // 主目录档案：排除外挂能力 Skill（与生产 AgentRegistry 同口径）；外挂档案单独保留
    if (isExtraSkill(id)) {
      extras.push({
        id,
        name: s.displayName || s.description || id,
        category: s.category || s.tier || 'skill',
        agentId: s.agentId || '',
        agentName: s.agentName || ''
      })
      continue
    }
    profiles.push({
      id,
      name: s.displayName || s.description || id,
      category: s.category || s.tier || 'skill',
      agentId: s.agentId || '',
      agentName: s.agentName || ''
    })
  }

  liveExtraProfiles.value = extras

  liveSkillProfiles.value = profiles
  return statsMap
}

export async function refreshLiveSkills() {
  if (liveLoading.value) return
  liveSkillStatsMap.value = await fetchLiveSkills()
}

/* 模块内部共享（供 loader 等兄弟模块 import；不属于拆分前 live.ts 的公开导出面） */
export { fetchLiveSkills }
