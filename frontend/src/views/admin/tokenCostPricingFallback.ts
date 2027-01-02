/**
 * 成本分析 · 未配置单价时的口径自动回落（OPS-03，2027-01-01 B 端审查）。
 *
 * 现状（审查实测）：近 7 天 955 次调用、已定价 0 次时，整页成本列全是「—」，但页头「统计方式」
 * 仍默认「按成本 ($)」、Skill 明细仍按成本降序（全空），4 张 KPI + 趋势 + 两张排行 + 模型排行
 * 把同一句「未配置单价」重复 6 次却无页级提示。
 *
 * 本模块只做纯逻辑：
 *   1. isCostUnavailable：窗口内没有任何已定价调用（金额为空且已定价调用 0）→ 成本口径整体不可用；
 *   2. useCostFallback：不可用且用户没手动选过统计方式时，把展示口径自动回落到「按 Token」，
 *      并把 Skill 明细的默认排序从「预估成本」切到「Token 用量」；用户手动选过后不再覆盖。
 * 页顶提示条由 TcPricingNotice.vue 承担（CTA 复用 goModelConfig）。
 */
import { computed, watch, type ComputedRef } from 'vue'

export type ShareBy = 'tokens' | 'cost'

export interface CostAvailability {
  loading: boolean
  failed: boolean
  hasData: boolean
  usd: number | null
  pricedCalls: number
}

/** 成本口径是否整体不可用：加载完成、有数据，但金额为空且没有任何已定价调用。 */
export function isCostUnavailable(a: CostAvailability): boolean {
  if (a.loading || a.failed || !a.hasData) return false
  return a.usd === null && a.pricedCalls === 0
}

export interface CostFallbackDeps {
  loading: () => boolean
  failed: () => boolean
  hasData: () => boolean
  usd: () => number | null
  pricedCalls: () => number
  /** 用户是否手动选过统计方式（选过后自动回落不再覆盖） */
  manual: () => boolean
  shareBy: () => ShareBy
  setShareBy: (v: ShareBy) => void
  /** Skill 明细排序键（'usd' | 'tokens' | 'calls'）；自动回落时把默认的成本排序让给 Token */
  skillSortKey: () => string
  setSkillSortKey: (k: string) => void
}

export function useCostFallback(deps: CostFallbackDeps): {
  costUnavailable: ComputedRef<boolean>
} {
  const costUnavailable = computed(() =>
    isCostUnavailable({
      loading: deps.loading(),
      failed: deps.failed(),
      hasData: deps.hasData(),
      usd: deps.usd(),
      pricedCalls: deps.pricedCalls(),
    })
  )
  let sortAuto = false
  watch(
    [costUnavailable, () => deps.manual()],
    () => {
      if (deps.manual()) return
      deps.setShareBy(costUnavailable.value ? 'tokens' : 'cost')
      if (costUnavailable.value && deps.skillSortKey() === 'usd') {
        deps.setSkillSortKey('tokens')
        sortAuto = true
      } else if (!costUnavailable.value && sortAuto && deps.skillSortKey() === 'tokens') {
        deps.setSkillSortKey('usd')
        sortAuto = false
      }
    },
    { immediate: true }
  )
  return { costUnavailable }
}
