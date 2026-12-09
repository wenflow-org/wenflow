/**
 * 连线走线的纯几何决策（2026-12-09 用户报「4K 连线有问题」后抽出）。
 *
 * 背景：相位分行后同一列的卡上下叠起来，而旧的「右缘 +40 竖走」走廊是**假定所有卡在同一行**
 * 才成立的——分行后那条走廊会落进隔壁卡内部，实测 4K 下闸口→教学回合的线直接横穿开场卡，
 * 收尾行回写出口的横线横穿整排卡。
 *
 * 抽出成纯函数的原因：这套判据已经在浏览器里靠「采样整条路径、逐点检测是否落进卡片矩形」
 * 迭代了四轮（列缝取哪条、横线走哪条行缝、单列怎么办），每一轮都是肉眼 + 手测。
 * 没有单测的话，下一次微调一定重犯其中某一个。这里把决策固化成可断言的输入输出。
 *
 * 坐标约定：全部是**内容层 CSS px**（SVG viewBox 的用户单位），已除掉 zoom。
 */

export interface CardBox {
  left: number
  top: number
  right: number
  bottom: number
}

/** 卡片列宽：与 .dfg-steps 的 grid-template-columns 一致 */
export const CELL_W = 300
/** 锚点离卡片边缘的间隙 */
export const PORT_GAP = 6

/** 卡片 left 去重排序：列缝计算的基准 */
export function columnLefts(cards: Iterable<CardBox>): number[] {
  return [...new Set([...cards].map((r) => Math.round(r.left)))].sort((a, b) => a - b)
}

/**
 * 单列堆叠（窄档折栈）：列缝模型失效。
 *
 * ⚠ 判据必须是「实测列宽只有一个值」，**不能**用「卡片 left 去重后只有一个值」：
 * 窄档容器查询会把 4 列压成 `grid-template-columns: 1fr`，但主链 9 张卡仍按 4 列网格排，
 * 折行后每张卡都从同一 left 起排——两个判据在这种情况下给出相反结论，
 * 而后者（left 去重）会误判成「多列」，把线画进卡片内部（实测 700px 下 971 个采样点穿卡）。
 */
export function isSingleColumn(cards: Iterable<CardBox>): boolean {
  return columnLefts(cards).length < 2
}

/**
 * 某列右侧的走廊 x。
 * 末列（没有下一列）与单列堆叠都退化为「卡片右缘外 12px」——
 * 早期版本写 `left + CELL_W + 30`，在单列时算到画布外，竖线直接跑出可视区。
 */
export function gutterRight(lefts: number[], left: number): number {
  const i = lefts.indexOf(Math.round(left))
  const next = lefts[i + 1]
  if (lefts.length < 2 || next === undefined) return left + CELL_W + 12
  return (left + CELL_W + next) / 2
}

/** 某列左侧的走廊 x（首列与单列同理退化） */
export function gutterLeft(lefts: number[], left: number): number {
  const i = lefts.indexOf(Math.round(left))
  const prev = lefts[i - 1]
  if (lefts.length < 2 || prev === undefined) return left - 12
  return (prev + CELL_W + left) / 2
}

/** 两卡纵向区间是否有重叠 */
export function verticalOverlap(a: CardBox, b: CardBox): boolean {
  return !(a.bottom <= b.top || b.bottom <= a.top)
}

/**
 * 一段水平线会不会从某张卡片身上穿过去。
 * 判据用「严格内部」：贴着边界走（锚点间隙 6px）不算穿。
 */
export function hBlocked(
  others: Iterable<CardBox>,
  y: number,
  xa: number,
  xb: number,
): boolean {
  const lo = Math.min(xa, xb)
  const hi = Math.max(xa, xb)
  for (const r of others) {
    if (y > r.top + 3 && y < r.bottom - 3 && lo < r.right - 3 && hi > r.left + 3) return true
  }
  return false
}

