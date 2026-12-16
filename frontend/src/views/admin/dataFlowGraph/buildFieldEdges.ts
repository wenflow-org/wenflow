/**
 * 字段路由边几何构建（纯计算，从 DataFlowGraph.vue renderEdges 字段边循环拆出）。
 * 输入为已经测好的几何/高亮上下文，输出边几何与 far 徽标聚合；不改 DOM。
 */
import {
  PORT_GAP, gutterLeft, gutterRight, isSameColumn, isSingleColumn,
  needsLaneRoute, pickRowGutter, singleColumnBusX, stackedDrop,
} from '../edgeRoute'
import { familyOf, type FlowEdge, type StageFlow } from '../dataFlow'
import type { DisplayFlowStep, EdgeGeom, EdgeMode } from './types'

export interface FieldEdgeContext {
  flow: StageFlow
  edgeSet: FlowEdge[]
  flowSteps: DisplayFlowStep[]
  chipOutCard: Map<string, string>
  chipInCard: Map<string, string>
  chipAgent: Map<string, string>
  chipCardHit: Map<string, Set<string>>
  nodeRects: Map<string, DOMRect>
  cardRects: Map<string, DOMRect>
  groupRects: Map<string, DOMRect>
  relatedIds: Set<string>
  hoverChip: string
  hoverCard: string
  hoverFamily: string
  familyFocus: string
  focusId: string
  edgeFaded: boolean
  sinkBand: boolean
  usePhaseRows: boolean
}

export interface FarAggInfo {
  dir: 'out' | 'in'
  count: number
}

