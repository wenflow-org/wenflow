/**
 * 字段流转 · 编排器概览的读数与节点数对账（R18 2026-12-22）。
 * 从 Orchestrator.vue 抽出：该页已登记 filesize 棘轮（只许下降），新增逻辑放这里。
 *
 * 口径：阶段脉搏 = 非虚拟账号 × 本地 7 个自然日 × 业务层；calls 为有效调用，
 * rawCalls = calls + aborted + upstreamFailed；与总览 Top5 / Skill 目录同源（后端 stage-pulse）。
 * 加载中/失败是独立状态：绝不回落成 0。
 */
import { ref } from 'vue'
import { adminFieldRoutingsApi } from '@/api/adminApi'

export interface StagePulse {
  calls: number
  failed: number
  aborted: number
  upstreamFailed: number
  rawCalls: number
  lastAt: string | null
}

export function useStagePulse() {
  const stagePulse = ref<Record<string, StagePulse>>({})
  const stagePulseDays = ref(7)
  const stagePulseLoading = ref(true)
  const stagePulseFailed = ref(false)
  let seq = 0
  async function loadStagePulse() {
    const mine = ++seq
    stagePulseLoading.value = true
    stagePulseFailed.value = false
    try {
      const res = await adminFieldRoutingsApi.getStagePulse(stagePulseDays.value)
      if (mine !== seq) return
      const data = res.data?.data as { days?: number; stages?: Record<string, StagePulse> } | undefined
      stagePulse.value = data?.stages || {}
      if (data?.days) stagePulseDays.value = data.days
    } catch {
      if (mine !== seq) return
      stagePulseFailed.value = true
      stagePulse.value = {}
    } finally {
      if (mine === seq) stagePulseLoading.value = false
    }
  }
  /** 没有数据/失败时返回 null，由模板渲染占位而不是假 0。 */
  function pulseOf(stageId: string): StagePulse | null {
    return stagePulse.value[stageId] || null
  }
  function pulseHasFailure(stageId: string): boolean {
    if (stagePulseLoading.value || stagePulseFailed.value) return false
    return (pulseOf(stageId)?.failed || 0) > 0
  }
  /** 卡片上的可见读数：加载中 / 失败 / 无该阶段数据都用文字占位，不显示 0。 */
  function pulseLabel(stageId: string): string {
    if (stagePulseLoading.value) return `近 ${stagePulseDays.value} 天 读取中…`
    if (stagePulseFailed.value) return `近 ${stagePulseDays.value} 天 —`
    const p = pulseOf(stageId)
    if (!p) return `近 ${stagePulseDays.value} 天 —`
    return `近 ${stagePulseDays.value} 天 ${p.calls} 次`
  }
  function pulseTitle(stageId: string): string {
    if (stagePulseLoading.value) return `正在读取近 ${stagePulseDays.value} 天调用量…`
    if (stagePulseFailed.value) return '阶段调用量读取失败，数字暂缺（不是 0）；可用顶栏刷新重试'
    const p = pulseOf(stageId)
    if (!p) return `近 ${stagePulseDays.value} 天暂无该阶段调用记录`
    const lines = [`近 ${stagePulseDays.value} 天有效调用 ${p.calls} 次（原始 ${p.rawCalls} = 有效 ${p.calls} + 中止 ${p.aborted} + 上游失败 ${p.upstreamFailed}）`]
    if (p.calls > 0) {
      const rate = Math.round((p.failed / p.calls) * 100)
      lines.push(p.failed ? `其中有效失败 ${p.failed} 次（${rate}%，失败率按有效调用计）` : '有效失败 0 次')
    }
    if (p.lastAt) {
      const d = new Date(p.lastAt)
      lines.push(`最近一次：${d.toLocaleString('zh-CN', { hour12: false })}`)
    }
    lines.push('口径：非虚拟账号 · 本地 7 个自然日 · 业务层；与总览 Top5 / Skill 目录同源')
    return lines.join('\n')
  }
  return { stagePulse, stagePulseDays, stagePulseLoading, stagePulseFailed, loadStagePulse, pulseOf, pulseHasFailure, pulseLabel, pulseTitle }
}

export interface NodeCountRecon {
  mounted: number
  directory: number
  shared: number
  orchestratorOnly: string[]
  directoryOnly: string[]
}

/** 编排节点（阶段挂载 Skill 按 id 去重）与 Skill 目录（liveSkillProfiles）逐 id 对账。 */
export function buildSkillCountRecon(mountedIds: Set<string>, directoryIds: Iterable<string>): NodeCountRecon {
  const directory = new Set(directoryIds)
  const shared = [...mountedIds].filter((id) => directory.has(id))
  const orchestratorOnly = [...mountedIds].filter((id) => !directory.has(id)).sort()
  const directoryOnly = [...directory].filter((id) => !mountedIds.has(id)).sort()
  return { mounted: mountedIds.size, directory: directory.size, shared: shared.length, orchestratorOnly, directoryOnly }
}

export function skillCountNoteOf(r: NodeCountRecon): string {
  if (!r.directory) {
    return `编排节点按阶段挂载去重 ${r.mounted} 个（与拓扑 / 字段目录同一份名册）；Skill 目录尚未加载。`
  }
  const parts = [`编排节点按阶段挂载去重 ${r.mounted} 个（与拓扑 / 字段目录同一份名册）`, `Skill 目录 ${r.directory} 个 = 共同 ${r.shared}`]
  if (r.directoryOnly.length) parts.push(`+ 目录内未挂载 Skill ${r.directoryOnly.length}（${r.directoryOnly.join('、')}）`)
  if (r.orchestratorOnly.length) parts.push(`；编排另有 ${r.orchestratorOnly.length} 个不在目录（${r.orchestratorOnly.join('、')}）`)
  return `${parts.join(' ')}。两处按同一套 skill id 去重。`
}

export function skillKpiTitleOf(r: NodeCountRecon, stageCount: number): string {
  return `${skillCountNoteOf(r)} 当前 ${stageCount} 个阶段；阶段页签上的「N 个」是该阶段挂载数（可跨阶段同 id，合计按 id 去重）。`
}

/** 抽屉 KPI：加载中/失败返回 —（不把未加载当 0）；成功率按有效调用计。 */
export function pulseSuccessRateOf(pulse: StagePulse | null | undefined, loading?: boolean, failed?: boolean): string {
  if (loading || failed) return '—'
  const calls = pulse?.calls ?? 0
  if (!calls) return '—'
  const ok = Math.max(0, calls - (pulse?.failed ?? 0))
  return `${Math.round((ok / calls) * 100)}%`
}

export function pulseCallsTextOf(pulse: StagePulse | null | undefined, loading?: boolean, failed?: boolean): string {
  if (loading) return '读取中…'
  if (failed) return '—'
  return pulse ? String(pulse.calls) : '—'
}