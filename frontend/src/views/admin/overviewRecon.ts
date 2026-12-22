/** R16 总览 caller_abort 口径统一：逐行对账、Top5 表尾说明与失败待办（从 Overview.vue 拆出）。 */
import { computed, type Ref } from 'vue'
export interface TopSkillReconInput { calls: number; rawCalls?: number; aborted?: number; upstreamFailed?: number }

/** 逐行对账文案：原始调用 = 有效调用 + 中止 + 上游失败；旧快照无 rawCalls 不编造。 */
export function topSkillRecon(s: TopSkillReconInput): string {
  if (s.rawCalls == null || s.rawCalls === s.calls) return ''
  const parts = [`原始 ${s.rawCalls} = 有效 ${s.calls}`]
  if (s.aborted) parts.push(`中止 ${s.aborted}`)
  if (s.upstreamFailed) parts.push(`上游 ${s.upstreamFailed}`)
  return parts.join(' + ')
}

export interface UsageReconInput {
  calls7d?: number; effectiveCalls7d?: number; aborted7d?: number; upstreamFailed7d?: number
  /** R18：Skill 目录全量（非虚拟 × 本地 7 日桶 × 目录内 Skill），与 Skill 目录页累加同源 */
  skillCalls7d?: number; skillEffectiveCalls7d?: number; skillAborted7d?: number
  skillUpstreamFailed7d?: number; skillFailed7d?: number; skillCount7d?: number
}

/** Top5 表尾口径行：规则 + 近 7 天全量对账，保证 18 vs 8/3 这类差异在页面上当场可算。 */
export function buildTopSkillsBasisNote(u: UsageReconInput | null | undefined): string {
  if (!u) return ''
  const parts = ['有效调用 = 原始 − 调用方中止 − 上游失败；失败与失败率按有效调用计（与 Skill 目录/详情同一口径：非虚拟账号 · 本地 7 个自然日）']
  /* R18：优先用 Skill 目录全量（与目录页累加相等）；旧快照没有该组字段时才退回业务层全量。 */
  if (u.skillCalls7d != null && u.skillEffectiveCalls7d != null && u.skillAborted7d != null) {
    const up = u.skillUpstreamFailed7d ?? 0
    const count = u.skillCount7d != null ? `${u.skillCount7d} 个 ` : ''
    parts.push(`近 7 天 Skill 目录全量（${count}Skill，不含 path-agent 等编排器）：原始 ${u.skillCalls7d} = 有效 ${u.skillEffectiveCalls7d} + 中止 ${u.skillAborted7d}${up ? ` + 上游 ${up}` : ''}`)
  } else if (u.effectiveCalls7d != null && u.aborted7d != null) {
    const up = u.upstreamFailed7d ?? 0
    parts.push(`近 7 天业务层全量（非虚拟账号，含编排器等非 Skill 调用方）：原始 ${u.calls7d} = 有效 ${u.effectiveCalls7d} + 中止 ${u.aborted7d}${up ? ` + 上游 ${up}` : ''}`)
  }
  return parts.join('。')
}

export interface FailureTodoInput {
  todayFailed: number; failed7d: number; logFailed7d?: number; aborted7d: number; upstreamFailed7d: number
  rawFailed7d: number; failingTopSkillCount: number; onToday: () => void; onJump: () => void
}

export function buildFailureTodo(i: FailureTodoInput) {
  if (!(i.failed7d > 0 || i.todayFailed > 0)) return null
  const parts: string[] = []
  if (i.todayFailed > 0) parts.push(`今日失败 ${i.todayFailed} 次`)
  if (i.logFailed7d != null && i.logFailed7d > 0) parts.push(`近 7 天日志失败 ${i.logFailed7d} 次`, ...(i.failed7d > 0 && i.failed7d !== i.logFailed7d ? [`业务层有效失败 ${i.failed7d} 次`] : []))
  else if (i.failed7d > 0) parts.push(`近 7 天失败 ${i.failed7d} 次`)
  if (i.aborted7d > 0 || i.upstreamFailed7d > 0) {
    const extra: string[] = []
    if (i.aborted7d > 0) extra.push(`中止 ${i.aborted7d}`)
    if (i.upstreamFailed7d > 0) extra.push(`上游 ${i.upstreamFailed7d}`)
    parts.push(`另${extra.join(' / ')} 不计失败`)
  }
  if (i.failingTopSkillCount > 0) parts.push(`Top 5 中 ${i.failingTopSkillCount} 个 Skill 有失败`)
  const text = parts.join(' · ')
  return {
    key: 'failures',
    text,
    main: text,
    title: i.logFailed7d === undefined
      ? `按非虚拟账号统计（含测试/审计账号），且只数 Skill/Agent 执行（不含网关层）：${text}。有效失败已剔除调用方中止与上游失败；点击落到执行日志的失败筛选（原始口径，含中止/上游），总数会更多`
      : `近 7 天日志失败 ${i.logFailed7d} 次 = 执行日志「近 7 天 + 仅失败」全体（同窗日志的失败共 ${i.logFailed7d} 次，另含虚拟学习者与网关层记录，含调用方中止与上游失败）；其中业务层有效失败 ${i.failed7d} 次 = 非虚拟账号且不含网关，并剔除调用方中止 ${i.aborted7d} 次、上游失败 ${i.upstreamFailed7d} 次后仍失败（原始业务失败 ${i.rawFailed7d} 次）。点击落执行日志失败筛选（执行日志按原始失败，含中止/上游）`,
    tone: (i.todayFailed > 0 ? 'bad' : 'warn') as 'bad' | 'warn',
    actLabel: '去排查',
    action: i.todayFailed > 0 ? i.onToday : i.onJump,
  }
}

export interface UsageFailureShape { usage?: { failed7d?: number; rawFailed7d?: number; aborted7d?: number; upstreamFailed7d?: number } }
/** failed7d 现为有效失败；原始业务失败 = 有效失败 + 中止 + 上游失败（缺 raw 时相加）。 */
export function usageFailureCounts(data: Ref<UsageFailureShape | null | undefined>) {
  const failed7d = computed(() => Number(data.value?.usage?.failed7d ?? 0))
  const aborted7d = computed(() => Number(data.value?.usage?.aborted7d ?? 0))
  const upstreamFailed7d = computed(() => Number(data.value?.usage?.upstreamFailed7d ?? 0))
  const rawFailed7d = computed(() => {
    const raw = data.value?.usage?.rawFailed7d
    return typeof raw === 'number' ? raw : failed7d.value + aborted7d.value + upstreamFailed7d.value
  })
  return { failed7d, aborted7d, upstreamFailed7d, rawFailed7d }
}
