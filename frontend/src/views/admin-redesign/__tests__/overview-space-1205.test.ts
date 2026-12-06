/**
 * 总览画布的空间基线（2026-12-05 第三次重构后）。
 *
 * 前两代壳踩过的坑逐条钉在这里防回潮：
 *   ① `justify-content: center` → 把底部余量搬到页签下方，顶部裂出 160px；
 *   ② 行间 `space-between` → 三行各裂 160px，成三块孤岛；
 *   ③ 走廊 `1fr` → 走廊变成 375px 空带，箭头悬在空处；
 *   ④ 卡片 `flex: 1` 填满 → 图被拉散，卡片内部全是缝；
 *   ⑤ 绝对定位连线压字 → 节点一动线就穿出卡片。
 * 现方案承认「图比视口小」是正常的：图有上下限、画布自己滚，余量留在页尾；
 * 连线由 SVG 按几何量出，住在卡片下层。
 */
import { describe, expect, it } from 'vitest'
import OrchestratorSource from '../Orchestrator.vue?raw'

const bare = OrchestratorSource
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')

function rulesOf(selector: string): string[] {
  const out: string[] = []
  const re = new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{`, 'g')
  let at: RegExpExecArray | null
  while ((at = re.exec(bare))) {
    const start = at.index + (at[1] ? 1 : 0)
    let depth = 0
    for (let i = bare.indexOf('{', start); i < bare.length; i += 1) {
      if (bare[i] === '{') depth += 1
      if (bare[i] === '}') {
        depth -= 1
        if (depth === 0) { out.push(bare.slice(start, i + 1)); break }
      }
    }
  }
  expect(out.length, `没找到规则 ${selector}`).toBeGreaterThan(0)
  return out
}
const ruleOf = (selector: string) => rulesOf(selector).join('\n')

describe('空间利用 · 不再在旧壳上打补丁', () => {
  it('旧横向流程图与双栏工作台的容器整体退役', () => {
    for (const dead of [
      '.orch-topo {', '.orch-topo__trunk', '.orch-topo__shared', '.orch-topo__sim',
      'orch-looprail', 'orch-arch__grid', '.orch-workbench', '.orch-row--r1',
      '.orch-row--c1', '.orch-inspect {',
    ]) {
      expect(bare, `${dead} 是旧壳的遗留`).not.toContain(dead)
    }
  })

  it('总览页自己滚，卡片按内容高度，不做垂直居中', () => {
    expect(ruleOf('.orch-overview')).toContain('overflow-y: auto')
    expect(ruleOf('.orch-overview')).toContain('justify-content: flex-start')
    expect(ruleOf('.orch-overview')).not.toContain('justify-content: center')
    expect(ruleOf('.orch-odg-page')).toContain('display: flex')
    expect(ruleOf('.orch-odg-page')).toContain('flex: 1 1 auto')
  })
})

describe('空间利用 · 画布有上下限，不拉图填空', () => {
  it('画布宽高跟随容器，超宽滚动而不是把卡片挤扁', () => {
    const canvas = ruleOf('.orch-canvas')
    expect(canvas).toContain('flex: 1 1 auto')
    expect(canvas).toContain('overflow: auto')
    expect(canvas).toContain('padding: 28px 32px')
  })

  it('图画落在 1080–1380px 之间并居中，宽屏不死黑、窄屏不硬挤', () => {
    const diagram = ruleOf('.orch-diagram')
    expect(diagram).toContain('width: 100%')
    expect(diagram).toContain('max-width: 1380px')
    expect(diagram).toContain('min-width: 1080px')
    expect(diagram).toContain('margin: auto')
  })

  it('支撑区按 1.45fr / 1fr 并排，不靠固定 px 把两块拆散', () => {
    expect(ruleOf('.orch-tier--support')).toContain('grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr)')
  })
})

describe('空间利用 · 零挤压零空框', () => {
  it('主干卡吃剩余宽度但有上下限，零件名不被挤成竖条', () => {
    const trunk = ruleOf('.orch-node--trunk')
    expect(trunk).toContain('flex: 1 1 280px')
    expect(trunk).toContain('min-width: 248px')
    expect(trunk).toContain('max-width: 320px')
  })

  it('走廊有上下限（180/164/224），箭头有住所，不会膨胀成空带', () => {
    const corridor = ruleOf('.orch-corridor')
    expect(corridor).toContain('flex: 1 1 180px')
    expect(corridor).toContain('min-width: 164px')
    expect(corridor).toContain('max-width: 224px')
    expect(ruleOf('.orch-corridor--start')).toContain('flex: 0 0 54px')
    expect(ruleOf('.orch-corridor--start')).toContain('max-width: 54px')
  })

  it('节点不为了等高把自己撑出空底', () => {
    expect(ruleOf('.orch-node')).toContain('flex-direction: column')
    // 底栏用 margin-top: auto 贴住内容底部，而不是节点整体拉高
    expect(ruleOf('.orch-node__foot')).toContain('margin-top: auto')
  })
})

describe('空间利用 · 连线绝不穿字', () => {
  it('连线层绝对定位但只做背景，不吃指针、不盖卡片', () => {
    const svg = ruleOf('.orch-svg')
    expect(svg).toContain('position: absolute')
    expect(svg).toContain('pointer-events: none')
    expect(svg).toContain('z-index: 1')
    expect(ruleOf('.orch-node')).toContain('z-index: 2')
  })

  it('线与字物理隔离：走廊胶囊独占一层，压在连线之上', () => {
    expect(ruleOf('.orch-corridor')).toContain('justify-content: center')
    expect(ruleOf('.orch-corridor')).toContain('z-index: 3')
    expect(ruleOf('.orch-edge-pill')).toContain('align-items: center')
    // 不再有绝对定位的箭头列
    expect(bare).not.toContain('class="orch-channel__rail"')
    expect(bare).not.toContain('class="orch-gear')
  })
})
