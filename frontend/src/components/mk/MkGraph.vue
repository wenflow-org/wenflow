<script lang="ts">
/**
 * 关系线样式（按主题出色）：画布 links 与 MkGraphExplorer 的 DOM 图例必须同源
 * （此前图例画 --mk-blue、图里实际是 #7a8ba6，两处各自为政）。改色只改这一处。
 * 放普通 <script> 块是因为 <script setup> 不允许值导出（type 导出可以）。
 */
export interface RelationStyle {
  color: string
  width: number
  type: 'solid' | 'dashed'
}
export function relationStyleOf(relation: string, dark: boolean): RelationStyle {
  /* r4：亮色连线加深一档（part_of #b9bec7 叠 0.55 透明近乎隐身）；暗色不变 */
  if (relation === 'prerequisite') return { color: dark ? '#8ea6c8' : '#6b7a90', width: 1.6, type: 'solid' }
  if (relation === 'part_of') return { color: dark ? '#7c828c' : '#788496', width: 1, type: 'dashed' }
  // 未知关系沿用"属于"的灰色，但保持实线（与旧版兜底一致）
  return { color: dark ? '#7c828c' : '#788496', width: 1, type: 'solid' }
}
// 节点/边的类型导出放普通 <script> 块：<script setup> 与普通块并存时，
// setup 内的 type 导出不再出现在模块导出面（vue-tsc 实测），消费方的 import type 会断
export interface MkGraphNode {
  id: string
  label: string
  /** 概念层级：concept（coreConcept）/ kc（知识组件） */
  level?: string
  taxonomy?: string | null
  masteryScore?: number | null
  stability?: string | null
  extractionCount?: number
  lastSeenAt?: string | null
  /** 去练习直达锚点（收尾批 C11：所属里程碑下首个未完成任务；null=无可直达任务，宿主走兜底） */
  practice?: {
    taskId: string
    pathId: string
    taskTitle: string
    milestoneTitle: string
    taskStatus: string
  } | null
}
export interface MkGraphEdge {
  fromConceptId: string
  toConceptId: string
  relation: string
}
/**
 * 概念台账事实（宿主可选，按概念名索引）：图上没有这些字段，由父级把学习者模型里的
 * 概念台账映射进来，随节点详情一起展示（可迁移 / 误解风险 / 证据条数）。
 * 2026-10-20：原概览「概念掌握」卡里的逐概念明细并入图谱侧栏，本类型是同一次搬家的契约。
 */
export interface MkGraphConceptFacts {
  readiness: string
  risk: string
  riskTone: 'ok' | 'warn' | 'bad'
  evidenceCount: number
}

/**
 * 密集图判据：超过这个节点数就只标「值得标注」的节点（枢纽 + 薄弱），其余靠悬停。
 *
 * 阈值必须按**画布面积**给，不能只认节点数（2026-10-05 实测）：同一个 18 概念的单路径图，
 * 桌面 823×620 画布上标签互不打扰，390 视口挤进 345×392（面积 0.27 倍）就字压字——
 * 而 18 恰好不满足宽画布的 `> 18`，全量标签照画。
 *
 * 8 是折算值：画布面积 0.27 倍，窄屏标签盒又更小（10px/7 字 vs 11px/9 字，面积 0.65 倍），
 * 18 × 0.27 / 0.65 ≈ 8。注：窄屏判据**只影响标签集合**——斥力/边长/重力三处都以 narrow
 * 优先（见 setup 里 force 段），所以收紧这里不会把力导向参数带跑。
 */
export const DENSE_LABEL_NODES = 18
export const DENSE_LABEL_NODES_NARROW = 8

export function isDenseLabelGraph(nodeCount: number, narrow: boolean): boolean {
  return nodeCount > (narrow ? DENSE_LABEL_NODES_NARROW : DENSE_LABEL_NODES)
}

/** 缩放低于该值视为「字已经挤不开」档：小图整屏收标，放大恢复常显 */
export const ZOOM_LABEL_OFF = 0.85
/** 大图（全部路径/多路径并集）的全览档：节点数到这一步，低倍率下一个标签都不画 */
export const LARGE_GRAPH_NODES = 60
export const LARGE_GRAPH_LABEL_ZOOM = 1.35

/**
 * 该缩放档是否该批量显示标签。
 *
 * 窄屏 9 个节点起（isDenseLabelGraph 的窄屏阈值）全览不再画标签：345px 宽画布上
 * 标签盒彼此挤压，hideOverlap 只管标签↔标签、管不到压在节点上的字，实测仍会糊成
 * 一团；先只画点线，点/悬停由 emphasis 单点出字，放大到 1.2 再批量放出。
 * 大图（≥60）沿用原 1.35 档；宽屏小图仍 0.85。
 */
export function labelZoomThreshold(nodeCount: number, narrow: boolean): number {
  if (nodeCount >= LARGE_GRAPH_NODES) return LARGE_GRAPH_LABEL_ZOOM
  if (narrow && isDenseLabelGraph(nodeCount, true)) return 1.2
  return ZOOM_LABEL_OFF
}

/** 点本体命中的最小半尺寸：小节点（12~15px）画出来就是一颗豆，容差之外不再给 */
export const MIN_SYMBOL_HALF = 8

/**
 * 「这一下点在哪个点的本体上」：半径 = 该点自己的半个符号 + 容差，取半径内最近的一颗。
 *
 * 为什么不能拿空白热区（NODE_HIT_RADIUS = 20）来判本体：20px 比小节点的本体大一圈，
 * 「点在标签上」也会被判成本体，等于把标签的点击抢走——密集图里就变成「点标签却选中旁边那颗点」。
 * 本体判据必须贴着画出来的点（symbolSize/2）。
 *
 * 放在模块作用域（而不是 setup 里）是为了能单测：ECharts 画布在 jsdom 里起不来，
 * 「点这个点、选这个点」这条判据不能只活在浏览器里。
 */
export function nearestSymbolHit(
  x: number,
  y: number,
  symbols: Array<{ id: string; x: number; y: number; half: number }>,
  tolerance = 2
): string | null {
  let bestId: string | null = null
  let bestDist = Infinity
  for (const s of symbols) {
    const r = Math.max(s.half, MIN_SYMBOL_HALF) + tolerance
    const d = Math.hypot(s.x - x, s.y - y)
    if (d > r || d >= bestDist) continue
    bestId = s.id
    bestDist = d
  }
  return bestId
}
</script>

<template>
  <div class="mk-graph-wrap">
    <!-- 高度走 CSS 变量：窄屏要在样式层按 ≤720px 档位减半，内联 height 会压过媒体查询 -->
    <div ref="el" class="mk-graph" :style="{ '--mkg-h': height }"></div>
  </div>
</template>

<script setup lang="ts">
/**
 * MkGraph：ECharts **graph 系列**轻封装（知识点图画布）
 *
 * 为什么不复用 MkChart：MkChart 只注册了 LineChart/BarChart，把 GraphChart 加进去会让
 * 所有 MkChart 使用方的 chunk 一并带上图渲染。本组件按需只注册 GraphChart + 用到的组件。
 *
 * 主题：亮/暗两套配色都走语义 token 的同族色值（与 admin 视觉层一致），
 * 节点按掌握度着色（未掌握=暖色警示、已掌握=冷色安定、未评估=中性灰）。
 *
 * 2026-09-23 重设计（视觉走查实测的三个问题）：
 *  ① **布局被反复重置**：ResizeObserver 每 tick 都 `setOption(..., true)`（notMerge）会把
 *    力导向布局一次次打回起点，图永远不收敛、还偏到画布一侧 → 现在 resize 只 `chart.resize()`，
 *     只有数据/主题变化才重建 option。
 *  ② **标签被截断成"…"**：`overflow:'truncate'` + `width:120` 把中文长标签全切了 →
 *     改为显式两行折行（`\n`）并放在节点下方，不再截断。
 *  ③ **图例是假的**：`categories` 列的是"关系"，而节点没有 `category` 字段，
 *     点图例会把整张图隐藏 → 去掉画布内图例，图例改由外层容器用 DOM 呈现。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useIsDark } from '@/composables/useIsDark'
import { conceptBandOf, hasMasterySignal } from '@/utils/graphSemantics'
import { wrapGraphLabel } from '@/utils/graphLabel'
import { GRAPH_DIM_OPACITY, bandColorOf, dismissHoverIfAny, escapeGraphHtml, fitLayeredWithOverlay, hoverFocusState, hoverLinkSets, lowerLinkLayer, resolveGraphLabelWrap, syncHoverBeforeRender } from './graphRuntime'
import { layeredGraphPositions } from '@/utils/graphLayout'
import { graphLabelFontSize } from '@/utils/graphTypography'
import * as echarts from 'echarts/core'
import { GraphChart } from 'echarts/charts'
import { TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsCoreOption } from 'echarts/core'

echarts.use([GraphChart, TooltipComponent, CanvasRenderer])

// MkGraphNode / MkGraphEdge 类型导出移至顶部普通 <script> 块（与普通块并存时 setup 内 type 导出不可见）

const props = withDefaults(
  defineProps<{
    nodes: MkGraphNode[]
    edges: MkGraphEdge[]
    height?: string
    /** 主题：不传则跟随 <html data-theme>（与 MkChart 同款）。显式传值可覆盖。 */
    theme?: 'light' | 'dark'
    /** 是否隐藏"无任何关系"的孤立节点（默认隐藏：实测它们只是散在四周造成噪声） */
    hideIsolated?: boolean
    /** 需要常显标签并描边高亮的节点 id（课堂知识点浮窗：本节正在学的 1–2 个概念） */
    highlightIds?: string[]
    /** 受控选中（宿主侧栏/建议列表选人时点亮画布）：与画布点击双向同步，
        宿主清空（反选、筛选把节点筛掉）时画布也取消压暗 */
    selectedId?: string | null
    /** 布局：force=力导向（默认，保留给大图/课堂浮窗）；layered=前置依赖从左到右分层 */
    layout?: 'force' | 'layered'
    /** 分层布局的右侧预留（像素）：宿主侧栏以浮层盖在画布右侧时，节点不钻到卡片底下 */
    reserveRight?: number
    /** 桌面侧栏 overlay 宽度（px）：画布保全宽不缩放；仅选中节点被盖住时取景盒左移。0=无 */
    overlayRight?: number
    /** 外部悬停联动（侧栏「建议先看」划过时在画布上描边对应节点） */
    emphasisId?: string | null
  }>(),
  {
    height: '520px',
    theme: undefined,
    hideIsolated: true,
    highlightIds: () => [],
    selectedId: null,
    layout: 'force',
    reserveRight: 0,
    overlayRight: 0,
    emphasisId: null
  }
)

