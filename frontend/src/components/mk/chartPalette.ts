/**
 * Admin 图表唯一配色来源（ADMIN_VISUAL_LAYER_SPEC v2 §0.5「数字」节的执法点）。
 *
 * 背景：ECharts 不解析 CSS 变量，series/轴色只能写字面量——此前散在 Overview /
 * VirtualProfile / LearnerDetail 各页（axisLabel #8492ab、主系列 #3d7cff 各写各的）。
 * 规则：主系列蓝、轴/次要系列中性灰蓝、红只给失败/异常、琥珀只给预警；
 * 页面一律 import 本模块或直接省略（MkChart 已注册主题默认值），禁止再写字面量。
 *
 * MkChart.vue 在 init 时传入 'mk-light' / 'mk-dark' 主题（本模块注册），
 * 主题默认色会兜底所有未显式指定颜色的轴与系列。
 */

export interface MkChartPalette {
  /** 主系列（折线/柱） */
  primary: string
  /** 柱状图主系列（浅底上亮一档） */
  primaryBright: string
  /** 轴标签 / 次要系列 */
  neutral: string
  axisLine: string
  splitLine: string
  /** 失败/异常专用（不得当装饰） */
  danger: string
  /** 预警专用 */
  warn: string
  /** 正常/达成语义（折线语义系列用） */
  success: string
}

export const MK_CHART_PALETTES: Record<'light' | 'dark', MkChartPalette> = {
  light: {
    primary: '#2f6ae0',
    primaryBright: '#3d7cff',
    /* 2026-12-13 对比度复核：原 #8492ab 对白底只有 3.14:1，11px 坐标轴字不达 AA；
       换为表格副文字同档 #5b6577（5.88:1）。暗色档原本 6.06:1，不动。 */
    neutral: '#5b6577',
    axisLine: 'rgba(23, 32, 51, 0.15)',
    splitLine: 'rgba(23, 32, 51, 0.06)',
    danger: '#f87171',
    warn: '#d97706',
    success: '#15803d',
  },
  dark: {
    primary: '#5b8def',
    primaryBright: '#6a9cf3',
    neutral: '#8d9aad',
    axisLine: 'rgba(230, 237, 247, 0.22)',
    splitLine: 'rgba(230, 237, 247, 0.08)',
    danger: '#f87171',
    warn: '#fbbf24',
    success: '#4ade80',
  },
}

/** ECharts 注册主题名（MkChart init 用）；主题只含「默认兜底」，页面显式色仍优先生效 */
export const MK_CHART_THEME = { light: 'mk-light', dark: 'mk-dark' } as const

/** 记忆保持曲线分类色板（多折线按概念序取模循环；自 VirtualProfile.vue 私有板上移共享，
 *  单测仍从 VirtualProfile.vue 导入——该文件 re-export 这两个名字）。
 *
 *  八色而非六色（2026-10-06 审核 §主题 3）：后端概念上限就是 8 条
 *  （virtual-learners.ts max:8 → retention-series slice(0,max)），六色取模会让
 *  第 7/8 条与第 1/2 条同色，图例色点分不出折线。且原板含 '#dc2626' 红与 '#b7791f'
 *  琥珀——本文件 :6-7 自定规则「红只给失败/异常、琥珀只给预警」，分类色不该占用语义色。
 *  现板全部为纯分类冷色（蓝/青/紫/靛/灰蓝族），与语义色互不冲突。 */
export const MEMORY_CURVE_COLORS = [
  '#2f6ae0',
  '#0891b2',
  '#7c3aed',
  '#15803d',
  '#4f46e5',
  '#0e7490',
  '#9333ea',
  '#5b6b8c',
] as const

export function memoryCurveColor(index: number): string {
  return MEMORY_CURVE_COLORS[index % MEMORY_CURVE_COLORS.length]
}
