/**
 * 知识图谱「从左到右」分层布局（前置依赖的有向图）。
 *
 * 为什么不用力导向：单条路径的概念图通常只有 10–24 个节点，核心语义是
 * 「先掌握左边」——力导向会把它团成一个圆球，宽画布两侧全空、标签互相压。
 * 分层布局（类似 Dagre LR）把每条前置边拉成左→右，天然吃满宽屏，
 * 连线方向与图例「前置依赖（先掌握左边）」一致。
 *
 * 这里只算坐标（画布像素），不依赖 ECharts——布局规则可单测。
 * 返回 null 表示「这张图没有可分层的前置关系」，调用方回退力导向。
 */

export interface LayeredLayoutNode {
  id: string
}

export interface LayeredLayoutEdge {
  fromConceptId: string
  toConceptId: string
  /** 只有 prerequisite 参与分层；part_of（属于）不改变前后顺序 */
  relation: string
}

export interface LayeredLayoutBox {
  width: number
  height: number
}

export interface LayeredLayoutOptions {
  /** 四边留白（像素）：右侧要放下节点标签，通常比左侧大。
   *  这些留白只用于判断可用区是否窄到该回退力导向；坐标本身按固定间距排，
   *  再由调用方把取景盒居中（见 MkGraph）。 */
  left?: number
  right?: number
  top?: number
  bottom?: number
  /** 相邻层的固定横向间距（节点中心距），默认 260 */
  layerGap?: number
  /** 同层相邻节点的固定纵向间距，默认 150 */
  rowGap?: number
  /** 可用区最小宽/高：低于该值回退力导向。窄屏标签每行只有 6 字，可用区可以比
   *  桌面 280/160 的保守阈值更窄，否则手机永远走不到分层布局、力导向会把节点团成一团。 */
  minInnerWidth?: number
  minInnerHeight?: number
  /** 等比压缩后，相邻层/同层相邻节点在屏幕上仍要留出的像素。
   *  标签是屏幕像素、不随图缩放：13 个节点里 7 个没有前置边时会挤在同一层，
   *  取景盒把行距压到 60px 以下，两行标签就叠在一起。低于该像素值直接回退力导向。
   *  默认按桌面 12 字标签估：列距 ≥150、行距 ≥46。 */
  minColumnGap?: number
  minRowGap?: number
}

export interface LayeredPoint {
  x: number
  y: number
}

const DEFAULT_INSETS = { left: 88, right: 96, top: 40, bottom: 56 }

