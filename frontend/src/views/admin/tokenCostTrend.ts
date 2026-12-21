/** 成本页趋势柱 / Y 轴刻度纯映射（2026-12-21 从 TokenCost.vue 拆出：控制已登记文件行数棘轮）。
 *  - 成本口径 max 不再兜底到 1 USD：否则最高 $0.13 柱只有约 13% 高（用户实拍「最高柱只有轨道 15%」）；
 *    Token 口径仍兜底 1 防全零除零。
 *  - 成本视图补 Y 轴刻度（0/25/50/75/100）与每列悬停 tip；Token 视图保持原样。 */

import { formatUsd, formatTokens as fmtTokens } from './costFormat'

export interface TokenCostTrendPoint {
  date: string; tokens: number; calls: number; failed: number
  /** 当日已定价金额（USD）；有调用但全部未定价为 null */
  usd?: number | null
}

export interface TokenCostTrendCol {
  key: string; label: string; today: boolean; num: string; title: string; tip: string
  bars: Array<{ pct: string; tone: 'blue' }>
}

export interface TokenCostYTick { pct: number; label: string }

export type TokenCostShareBy = 'tokens' | 'cost'

/** M/D 标签（今日由 buildTokenCostTrend 单独给「今日」）。 */
function dayLabel(date: string): string {
  const [, m, d] = date.split('-').map(Number)
  return `${m}/${d}`
}

/** 成本柱顶短标签：4 位小数在 7 列宽柱上会互相压印，图上取量级，精确值进 title。 */
function trendCostNum(v: number | null | undefined): string {
  if (v == null) return '—'
  if (v <= 0) return '0' // 零值交给 OvBars 的「·」写法，不排一排 $0 当噪声
  if (v < 0.01) return '<$0.01'
  if (v < 1) return `$${v.toFixed(2)}`
  if (v < 100) return `$${v.toFixed(1)}`
  return `$${Math.round(v)}`
}

function costTickLabel(v: number): string {
  if (v <= 0) return '$0'
  return v < 1 ? `$${v.toFixed(2)}` : v < 100 ? `$${v.toFixed(1)}` : `$${Math.round(v)}`
}

/** 柱高百分比：去掉 6% 最小柱高（极小值会被读成有量），零值归零；1% 仅保证取整后仍可见。 */
const barPct = (v: number, max: number) => (v > 0 ? `${Math.max(Math.round((v / max) * 100), 1)}%` : '0%')

export function buildTokenCostTrend(input: {
  trend: TokenCostTrendPoint[]
  shareBy: TokenCostShareBy
  todayKey: string
}): { cols: TokenCostTrendCol[]; costYTicks: TokenCostYTick[] } {
  const { trend, shareBy, todayKey } = input
  const metric = (d: TokenCostTrendPoint): number => shareBy === 'cost' ? (typeof d.usd === 'number' ? d.usd : 0) : d.tokens
  const max = Math.max(0, ...trend.map(metric))
  const trendMax = shareBy === 'cost' ? Math.max(max, 1e-9) : Math.max(1, max)
  const costYTicks = shareBy === 'cost' && trend.length && trendMax > 0
    ? [0, 25, 50, 75, 100].map((pct) => ({ pct, label: costTickLabel(trendMax * pct / 100) }))
    : []
  const cols = trend.map((d): TokenCostTrendCol => {
    const isCost = shareBy === 'cost'
    const num = isCost ? trendCostNum(d.usd) : fmtTokens(d.tokens)
    const costText = d.usd == null ? '单价未配置' : `≈ $${formatUsd(d.usd)}`
    return {
      key: d.date,
      label: d.date === todayKey ? '今日' : dayLabel(d.date),
      today: d.date === todayKey,
      num,
      title: `${d.date}：Token ${fmtTokens(d.tokens)} · 成本 ${costText} · ${d.calls.toLocaleString()} 次调用 · 失败 ${d.failed.toLocaleString()} 次`,
      tip: `${d.date} · 成本 ${costText}\nToken ${fmtTokens(d.tokens)} · ${d.calls.toLocaleString()} 次调用 · 失败 ${d.failed.toLocaleString()} 次`,
      bars: [{ pct: barPct(metric(d), trendMax), tone: 'blue' }],
    }
  })
  return { cols, costYTicks }
}
