/**
 * DataFlowGraph 数据加载 / flow 组装（拆分自 DataFlowGraph.vue，行为不变）。
 */
import { computed, ref } from 'vue'
import { adminFieldRoutingsApi, adminPromptOpsApi, adminRuntimeDefinitionsApi } from '@/api/adminApi'
import { ensureLiveTopologyRaw } from '../live'
import {
  buildStageFlow, STAGE_ORDER,
  type DefStepLike, type StageDetailLike, type StageFlow,
} from '../dataFlow'
import type { RosterSkill } from './types'

export function useDfgData() {
  const loading = ref(false)
  const error = ref('')
  const detailByStage = ref<Record<string, StageDetailLike | null>>({})
  /** 逐阶段失败原因：五阶段并发拉取时只要有一个失败就记在这里（此前只留 firstErr，
      且只有「五个全失败」才置整体 error，单个阶段失败会画成空白画布）。 */
  const stageErrors = ref<Record<string, string>>({})
  const orchDefs = ref<Record<string, DefStepLike[]>>({})
  /** 编排定义的 variableGraph（`{ 节点键: [运行时对象] }`）：代码服务/aux 的产物不进字段路由，
   *  只在这里声明。与 steps 同一次响应下发，单独存一份供 buildStageFlow 使用。 */
  const orchVarGraph = ref<Record<string, Record<string, string[]>>>({})
  const stageNames = ref<Record<string, string>>({})
  /** Agent 名册：`skill:xxx` → 中文名（旁路/跨阶段 skill 没有 resolved，只能查这里） */
  const agentNameMap = ref<Record<string, string>>({})
  /** 没有契约文件的 skill（skill-catalog 的 hasPrompt=false，目前只有 profile-learner-model）：
      它是 handler-only 的确定性聚合，prompts/core 里本来就没有它的 yaml。
      不标出来的话，读者拿画布名单去 core 目录逐个数，会觉得「对不上」。 */
  const promptlessSkills = ref<Set<string>>(new Set())
  /** 按阶段分组的 Agent 名册：用来算「名册里有、图上没有」的 skill 差集 */
  const stageRoster = ref<Record<string, RosterSkill[]>>({})

  /* ================= 数据加载 ================= */
  async function load() {
    loading.value = true
    error.value = ''
    try {
      /* 拓扑走 live 层共享获取（ensureLiveTopologyRaw）：与 boot 的 topology 域共用同一
         请求/缓存——此前本组件每次 load（切阶段/flowKey 重挂载都会触发）都独立拉一遍
         同一接口，重口径下成倍放大编排页加载时间。
         2026-09-28 去调用统计后拓扑响应已是纯定义；这里只为触发共享缓存（Orchestrator
         的阶段/成员清单同样消费它），本组件不再读返回体。 */
      const [stagesRes, defRes, agentsRes, , catalogRes] = await Promise.all([
        adminFieldRoutingsApi.getStages().catch(() => null),
        adminRuntimeDefinitionsApi.getOrchestratorDefinitions().catch(() => null),
        adminRuntimeDefinitionsApi.getAgentDefinitions().catch(() => null),
        ensureLiveTopologyRaw().catch(() => ({} as Record<string, unknown>)),
        /* 契约有无（2026-12-10 用户「学情与记忆的 skill 和 core 里的对不上」）：
           hasPrompt 是 skill-catalog 对 prompts/core 的唯一权威投影——
           noPromptFile 在 skills.yaml 里并不一致（path-material-brief 标了 true 但 core 里有文件）。 */
        adminPromptOpsApi.getSkillCatalog().catch(() => null),
      ])
      /* Agent 名册（2026-12-10）：两个用途——
         ① 旁路/跨阶段 skill 不在 defSteps 里，卡题会退回机器 id，名册是唯一的中文来源；
         ② 名册里登记了、但既没有 defStep 也没有字段路由的 skill（学情与记忆的三个 aux
            后台任务）此前被静默丢掉，页签写「7 个」而画布只有 4 个 —— 由名册算出差集。

         成员口径必须与页签同一个来源（live 拓扑的 parentAgentId），**不能**用 /agents 的
         category：manifest 里 teaching-replan-attribution 的 category 也是 'profile'，
         按 category 分组会把它算进学情与记忆，差集就变成 4 个、与页签的 7 对不上。 */
      const agentsBody = agentsRes?.data?.data ?? agentsRes?.data ?? []
      const agentItems = (Array.isArray(agentsBody) ? agentsBody : []) as Array<{
        id?: string; displayName?: string; description?: string
      }>
      const names: Record<string, string> = {}
      const descs: Record<string, string> = {}
      for (const a of agentItems) {
        if (!a.id) continue
        if (a.displayName) names[a.id] = a.displayName
        if (a.description) descs[a.id] = a.description
      }
      const roster: Record<string, RosterSkill[]> = {}
      const topoBody = await ensureLiveTopologyRaw().catch(() => ({} as Record<string, unknown>))
      const topoNodes = (topoBody.nodes as Array<Record<string, unknown>>) || []
      for (const n of topoNodes) {
        if (n.type !== 'skill' || !n.parentAgentId) continue
        const stage = String(n.parentAgentId).replace(/-agent$/, '')
        const id = String(n.id)
        ;(roster[stage] ||= []).push({
          id,
          name: names[id] || (n.label ? String(n.label) : undefined),
          description: descs[id],
        })
      }
      agentNameMap.value = names
      stageRoster.value = roster
      const catalogAgents = (catalogRes?.data?.data?.agents || []) as Array<{
        skills?: Array<{ skillId?: string; hasPrompt?: boolean }>
      }>
      const promptless = new Set<string>()
      for (const a of catalogAgents) {
        for (const sk of a.skills || []) {
          if (sk.skillId && sk.hasPrompt === false) promptless.add(sk.skillId.replace(/^skill:/, ''))
        }
      }
      promptlessSkills.value = promptless
      const stagesBody = stagesRes?.data?.data as { stages?: Array<{ id: string; displayName: string }> } | undefined
      if (stagesBody?.stages?.length) {
        stageNames.value = Object.fromEntries(stagesBody.stages.map((s) => [s.id, (s.displayName || '').replace(/阶段$/, '')]))
      }
      const orchBody = defRes?.data?.data ?? defRes?.data ?? []
      const orchItems = Array.isArray(orchBody) ? orchBody : orchBody.items || orchBody.orchestrators || []
      const defMap: Record<string, DefStepLike[]> = {}
      const varGraphMap: Record<string, Record<string, string[]>> = {}
      for (const o of orchItems as Array<Record<string, unknown>>) {
        const steps = (o.steps || []) as DefStepLike[]
        if (o.id) {
          defMap[String(o.id)] = steps
          const vg = o.variableGraph
          varGraphMap[String(o.id)] = (vg && typeof vg === 'object' ? vg : {}) as Record<string, string[]>
        }
      }
      orchDefs.value = defMap
      orchVarGraph.value = varGraphMap

      const results = await Promise.allSettled(
        STAGE_ORDER.map(async (s) => {
          const res = await adminFieldRoutingsApi.getStageDetail(s)
          return { stage: s, detail: (res.data?.data as StageDetailLike) || null }
        })
      )
      const next: Record<string, StageDetailLike | null> = {}
      const errs: Record<string, string> = {}
      let firstErr = ''
      results.forEach((r, i) => {
        const s = STAGE_ORDER[i]
        if (r.status === 'fulfilled') {
          next[s] = r.value.detail
        } else {
          next[s] = null
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
          const msg = (r.reason as any)?.response?.data?.error?.message || (r.reason as any)?.message || `阶段 ${s} 加载失败`
          errs[s] = msg
          if (!firstErr) firstErr = msg
        }
      })
      detailByStage.value = next
      stageErrors.value = errs
      if (!Object.values(next).some((d) => d)) error.value = firstErr || '字段流转加载失败'
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
    } catch (e: any) {
      error.value = e?.response?.data?.error?.message || e?.message || '字段流转加载失败'
    } finally {
      loading.value = false
    }
  }

  /* ================= 组装（flow 重算由 computed 驱动，保存后 +1 触发刷新） ================= */
  const flowKey = ref(0)
  const flows = computed<Record<string, StageFlow>>(() => {
    void flowKey.value
    const names = stageNames.value
    const defByAgent = orchDefs.value
    const out: Record<string, StageFlow> = {}
    for (const sid of STAGE_ORDER) {
      const d = detailByStage.value[sid]
      if (!d) continue
      out[sid] = buildStageFlow(
        sid,
        d,
        detailByStage.value,
        defByAgent[`${sid}-agent`] || [],
        names,
        orchVarGraph.value[`${sid}-agent`] || {},
        agentNameMap.value,
      )
    }
    return out
  })

  /** 该 skill 在 prompts/core 里有没有契约文件。目录没取到时返回 true（宁可不标，也不误标）。 */
  function hasContract(agentId: string): boolean {
    if (!promptlessSkills.value.size) return true
    return !promptlessSkills.value.has(agentId.replace(/^skill:/, ''))
  }

  function bump() {
    flowKey.value++
    void load()
  }

  return {
    loading, error, detailByStage, stageErrors, orchDefs, orchVarGraph, stageNames,
    agentNameMap, promptlessSkills, stageRoster,
    flows, load, flowKey, bump, hasContract,
  }
}