/* 主题跟随（2026-10-06 审核）：默认原为写死 'light'，不跟随 <html data-theme>——
   新增消费方漏传 theme 时，暗色页面会渲染亮色节点/标签与轴文字。MkChart 同族已用
   本模式（props.theme ?? useIsDark()），此处对齐。 */
const isDark = useIsDark()
const resolvedTheme = computed<'light' | 'dark'>(() => props.theme ?? (isDark.value ? 'dark' : 'light'))

const emit = defineEmits<{ (e: 'select', node: MkGraphNode | null): void }>()

/** ECharts 回调入参（只声明用到的字段，避免 any） */
interface GraphCallbackParams {
  dataType?: string
  data?: { raw?: MkGraphNode; relation?: string }
}

const el = ref<HTMLElement | null>(null)
let chart: echarts.ECharts | null = null
/** 已点选的节点：右栏/底部详情接管信息，画布 tooltip 不再重复弹出；
 *  2026-11-05 用户定稿：点击选中后画布把无关节点压暗到 0.35（ref 化以便进 buildOption） */
const selectedIdRef = ref<string | null>(null)
/** 悬停节点（2026-12-05 图谱走查）：鼠标停在某个节点上时，把它的入边/出边与
 *  上下游邻点单独提亮，其余退到 0.18——51 条关系铺满画布时「这颗点跟谁连着」
 *  靠肉眼追线是做不到的。与「点击选中」分开：hover 是临时的、离开即复原，
 *  selectedId 的压暗与侧栏详情不参与。
 *  只重建 option（约 20–200 节点，重建 < 16ms），不动坐标与缩放。 */
const hoveredIdRef = ref<string | null>(null)
/* 受控选中：宿主的 selected 变化（反选、侧栏点人、筛选把节点剔除）要反映到画布。
   画布自己点击时先写 ref 再 emit，宿主回传同一个 id → 这里早退，不会死循环；
   这里只重画、不再 emit（避免把「同步」误当成一次新点选）。 */
watch(
  () => props.selectedId ?? null,
  (next) => {
    if (next === selectedIdRef.value) return
    selectedIdRef.value = next
    chart?.dispatchAction({ type: 'hideTip' })
    render()
  }
)
/** 上一轮标签显示档（all / none）：同一档内的平移缩放不重复重建 */
let lastLabelZoomMode = ''
/** 最近一次 buildOption 的可见节点数：roam 时判大图/小图的标签档 */
let lastGraphNodeCount = 0

/**
 * 节点点击热区半径（§5 2026-11-06 用户定稿：r >= 20px）。
 *
 * 为什么不直接放大 symbolSize：ECharts 的 graph 符号只有一个 symbolSize，它同时决定
 * 视觉大小与命中范围，没有「透明扩大命中框」参数——把 12~15px 的节点抬到 40px 会让
 * 24 概念图糊成一团（标签互压）。所以热区在事件层实现：点在空白处时按屏幕像素距离
 * （≤ 20px）取最近的节点，等价于给每颗节点套了一个不可见的 r=20 圆。
 * 文字标签本身挂在节点符号上（zrender 的 __hostTarget 链），点标签即点节点，无需另做。
 *
 * ⚠ 与「点本体优先」的分工（2026-11-09 用户走查）：这条 20px 热区**只给空白点击兜底**，
 * 不能拿去跟标签抢点击——见 symbolAtPixel 与 bindZrInteractions 的注释。
 */
const NODE_HIT_RADIUS = 20

/** 平移容差：按下到松开的位移超过它就当拖动，不当点击（平移画布后不该顺手选中一颗点） */
const CLICK_SLOP = 5

/** 触摸后的 DOM click 忽略窗口：zrender 已在 touchend 合成过一次点击，浏览器补派的那次不重复处理 */
const TOUCH_CLICK_GUARD_MS = 700

/** 每个节点符号的半个尺寸（buildOption 烘焙）：命中判据与画出来的点同源，不另估一套 */
let lastSymbolHalf = new Map<string, number>()

/**
 * 该缩放档是否该批量显示标签（阈值规则见模块作用域的 labelZoomThreshold）。
 */
function labelsOnAt(zoom: number): boolean {
  return zoom >= labelZoomThreshold(lastGraphNodeCount, isNarrow.value)
}

/**
 * 缩放跨档收/放节点标签：按档重建 option，不改写节点 data。
 *
 * 为什么不能全量常显：标签是屏幕像素尺寸（不随 zoom 缩放），200 个概念全览时
 * 点越挤、字与字必然叠成一团灰雾，而且 roam 期间不会重跑 hideOverlap。大图因此
 * 在低倍只画点线，悬停靠 emphasis 单点出字；放大到可读比例再批量放出。
 *
 * ⚠ 不能用 setOption 局部改写 series/data：getOption 回读的节点项被局部合并后，
 * 符号会丢填充、随 zoom 放大成空心多边形（2026-11-29 实拍）。整张重建由 buildOption
 * 用同一份原始节点数据重画，符号样式不会丢。选中态的逐点覆盖也在 buildOption 里。
 */
function applyZoomLabels() {
  if (!chart) return
  const opt = (chart as unknown as GraphModel).getOption()
  const zoom = opt.series?.[0]?.zoom
  if (typeof zoom !== 'number') return
  const mode = labelsOnAt(zoom) ? 'all' : 'none'
  if (mode === lastLabelZoomMode) return
  lastLabelZoomMode = mode
  /* 整张 option 重建而不是局部改 series：ECharts 6.1 对 graph 系列做
     `setOption({series:[{label}]})` 的局部合并会把节点符号画丢（实测只剩连线轮廓）。
     重建会抄走当前 zoom/center，视角不跳。 */
  render()
}
let ro: ResizeObserver | null = null

/**
 * 容器宽度（视觉验证实测）：学习页知识点面板只有 ~320px 宽，默认参数会让标签溢出面板。
 * 故按宽度自适应（窄栏收紧字号/折行宽度/斥力）。
 */
const width = ref(0)
/* 画布高度也要跟：两个宿主现在都把高度交给 flex（视口/卡片高度一变，画布就变高变矮），
   只盯宽度的话高度变化不会触发 chart.resize，ECharts 会留着旧画布尺寸——
   画布比盒子高时内容被裁/错位（2026-11-10 走查实测：改样式后 canvas 774 vs 盒子 745）。 */
const boxHeight = ref(0)
const isNarrow = computed(() => width.value > 0 && width.value < 420)

/** 可见节点（2026-10-31 二轮评审 P2 修订）：hideIsolated 只裁「未评估的孤立点」——
 *  已有掌握度读数的孤立概念（进行中/记忆偏弱/已掌握）是真实学习状态，藏掉会让
 *  「概览页说在学、图谱页说没有」；纯待学习的孤立点继续藏（前置还没生成，画布无意义）。 */
const visibleNodes = computed<MkGraphNode[]>(() => {
  if (!props.hideIsolated) return props.nodes
  const connected = new Set<string>()
  for (const e of props.edges) {
    connected.add(e.fromConceptId)
    connected.add(e.toConceptId)
  }
  const kept = props.nodes.filter((n) => connected.has(n.id) || hasMasterySignal(n))
  return kept.length > 0 ? kept : props.nodes
})

