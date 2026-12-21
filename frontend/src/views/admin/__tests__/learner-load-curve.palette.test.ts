/**
 * 学习压力趋势四线固定系列色（2026-12-21 用户走查「图例 4 色、四条线全绿」）。
 * 图例圆点与 ECharts series 都从 loadSeriesColors 取色，这里锁死两套主题下四线四色可区分。
 */
import { describe, expect, it } from 'vitest'
import { loadSeriesColors } from '@/composables/admin/useLearnerLoadCurve'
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