export interface LayeredViewInsets {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * 分层布局的取景盒（等比 contain）。
 *
 * ECharts 的 View 坐标系把「节点坐标包围盒」按 x / y **各自独立**铺满取景盒
 * （boundingRectCalculateTransform），只要盒的宽高比 ≠ 数据包围盒的宽高比，
 * 整张图就会被非等比拉伸：层距失真、节点符号被压成椭圆（graph 的符号缩放补偿
 * 只除以 scaleX，见 echarts/coord/View.js calcCompensationScaleToPreserveNodeSize）。
 *
 * 此前是两轴各自 `min(avail, natural)`：4K + 系统缩放时画布又宽又矮，宽度装不下
 * 而高度够用时只缩小 x，比例立刻被打破——2026-12-08 实拍 23 节点图节点全部横向拉扁。
 *
 * 这里只算**一个**缩放系数：装得下就保持自然间距（上限 1），装不下就等比缩小；
 * 再把取景盒居中放进可用区。这样 viewW / viewH === dataW / dataH，ECharts 的
 * 两轴缩放恒等。单层 / 单行时数据跨度为 0（ECharts 会把该轴扩成 2），同口径处理。
 * maxScale 默认 1；≥2560 的稀疏图由调用方传入 >1 放大取景盒（仍等比 contain）。
 */
export function fitLayeredView(
  span: { width: number; height: number },
  avail: { width: number; height: number },
  base: LayeredViewInsets,
  maxScale = 1
): LayeredViewInsets {
  const dataW = span.width > 0 ? span.width : 2
  const dataH = span.height > 0 ? span.height : 2
  const roomW = Math.max(0, avail.width)
  const roomH = Math.max(0, avail.height)
  const cap = Number.isFinite(maxScale) && maxScale > 1 ? maxScale : 1
  const scale = Math.min(cap, roomW / dataW, roomH / dataH)
  const extraX = Math.max(0, roomW - dataW * scale) / 2
  const extraY = Math.max(0, roomH - dataH * scale) / 2
  return {
    left: base.left + extraX,
    top: base.top + extraY,
    right: base.right + extraX,
    bottom: base.bottom + extraY
  }
}

/** 分层：Kahn 拓扑 + 断环（纯环里的节点按索引取一个当层 0，再向邻居传播） */
function assignLayers(
  order: string[],
  preds: Map<string, string[]>,
  succs: Map<string, string[]>
): Map<string, number> {
  const layer = new Map<string, number>(order.map((id) => [id, 0]))
  const indeg = new Map<string, number>(order.map((id) => [id, (preds.get(id) ?? []).length]))
  const queue = order.filter((id) => (indeg.get(id) ?? 0) === 0)
  const settled = new Set<string>()

  const visit = (id: string) => {
    settled.add(id)
    for (const next of succs.get(id) ?? []) {
      if (settled.has(next)) continue
      layer.set(next, Math.max(layer.get(next) ?? 0, (layer.get(id) ?? 0) + 1))
      const left = (indeg.get(next) ?? 0) - 1
      indeg.set(next, left)
      if (left === 0) queue.push(next)
    }
  }

  while (queue.length) {
    const id = queue.shift()!
    if (settled.has(id)) continue
    visit(id)
  }

  // 环（或环的下游）：每次挑「未处理前驱最少」的节点当根，保证有进展且结果稳定
  let guard = order.length * order.length + 1
  while (settled.size < order.length && guard-- > 0) {
    const rest = order.filter((id) => !settled.has(id))
    if (!rest.length) break
    rest.sort((a, b) => {
      const ua = (preds.get(a) ?? []).filter((p) => !settled.has(p)).length
      const ub = (preds.get(b) ?? []).filter((p) => !settled.has(p)).length
      if (ua !== ub) return ua - ub
      return order.indexOf(a) - order.indexOf(b)
    })
    const root = rest[0]
    const known = (preds.get(root) ?? [])
      .filter((p) => settled.has(p))
      .map((p) => layer.get(p) ?? 0)
    layer.set(root, known.length ? Math.max(...known) + 1 : 0)
    visit(root)
  }
  return layer
}

/** 同层排序：交替用前驱/后继的平均位置做重心，减少交叉（4 轮足够小图收敛） */
function orderLayers(
  layers: Map<string, number>,
  preds: Map<string, string[]>,
  succs: Map<string, string[]>
): string[][] {
  const maxLayer = Math.max(0, ...layers.values())
  const groups: string[][] = Array.from({ length: maxLayer + 1 }, () => [])
  for (const [id, li] of layers) groups[li].push(id)

  const rank = new Map<string, number>()
  const rebuildRank = () => {
    for (const group of groups) group.forEach((id, i) => rank.set(id, i))
  }
  rebuildRank()

  const sortBy = (group: string[], neighbors: Map<string, string[]>) => {
    const keyed = group.map((id, i) => {
      const ns = (neighbors.get(id) ?? []).filter((n) => rank.has(n))
      const avg = ns.length ? ns.reduce((sum, n) => sum + (rank.get(n) ?? 0), 0) / ns.length : i
      return { id, key: avg, i }
    })
    keyed.sort((a, b) => (a.key === b.key ? a.i - b.i : a.key - b.key))
    return keyed.map((x) => x.id)
  }

  for (let round = 0; round < 4; round += 1) {
    for (let li = 1; li <= maxLayer; li += 1) groups[li] = sortBy(groups[li], preds)
    rebuildRank()
    for (let li = maxLayer - 1; li >= 0; li -= 1) groups[li] = sortBy(groups[li], succs)
    rebuildRank()
  }
  return groups
}

/**
 * 计算分层坐标；无法分层时返回 null（调用方回退力导向）。
 */
export function layeredGraphPositions(
  nodes: readonly LayeredLayoutNode[],
  edges: readonly LayeredLayoutEdge[],
  box: LayeredLayoutBox,
  options: LayeredLayoutOptions = {}
): Map<string, LayeredPoint> | null {
  if (nodes.length < 2) return null
  if (!Number.isFinite(box.width) || !Number.isFinite(box.height)) return null
  if (box.width <= 0 || box.height <= 0) return null

  const ids = new Set(nodes.map((n) => n.id))
  const order = nodes.map((n) => n.id)
  const preds = new Map<string, string[]>()
  const succs = new Map<string, string[]>()
  let edgeCount = 0
  for (const edge of edges) {
    if (edge.relation !== 'prerequisite') continue
    const { fromConceptId: from, toConceptId: to } = edge
    if (!ids.has(from) || !ids.has(to) || from === to) continue
    edgeCount += 1
    succs.set(from, [...(succs.get(from) ?? []), to])
    preds.set(to, [...(preds.get(to) ?? []), from])
  }
  // 没有前置关系（或只有「属于」）时分层没有语义，交给力导向
  if (!edgeCount) return null

  const left = options.left ?? DEFAULT_INSETS.left
  const right = options.right ?? DEFAULT_INSETS.right
  const top = options.top ?? DEFAULT_INSETS.top
  const bottom = options.bottom ?? DEFAULT_INSETS.bottom
  const innerW = box.width - left - right
  const innerH = box.height - top - bottom
  /* 可用区太窄/太矮时分层没有意义：节点与右侧标签会叠在一起（课堂浮窗、手机单栏）。
     此时回退力导向，交由它按容器收拢。窄屏标签每行 6 字，阈值可放宽（见 options 注释）。 */
  if (innerW < (options.minInnerWidth ?? 280) || innerH < (options.minInnerHeight ?? 160)) return null

  const layers = assignLayers(order, preds, succs)
  const groups = orderLayers(layers, preds, succs)
  const layerCount = groups.length
  /* 固定像素间距（2026-11-29 用户走查）：不再把节点按画布百分比铺满——6 个点
     也会被撑到四个角、中间空半屏。这里只按最小可读间距排出一张「自然尺寸」的图，
     调用方再把这张图居中放进画布；画布装不下时由 ECharts 取景盒等比压缩。
     坐标以图心为原点（可为负），方便调用方按包围盒求自然宽高。 */
  const layerGap = options.layerGap ?? 260
  const rowGap = options.rowGap ?? 150
  const totalW = layerCount > 1 ? (layerCount - 1) * layerGap : 0
  /* 取景盒等比压缩后，标签不会跟着缩：先按 fitLayeredView 的同一公式估缩放，
     若层距/行距已经压到标签以下，分层图必然叠字，直接回退力导向。
     典型：单条路径 13 个节点里 7 个没有前置边 → 同一层 7 行、自然高 1056，
     375px 可用高把行距压到 62px、列距压到 106px；12 字标签约 144px 宽，横竖都压。
     这不是靠放大能救的（放大只是把同一列拉长），必须在布局选择阶段回退。 */
  const maxGroup = Math.max(...groups.map((group) => group.length))
  const naturalH = maxGroup > 1 ? (maxGroup - 1) * rowGap : 0
  const scale = Math.min(
    1,
    totalW > 0 ? innerW / totalW : 1,
    naturalH > 0 ? innerH / naturalH : 1
  )
  if (totalW > 0 && layerGap * scale < (options.minColumnGap ?? 150)) return null
  if (naturalH > 0 && rowGap * scale < (options.minRowGap ?? 46)) return null

  const out = new Map<string, LayeredPoint>()
  groups.forEach((group, li) => {
    const x = layerCount > 1 ? li * layerGap - totalW / 2 : 0
    const offset = (group.length - 1) / 2
    group.forEach((id, i) => {
      out.set(id, { x, y: (i - offset) * rowGap })
    })
  })
  return out
}
