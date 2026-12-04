/**
 * 目标确认方案：C 端确认弹窗与管理台右栏共用的数据结构与归一化。
 *
 * 2026-12-05 抽取：此前这套映射写在 `views/v2/useGoalLive.ts` 的 proposal computed 里，
 * 管理台右栏又手写了一份「单次时长 / 材料 / 可交付 / 边界」的扁平字段。两端各读一份
 * 同名字段，结构一旦变化就开始漂移。这里只保留一份「原始 confirmedProposal → 展示结构」
 * 的映射，C 端与后台都从这里取。
 */

export interface GoalProposalProbe {
  probeId: string
  targetConcept: string
  question: string
  options: Array<{ id: string; text: string }>
}

export interface GoalProposal {
  outcome: string
  stages: string[]
  stageCount: number
  probes: GoalProposalProbe[]
}

/* 占位值判据：必须是「整个值就是占位符」才过滤，不能命中正文里的普通词。 */
const INVALID_PATTERN = /^(?:待确认|待收集|未知|尚未(?:确定|提供)?|不确定|暂无|没有发现|未提供|unknown|n\/?a)[\s。.!！?？]*$/i

function pickText(...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const t = c.trim()
      if (t && !INVALID_PATTERN.test(t)) return t
    }
  }
  return ''
}

function toList(input: unknown): string[] {
  if (!input) return []
  const arr = Array.isArray(input) ? input : [input]
  const out: string[] = []
  for (const item of arr) {
    if (typeof item === 'string') {
      const t = item.trim()
      if (t && !INVALID_PATTERN.test(t) && !out.includes(t)) out.push(t)
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>
      const t = pickText(obj.title, obj.name, obj.stage, obj.label, obj.summary, obj.description)
      if (t && !out.includes(t)) out.push(t)
    }
  }
  return out
}

function toProbes(raw: unknown): GoalProposalProbe[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((p: Record<string, unknown>) => {
      const options = Array.isArray(p?.options)
        ? p.options.map((o: Record<string, unknown>) => ({
            id: typeof o?.id === 'string' ? o.id : '',
            text: typeof o?.text === 'string' ? o.text : String(o?.text ?? ''),
          })).filter((o) => o.id && o.text)
        : []
      if (!options.length) return null
      return {
        probeId: typeof p?.probeId === 'string' ? p.probeId : '',
        targetConcept: typeof p?.targetConcept === 'string' ? p.targetConcept : '',
        question: typeof p?.question === 'string' ? p.question : '',
        options,
      }
    })
    .filter((p): p is GoalProposalProbe => !!p && !!p.probeId && !!p.question)
    .slice(0, 2)
}

/**
 * 原始 confirmedProposal（goal-conversation ext / collectedData）→ 确认面板结构。
 * `understanding` 只在原始提案缺字段时兜底，与 C 端历史口径保持一致。
 */
export function normalizeGoalProposal(raw: unknown, understanding?: Record<string, unknown> | null): GoalProposal | null {
  const cp = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!cp) return null
  const u = (understanding && typeof understanding === 'object' ? understanding : {}) as Record<string, unknown>
  const problem = pickText(
    cp.real_problem, cp.problem,
    u.real_problem, u.pain_points, u.surface_goal
  )
  const outcome = pickText(
    cp.first_deliverable, cp.expected_outcome, cp.outcome,
    (u.success_criteria as Record<string, unknown> | undefined)?.observable_result
  )
  const plannedMilestones = typeof cp.plannedMilestones === 'number' ? cp.plannedMilestones : null
  const previewStages = toList(cp.previewStages)
  const stages = (previewStages.length ? previewStages : toList(cp.key_stages ?? cp.stages ?? cp.outline))
    .slice(0, plannedMilestones ?? 6)
  const stageCount = plannedMilestones ?? stages.length
  const probes = toProbes(cp.prerequisiteDiagnostics ?? cp.prerequisite_diagnostics ?? cp.prerequisite_diagnostics_list)
  if (!problem && !outcome && stages.length === 0) return null
  return { outcome, stages, stageCount, probes }
}

/** 阶段文案拆「标签：描述」两档字重；没有冒号时整句归描述。 */
export function stageHead(stage: string): string {
  const text = String(stage ?? '')
  const i = text.search(/[：:]/)
  return i > 0 ? text.slice(0, i + 1) : ''
}

export function stageTail(stage: string): string {
  const text = String(stage ?? '')
  const i = text.search(/[：:]/)
  return i > 0 ? text.slice(i + 1) : text
}