/** 运行时读 <html> 上的 CSS token（主题切换后重取）；取不到返回空串走 fallback */
function readCssToken(name: string): string {
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') return ''
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/** 掌握度 → 语义色：与 MkGraphExplorer 图例同一 token（--mk-green/amber/red/faint）。
 *  旧暗色写死 #6f8f86 灰绿 vs 图例 #4ade80 亮绿（2026-12-20 暗色实测色差）；现运行时取 token。 */
function colorOf(node: MkGraphNode, dark: boolean): string {
  return bandColorOf(conceptBandOf(node), dark, readCssToken)
}

/**
 * 折行（最多 2 行，超出加省略号）。具体规则见 utils/graphLabel.ts：
 * 英文单词/标识符整体换行，第一行不提前加省略号。
 */

/**
 * 画布上标签的底衬色 = 卡片表面色（`--mk-surface`）随主题切换。
 *
 * 病根（2026-10-08 手机走查 #24，用户在手机图区放大 3 倍能看到「定唯」压在一个节点方块上）：
 * ECharts 的 `labelLayout.hideOverlap` 只比较「标签↔标签」，看不到**节点圆/方块**。
 * 密集图里某个节点的两行标签会落在相邻节点的符号上，判定为「值得常显」的枢纽标签
 * 因此互相压字，且省略号截断后没法点（移动端没有 hover）。
 * 给标签铺一层与画布同色的底衬（= 把压住的节点「镂空」），文字即清晰；底衬色与画布同色，
 * 不新增视觉元素。色值取运行时 token（不新增硬编码），取不到时回退本文件已用的表面近似值。
 */
function labelSurface(dark: boolean): string {
  if (typeof window !== 'undefined' && typeof getComputedStyle === 'function') {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--mk-surface').trim()
    if (v) return v
  }
  return dark ? '#161b22' : '#ffffff'
}

/** ECharts 实例的私有取模型面（类型层未公开，运行时稳定）：力导向节点布局的唯一来源。
 *  getLayout 的返回值按 unknown 收——实测是数组 `[x, y]`（见 layoutPoint），不是对象。 */
type GraphModel = {
  getModel: () => {
    getSeriesByIndex: (i: number) => {
      getGraph: () => { eachNode: (cb: (n: { id: string | number; getLayout: () => unknown }) => void) => void }
    }
  }
  getOption: () => {
    series?: Array<{
      zoom?: number
      center?: [number | string, number | string]
      /** 缩放跨档时按节点回填 label.show 用（applyZoomLabels） */
      data?: Array<{ id?: string | number; label?: Record<string, unknown>; [key: string]: unknown }>
    }>
  }
}

/**
 * 力导向节点布局 → {x, y}。
 *
 * 形状实测（2026-11-06，node + jsdom + SVG renderer 探针打 echarts 6.1.0）：graph 的
 * `getLayout()` 返回**数组** `[x, y]`（data/Graph.js:462 的 getLayout → data.getItemLayout；
 * circular/force/simple 三个布局助手都用 `setLayout([x, y])`）。旧代码按 `l.x` 取值，
 * `typeof l.x` 恒为 undefined，点击热区与「重建抄坐标」整段失效——所以这里两种形状都收，
 * 数组为主、对象只为兼容将来/第三方的 layout 写法。
 */
function layoutPoint(l: unknown): { x: number; y: number } | null {
  if (Array.isArray(l)) {
    const [x, y] = l as [unknown, unknown]
    return typeof x === 'number' && typeof y === 'number' ? { x, y } : null
  }
  if (l && typeof l === 'object') {
    const p = l as { x?: unknown; y?: unknown }
    return typeof p.x === 'number' && typeof p.y === 'number' ? { x: p.x, y: p.y } : null
  }
  return null
}

/**
 * 重建前抄下当前缩放与视图中心。
 *
 * 只抄这两项、**不抄节点坐标**：graph 的 view 坐标系用 data 的 x/y 算包围盒
 * （chart/graph/createView.js 的 `data.mapArray([+x, +y])`），把上一轮布局坐标当 x/y 回填
 * 会让整张图按新包围盒重新投影——8 节点探针实测位移 ~207px。而力导向重建本身是确定性的
 * （同一 option 连续两次 `setOption(notMerge)` 像素级 0px 差），点击选中本来就不会重排，
 * 所以不需要喂坐标；不抄 zoom/center 则视图会跳回 0.9 / 居中（探针实测：带上读到的
 * zoom/center 重建位移 0px）。
 */
/** 布局稳定后自适应取景（2026-11-06 走查）：力导向收敛后把包围盒铺满画布（四周留 40px）。
 * 两个作用：① 互不相连的子图聚拢后不再留大片空洞；② 最外圈节点离画布底缘留出标签高度，
 * 不再撞上图例文字。选中/换主题的重建走 readGraphViewport 保留用户当前视角，不触发这里。
 *
 * 2026-11-07 全站巡检 准则6 修正：包围盒此前只按**节点中心**算（getItemLayout 返回圆心），
 * 于是「留 48px」其实是从圆心起算——半径 24 + 下方两行标签（12px×2 + 间距 ≈ 40px）
 * 全部落在 48 里甚至外面，1024 视口实测最外圈节点连标签一起被画布边缘切掉。
 * 现在把节点视觉尺寸（半径 + 标签两侧/下方占位）先并入包围盒，再按真实画布尺寸取景；
 * 另外 rect 读不到时回落到 chart.getWidth/getHeight()，避免退化成 zoom=1 直接溢出。 */
/* 节点视觉外扩：半径上限 24（symbolSize ≤ 48 的一半）+ 标签占位
   （X 向取 6~9 字两行的半宽 ≈ 44；Y 向标签在圆心下方，取 24+两行 ≈ 56）。 */
const NODE_EXTENT_X = 24 + 44
const NODE_EXTENT_Y = 24 + 56

/** 画布四边留白：统一一处，力导向的收边范围与标签外扩用同一组数 */
function graphInsets() {
  const narrow = isNarrow.value
  /* 松散力导向的节点没有分层坐标托底，最下一行标签容易贴到画布底缘被裁；
     底部多留一行标签的高度（桌面上到 80，窄屏 66）。 */
  const bottom = lastLooseFallback ? (narrow ? 66 : 80) : (narrow ? 46 : 48)
  return { top: narrow ? 44 : 40, bottom, left: narrow ? 44 : 48, right: narrow ? 56 : 96 }
}

function fitGraphView(padding = 48, maxZoom = 1.5) {
  if (!chart) return
  try {
    /* ECharts 的 graph 用 View 坐标系（coordinateSystem.rect 即画布内的取景盒），
       getItemLayout 给出的 x/y 就在这个坐标系里——center 用同坐标系的像素值 */
    type GraphSeriesLike = {
      getData?: () => { count: () => number; getItemLayout: (i: number) => [number, number] | undefined }
      coordinateSystem?: { rect?: { width?: number; height?: number } }
    }
    const model = (chart as unknown as { getModel?: () => unknown }).getModel?.() as
      | { getSeriesByIndex?: (i: number) => GraphSeriesLike | undefined }
      | undefined
    const series = model?.getSeriesByIndex?.(0)
    const data = series?.getData?.()
    if (!data || data.count() < 2) return
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i < data.count(); i += 1) {
      const l = data.getItemLayout(i)
      if (!l || !Number.isFinite(l[0]) || !Number.isFinite(l[1])) continue
      if (l[0] < minX) minX = l[0]
      if (l[0] > maxX) maxX = l[0]
      if (l[1] < minY) minY = l[1]
      if (l[1] > maxY) maxY = l[1]
    }
    if (!Number.isFinite(minX) || maxX - minX < 1 || maxY - minY < 1) return
    const boxW = maxX - minX + NODE_EXTENT_X * 2
    const boxH = maxY - minY + NODE_EXTENT_Y * 2
    const rect = series?.coordinateSystem?.rect
    const chartLike = chart as unknown as { getWidth?: () => number; getHeight?: () => number }
    const viewW = rect?.width || chartLike.getWidth?.() || 0
    const viewH = rect?.height || chartLike.getHeight?.() || 0
    /* 有取景盒就按盒内铺满算缩放；读不到时退化为 1（力导向本身在盒内收敛，只居中、不缩放，也远好于缩在角落）。
       ⚠ 取景盒已经是 series 扣掉 graphInsets（top/bottom/left/right）后的可画区域，
       节点包围盒也已外扩 NODE_EXTENT 给标签留位；这里再减 padding 等于把留白扣两遍。
       2026-12-13 390 宽首屏实测：rect 241×270，再减 96 后 zoom 只剩 0.334，
       节点缩成画布中间一小团、标签也全在阈值下不显示。取景盒存在时直接按盒宽高比取小；
       只有退回整张画布（无 rect）时才需要自己补 padding。
       2026-12-05 走查：小图（≤8 节点）只有 4 个点时，1.5 上限仍把它压成画布正中一小团、标签 12px 在暗色下读不动；小图放宽上限到 2.4，节点与标签一起放大。 */
    /* 没有取景盒时退回整张画布，只能自己补留白；但留白上限 48：
       松散回退档传 96 是为宽屏两侧长标签留的，341px 窄画布上 96×2 会吃掉 56% 宽度，
       把 9 个节点压成 0.334 档（2026-12-13 手机首屏实测）。 */
    const pad = rect ? 0 : Math.min(padding, 48)
    const zoom = viewW && viewH
      ? Math.max(0.3, Math.min(maxZoom, rect
        ? Math.min(viewW / boxW, viewH / boxH)
        : Math.min((viewW - pad * 2) / boxW, (viewH - pad * 2) / boxH)))
      : 1
    chart.setOption({
      series: [
        {
          center: [Math.round((minX + maxX) / 2), Math.round((minY + maxY) / 2)],
          zoom: Number(zoom.toFixed(3))
        }
      ]
    })
  } catch {
    /* 布局读取失败不阻断渲染 */
  }
}

function readGraphViewport(): { zoom?: number; center?: [number | string, number | string] } | null {
  if (!chart) return null
  try {
    const opt = (chart as unknown as GraphModel).getOption()
    return { zoom: opt.series?.[0]?.zoom, center: opt.series?.[0]?.center }
  } catch {
    return null
  }
}

/**
 * 节点像素坐标（命中判据的唯一来源）。
 *
 * 坐标链：节点布局由布局助手写在 layout（graph 的 view 坐标系，未含 roam 的缩放/平移），
 * `convertToPixel` 按 seriesIndex 取同一坐标系把布局点换算成画布像素（roam 的 zoom/center
 * 已在内），所以拖拽/缩放之后命中区仍然贴着节点。探针实测：[389.9, 317.3] → [390.0, 315.6]。
 * 附带的 half 取 buildOption 烘焙的 symbolSize/2 —— 判据与画出来的点是同一组数，不另估。
 */
function symbolPixels(): Array<{ id: string; x: number; y: number; half: number }> {
  const out: Array<{ id: string; x: number; y: number; half: number }> = []
  if (!chart) return out
  try {
    const model = chart as unknown as GraphModel
    model.getModel().getSeriesByIndex(0).getGraph().eachNode((n) => {
      const p = layoutPoint(n.getLayout())
      if (!p) return
      const px = chart!.convertToPixel({ seriesIndex: 0 }, [p.x, p.y]) as number[] | null
      if (!Array.isArray(px)) return
      const id = String(n.id)
      out.push({ id, x: px[0], y: px[1], half: lastSymbolHalf.get(id) ?? MIN_SYMBOL_HALF })
    })
  } catch {
    /* 实例重建（切主题 dispose）期间取不到模型：当这一下没命中，不抛 */
  }
  return out
}

/**
 * click 热区命中（§5：r >= 20px）：给定屏幕像素点，返回半径内最近的节点。
 * 取最近的一颗：热圈重叠时选择「更近」的那个，不会随遍历顺序跳变。
 */
function nodeNearPixel(x: number, y: number, radius: number): MkGraphNode | null {
  const byId = new Map(visibleNodes.value.map((n) => [n.id, n]))
  let best: MkGraphNode | null = null
  let bestDist = Infinity
  for (const s of symbolPixels()) {
    const dist = Math.hypot(s.x - x, s.y - y)
    if (dist > radius || dist >= bestDist) continue
    const found = byId.get(s.id)
    if (found) {
      best = found
      bestDist = dist
    }
  }
  return best
}

/**
 * 「点本体」命中（2026-11-09 用户走查）：半径 = 该点自己的半个符号 + 2px，只认这一档。
 *
 * 为什么不能拿 NODE_HIT_RADIUS(20) 来判「点没点在本体上」：20px 比小节点的本体大一圈，
 * 会让「点在标签上」也被判成点本体，等于把标签的点击抢走——密集图里就会变成
 * 「点标签却选中旁边那颗点」。所以本体判据必须贴着画出来的点。
 */
function symbolAtPixel(x: number, y: number): MkGraphNode | null {
  const id = nearestSymbolHit(x, y, symbolPixels())
  if (!id) return null
  return visibleNodes.value.find((n) => n.id === id) ?? null
}

