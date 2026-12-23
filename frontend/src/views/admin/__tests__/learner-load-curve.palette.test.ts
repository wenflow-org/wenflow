/**
 * 学习压力趋势四线固定系列色（2026-12-21 用户走查「图例 4 色、四条线全绿」）。
 * 图例圆点与 ECharts series 都从 loadSeriesColors 取色，这里锁死两套主题下四线四色可区分。
 */
import { describe, expect, it } from 'vitest'
import { loadSeriesColors, loadXAxisLabelIndexes, loadYAxisWindow } from '@/composables/admin/useLearnerLoadCurve'
import { MK_CHART_PALETTES } from '@/components/mk/chartPalette'

describe('loadSeriesColors · 四线固定系列色', () => {
  it.each(['light', 'dark'] as const)('%s 主题：LSS/KTL/LF/LSB 各取一色且互不相同', (mode) => {
    const pal = MK_CHART_PALETTES[mode]
    const colors = loadSeriesColors(pal)
    expect(Object.keys(colors)).toEqual(['lss', 'ktl', 'lf', 'lsb'])
    expect(colors).toEqual({ lss: pal.success, ktl: pal.warn, lf: pal.danger, lsb: pal.primary })
    expect(new Set(Object.values(colors)).size).toBe(4)
    // LSB 是第四色（蓝），不再与 LSS 健康绿同色（旧 visualMap 全健康时四条全绿）
    expect(colors.lsb).not.toBe(colors.lss)
  })
})

describe('R18 · 压力趋势首屏稳定性（纵轴步长对齐 / X 标签固定首尾）', () => {
  it('纵轴窗口对齐步长：-25..100 → min -25 / max 100 / interval 25（不再补 -25、100 这类 off-interval 刻度）', () => {
    const w = loadYAxisWindow([-25, 100, 20, 5])
    expect(w).toEqual({ min: -25, max: 100, interval: 25 })
    // 刻度值 = min + k*interval，最多 6 个（200px 图高下相邻 11px 字号仍 ≥24px 间距）
    const ticks: number[] = []
    for (let v = w.min; v <= w.max + 1e-9; v += w.interval) ticks.push(v)
    expect(ticks).toEqual([-25, 0, 25, 50, 75, 100])
    expect(ticks).toHaveLength(6)
    expect(Math.abs(w.min % w.interval)).toBe(0)
    expect(Math.abs(w.max % w.interval)).toBe(0)
  })
  it('纵轴窗口：-62.5..100 → -100..100 步长 50；20~30 → 0..50 步长 10；空/全 null → 0..50 步长 10', () => {
    expect(loadYAxisWindow([-62.5, 100])).toEqual({ min: -100, max: 100, interval: 50 })
    expect(loadYAxisWindow([30, 26, 23, 4])).toEqual({ min: 0, max: 50, interval: 10 })
    expect(loadYAxisWindow([])).toEqual({ min: 0, max: 50, interval: 10 })
    expect(loadYAxisWindow([null, undefined, NaN])).toEqual({ min: 0, max: 50, interval: 10 })
  })
  it.each([
    [0, []],
    [1, [0]],
    [2, [0, 1]],
    [7, [0, 2, 4, 6]],
    [42, [0, 14, 28, 41]],
    [90, [0, 30, 60, 89]],
  ] as const)('X 轴标签下标固定首尾+等距中间：%i 天', (n, expected) => {
    expect(loadXAxisLabelIndexes(n)).toEqual(expected)
  })
  it('任意窗口（2..120 天）：标签含首尾、严格递增、最多 4 个且不相邻', () => {
    for (let n = 2; n <= 120; n++) {
      const idx = loadXAxisLabelIndexes(n)
      expect(idx[0]).toBe(0)
      expect(idx[idx.length - 1]).toBe(n - 1)
      expect(new Set(idx).size).toBe(idx.length)
      expect(idx.length).toBeLessThanOrEqual(4)
      for (let i = 1; i < idx.length; i++) expect(idx[i] - idx[i - 1]).toBeGreaterThanOrEqual(1)
    }
    // 42/90 天在 390 宽（plot≈242px、标签 61px）下相邻间距 ≥ 13 类目（≥76px），不依赖 hideOverlap
    expect(loadXAxisLabelIndexes(42)).toEqual([0, 14, 28, 41])
    expect(loadXAxisLabelIndexes(90)).toEqual([0, 30, 60, 89])
  })
})
