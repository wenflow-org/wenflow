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
  stackedDrop,
  verticalOverlap,
  type CardBox,
} from '../edgeRoute'

const box = (left: number, top: number, w = CELL_W, h = 160): CardBox => ({
  left, top, right: left + w, bottom: top + h,
})

describe('列缝：只在卡片列之间（按实际右缘算）', () => {
  it('两列时间隙在两卡之间，末列/首列退到卡片外侧', () => {
    const a = box(0, 0)
    const b = box(364, 0)
    const cards = [a, b]
    expect(columnLefts(cards)).toEqual([0, 364])
    expect(gutterRight(cards, a)).toBe((CELL_W + 364) / 2) // 332，落在 300..364 的空档里
    expect(gutterRight(cards, b)).toBe(364 + CELL_W + 12)   // 末列：卡片外侧
    expect(gutterLeft(cards, a)).toBe(-12)
    expect(gutterLeft(cards, b)).toBe((CELL_W + 364) / 2)
  })

  /* 2026-12-10 实测：旧实现用 `left + CELL_W` 推定右缘，闸口胶囊只有 156 宽，
     `(434+300+654)/2 = 694` 而下一列从 654 起 —— 走廊整段落进下一张卡，竖线穿卡 54px。 */
  it('窄胶囊（156）与窄出口卡（168）落缝时都不越过下一列左缘', () => {
    const pill = box(434, 58, 156, 59)
    const next = box(654, 58)
    expect(gutterRight([pill, next], pill)).toBe((590 + 654) / 2)
    const sink = box(1572, 455, 168, 142)
    const prev = box(1162, 99)
    expect(gutterLeft([prev, sink], sink)).toBe((1462 + 1572) / 2)
  })

  it('单列堆叠：两侧缝都在卡片外侧，绝不落回卡片内部', () => {
    // 2026-12-09 实测：原实现 `left + CELL_W + 30` 在单列时算到画布外，竖线跑出可视区
    const cards = [box(14, 0), box(14, 300), box(14, 600)]
    expect(columnLefts(cards)).toEqual([14])
    expect(isSingleColumn(cards)).toBe(true)
    const first = cards[0]
    expect(gutterRight(cards, first)).toBeGreaterThan(14 + CELL_W)
    expect(gutterLeft(cards, first)).toBeLessThan(14)
  })
})