function buildOption(viewState?: { zoom?: number; center?: [number | string, number | string] } | null): EChartsCoreOption {
  const dark = resolvedTheme.value === 'dark'
  /* 亮色下选中/悬停的压暗系数不能照搬暗色（0.42/0.55 叠在白底≈隐身）：按主题分档见 graphRuntime */
  const dim = dark ? GRAPH_DIM_OPACITY.dark : GRAPH_DIM_OPACITY.light
  const nodes = visibleNodes.value
  const nodeIds = new Set(nodes.map((n) => n.id))
  const edges = props.edges.filter((e) => nodeIds.has(e.fromConceptId) && nodeIds.has(e.toConceptId))
  const degree = new Map<string, number>()
  /** 本轮的「节点 id → 半个符号尺寸」：data.map 里填，末尾交给 symbolPixels 定命中半径 */
  const symbolHalves = new Map<string, number>()
  for (const edge of edges) {
    degree.set(edge.fromConceptId, (degree.get(edge.fromConceptId) ?? 0) + 1)
    degree.set(edge.toConceptId, (degree.get(edge.toConceptId) ?? 0) + 1)
  }
  /* 选中聚焦（2026-11-29 用户走查）：无关节点已经置灰，但它们的浅灰文字仍会铺满四周。
     这里先算「当前节点 + 直接关联」的邻域，标签只在这个集合内显示。 */
  const selectedId = selectedIdRef.value
  const selectedNeighbors = selectedId
    ? new Set<string>([
        selectedId,
        ...edges
          .filter((edge) => edge.fromConceptId === selectedId || edge.toConceptId === selectedId)
          .map((edge) => (edge.fromConceptId === selectedId ? edge.toConceptId : edge.fromConceptId))
      ])
    : null
  lastGraphNodeCount = nodes.length
  /* 悬停链路（r4：hover 选中节点自身时不覆盖选中档，否则点选后整图被更狠的 hover 档压暗） */
  const hoveredId = hoveredIdRef.value
  const hoverActive = hoverFocusState(hoveredId, selectedId).active
  const { links: hoveredLinks, neighbors: hoveredNeighbors } = hoverLinkSets(hoverActive ? hoveredId : null, edges)
  /* 节点标签亮度（2026-12-05 图谱走查）：暗色下原 #c9ccd1 压在纯黑画布上偏灰，
     未选中节点的名字看不清；抬到 #d8dbe0（仍是 muted 档，不与高亮的 #ffe08a 抢）。
     亮色同批微调，保持「比正文浅、比占位深」的层级。 */
  const textColor = dark ? '#d8dbe0' : '#343a43'
  /* 标签字号跟全站字号阶梯（--mk-fs-scale）：4K 档 12px 不再比 20px 正文小一截 */
  const labelFontSize = graphLabelFontSize()
  const RELATION_LABEL: Record<string, string> = { prerequisite: '前置依赖', part_of: '属于' }
  /* 标签分级（2026-11-29 用户走查）：
     - 小图（<60 节点）：常显名字，压字交给 labelLayout.hideOverlap；
     - 大图（全部路径/199 概念）：全览时标签叠成灰雾，低倍率只画点和连线，
       悬停靠 emphasis 单点出字，放大到 LARGE_GRAPH_LABEL_ZOOM 才批量放出；
     - 选中：只留「当前节点 + 直接关联节点」的标签（逐点 show 覆盖）。
     开关在 series.label（见 labelsOnAt / applyZoomLabels），不重写 data。 */
  const narrow = isNarrow.value
  const denseGraph = isDenseLabelGraph(nodes.length, narrow)
  /* 2026-11-29 小图走查：6 个节点的路径图里，hideOverlap 仍会吞掉两颗方块的名字——
     用户看到的是「绿色方块没有标签」。稀疏图（≤8 节点）标签总量小，宁可让个别标签
     互相靠近，也不要出现无名字的节点；密集图继续交给 hideOverlap 收重叠。 */
  const sparseGraph = nodes.length <= 8
  const highlightSet = new Set(props.highlightIds)
  /* 分层布局（2026-11-29 用户走查）：单路径 10~24 个概念时，力导向会把节点团成
     画布中央一个竖条，宽屏左右全空、标签互相遮挡。前置关系是天然的有向无环图，
     改从左到右分层后，节点铺满宽度、连线方向与图例「先掌握左边」一致。
     没有前置关系（或画布过窄）时 layeredGraphPositions 返回 null，自动回退力导向。 */
  /* 标签回到节点下方后，右侧只需给最后一列节点半径留白；左右留白要容下
     首/末列标签的半宽（12 字 ≈ 72px）。底部留两行标签高度。 */
  /* 少量节点不再铺满整块画布（2026-11-29 用户走查）：ECharts layout:'none' 会把
     数据包围盒缩放铺满取景盒，因此「收拢」只能靠收窄取景盒——给可用区设上限并居中，
     6 个点会落成中间一块紧凑的网，而不是贴着画布四角、中间空出半屏。
     节点多时分档放宽上限，避免层/行被压得过密。 */
  const canvasW = width.value || 760
  const canvasH = boxHeight.value || 480
  /* 底部留白要同时容下两行标签、右下角控件和图例弹层：
     控件高 32 + 边距 10 + 弹层 ≈82 + 标签 ≈39 ≈ 163；取 140 让弹层顶边落在
     最下一行标签之下（720 高画布实测标签底与弹层顶只差 3px，再小就会压字）。
     手机画布只有 312，140 会把分层区压到 132px（<160 会回退力导向），
     所以矮画布退回 96，优先保住分层布局。 */
  const baseInsets = narrow
    ? {
        left: 56,
        top: 28,
        right: 56 + Math.max(0, props.reserveRight),
        bottom: canvasH >= 340 ? 104 : 88
      }
    : {
        left: 96,
        top: 40,
        right: 112 + Math.max(0, props.reserveRight),
        bottom: canvasH >= 360 ? 140 : 96
      }
  const availW = Math.max(0, canvasW - baseInsets.left - baseInsets.right)
  const availH = Math.max(0, canvasH - baseInsets.top - baseInsets.bottom)
  /* 先按固定间距排出自然尺寸，再量节点包围盒。ECharts layout:'none' 会把包围盒
     映射到取景盒，所以「少节点保持固定间距、多节点才缩小」要靠取景盒宽度实现：
     自然尺寸装得下就取自然尺寸（居中），装不下才收成可用区（等比压缩）。 */
  const layeredPositions = props.layout === 'layered'
    ? layeredGraphPositions(
        nodes,
        edges,
        { width: canvasW, height: canvasH },
        {
          ...baseInsets,
          /* 窄屏标签每行 6 字（约 72px），206px 可用宽已能容下两层标签，
             不必再套用桌面的 280px 保守阈值（否则手机永远回退力导向）。 */
          minInnerWidth: narrow ? 190 : 280,
          minInnerHeight: narrow ? 140 : 160,
          /* 桌面 150→88→66（P1：抽屉开合画布 1103→787 时不再退回力导向；2026-12-20 夜：
             23 节点/49 边/8 层图打开侧栏后列距约 86、行距约 50，旧 88/46 仍在抽屉打开瞬间
             丢掉分层、退回力导向竖团。网格已让出 300px 侧栏，不再额外 reserveRight。）；窄屏仍 88/72 */
          ...(narrow ? { minColumnGap: 88, minRowGap: 72 } : { minColumnGap: 66, minRowGap: 36 }),
          /* 间距放宽（2026-12-05 图谱走查）：23 节点 / 51 关系时，260×150 的层间距下
             标签与邻层文字只隔十几像素，连线也从字中间穿过。桌面放到 300×176，
             窄屏仍走 260×150（画布本身就窄，再放宽只会把图压小）。 */
          ...(narrow ? {} : { layerGap: 300, rowGap: 176 })
        }
      )
    : null
  let layeredInsets = baseInsets
  let layeredPitch = 0 // 分层图实际列距（px）：窄画布折行收紧用
  let minLayeredY = Infinity
  if (layeredPositions) {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const p of layeredPositions.values()) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.y < minY) minY = p.y
      if (p.y > maxY) maxY = p.y
    }
    minLayeredY = minY
    /* 取景盒必须等比（2026-12-08 4K 走查：节点被横向拉成椭圆、层距失真）。
       不能两轴各自 min(avail, natural)——宽度装不下、高度够用时只缩 x，
       盒宽高比就与数据包围盒脱钩，ECharts 会把整张图非等比铺进去。
       统一缩放系数 + 居中见 fitLayeredView（含单层/单行跨度为 0 的口径）。 */
    const spanW = Math.max(1, maxX - minX)
    const spanH = Math.max(1, maxY - minY)
    /* 2026-12-23 用户走查：知识图谱页（/knowledge-map）只有 3 个概念时，画布是满屏大空白、
       三个点缩成中央一小团——因为「小图放宽」只写在力导向的 fitGraphView 里（≤8 节点放到 2.4），
       而分层布局这条路径的取景上限恒为 1。这里按可见节点数给同一档放宽：
       节点越少，越允许放大，让标签读得出来；节点多时仍为 1，避免层/行被压得过密。 */
    const viewCap = canvasW >= 1700
      ? (window.innerWidth >= 3400 ? 2.4 : 2.0)
      : (nodes.length <= 8 ? 2.2 : nodes.length <= 14 ? 1.4 : 1) // HIGHRES-C-02 + 小图放宽
    /* r4 overlay：画布保持全宽、缩放不变；仅选中节点会被右侧 overlay 盖住时左移取景盒（见 graphRuntime） */
    const fitted = fitLayeredWithOverlay({ spanW, spanH, availW, availH, base: baseInsets, viewCap, selectedRelX: !narrow && selectedIdRef.value && layeredPositions.has(selectedIdRef.value) ? layeredPositions.get(selectedIdRef.value)!.x - minX : null, overlayRight: Math.max(0, props.overlayRight || 0), canvasWidth: canvasW })
    layeredInsets = fitted.insets
    layeredPitch = (narrow ? 260 : 300) * fitted.pitchScale
  }
  const layered = !!layeredPositions
  /* 分层布局因「同层过挤」被拒（多概念没有前置边）时，力导向需要更松的骨架：
     默认 240/80-160 会把这些点收成中间一小团，标签照样叠。这里只放大
     斥力与边长、降低向心引力，让 13–24 个松散概念铺开再由取景盒收。 */
  const looseFallback = props.layout === 'layered' && !layeredPositions && nodes.length > 1
  lastLayeredLayout = layered
  lastLooseFallback = looseFallback
  /* ≤20 个节点时强制常显所有标签：分层布局已经把节点拉开，hideOverlap 再吞掉
     「会重叠」的那几个，用户就会看到 10 个方块只有 6 个名字（2026-11-29 实拍）。
     松散回退（looseFallback）例外：这些节点没有前置边、铺得再开也会相交，
     强制全显只会叠成一团字；交给 hideOverlap 收掉相交的标签，悬停/放大可看全名。 */
  /* 小图常显标签；窄屏仍交给 hideOverlap 收重叠——2026-12-11 移动走查实测
     4 个节点的长中文标签在 341×360 画布上全显会叠成一团，反而读不出名字。
     节点少时宁可收掉部分标签，点节点/看详情补全。 */
  const keepAllLabels = nodes.length <= 20 && !narrow && !looseFallback
  // 力导向总跨度 ≈ 边长·√n；斥力/边长的原值按 ~40 节点校准，故以 40 为基准反比收缩
  const shrink = Math.sqrt(40 / Math.max(1, nodes.length))
  /* 每行字数与字号配套：字号 12 后单字更宽。分层布局横向有充足间距，放宽到 12 字，
     让「区分智力归因与场景归因」这类 12 字概念名整行读完；力导向仍 10 字。
     窄画布行宽不变（6 字），行数 2 → 4（2026-12-03 多分辨率走查 P2-9）：6 字 × 2 行只装得下
     12 字，「用however与remains unclear判缺口语步」这类 18–20 字的概念名被截成「用however与
     remains …」，区分词正好在省略号后面。只往上长、不加宽：横向占位不变，相邻层的标签不会
     因变宽而互相压住被 hideOverlap 吞掉；同层节点纵向间距 150px，四行标签（64px）压不到
     下一个点。窄屏画布高度同步加一档（V2KnowledgeMap ≤720 档），给底部留出四行 + 控件。 */
  /* 2026-12-05 走查：小图（≤8 节点）在宽画布上放宽行宽——4~6 个概念时标签本来就少，
     10~12 字会把「事实信息与情绪信号」这种 9 字名拆成两行；小图放大到 2.4 档后
     横向空间足够，一行读完更清楚。窄画布仍按 6 字（画布本身只有 300 多像素）。 */
  const { perLine, lines: labelLines } = resolveGraphLabelWrap({ layered, narrow, pitch: layeredPitch, fontSize: labelFontSize, basePerLine: narrow ? 6 : (nodes.length <= 8 ? 14 : (layered ? 12 : 10)) })
  // 命中判据与画出来的点同源：data.map 里顺手抄下的 symbolSize/2（见 symbolPixels）
  lastSymbolHalf = symbolHalves
  /* 首帧缩放档：大图全览时标签按档位关掉（见 labelsOnAt），
     viewState 带回用户已调过的缩放时以它为准。
     2026-12-05 走查：力导向图的 0.9 档在宽画布上把节点缩成一小团、字偏小；
     提到 1 与分层图同档（节点符号与标签都是屏幕像素，放大只是铺开节点间距）。 */
  const initialZoom = viewState?.zoom ?? 1
  /** 记下本次构建的标签档，roam 里同档不再重复重建 */
  lastLabelZoomMode = labelsOnAt(initialZoom) ? 'all' : 'none'

  return {
    backgroundColor: 'transparent',
    tooltip: {
      confine: true,
      formatter: (params: GraphCallbackParams) => {
        if (params?.dataType === 'edge') return RELATION_LABEL[params.data?.relation ?? ''] ?? params.data?.relation ?? ''
        const node = params?.data?.raw
        if (!node) return ''
        // 点选后详情已由右栏/底部面板承载，画布上不再重复弹卡遮挡邻接节点
        if (selectedIdRef.value && String(node.id) === selectedIdRef.value) return ''
        const mastery = node.masteryScore === null || node.masteryScore === undefined
          ? '未评估'
          : `${Math.round(node.masteryScore * 100)}%`
        return [
          `<b>${escapeGraphHtml(node.label)}</b>`,
          `${node.level === 'concept' ? '核心概念' : '知识组件'}`,
          `掌握度：${mastery}`,
          `提取次数：${node.extractionCount ?? 0}`
        ].join('<br/>')
      }
    },
    series: [
      {
        type: 'graph',
        /* 力导向自带的近似圆团形状**必须等比**显示：不要换 layout:'none' 追求「铺满画布」——
           那一档下 ECharts 会把节点包围盒非等比铺满取景盒，2:1 的宽画布上就会被横向拉长
           （2026-11-09 4K 走查实测：横向被拉 ≈2.4 倍，节点间距失真、连线被扯平）。
           宽画布两侧留白是等比取景的必然代价，靠 fitGraphView 的留白与节点尺寸控制观感。
           2026-11-29：分层布局（layered）下改用 layout:'none' + 自算像素坐标；
           坐标包围盒与取景盒的宽高比必须一致，否则同样会被非等比拉伸——
           取景盒的等比收缩见 buildOption 里的 fitLayeredView（2026-12-08 4K 走查：
           此前两轴各自 min，节点被横向拉成椭圆）。 */
        layout: layered ? 'none' : 'force',
        roam: true,
        draggable: true,
        // 约 8% 的留白：力导向只按节点符号收敛，标签（尤其右侧长概念名）会伸出画布；缩小 viewport 让最外圈节点离边留出标签宽度，避免被 canvas 裁掉。
        // 课堂浮窗有高亮节点时整体左移 4%：本节知识点标签在右侧，避免贴边被裁。
        zoom: initialZoom,
        center: viewState?.center
          ?? ((layered ? ['50%', '50%'] : [highlightSet.size ? '46%' : '50%', '50%']) as [string, string]),
        // 布局盒留边：四边都要给节点半径 + 底部标签留空间，否则力导向收边时最外圈节点会贴住画布边缘，底部标签被 canvas 的 overflow:clip 切掉。
        // 2026-11-05 知识图谱页走查（P2）：narrow 档余量不够两行标签——12px 字号 × lineHeight 16 的两行标签 ≈37px 高（distance 5 + 32 文字），bottom 36 仍把
        // 「第二个动词的角色判定」第二行拦腰截断；left 28 放不下以节点为中心的
        // 6 字行半宽（36px），首字左半被裁。抬到 top 44 / bottom 46 / left 44。
        // 分层布局的留白由取景盒承担（坐标从 0 铺到可用宽高，见 graphLayout 注释）。
        ...(layered ? layeredInsets : graphInsets()),
        scaleLimit: { min: 0.3, max: 4 },
        label: {
          /* 分级开关：大图全览只画点线，放大到 1.35 才批量出字（roam 时见 applyZoomLabels）；
             悬停单点由 emphasis.label 兜底。 */
          show: labelsOnAt(initialZoom),
          /* 2026-11-29：标签回到节点下方。此前为了避让纵向邻居放到右侧，结果
             「前置 → 后继」的实线从节点中心直奔右邻，横穿了自己的名字。放下方后
             连线水平离开节点，不再压字；右侧留白也就不用给标签预留了。 */
          position: 'bottom',
          distance: 5,
          color: textColor,
          // 画布内文字统一 12px（仓库文本下限）；窄画布不再靠缩字号塞标签，
          // 大图全览直接不常显标签（见 labelsOnAt）。
          fontSize: labelFontSize,
          lineHeight: 16 * (labelFontSize / 12),
          /* P2 虚线穿字（2026-12-20）：ECharts 把连线画在标签之上 → 不透明同色底衬 + lowerLinkLayer 把边降到字下 */
          backgroundColor: labelSurface(dark),
          padding: [2, 4],
          borderRadius: 3,
          textBorderColor: labelSurface(dark),
          textBorderWidth: 3,
          formatter: (params: { name?: string }) => wrapGraphLabel(params?.name ?? '', perLine, labelLines)
        },
        // hideOverlap 只比较「标签↔标签」，管不到节点符号（评审建议的 forceLayout 键在
        // ECharts 6.1 的 labelLayout 里并不存在，只有 hideOverlap / moveOverlap）；压在
        // 节点上的情况交给上面的同色底衬。moveOverlap 是一维推移，会为了不同行的标签把
        // 标签整体推离自己的节点，故不启用。
        // hideOverlap 常开（2026-11-05 课堂走查）：旧版在「有高亮」时整体关闭——课堂浮窗
        // 两个本节知识点标签若互相重叠会被当“重叠”吞掉后者。现在改为多高亮时标签上下
        // 交错（见下方 data.label.position），两枚高亮标签不再互压，hideOverlap 得以
        // 常开：课堂上“判断动作性质”橙字直接叠在连线/非高亮标签上的压字被正常收掉。
        labelLayout: { hideOverlap: !keepAllLabels },
        // 2026-11-05 用户定稿（图谱交互三刀之一）：hover 不再压暗全图——
        // focus:'adjacency' 会在鼠标划过任意节点时把无关节点瞬变半透明，
        // 找节点的沿途扫过十几个点、全图忽明忽暗（"高亮透明闪烁"的病根）。
        // hover 只放大当前节点 1.25 倍 + 蓝描边 + 邻接线加粗；压暗留给点击选中。
        emphasis: {
          focus: 'none',
          scale: 1.25,
          label: { show: true, fontWeight: 'bold' },
          itemStyle: { borderColor: '#2563eb', borderWidth: 3 },
          lineStyle: { width: 3 }
        },
        select: { label: { show: true }, itemStyle: { borderWidth: 2 } },
        lineStyle: { curveness: 0.08 },
        /* 2026-11-29：分层布局下给连线加箭头——底部图例承诺「前置依赖（先掌握左边）」，
           但旧图只有一条无方向的实线，实拍里读者分不清谁是谁的前置。 */
        edgeSymbol: layered ? ['none', 'arrow'] : ['none', 'none'],
        edgeSymbolSize: layered ? [0, 8] : 10,
        force: {
          // `initLayout: circular` 给一个铺开的初值，否则力导向从随机点起步、
          // 实测容易收敛到画布一侧或缩成一小团。
          initLayout: 'circular',
          // 斥力/边长随节点数收缩。原值（480 / 110-220）是按 ~40 节点校准的
          // （实测 300/0.08 时 40 个节点会缩在画布中间一小团里，故上调到 480），
          // 但力导向的总跨度 ≈ 边长·√n，节点再多就撑出画布——实测某学习者 5 条路径的
          // 并集（76 个有边节点）在 802×560 画布上只看得见边缘碎片。
          // 力导向的总跨度 ≈ 边长·√n；上面的 480 / 110-220 是按 ~40 节点校准的。
          // 2026-10-29：桌面降高后 24 节点仍会顶满 650px 画布，底部标签被裁；
          // 密集档收紧斥力上限与边长，让最外圈节点离边留出标签高度（n≤40 时 shrink=1）。
          // 2026-11-20 移动端走查：390px 画布 fit 已顶到 1.5 上限，布局本身仍缩在中间
          // （15 节点只占 ~150px 宽），标签互相叠；窄屏斥力 110→160、边长 36~80→48~96，
          // 先把布局铺开再由 fitGraphView 取景，标签间才有可读间距。
          repulsion: looseFallback
            ? (narrow ? 620 : 900)
            : narrow ? (sparseGraph ? 420 : 160) : sparseGraph ? 520 : (denseGraph ? Math.min(520, Math.round(480 * shrink * shrink)) : 240),
          edgeLength: looseFallback
            ? (narrow ? [105, 190] : [160, 300])
            : narrow
              ? (sparseGraph ? [115, 180] : [48, 96])
              : sparseGraph
                ? [110, 200]
                : (denseGraph ? [Math.round(90 * shrink), Math.round(170 * shrink)] : [80, 160]),
          /* 向心引力（2026-11-06 走查）：旧值（0.06~0.13）下两个互不相连的知识簇各自往外跑，
             中间隔出 ~220px 的空洞、下一簇撞上画布底缘把图例文字切掉一半。
             引力抬一倍让子图聚向中心；腾出的画布由 fitGraphView 再摊开（见 render）。
             松散回退（looseFallback）相反：引力再压低，让独立概念散开而不是抱团。 */
          gravity: looseFallback
            ? (narrow ? 0.16 : 0.07)
            : narrow ? 0.2 : sparseGraph ? 0.1 : (denseGraph ? 0.12 : 0.16),
          friction: 0.82,
          // 2026-11-04：关掉力导向动画。开动画时 ECharts 只在初始（节点尚未散开、大量重叠）
          // 的位置跑一次 labelLayout.hideOverlap，节点随后动画收敛到新位置却不再重算标签 →
          // 中文概念名压在相邻节点/标签上、末尾被吞（1920/2560 复现）。关动画后力导向在渲染
          // 前同步收敛，hideOverlap 拿最终位置判定，重叠标签被正常收掉。
          layoutAnimation: false
        },
        data: nodes.map((node) => {
          const highlighted = highlightSet.has(node.id)
          const emphasized = props.emphasisId === node.id
          const point = layeredPositions?.get(node.id)
          // 选中压暗（2026-11-05 用户定稿）：点击锁定目标后无关节点 0.35（点击比 hover 的
          // 0.15 留更多上下文）；课堂浮窗高亮维持原 0.48 档
          const dimmedByHighlight = highlightSet.size > 0 && !highlighted
          /* 选中聚焦（2026-11-29）：只压暗「无关」节点；当前节点与直接关联节点保持原色并出标签，
             否则邻接链的浅灰字会像雾一样铺在四周。 */
          const relatedToSelected = !selectedId
            || node.id === selectedId
            || !!selectedNeighbors?.has(node.id)
          const dimmedBySelect = !!selectedId && !relatedToSelected
          /* 悬停链路压暗（2026-12-05）：hover 时只留「当前 + 上下游邻点」，其余 0.18。
             比选中态的 0.42 更狠——hover 是瞬时的，读者此刻只想确认这条链，
             不需要旁邻做上下文。 */
          const dimmedByHover = !!hoveredNeighbors && !hoveredNeighbors.has(node.id)
          const dimmed = dimmedByHover ? 'hover'
            : dimmedByHighlight ? 'highlight'
              : dimmedBySelect ? 'select' : null
          const baseSize = Math.min(narrow ? 34 : 44, (narrow ? 12 : 15) + (degree.get(node.id) ?? 0) * 4)
          const size = Math.min(narrow ? 38 : 48, baseSize + (highlighted ? 4 : 0))
          symbolHalves.set(node.id, size / 2)
          // 多个高亮时标签上下交错：第 1 枚在节点下方、第 2 枚起在上方——hideOverlap
          // 常开后（见上方 labelLayout 注释），交错保证两枚高亮标签不因互相重叠被吞
          const highlightIndex = props.highlightIds.indexOf(node.id)
          // 刻意不回填 x/y：graph 的 view 坐标系用 data 的 x/y 算包围盒，回填上一轮布局
          // 坐标会把整张图重投影（探针实测位移 ~207px）；力导向重建本身确定性（0px），
          // 所以点击选中不会重排，见 readGraphViewport。
          return {
            id: node.id,
            name: node.label,
            // 手势光标分离（2026-11-05 用户定稿）：节点/标签才是 pointer，
            // 空白画布由 bindZrInteractions 在 zrender 的 viewport 元素上给 grab/grabbing
            cursor: 'pointer',
            symbolSize: size,
            // 分层布局：坐标由 graphLayout 算好（画布像素），layout:'none' 直接使用
            ...(point ? { x: point.x, y: point.y } : {}),
            itemStyle: {
              color: colorOf(node, dark),
              /* 选中 = 只描边（2026-11-06 走查）：手机端选中节点曾用大描边+高亮底把名字盖住，
                 现在选中只给蓝色描边，填充色保持掌握度原色 */
              borderColor: selectedIdRef.value === node.id
                ? '#2563eb'
                : hoveredIdRef.value === node.id
                  ? (dark ? '#8ab4ff' : '#2563eb')
                  : emphasized
                    ? (dark ? '#f6c453' : '#b45309')
                    : highlighted ? (dark ? '#f6c453' : '#b45309') : (dark ? '#2a2c30' : '#ffffff'),
              borderWidth: selectedIdRef.value === node.id ? 3
                : hoveredIdRef.value === node.id ? 2.5
                  : (emphasized || highlighted) ? 2.5 : 1.5,
              /* 非关联节点 0.42（2026-11-06 走查）：0.35 时用户想接着点旁边节点，
                 其它节点的名字基本读不出来；0.42 仍能突出选中链，文字保得住。
                 2026-11-29：侧栏悬停联动（emphasisId）的节点不压暗，否则描边在
                 0.42 透明度下几乎看不见。
                 2026-12-05：hover 链路压到 0.18——比选中更狠，因为 hover 是瞬时的，
                 此刻读者只想看清这一条链。 */
              /* r4：压暗按主题分档（亮色 0.75/0.7/0.35；旧 0.42 叠白底仅 1.8:1 近乎隐身） */
              opacity: emphasized ? 1
                : dimmed === 'hover' ? dim.nodeHover
                  : dimmed === 'highlight' ? dim.nodeHighlight
                    : dimmed === 'select' ? dim.nodeSelect : 1
            },
            // 层级：coreConcept 用圆、KC 用圆角方块，一眼区分粒度
            symbol: node.level === 'concept' ? 'circle' : 'roundRect',
            label: {
              /* 2026-11-29 分级：小图常显；大图全览只画点线，放大到 1.35 后才出名字（series 级开关）。
                 选中时逐点覆盖：只留当前节点与直接关联节点，避免置灰节点周围仍是一片浅灰字。
                 重叠仍由 labelLayout.hideOverlap 收。 */
              ...(selectedNeighbors ? { show: selectedNeighbors.has(node.id) } : {}),
              /* 悬停链路里上游/下游邻点也要出名字（2026-12-05）：否则只高亮几颗点、
                 读者不知道该点叫什么。这条覆盖与 selectedNeighbors 同一机制。 */
              ...(hoveredNeighbors ? { show: hoveredNeighbors.has(node.id) } : {}),
              fontWeight: (highlighted || emphasized || selectedId === node.id || hoveredId === node.id) ? 'bold' : 'normal',
              color: selectedId === node.id
                ? (dark ? '#8ab4ff' : '#1f57cc')
                : hoveredId === node.id
                  ? (dark ? '#8ab4ff' : '#1f57cc')
                  : (highlighted || emphasized) ? (dark ? '#ffe08a' : '#8a4b00') : textColor,
              /* 文字防穿线（2026-12-05 图谱走查）：20+ 节点的分层图里连线会从标签的字中间
                 穿过去（实测「乡土本色·面对面如何决定信息传法」被三条前置线切过），
                 字与线的灰度接近时读不出字形。给标签描一圈画布底色：线到字的边界就断开，
                 不靠加粗或提亮（那会和「已掌握 / 进行中」的语义色抢）。 */
              textBorderColor: labelSurface(dark),
              textBorderWidth: 3,
              position: (highlighted && highlightIndex > 0) || (layeredPositions && point && point.y === minLayeredY && !sparseGraph) ? 'top' : 'bottom'
            },
            raw: node
          }
        }),
        // 前置边后画（覆盖在"属于"虚线之上），让主结构更清楚
        links: [...edges]
          .sort((a, b) => (a.relation === 'prerequisite' ? 1 : 0) - (b.relation === 'prerequisite' ? 1 : 0))
          .map((edge) => {
            // 选中压暗：与选中节点无关的连线一起退到 0.25，选中节点的邻接结构才突得出来
            const touchesSelected =
              !selectedIdRef.value ||
              edge.fromConceptId === selectedIdRef.value ||
              edge.toConceptId === selectedIdRef.value
            return {
              source: edge.fromConceptId,
              target: edge.toConceptId,
              relation: edge.relation,
              // 与 DOM 图例同源（见文件头 relationStyleOf 注释）
              lineStyle: {
                ...relationStyleOf(edge.relation, dark),
                /* 常态连线降透明（2026-12-05 图谱走查）：51 条关系铺满画布时，实色连线
                   会把 23 个节点压成毛线团——用户的原话是「一眼看不出主干在哪」。
                   常态给 0.55（线还在、结构仍可读），选中时邻接边回到 1 与无关边压到 0.3，
                   「先看主干、再看全貌」两级才立得住。
                   悬停链路优先：hover 那颗点的入/出边提到 1、其余压到 0.12，
                   读者移动鼠标就能逐条走通「这颗点上承什么、下启什么」。 */
                /* 亮色无关边 0.55 + #b9bec7 叠白底仅 1.39:1（隐身）→ 用按主题的 dim 档（亮色 0.88/0.3） */
                opacity: hoverActive
                  ? (hoveredLinks.has(`${edge.fromConceptId}|${edge.toConceptId}|${edge.relation}`) ? 1 : dim.edgeHoverOther)
                  : touchesSelected ? 1 : dim.edgeSelect,
                width: hoverActive && hoveredLinks.has(`${edge.fromConceptId}|${edge.toConceptId}|${edge.relation}`)
                  ? relationStyleOf(edge.relation, dark).width + 0.6
                  : relationStyleOf(edge.relation, dark).width
              }
            }
          })
      }
    ]
  }
}

