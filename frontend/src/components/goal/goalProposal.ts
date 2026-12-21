/**
 * 目标确认方案：C 端确认弹窗与管理台右栏共用的数据结构与归一化。
 *
 * 2026-12-05 抽取：此前这套映射写在 `views/learner/useGoalLive.ts` 的 proposal computed 里，
 * 管理台右栏又手写了一份「单次时长 / 材料 / 可交付 / 边界」的扁平字段。两端各读一份
 * 同名字段，结构一旦变化就开始漂移。这里只保留一份「原始 confirmedProposal → 展示结构」
 * 的映射，C 端与后台都从这里取。
 */

export interface GoalProposal {
  outcome: string
  stages: string[]
  stageCount: number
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
  if (!problem && !outcome && stages.length === 0) return null
  return { outcome, stages, stageCount }
}

/**
 * 阶段前缀结束位置：优先冒号（「标签：描述」），但模型也常写成「标签 — 描述」
 * 「标签｜描述」「标签 · 描述」或「一、描述 / 第 4 阶段 描述」。R14 走查发现第 4 项
 * 只因为没写冒号就丢了加粗前缀——这里把所有前缀写法统一识别，面板再无前缀时用序号兜底。
 */
function stagePrefixEnd(text: string): number {
  const colon = text.search(/[：:]/)
  if (colon > 0) return colon + 1
  // 强枚举前缀：第 4 阶段 / 阶段四 / Part 1 / Day 2（可接任意分隔或空白）
  const strongEnum = text.match(
    /^(?:第[一二三四五六七八九十百\d]+(?:阶段|步|站|周|天|部分|模块)?|阶段[一二三四五六七八九十百\d]+|模块[一二三四五六七八九十百\d]+|Part\s*\d+|Unit\s*\d+|Day\s*\d+)\s*(?:[、.．)）｜|·—–-]+\s*|\s+)/
  )
  if (strongEnum && strongEnum[0].length < text.length) return strongEnum[0].length
  // 纯数字/中文序号前缀只认「一、」「1.」「1）」这类，避免把「19—20世纪」误当序号
  const numberEnum = text.match(/^(?:[一二三四五六七八九十]+|\d+)\s*[、.．)）]\s*/)
  if (numberEnum && numberEnum[0].length < text.length) return numberEnum[0].length
  // 标签分隔符：短标签（≤16 字、不含句读）后接 ｜/·/—/→ 再跟描述
  const labelPrefix = text.match(/^([^，。；！？,.;!?\n]{1,16}?)([｜|·]|\s[—–-]{1,2}\s|——|→)\s*/)
  if (labelPrefix && labelPrefix[0].length < text.length) return labelPrefix[0].length
  return 0
}

/** 阶段文案拆「前缀 / 描述」两档字重；没有任何可识别前缀时返回空串，由面板用序号兜底。 */
export function stageHead(stage: string): string {
  const text = String(stage ?? '')
  const end = stagePrefixEnd(text)
  return end > 0 ? text.slice(0, end) : ''
}

export function stageTail(stage: string): string {
  const text = String(stage ?? '')
  const end = stagePrefixEnd(text)
  return end > 0 ? text.slice(end) : text
}
