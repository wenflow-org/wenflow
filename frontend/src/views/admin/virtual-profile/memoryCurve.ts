/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：记忆保持曲线（Q2 记忆看板）的纯函数——ECharts option 构造器与配色取色。
 * 逻辑全部无副作用，空数据返回可渲染的空 option（不抛错）。
 * 保留在普通模块以便单测直接 import；主 SFC 仍按原路径 re-export
 * （virtual-profile.memory-curve.test.ts 的导入契约不变）。
 */
import type { EChartsCoreOption } from 'echarts/core'

/** 看板曲线配色：共享模块 components/mk/chartPalette.ts（admin 图表唯一配色来源） */
export { MEMORY_CURVE_COLORS, memoryCurveColor } from '@/components/mk/chartPalette';
import { memoryCurveColor as _memoryCurveColor, MK_CHART_PALETTES } from '@/components/mk/chartPalette';

export interface MemoryCurveConcept {
  name: string
  label?: string | null
  bucket?: 'due' | 'mastered' | 'other'
  curve: {
    days: number[]
    retention: number[]
    elapsedDays: number
    currentRetention: number
  }
}

function memoryDayLabel(day: number): string {
  return day === 0 ? '刚复习' : `第${day}天`
}

/** 遗忘曲线 x 轴为采样日 [0,1,3,7,14,30]；y 轴统一 0-1（百分比展示） */
export function buildMemoryRetentionChartOption(
  concepts: MemoryCurveConcept[],
  options: { isDark?: boolean } = {}
): EChartsCoreOption {
  const days = Array.isArray(concepts[0]?.curve?.days) ? concepts[0].curve.days : []
  const labels = days.map(memoryDayLabel)
  // 轴色收敛进 chartPalette 单一来源（批26；此前与本文件内 isDark 三元自持一份同值色板）
  const _palette = MK_CHART_PALETTES[options.isDark ? 'dark' : 'light']
  const axisLine = _palette.axisLine
  const splitLine = _palette.splitLine
  const axisLabelColor = _palette.neutral
  const series = concepts.map((concept, index) => {
    const color = _memoryCurveColor(index)
    return {
      name: concept.label || concept.name || `概念${index + 1}`,
      type: 'line' as const,
      data: Array.isArray(concept.curve?.retention) ? concept.curve.retention : [],
      smooth: true,
      symbol: 'circle',
      symbolSize: 4,
      connectNulls: true,
      lineStyle: { width: 2, color },
      itemStyle: { color }
    }
  })
  return {
    animationDuration: 400,
    grid: { left: 42, right: 16, top: 16, bottom: 26 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      valueFormatter: (value: unknown) => (value == null ? '—' : `${Math.round(Number(value) * 100)}%`)
    },
    legend: { show: false },
    xAxis: {
      type: 'category',
      data: labels,
      boundaryGap: false,
      axisLine: { lineStyle: { color: axisLine } },
      axisTick: { show: false },
      axisLabel: { fontSize: 11 }
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 1,
      splitLine: { lineStyle: { color: splitLine } },
      axisLabel: {
        color: axisLabelColor,
        fontSize: 11,
        formatter: (value: number) => `${Math.round(value * 100)}%`
      }
    },
    series
  }
}