let chartTheme: 'light' | 'dark' | null = null

function render() {
  if (!el.value) return
  // 主题是 echarts.init 时烘进实例的（tooltip 底色/文字色跟着主题走），setOption 换不掉：
  // 运行时切主题必须 dispose 重建，否则暗色页面里还弹亮底 tooltip。
  const themeChanged = Boolean(chart) && chartTheme !== resolvedTheme.value
  /* r4：先抄 viewport 再 dispose（旧顺序→null→zoom=1；force 93 节点暗→亮后溢出，仅 57/93 在画内） */
  const viewBeforeDispose = readGraphViewport()
  /* r5：旧实例 dispose 后 hover 的 mouseout 不会再触发；不清悬停会把新图整片按 hover 档压暗（只剩标签） */
  syncHoverBeforeRender(hoveredIdRef, themeChanged, visibleNodes.value.map((n) => n.id))
  if (chart && chartTheme !== resolvedTheme.value) {
    chart.dispose()
    chart = null
  }
  if (!chart) {
    chart = echarts.init(el.value, resolvedTheme.value)
    chartTheme = resolvedTheme.value
    // 不注解入参（交给 ECharts 的 ECElementEvent），内部按图节点形状取值——避免 any
    chart.on('click', (params) => {
      if (params?.dataType !== 'node') {
        selectNode(null)
        return
      }
      const data = params.data as { raw?: MkGraphNode } | undefined
      selectNode(data?.raw ?? null)
    })
    /* 悬停链路（2026-12-05 图谱走查）：鼠标进出节点时切换 hoveredIdRef 并重建 option。
       同节点重复进出直接早退——ECharts 在标签/符号间移动会连发 mouseover，
       不去重就是每帧一次全量重绘。
       不重建坐标：render() 会抄走当前视角与缩放（同 selectNode 的判例）。 */
    chart.on('mouseover', (params) => {
      if (params?.dataType !== 'node') return
      const data = params.data as { id?: string } | undefined
      const id = String(data?.id || '')
      if (!id || hoveredIdRef.value === id) return
      hoveredIdRef.value = id
      render()
    })
    chart.on('mouseout', (params) => {
      if (params?.dataType !== 'node') return
      if (!hoveredIdRef.value) return
      hoveredIdRef.value = null
      render()
    })
    // 批次四 P2：缩放跨档收/放节点标签（setOption(notMerge) 重建会重置缩放档标志）
    chart.on('graphRoam', () => {
      userRoamed = true
      applyZoomLabels()
    })
    bindZrInteractions(chart)
  }
  /* 换数据才自适应取景：选中节点/切主题的重建沿用用户当前的视角与缩放
     （props.nodes 引用在父组件重新加载时才会变） */
  const sig = graphDataSig()
  const dataChanged = sig !== lastGraphSig
  lastGraphSig = sig
  chart.setOption(buildOption(themeChanged ? viewBeforeDispose : readGraphViewport()), true)
  lowerLinkLayer(chart)
  if (dataChanged) {
    userRoamed = false
    /* 分层布局的坐标已经按画布算好并扣过留白，再 fit 会把右侧标签区一起缩进去；
       力导向才需要按包围盒重新取景。
       2026-12-05：小图（≤8 节点）放宽取景上限——4 个点被 1.5 档压在正中一小团，
       暗色下 12px 标签读不动。 */
    if (!lastLayeredLayout) fitGraphView(lastLooseFallback ? 96 : 48, lastGraphNodeCount > 0 && lastGraphNodeCount <= 8 ? 2.4 : 1.5)
  }
}

