/**
 * 学习者详情「记忆与调度」FSRS 普查表派生（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 *
 * 职责：memory_traces → 行（掌握度按概念台账对齐、FSRS 到期三态、未初始化压尾）、
 * 视角分档、列头排序与空态说明。调度面板仍由 MemoryReview 子组件承担。
 */
import { computed, ref, type Ref } from 'vue'
import { timeAgo, type MemoryTraceRow } from '@/views/admin/live'
import { panelScopeNote } from '@/views/admin/opsShared'
import type { ConceptLedgerItem } from '@/views/admin/learner-profile'
import { useTableSort } from '@/views/admin/useTableSort'
import {
  MEM_STATE_HINT, absTime, dayIndexFromToday, dueText, graphLabelKey,
  type LdPathOption,
} from './learnerDetailShared'

/** FSRS 普查表行（供客户端排序取数；其余字段与模板同源） */
export interface MemoryRow {
  key: string
  label: string
  mastery: number | null
  masteryTone: 'ok' | 'warn' | 'bad' | undefined
  strength: number | null
  barTone: 'ok' | 'warn' | 'bad' | undefined
  strengthTitle: string
  tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted'
  stateText: string
  stateKey: string
  stateTitle: string
  uninit: boolean
  overdue: boolean
  due: string
  dueAbs: string
  dueTs: number | null
  extract: string
  extractCount: number
  seenAbs: string
}

/* 视角：分档计数从行派生；只有出现的档位才给 chips（+ 全部） */
const MEM_STATE_ORDER: Array<{ key: Exclude<'all' | 'due' | 'today' | 'ok' | 'shaky' | 'weak' | 'learning' | 'uninit', 'all'>; label: string; title: string }> = [
  { key: 'due', label: '待复习', title: MEM_STATE_HINT.due },
  { key: 'today', label: '今日到期', title: MEM_STATE_HINT.today },
  { key: 'ok', label: '稳固', title: MEM_STATE_HINT.ok },
  { key: 'shaky', label: '把握不足', title: MEM_STATE_HINT.shaky },
  { key: 'learning', label: '学习中', title: MEM_STATE_HINT.learning },
  { key: 'weak', label: '薄弱', title: MEM_STATE_HINT.weak },
  { key: 'uninit', label: '未初始化', title: MEM_STATE_HINT.uninit },
]
const MEM_STATE_RANK: Record<string, number> = { due: 0, today: 1, ok: 2, shaky: 3, learning: 4, weak: 5, uninit: 6 }

