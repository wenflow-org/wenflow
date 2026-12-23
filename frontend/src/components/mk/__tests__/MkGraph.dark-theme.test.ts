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
import { BAND_COLOR_TOKENS, GRAPH_DIM_OPACITY, bandColorOf, lowerLinkLayer, overlayPanShift, resolveHoverIdForRender } from '../graphRuntime'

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
    // 2026-12-20 夜：亮色下 --mk-line (#e6ebf4) 与白底几乎同色，未评估节点全体隐身。
    // 待学习改读 --mk-faint（亮 #5f6f8c / 暗 #9aa8bc），图例圆点同步。
    expect(BAND_COLOR_TOKENS.unknown.token).toBe('--mk-faint')
    expect(explorer).toMatch(/\.mk-ge__stat--ok i \{ background: var\(--mk-green\); \}/)
    expect(explorer).toMatch(/\.mk-ge__stat--mid i \{ background: var\(--mk-amber\); \}/)
    expect(explorer).toMatch(/\.mk-ge__stat--weak i \{ background: var\(--mk-red\); \}/)
    expect(explorer).toMatch(/\.mk-ge__stat--none i \{ background: var\(--mk-faint\); \}/)
  })

  it('暗色 token 解析：已掌握 #4ade80 / 进行中 #fbbf24 / 记忆偏弱 #f87171 / 待学习 #9aa8bc', () => {
    // 与 frontend/src/styles/main/part-02.css 的 [data-theme='dark'] 值一致；同时验证 token 优先于 fallback
    const darkTokens: Record<string, string> = { '--mk-green': '#4ade80', '--mk-amber': '#fbbf24', '--mk-red': '#f87171', '--mk-faint': '#9aa8bc' }
    const read = (dark: boolean) => (token: string) => dark ? (darkTokens[token] ?? '') : ''
    expect(bandColorOf('stable', true, read(true))).toBe('#4ade80')
    expect(bandColorOf('learning', true, read(true))).toBe('#fbbf24')
    expect(bandColorOf('fragile', true, read(true))).toBe('#f87171')
    expect(bandColorOf('unknown', true, read(true))).toBe('#9aa8bc')
    // 亮色主题（tokens 取不到时回退到 light 字面量，与 part-01.css 一致）
    expect(bandColorOf('stable', false, read(false))).toBe('#15803d')
    expect(bandColorOf('learning', false, read(false))).toBe('#b45309')
    expect(bandColorOf('fragile', false, read(false))).toBe('#c81e1e')
    expect(bandColorOf('unknown', false, read(false))).toBe('#5f6f8c')
  })

  it('亮色下待学习不能用近白线色（旧 #e6ebf4 在 #f8f9fb 画布上看不见），需与底色有可见对比', () => {
    const hex = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16))
    const lum = (s: string) => {
      const [r, g, b] = hex(s).map((v) => { const n = v / 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4 })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const contrast = (a: string, b: string) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
    // 白底画布上的未评估节点至少 3:1；旧色 #e6ebf4 只有约 1.2:1，整片节点“隐身”
    expect(contrast('#5f6f8c', '#ffffff')).toBeGreaterThanOrEqual(3)
    expect(contrast('#e6ebf4', '#ffffff')).toBeLessThan(1.5)
    expect(contrast('#9aa8bc', '#161b22')).toBeGreaterThanOrEqual(3)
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

  it('主题切换先抄 viewport 再 dispose 重建 → setOption 恢复旧视角（否则 force 图 zoom=1 溢出）', () => {
    /* 2026-12-21 r4 现场：全部路径 93 节点 force 图 zoom=0.391，暗→亮后旧顺序 dispose 再
       readGraphViewport()→null → buildOption zoom=1 → bbox -231..796、仅 57/93 在画内。 */
    expect(mkGraph).toMatch(/const viewBeforeDispose = readGraphViewport\(\)/)
    expect(mkGraph).toMatch(/const themeChanged = Boolean\(chart\) && chartTheme !== resolvedTheme\.value/)
    expect(mkGraph).toMatch(/if \(chart && chartTheme !== resolvedTheme\.value\) \{\s*chart\.dispose\(\)/)
    expect(mkGraph).toMatch(/chart\.setOption\(buildOption\(themeChanged \? viewBeforeDispose : readGraphViewport\(\)\), true\)\s*\n\s*lowerLinkLayer\(chart\)/)
    // 抄视角必须发生在 dispose 之前
    expect(mkGraph.indexOf('const viewBeforeDispose = readGraphViewport()'))
      .toBeLessThan(mkGraph.indexOf('chart.dispose()'))
    // resolvedTheme 进 watch，主题切换才会重跑 render
    expect(mkGraph).toMatch(/props\.edges, resolvedTheme\.value, props\.hideIsolated/)
  })

  it('选中聚焦压暗按主题分档：亮色 0.75/0.88 仍可见，旧 0.42/0.55 在白底近乎隐身', () => {
    expect(GRAPH_DIM_OPACITY.dark).toEqual({ nodeSelect: 0.42, nodeHighlight: 0.48, nodeHover: 0.18, edgeSelect: 0.55, edgeHoverOther: 0.12 })
    expect(GRAPH_DIM_OPACITY.light.nodeSelect).toBeGreaterThanOrEqual(0.75)
    expect(GRAPH_DIM_OPACITY.light.edgeSelect).toBeGreaterThanOrEqual(0.85)
    const hex = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16))
    const lum = (c: number[]) => {
      const a = c.map((v) => { const n = v / 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4 })
      return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]
    }
    const contrast = (a: number[], b: number[]) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
    const over = (fg: string, alpha: number, bg = '#ffffff') => hex(fg).map((v, i) => v * alpha + hex(bg)[i] * (1 - alpha))
    // 四档节点色 × 亮色选中 dim 0.75：与白底至少 3:1（旧 0.42 的待学习仅 1.77:1）
    for (const color of ['#5f6f8c', '#c81e1e', '#b45309', '#15803d']) {
      expect(contrast(over(color, GRAPH_DIM_OPACITY.light.nodeSelect), hex('#ffffff'))).toBeGreaterThanOrEqual(3)
      expect(contrast(over(color, 0.42), hex('#ffffff'))).toBeLessThan(2.2)
    }
    // 亮色无关边 dim 0.88 + 加深后的 light 边色：不再像旧 #b9bec7×0.55（1.39:1）那样隐身
    expect(contrast(over('#788496', GRAPH_DIM_OPACITY.light.edgeSelect), hex('#ffffff'))).toBeGreaterThanOrEqual(2.8)
    expect(contrast(over('#b9bec7', 0.55), hex('#ffffff'))).toBeLessThan(1.5)
    // 亮色 edge 色从 relationStyleOf 改深；暗色不变
    expect(mkGraph).toContain("if (relation === 'part_of') return { color: dark ? '#7c828c' : '#788496'")
    expect(mkGraph).toContain("if (relation === 'prerequisite') return { color: dark ? '#8ea6c8' : '#6b7a90'")
  })

  it('overlay 侧栏：画布保持全宽，仅当选中节点会被盖住时左移取景盒（不改缩放）', () => {
    // 未开侧栏 / 未选中 / 选中节点在安全区内 → 不平移
    expect(overlayPanShift({ selectedPx: 991, canvasWidth: 1103, overlayRight: 0 })).toBe(0)
    expect(overlayPanShift({ selectedPx: 633, canvasWidth: 1103, overlayRight: 300 })).toBe(0)
    // 机翼最右节点 x=991（canvas 1103、overlay 300、留 24 安全边）：需左移 212 才进可见区
    expect(overlayPanShift({ selectedPx: 991, canvasWidth: 1103, overlayRight: 300 })).toBe(212)
    // 上限 = overlay 宽（不会为单个节点把图移出左边界）
    expect(overlayPanShift({ selectedPx: 2000, canvasWidth: 1103, overlayRight: 300 })).toBe(300)
  })

  it('暗色 labelSurface 的兜底色 = 暗色 token #161b22（与卡片 --surface 同值），不写旧 #2a2c30', () => {
    const labelFn = /function labelSurface\(dark: boolean\): string \{[\s\S]*?\n\}/.exec(mkGraph)?.[0] ?? ''
    expect(labelFn).toContain("return dark ? '#161b22' : '#ffffff'")
    expect(labelFn).not.toMatch(/#2a2c30/)
  })
})