describe('needsLaneRoute：什么时候必须绕行', () => {
  const src = box(464, 100)
  const dst = box(828, 100)
  const base = {
    singleColumn: false, srcCard: src, dstCard: dst, others: [] as CardBox[],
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

  it('无相位布局（学情主链行 + 旁路行）同样启用：跨行时贝塞尔会横穿中间那排', () => {
    // 2026-12-10 实测学情页：旁路卡→出口的横线整段压过「学习表现预测」292px。
    // 原先靠 phaseRows 挡掉了非相位布局，正好把这类图漏在旧兜底走法里；现在两种布局同一套判据。
    expect(needsLaneRoute({ ...base, dstCard: box(828, 700) })).toBe(true)
  })
})

describe('行缝：横穿必须走在空档里，且不绕远', () => {
  const blockedAt = (y: number, cards: CardBox[], x1: number, x2: number) => hBlocked(cards, y, x1, x2)

  it('中间一排卡挡着时，横线落在源/目标之间的空档里（不压卡）', () => {
    const src = box(464, 100, CELL_W, 160)   // 100..260
    const dst = box(464, 900, CELL_W, 160)   // 900..1060
    const middleRow = [box(600, 400, 600, 400)] // 400..800，横跨走廊
    const gy = pickRowGutter({
      srcCard: src, dstCard: dst, others: middleRow, shift: 0,
      y1: 130, y2: 930, x1: 770, x2: 940,
    })
    expect(blockedAt(gy, [src, dst, ...middleRow], 770, 940)).toBe(false)
    expect(gy).toBeGreaterThan(src.bottom - 20)
    expect(gy).toBeLessThan(dst.top + 20)
  })

  /* 2026-12-10 实测：仿真「评测」列三张高卡首尾相接（379 / 673 / 999），
     learn-turn→出口 的横线原来停在 y=290，正好压在 referee 的纵向区间里（294px 穿卡）。 */
  it('目标列被三张高卡填满时，横线钻进 14px 的行缝而不是压在卡上', () => {
    const src = box(752, 292, CELL_W, 369)    // 292..661
    const dst = box(1526, 455, 168, 142)      // 出口卡 455..597
    const col = [box(1116, 99, CELL_W, 280), box(1116, 393, CELL_W, 280), box(1116, 687, CELL_W, 312)]
    const gy = pickRowGutter({
      srcCard: src, dstCard: dst, others: col, shift: 0,
      y1: 604, y2: 512, x1: 1096, x2: 1483,
    })
    expect(blockedAt(gy, [src, dst, ...col], 1096, 1483)).toBe(false)
  })

  it('整排都被堵死时退到所有卡之外（兜底候选永远存在）', () => {
    const wall = [box(-500, -500, 3000, 4000)]
    const src = box(0, 0, CELL_W, 100)
    const dst = box(0, 200, CELL_W, 100)
    const gy = pickRowGutter({
      srcCard: src, dstCard: dst, others: wall, shift: 0,
      y1: 50, y2: 250, x1: 306, x2: 400,
    })
    expect(gy < wall[0].top || gy > wall[0].bottom).toBe(true)
  })

  /* 2026-12-10 回钩：胶囊与回合卡同顶（都从 y=99 起），旧实现按卡片上沿判方向 → 往上找，
     行缝跑到入口卡上方 39，整条线绕出画布顶再折回来。距离折扣把行缝压回两端之间。 */
  it('两端之间有可用空档时不会绕到锚点之外（不画回钩）', () => {
    const src = box(0, 0, 156, 100)
    const dst = box(364, 0, CELL_W, 400)
    const gy = pickRowGutter({
      srcCard: src, dstCard: dst, others: [], shift: 0,
      y1: 50, y2: 300, x1: 162, x2: 358,
    })
    expect(gy).toBeGreaterThanOrEqual(50)
    expect(gy).toBeLessThanOrEqual(300)
  })

  it('多条边按 shift 错开，不叠成一根', () => {
    const src = box(464, 100, CELL_W, 160)
    const dst = box(464, 900, CELL_W, 160)
    const middleRow = [box(600, 400, 600, 400)]
    const a = pickRowGutter({ srcCard: src, dstCard: dst, others: middleRow, shift: -10, y1: 130, y2: 930, x1: 770, x2: 940 })
    const b = pickRowGutter({ srcCard: src, dstCard: dst, others: middleRow, shift: 10, y1: 130, y2: 930, x1: 770, x2: 940 })
    expect(a).not.toBe(b)
  })
})

describe('stackedDrop：同列紧邻直接底→顶', () => {
  it('同列、只隔一个车道缝 → 垂直直落，落在两卡重叠区的中点', () => {
    const src = box(0, 0, CELL_W, 440)
    const dst = box(0, 456, CELL_W, 280) // 车道缝 16px
    const drop = stackedDrop({ srcCard: src, dstCard: dst, others: [] })
    expect(drop).not.toBeNull()
    expect(drop!.x).toBe(150)
    expect(drop!.y1).toBe(442)
    expect(drop!.y2).toBe(454)
  })

  it('窄胶囊落向宽卡时取重叠区中点（不在胶囊右角上）', () => {
    const src = box(0, 0, 156, 59)
    const dst = box(0, 73, CELL_W, 200)
    const drop = stackedDrop({ srcCard: src, dstCard: dst, others: [] })
    expect(drop!.x).toBe(78)
  })

  it('中间夹着别的卡 / 跨列 / 间距过大 → 不直落（交给列缝绕行）', () => {
    const src = box(0, 0, CELL_W, 160)
    const dst = box(0, 400, CELL_W, 160)
    expect(stackedDrop({ srcCard: src, dstCard: dst, others: [box(0, 200, CELL_W, 160)] })).toBeNull()
    expect(stackedDrop({ srcCard: src, dstCard: box(364, 176, CELL_W, 160), others: [] })).toBeNull()
    // 隔了 240px：中间本该有东西，硬连成一条竖线会读成「跳过了一步」
    expect(stackedDrop({ srcCard: src, dstCard: dst, others: [] })).toBeNull()
  })

  it('目标在上方（反向）不直落', () => {
    const src = box(0, 456, CELL_W, 280)
    const dst = box(0, 0, CELL_W, 440)
    expect(stackedDrop({ srcCard: src, dstCard: dst, others: [] })).toBeNull()
  })
})

describe('同列判定：转置成相位列后，同 left 就是同列', () => {
  it('同一相位列内上下相邻 → 同列（走 Bus 走廊，不能从右缘横着穿出去）', () => {
    // 2026-12-10 相位由「行」改为「列」：同一个 left 的上下两张卡属于同一相位，必须竖着连。
    // 旧实现要求 sameRow，会把它们判成跨列 → 线从右缘横切整排。
    expect(isSameColumn({ srcCard: box(464, 100), dstCard: box(464, 700), singleColumn: false })).toBe(true)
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
