/** 版本 tab 的变体指标纯函数（口径与展示共用；与 SFC 解耦，便于体积棘轮与复用）。 */
import { formatRate } from '../rate-utils'

export interface VariantMetrics { calls: number; successRate: number | null; avgDurationMs: number | null }
export interface VariantAligned {
  range: string
  since: string | null
  total: VariantMetrics
  unattributed: VariantMetrics
  otherVersions: VariantMetrics
}
export interface VariantRow {
  id: string; version: number; name?: string; variant: string | null; trafficWeight: number | null
  coreHash?: string | null; coreVersion?: number | null; publishedAt?: string | null; metrics: VariantMetrics
  /** 同 KPI 窗口 + 同剔除规则的 Prompt 调用归因；接口失败时为 null（不是 0） */
  alignedMetrics?: VariantMetrics | null
}
export type VariantBasis = 'published' | 'kpi'

export function fmtRate(rate: number | null) {
  // 2026-11-02 评审：原 Math.round(rate*100) 把 197 次调用的 96.4% 舍成 96%，
  // 与列表页/运行时页的 96.4% 变成同一指标两个数。改走 rate-utils 单点（1 位小数、整值省 .0）。
  return rate == null ? '—' : (formatRate(rate * 100) ?? '—')
}
export function fmtDur(ms: number | null) {
  if (ms == null) return '—'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}
/** 变体指标口径（2026-12-01 用户）：按 prompt_call_logs.systemPromptVersion 归因，
 *  统计窗口 = 该版本发布（生效）之后；与运行概览的「近 7 天 · 仅线上执行」不同源。
 *  未归因 / composer 覆盖路径的调用不属于任何一行。0 显示「—」（不是实测的 0 次）。 */
export const VARIANT_METRIC_TITLE =
  '仅统计当前版本生效后、按版本归因的调用（自该版本发布时间起）。未归因、composer 覆盖路径与演示种子行不归入任何变体，所以与运行概览的调用数不同源。0 表示该版本生效后没有归因调用，不是「没跑过」'
export function variantCallsText(calls: number, value: unknown = calls) {
  return calls === 0 ? '—' : String(value)
}
/** 当前选中的口径下这一行要显示哪组指标；同 KPI 口径读取失败时为 null，界面显 — 并提示，不冒充 0。 */
export function rowMetrics(row: VariantRow, basis: VariantBasis): VariantMetrics | null {
  return basis === 'kpi' ? (row.alignedMetrics ?? null) : row.metrics
}
export function shownCalls(row: VariantRow, basis: VariantBasis): string {
  return variantCallsText(rowMetrics(row, basis)?.calls ?? 0)
}
export function shownRate(row: VariantRow, basis: VariantBasis): string {
  const m = rowMetrics(row, basis)
  return variantCallsText(m?.calls ?? 0, fmtRate(m?.successRate ?? null))
}
export function shownDur(row: VariantRow, basis: VariantBasis): string {
  const m = rowMetrics(row, basis)
  return variantCallsText(m?.calls ?? 0, fmtDur(m?.avgDurationMs ?? null))
}
/** 未归因（systemPromptVersion 为空）+ 非当前 ACTIVE 版本，合成一行用于与同窗 Prompt 调用总数对账 */
export function mergeVariantOther(a: VariantAligned | null): VariantMetrics | null {
  if (!a) return null
  const buckets = [a.unattributed, a.otherVersions]
  const calls = buckets.reduce((n, b) => n + b.calls, 0)
  if (calls === 0) return { calls: 0, successRate: null, avgDurationMs: null }
  const ok = buckets.reduce((n, b) => n + b.calls * (b.successRate ?? 0), 0)
  let durWeight = 0
  let durCalls = 0
  for (const b of buckets) {
    if (b.avgDurationMs != null) { durWeight += b.avgDurationMs * b.calls; durCalls += b.calls }
  }
  return { calls, successRate: ok / calls, avgDurationMs: durCalls ? Math.round(durWeight / durCalls) : null }
}