/**
 * 是否走「列缝竖 + 行缝横」的正交绕行。
 *
 * 不走绕行（即用一条水平贝塞尔搞定）需要同时满足：
 *   ① 两卡纵向有重叠——否则线一出源卡就落在对方卡外，跨行必然横穿中间那排；
 *   ② 起点与终点那两段水平线都没被别的卡挡住。
 *
 * **单列堆叠必须排除在外**：窄档卡片撑满整宽（593px，而不是 CELL_W=300），
 * 列缝是按 CELL_W 算的，算出来必然落在卡片内部——实测 700px 下 971 个采样点穿卡。
 * 单列交给 Bus 分支（singleColumnBusX 按实测右缘算走廊）。
 *
 * 历史教训：曾加过「两端 y 差 > 60 也绕行」，实测把同排相邻卡逼成了绕远路
 * （贝塞尔的 x 全程在两卡之间的缝里，y 差多大都不会压卡），已删。
 */
export function needsLaneRoute(params: {
  phaseRows: boolean
  singleColumn: boolean
  srcCard: CardBox
  dstCard: CardBox
  others: CardBox[]
  y1: number
  y2: number
  x1: number
  /** 目标侧锚点 x（向左进 / 向右进都已按方向算好） */
  dstAnchorX: number
}): boolean {
  const { phaseRows, singleColumn, srcCard, dstCard, others, y1, y2, x1, dstAnchorX } = params
  if (!phaseRows) return false
  if (singleColumn) return false
  if (!verticalOverlap(srcCard, dstCard)) return true
  return hBlocked(others, y1, x1, dstAnchorX) || hBlocked(others, y2, x1, dstAnchorX)
}

/**
 * 行缝 y：源卡与目标卡之间**没有任何卡片横穿**的那条水平空档。
 *
 * 不能用「目标卡上沿 −12」凑数——跨两行以上时那条线会从中间那一行卡片身上压过去
 * （实测：收尾行的产出要回写到出口，横线直接穿过回合循环整排卡）。
 * 这里自上而下（或自下而上）找第一处 ≥18px 的空档；找不到就退到目标卡外侧。
 */
export function pickRowGutter(params: {
  below: boolean
  srcCard: CardBox
  dstCard: CardBox
  /** 源/目标之外的所有卡 */
  others: CardBox[]
  /** 多条边错开，避免叠成一根 */
  shift: number
}): number {
  const { below, srcCard, dstCard, others, shift } = params
  const between = others
    .filter((r) => (below
      ? (r.bottom > srcCard.top && r.top < dstCard.top)
      : (r.bottom > dstCard.top && r.top < srcCard.bottom)))
    .sort((a, b) => a.top - b.top)
  const GAP = 18
  const PAD = 14
  if (!between.length) {
    return (below ? dstCard.top - 12 : dstCard.bottom + 12) + shift
  }
  if (below) {
    let candidate = srcCard.bottom + PAD
    for (const r of between) {
      if (r.top - candidate >= GAP) break
      candidate = Math.max(candidate, r.bottom + PAD)
    }
    return candidate + shift
  }
  let candidate = srcCard.top - PAD
  for (const r of [...between].reverse()) {
    if (candidate - r.bottom >= GAP) break
    candidate = Math.min(candidate, r.top - PAD)
  }
  return candidate + shift
}

/**
 * 同列判定：left 相同 **且**（同一网格行 或 单列堆叠）。
 *
 * 只看 left 会把「相位分行后上一行第 1 列 → 下一行第 1 列」误判成同列
 * （那会把跨行流转画成 Bus 折线而非水平贝塞尔）；
 * 但单列堆叠时所有卡 left 都相同、纵向不重叠，那时「同列」语义仍然成立
 * （本来就是一列往下排），必须继续走 Bus 走廊——否则窄档卡片会被线横穿。
 */
export function isSameColumn(params: {
  srcCard: CardBox
  dstCard: CardBox
  singleColumn: boolean
}): boolean {
  const { srcCard, dstCard, singleColumn } = params
  const sameRow = Math.abs(srcCard.top - dstCard.top) < 24
  return Math.abs(srcCard.left - dstCard.left) < 2 && (sameRow || singleColumn)
}

/**
 * 单列堆叠时的 Bus 走廊 x：必须落在**所有卡片右缘之外**。
 * 「本卡右缘 +40」在单列时会落进下一张卡内部（实测 700px 下 11 条线全穿卡）。
 * 多条边向外散（往里散会立刻压回卡片），可用余量就是 pipe 的右内边距。
 */
export function singleColumnBusX(cards: Iterable<CardBox>, laneIndex: number): number {
  return Math.max(...[...cards].map((r) => r.right)) + 14 + (laneIndex % 4) * 9
}
