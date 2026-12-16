import type { FlowChip, FlowChipGroup } from './types'

/** 按数据族分组；组序按字段数降序（大族先读），同数按族名稳定排序。 */
export function groupChips(chips: FlowChip[]): FlowChipGroup[] {
  const map = new Map<string, FlowChipGroup>()
  for (const c of chips) {
    let g = map.get(c.family)
    if (!g) {
      g = {
        family: c.family,
        hue: c.hue,
        chips: [],
        count: 0,
        hasHandoff: false,
        hasAccumulate: false,
        hasInternal: false,
        hasDerived: false,
      }
      map.set(c.family, g)
    }
    g.chips.push(c)
    g.count += 1
    if (c.handoffTargets.length) g.hasHandoff = true
    if (c.accumulate) g.hasAccumulate = true
    if (c.internal) g.hasInternal = true
    if (c.role === 'derived-presentation') g.hasDerived = true
  }
  return [...map.values()].sort((a, b) => (b.count - a.count) || a.family.localeCompare(b.family))
}
