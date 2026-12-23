/**
 * 学习者详情「概念」派生单源（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 *
 * 职责：概念台账 → 概念掌握卡 / 证据概念表 / 信号四档 / 图谱节点对齐。
 * 判据（45% / 80%）与学习端、图谱共用 utils/graphSemantics，不在页面内另写一套。
 *
 * 只做派生，不取数；图谱原始节点由 useLearnerDetail 持有，这里按台账覆盖掌握度。
 */
import { computed, type Ref } from 'vue'
import {
  transferReadinessZh, misconceptionRiskZh,
  type ConceptBarTone, type ConceptLedgerItem,
} from '@/views/admin/learner-profile'
import { panelScopeNote } from '@/views/admin/opsShared'
import { CONCEPT_BAND_LABEL } from '@/utils/conceptBands'
import { conceptBandOf, type ConceptBand } from '@/utils/graphSemantics'
import type { MkGraphConceptFacts, MkGraphNode } from '@/components/mk/MkGraph.vue'
import {
  graphLabelKey, masteryPctOf, masteryTitle, samePathId,
  type Detail, type LdPathOption,
} from './learnerDetailShared'

export interface ConceptBar {
  label: string
  tone: ConceptBarTone
  band: ConceptBand
  readiness: string
  risk: string
  riskTone: 'ok' | 'warn' | 'bad'
  evidenceCount: number
}

/** 概念台账的掌握档位（与图谱/学习端共用 45% / 80% 判据）。
 *  台账 masteryScore 的 0 是「无有效信号」哨兵，先归「待学习」，不按 0 分算成记忆偏弱。 */
export function ledgerBandOf(item: ConceptLedgerItem): ConceptBand {
  const score = Number(item.masteryScore)
  if (!Number.isFinite(score) || score <= 0) return 'unknown'
  return conceptBandOf({
    masteryScore: score,
    extractionCount: Number(item.evidenceCount || 0),
    stability: String(item.familiarity || '').toLowerCase(),
  })
}
export function bandTone(band: ConceptBand): ConceptBarTone {
  return band === 'stable' ? 'ok' : band === 'learning' ? 'warn' : band === 'fragile' ? 'bad' : 'muted'
}