/** 上一次渲染的数据指纹（见 graphDataSig）：判断「是否换数据」用 */
let lastGraphSig = ''
/** 上次 buildOption 是否走了分层布局：决定数据变化后要不要 fitGraphView */
let lastLayeredLayout = false
/** 上次 buildOption 是否因「分层太挤」回退到松散力导向：取景要给底部标签多留些空间 */
let lastLooseFallback = false

/**
 * 「这份数据变了没有」的判据：只认**规模**（可见节点数 + 边数）。
 *
 * 绝不能拿节点 id / 名字拼指纹：知识图谱这页每次轮询都会用新快照重建节点（id 带时间戳、
 * 每次都不一样），按 id 判会每次轮询都算「换了数据」→ 触发 fitGraphView 把用户刚滚轮
 * 缩放/拖动过的视角打回初始档（表现为「滚轮缩放没反应 / 一放大就弹回去」）。
 * 规模没变就不打扰用户视角——和改造前 `nodes.length:edges.length` 的口径一致。
 */
function graphDataSig(): string {
  return `${visibleNodes.value.length}:${props.edges.length}`
}

let lastNarrow = false

/**
 * 用户是否自己动过视角（滚轮缩放 / 拖动画布 / 右侧 [−][+] 按钮）。
 * resize 后只有「没动过」才重新取景——否则会把用户放大的局部硬拉回全景。
 */
