/**
 * live 数据层 · 编排（协议/规则/Skill 目录/拓扑）
 * 懒加载协议视图与规则总览、Skill 字段目录、拓扑共享请求。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { ref } from 'vue'
import { adminPromptOpsApi, adminAgentTopologyApi } from '@/api/adminApi'

/* ================= 协议视图 / 规则总览（懒加载缓存） ================= */
export interface LiveProtocol {
  id: string
  title: string
  statusLabel: string
  summary: string
  callSites: string
}

export interface LiveRule {
  ruleId: string
  prefix: string
  text: string
  agentId: string
  agentDisplayName: string
  source: string
}

export interface LiveRulesOverview {
  totalRules: number
  totalPrefixes: number
  conflictPrefixCount: number
  conflictPrefixes: { prefix: string; agentIds: string[] }[]
  rules: LiveRule[]
}

let protocolCache: LiveProtocol[] | null = null
let rulesCache: LiveRulesOverview | null = null

export async function fetchProtocolView(): Promise<LiveProtocol[]> {
  if (protocolCache) return protocolCache
  const res = await adminPromptOpsApi.getProtocolView()
  const body = res.data?.data ?? res.data ?? {}
  const items = body.protocols || []
  const mapped: LiveProtocol[] = items.map((p: Record<string, unknown>) => ({
    id: String(p.id || ''),
    title: String(p.title || p.id || ''),
    statusLabel: String(p.statusLabel || p.status || ''),
    summary: String(p.summary || ''),
    callSites: String(p.callSites || '')
  }))
  protocolCache = mapped
  return mapped
}

export async function fetchRulesOverview(): Promise<LiveRulesOverview> {
  if (rulesCache) return rulesCache
  const res = await adminPromptOpsApi.getSkillRulesOverview()
  const body = res.data?.data ?? res.data ?? {}
  const summary = body.summary || {}
  const byPrefix = (body.byPrefix || {}) as Record<string, Record<string, unknown>[]>
  const rules: LiveRule[] = []
  for (const list of Object.values(byPrefix)) {
    for (const r of list || []) {
      rules.push({
        ruleId: String(r.ruleId || ''),
        prefix: String(r.prefix || ''),
        text: String(r.text || ''),
        agentId: String(r.agentId || ''),
        agentDisplayName: String(r.agentDisplayName || ''),
        source: String(r.source || '')
      })
    }
  }
  rulesCache = {
    totalRules: Number(summary.totalRules || rules.length),
    totalPrefixes: Number(summary.totalPrefixes || 0),
    conflictPrefixCount: Number(summary.conflictPrefixCount || 0),
    conflictPrefixes: ((body.conflictPrefixes || []) as Record<string, unknown>[]).map((c) => ({
      prefix: String(c.prefix || c.prefixId || c.id || ''),
      agentIds: Array.isArray(c.agentIds) ? c.agentIds.map(String) : []
    })),
    rules
  }
  return rulesCache
}

/* ================= 编排：Skill 字段目录（真实变量流） ================= */
export interface LiveCatalogSkill {
  skillId: string
  skillName: string
  inputFields: string[]
  outputFields: string[]
}

export interface LiveCatalogAgent {
  agentId: string
  agentName: string
  skills: LiveCatalogSkill[]
}

export const liveSkillCatalog = ref<LiveCatalogAgent[]>([])

function fieldName(f: unknown): string {
  if (f == null) return ''
  if (typeof f === 'string') return f
  const o = f as Record<string, unknown>
  return String(o.path || o.name || o.fieldId || o.id || o.field || '')
}

async function fetchLiveSkillCatalog(): Promise<void> {
  const res = await adminPromptOpsApi.getSkillCatalog()
  const body = res.data?.data ?? res.data ?? {}
  const agents = body.agents || []
  liveSkillCatalog.value = agents.map((a: Record<string, unknown>) => ({
    agentId: String(a.agentId || ''),
    agentName: String(a.agentName || a.agentId || ''),
    skills: ((a.skills as Record<string, unknown>[]) || []).map((s) => ({
      skillId: String(s.skillId || '').replace(/^skill:/, ''),
      skillName: String(s.skillName || s.skillId || ''),
      inputFields: ((s.inputFields as unknown[]) || []).map(fieldName).filter(Boolean),
      outputFields: ((s.outputFields as unknown[]) || []).map(fieldName).filter(Boolean)
    }))
  }))
}

/* ================= 拓扑 ================= */
/* 2026-09-28 拆除调用次数统计后，拓扑响应 = 纯定义视图（Agent/Skill 清单 + 隶属边 + 生效模型配置）；
   9s+ 的 prompt_call_logs 聚合已在后端下线，这里不再有 range 口径。 */
export interface LiveTopoNode {
  id: string
  type: string
  label: string
  parentAgentId?: string
  memberCount?: number
  ioContractVersion?: string
  modelConfig?: { model?: string; temperature?: number; maxTokens?: number; source?: string }
}

export const liveTopoNodes = ref<LiveTopoNode[]>([])

/** 原始拓扑响应的单飞行共享（boot 的 topology 域与 DataFlowGraph 等消费方此前各拉一次，
    同一重接口重复请求；现共享同一 in-flight 请求 + 缓存最近一次响应，切 range/显式 force 时失效） */
let liveTopoRawBody: Record<string, unknown> | null = null
let liveTopoInflight: Promise<Record<string, unknown>> | null = null

export async function ensureLiveTopologyRaw(force = false): Promise<Record<string, unknown>> {
  if (!force && liveTopoRawBody) return liveTopoRawBody
  if (!liveTopoInflight) {
    liveTopoInflight = adminAgentTopologyApi
      .getTopology()
      .then((res) => {
        const body = (res.data?.data ?? res.data ?? {}) as Record<string, unknown>
        liveTopoRawBody = body
        return body
      })
      .finally(() => {
        liveTopoInflight = null
      })
  }
  return liveTopoInflight
}

async function fetchLiveTopology(force = false): Promise<void> {
  const body = await ensureLiveTopologyRaw(force)
  const nodes = (body.nodes as Array<Record<string, unknown>>) || []
  liveTopoNodes.value = nodes.map((n: Record<string, unknown>) => {
    return {
      id: String(n.id),
      type: String(n.type || ''),
      label: String(n.label || n.id),
      parentAgentId: n.parentAgentId ? String(n.parentAgentId) : undefined,
      memberCount: n.memberCount != null ? Number(n.memberCount) : undefined,
      ioContractVersion: n.ioContractVersion ? String(n.ioContractVersion) : undefined,
      modelConfig: n.modelConfig as LiveTopoNode['modelConfig']
    }
  })
}

/** 强制重查拓扑（绕过共享缓存；原带 range 参数，调用统计拆除后已无口径可切） */
export async function reloadLiveTopology(): Promise<void> {
  await fetchLiveTopology(true)
}

/* 模块内部共享（供 loader 等兄弟模块 import；不属于拆分前 live.ts 的公开导出面） */
export { fetchLiveSkillCatalog, fetchLiveTopology }
