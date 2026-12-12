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
 * 某列右侧的走廊 x：**卡片实际右缘**与下一列左缘的中点。
 *
 * 2026-12-10 修正：旧实现用 `left + CELL_W` 推定右缘，只对 300 宽的步骤卡成立。
 * 闸口胶囊 156、编排层回传汇总卡 168，推定值会越过下一列左缘（实测路径页：
 * `(434+300+654)/2 = 694`，而下一列从 654 起——走廊落进了那张卡里，竖线从中穿过 54px）。
 * 末列与单列堆叠仍退化为「卡片右缘外 12px」。
 */
export function gutterRight(cards: Iterable<CardBox>, card: CardBox): number {
  let next: CardBox | null = null
  for (const r of cards) {
    if (r.left <= card.left + 2) continue
    if (!next || r.left < next.left) next = r
  }
  return next ? (card.right + next.left) / 2 : card.right + 12
}

/** 某列左侧的走廊 x：前一列右缘与**本卡实际左缘**的中点（首列同理退化） */
export function gutterLeft(cards: Iterable<CardBox>, card: CardBox): number {
  let prev: CardBox | null = null
  for (const r of cards) {
    if (r.left >= card.left - 2) continue
    if (!prev || r.right > prev.right) prev = r
  }
  return prev ? (prev.right + card.left) / 2 : card.left - 12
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
  const { singleColumn, srcCard, dstCard, others, y1, y2, x1, dstAnchorX } = params
  if (singleColumn) return false
  if (!verticalOverlap(srcCard, dstCard)) return true
  return hBlocked(others, y1, x1, dstAnchorX) || hBlocked(others, y2, x1, dstAnchorX)
}

/**
 * 行缝 y：那条横穿用的水平空档。
 *
 * 2026-12-10 重写（用户第二次报「线还是没接好」）。旧实现是「按 below 往上/往下走，遇到挡路卡
 * 就跳过它」，两个致命点：
 *   ① `below` 由卡片上沿决定方向，经常选错方向（胶囊和回合卡同顶 → 判定往上，整条线绕到画布顶外）；
 *   ② 跨列时在目标列里撞上密集卡片就没有跳板，只能一路跳过所有卡，横线落在某张卡的纵向区间里
 *      （实测仿真第四列：learn-turn→出口的横线压过 referee 294px）。
 *
 * 现在的做法是**扫候选**：每张卡的上沿、下沿各外移 14px 都是一个候选行缝（多一条整体外扩的
 * 兜底），取「不被任何卡挡住 → 离两端锚点最近」的那条。方向不再需要猜：
 *   · 两端之间有空档 → 距离最短，自然是中间那条；
 *   · 中间全被堵死 → 候选中总有一条在整排卡之外，被挡住的那几条自动落选。
 *   落在 [y1,y2] 之内给一点折扣，避免舍近求远绕出画布。
 */
export function pickRowGutter(params: {
  srcCard: CardBox
  dstCard: CardBox
  /** 源/目标之外的所有卡 */
  others: CardBox[]
  /** 多条边错开，避免叠成一根 */
  shift: number
  /** 两端锚点 y：用于「离两端多近」的打分 */
  y1: number
  y2: number
  /** 横线的两个端点 x（两条列缝）：只统计真正会被这条横线穿过的卡 */
  x1: number
  x2: number
}): number {
  const { srcCard, dstCard, others, shift, y1, y2, x1, x2 } = params
  const all = [srcCard, dstCard, ...others]
  const PAD = 14
  const lo = Math.min(y1, y2)
  const hi = Math.max(y1, y2)
  const cands = new Set<number>()
  for (const r of all) {
    cands.add(r.top - PAD)
    cands.add(r.bottom + PAD)
  }
  /* 兜底：整排卡之外的两条（永远有一条是空的） */
  cands.add(Math.min(...all.map((r) => r.top)) - PAD)
  cands.add(Math.max(...all.map((r) => r.bottom)) + PAD)

  let best: { y: number; blocked: boolean; score: number } | null = null
  for (const c of cands) {
    const y = c + shift
    const blocked = hBlocked(all, y, x1, x2)
    const inside = y >= lo && y <= hi
    const score = Math.abs(y - y1) + Math.abs(y - y2) - (inside ? 40 : 0)
    if (best === null
      || (best.blocked && !blocked)
      || (best.blocked === blocked && score < best.score)) {
      best = { y, blocked, score }
    }
  }
  return best!.y
}

/**
 * 同列上下相邻 → 直接「底边落、顶边进」。
 *
 * 同列两张卡纵向相邻（车道上 14px 的间距）时，旧走法是「出右缘 → 右缝竖走 → 回来横穿目标右缘」：
 * 2026-12-10 实测教学页 turn→peer 那条线长 483px，而两卡实际只隔 14px——线在卡片右侧贴边
 * 垂直跑 129px 再横切入卡，读起来像「这根线没接到卡上」。车道的语义本来就是「往下流」，
 * 直接竖下来最短也最不歧义。中间夹着别的卡时不适用（那才需要绕列缝）。
 */
export function stackedDrop(params: {
  srcCard: CardBox
  dstCard: CardBox
  /** 源/目标之外的所有卡 */
  others: CardBox[]
}): { x: number; y1: number; y2: number } | null {
  const { srcCard, dstCard, others } = params
  if (Math.abs(srcCard.left - dstCard.left) >= 2) return null
  const gap = dstCard.top - srcCard.bottom
  /* 只接「紧邻」这一段：间距超过一个车道缝（60px）时中间已经有了别的东西，
     硬连成一条竖线会让读者以为跳过了中间那几步。 */
  if (gap < -2 || gap > 60) return null
  const lo = Math.max(srcCard.left, dstCard.left)
  const hi = Math.min(srcCard.right, dstCard.right)
  if (hi - lo < 24) return null
  for (const r of others) {
    if (r.bottom <= srcCard.bottom + 1 || r.top >= dstCard.top - 1) continue
    if (r.right <= lo + 1 || r.left >= hi - 1) continue
    return null
  }
  return { x: (lo + hi) / 2, y1: srcCard.bottom + 2, y2: dstCard.top - 2 }
}

/**
 * 同列判定：left 相同即同列。
 *
 * 历史：相位曾按**行**排（2026-12-09），那时「上一行第 1 列 → 下一行第 1 列」left 也相同，
 * 却属于不同相位，必须靠 sameRow 排除，否则跨行流转会被画成 Bus 折线。
 * 2026-12-10 相位改为按**列**排（一个相位一列、列内卡片纵向叠），left 相同就真的在同一列，
 * 纵向相邻卡必须走 Bus 走廊——sameRow 条件会把它们误判成跨列、从右缘横着穿出去。
 *
 * `singleColumn` 参数保留（窄档单列堆叠时语义同样成立），调用方不必分支。
 */
export function isSameColumn(params: {
  srcCard: CardBox
  dstCard: CardBox
  singleColumn?: boolean
}): boolean {
  const { srcCard, dstCard } = params
  return Math.abs(srcCard.left - dstCard.left) < 2
}

/**
 * 单列堆叠时的 Bus 走廊 x：必须落在**所有卡片右缘之外**。
 * 「本卡右缘 +40」在单列时会落进下一张卡内部（实测 700px 下 11 条线全穿卡）。
 * 多条边向外散（往里散会立刻压回卡片），可用余量就是 pipe 的右内边距。
 */
export function singleColumnBusX(cards: Iterable<CardBox>, laneIndex: number): number {
  return Math.max(...[...cards].map((r) => r.right)) + 14 + (laneIndex % 4) * 9
}
