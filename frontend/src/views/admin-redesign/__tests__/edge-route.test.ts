// @vitest-environment node
/**
 * 连线走线判据（2026-12-09 用户报「4K 连线有问题」）。
 *
 * 这套判据当时是在浏览器里靠「沿整条路径逐点采样、检测是否落进卡片矩形」迭代出来的：
 * 4K 下闸口→教学回合横穿开场卡、收尾行回写出口横穿整排、窄档 700px 下 11 条线全穿卡。
 * 每一轮都是肉眼加手测，没有留下一行守卫。这里把决策固化成断言，防止下次微调重犯。
 */
import { describe, expect, it } from 'vitest'
import {
  CELL_W,
  columnLefts,
  gutterLeft,
  gutterRight,
  hBlocked,
  isSameColumn,
  isSingleColumn,
  needsLaneRoute,
  pickRowGutter,
  singleColumnBusX,
  verticalOverlap,
  type CardBox,
} from '../edgeRoute'

const box = (left: number, top: number, w = CELL_W, h = 160): CardBox => ({
  left, top, right: left + w, bottom: top + h,
})

describe('列缝：只在卡片列之间', () => {
  it('两列时间隙在两列中间，单列/末列退到卡片外侧', () => {
    const lefts = columnLefts([box(0, 0), box(364, 0)])
    expect(lefts).toEqual([0, 364])
    expect(gutterRight(lefts, 0)).toBe((0 + CELL_W + 364) / 2) // 332，落在 300..364 的空档里
    expect(gutterRight(lefts, 364)).toBe(364 + CELL_W + 12) // 末列：卡片外侧
    expect(gutterLeft(lefts, 0)).toBe(-12)
    expect(gutterLeft(lefts, 364)).toBe((0 + CELL_W + 364) / 2)
  })

  it('单列堆叠：两侧缝都在卡片外侧，绝不落回卡片内部', () => {
    // 2026-12-09 实测：原实现 `left + CELL_W + 30` 在单列时算到画布外，竖线跑出可视区
    const lefts = columnLefts([box(14, 0), box(14, 300), box(14, 600)])
    expect(lefts).toEqual([14])
    expect(isSingleColumn([box(14, 0), box(14, 300)])).toBe(true)
    const gr = gutterRight(lefts, 14)
    const gl = gutterLeft(lefts, 14)
    expect(gr).toBeGreaterThan(14 + CELL_W)
    expect(gl).toBeLessThan(14)
  })
})

describe('needsLaneRoute：什么时候必须绕行', () => {
  const src = box(464, 100)
  const dst = box(828, 100)
  const base = {
    phaseRows: true, singleColumn: false, srcCard: src, dstCard: dst, others: [] as CardBox[],
    y1: 130, y2: 130, x1: src.right + 6, dstAnchorX: dst.left - 6,
  }

  it('同排相邻、中间无卡 → 用水平贝塞尔，不绕行', () => {
    expect(needsLaneRoute(base)).toBe(false)
  })

  it('两卡纵向不重叠（跨行）→ 必须绕行（否则线横穿中间那排卡）', () => {
    expect(needsLaneRoute({ ...base, dstCard: box(828, 700) })).toBe(true)
  })

  it('水平段被别的卡挡住 → 绕行', () => {
    // 中间塞一张卡，正好压在 y=130 的水平带上
    expect(needsLaneRoute({ ...base, others: [box(600, 60)] })).toBe(true)
  })

  it('单列堆叠不走这套正交绕行（卡片撑满整宽，列缝按 CELL_W 算必然落进卡内）', () => {
    // 实测 700px 下：绕行把线从卡片中部竖走，971 个采样点穿卡；交给 Bus 分支才对
    expect(needsLaneRoute({ ...base, singleColumn: true })).toBe(false)
  })

  it('没有相位分行（01/02 线性链）→ 不启用新路由，保持原行为', () => {
    expect(needsLaneRoute({ ...base, phaseRows: false, dstCard: box(828, 700) })).toBe(false)
  })
})

