/**
 * 抽屉开合（P1 2026-12-20）与虚线穿字（P2 2026-12-20）的回归锁。
 *
 * P1：1440×900 下机翼路径（10 节点 / 20 关系 / 6 层）初始为分层布局（1103 画布，
 * 列距 179px）。点节点打开 300px 详情抽屉后画布 1103→787、列距 179→109px，旧阈值
 * minColumnGap=150 直接把整张图退回力导向 —— 布局换形、看起来像被压成一团，
 * 用户要切筛选（重建）才恢复。现在阈值降到 88 并按列距收紧折行，保持分层。
 *
 * P2：ECharts 6.1 GraphView 把 lineDraw.group 加在 symbolDraw.group 之后（边在标签上），
 * 旧版只有 textBorder 挡不住字缝里的虚线。现在 label 有不透明底衬 + 连线组 z2=-1。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { layeredLabelWrap } from '../graphRuntime'
import { layeredGraphPositions } from '@/utils/graphLayout'

const here = dirname(fileURLToPath(import.meta.url))
const mkGraph = readFileSync(resolve(here, '../MkGraph.vue'), 'utf8')
const runtime = readFileSync(resolve(here, '../graphRuntime.ts'), 'utf8')

/** 6 层、同层最多 3 个：复刻机翼路径的层形状（10 节点 / 6 层） */
function wingLikeGraph() {
  const layers = [['a0', 'a1', 'a2'], ['b0', 'b1'], ['c0', 'c1'], ['d0'], ['e0'], ['f0']]
  const nodes = layers.flat().map((id) => ({ id }))
  const edges: Array<{ fromConceptId: string; toConceptId: string; relation: string }> = []
  for (let l = 0; l < layers.length - 1; l += 1) {
    for (const from of layers[l]) {
      edges.push({ fromConceptId: from, toConceptId: layers[l + 1][0], relation: 'prerequisite' })
      if (layers[l + 1][1]) edges.push({ fromConceptId: from, toConceptId: layers[l + 1][1], relation: 'prerequisite' })
    }
  }
  return { nodes, edges }
}

const DRAWER_OPEN_BOX = { width: 787, height: 586 }
/** MkGraph 传给 layeredGraphPositions 的同一组选项（网格已让出 300px 侧栏，不再额外 reserveRight） */
const DRAWER_OPEN_OPTIONS = {
  left: 96, top: 40, right: 112, bottom: 140,
  minInnerWidth: 280, minInnerHeight: 160, minColumnGap: 66, minRowGap: 36,
  layerGap: 300, rowGap: 176
}

/** 23 节点 / 49 边 / 8 层、每层 3 行（末层 2）：用户本轮报告的 /knowledge-map 规模。 */
function deep23Graph() {
  const layers = Array.from({ length: 8 }, (_, li) => (li < 7 ? [`n${li}_a`, `n${li}_b`, `n${li}_c`] : ['n7_a', 'n7_b']))
  const nodes = layers.flat().map((id) => ({ id }))
  const edges: Array<{ fromConceptId: string; toConceptId: string; relation: string }> = []
  for (let li = 0; li < 7; li += 1) {
    const next = layers[li + 1]
    for (let i = 0; i < layers[li].length; i += 1) {
      edges.push({ fromConceptId: layers[li][i], toConceptId: next[i % next.length], relation: 'prerequisite' })
      if (next.length > 1) edges.push({ fromConceptId: layers[li][i], toConceptId: next[(i + 1) % next.length], relation: 'prerequisite' })
    }
  }
  let k = 0
  while (edges.length < 49) {
    const li = k % 7
    const from = layers[li][k % layers[li].length]
    const to = layers[li + 1][(k + 2) % layers[li + 1].length]
    if (from !== to) edges.push({ fromConceptId: from, toConceptId: to, relation: 'part_of' })
    k += 1
  }
  return { nodes, edges: edges.slice(0, 49) }
}