let userRoamed = false

/**
 * 画布交互（§5 2026-11-05/11-06 用户定稿）：手势光标 + 点击热区。
 *
 * 为什么绑在实例创建处而不是 onMounted：切主题会 dispose 重建实例（见 render 顶部），
 * 新的 zrender 实例不会继承旧监听——放在这里，每次重建后手势与热区都还在。
 */
/**
 * 选中一个节点（三条命中路径的唯一出口）：压暗重建 + 通知宿主；null = 取消选中。
 * 宿主（MkGraphExplorer）自己处理「再点一次同一颗 = 取消」的开关语义。
 */
function selectNode(node: MkGraphNode | null): void {
  selectedIdRef.value = node ? node.id : null
  chart?.dispatchAction({ type: 'hideTip' })
  emit('select', node)
  // 选中/取消都要重建 option 把无关节点压暗；render() 会抄走当前坐标与缩放，
  // 力导向从原位续跑，不发生「点一下重排一次」
  render()
}

/** 需要折回逻辑像素的指针事件：zrender 的 Handler 监听哪些，这里就补偿哪些 */
const ZR_POINTER_EVENTS = [
  'mousedown',
  'mousemove',
  'mouseup',
  'click',
  'dblclick',
  'contextmenu',
  'mousewheel',
  'wheel',
  'touchstart',
  'touchmove',
  'touchend'
] as const

/**
 * CSS zoom 补偿（2026-11-09 4K 走查「点击位置是偏的」）。
 *
 * `body.admin-route .ac` 在 2000px+ 带 `zoom: 1.15`、3600px+ 带 `zoom: 1.3`。CSS zoom 放大的是
 * **视觉**尺寸：`getBoundingClientRect()` 与 MouseEvent 的 `offsetX/offsetY` 报的都是放大后的
 * CSS px，而 ECharts 的 canvas 坐标系是放大前的逻辑 px（`chart.getWidth()`）。两边不换算直接比，
 * 命中点整体沿画布中心外扩（2560 实测：逻辑 844 的点，zrender 收到 971 = 844 × 1.15），
 * 表现就是「点在点上却选中旁边那颗」和「点空白没反应、拖动跟手也偏」。
 *
 * 系数用 `viewport 实际宽 / 逻辑宽`，不需要读 zoom 配置，任何来源的缩放（含浏览器缩放、
 * 未来的 transform）都自洽。
 */
