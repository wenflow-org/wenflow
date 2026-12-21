/**
 * DataFlowGraph 连线渲染（实测 DOM 位置 → Bus 总线 / 相位列路由）。
 * 拆分自 DataFlowGraph.vue（行为不变），字段边几何在 buildFieldEdges.ts。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { PORT_GAP, stackedDrop } from '../edgeRoute'
import type { FlowChip, StageFlow } from '../dataFlow'
import { buildFieldEdges } from './buildFieldEdges'
import type { DisplayFlowStep, EdgeGeom, FarPort } from './types'

export interface DfgEdgeOptions {
  flow: ComputedRef<StageFlow | undefined>
  flowSteps: ComputedRef<DisplayFlowStep[]>
  entryVisible: ComputedRef<FlowChip[]>
  exitVisible: ComputedRef<FlowChip[]>
  relatedIds: ComputedRef<Set<string>>
  hoverChip: Ref<string>
  hoverCard: Ref<string>
  hoverFamily: Ref<string>
  familyFocus: Ref<string>
  focusId: Ref<string>
  edgeFaded: Ref<boolean>
  sinkBand: ComputedRef<boolean>
  usePhaseRows: ComputedRef<boolean>
  agentNameMap: Ref<Record<string, string>>
  viewRef: Ref<HTMLElement | null>
  pipeRef: Ref<HTMLElement | null>
  dfgZoom: Ref<number>
}

const downArrow = (x: number, y: number) => `M ${x - 4.2} ${y - 7} L ${x} ${y} L ${x + 4.2} ${y - 7} Z`
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export function useDfgEdges(options: DfgEdgeOptions) {
  const {
    flow, flowSteps, entryVisible, exitVisible, relatedIds,
    hoverChip, hoverCard, hoverFamily, familyFocus, focusId, edgeFaded,
    sinkBand, usePhaseRows, agentNameMap, viewRef, pipeRef, dfgZoom,
  } = options

  const pipeW = ref(0)
  const pipeH = ref(0)
  const edgeGeoms = ref<EdgeGeom[]>([])

  const nodeRects = ref(new Map<string, DOMRect>())
  // 卡片 key → 管道局部矩形（端口总线锚点用）
  let cardRects = new Map<string, DOMRect>()
  /** 折叠分组的组头矩形：key = `group|<cardKey>|<role>|<family>`，叶子未渲染时连线回退到组行 */
  let groupRects = new Map<string, DOMRect>()

  /* 采集卡片 / 组行的当前几何（相对 SVG 根）。
     2026-12-09 修「换分辨率/缩放后连线整体漂到卡片外面」：此前只有 measure() 写这份缓存，
     任何**不改变布局尺寸**的视觉变化（页面 zoom、窗口跨过 .ac 的断点、字体回流后的 centering）
     都不会触发 ResizeObserver，连线就会一直用旧坐标画。
     现在 renderEdges 每次渲染前都先采一次当前帧的 rect，坐标永远来自正在显示的那一帧。 */
  function collectRects(): boolean {
    const root = pipeRef.value
    if (!root) return false
    const z = dfgZoom.value || 1
    const svgEl = root.querySelector<SVGSVGElement>('.dfg-edges')
    const sr = (svgEl || root).getBoundingClientRect()
    if (!sr.width) return false
    pipeW.value = sr.width / z
    pipeH.value = sr.height / z
    const map = new Map<string, DOMRect>()
    const cardMap = new Map<string, DOMRect>()
    const rect = (r: DOMRect) =>
      new DOMRect((r.left - sr.left) / z, (r.top - sr.top) / z, r.width / z, r.height / z)
    for (const el of root.querySelectorAll<HTMLElement>('[data-card-key]')) {
      const key = el.getAttribute('data-card-key') || ''
      cardMap.set(key, rect(el.getBoundingClientRect()))
    }
    for (const el of root.querySelectorAll<HTMLElement>('[data-chip-id][data-chip-role]')) {
      const id = `${el.getAttribute('data-chip-id')}|${el.getAttribute('data-chip-role')}`
      map.set(id, rect(el.getBoundingClientRect()))
    }
    for (const el of root.querySelectorAll<HTMLElement>('[data-gate-anchor]')) {
      const id = `gate|${el.getAttribute('data-gate-anchor')}`
      map.set(id, rect(el.getBoundingClientRect()))
    }
    const groupMap = new Map<string, DOMRect>()
    for (const el of root.querySelectorAll<HTMLElement>('[data-group-key]')) {
      groupMap.set(`group|${el.getAttribute('data-group-key') || ''}`, rect(el.getBoundingClientRect()))
    }
    nodeRects.value = map
    cardRects = cardMap
    groupRects = groupMap
    return true
  }

  function measure(attempt = 0) {
    const root = pipeRef.value
    const view = viewRef.value
    if (!root || !view) return
    const z = dfgZoom.value || 1
    /* 先等「布局吃进当前 zoom」再量：写 zoom/宽度之后，布局要等到下一次绘制才刷新
       （离屏渲染实测 ~60ms），其间量到的是中间态，连线与卡片当场错位。
       判据直接读计算样式里的 zoom（2026-12-09 改）：横向流水线后内容宽常常大于视口宽，
       原来「层宽回到基准宽」的判据永远不成立，每次都要白等满 8 次重试。
       读不到 zoom（老浏览器返回 normal）就当作已就绪，照画不误。 */
    const appliedZoom = parseFloat((getComputedStyle(root) as unknown as { zoom?: string }).zoom || '')
    if (Number.isFinite(appliedZoom) && Math.abs(appliedZoom - z) > 0.01 && attempt < 8) {
      window.setTimeout(() => measure(attempt + 1), 20)
      return
    }
    /* pipe 现在是**内容层**（滚动视口是外层 .dfg-view）：
       ① 层的自有尺寸 = 实测尺寸 ÷ zoom（SVG 与卡片都在层自有 px 里）；
       ② 卡片/芯片 rect 相对**内容层** rect 的差值本身就含滚动量（层随滚动一起移动），
          所以**不再加回 scrollLeft/Top**——原实现参照物是滚动容器自身（容器边界不随自身滚动
          移动），才需要加回滚动量。这里再加一次就是双计（实测 135% 时坐标整体偏大 1.107 倍）。 */
    /* 量测原点就是**连线层自己**：SVG 用 viewBox + 100% 铺满内容层内边距盒，
       用户单位 = 内容层 CSS px；坐标从绘制面量起，缩放 / 内边距 / 设备像素比怎么变都对得上
       （4K + Windows 缩放下曾整体偏出卡片）。 */
    renderEdges()
  }

  function rectOf(role: string, id: string) {
    return nodeRects.value.get(`${id}|${role}`)
  }

  const edgeSet = computed(() => {
    const f = flow.value
    if (!f) return []
    const visibleFields = new Set(entryVisible.value.map((c) => c.fieldId))
    for (const s of flowSteps.value) {
      for (const c of [...s.inputChips, ...s.outputChips]) visibleFields.add(c.fieldId)
    }
    for (const c of exitVisible.value) visibleFields.add(c.fieldId)
    return f.edges.filter((e) => visibleFields.has(e.fieldId))
  })

  /* 折叠分组后叶子芯片不在 DOM 里，连线要用「芯片 → 所属卡片」映射回退到组头锚点。
     out/in 分开记：同一芯片既可能是 A 的产出、又是 B 的输入，卡片不同。 */
  const chipOutCard = computed(() => {
    const m = new Map<string, string>()
    for (const s of flowSteps.value) for (const c of s.outputChips) if (!m.has(c.id)) m.set(c.id, s.agentId)
    return m
  })
  const chipInCard = computed(() => {
    const m = new Map<string, string>()
    for (const s of flowSteps.value) for (const c of s.inputChips) if (!m.has(c.id)) m.set(c.id, s.agentId)
    return m
  })
  const chipAgent = computed(() => {
    const m = new Map<string, string>()
    for (const s of flowSteps.value) for (const c of [...s.inputChips, ...s.outputChips]) m.set(c.id, c.agentId)
    for (const c of entryVisible.value) m.set(c.id, c.agentId)
    for (const c of flow.value?.exit || []) m.set(c.id, c.agentId)
    return m
  })
  /** 卡片级聚光灯：判断某条边的任一端是否落在悬停卡片里 */
  const chipCardHit = computed(() => {
    const m = new Map<string, Set<string>>()
    const add = (id: string, card: string) => {
      const set = m.get(id) || new Set<string>()
      set.add(card)
      m.set(id, set)
    }
    for (const s of flowSteps.value) {
      for (const c of s.outputChips) add(c.id, s.agentId)
      for (const c of s.inputChips) add(c.id, s.agentId)
    }
    for (const c of entryVisible.value) add(c.id, '__entry__')
    for (const c of flow.value?.exit || []) add(c.id, '__exit__')
    return m
  })

  /** 长程端口徽标：跨多卡不画线 → 卡头显示「下游 … / 来自 … N」，点击滚动聚焦（2026-12-21 去 ↳ 字形） */
  const farPorts = ref<Record<string, FarPort[]>>({})
  const flashKey = ref('')

  /* 非本阶段步骤的 agent 名（steps.callsSkills 指向的通常是别的阶段的 skill，
     如 teaching 的装配卡内部调 profile-learning-predict）：先查本图步骤，再查 Agent 名册。 */
  function agentLabelOf(id: string) {
    const s = flowSteps.value.find((x) => x.agentId === id)
    if (s) return s.name.replace(/\s*Skill$/, '')
    // 名册名常带「 Skill」后缀，卡上已经有徽标，这里去掉（与 stepTitle 同口径）
    return (agentNameMap.value[id] || id.replace(/^skill:/, '')).replace(/\s*Skill$/, '')
  }

  function cardLabelOf(key: string) {
    const f = flow.value
    if (!f) return key
    if (key === '__entry__') return f.entryFrom?.stageName ? `入口·${f.entryFrom.stageName}` : '上游'
    if (key === '__exit__') return f.exitKind === 'orchestrator' ? '编排层' : '出口'
    const s = flowSteps.value.find((x) => x.agentId === key)
    return s ? s.name.replace(/ Skill$/, '') : key
  }

  /** remeasure=false 用于 hover / 数据族等只改样式不改布局的轻量重绘：
      复用已缓存的几何与锚点，跳过对全部卡片/芯片/组行的 getBoundingClientRect 读取。 */
  function renderEdges(remeasure = true) {
    const f = flow.value
    if (!f) return
    if (remeasure) {
      /* 每次量测先采一帧当前几何（2026-12-09）：渲染与量测同源，避免窗口缩放 / 页面 zoom
         后连线继续用旧坐标。 */
      if (!collectRects()) return
    }
    /* 折叠分组后叶子芯片可能一个都没渲染（默认态只剩组头），nodeRects 为空；
       此时组级连线仍然成立，不能按「没有芯片」提前退出。
       viewBox 同源：svg 用 preserveAspectRatio="none" 铺满内容层，只要 viewBox 与盒尺寸不同步
       （抽屉开关、字体回流、窗口缩放都可能让高度先变、量测后到），整层连线就会被等比拉伸。
       collectRects 每次把 pipeW/pipeH 一起写成当前帧的盒尺寸，所以这一次采集既是锚点来源，
       也是 viewBox 校准——不必再采第二遍。 */
    if (!nodeRects.value.size && !groupRects.size) return
    // 走廊：所有卡同宽同右缘，busX 在卡片右缘与管道右缘之间（lane 分散防叠）
    const { outs, farAgg } = buildFieldEdges({
      flow: f,
      edgeSet: edgeSet.value,
      flowSteps: flowSteps.value,
      chipOutCard: chipOutCard.value,
      chipInCard: chipInCard.value,
      chipAgent: chipAgent.value,
      chipCardHit: chipCardHit.value,
      nodeRects: nodeRects.value,
      cardRects,
      groupRects,
      relatedIds: relatedIds.value,
      hoverChip: hoverChip.value,
      hoverCard: hoverCard.value,
      hoverFamily: hoverFamily.value,
      familyFocus: familyFocus.value,
      focusId: focusId.value,
      edgeFaded: edgeFaded.value,
      sinkBand: sinkBand.value,
      usePhaseRows: usePhaseRows.value,
    })

    /* ----- 运行时对象边（2026-12-10 用户走查：看不出「装配课堂上下文」把东西交给了谁）-----
       这类边不是字段路由：define 里 `feeds` 声明的是「这个对象被直接传参给哪几步」
       （TeachingContextBuilder → 开场 / 教学回合）。画虚线 + 静默色，与芯片边区分：
       否则读者会以为上下文是从教学入口沿字段路由流进回合的。 */
    const objectSeen = new Set<string>()
    for (const st of flowSteps.value) {
      if (!st.feeds?.length) continue
      const srcCard = cardRects.get(st.agentId)
      if (!srcCard) continue
      for (const target of st.feeds) {
        const dstCard = cardRects.get(target)
        if (!dstCard) continue
        if (objectSeen.has(`${st.agentId}|${target}`)) continue
        objectSeen.add(`${st.agentId}|${target}`)
        const sameColumnObj = Math.abs(srcCard.left - dstCard.left) < 2
        const oy1 = clamp(srcCard.top + 26, srcCard.top + 4, srcCard.bottom - 4)
        let oy2 = clamp(dstCard.top + 26, dstCard.top + 4, dstCard.bottom - 4)
        let od: string
        let ox1: number
        let ox2: number
        let oArrow: string
        const objOthers = [...cardRects.entries()]
          .filter(([k]) => k !== st.agentId && k !== target)
          .map(([, r]) => r)
        /* 同列紧邻（装配 → 开场在同一车道上，隔 14px）：同样直落，理由同字段边 */
        const objDrop = usePhaseRows.value ? stackedDrop({ srcCard, dstCard, others: objOthers }) : null
        if (objDrop) {
          od = `M ${objDrop.x} ${objDrop.y1} L ${objDrop.x} ${objDrop.y2}`
          ox1 = objDrop.x
          ox2 = objDrop.x
          oArrow = downArrow(objDrop.x, objDrop.y2)
          oy2 = objDrop.y2
        } else if (sameColumnObj) {
          /* 同列但中间隔着别的卡：走右侧列缝，竖着下去再从目标右缘进——
             不能走左缘，那边是入口列的走廊。 */
          ox1 = srcCard.right + PORT_GAP
          ox2 = dstCard.right + PORT_GAP
          const busX = Math.max(srcCard.right, dstCard.right) + 26
          const dir = oy2 > oy1 ? 1 : -1
          const rr = Math.min(10, Math.abs(oy2 - oy1) / 2)
          od = [
            `M ${ox1} ${oy1}`,
            `L ${busX - 8} ${oy1}`,
            `Q ${busX} ${oy1} ${busX} ${oy1 + dir * rr}`,
            `L ${busX} ${oy2 - dir * rr}`,
            `Q ${busX} ${oy2} ${busX - 8} ${oy2}`,
            `L ${ox2} ${oy2}`,
          ].join(' ')
          oArrow = `M ${ox2 - 7} ${oy2 - 4} L ${ox2} ${oy2} L ${ox2 - 7} ${oy2 + 4} Z`
        } else {
          /* 跨列（装配 → 教学回合）：水平贝塞尔，从源卡右缘指向目标卡左缘。
             控制点不能越过对端（2026-12-10 实测 740→792 时 dxo=28，控制点跑到 768 > 764，
             曲线先向右鼓出去再折回来，画面上是个 S 形小勾）。 */
          ox1 = srcCard.right + PORT_GAP
          ox2 = dstCard.left - PORT_GAP
          const dxo = Math.max(10, Math.min(28, Math.abs(ox2 - ox1) / 2 - 4))
          od = ox2 >= ox1
            ? `M ${ox1} ${oy1} C ${ox1 + dxo} ${oy1} ${ox2 - dxo} ${oy2} ${ox2} ${oy2}`
            : `M ${ox1} ${oy1} C ${ox1 - dxo} ${oy1} ${ox2 + dxo} ${oy2} ${ox2} ${oy2}`
          oArrow = `M ${ox2 - 7} ${oy2 - 4} L ${ox2} ${oy2} L ${ox2 - 7} ${oy2 + 4} Z`
        }
        outs.push({
          d: od, hue: 'var(--mk-muted)', x1: ox1, y1: oy1, x2: ox2, y2: oy2,
          arrow: oArrow,
          /* 2026-12-11 浅色走查：对象/分组边原来 0.45 透明度 + muted，虚线在白底上断成
             「看不见」；这类线讲的是「这组字段去了哪」，属于结构信息，默认要读得见。 */
          op: 0.8, dotOp: 0.9, highlight: false, dimmed: false, quiet: true,
          mode: 'near', fieldId: '', from: st.agentId, to: target, object: true,
        })
      }
    }

    /* 统一裁决「压暗」：只有本帧确实点亮了至少一条边，其余的才退到 12%。
       悬停一张不接任何线的卡（比如 03 的入口卡、仿真的纯服务卡、旁路卡）时
       anyHighlight 为假 → 全部保持默认亮度，不再出现「整块画布突然变暗、却什么都没高亮」。
       搜索/数据族聚焦这类**主动**筛选不在此列：那时没有任何边命中本身就是结论，
       应当整体退后，让人看到「这个字段在图上没有连线」。 */
    const anyHighlight = outs.some((o) => o.highlight)
    const passiveHoverOnly = !!hoverCard.value || !!hoverChip.value || !!hoverFamily.value
    if (passiveHoverOnly && !anyHighlight) {
      for (const o of outs) {
        o.dimmed = false
        o.op = edgeFaded.value ? (o.quiet ? 0.8 : 0.55) : 0
        o.dotOp = edgeFaded.value ? (o.quiet ? 0.9 : 0.7) : 0.3
      }
    }
    // far 徽标聚合（同 peer 多字段计一次）
    const farOut: Record<string, FarPort[]> = {}
    for (const [key, peers] of farAgg) {
      farOut[key] = []
      for (const [peer, info] of peers) {
        farOut[key].push({ dir: info.dir, count: info.count, peer, peerLabel: cardLabelOf(peer) })
      }
    }
    farPorts.value = farOut
    edgeGeoms.value = outs
  }

  function focusCard(key: string) {
    const root = pipeRef.value
    if (!root) return
    const el = root.querySelector<HTMLElement>(`[data-card-key="${CSS.escape(key)}"]`)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    flashKey.value = key
    window.setTimeout(() => { if (flashKey.value === key) flashKey.value = '' }, 1500)
  }

  function rerenderIfMeasured() {
    if (nodeRects.value.size || groupRects.size) renderEdges(false)
  }

  return {
    pipeW, pipeH, edgeGeoms, nodeRects, farPorts, flashKey,
    edgeSet, measure, renderEdges, rerenderIfMeasured, focusCard,
    agentLabelOf, cardLabelOf, rectOf,
  }
}
