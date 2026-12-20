/**
 * MkGraph 的渲染期小工具（2026-12-20 P1/P2）：分层窄画布的标签折行、连线层序下压。
 * 独立成文件是为了 MkGraph.vue 不越过 filesize 上限（该文件只许下降）。
 */

/**
 * 分层图在窄画布上的标签折行（抽屉开合 P1）。
 * 桌面列距设计值 300px 配 12 字/行（≈150px）。打开 300px 详情抽屉后画布 1103→787、
 * 列距 179→109px：旧 minColumnGap 150 会把整张分层图退回力导向（点一下节点就换布局，
 * 看着像被压成一团，要切筛选才恢复）。现在保持分层并在列距 <150 时把折行收紧到
 * 6–9 字/行、3 行；列距 ≥150 时返回原口径。
 */
export function layeredLabelWrap(
  pitch: number,
  fontSize: number,
  basePerLine: number
): { perLine: number; lines: number } {
  if (!(pitch > 0) || pitch >= 150) return { perLine: basePerLine, lines: 2 }
  const fit = Math.floor((pitch - 8) / (fontSize + 1))
  return { perLine: Math.max(6, Math.min(basePerLine, fit)), lines: 3 }
}

export function resolveGraphLabelWrap(args: {
  layered: boolean
  narrow: boolean
  pitch: number
  fontSize: number
  basePerLine: number
}): { perLine: number; lines: number } {
  if (args.layered && !args.narrow) return layeredLabelWrap(args.pitch, args.fontSize, args.basePerLine)
  return { perLine: args.basePerLine, lines: args.narrow ? 4 : 2 }
}

type ZRenderEl = { z2?: number; markRedraw?: () => void; traverse?: (cb: (el: ZRenderEl) => void) => void }
type GraphViewLike = { _lineDraw?: { group?: ZRenderEl } }

/**
 * 连线层降到节点/标签层之下（P2 虚线穿字，2026-12-20 暗色复测修正）。
 *
 * ECharts 6.1 GraphView.init 把 lineDraw.group 加在 symbolDraw.group 之后：边天然画在
 * 节点符号与标签之上，虚线直接压过字心。zrender 的 Storage 排序只读**叶子 Displayable**
 * 的 z2（排序键：zlevel → z → z2）；Group 没有 z2 字段，旧版把 z2=-1 设在连接组上完全
 * 无效（亮/暗都还是边压字，只是亮色白底衬看起来像被遮住）。现在 traverse 到每条线/箭头
 * 元素，把它们的 z2 设 -1；节点与标签（z2 默认 0）回到最上层。
 * view._lineDraw 是 ECharts 私有面（与 getModel/getSeriesByIndex 同一档），取不到就
 * 静默跳过——标签仍有不透明底衬兜底。每次 setOption 后都要重新调（重建会换元素）。
 */
export function lowerLinkLayer(chart: unknown) {
  try {
    const c = chart as {
      getModel?: () => { getSeriesByIndex?: (i: number) => unknown }
      getViewOfSeriesModel?: (m: unknown) => GraphViewLike | undefined
      getZr?: () => { refresh?: () => void; refreshImmediately?: () => void } | undefined
    }
    const seriesModel = c.getModel?.()?.getSeriesByIndex?.(0)
    if (!seriesModel) return
    const group = c.getViewOfSeriesModel?.(seriesModel)?._lineDraw?.group
    if (!group) return
    let changed = false
    group.traverse?.((el) => {
      // 只改有 z2 的 displayable 叶子（ec-line/path/箭头）；Group 无 z2，设了也进不了排序
      if (typeof el.z2 === 'number' && el.z2 !== -1) {
        el.z2 = -1
        el.markRedraw?.()
        changed = true
      }
    })
    if (!changed) return
    const zr = c.getZr?.()
    /* 立刻按新 z2 重排 displayList 并重绘；refresh() 只置脏等下一帧，主题切换/截图时可能来不及 */
    if (zr?.refreshImmediately) zr.refreshImmediately()
    else zr?.refresh?.()
  } catch {
    /* 私有视图面取不到时退回默认层序（标签底衬仍挡字心） */
  }
}

/** 掌握度四档 → 图例同一 token（MkGraphExplorer .mk-ge__stat--{ok,mid,weak,none} i 用的就是这四个）。 */
export type BandColorKey = 'stable' | 'learning' | 'fragile' | 'unknown'
export const BAND_COLOR_TOKENS: Record<BandColorKey, { token: string; light: string; dark: string }> = {
  stable: { token: '--mk-green', light: '#15803d', dark: '#4ade80' },
  learning: { token: '--mk-amber', light: '#b45309', dark: '#fbbf24' },
  fragile: { token: '--mk-red', light: '#c81e1e', dark: '#f87171' },
  unknown: { token: '--mk-line', light: '#e6ebf4', dark: '#303846' }
}

/**
 * 节点填色 = 图例圆点所用的同一 CSS token（运行时从 <html> 读，主题切换后重新取）。
 * 旧实现暗色写死 #6f8f86/#d09a3e/#c2726a/#5b5f66，与图例 --mk-green(#4ade80)/--mk-amber
 * (#fbbf24)/--mk-red(#f87171)/--mk-line(#303846) 明显色差（已掌握节点发灰绿）。
 * token 读不到时回退到对应主题下的 token 字面量（与 tokens.css 的 dark/light 值一致）。
 */
export function bandColorOf(
  band: BandColorKey,
  dark: boolean,
  tokenOf: (token: string) => string
): string {
  const spec = BAND_COLOR_TOKENS[band] ?? BAND_COLOR_TOKENS.unknown
  return tokenOf(spec.token) || (dark ? spec.dark : spec.light)
}