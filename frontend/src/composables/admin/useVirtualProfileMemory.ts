/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「记忆与调度」页签的单实例数据与读数——
 * - 记忆池接口加载（加载序号 last-wins、失败态、空态判定）；
 * - 4 列表行（知识点 / 记忆强度 / 复习到期 / 来源）、记忆保持曲线 option 与图例。
 * 不持有页签/弹窗状态；接口与统计口径与拆分前一致。
 */
import { computed, ref } from 'vue'
import type { EChartsCoreOption } from 'echarts/core'
import { subPage } from '@/views/admin/store'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { useIsDark } from '@/composables/useIsDark'
import { buildMemoryRetentionChartOption, memoryCurveColor } from '@/views/admin/virtual-profile/memoryCurve'
import type { MemoryConcept, MemoryData, MemoryPoolRow } from '@/views/admin/virtual-profile/types'

export function useVirtualProfileMemory() {
  const memoryData = ref<MemoryData | null>(null)
  const memoryLoading = ref(false)
  const memoryLoadFailed = ref(false)

  const isDark = useIsDark()

  const memoryMastered = computed(() => memoryData.value?.mastered || [])
  const memoryDueReview = computed(() => memoryData.value?.dueReview || [])
  const memoryStruggling = computed(() => memoryData.value?.struggling || [])
  const memoryCompleted = computed(() => memoryData.value?.recentCompleted || [])
  const memoryCounts = computed(() => memoryData.value?.counts || { mastered: 0, dueReview: 0, struggling: 0, completed: 0 })
  const memoryCount = computed(() => {
    const c = memoryCounts.value
    return c.mastered + c.dueReview + c.struggling + c.completed
  })
  const memoryEmpty = computed(() => {
    const c = memoryCounts.value
    return c.mastered + c.dueReview + c.struggling + c.completed === 0
  })

  /** 看板曲线：到期 / 已掌握概念（后端已按 due→mastered、当前保留率升序排序并截断） */
  const memoryCurveConcepts = computed(() =>
    (memoryData.value?.concepts || []).filter(
      (c) =>
        (c.bucket === 'due' || c.bucket === 'mastered') &&
        Array.isArray(c.curve?.retention) &&
        c.curve.retention.length > 0
    )
  )
  const memoryChartOption = computed<EChartsCoreOption>(() =>
    buildMemoryRetentionChartOption(memoryCurveConcepts.value, { isDark: isDark.value })
  )
  /** 图例与曲线同序取色（memoryCurveColor(index)），并给出当前保留率/已过天数 */
  const memoryChartLegend = computed(() =>
    memoryCurveConcepts.value.map((c, index) => ({
      name: c.label || c.name,
      color: memoryCurveColor(index),
      currentPercent: Math.round((c.curve?.currentRetention ?? c.retention ?? 0) * 100),
      elapsedDays: c.curve?.elapsedDays ?? 0,
      due: c.bucket === 'due'
    }))
  )

  /** 记忆池表行（原型 VL_MEMORYPOOL index.html:2434-2437）：知识点 / 记忆强度 / 复习到期 / 来源。
      数据源＝记忆池 concepts（后端由 memory_traces 派生：retention/stability/lastSeenAt/extractionCount）。
      后端无「来源」字段 → 该列改为真实的「提取 N 次」（extractionCount），不硬造教学回合/测验等来源。 */
  const memoryPoolRows = computed<MemoryPoolRow[]>(() => {
    const mem = memoryData.value
    if (!mem) return []
    const toneByRetention = (r: number | null): MemoryPoolRow['tone'] =>
      r == null ? undefined : r >= 0.7 ? 'ok' : r >= 0.4 ? 'warn' : 'bad'
    const dueText = (c: MemoryConcept): string => {
      const stability = Number(c.stability)
      const lastSeen = c.lastSeenAt ? Date.parse(c.lastSeenAt) : NaN
      if (!Number.isFinite(stability) || stability <= 0 || !Number.isFinite(lastSeen)) {
        // 无 FSRS 状态时退回桶分类：due 桶＝确实到期，其余无到期读数
        return c.bucket === 'due' ? '已到期' : '—'
      }
      const now = mem.asOf ? Date.parse(mem.asOf) : Date.now()
      const days = Math.ceil((lastSeen + stability * 86_400_000 - now) / 86_400_000)
      if (days <= 0) return '已到期'
      if (days === 1) return '明天'
      return `${days} 天后`
    }
    const concepts = mem.concepts || []
    if (concepts.length) {
      return concepts.map((c) => {
        const retention = Number.isFinite(c.retention) ? c.retention : null
        return {
          name: c.label || c.name,
          strength: retention == null ? null : Math.round(retention * 100),
          tone: toneByRetention(retention),
          due: dueText(c),
          source: c.extractionCount > 0 ? `提取 ${c.extractionCount} 次` : '—'
        }
      })
    }
    // 兼容旧响应（无 concepts）：仅有名单；到期复习带 retention（真实），其余强度无字段 → —
    return [
      ...memoryDueReview.value.map((r): MemoryPoolRow => ({
        name: r.name,
        strength: Number.isFinite(r.retention) ? Math.round(r.retention * 100) : null,
        tone: toneByRetention(Number.isFinite(r.retention) ? r.retention : null),
        due: '已到期',
        source: '—'
      })),
      ...memoryMastered.value.map((m): MemoryPoolRow => ({ name: m.name, strength: null, tone: undefined, due: '—', source: '—' })),
      ...memoryStruggling.value.map((s): MemoryPoolRow => ({ name: s.name, strength: null, tone: undefined, due: '—', source: '—' }))
    ]
  })

  /** 记忆池加载序号：与详情轮询/手动刷新/切换虚拟人竞态时丢弃旧响应（last-wins） */
  let memoryLoadSeq = 0

  async function loadMemory(force = false) {
    const id = subPage.value?.id
    if (!id) return
    // 忙时不丢弃新加载：记序号直接重跑，旧响应按序号作废（此前 memoryLoading 早退会卡在旧数据）
    const seq = ++memoryLoadSeq
    memoryLoading.value = true
    memoryLoadFailed.value = false
    try {
      const res = await adminVirtualLearnersApi.getVirtualLearnerMemory(id)
      // 竞态守卫：await 期间已切到别的虚拟人（或触发了更新的加载），丢弃本响应
      if (seq !== memoryLoadSeq || subPage.value?.id !== id) return
      const body = res.data?.data ?? res.data ?? null
      const data = body || {}
      memoryData.value = {
        mastered: Array.isArray(data.mastered) ? data.mastered : [],
        dueReview: Array.isArray(data.dueReview) ? data.dueReview : [],
        struggling: Array.isArray(data.struggling) ? data.struggling : [],
        recentCompleted: Array.isArray(data.recentCompleted) ? data.recentCompleted : [],
        counts: data.counts || { mastered: 0, dueReview: 0, struggling: 0, completed: 0 },
        concepts: Array.isArray(data.concepts) ? (data.concepts as MemoryConcept[]) : [],
        asOf: typeof data.asOf === 'string' ? data.asOf : undefined
      }
    } catch {
      if (seq !== memoryLoadSeq || subPage.value?.id !== id) return
      memoryLoadFailed.value = true
      if (!force) memoryData.value = null
    } finally {
      if (seq === memoryLoadSeq) memoryLoading.value = false
    }
  }

  return {
    memoryData,
    memoryLoading,
    memoryLoadFailed,
    memoryMastered,
    memoryDueReview,
    memoryStruggling,
    memoryCompleted,
    memoryCounts,
    memoryCount,
    memoryEmpty,
    memoryCurveConcepts,
    memoryChartOption,
    memoryChartLegend,
    memoryPoolRows,
    loadMemory
  }
}
