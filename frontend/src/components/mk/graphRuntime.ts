/**
 * MkGraph 的渲染期小工具（2026-12-20 P1/P2）：分层窄画布的标签折行、连线层序下压。
 * 独立成文件是为了 MkGraph.vue 不越过 filesize 上限（该文件只许下降）。
 */
import { fitLayeredView } from '@/utils/graphLayout'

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
  if (!(pitch > 0)) return { perLine: basePerLine, lines: 2 }
  /* 2027-01-01 HOME-06：列距 ≥150 时旧实现直接放 basePerLine（小图 14 字≈176px），
     实测 182px 列距下相邻层的两条长标签只剩 ~12px、读作首尾粘连。统一按列距预算折行。
     2027-01-01 UX 复核：原预留 32px 偏保守（字号 14 的汉字实际约 14px 宽，不是 15px），
     162px 列距只放得下 8 字，18 字概念名被截成「…」；改预留 24px（实测行间距仍 ≥30px），
     162px 列距可放 9 字，两条 18 字长标签都能两行读完。 */
  const fit = Math.max(5, Math.floor((pitch - 24) / (fontSize + 1)))
  /* 极窄列距（23 节点/49 边、8~10 层图打开侧栏后）：三行标签高 48px，已贴近/超过
     缩放后的行距（约 40~55px），会和下一行节点/标签顶在一起。降到两行（约 32px）
     并放宽到最少 5 字，让标签落回行距内。 */
  if (pitch < 100) return { perLine: Math.min(basePerLine, fit), lines: 2 }
  if (pitch < 150) return { perLine: Math.min(basePerLine, fit), lines: 3 }
  /* 2027-01-01 UX 复核 HOME-06：≤8 节点小图（basePerLine 14）在 1440/2560 列距约 160px 时
     perLine 只有 8 字，18 字概念名 2 行（16 字）放不下被截成「…」；小图行距充足（约 95px），
     放宽到 3 行（24 字）让「前提与结论的支撑关系及隐含前提补齐」等完整显示。 */
  if (pitch < 200) return { perLine: Math.min(basePerLine, fit), lines: basePerLine >= 14 ? 3 : 2 }
  return { perLine: basePerLine, lines: 2 }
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
type GraphViewLike = { _lineDraw?: { group?: ZRenderEl }; _symbolDraw?: { group?: ZRenderEl } }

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
function lowerLinkLayerNow(chart: unknown) {
  try {
    const c = chart as {
      getModel?: () => { getSeriesByIndex?: (i: number) => unknown }
      getViewOfSeriesModel?: (m: unknown) => GraphViewLike | undefined
      getZr?: () => { refresh?: () => void; refreshImmediately?: () => void } | undefined
    }
    const seriesModel = c.getModel?.()?.getSeriesByIndex?.(0)
    if (!seriesModel) return
    const view = c.getViewOfSeriesModel?.(seriesModel)
    const lineGroup = view?._lineDraw?.group
    const symbolGroup = view?._symbolDraw?.group
    if (!lineGroup && !symbolGroup) return
    let changed = false
    lineGroup?.traverse?.((el) => {
      // 只改有 z2 的 displayable 叶子（ec-line/path/箭头）；Group 无 z2，设了也进不了排序
      if (typeof el.z2 === 'number' && el.z2 !== -1) {
        el.z2 = -1
        el.markRedraw?.()
        changed = true
      }
    })
    /* R20：再把节点+标签层抬到 z2=1。即使个别后建/换建的连线叶子没被上面的 traverse 抓到
       （默认 z2=0），也仍落在标签之下，不靠私有连线层是否完整来保底。 */
    symbolGroup?.traverse?.((el) => {
      if (typeof el.z2 === 'number' && el.z2 < 1) {
        el.z2 = 1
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

/**
 * R20：ECharts 在 setOption 后可能于布局/动画帧重建连线叶子，只同步压低一次会被新元素覆盖；
 * 在下一帧与 500ms 后再压一次（同一 chart 去重）。用户实测 8 节点/10 关系虚线仍穿字时的兜底。
 */
const relowerScheduled = new WeakSet<object>();
export function lowerLinkLayer(chart: unknown) {
  lowerLinkLayerNow(chart);
  if (!chart || typeof chart !== 'object' || relowerScheduled.has(chart)) return;
  relowerScheduled.add(chart);
  const again = () => { relowerScheduled.delete(chart as object); lowerLinkLayerNow(chart); };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => { lowerLinkLayerNow(chart); requestAnimationFrame(again); });
  }
  const timer = setTimeout(again, 500) as unknown as { unref?: () => void };
  if (typeof timer?.unref === 'function') timer.unref();
}

/** 掌握度四档 → 图例同一 token（MkGraphExplorer .mk-ge__stat--{ok,mid,weak,none} i 用的就是这四个）。 */
export type BandColorKey = 'stable' | 'learning' | 'fragile' | 'unknown'
export const BAND_COLOR_TOKENS: Record<BandColorKey, { token: string; light: string; dark: string }> = {
  stable: { token: '--mk-green', light: '#15803d', dark: '#4ade80' },
  learning: { token: '--mk-amber', light: '#b45309', dark: '#fbbf24' },
  fragile: { token: '--mk-red', light: '#c81e1e', dark: '#f87171' },
  /* 待学习（未评估）不能再用 --mk-line：亮色下 #e6ebf4 与白底几乎同色，切换亮色后所有
     未评估节点直接“隐身”，只剩连线与文字。用弱化文字色 --mk-faint（亮 #5f6f8c /
     暗 #9aa8bc），图例圆点同步换，亮暗都能看见且仍是中性灰。 */
  unknown: { token: '--mk-faint', light: '#5f6f8c', dark: '#9aa8bc' }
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

/**
 * 选中聚焦/悬停时「无关元素」的压暗系数（2026-12-21 r4）。
 *
 * 现场（a123 真实数据，暗→亮后点着节点）：亮色下旧值 0.42（节点）/0.55（连线）叠在白底上
 * 只剩 #bcc3cf / #d9dbe0（对比度 1.77 / 1.39），无关节点与连线几乎隐身。暗色同值尚可辨，
 * 故按主题分档：亮色把节点提到 0.75（四档节点色对比度均 ≥3:1）、连线提到 0.88。
 * 暗色保持上一轮裁定值不变。
 */
export const GRAPH_DIM_OPACITY = {
  dark: { nodeSelect: 0.42, nodeHighlight: 0.48, nodeHover: 0.18, edgeSelect: 0.55, edgeHoverOther: 0.12 },
  light: { nodeSelect: 0.75, nodeHighlight: 0.7, nodeHover: 0.35, edgeSelect: 0.88, edgeHoverOther: 0.3 }
} as const

/**
 * 桌面侧栏 overlay 时，画布保持全宽、不缩放；只有当选中节点会被右侧 300px overlay 盖住时，
 * 才把取景盒整体左移（layered 的 left/right inset 此消彼长 → 可用宽不变 → 缩放不变），
 * 让选中节点留在可见区。返回需要左移的像素（0 = 不动）。极右节点被选中时最多左移 overlay 宽。
 */
export function overlayPanShift(args: {
  selectedPx: number
  canvasWidth: number
  overlayRight: number
  safeMargin?: number
  maxShift?: number
}): number {
  const margin = args.safeMargin ?? 24
  const overlay = Math.max(0, args.overlayRight)
  if (!(overlay > 0)) return 0
  const safeRight = args.canvasWidth - overlay - margin
  const need = args.selectedPx - safeRight
  if (!(need > 0)) return 0
  return Math.min(Math.ceil(need), Math.max(0, args.maxShift ?? overlay))
}

/** 分层取景 + overlay 平移（把 MkGraph 里 ~25 行挪出来，控制主文件行数）。
 *  selectedRelX 是选中节点相对最左层的 x 偏移；未选中/窄屏传 null → 不平移。 */
export function fitLayeredWithOverlay(args: {
  spanW: number
  spanH: number
  availW: number
  availH: number
  base: { left: number; top: number; right: number; bottom: number }
  viewCap: number
  selectedRelX: number | null
  overlayRight: number
  canvasWidth: number
}): { insets: { left: number; top: number; right: number; bottom: number }; pitchScale: number } {
  const { spanW, spanH, availW, availH, base, viewCap, selectedRelX, overlayRight, canvasWidth } = args
  const scale = Math.min(viewCap, availW / spanW, availH / spanH)
  const fit = (b: typeof base) => fitLayeredView({ width: spanW, height: spanH }, { width: availW, height: availH }, b, viewCap)
  let insets = fit(base)
  if (overlayRight > 0 && selectedRelX !== null) {
    const shift = overlayPanShift({ selectedPx: insets.left + selectedRelX * scale, canvasWidth, overlayRight })
    if (shift > 0) insets = fit({ ...base, left: base.left - shift, right: base.right + shift })
  }
  return { insets, pitchScale: scale }
}

/** 悬停焦点：点选后鼠标仍停在选中节点上时，不让 hover 档覆盖选中档（r4 亮色隐身根因之一）。 */
export function hoverFocusState(hoveredId: string | null, selectedId: string | null): { active: boolean; onSelected: boolean } {
  const onSelected = Boolean(hoveredId && selectedId && hoveredId === selectedId)
  return { active: Boolean(hoveredId) && !onSelected, onSelected }
}

/**
 * 渲染前收敛悬停状态（2026-12-21 r5）。
 *
 * 主题切换会 dispose 旧 ECharts 实例再 init：旧实例上那次 hover 的 mouseout 再也不会触发，
 * 新实例又不知道鼠标还停在节点上。若把 hoveredId 原样带进 buildOption，hoverActive=true，
 * 整图会按 hover 档压暗（暗 0.18 节点 / 0.12 连线，亮 0.35 / 0.3），只剩标签可见；
 * 切回亮色仍沿用同一个悬停 id，移动鼠标也不会恢复，只有切走页面 remount 才清掉。
 * 所以主题重建必须丢掉瞬时悬停；数据轮询后节点 id 已不在可见集时同理。
 */
export function resolveHoverIdForRender(
  hoveredId: string | null,
  themeChanged: boolean,
  visibleNodeIds: readonly string[]
): string | null {
  if (!hoveredId) return null
  if (themeChanged) return null
  return visibleNodeIds.includes(hoveredId) ? hoveredId : null
}

type HoverIdRef = { value: string | null }
export function syncHoverBeforeRender(hoverRef: HoverIdRef, themeChanged: boolean, visibleNodeIds: readonly string[]): void {
  hoverRef.value = resolveHoverIdForRender(hoverRef.value, themeChanged, visibleNodeIds)
}
export function dismissHoverIfAny(hoverRef: HoverIdRef, rerender: () => void): void {
  if (!hoverRef.value) return
  hoverRef.value = null
  rerender()
}

/** tooltip 输出 HTML：概念名来自课程/用户数据，必须转义 &<>"'（原 MkGraph 内联，挪出以控体积）。 */
export function escapeGraphHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch
  ))
}

/** hover 链路集合：悬停节点 + 邻点 + 入/出边键（与 MkGraph 原内联逻辑同口径）。 */
export function hoverLinkSets<T extends { fromConceptId: string; toConceptId: string; relation: string }>(
  hoveredId: string | null,
  edges: readonly T[]
): { neighbors: Set<string> | null; links: Set<string> } {
  const links = new Set<string>()
  if (!hoveredId) return { neighbors: null, links }
  const neighbors = new Set<string>([hoveredId])
  for (const edge of edges) {
    if (edge.fromConceptId !== hoveredId && edge.toConceptId !== hoveredId) continue
    links.add(`${edge.fromConceptId}|${edge.toConceptId}|${edge.relation}`)
    neighbors.add(edge.fromConceptId === hoveredId ? edge.toConceptId : edge.fromConceptId)
  }
  return { neighbors, links }
}
