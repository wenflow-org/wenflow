/**
 * 总览空间利用与双栏工作台基线（2026-12-05 第八轮）。
 *
 * 用户走查原话两轮：
 *   第一轮「你自己看看，空间利用，布局好吗」——实测卡片下方空 335px；
 *   第二轮「横向 7 列是死胡同……推倒改成左 64% 纵向架构 + 右 36% 常驻检查器」。
 *
 * 前六轮我在旧横向壳上打补丁，全部失败，逐条钉在这里防回潮：
 *   ① `justify-content: center` → 把底部余量搬到页签下方，裂出 160px；
 *   ② 行间 `space-between` → 三行各裂 160px，成三块孤岛；
 *   ③ 走廊行 `1fr` → 走廊变 375px 空带，底座悬在底部；
 *   ④ 卡片 `flex: 1` 填满 → 图被拉散，内部全是缝；
 *   ⑤ 底座按内容收窄 → 03 下方那根折线悬在框外，图上读作「只有 02 接了底座」；
 *   ⑥ 底部扁平详情条 → 与卡片口径打架，底边仍是死黑。
 * 正解不是拉伸那张图，而是换成双栏：左区纵向架构 + 右区整高检查器。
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

describe('空间利用 · 不再在旧横向壳上打补丁', () => {
  it('不做垂直居中（居中只是把底部余量搬到页签下方）', () => {
    expect(ruleOf('.orch-overview')).toContain('justify-content: flex-start')
    expect(ruleOf('.orch-overview')).not.toContain('justify-content: center')
  })

  it('横向版的容器与走廊整体退役', () => {
    for (const dead of [
      '.orch-topo {', '.orch-topo__trunk', '.orch-topo__shared', '.orch-topo__sim',
      'orch-looprail', 'orch-summary__grid',
    ]) {
      expect(bare, `${dead} 是旧横向壳的遗留`).not.toContain(dead)
    }
  })

  it('右区整高接住余量：内容是填进去的，不是把图拉高', () => {
    expect(ruleOf('.orch-workbench')).toMatch(/flex:\s*1 1 auto/)
    // 右区与左区同高（align-items: stretch 由 workbench grid 给）
    expect(ruleOf('.orch-workbench')).toContain('align-items: stretch')
    expect(ruleOf('.orch-inspect')).toContain('justify-content: space-between')
  })
})

describe('空间利用 · 零挤压零空框', () => {
  it('主干卡拿到整列宽度，零件名完整铺开（不再被挤成竖条）', () => {
    // 协同列固定 320px，主干吃掉剩余（1920 下实测 663px，横向版只有 289px）
    expect(ruleOf('.orch-arch__grid')).toContain('minmax(0, 320px)')
  })

  it('协同块按内容高度，不为等高撑出空底', () => {
    expect(ruleOf('.orch-row > .orch-row__side > .orch-node')).toContain('align-self: start')
  })

  it('齿轮列 88px：64px 实测箭头太短看不见', () => {
    expect(ruleOf('.orch-arch__grid')).toContain('88px')
  })
})

describe('空间利用 · 连线绝不穿字', () => {
  it('通道箭头是独占 flex 列，不是 absolute 压字', () => {
    const rail = ruleOf('.orch-channel__rail')
    expect(rail, 'arrow rail 又变成绝对定位了').not.toContain('position: absolute')
    expect(rail).toMatch(/flex:\s*0 0 14px/)
  })

  it('齿轮箭头住在自己的第 2 列，左右都不与卡片同格', () => {
    // 卡片与通道共占第 1 列、齿轮第 2 列、协同块第 3 列
    expect(bare).toMatch(/\.orch-row > \.orch-node,\s*\n\.orch-row > \.orch-channel \{ grid-column: 1; \}/)
    expect(bare).toMatch(/\.orch-row > \.orch-gear \{ grid-column: 2; \}/)
    expect(bare).toMatch(/\.orch-row > \.orch-row__side \{ grid-column: 3; \}/)
    // 卡片右缘让出 12px，避免卡片顶着箭头
    expect(rulesOf('.orch-row > .orch-node').join('\n')).toContain('margin-right: 12px')
  })
})

describe('空间利用 · 默认展开首个阶段', () => {
  it('右区一进来就有内容（空着正是被质疑的状态）', () => {
    expect(bare).toContain("const summaryStageId = ref('goal')")
    expect(bare).toContain('watch(stages, (list)')
  })
})