export function useLearnerConcepts(options: {
  rawDetail: Ref<Record<string, unknown> | null>
  graphNodes: Ref<MkGraphNode[]>
  d: Ref<Detail | null>
  scopePathId: Ref<string>
  learnerCurrentPathId: Ref<string>
  pathOptions: Ref<LdPathOption[]>
}) {
  const { rawDetail, graphNodes, d, scopePathId, learnerCurrentPathId, pathOptions } = options

  const knowledgeMemory = computed(() => (rawDetail.value?.knowledgeMemory || null) as Record<string, unknown> | null)
  const allPathsScope = computed(() => panelScopeNote('all-paths'))

  /* ---------- 概念台账（原始，用户级快照） ---------- */
  const conceptLedgerRaw = computed<ConceptLedgerItem[]>(() => {
    const gb = (knowledgeMemory.value as Record<string, unknown> | null)?.globalBackground
    const ledger = (gb && typeof gb === 'object' ? (gb as Record<string, unknown>).conceptLedger : undefined)
    return Array.isArray(ledger) ? (ledger as ConceptLedgerItem[]) : []
  })
  /** 台账是否带路径来源：旧快照没有 sourcePaths——此时不能假装能按路径收窄。 */
  const ledgerHasSourcePaths = computed(() =>
    conceptLedgerRaw.value.some((item) => Array.isArray(item.sourcePaths) && item.sourcePaths.length > 0),
  )
  /** 当前路径的台账：sourcePaths 命中页级路径才保留（同一概念在两条路径都学过 → 两条都保留）。 */
  const conceptLedgerScoped = computed<ConceptLedgerItem[]>(() => {
    const scope = scopePathId.value
    if (!scope || !ledgerHasSourcePaths.value) return conceptLedgerRaw.value
    return conceptLedgerRaw.value.filter((item) => {
      const paths = Array.isArray(item.sourcePaths) ? item.sourcePaths.map(String) : []
      return paths.some((p) => samePathId(p, scope))
    })
  })
  /** 概念卡（概览「概念掌握」、证据「信号与背景」）的卡头元信息（2026-11-29 文案重设计）。 */
  const conceptScopeMeta = computed(() => {
    if (scopePathId.value && ledgerHasSourcePaths.value) {
      if (scopePathId.value === learnerCurrentPathId.value) return panelScopeNote('current-path').label
      const title = pathOptions.value.find((p) => p.id === scopePathId.value)?.title || ''
      return panelScopeNote('path', { pathTitle: title }).label
    }
    return allPathsScope.value.label
  })
  const conceptScopeTitle = computed(() => {
    if (scopePathId.value && ledgerHasSourcePaths.value) {
      return '统计方式：只统计已进入教学的概念。知识图谱另含尚未学习的知识组件，因此图谱的概念数会更大。'
    }
    return '说明：旧快照没有路径来源，概念按学习者统计，不随「路径范围」收窄。'
  })

  /** 概念台账里的概念名（与卡头「N 个概念」同源，保证第四档能与之加总闭合）。 */
  const conceptLedgerLabels = computed<string[]>(() =>
    conceptLedgerScoped.value
      .map((x) => String(x.label || x.conceptKey || ''))
      .filter(Boolean),
  )
  /** 教学基础/反复困惑也是概念名清单：按路径收窄时只保留当前路径台账里出现过的名字。 */
  const scopedLabelSet = computed(() => new Set(conceptLedgerLabels.value.map((n) => n.trim())))
  function conceptLabelInScope(name: string): boolean {
    if (!scopePathId.value || !ledgerHasSourcePaths.value) return true
    return scopedLabelSet.value.has(name.trim())
  }

  /** 该路径自己的教学基础/反复困惑（后端 2026-11-11 按证据行 pathId 收窄）。 */
  const scopedBackground = computed(() => {
    const cp = (knowledgeMemory.value as Record<string, unknown> | null)?.currentPath as Record<string, unknown> | undefined
    const sb = cp?.scopedBackground
    return sb && typeof sb === 'object' ? (sb as Record<string, unknown>) : null
  })

  /** 反复困惑（在哪跌倒）：对话证据提炼的重复误解，概念+复发次数+模式说明 */
  const recurringConfusions = computed<{ label: string; count: number; pattern: string }[]>(() => {
    const scoped = scopedBackground.value
    const raw = scoped && Array.isArray(scoped.recurringConfusions)
      ? scoped.recurringConfusions
      : (() => {
          const gb = (knowledgeMemory.value as Record<string, unknown> | null)?.globalBackground
          if (!gb || typeof gb !== 'object') return []
          const rc = (gb as Record<string, unknown>).recurringConfusions
          return Array.isArray(rc) ? rc : []
        })()
    return (raw as Record<string, unknown>[])
      .map((x) => ({
        label: String(x.label || x.conceptKey || ''),
        count: Number(x.count || 0),
        pattern: String(x.pattern || ''),
      }))
      // 「反复」至少出现 2 次；旧快照曾把只发生 1 次的误解也塞进来，与组名自相矛盾。
      .filter((x) => x.count >= 2)
      // 旧快照没有 scopedBackground 时，只能按台账标签兜底过滤；新快照已由后端按 pathId 收窄。
      .filter((x) => scoped ? true : conceptLabelInScope(x.label))
  })

  const foundations = computed<{ reusable: string[]; blocked: string[] }>(() => {
    const scoped = scopedBackground.value
    if (scoped) {
      return {
        reusable: Array.isArray(scoped.reusableFoundations) ? scoped.reusableFoundations.map(String) : [],
        blocked: Array.isArray(scoped.blockedFoundations) ? scoped.blockedFoundations.map(String) : [],
      }
    }
    const gb = (knowledgeMemory.value as Record<string, unknown> | null)?.globalBackground
    if (!gb || typeof gb !== 'object') return { reusable: [], blocked: [] }
    const o = gb as Record<string, unknown>
    return {
      reusable: (Array.isArray(o.reusableFoundations) ? o.reusableFoundations.map(String) : [])
        .filter(conceptLabelInScope),
      blocked: (Array.isArray(o.blockedFoundations) ? o.blockedFoundations.map(String) : [])
        .filter(conceptLabelInScope),
    }
  })

  /** 概念台账全量（不再截前 24 条）：概览卡已不铺列表，结论行要按全量报数。 */
  const conceptBars = computed<ConceptBar[]>(() => {
    // 2026-11-11：概念条与卡头一起按页级路径收窄（sourcePaths 命中）；旧快照无来源时退回全量。
    const ledger = conceptLedgerScoped.value
    if (ledger.length) {
      return ledger.map((item) => {
        const band = ledgerBandOf(item)
        return {
          label: String(item.label || item.conceptKey || '未命名概念'),
          band,
          tone: bandTone(band),
          readiness: transferReadinessZh(item.transferReadiness),
          risk: misconceptionRiskZh(item.misconceptionRisk),
          riskTone: (String(item.misconceptionRisk || '').toLowerCase() === 'high' ? 'bad' : String(item.misconceptionRisk || '').toLowerCase() === 'medium' ? 'warn' : 'ok') as ConceptBar['riskTone'],
          evidenceCount: Number(item.evidenceCount || 0),
        }
      })
    }
    // 旧快照回退：无 ledger 时按 mastered/struggling/fragile 三组构建
    const c = d.value?.concepts
    if (!c) return []
    const fallback: ConceptBar[] = []
    for (const label of c.mastered || []) fallback.push({ label, band: 'stable', tone: 'ok', readiness: '可迁移', risk: '低', riskTone: 'ok', evidenceCount: 0 })
    for (const label of c.fragile || []) fallback.push({ label, band: 'fragile', tone: 'warn', readiness: '待巩固', risk: '中', riskTone: 'warn', evidenceCount: 0 })
    for (const label of c.struggling || []) fallback.push({ label, band: 'learning', tone: 'bad', readiness: '不宜迁移', risk: '高', riskTone: 'bad', evidenceCount: 0 })
    return fallback
  })

  /** 概览结论与证据四档共用的计数：直接取 conceptBars 的 band。 */
  const conceptBandCounts = computed<Record<ConceptBand, number>>(() => {
    const counts: Record<ConceptBand, number> = { stable: 0, learning: 0, fragile: 0, unknown: 0 }
    for (const c of conceptBars.value) counts[c.band]++
    return counts
  })
  const conceptBandSummary = computed(() => {
    const order: ConceptBand[] = ['stable', 'learning', 'fragile', 'unknown']
    return order
      .filter((band) => conceptBandCounts.value[band] > 0)
      .map((band) => `${conceptBandCounts.value[band]} 个${CONCEPT_BAND_LABEL[band]}`)
      .join('、')
  })
  /** 概念掌握卡的分段条（2026-11-30）：按四档计数画一条极简比例条。 */
  const conceptBandSegments = computed(() => {
    const order: ConceptBand[] = ['stable', 'learning', 'fragile', 'unknown']
    return order
      .filter((band) => conceptBandCounts.value[band] > 0)
      .map((band) => ({ band, count: conceptBandCounts.value[band] }))
  })

  /** 图谱节点详情的概念事实索引（概念名 → 可迁移 / 误解风险 / 证据数）。 */
  const conceptFacts = computed<Record<string, MkGraphConceptFacts>>(() => {
    const out: Record<string, MkGraphConceptFacts> = {}
    for (const c of conceptBars.value) {
      const key = c.label.trim().replace(/\s+/g, ' ')
      if (!key) continue
      out[key] = { readiness: c.readiness, risk: c.risk, riskTone: c.riskTone, evidenceCount: c.evidenceCount }
    }
    return out
  })

  /* ---------- 图谱节点与台账对齐（2026-11-29 跨 Tab 口径统一） ---------- */
  const ledgerByLabel = computed(() => {
    const map = new Map<string, ConceptLedgerItem>()
    for (const item of conceptLedgerScoped.value) {
      const key = graphLabelKey(item.label || item.conceptKey)
      if (key) map.set(key, item)
    }
    return map
  })
  /** 记忆表「掌握度」列与证据 / 图谱同源（2026-12-03）：台账有该概念时一律用台账值。 */
  const ledgerMasteryByLabel = computed(() => {
    const map = new Map<string, number>()
    for (const item of conceptLedgerScoped.value) {
      const key = graphLabelKey(item.label || item.conceptKey)
      const score = Number(item.masteryScore)
      if (key && Number.isFinite(score) && score > 0) map.set(key, score)
    }
    return map
  })
  /** 台账行 → 图节点的掌握字段（图谱接口自带的读数一律不用，以台账为准）。 */
  function ledgerMasteryFields(
    item: ConceptLedgerItem,
    /** 名义上的提取次数：画布节点取图谱接口给的，补出来的节点用台账证据条数兜底 */
    extractionCount = Number(item.evidenceCount || 0),
  ): Pick<MkGraphNode, 'masteryScore' | 'stability' | 'extractionCount'> {
    const score = Number(item.masteryScore)
    const familiarity = String(item.familiarity || '').toLowerCase()
    const measured = Number.isFinite(score) && score > 0
    return {
      masteryScore: measured ? score : null,
      stability: measured && (familiarity === 'stable' || familiarity === 'fragile') ? familiarity : null,
      extractionCount: measured ? extractionCount : 0,
    }
  }

  /** 图谱接口没画、但台账里已经进入教学的概念（2026-12-05 跨 Tab 口径 P0）。 */
  const graphLedgerOnlyNodes = computed<MkGraphNode[]>(() => {
    const ledger = conceptLedgerScoped.value
    if (!ledger.length) return []
    const drawn = new Set(graphNodes.value.map((n) => graphLabelKey(n.label)))
    const out: MkGraphNode[] = []
    for (const item of ledger) {
      const label = graphLabelKey(item.label || item.conceptKey)
      if (!label || drawn.has(label)) continue
      out.push({
        id: `ledger:${graphLabelKey(item.conceptKey) || label}`,
        label,
        level: 'kc',
        taxonomy: null,
        lastSeenAt: null,
        practice: null,
        ...ledgerMasteryFields(item),
      })
    }
    return out
  })

  const graphViewNodes = computed<MkGraphNode[]>(() => {
    const map = ledgerByLabel.value
    const drawn = graphNodes.value.map((node) => {
      const item = map.get(graphLabelKey(node.label))
      /* 2026-11-30：台账没有这个节点，它就是「还没进入教学」——不能再把图谱接口
         自带的 masteryScore/stability 原样透出。未进入教学 = 未测量，两个字段一律 null。 */
      if (!item) return { ...node, masteryScore: null, stability: null, extractionCount: 0 }
      return { ...node, ...ledgerMasteryFields(item, node.extractionCount ?? 0) }
    })
    return [...drawn, ...graphLedgerOnlyNodes.value]
  })
  /** 图谱里尚未进入教学台账的概念数（通常是路径的知识组件）。 */
  const graphOnlyCount = computed(() => {
    if (!graphNodes.value.length) return 0
    const known = ledgerByLabel.value
    return graphNodes.value.filter((n) => !known.has(graphLabelKey(n.label))).length
  })
  /** 图谱卡头的「已进入教学」数（2026-12-05 跨 Tab 口径统一）。 */
  const graphEnteredCount = computed(() => conceptBars.value.length)
  /** 卡头要披露的缺口：台账里已进入教学、图谱接口却没画出、由前端补成无边节点的数量。 */
  const graphBackfilledCount = computed(() => graphLedgerOnlyNodes.value.length)
  const graphCountTitle = computed(() => {
    const parts = ['「已进入教学」与概览、证据同源，只统计已进入教学的清单里的概念。']
    if (graphOnlyCount.value) parts.push(`图谱另含 ${graphOnlyCount.value} 个尚未进入教学的组成部分，不计入掌握档位。`)
    if (graphBackfilledCount.value) {
      parts.push(`其中 ${graphBackfilledCount.value} 个概念图谱接口没有返回连线，已按教学清单补成无关联节点，掌握度仍按清单读数显示。`)
    }
    return parts.join('')
  })

  /** 证据页「概念与证据表」：优先 ledger（evidenceCount），回退 conceptStates（masteryScore 归一化）。 */
  const conceptStats = computed<{ label: string; count: number; tone: ConceptBarTone; width: number; masteryPct: number | null; lastSeenAt: string | null }[]>(() => {
    const km = knowledgeMemory.value as Record<string, unknown> | null
    // 2026-11-11：与概念信号口径一致，按当前路径的 sourcePaths 收窄。
    const ledger = conceptLedgerScoped.value
    if (ledger.length) {
      const max = Math.max(1, ...ledger.map((i) => Number(i.evidenceCount || 0)))
      return ledger
        .map((item) => ({
          label: String(item.label || item.conceptKey || '未命名概念'),
          count: Number(item.evidenceCount || 0),
          tone: bandTone(ledgerBandOf(item)),
          /* 数值掌握度（2026-11-09 补）：三档 familiarity 看不出「0.9 掉到 0.35」的退化。 */
          masteryPct: masteryPctOf(item),
          /* 2026-12-06：台账带的 lastSeenAt——补一列「最近证据」既填掉空带，也回答「这条数是什么时候的」。 */
          lastSeenAt: typeof item.lastSeenAt === 'string' && item.lastSeenAt ? item.lastSeenAt : null,
          /* 0 条就画 0 宽：原先给 8% 的「可见性下限」，于是标着「暂无」的四行各挂一小截有色条。 */
          width: Number(item.evidenceCount || 0) > 0
            ? Math.max(8, Math.round((Number(item.evidenceCount || 0) / max) * 100))
            : 0,
        }))
        .sort((a, b) => (b.count > 0 ? 1 : 0) - (a.count > 0 ? 1 : 0) || b.count - a.count || a.label.localeCompare(b.label, 'zh'))
    }
    const states = (km?.currentPath as Record<string, unknown> | undefined)?.conceptStates
    if (Array.isArray(states) && states.length) {
      const max = Math.max(1, ...(states as { masteryScore?: number }[]).map((s) => Number(s.masteryScore || 0) * 100))
      return (states as { label?: string; masteryScore?: number }[])
        .map((s) => ({
          label: String(s.label || '未命名概念'),
          count: Math.round(Number(s.masteryScore || 0) * 100),
          tone: 'muted' as ConceptBarTone,
          // 老快照回退：0 同样是「无信号」哨兵（与台账口径一致），不显示成「掌握 0%」
          masteryPct: Number(s.masteryScore || 0) > 0 ? Math.round(Number(s.masteryScore) * 100) : null,
          lastSeenAt: null,
          width: Math.max(8, Math.round((Number(s.masteryScore || 0) * 100 / max) * 100)),
        }))
    }
    return []
  })

  /* ---------- 信号四档（学没学会） ---------- */
  /** 信号三档原始数组（globalSignals 三组概念名） */
  const signalTiers = computed<Record<'mastered' | 'struggling' | 'fragile', string[]>>(() => {
    const gs = (knowledgeMemory.value as Record<string, unknown> | null)?.globalSignals
    const o = (gs && typeof gs === 'object' ? gs : {}) as Record<string, unknown>
    const arr = (k: string): string[] => {
      const v: unknown = o[k]
      return Array.isArray(v) ? v.map(String) : []
    }
    return { mastered: arr('masteredConcepts'), struggling: arr('strugglingConcepts'), fragile: arr('fragileConcepts') }
  })

  /** 信号四档（学没学会）：直接复用 conceptBars 的 band（45% / 80% 判据，与图谱、学习端同源）。
   *
   *  名字与图谱四档同源（utils/conceptBands）：键名仍是 mastered/struggling/fragile（点的颜色按它走），
   *  但**叫法**不再自造一套。清单外标签仍单独列 `outside`，不静默丢掉。 */
  const signalTierRows = computed(() => {
    const bars = conceptBars.value
    const ledgerSet = new Set(bars.map((b) => b.label.trim()))
    const byBand = (band: ConceptBand) => bars.filter((b) => b.band === band).map((b) => b.label)
    // 清单外标签没有路径归属：按路径收窄时不猜它属于哪条路径，一律不展示（脚注也随之消失）。
    const pathScoped = !!scopePathId.value && ledgerHasSourcePaths.value
    const outside = pathScoped ? [] : [
      ...signalTiers.value.mastered,
      ...signalTiers.value.struggling,
      ...signalTiers.value.fragile,
    ].filter((n) => n.trim() && !ledgerSet.has(n.trim()))
    return [
      { key: 'mastered', label: CONCEPT_BAND_LABEL.stable, n: byBand('stable').length, names: byBand('stable') },
      { key: 'struggling', label: CONCEPT_BAND_LABEL.learning, n: byBand('learning').length, names: byBand('learning') },
      { key: 'fragile', label: CONCEPT_BAND_LABEL.fragile, n: byBand('fragile').length, names: byBand('fragile') },
      { key: 'untouched', label: CONCEPT_BAND_LABEL.unknown, n: byBand('unknown').length, names: byBand('unknown') },
      { key: 'outside', label: '不在概念清单', n: outside.length, names: outside },
    ]
  })

  const sigHeadMeta = computed<string | null>(() => {
    // 卡头计数与下面的四档同源：按路径收窄后不能再报全局台账条数。
    const ledger = conceptBars.value.length
    return ledger ? `${ledger} 个已进入教学` : null
  })

  /** 概念信号脚注：只披露读者需要知道的那一件异常——有标签不在卡头的概念清单里时点名它们。 */
  const signalTierFoot = computed(() => {
    const outside = signalTierRows.value.find((t) => t.key === 'outside')
    if (!outside || !outside.names.length) return ''
    return `另有 ${outside.n} 个标签不在当前概念清单里、未计入：${outside.names.join('、')}`
  })

  /* 概念与证据轻表格（2026-12-03）：状态 / 掌握度 / 证据条数放在同一行，按风险排序。 */
  const conceptStatusByLabel = computed(() => {
    const map = new Map<string, { key: string; label: string }>()
    for (const t of signalTierRows.value) {
      for (const n of t.names) map.set(n.trim(), { key: t.key, label: t.label })
    }
    return map
  })
  const conceptEvidenceRows = computed(() => conceptStats.value
    .map((c) => {
      const st = conceptStatusByLabel.value.get(c.label.trim())
      return { ...c, statusKey: st?.key ?? 'untouched', statusLabel: st?.label ?? CONCEPT_BAND_LABEL.unknown }
    })
    .sort((a, b) => {
      const rank = (k: string) => k === 'fragile' ? 0 : k === 'struggling' ? 1 : k === 'untouched' ? 2 : 3
      return rank(a.statusKey) - rank(b.statusKey)
        || a.count - b.count
        || (a.masteryPct ?? 101) - (b.masteryPct ?? 101)
        || a.label.localeCompare(b.label, 'zh')
    }))

  const milestoneTasks = computed<{ done: number; total: number } | null>(() => {
    const km = knowledgeMemory.value as Record<string, unknown> | null
    const p = (km?.currentPath as Record<string, unknown> | undefined)?.progress as Record<string, unknown> | undefined
    const total = Number(p?.totalTasksInMilestone || 0)
    const done = Number(p?.completedTasksInMilestone ?? 0)
    return total > 0 ? { done, total } : null
  })

  return {
    knowledgeMemory, allPathsScope,
    conceptLedgerRaw, ledgerHasSourcePaths, conceptLedgerScoped,
    conceptScopeMeta, conceptScopeTitle, conceptLedgerLabels, scopedLabelSet, conceptLabelInScope,
    scopedBackground, recurringConfusions, foundations,
    conceptBars, conceptBandCounts, conceptBandSummary, conceptBandSegments,
    conceptFacts, signalTiers, signalTierRows, sigHeadMeta, signalTierFoot,
    conceptStats, conceptStatusByLabel, conceptEvidenceRows, milestoneTasks,
    ledgerByLabel, ledgerMasteryByLabel, ledgerMasteryFields,
    graphLedgerOnlyNodes, graphViewNodes, graphOnlyCount, graphEnteredCount,
    graphBackfilledCount, graphCountTitle,
    masteryTitle,
  }
}