const FAR_SPAN = 700
const laneOf = (i: number) => i % 6
/** 向下箭头：直落分支专用（三角尖落在目标卡顶边） */
const downArrow = (x: number, y: number) => `M ${x - 4.2} ${y - 7} L ${x} ${y} L ${x + 4.2} ${y - 7} Z`
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export function buildFieldEdges(ctx: FieldEdgeContext): {
  outs: EdgeGeom[]
  farAgg: Map<string, Map<string, FarAggInfo>>
} {
  const {
    flow: f, edgeSet, chipOutCard, chipInCard, chipAgent, chipCardHit,
    nodeRects, cardRects, groupRects, relatedIds, hoverChip, hoverCard,
    hoverFamily, familyFocus, focusId, edgeFaded, sinkBand, usePhaseRows,
  } = ctx
  const rectOf = (role: string, id: string) => nodeRects.get(`${id}|${role}`)
  const outs: EdgeGeom[] = []
  const farAgg = new Map<string, Map<string, FarAggInfo>>()
  let lane = 0
  /** 连线去重：同一对卡片之间、同一数据族只画一根。
      展开字段后一条族里可能有 10+ 个字段字段级连线，全画会叠成一条粗带；
      连线表达的是「这一族从哪流到哪」，字段清单由卡片内展开承担。 */
  const seenPairs = new Set<string>()
  /* 编排层汇总出口（exitKind === 'orchestrator'）按**产出卡**去重，不按数据族：
     那张汇总卡自己不列数据族（只有一句「N 字段回传编排层」），按族分开画不携带信息，
     实测仿真页 31 条边里 25 条都指向它、长度 1700–2400px，全挤在列缝里成排竖线。
     改成每张产出卡一根线：25 → 7。落点仍由「卡片级锚点按对端相对高度摊开」负责。 */
  const sinkBySource = f.exitKind === 'orchestrator'
  for (const e of edgeSet) {
    const family = familyOf(e.fieldId)
    const srcRole: 'entry' | 'out' = e.kind === 'entry' ? 'entry' : 'out'
    let dstRole: 'in' | 'gate' | 'exit' = e.kind === 'exit' ? 'exit' : 'in'
    let srcCardKey = srcRole === 'entry'
      ? '__entry__'
      : (e.from === `${f.agentId}\0__gate__`
        ? f.agentId
        : (chipOutCard.get(e.from) || chipAgent.get(e.from) || ''))
    let dstCardKey = dstRole === 'exit'
      ? '__exit__'
      : (e.kind === 'internal' && e.toAgent
        ? e.toAgent
        : (chipInCard.get(e.to) || chipAgent.get(e.to) || ''))
    /* 入口边（2026-12-10）：上游字段若直接指定了本阶段某个 skill（无桥接装配器的阶段，
       如 #180 之后的 profile），目标就是那张卡的输入组，不再走闸口——闸口在这里根本不存在。 */
    if (e.kind === 'entry') {
      if (e.toAgent) { dstRole = 'in'; dstCardKey = e.toAgent }
      else { dstRole = 'gate'; dstCardKey = f.agentId }
    }
    /* 折叠成员卡不在 DOM 里（2026-12-10）：锚点改挂到胶囊卡上。
       成员有字段路由时芯片已并进胶囊，组级锚点仍然成立。 */
    const alias = f.collapseAlias
    if (alias) {
      srcCardKey = alias[srcCardKey] || srcCardKey
      dstCardKey = alias[dstCardKey] || dstCardKey
    }
    /* 闸口 → 下游 Skill（2026-12-09）：源端是胶囊本体，不是某个字段芯片。 */
    const fromGate = e.from === `${f.agentId}\0__gate__`

    /* 叶子芯片可能因分组折叠不在 DOM 里：回退到同卡、同角色、同数据族的组头。
       两条锚点统一返回 rect + 稳定 key（组级连线按 key 去重）。 */
    const anchorOf = (role: 'entry' | 'out' | 'in' | 'gate' | 'exit', chipId: string, cardKey: string) => {
      /* 闸口锚点的 key 方向是 `gate|<agentId>`（collectRects 写的就是这个格式），
         而这里通用拼法会变成 `<chipId>|gate`。两者永远对不上 → entry 边全部被丢掉
         （03 课堂教学 / 02 路径规划的「上游输入 → 本阶段」那条线整段消失，连带悬停
         入口卡时整块画布变暗却一条线都不亮）。闸口必须走专用分支。 */
      const chip = role === 'gate'
        ? nodeRects.get(`gate|${cardKey}`)
        : rectOf(role, chipId)
      if (chip) return { rect: chip, key: role === 'gate' ? `gate|${cardKey}` : `chip|${role}|${chipId}`, group: false }
      const group = groupRects.get(`group|${cardKey}|${role}|${family}`)
      if (group) return { rect: group, key: `group|${cardKey}|${role}|${family}`, group: true }
      /* 编排层汇总出口（2026-12-10）不列字段组，只有卡片本体——锚点退到卡：
         data-gate-anchor 由出口卡自己挂着，坐标就是卡片外框。 */
      const cardAnchor = nodeRects.get(`gate|${cardKey}`)
      return cardAnchor ? { rect: cardAnchor, key: `gate|${cardKey}`, group: true } : null
    }
    const src = anchorOf(srcRole, e.from, srcCardKey)
      /* 闸口 → 下游 Skill（2026-12-09）：胶囊里的字段不出芯片，锚点只能是闸口本体。
         srcRole 在这里是 'out'，而闸口锚点存在 `gate|<agentId>` 下，通用拼法必然落空。 */
      ?? (fromGate ? anchorOf('gate', e.from, f.agentId) : null)
    let dst = anchorOf(dstRole, e.to, dstCardKey)
    // 内部边：输入叶子/组都没命中时，回退到闸口卡（桥接分发字段在闸口里）
    if (!dst && e.kind === 'internal') {
      dstRole = 'gate'
      dstCardKey = chipAgent.get(e.to) || dstCardKey
      dst = anchorOf('gate', e.to, dstCardKey)
    }
    if (!src || !dst) continue
    const srcCard = cardRects.get(srcCardKey)
    const dstCard = cardRects.get(dstCardKey)
    if (!srcCard || !dstCard) continue
    const quiet = src.group || dst.group
    /* 汇总出口按产出卡去重（见上面的 sinkBySource）；其余仍按「卡片对 + 数据族」 */
    const pairKey = sinkBySource && dstRole === 'exit'
      ? `${srcCardKey}|__sink__`
      : `${srcCardKey}|${dstCardKey}|${family}`
    if (seenPairs.has(pairKey)) continue
    seenPairs.add(pairKey)
    const srcChip = src.rect
    const dstChip = dst.rect
    /* 走线判据全部在 edgeRoute.ts（纯函数 + 单测）：
       这套逻辑是 2026-12-09 为了「4K 连线穿卡」在浏览器里靠逐点采样子路径迭代出来的，
       留在组件里就只能靠肉眼回归。这里只负责喂几何、拿决定。 */
    const allCards = [...cardRects.values()]
    const singleColumn = isSingleColumn(allCards)
    /* 锚点与走线按「两卡是不是同一列」分派（2026-10-13 三段并列后新增）：
       - 同列（本阶段列内部的步骤间/闸口→步骤）：源右缘 → 列右走廊竖走 → 目标右缘（原 Bus 折线）
       - 跨列（上游→本阶段 / 本阶段→下游）：源右缘 → 目标左缘的水平三次贝塞尔（与总览画布同一语汇）。
         目的卡锚点在左缘，箭头随之朝右（指向卡内）。
       列归属直接从实测 rect 推（isSameColumn 内含「分行后不能只看 left」的修正与单列例外） */
    const sameCol = isSameColumn({ srcCard, dstCard, singleColumn })
    const dstIsRight = dstCard.left > srcCard.left + 2
    const dstAnchorLeft0 = !sameCol && dstIsRight
    let y1 = clamp(srcChip.top + srcChip.height / 2, srcCard.top + 4, srcCard.bottom - 4)
    /* 锚点只认**卡片外框**（2026-12-09 用户走查硬约束）：
       - 起点 X = 源卡 right + PORT_GAP，终点 X = 目标卡 left − PORT_GAP（跨列向右）
         或目标卡 right + PORT_GAP（同列 Bus）。
       - Y = 数据族行的垂直中线（上面的 y1/y2），不再用芯片/文字元素的内部坐标。
       原因：组行是整卡宽的一行，旧代码用 group.left − 3 当终点，箭头会落进卡片内边距、
       直接戳在数据族名字上；用 group.right + 3 当起点同理会被卡边框裁掉一半。
       全部换算成「相对 SVG 根的坐标」由 measure() 统一做（rect − svgRect），本函数只吃结果。 */
    const x1 = srcCard.right + PORT_GAP
    const x2 = dstAnchorLeft0 ? dstCard.left - PORT_GAP : dstCard.right + PORT_GAP
    let y2 = clamp(dstChip.top + dstChip.height / 2, dstCard.top + 4, dstCard.bottom - 4)
    /* 卡片级锚点的落点摊开（2026-12-10 用户：线还是没接好）。
       闸口胶囊（教学入口）只有「分发 N 字段」一行、没有字段芯片，所以从它进出的边
       共用同一个锚点矩形：入口三族字段全扎在胶囊左缘中心、分发四条又从同一点射出，
       画面上是一坨箭头 + 互相交叉的扇面。芯片级锚点（每族一行）本来就有各自的 y，不动；
       卡片级锚点按「对端在卡片上的相对高度」摊开——单调映射，不会把顺序打乱成交叉。 */
    const isCardAnchor = (r: { left: number; right: number }, c: { left: number; right: number }) =>
      Math.abs(r.left - c.left) < 1.5 && Math.abs(r.right - c.right) < 1.5
    const spreadOnCard = (card: { top: number; height: number }, frac: number) =>
      card.top + 10 + Math.max(0, Math.min(1, frac)) * Math.max(0, card.height - 20)
    if (dstCard.height > 1 && isCardAnchor(dstChip, dstCard)) {
      y2 = spreadOnCard(dstCard, (y1 - srcCard.top) / srcCard.height)
    }
    if (srcCard.height > 1 && isCardAnchor(srcChip, srcCard)) {
      y1 = spreadOnCard(srcCard, (dstChip.top + dstChip.height / 2 - dstCard.top) / dstCard.height)
    }
    /* 汇入编排层的落点：不再按数据族分配槽位——汇总卡不列族，按族分槽只会让同一张产出卡
       的几条线落在互不相干的位置。上面「卡片级锚点按对端相对高度摊开」已经把它们按
       产出卡的高度顺序排好（单调 ⇒ 不交叉）。 */
    const linked = relatedIds.has(e.from) && relatedIds.has(e.to)
    const cardHit = !!hoverCard && (
      (chipCardHit.get(e.from)?.has(hoverCard) ?? false)
      || (chipCardHit.get(e.to)?.has(hoverCard) ?? false)
    )
    const famHover = (hoverFamily && family === hoverFamily)
      || (familyFocus && family === familyFocus)
    const highlight = linked
      || cardHit
      || (!!hoverChip && hoverChip === e.from)
      || !!famHover
    /* dimmed 先按逐边判据算，最后再统一裁决（见本循环之后的 anyHighlight）：
       悬停一张**没有接入任何连线**的卡（03 课堂教学的入口卡、仿真的纯服务卡）时，
       逐边判据会把所有边都判成「不是这条」→ 整块画布压到 0.12，一条都不亮。
       读起来像「画布坏了」。没有可高亮对象时应该保持默认亮度，而不是全暗。 */
    const dimmed = (!!focusId || !!familyFocus || !!hoverChip || !!hoverFamily || !!hoverCard)
      && !linked && !cardHit && !famHover && hoverChip !== e.from
    const spanY = Math.abs(y2 - y1)
    /* far 只对同列成立：跨列边线是横向贝塞尔（永远贴着走廊横向走，不沿卡片栈竖排），
       不该被「纵向跨度大」降级成端口徽标——那是把「交给下游」这条主线藏起来。 */
    /* 回传编排层：汇总是整行铺在最后的（见 sinkBand），回传线走「列缝直落」，
       不参与 far 降级——那段 spanY 天然就大，降成徽标等于把线全藏了。 */
    const toSink = sinkBand && dstRole === 'exit'
    const mode: EdgeMode = !toSink && sameCol && spanY > FAR_SPAN ? 'far' : 'near'
    /* 默认 55% 透明度（2026-12-05 第四轮）：族色藏在半透明后面——
       一屏十几条线时能看出「这一束是同一族」，又不至于抢过卡片本身。
       悬停 / 聚焦那条链路时提到 100%，其余压到 12%：交互反馈才是「给满颜色」的时刻。
       组级（折叠态）连线也用族色，只是再淡一档——但 2026-12-11 浅色走查发现：
       quiet 色本身是发丝线色 + 0.45 透明度，白底上整段消失。现在 quiet 用 muted 墨色、
       默认 0.8：它讲的是结构（哪组字段去哪），默认就该读得见，不能靠悬停才出现。 */
    const baseOp = edgeFaded ? (quiet ? 0.8 : 0.55) : 0
    const op = highlight ? 1 : dimmed ? 0.12 : baseOp
    const dotOp = highlight ? 1 : dimmed ? 0.15 : edgeFaded ? (quiet ? 0.9 : 0.7) : 0.3
    if (mode === 'far') {
      // 不画线：登记端口徽标（双向：源卡「下游」，目标卡「上游」）
      if (!farAgg.has(srcCardKey)) farAgg.set(srcCardKey, new Map())
      if (!farAgg.has(dstCardKey)) farAgg.set(dstCardKey, new Map())
      const out = farAgg.get(srcCardKey)!.get(dstCardKey)
      farAgg.get(srcCardKey)!.set(dstCardKey, { dir: 'out', count: out?.count ?? 1 })
      const inn = farAgg.get(dstCardKey)!.get(srcCardKey)
      farAgg.get(dstCardKey)!.set(srcCardKey, { dir: 'in', count: inn?.count ?? 1 })
      continue
    }
    /* ===== 走线分派（2026-12-09 相位分行后重写） =====
       分行前所有步骤在同一行，任何竖线都落在两卡之间的空档里，所以「右缘 +40 竖走」够用。
       分行后同一列的卡上下叠起来，旧规则会直接穿卡——4K 实测：闸口→教学回合的紫线
       横穿开场卡，跨行横线横穿整排（用户报「4k 连线有问题」）。根因是列宽 300 而闸口
       胶囊只有 156，`x1 + 40` 仍落在它自己那一格里。

       现在分两种走法，竖线只走**列缝**、横线只走**行缝**，结构上不可能压到卡片：
       · 同一行且中间没有别的卡 → 水平贝塞尔（最好看的一档，保留）
       · 其余 → 正交绕行：源右缘 → 列缝竖走 → 行缝横走 → 目标侧列缝竖走 → 目标边缘 */
    const bandRects = [...cardRects.entries()]
      .filter(([k]) => k !== srcCardKey && k !== dstCardKey)
      .map(([, r]) => r)
    /* 同列紧邻 → 直落（2026-12-10）：车道上两张相邻卡只隔 14px，再从右缝绕一圈
       会画出 483px 的线贴着卡片跑，读起来像没接上。中间夹着卡时 stackedDrop 返回 null。
       只在相位列布局里成立：那条车道内「上下相邻」就是执行序的下一步；
       无相位布局的「主链行 + 旁路行」上下相邻是两条泳道，竖着连会被读成流转。 */
    const drop = sameCol && usePhaseRows ? stackedDrop({ srcCard, dstCard, others: bandRects }) : null
    const useLaneRoute = !drop && !toSink && needsLaneRoute({
      singleColumn, srcCard, dstCard, others: bandRects, y1, y2, x1,
      dstAnchorX: dstAnchorLeft0 ? dstCard.left - PORT_GAP : dstCard.right + PORT_GAP,
    })
    /** 向下箭头（直落分支专用）：三角尖落在目标卡顶边 */
    let d: string
    let dstAnchorLeft = dstAnchorLeft0
    let arrowOverride: string | null = null
    /* 起点/终点：直落分支两端都改成卡片底边中段，不再走「源右缘 → 目标左/右缘」那套锚点 */
    let xStartOut = x1
    let yStartOut = y1
    let xEndOut = x2
    if (toSink) {
      /* 汇总条落点（2026-12-10）：源右缘 → 本列右侧列缝 → 垂直落到条子顶边。
         各列在自己的缝里下行，互不交叉，也不再横穿被卡片塞满的「评测」列。
         末列没有下一列，缝在卡片右缘外 12px，只能向**外**错开：
         (lane-2.5)*6 在 -15px 时会把竖线推进卡片里（实测穿卡 483px）。 */
      const laneIdx = laneOf(lane++)
      const natural = gutterRight(allCards, srcCard)
      /* 末列的「缝」是卡片右缘外 12px（函数退化值），只能向**外**错开；
         中间的缝可以左右散。错开后仍要压在卡片外 8px 以上——
         上一版没夹住，(lane-2.5)*6 在 -15px 时把竖线推进卡片 3px，实测穿卡 480px。 */
      const isLastCol = Math.abs(natural - (srcCard.right + 12)) < 0.5
      const gx = isLastCol
        ? natural + laneIdx * 6
        : Math.max(natural + (laneIdx - 2.5) * 6, srcCard.right + 8)
      const yEnd = dstCard.top - PORT_GAP
      d = `M ${x1} ${y1} L ${gx} ${y1} L ${gx} ${yEnd}`
      arrowOverride = downArrow(gx, yEnd)
      xEndOut = gx
      y2 = yEnd
      dstAnchorLeft = false
    } else if (drop) {
      /* 多条边同落一对相邻卡时并列下移（12px 一档）：直落段只有 10px 高，
         靠横向错开区分，不靠颜色——颜色是数据族的，不是边的序号。 */
      const x = drop.x + (laneOf(lane++) - 2.5) * 12
      d = `M ${x} ${drop.y1} L ${x} ${drop.y2}`
      arrowOverride = downArrow(x, drop.y2)
      xStartOut = x
      yStartOut = drop.y1
      xEndOut = x
      y2 = drop.y2
      dstAnchorLeft = false
    } else if (useLaneRoute) {
      const toRight = dstCard.left > srcCard.left + 2
      const toLeft = dstCard.left < srcCard.left - 2
      const sameColumn = !toRight && !toLeft
      /* 列缝选择（2026-12-09 三处实测修正）：
         · 向右：源右侧缝 → 目标左侧缝；
         · 向左：源左侧缝 → 目标右侧缝；
         · **同一列（闸口 → 本行第一张卡就是这种）**：两侧必须取同一条缝，
           否则会「先向右出、再横穿回左列」，线把整张卡劈成两半
           （实测 4K 下闸口→教学回合的 4 条线全从这个bug出来）。
         同列时统一走右侧缝：闸口只有 156 宽、卡是 300 宽，右缝对两者都在卡外。 */
      /* 列缝按 lane 错开（2026-12-10）：五条边同去出口时共用同一条缝（x=1517），
         竖段完全重合 → 画面上是一根粗线，分不清谁接到谁。64px 的缝里 ±20 仍有余量。 */
      const laneShift = (laneOf(lane++) - 2.5) * 8
      const gxRight = gutterRight(allCards, srcCard)
      const gx1 = (toLeft ? gutterLeft(allCards, srcCard) : gxRight) + laneShift
      const gx2 = (sameColumn ? gxRight : toLeft ? gutterRight(allCards, dstCard) : gutterLeft(allCards, dstCard)) + laneShift
      /* 行缝：横穿用的水平空档。候选扫描版（见 edgeRoute.pickRowGutter）——
         不再需要判断「往上还是往下」，也不会把线停在某张卡的纵向区间里。 */
      const gy = pickRowGutter({
        srcCard, dstCard, others: bandRects,
        shift: laneShift,
        y1, y2,
        x1: gx1, x2: gx2,
      })
      /* 进入点只由「目标在源的哪一侧」决定：
         · 向右 → 目标左缘（箭头朝右指进卡内）
         · 向左 / 同列 → 目标右缘（箭头朝左指进卡内）
         同列不能从左缘进：竖向走的是右缝，从右缝横到左缘会横穿目标卡本身
         （实测 4K 下闸口→教学回合那 4 条线正是这么劈开的）。 */
      const xEnd = toRight ? dstCard.left - PORT_GAP : dstCard.right + PORT_GAP
      dstAnchorLeft = toRight
      d = [
        `M ${x1} ${y1}`,
        `L ${gx1} ${y1}`,
        `L ${gx1} ${gy}`,
        `L ${gx2} ${gy}`,
        `L ${gx2} ${y2}`,
        `L ${xEnd} ${y2}`,
      ].join(' ')
    } else if (!sameCol) {
      if (spanY > 260) {
        /* 纵向跨度大的跨列边改走正交折线：贝塞尔在 dy 远大于 dx 时几乎是一根竖线，
           会从卡片上下方斜切回来，看着像连错了行（2026-11-10 用户「这根线的位置就不对」）。
           折线统一在列间走廊竖走、再水平接到目标芯片，起止行一眼可对；
           走廊按 lane 分散，几十条边不会叠成一根。 */
        const laneX = (x1 + x2) / 2 + (laneOf(lane++) - 1.5) * 7
        const sx = dstAnchorLeft ? 1 : -1
        const r = Math.min(10, Math.abs(x2 - x1) / 2, spanY / 2)
        const dir = y2 > y1 ? 1 : -1
        d = [
          `M ${x1} ${y1}`,
          `L ${laneX - sx * r} ${y1}`,
          `Q ${laneX} ${y1} ${laneX} ${y1 + dir * r}`,
          `L ${laneX} ${y2 - dir * r}`,
          `Q ${laneX} ${y2} ${laneX + sx * r} ${y2}`,
          `L ${x2} ${y2}`,
        ].join(' ')
      } else {
        // 跨列短程：水平贝塞尔（控制点落在两端中点 → 曲线整体只在中点带内起伏，不插回卡片）
        const dx = Math.max(24, Math.round(Math.abs(x2 - x1) / 2))
        d = dstAnchorLeft
          ? `M ${x1} ${y1} C ${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1 - dx} ${y1} ${x2 + dx} ${y2} ${x2} ${y2}`
      }
    } else {
      /* 同列走线：卡右缘 → 走廊竖走 → 目标卡右缘。
         单列堆叠（窄档）时卡片撑满整宽，「右缘 +40」会落在下一张卡内部
         （实测 700px 下 11 条线全部横穿卡片）；那时走廊必须放到**所有卡片右缘之外**，
         且多条边要往外散（往里散会立刻压回卡片），可用余量就是 pipe 右内边距。 */
      const busX = singleColumn
        ? singleColumnBusX(cardRects.values(), laneOf(lane++))
        : x1 + 40 - laneOf(lane++) * 9
      if (Math.abs(y2 - y1) < 1) {
        d = `M ${x1} ${y1} L ${x2} ${y2}` // 同高兜底
      } else {
        const r = Math.min(8, Math.abs(y2 - y1) / 2)
        const dir = y2 > y1 ? 1 : -1
        d = [
          `M ${x1} ${y1}`,
          `L ${busX} ${y1}`,
          `Q ${busX} ${y1} ${busX} ${y1 + dir * r}`,
          `L ${busX} ${y2 - dir * r}`,
          `Q ${busX} ${y2} ${x2} ${y2}`,
        ].join(' ')
      }
    }
    outs.push({
      d,
      /* 连线颜色一律走族色（2026-12-05 第四轮改正）：上一版这里写着
         `quiet && !highlight ? 'var(--dfg-edge-quiet)' : e.hue`，而 quiet 的判据是
         「源或目标是折叠分组」——默认视图里 15 个组全是折叠态，于是**全部**连线都被
         换成浅灰，族色一条也出不来，整块画布退化成黑白线框。
         现在灰色只留给「被淡化」这一种状态（op 压到 0.12 时它自然退后），
         线本身的色相始终是族色。 */
      hue: e.hue,
      x1: xStartOut, y1: yStartOut, x2: xEndOut, y2,
      arrow: arrowOverride ?? (dstAnchorLeft
        ? `M ${xEndOut - 7} ${y2 - 4.2} L ${xEndOut} ${y2} L ${xEndOut - 7} ${y2 + 4.2} Z`
        : `M ${xEndOut + 7} ${y2 - 4.2} L ${xEndOut} ${y2} L ${xEndOut + 7} ${y2 + 4.2} Z`),
      op,
      dotOp,
      highlight,
      dimmed,
      quiet,
      mode,
      fieldId: e.fieldId, from: e.from, to: e.to,
    })
  }

  return { outs, farAgg }
}