describe('P1 抽屉开合：分层布局保持稳定，不因画布变窄退回力导向', () => {
  it('10 节点 / 6 层：787 宽（抽屉打开）仍能分层；旧阈值 150 会退化成 null', () => {
    const { nodes, edges } = wingLikeGraph()
    expect(layeredGraphPositions(nodes, edges, DRAWER_OPEN_BOX, DRAWER_OPEN_OPTIONS)).not.toBeNull()
    // 旧口径（minColumnGap 150）在 787 宽下列距 300×547/1500≈109 < 150 → 整张退回力导向（回归现场）
    expect(layeredGraphPositions(nodes, edges, DRAWER_OPEN_BOX, { ...DRAWER_OPEN_OPTIONS, minColumnGap: 150 })).toBeNull()
  })

  it('24 节点 / 4 层：抽屉打开后仍保持分层（不会变力导向团）', () => {
    const layers = [0, 1, 2, 3].map((l) => Array.from({ length: 6 }, (_, i) => `n${l}_${i}`))
    const nodes = layers.flat().map((id) => ({ id }))
    const edges = [] as Array<{ fromConceptId: string; toConceptId: string; relation: string }>
    for (let l = 0; l < 3; l += 1) for (let i = 0; i < 6; i += 1) { edges.push({ fromConceptId: layers[l][i], toConceptId: layers[l + 1][i], relation: 'prerequisite' }); edges.push({ fromConceptId: layers[l][i], toConceptId: layers[l + 1][(i + 1) % 6], relation: 'prerequisite' }) }
    expect(layeredGraphPositions(nodes, edges, DRAWER_OPEN_BOX, DRAWER_OPEN_OPTIONS)).not.toBeNull()
  })

  it('23 节点/49 边/8 层：809 宽（侧栏打开）仍分层；旧的 88/46 + 重复 reserve 32 会退回力导向', () => {
    const { nodes, edges } = deep23Graph()
    expect(nodes).toHaveLength(23)
    expect(edges).toHaveLength(49)
    // 1440 视口：画布 1125 → 侧栏 300 + gap 16 → 809。旧实现还额外 reserve 32 → 只有 569 可用
    // → 列距 300×569/2100≈81 < 88 → 整张图退回力导向（8 层变成竖向团）。
    expect(layeredGraphPositions(nodes, edges, { width: 809, height: 687 }, DRAWER_OPEN_OPTIONS)).not.toBeNull()
    const old = { ...DRAWER_OPEN_OPTIONS, right: 112 + 32, minColumnGap: 88, minRowGap: 46 }
    expect(layeredGraphPositions(nodes, edges, { width: 809, height: 687 }, old)).toBeNull()
  })

  it('MkGraph 桌面档 minColumnGap/RowGap 66/36，且 Explorer 不再重复预留 32px', () => {
    expect(mkGraph).toMatch(/minColumnGap:\s*66,\s*minRowGap:\s*36/)
    expect(mkGraph).not.toMatch(/minColumnGap:\s*150/)
    const explorer = readFileSync(resolve(here, '../MkGraphExplorer.vue'), 'utf8')
    expect(explorer).toMatch(/:reserve-right="0"/)
    expect(explorer).not.toMatch(/:reserve-right="selected && sideOpen \? 32 : 0"/)
  })

  it('按实际列距收紧标签折行：109px 列距下 12 字/行改为 6–9 字/行、3 行', () => {
    expect(layeredLabelWrap(300, 12, 12)).toEqual({ perLine: 12, lines: 2 })
    expect(layeredLabelWrap(166, 13, 12)).toEqual({ perLine: 12, lines: 2 })
    const compact = layeredLabelWrap(109, 12.5, 12)
    expect(compact.lines).toBe(3)
    expect(compact.perLine).toBeGreaterThanOrEqual(6)
    expect(compact.perLine).toBeLessThanOrEqual(9)
    expect(compact.perLine * (12.5 + 1)).toBeLessThanOrEqual(109 - 8 + 1)
    // 8 层 23 节点图打开侧栏后实际列距 ≈86：降到两行（3 行 48px 会高过约 50px 行距）
    const tight = layeredLabelWrap(86, 12, 12)
    expect(tight.lines).toBe(2)
    expect(tight.perLine).toBeGreaterThanOrEqual(5)
    expect(tight.perLine * (12 + 1)).toBeLessThanOrEqual(86 - 8 + 1)
    expect(layeredLabelWrap(60, 12, 12).perLine).toBe(5)
  })

  it('MkGraph 用实际列距（layeredPitch）驱动折行，而不是写死 12 字', () => {
    expect(mkGraph).toMatch(/layeredPitch\s*=/) // layeredPitch 由 span/avail 实算
    expect(mkGraph).toMatch(/resolveGraphLabelWrap\(\{ layered, narrow, pitch: layeredPitch, fontSize: labelFontSize, basePerLine:/)
    expect(runtime).toMatch(/export function layeredLabelWrap\(/)
  })

  it('2026-12-21 r4：桌面侧栏改 overlay，画布不再因 300px 侧栏缩宽/重排；<=900 仍上下堆叠', () => {
    const explorer = readFileSync(resolve(here, '../MkGraphExplorer.vue'), 'utf8')
    const css = explorer.slice(explorer.indexOf('<style scoped>'))
    const bodyRule = /\.mk-ge__body \{[\s\S]*?\n\}/.exec(css)?.[0] ?? ''
    expect(bodyRule, '.mk-ge__body 不能再是让出 300px 的 grid').not.toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+300px/)
    // 仍需保留 flex 纵向高度链（纯 block 会把 .mk-graph 撑成 0 高），但不能让出 300px 给侧栏
    expect(bodyRule).toMatch(/display:\s*flex/)
    expect(bodyRule).toMatch(/flex-direction:\s*column/)
    const sideRule = /\n\.mk-ge__side \{[\s\S]*?\n\}/.exec(css)?.[0] ?? ''
    expect(sideRule).toMatch(/position:\s*absolute/)
    expect(sideRule).toMatch(/right:\s*0/)
    expect(sideRule).toMatch(/width:\s*300px/)
    expect(explorer).toMatch(/:overlay-right="selected && sideOpen \? 300 : 0"/)
    // ≤900 的媒体块里回到 grid 单列 + side static（否则详情盖住整张图）
    const mobile = css.slice(css.indexOf('@media (max-width: 900px)'))
    expect(mobile).toMatch(/\.mk-ge__body \{\s*display:\s*grid;\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    expect(mobile).toMatch(/\.mk-ge__side \{\s*position:\s*static;/)
  })

  it('overlay 打开时选中节点不被盖住：取景盒 left/right inset 此消彼长、可用宽不变（缩放不变）', () => {
    expect(mkGraph).toMatch(/fitLayeredWithOverlay\(\{ spanW, spanH, availW, availH, base: baseInsets, viewCap/)
    expect(mkGraph).toMatch(/layeredInsets = fitted\.insets/)
    expect(mkGraph).toMatch(/layeredPitch = \(narrow \? 260 : 300\) \* fitted\.pitchScale/)
    expect(runtime).toMatch(/export function overlayPanShift\(/)
    expect(runtime).toMatch(/export function fitLayeredWithOverlay\(/)
    // 平移只改取景盒 left/right inset，不缩 availW（fitLayeredView 用同一 availW 重算 → 缩放不变）
    expect(runtime).toMatch(/const shift = overlayPanShift\(\{ selectedPx: insets\.left \+ selectedRelX \* scale, canvasWidth, overlayRight \}\)/)
    expect(runtime).toMatch(/insets = fit\(\{ \.\.\.base, left: base\.left - shift, right: base\.right \+ shift \}\)/)
    // overlayRight 必须进 watch（侧栏开合/收起才会重算取景）
    expect(mkGraph).toMatch(/props\.reserveRight, props\.overlayRight, props\.emphasisId/)
    // 打开 overlay 时缩放仍按原 availW 算，绝不因侧栏宽度变小
    expect(mkGraph).not.toMatch(/availW = Math\.max\(0, canvasW - baseInsets\.left - baseInsets\.right - overlayRight\)/)
  })
})

describe('P2 虚线不穿节点文字：连线层序 + 不透明底衬', () => {
  it('ECharts 6.1 GraphView 把连线组加在符号组之后（根因：边在标签之上）', () => {
    const echartsGraphView = readFileSync(resolve(here, '../../../../node_modules/echarts/lib/chart/graph/GraphView.js'), 'utf8')
    const symbolAt = echartsGraphView.indexOf('mainGroup.add(symbolDraw.group)')
    const lineAt = echartsGraphView.indexOf('mainGroup.add(lineDraw.group)')
    expect(symbolAt).toBeGreaterThan(-1)
    expect(lineAt).toBeGreaterThan(symbolAt)
  })

  it('连线叶子元素 z2 降到 -1（Group 无 z2，必须 traverse 到 displayable）并在每次 setOption 后应用', () => {
    expect(runtime).toMatch(/_lineDraw\?\.group/)
    expect(runtime).toMatch(/\.traverse\?\.\(/)
    expect(runtime).toMatch(/el\.z2\s*=\s*-1/)
    // 旧版把 z2 设在 Group 上（Group 无 z2 字段，zrender 排序只读 displayable 叶子）→ 等于没修
    expect(runtime).not.toMatch(/group\.z2\s*=\s*-1/)
    expect(runtime).toMatch(/refreshImmediately/)
    expect(runtime).toMatch(/export function lowerLinkLayer\(/)
    expect(mkGraph).toMatch(/chart\.setOption\(buildOption\(themeChanged \? viewBeforeDispose : readGraphViewport\(\)\), true\)\s*\n\s*lowerLinkLayer\(chart\)/)
  })

  it('系列 label 有不透明 backgroundColor（同画布表面 token）与 textBorder', () => {
    expect(mkGraph).toMatch(/backgroundColor:\s*labelSurface\(dark\)/)
    expect(mkGraph).toMatch(/padding:\s*\[2, 4\]/)
    expect(mkGraph).toMatch(/textBorderWidth:\s*3/)
    expect(mkGraph).not.toMatch(/textBorderColor:\s*dark \? '#0d0f12' : '#ffffff'/)
  })
})
