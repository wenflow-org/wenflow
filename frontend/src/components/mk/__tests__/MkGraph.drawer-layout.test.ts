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
/** MkGraph 在 787×586 桌面上传给 layeredGraphPositions 的同一组选项（reserveRight=32） */
const DRAWER_OPEN_OPTIONS = {
  left: 96, top: 40, right: 112 + 32, bottom: 140,
  minInnerWidth: 280, minInnerHeight: 160, minColumnGap: 88, minRowGap: 46,
  layerGap: 300, rowGap: 176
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

  it('MkGraph 桌面档传 minColumnGap 88（旧值 150 会导致抽屉打开即换布局）', () => {
    expect(mkGraph).toMatch(/minColumnGap:\s*88,\s*minRowGap:\s*46/)
    expect(mkGraph).not.toMatch(/minColumnGap:\s*150/)
  })

  it('按实际列距收紧标签折行：109px 列距下 12 字/行改为 6–9 字/行、3 行', () => {
    expect(layeredLabelWrap(300, 12, 12)).toEqual({ perLine: 12, lines: 2 })
    expect(layeredLabelWrap(166, 13, 12)).toEqual({ perLine: 12, lines: 2 })
    const compact = layeredLabelWrap(109, 12.5, 12)
    expect(compact.lines).toBe(3)
    expect(compact.perLine).toBeGreaterThanOrEqual(6)
    expect(compact.perLine).toBeLessThanOrEqual(9)
    expect(compact.perLine * (12.5 + 1)).toBeLessThanOrEqual(109 - 8 + 1)
    expect(layeredLabelWrap(60, 12, 12).perLine).toBe(6)
  })

  it('MkGraph 用实际列距（layeredPitch）驱动折行，而不是写死 12 字', () => {
    expect(mkGraph).toMatch(/layeredPitch\s*=/) // layeredPitch 由 span/avail 实算
    expect(mkGraph).toMatch(/resolveGraphLabelWrap\(\{ layered, narrow, pitch: layeredPitch, fontSize: labelFontSize, basePerLine:/)
    expect(runtime).toMatch(/export function layeredLabelWrap\(/)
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
    expect(mkGraph).toMatch(/chart\.setOption\(buildOption\(readGraphViewport\(\)\), true\)\s*\n\s*lowerLinkLayer\(chart\)/)
  })

  it('系列 label 有不透明 backgroundColor（同画布表面 token）与 textBorder', () => {
    expect(mkGraph).toMatch(/backgroundColor:\s*labelSurface\(dark\)/)
    expect(mkGraph).toMatch(/padding:\s*\[2, 4\]/)
    expect(mkGraph).toMatch(/textBorderWidth:\s*3/)
    expect(mkGraph).not.toMatch(/textBorderColor:\s*dark \? '#0d0f12' : '#ffffff'/)
  })
})