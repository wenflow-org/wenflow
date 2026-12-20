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

type GraphViewLike = { _lineDraw?: { group?: { z2?: number; markRedraw?: () => void } } }

/**
 * 连线层降到节点/标签层之下（P2 虚线穿字）。
 * ECharts 6.1 GraphView.init 把 lineDraw.group 加在 symbolDraw.group 之后：边天然画在
 * 节点符号与标签之上，虚线直接压过字心；旧版 textBorder 画在标签自己身上也被边盖住。
 * 这里把连线组 z2 调到 -1（zrender 按 z2 升序绘制），节点与标签回到最上层。
 * view._lineDraw 是 ECharts 私有面（与 getModel/getSeriesByIndex 同一档），取不到就
 * 静默跳过——标签仍有不透明底衬兜底。每次 setOption 后都要重新调（重建会换 view）。
 */
export function lowerLinkLayer(chart: unknown) {
  try {
    const c = chart as {
      getModel?: () => { getSeriesByIndex?: (i: number) => unknown }
      getViewOfSeriesModel?: (m: unknown) => GraphViewLike | undefined
      getZr?: () => { refresh?: () => void }
    }
    const seriesModel = c.getModel?.()?.getSeriesByIndex?.(0)
    if (!seriesModel) return
    const group = c.getViewOfSeriesModel?.(seriesModel)?._lineDraw?.group
    if (!group || group.z2 === -1) return
    group.z2 = -1
    group.markRedraw?.()
    c.getZr?.()?.refresh?.()
  } catch {
    /* 私有视图面取不到时退回默认层序（标签底衬仍挡字心） */
  }
}