function zrZoomScale(instance: echarts.ECharts, root: HTMLElement): number {
  const logicalW = instance.getWidth() || 0
  if (!logicalW) return 1
  const scale = root.getBoundingClientRect().width / logicalW
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

function bindZrInteractions(instance: echarts.ECharts) {
  const zrender = instance.getZr()
  // 手势光标分离：空白画布=抓手、按住拖动=紧握、节点/标签=小手。
  // ⚠ 光标必须写在 **zrender 自己的 viewport 元素** 上：Handler.mousemove 每次都会
  // HandlerProxy.setCursor → 往 painter.getViewportRoot()（canvas/Painter.js:121 新建并
  // append 到本组件 div 的子 div）写 inline 'default'，子 div 的 inline 值会盖掉外层
  // .mk-graph 的 cursor: grab——写在外层组件 div 上等于没写（2026-11-06 复核实证）。
  // 分工：拖动中 → grabbing（优先，哪怕正划过节点）；空白 → grab（覆盖 zrender 的
  // default）；有 target（节点/文字标签）→ 不插手，保留 zrender 按 data cursor 写的 pointer。
  const cursorTarget: HTMLElement | null = zrender.painter.getViewportRoot() || el.value
  let roaming = false
  zrender.on('mousemove', (e: { target?: unknown }) => {
    if (!cursorTarget) return
    if (roaming) {
      cursorTarget.style.cursor = 'grabbing'
      return
    }
    if (e.target) return
    cursorTarget.style.cursor = 'grab'
    /* 重建/数据换新后旧 mouseout 可能丢失：空白命中与离开画布都退出悬停（防 hover 档压暗） */
    dismissHoverIfAny(hoveredIdRef, render)
  })
  zrender.on('globalout', () => dismissHoverIfAny(hoveredIdRef, render))
  zrender.on('mousedown', (e: { target?: unknown }) => {
    if (!cursorTarget) return
    if (!e.target) {
      roaming = true
      cursorTarget.style.cursor = 'grabbing'
    }
  })
  // 拖拽结束：拖动期间 grabbing 一直压着 zrender 的 pointer，这里按鼠标下的元素恢复
  zrender.on('mouseup', (e: { target?: unknown }) => {
    if (!cursorTarget || !roaming) return
    roaming = false
    const target = e.target as { cursor?: string } | undefined
    cursorTarget.style.cursor = target ? target.cursor || 'pointer' : 'grab'
  })
  zrender.on('globalout', () => {
    roaming = false
    if (cursorTarget) cursorTarget.style.cursor = ''
  })

  // 点击热区（§5：r >= 20px）+ 空白点击回概览。
  //
  // 三条命中路径的先后（2026-11-09 用户走查「点这个点却选中旁边那个点」）：
  //  ① 点本体：捕获阶段先判（见下），命中就自己接管——标签铺着画布色底衬、又画在节点之上，
  //     排在 zrender 的命中前面。不先判就会出现「点被标签压住的那颗点 → 判成点了标签的宿主」。
  //  ② 标签 / 连线：有 target，由 ECharts 自己的 click 处理（标签经 __hostTarget 归属到节点符号，
  //     点文字即点节点）——本处理器不插手。
  //  ③ 空白：ECharts 对无 target 的点击不派发事件，所以「按 20px 热区选最近的节点、半径内没有
  //     才取消选中」必须在这里落地。
  zrender.on('click', (e: { target?: unknown; offsetX?: number; offsetY?: number }) => {
    /* 有 CSS zoom 时用捕获阶段折回逻辑 px 的 zrX/zrY；没有 zoom 时 zrender 自己填的也是它 */
    const zr = e as { zrX?: number; zrY?: number }
    const x = Number(zr.zrX ?? e.offsetX)
    const y = Number(zr.zrY ?? e.offsetY)
    const usable = Number.isFinite(x) && Number.isFinite(y)
    /* 本体优先也要在**这一条**里再判一次：触摸端的「点击」是 zrender 在 touchend 里合成的
       （localDOMHandlers.click 直接调用，不是 DOM click），捕获阶段那条听不到，只能在
       ECharts 之后纠正——后写的赢，宿主按最后一次 select 落地。 */
    const body = usable ? symbolAtPixel(x, y) : null
    if (body) {
      selectNode(body)
      return
    }
    if (e.target) return
    const hot = usable ? nodeNearPixel(x, y, NODE_HIT_RADIUS) : null
    if (hot) {
      selectNode(hot)
      return
    }
    if (!selectedIdRef.value) return
    selectNode(null)
  })

  /* ① 点本体优先（捕获阶段）：与 zrender 的 click 监听挂在同一个 viewport 元素上，
     捕获先于冒泡；命中就 stopImmediatePropagation，ECharts 不会再按标签报一次
     （否则同一下点会先报标签的宿主、再报本体，宿主看到两次 select）。
     按下但拖动了的不算点击（平移画布后不该顺手选中一颗点）。 */
  const hitRoot = zrender.painter.getViewportRoot() || el.value
  if (hitRoot) {
    /* zrender 的事件管线（normalizeEvent → clientToLocal）只认 offsetX，并不知道祖上有 CSS zoom；
       但它看到 `e.zrX != null` 就直接采用现成坐标。捕获阶段先把 DOM 坐标折回逻辑 px 写进
       zrX/zrY，命中、hover 光标、平移拖拽、滚轮缩放、tooltip 一次全治，不用逐个 handler 打补丁。
       （捕获监听挂在同一个 viewport 元素上，先于 zrender 自己注册的冒泡监听执行。） */
    const stampZrPoint = (ev: Event) => {
      const scale = zrZoomScale(instance, hitRoot)
      if (Math.abs(scale - 1) < 1e-3) return
      type ZrStamped = Event & { zrX?: number; zrY?: number; zrDelta?: number; which?: number; wheelDelta?: number; detail?: number; button?: number }
      const target = ev as ZrStamped
      if (target.zrX != null) return
      const touch = (ev as TouchEvent).changedTouches?.[0] ?? (ev as TouchEvent).touches?.[0]
      const clientX = touch ? touch.clientX : (ev as MouseEvent).clientX
      const clientY = touch ? touch.clientY : (ev as MouseEvent).clientY
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return
      const rect = hitRoot.getBoundingClientRect()
      target.zrX = (clientX - rect.left) / scale
      target.zrY = (clientY - rect.top) / scale
      /* ⚠ 预置 zrX 会让 zrender 的 normalizeEvent 直接早退，跳过它本来要算的两项，
         必须在这里补齐（2026-11-09 实测：不补 zrDelta → wheelDelta 变 undefined →
         ECharts 只会取 1/factor，滚轮往哪边滚都变成「缩小」）：
         ① zrDelta：滚轮方向/幅度（Handler.makeEventPacket 把它映射成 wheelDelta）；
         ② which：按键号（RoamController 用它区分中键/右键拖拽）。 */
      if (target.zrDelta == null && (ev.type === 'wheel' || ev.type === 'mousewheel')) {
        const raw = target.wheelDelta
        let delta = raw
        if (!delta) {
          const dx = (ev as WheelEvent).deltaX
          const dy = (ev as WheelEvent).deltaY
          if (dx != null && dy != null) {
            const magnitude = dy !== 0 ? Math.abs(dy) : Math.abs(dx)
            const sign = dy > 0 ? -1 : dy < 0 ? 1 : dx > 0 ? -1 : 1
            delta = 3 * magnitude * sign
          }
        }
        target.zrDelta = delta ? delta / 120 : -(target.detail || 0) / 3
      }
      if (
        target.which == null &&
        target.button !== undefined &&
        /^(?:mouse|pointer|contextmenu|drag|drop)|click/.test(ev.type)
      ) {
        const button = target.button
        target.which = button & 1 ? 1 : button & 2 ? 3 : button & 4 ? 2 : 0
      }
    }
    for (const type of ZR_POINTER_EVENTS) hitRoot.addEventListener(type, stampZrPoint, true)
    let pressX = 0
    let pressY = 0
    let pressed = false
    let lastTouchAt = 0
    const onPress = (ev: MouseEvent) => {
      pressed = true
      pressX = ev.clientX
      pressY = ev.clientY
    }
    const onClick = (ev: MouseEvent) => {
      const moved = pressed && Math.hypot(ev.clientX - pressX, ev.clientY - pressY) > CLICK_SLOP
      pressed = false
      if (ev.button !== 0 || roaming || moved) return
      /* 触摸端：zrender 已在 touchend 里自己合成过一次 click（走的是上面 zrender 那条分支），
         浏览器随后还会补派一个 DOM click——同一边点两遍会把「选中」又切回去。 */
      if (Date.now() - lastTouchAt < TOUCH_CLICK_GUARD_MS) return
      const rect = hitRoot.getBoundingClientRect()
      /* 同 zrender 那条：DOM 坐标是放大后的 CSS px，先折回逻辑 px 再比对节点像素坐标 */
      const scale = zrZoomScale(instance, hitRoot)
      const node = symbolAtPixel((ev.clientX - rect.left) / scale, (ev.clientY - rect.top) / scale)
      if (!node) return
      ev.stopImmediatePropagation()
      selectNode(node)
    }
    const onTouch = () => {
      lastTouchAt = Date.now()
    }
    hitRoot.addEventListener('mousedown', onPress, true)
    hitRoot.addEventListener('click', onClick, true)
    hitRoot.addEventListener('touchstart', onTouch, true)
  }
}

onMounted(() => {
  width.value = el.value?.clientWidth ?? 0
  boxHeight.value = el.value?.clientHeight ?? 0
  lastNarrow = isNarrow.value
  render()
  ro = new ResizeObserver(() => {
    const next = el.value?.clientWidth ?? 0
    const nextH = el.value?.clientHeight ?? 0
    if (!next || !nextH) return // 过渡/隐藏时读到 0 不能 resize 成 0
    /* 宽高任一变化都要 resize：宿主把画布高度交给 flex 后，窗口变高/图例换行/卡片留白
       都会只改高度不改宽度（此前 `next === width.value` 直接 return，画布尺寸留在旧值） */
    if (next === width.value && nextH === boxHeight.value) return
    width.value = next
    boxHeight.value = nextH
    chart?.resize()
    // 只有"窄/宽档位"翻转才重建 option（字号/折行宽度/斥力不同）。
    // 单纯变宽变窄**不重建**：setOption(notMerge) 会把力导向布局打回起点，
    // 图永远不收敛——这正是改造前"图偏在画布一侧"的根因。
    if (isNarrow.value !== lastNarrow) {
      lastNarrow = isNarrow.value
      render()
    } else if (lastLayeredLayout) {
      /* 分层坐标是按旧画布宽高算的：选中节点打开详情栏后画布变窄，必须按新宽度
         重算，否则最后一列节点会钻到详情栏底下。 */
      render()
    } else if (!userRoamed) {
      /* 画布尺寸变了：沿用旧 center/zoom 会让图漂出画布
         （实测 3840→1920 后节点包围盒变成 [-374,-560,359,342]），重新等比取景。
         分层布局的坐标按旧画布算，但 view 映射会等比缩放整张图，不需要重新取景。 */
      fitGraphView(lastLooseFallback ? 96 : 48)
    }
  })
  if (el.value) ro.observe(el.value)
})

watch(
  () => [props.nodes, props.edges, resolvedTheme.value, props.hideIsolated, props.layout, props.reserveRight, props.overlayRight, props.emphasisId],
  () => render(),
  { deep: true }
)

onBeforeUnmount(() => {
  ro?.disconnect()
  ro = null
  chart?.dispose()
  chart = null
})

/* 画布角落的 [ + ] [ - ] [ ⟲ ] 控件入口（宿主 MkGraphExplorer 渲染按钮，2026-11-06 走查）。
   graphRoam 的 zoom 是相对倍率（内部与当前 zoom 相乘并夹在 scaleLimit 内）；
   ⟲ 复用 fitGraphView 的包围盒取景，回到「铺满画布 + 四周 48px」的初始档。
   ⚠ 必须给 originX/originY：不带原点时 ECharts 按取景盒左上角缩放，点一下 [ + ]
   整张图会飞向左上角、只剩边线轮廓（2026-11-29 实拍）。以画布中心为原点与滚轮一致。 */
function zoomBy(factor: number) {
  if (!chart) return
  chart.dispatchAction({
    type: 'graphRoam',
    seriesIndex: 0,
    zoom: factor,
    originX: chart.getWidth() / 2,
    originY: chart.getHeight() / 2
  })
  applyZoomLabels()
}

defineExpose({
  zoomBy,
  resetView: () => {
    userRoamed = false
    if (lastLayeredLayout) {
      chart?.setOption({ series: [{ zoom: 1, center: ['50%', '50%'] }] })
      return
    }
    fitGraphView(lastLooseFallback ? 96 : 48)
  }
})
</script>

<style scoped>
.mk-graph-wrap {
  width: 100%;
}
.mk-graph {
  width: 100%;
  height: var(--mkg-h, 520px);  /* 手势光标基线（2026-11-05 用户定稿）：空白画布是抓手，节点悬浮由 data cursor 接管
     （小手）、拖拽中由 bindZrInteractions 切成紧握。注意运行时真正生效的 inline 值写在
     zrender 的 viewport 子 div 上（它继承本行的 grab 作为首帧基线），见 bindZrInteractions */
  cursor: grab;
  /* roam:true 会接管画布手势，单指竖向拖动把页面滚动一起吞掉。pan-y 只把「竖向滑动」
     还给浏览器（页面照常滚，zrender 收 pointercancel 自然收手）；双指捏合不属于 pan-y，
     触摸事件照常到达 zrender，缩放不受影响。
     （已核 zrender 6.1：自身不写 touch-action、不对 touchmove preventDefault，纯 CSS 即生效） */
  touch-action: pan-y;
}
/* 窄屏画布降档（≤720px 减半）：竖屏手机上 560px 高的力导向图大半是空云团，
   砍半档露出核心结构，也少吞一屏滚动距离 */
@media (max-width: 720px) {
  .mk-graph {
    /* 原先是「砍半」，24 概念的全景图只剩 260px 高，节点和标签挤成一团；
       0.7 倍并保底 280px，课堂 320px 小图也不会小到看不清。
       2026-12-02 手机走查：6 节点路径图在 312px 高中仍被压成中间一小团、
       标签互压；抬到 0.78 倍 / 保底 340px，给分层布局留出纵向间距。 */
    height: max(340px, calc(var(--mkg-h, 520px) * 0.78));
  }
}
</style>