export function useLearnerMemory(options: {
  memoryTraces: Ref<MemoryTraceRow[]>
  conceptLedgerScoped: Ref<ConceptLedgerItem[]>
  ledgerHasSourcePaths: Ref<boolean>
  ledgerMasteryByLabel: Ref<Map<string, number>>
  scopedLabelSet: Ref<Set<string>>
  scopePathId: Ref<string>
  learnerCurrentPathId: Ref<string>
  pathOptions: Ref<LdPathOption[]>
  allPathsScope: Ref<{ label: string; title: string }>
}) {
  const {
    memoryTraces, conceptLedgerScoped, ledgerHasSourcePaths, ledgerMasteryByLabel,
    scopedLabelSet, scopePathId, learnerCurrentPathId, pathOptions, allPathsScope,
  } = options

  const memoryPaneRows = computed<MemoryRow[]>(() => {
    const rows = memoryTraces.value.map((t) => {
      const strength = t.retrievability != null ? Math.round(t.retrievability * 100) : null
      /* 掌握度：台账优先（与证据/图谱同源）；台账整体缺失的旧快照才回退 traces 的 FSRS 值 */
      const ledgerKey = graphLabelKey(t.label || t.conceptKey)
      const ledgerMastery = ledgerMasteryByLabel.value.get(ledgerKey)
      const mastery = conceptLedgerScoped.value.length
        ? (ledgerMastery != null ? Math.round(ledgerMastery * 100) : null)
        : (t.masteryScore != null ? Math.round(t.masteryScore * 100) : null)
      const masteryTone: 'ok' | 'warn' | 'bad' | undefined =
        mastery == null ? undefined : mastery < 40 ? 'bad' : mastery < 80 ? 'warn' : 'ok'
      const dueTs = t.dueAt ? new Date(t.dueAt).getTime() : null
      const dueDay = dayIndexFromToday(dueTs)
      const overdue = dueDay != null && dueDay < 0
      /* 「今天到期」= 到期日就是今天，**与当前时刻是否已过无关**（P0-2）。 */
      const dueToday = dueDay === 0
      /* 无记忆记录（extractionCount=0 且没有 FSRS 稳定性/上次复习）→ 排版期状态没有意义（P0-2）。 */
      const neverSeen = strength == null && t.extractionCount === 0
      let state: { text: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted' }
      /* 状态判定顺序（P0-2/P0-3）：
         ① 未初始化优先——没有回忆记录就没有排期；
         ② 掌握度下限——掌握度 < 40 的概念即便 FSRS 强度很高也不标「稳固」。 */
      if (neverSeen) state = { text: '未初始化', tone: 'muted' }
      else if (overdue) state = { text: '待复习', tone: 'warn' }
      else if (dueToday) state = { text: '今日到期', tone: 'warn' }
      else if (strength == null) state = { text: '未初始化', tone: 'muted' }
      else if (strength < 50) state = { text: '薄弱', tone: 'bad' }
      else if (strength < 80) state = { text: '学习中', tone: 'info' }
      else if (mastery != null && mastery < 40) state = { text: '把握不足', tone: 'warn' }
      else state = { text: '稳固', tone: 'ok' }
      const barTone: 'ok' | 'warn' | 'bad' | undefined =
        strength == null ? undefined : strength < 40 ? 'bad' : strength < 80 ? 'warn' : 'ok'
      /* 强度格 title 带出 FSRS 内部量（后端 stability/difficulty 一直有值但从未消费）。 */
      const fsrsBits: string[] = []
      if (strength != null) fsrsBits.push(`可提取率 ${strength}%（现在能想起的概率）`)
      if (t.fsrsStability != null) fsrsBits.push(`稳定性 ${Number(t.fsrsStability).toFixed(1)} 天（记忆衰减到 90% 可提取所需天数）`)
      if (t.fsrsDifficulty != null) fsrsBits.push(`难度 ${Number(t.fsrsDifficulty).toFixed(1)}（1-10，越高越难记）`)
      const strengthTitle = fsrsBits.length
        ? `记忆强度：${fsrsBits.join(' · ')}。分档：≥80 稳固 / 50-79 学习中 / <50 薄弱`
        : '系统尚未算出该知识点的记忆强度'
      const extract = t.extractionCount > 0
        ? `${t.extractionCount} 次${t.lastSeenAt ? ` · 最近 ${timeAgo(t.lastSeenAt)}` : ''}`
        : t.lastSeenAt
          ? `最近 ${timeAgo(t.lastSeenAt)}`
          : '—'
      /* stateKey 必须与上面的判定顺序逐条同序，否则 pills 分档与行内徽章会再次各说一套。 */
      const stateKey = neverSeen
        ? 'uninit'
        : overdue ? 'due'
        : dueToday ? 'today'
        : strength == null ? 'uninit'
        : strength < 50 ? 'weak'
        : strength < 80 ? 'learning'
        : (mastery != null && mastery < 40) ? 'shaky'
        : 'ok'
      return {
        key: t.conceptKey,
        label: t.label || t.conceptKey,
        mastery,
        masteryTone,
        strength,
        barTone,
        strengthTitle,
        tone: state.tone,
        stateText: state.text,
        stateKey,
        stateTitle: MEM_STATE_HINT[stateKey] || '',
        /** 仅「未初始化」压暗（无任何痕迹）；待复习行可能同样没有强度读数，但恰恰最该被看见 */
        uninit: stateKey === 'uninit',
        overdue,
        /* 未初始化行不给到期读数（P0-2）：那条 dueAt 是 kt-estimate 写的占位排期。 */
        due: neverSeen ? '—' : (t.dueAt ? dueText(t.dueAt) : '—'),
        dueAbs: neverSeen ? '' : (t.dueAt ? absTime(t.dueAt) : ''),
        dueTs: neverSeen ? null : (t.dueAt ? new Date(t.dueAt).getTime() : null),
        extract,
        extractCount: t.extractionCount,
        seenAbs: t.lastSeenAt ? absTime(t.lastSeenAt) : '',
      }
    })
    // 2026-11-11：记忆表按页级路径收窄——用概念台账的 sourcePaths（不是 trace.pathId）。
    // 旧快照没有 sourcePaths 时不筛，卡头继续写「跨全部路径」。
    const scope = scopePathId.value
    if (!scope || !ledgerHasSourcePaths.value) return rows
    return rows.filter((r) => scopedLabelSet.value.has(r.label.trim()))
  })

  /** 排序档位：待复习 0 / 有痕迹未到期 1 / 未初始化 2；同档按到期升序（无到期压尾） */
  const memoryRank = (r: { stateKey: string }) => (r.stateKey === 'due' ? 0 : r.stateKey === 'uninit' ? 2 : 1)
  const memorySortedRows = computed(() =>
    [...memoryPaneRows.value].sort((a, b) => {
      const d = memoryRank(a) - memoryRank(b)
      if (d) return d
      if (a.dueTs == null && b.dueTs == null) return a.label.localeCompare(b.label, 'zh-Hans-CN')
      if (a.dueTs == null) return 1
      if (b.dueTs == null) return -1
      return a.dueTs - b.dueTs
    }),
  )

  const memView = ref<'all' | 'due' | 'today' | 'ok' | 'shaky' | 'weak' | 'learning' | 'uninit'>('all')
  const memViews = computed(() => {
    const counts = new Map<string, number>()
    for (const r of memoryPaneRows.value) counts.set(r.stateKey, (counts.get(r.stateKey) || 0) + 1)
    return [
      { key: 'all' as const, label: '全部', count: memoryPaneRows.value.length, title: '全部有记忆痕迹的知识点' },
      ...MEM_STATE_ORDER.filter((s) => (counts.get(s.key) || 0) > 0).map((s) => ({ ...s, count: counts.get(s.key) as number })),
    ]
  })

  /* FSRS 普查表排序（2026-10-18 用户走查「这张表也缺排序」）：行集是该学习者的全量痕迹，
     客户端排序诚实且最便宜。默认不选键 = 保留原有口径序（待复习 → 未到期 → 未初始化）。 */
  const {
    toggle: toggleMemSort,
    sortState: memSortState,
    sortRows: sortMemRows,
  } = useTableSort<MemoryRow>({
    accessors: {
      concept: (r) => r.label,
      mastery: (r) => r.mastery,
      strength: (r) => r.strength,
      due: (r) => r.dueTs,
      extract: (r) => r.extractCount,
      state: (r) => MEM_STATE_RANK[r.stateKey] ?? 9,
    },
    defaultDir: 'asc',
    // 回忆记录首击降序（被回忆最多的先看）；其余列首击升序（最该关注的在前）
    defaultDirOf: { extract: 'desc' },
  })
  const memoryRowsFiltered = computed(() => {
    const base = memView.value === 'all' ? memorySortedRows.value : memorySortedRows.value.filter((r) => r.stateKey === memView.value)
    return sortMemRows([...base])
  })

  /** 卡头不再报状态分档（2026-10-23 走查）：只留作用域短标。 */
  const memMetaText = computed(() => {
    if (scopePathId.value && ledgerHasSourcePaths.value) {
      if (scopePathId.value === learnerCurrentPathId.value) return panelScopeNote('current-path').label
      const title = pathOptions.value.find((p) => p.id === scopePathId.value)?.title || ''
      return panelScopeNote('path', { pathTitle: title }).label
    }
    // 旧快照没有 sourcePaths：如实回到用户级口径，不假装已按路径筛过。
    return allPathsScope.value.label
  })
  const memMetaTitle = computed(() => {
    /* 2026-12-05 跨 Tab 口径（P0-4）：概览 / 图谱 / 本表读的是三份不同基数的账，常态就不相等。 */
    const convention = '三处概念数常态不相等。概览只数已进入教学的概念清单，'
      + '图谱另含尚未开讲的知识组件，本表按记忆痕迹逐条列。同一概念在不同路径各有一条痕迹，所以本表可能多于清单。'
    if (scopePathId.value && ledgerHasSourcePaths.value) {
      return `${convention} 统计方式：仅统计该路径记忆。其他路径的记录切「路径范围」查看。`
    }
    return `${convention} 说明：旧快照没有路径来源，记忆按学习者统计，不随「路径范围」收窄。`
  })

  /**
   * 记忆表空态说明（2026-11-29 管理端走查）：表格按页级路径收窄后，空态仍说
   * 「该学习者还没有记忆记录」——实测该学员 2 条记录都在另一条路径上，结论直接说错。
   * 2026-12-05（P0-4）：本页签现在**自己带**路径范围选择器，空态直接指向本页右上角的控件。
   */
  const memoryEmptyDesc = computed(() => {
    const scoped = !!scopePathId.value && ledgerHasSourcePaths.value
    if (!scoped) return '该学习者还没有记忆记录，完成教学回合后自动生成。'
    const otherCount = Math.max(0, memoryTraces.value.length - memoryPaneRows.value.length)
    if (otherCount > 0) {
      return `当前路径暂无记忆记录。该学习者在其他路径还有 ${otherCount} 条记忆记录，切「路径范围」为「全部路径汇总」即可查看。`
    }
    return '当前路径还没有记忆记录，完成该路径的教学回合后自动生成。'
  })

  return {
    memoryPaneRows, memorySortedRows, memoryRank, memView, memViews,
    toggleMemSort, memSortState, memoryRowsFiltered,
    memMetaText, memMetaTitle, memoryEmptyDesc,
  }
}