describe('行缝：跨行横线必须走在行与行之间', () => {
  /** 该 y 是否被任何一张卡在纵向覆盖（即这条横线会压到卡上） */
  const coveredAt = (y: number, cards: CardBox[]) =>
    cards.some((r) => y > r.top + 3 && y < r.bottom - 3)

  it('中间隔着一行卡时，行缝必须避开那一行（取最短的合法空档即可，不必绕到最下面）', () => {
    const src = box(464, 100, CELL_W, 160)   // 底 260
    const dst = box(464, 900, CELL_W, 160)   // 顶 900
    const middleRow = [box(464, 400, CELL_W, 400), box(828, 400, CELL_W, 400)] // 400..800
    const gy = pickRowGutter({ below: true, srcCard: src, dstCard: dst, others: middleRow, shift: 0 })
    // 核心不变量：横线所在高度不被中间那排卡覆盖
    expect(coveredAt(gy, middleRow)).toBe(false)
    // 且落在源卡与目标卡之间（不越过目标）
    expect(gy).toBeGreaterThan(src.bottom)
    expect(gy).toBeLessThan(dst.top)
  })

  it('中间行与源卡重叠时，行缝被推到该行下方（不能停在重叠带里）', () => {
    const src = box(464, 100, CELL_W, 300)  // 底 400
    const dst = box(464, 900, CELL_W, 160)
    const middleRow = [box(464, 350, CELL_W, 400)] // 350..750，与源卡重叠
    const gy = pickRowGutter({ below: true, srcCard: src, dstCard: dst, others: middleRow, shift: 0 })
    expect(coveredAt(gy, middleRow)).toBe(false)
    expect(gy).toBeGreaterThan(middleRow[0].bottom)
  })

  it('没有中间卡时贴近目标卡外侧 12px', () => {
    const src = box(0, 0, CELL_W, 160)
    const dst = box(0, 700, CELL_W, 160)
    expect(pickRowGutter({ below: true, srcCard: src, dstCard: dst, others: [], shift: 0 })).toBe(dst.top - 12)
  })

  it('多条边按 shift 错开，不叠成一根', () => {
    const src = box(0, 0, CELL_W, 160)
    const dst = box(0, 700, CELL_W, 160)
    const a = pickRowGutter({ below: true, srcCard: src, dstCard: dst, others: [], shift: -6 })
    const b = pickRowGutter({ below: true, srcCard: src, dstCard: dst, others: [], shift: 6 })
    expect(b - a).toBe(12)
  })

  it('向上回写（目标在上方）时行缝在目标卡下沿之外，且避开中间行', () => {
    const src = box(0, 900, CELL_W, 160)
    const dst = box(0, 100, CELL_W, 160)
    expect(pickRowGutter({ below: false, srcCard: src, dstCard: dst, others: [], shift: 0 })).toBe(dst.bottom + 12)
    const middleRow = [box(0, 400, CELL_W, 300)] // 400..700
    const gy = pickRowGutter({ below: false, srcCard: src, dstCard: dst, others: middleRow, shift: 0 })
    expect(coveredAt(gy, middleRow)).toBe(false)
  })
})

describe('同列判定：分行后不能只看 left', () => {
  it('相位分行：上一行第 1 列 → 下一行第 1 列 不算同列（否则跨行流转会画成 Bus 折线）', () => {
    expect(isSameColumn({ srcCard: box(464, 100), dstCard: box(464, 700), singleColumn: false })).toBe(false)
  })

  it('同一网格行的两张同 left 卡算同列', () => {
    expect(isSameColumn({ srcCard: box(464, 100), dstCard: box(464, 104), singleColumn: false })).toBe(true)
  })

  it('窄档单列堆叠：所有卡 left 相同且纵向不重叠，仍算同列（必须走 Bus 走廊）', () => {
    expect(isSameColumn({ srcCard: box(14, 0), dstCard: box(14, 400), singleColumn: true })).toBe(true)
  })
})

describe('单列 Bus 走廊：必须在所有卡片右缘之外', () => {
  it('走廊 x 大于任一卡片右缘（否则线会落进下一张卡内部）', () => {
    const cards = [box(14, 0, 593, 120), box(14, 300, 593, 120), box(14, 600, 593, 120)]
    const busX = singleColumnBusX(cards, 0)
    expect(busX).toBeGreaterThan(Math.max(...cards.map((c) => c.right)))
    // 多条边要往外散，往里散会立刻压回卡片
    expect(singleColumnBusX(cards, 1)).toBeGreaterThan(busX)
  })
})

describe('hBlocked：贴着边界走不算穿卡', () => {
  it('锚点间隙内的贴边线不判为遮挡', () => {
    const card = box(100, 100)
    // 从卡片右缘外 6px 出发向另一侧走，起点在卡外
    expect(hBlocked([card], 180, card.right + 6, card.right + 40)).toBe(false)
    // 从卡片正中穿过则判为遮挡
    expect(hBlocked([card], 180, card.left - 20, card.right + 20)).toBe(true)
  })

  it('纵向不重叠的卡不遮挡任何水平线', () => {
    const card = box(100, 500)
    expect(hBlocked([card], 180, 0, 1000)).toBe(false)
  })
})

describe('verticalOverlap', () => {
  it('上下相邻（不重叠）为 false，交错为 true', () => {
    expect(verticalOverlap(box(0, 0), box(0, 160))).toBe(false)
    expect(verticalOverlap(box(0, 0), box(0, 100))).toBe(true)
  })
})