describe('主题重建/数据换新后的悬停态：不能把新图留在 hover 压暗档（2026-12-21 r5）', () => {
  /* 现场复现（a123 机翼路径，键盘切主题不移动鼠标）：hover 节点 cpt_… 后 light→dark，
     old chart dispose 导致 mouseout 永不触发；新图 hoveredId 仍在 → 节点 0.18 / 边 0.12，
     只剩标签与高亮邻域；切回亮色仍是 0.35/0.3，移动鼠标/等待都不恢复，切走页面才清。 */
  it('主题切换必清悬停；同主题重建且节点仍在才保留；轮询换掉节点 id 也清', () => {
    expect(resolveHoverIdForRender('cpt_a', true, ['cpt_a', 'cpt_b'])).toBeNull()
    expect(resolveHoverIdForRender('cpt_a', false, ['cpt_a', 'cpt_b'])).toBe('cpt_a')
    expect(resolveHoverIdForRender('cpt_old', false, ['cpt_new', 'cpt_b'])).toBeNull()
    expect(resolveHoverIdForRender(null, false, ['cpt_a'])).toBeNull()
  })

  it('MkGraph.render 在 dispose 重建前收敛 hoveredId，且移到空白画布时兜底清悬停', () => {
    expect(mkGraph).toMatch(/syncHoverBeforeRender\(hoveredIdRef, themeChanged, visibleNodes\.value\.map\(\(n\) => n\.id\)\)/)
    // 必须在本次 dispose 之前清掉，否则 buildOption 仍把旧 hover 带进暗色 hover 档
    expect(mkGraph.indexOf('syncHoverBeforeRender(hoveredIdRef, themeChanged')).toBeLessThan(mkGraph.indexOf('chart.dispose()'))
    // zrender mousemove 的空白命中分支：即使旧 mouseout 没来也要退出悬停
    expect(mkGraph).toMatch(/dismissHoverIfAny\(hoveredIdRef, render\)/)
    // 指针离开画布（去点主题菜单）也有 globalout 兜底
    expect(mkGraph).toMatch(/zrender\.on\('globalout', \(\) => dismissHoverIfAny\(hoveredIdRef, render\)\)/)
  })
})
