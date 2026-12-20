/**
 * 暗色知识图谱复核（2026-12-20 r2）：虚线穿字 + 已掌握节点色与图例不一致。
 *
 * 两个根因：
 * 1) 上一版 lowerLinkLayer 把 z2=-1 写在 ECharts 的 lineDraw.group 上；zrender 排序只读
 *    叶子 Displayable 的 z2（Group 无 z2 字段），所以边一直在标签之上（亮/暗都穿字）。
 *    现在 traverse 到 ec-line/path 叶子逐个设 z2=-1 并 refreshImmediately。
 * 2) colorOf 暗色写死 #6f8f86 等灰绿，与 MkGraphExplorer 图例 --mk-green(#4ade80) 等明显
 *    色差。现在节点填色直接读图例同一 CSS token（bandColorOf + readCssToken），主题切换后
 *    随 render 重新取值（不缓存），节点与图例恒同色。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BAND_COLOR_TOKENS, bandColorOf, lowerLinkLayer } from '../graphRuntime'

const here = dirname(fileURLToPath(import.meta.url))
const mkGraph = readFileSync(resolve(here, '../MkGraph.vue'), 'utf8')
const explorer = readFileSync(resolve(here, '../MkGraphExplorer.vue'), 'utf8')

type Leaf = { z2?: number; markRedraw?: () => void }
function fakeChart(leaves: Leaf[], opts: { groupZ2?: number; withTraverse?: boolean; withImmediate?: boolean } = {}) {
  const counts = { mark: 0, refresh: 0, immediate: 0 }
  const group = { z2: opts.groupZ2 ?? 0, traverse: opts.withTraverse === false ? undefined : (cb: (el: Leaf) => void) => leaves.forEach((l) => cb(l)) }
  for (const leaf of leaves) leaf.markRedraw = () => { counts.mark += 1 }
  const zr = { refresh: () => { counts.refresh += 1 }, refreshImmediately: opts.withImmediate === false ? undefined : () => { counts.immediate += 1 } }
  const chart = {
    getModel: () => ({ getSeriesByIndex: (i: number) => (i === 0 ? {} : null) }),
    getViewOfSeriesModel: () => ({ _lineDraw: { group } }),
    getZr: () => zr
  }
  return { chart, group, counts }
}

describe('虚线穿字：lowerLinkLayer 必须改 displayable 叶子的 z2', () => {
  it('traverse 到 ec-line/path 叶子逐个设 z2=-1；Group 的 z2 不动（它不参与排序）', () => {
    const leaves: Leaf[] = [{ z2: 0 }, { z2: 0 }, { z2: 0 }]
    const { chart, group, counts } = fakeChart(leaves)
    lowerLinkLayer(chart)
    expect(leaves.map((l) => l.z2)).toEqual([-1, -1, -1])
    expect(group.z2).toBe(0)
    expect(counts.immediate).toBe(1)
    expect(counts.refresh).toBe(0)
  })

  it('第二次调用幂等：叶子已 -1 不再刷新（不会触发重绘循环）', () => {
    const leaves: Leaf[] = [{ z2: 0 }, { z2: 0 }]
    const { chart, counts } = fakeChart(leaves)
    lowerLinkLayer(chart)
    lowerLinkLayer(chart)
    expect(counts.immediate).toBe(1)
    expect(counts.mark).toBe(2)
  })

  it('没有 refreshImmediately 时回退 refresh；没有 traverse/取不到私有时静默不抛', () => {
    const a = fakeChart([{ z2: 0 }], { withImmediate: false })
    lowerLinkLayer(a.chart)
    expect(a.counts.refresh).toBe(1)
    const b = fakeChart([{ z2: 0 }], { withTraverse: false })
    expect(() => lowerLinkLayer(b.chart)).not.toThrow()
    expect(b.counts.immediate).toBe(0)
    expect(() => lowerLinkLayer({})).not.toThrow()
    expect(() => lowerLinkLayer(null)).not.toThrow()
  })
})

describe('已掌握等四档节点色 = 图例同一 token（暗色/亮色/主题切换）', () => {
  it('四个档位读的正是 MkGraphExplorer 图例圆点的四个 token', () => {
    expect(BAND_COLOR_TOKENS.stable.token).toBe('--mk-green')
    expect(BAND_COLOR_TOKENS.learning.token).toBe('--mk-amber')
    expect(BAND_COLOR_TOKENS.fragile.token).toBe('--mk-red')
    expect(BAND_COLOR_TOKENS.unknown.token).toBe('--mk-line')
    expect(explorer).toMatch(/\.mk-ge__stat--ok i \{ background: var\(--mk-green\); \}/)
    expect(explorer).toMatch(/\.mk-ge__stat--mid i \{ background: var\(--mk-amber\); \}/)
    expect(explorer).toMatch(/\.mk-ge__stat--weak i \{ background: var\(--mk-red\); \}/)
    expect(explorer).toMatch(/\.mk-ge__stat--none i \{ background: var\(--mk-line\); \}/)
  })

  it('暗色 token 解析：已掌握 #4ade80 / 进行中 #fbbf24 / 记忆偏弱 #f87171 / 待学习 #303846', () => {
    // 与 frontend/src/styles/main/part-02.css 的 [data-theme='dark'] 值一致；同时验证 token 优先于 fallback
    const darkTokens: Record<string, string> = { '--mk-green': '#4ade80', '--mk-amber': '#fbbf24', '--mk-red': '#f87171', '--mk-line': '#303846' }
    const read = (dark: boolean) => (token: string) => dark ? (darkTokens[token] ?? '') : ''
    expect(bandColorOf('stable', true, read(true))).toBe('#4ade80')
    expect(bandColorOf('learning', true, read(true))).toBe('#fbbf24')
    expect(bandColorOf('fragile', true, read(true))).toBe('#f87171')
    expect(bandColorOf('unknown', true, read(true))).toBe('#303846')
    // 亮色主题（tokens 取不到时回退到 light 字面量，与 part-01.css 一致）
    expect(bandColorOf('stable', false, read(false))).toBe('#15803d')
    expect(bandColorOf('learning', false, read(false))).toBe('#b45309')
    expect(bandColorOf('fragile', false, read(false))).toBe('#c81e1e')
    expect(bandColorOf('unknown', false, read(false))).toBe('#e6ebf4')
  })

  it('主题切换后重新取 token：同一函数不缓存旧值', () => {
    let current: Record<string, string> = { '--mk-green': '#4ade80' }
    const tokenOf = (t: string) => current[t] ?? ''
    expect(bandColorOf('stable', true, tokenOf)).toBe('#4ade80')
    current = { '--mk-green': '#15803d' }
    expect(bandColorOf('stable', false, tokenOf)).toBe('#15803d')
    current = {}
    expect(bandColorOf('stable', true, tokenOf)).toBe('#4ade80') // fallback 仍是暗色 token 值
  })

  it('MkGraph.colorOf 每次调用都读 <html> 上的 CSS token（不写死灰绿、不缓存）', () => {
    expect(mkGraph).toMatch(/function readCssToken\(name: string\): string/)
    expect(mkGraph).toMatch(/getComputedStyle\(document\.documentElement\)\.getPropertyValue\(name\)/)
    expect(mkGraph).toMatch(/function colorOf\(node: MkGraphNode, dark: boolean\): string \{\s*return bandColorOf\(conceptBandOf\(node\), dark, readCssToken\)/)
    // 旧的写死色值（暗色灰绿 #6f8f86 等）不得回潮（只查 colorOf 函数体，别处注释可复述历史）
    const colorFn = /function colorOf\(node: MkGraphNode, dark: boolean\): string \{[\s\S]*?\n\}/.exec(mkGraph)?.[0] ?? ''
    expect(colorFn.length).toBeGreaterThan(20)
    expect(colorFn).not.toMatch(/6f8f86|4f7d70|c2726a|b4544a|d09a3e|b08020|5b5f66|a8adb7/)
  })

  it('主题切换触发 render → dispose 重建 → setOption 后重新 lowerLinkLayer（层序修正跟着主题走）', () => {
    expect(mkGraph).toMatch(/if \(chart && chartTheme !== resolvedTheme\.value\) \{\s*chart\.dispose\(\)/)
    expect(mkGraph).toMatch(/chart\.setOption\(buildOption\(readGraphViewport\(\)\), true\)\s*\n\s*lowerLinkLayer\(chart\)/)
    // resolvedTheme 进 watch，主题切换才会重跑 render
    expect(mkGraph).toMatch(/props\.edges, resolvedTheme\.value, props\.hideIsolated/)
  })

  it('暗色 labelSurface 的兜底色 = 暗色 token #161b22（与卡片 --surface 同值），不写旧 #2a2c30', () => {
    const labelFn = /function labelSurface\(dark: boolean\): string \{[\s\S]*?\n\}/.exec(mkGraph)?.[0] ?? ''
    expect(labelFn).toContain("return dark ? '#161b22' : '#ffffff'")
    expect(labelFn).not.toMatch(/#2a2c30/)
  })
})