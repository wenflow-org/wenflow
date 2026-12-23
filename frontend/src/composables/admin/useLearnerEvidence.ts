/**
 * 学习者详情「证据」页签派生（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 *
 * 职责：证据时间线的概念筛选、校准记录表（类型分档 / 稳定键展开）、
 * 概念与证据表的分页与单列诊断 Tab（反复出现 / 被驳基础 / 可复用基础）。
 *
 * 通过 getter 读取宿主状态（不复制数据、不新增第二份真相）；UI 局部状态（诊断 Tab 选择、
 * 概念表展开）在本组合式内单实例持有。
 */
import { computed, ref } from 'vue'
import { onTabRowKeydown } from '@/utils/rovingTablist'
import type { CalibrationDetailItem } from '@/views/admin/live'
import type { ConceptBarTone } from '@/views/admin/learner-profile'
import { calibKind, type EvidenceItem } from './learnerDetailShared'

export interface ConceptStat {
  label: string
  count: number
  tone: ConceptBarTone
  width: number
  masteryPct: number | null
  lastSeenAt: string | null
}
export interface ConceptEvidenceRow extends ConceptStat {
  statusKey: string
  statusLabel: string
}

type SigTabKey = 'confusion' | 'blocked' | 'reusable'
const SIG_COL_PREVIEW = 5
const CONCEPT_ROW_PREVIEW = 6

export function useLearnerEvidence(getters: {
  liveEvidence: () => EvidenceItem[]
  calibrationDetails: () => CalibrationDetailItem[]
  calibTypeFilter: () => 'all' | 'checkpoint' | 'review' | 'difficulty'
  evidenceConcept: () => string
  conceptStats: () => ConceptStat[]
  conceptEvidenceRows: () => ConceptEvidenceRow[]
  recurringConfusions: () => { label: string; count: number; pattern: string }[]
  foundations: () => { reusable: string[]; blocked: string[] }
}) {
  /* ---------- 校准记录 ---------- */
  const calibTypeTabs = computed(() => {
    const counts = { checkpoint: 0, review: 0, difficulty: 0 }
    for (const c of getters.calibrationDetails()) counts[calibKind(c)] += 1
    return [
      { key: 'all' as const, label: '全部', count: getters.calibrationDetails().length },
      { key: 'checkpoint' as const, label: '检查点预测', count: counts.checkpoint },
      { key: 'review' as const, label: '复习评分', count: counts.review },
      { key: 'difficulty' as const, label: '难度调整', count: counts.difficulty },
    ].filter((t) => t.key === 'all' || t.count > 0)
  })
  const calibRows = computed(() =>
    getters.calibTypeFilter() === 'all'
      ? getters.calibrationDetails()
      : getters.calibrationDetails().filter((c) => calibKind(c) === getters.calibTypeFilter()),
  )

  /* ---------- 概念筛选（时间线） ---------- */
  const evidenceConceptOptions = computed(() => [
    { value: '', label: '全部概念' },
    ...getters.conceptStats().map((c) => ({
      value: c.label,
      label: `${c.label} · ${c.masteryPct === null ? '—' : `${c.masteryPct}%`} · ${c.count} 条`,
    })),
  ])
  const evidenceFiltered = computed(() => {
    const label = getters.evidenceConcept().trim()
    if (!label) return getters.liveEvidence()
    return getters.liveEvidence().filter((e) => e.concepts.some((c) => c.trim() === label))
  })
  /* 概念台账的累计证据数（跨全部历史）——时间线只列最近一批事件，两个数同屏时
     结论行把台账值一并给出（2026-12-06 计数口径）。 */
  const evidenceConceptLedgerCount = computed<number | null>(() => {
    const label = getters.evidenceConcept().trim()
    if (!label) return null
    const row = getters.conceptStats().find((c) => c.label.trim() === label)
    return row ? row.count : null
  })

  /* ---------- 概念与证据表分页 ---------- */
  const conceptRowsExpanded = ref(false)
  const conceptRowsVisible = computed(() =>
    conceptRowsExpanded.value ? getters.conceptEvidenceRows() : getters.conceptEvidenceRows().slice(0, CONCEPT_ROW_PREVIEW),
  )
  function toggleConceptRows() {
    conceptRowsExpanded.value = !conceptRowsExpanded.value
  }

  /* ---------- 单列诊断 Tab（反复出现 / 被驳基础 / 可复用基础） ---------- */
  const sigTabChoice = ref<SigTabKey | null>(null)
  const sigTabExpanded = ref(false)
  const sigTabItems = computed<Array<{ key: SigTabKey; label: string; count: number }>>(() => [
    { key: 'confusion', label: '反复出现', count: getters.recurringConfusions().length },
    { key: 'blocked', label: '被驳基础', count: getters.foundations().blocked.length },
    { key: 'reusable', label: '可复用基础', count: getters.foundations().reusable.length },
  ])
  /** 用户没点过时按排查优先级落到第一个有数据的分组；点过之后尊重用户选择（含空组）。 */
  const activeSigTab = computed<SigTabKey>(() => {
    if (sigTabChoice.value) return sigTabChoice.value
    if (getters.recurringConfusions().length) return 'confusion'
    if (getters.foundations().blocked.length) return 'blocked'
    return 'reusable'
  })
  const activeSigCount = computed(() => sigTabItems.value.find((t) => t.key === activeSigTab.value)?.count ?? 0)
  const activeSigList = computed<string[]>(() =>
    activeSigTab.value === 'blocked' ? getters.foundations().blocked : getters.foundations().reusable,
  )
  function selectSigTab(key: SigTabKey) {
    sigTabChoice.value = key
    sigTabExpanded.value = false
  }
  function onSigTabKeydown(e: KeyboardEvent) {
    onTabRowKeydown(e, (i) => {
      const key = sigTabItems.value[i]?.key
      if (key) selectSigTab(key)
    })
  }
  function sigTabSlice<T>(list: T[]): T[] {
    return sigTabExpanded.value ? list : list.slice(0, SIG_COL_PREVIEW)
  }
  function toggleSigTab() {
    sigTabExpanded.value = !sigTabExpanded.value
  }

  return {
    calibTypeTabs, calibRows,
    evidenceConceptOptions, evidenceFiltered, evidenceConceptLedgerCount,
    conceptRowsExpanded, conceptRowsVisible, toggleConceptRows,
    sigTabChoice, sigTabExpanded, sigTabItems, activeSigTab, activeSigCount,
    activeSigList, selectSigTab, onSigTabKeydown, sigTabSlice, toggleSigTab,
    SIG_COL_PREVIEW, CONCEPT_ROW_PREVIEW,
  }
}
