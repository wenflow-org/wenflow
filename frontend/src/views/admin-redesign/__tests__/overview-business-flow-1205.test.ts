/**
 * 总览：业务闭环画布（2026-12-05 第三次重构后的现状基线）。
 *
 * 这一版推翻了两代旧壳：
 *   - 横向 7 列流程图：宽屏下最右侧被挤成竖条，连线从卡片正中穿过压字；
 *   - 左 1.8fr 纵向主干 + 右 1fr 常驻检查器：右栏在内容不足时整块空着，
 *     检查器还占掉 36% 宽度。
 * 现在是「一张画布 + 量出来的 SVG 连线 + 按需检视抽屉」：
 *   - 核心学习主干（学习者入口 → 01 → 02 → 03）在上；
 *   - 学情与记忆底座、仿真与评测并排在下，虚线/实线各自交代方向；
 *   - 点卡片开阶段抽屉，点移交胶囊开数据包抽屉，双击进阶段工作台。
 *
 * 本文件锁结构、交互与语义色；空间利用的基线在 overview-space-1205.test.ts。
 */
import { describe, expect, it } from 'vitest'
import OrchestratorSource from '../Orchestrator.vue?raw'

/** 剥注释：本仓注释会复述旧值，不剥会误命中 */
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

describe('业务闭环画布 · 结构', () => {
  it('三个业务区：核心主干在上，底座与旁路并排在下', () => {
    expect(bare).toContain('class="orch-zone orch-zone--core"')
    expect(bare).toContain('class="orch-tier orch-tier--trunk"')
    expect(bare).toContain('class="orch-tier orch-tier--support"')
    expect(bare).toContain('核心学习主干 · 01 → 02 → 03')
    expect(bare).toContain('共享底座')
    expect(bare).toContain('外围旁路')
    expect(bare).toContain('学情与记忆底座')
    expect(bare).toContain('仿真与评测')
  })

  it('主干从学习者入口出发，三步之间各有一条走廊（走廊里是可点击移交胶囊）', () => {
    expect(bare).toContain('class="orch-node orch-node--start"')
    expect(bare).toContain('v-for="(id, idx) in trunkStageIds"')
    expect(bare).toContain('class="orch-node orch-node--trunk"')
    expect(bare).toContain('class="orch-corridor orch-corridor--start"')
    expect(bare).toContain('class="orch-corridor"')
    expect(bare).toContain('class="orch-edge-pill"')
    expect(bare).toContain('EDGE_COPY[`${id}-${trunkStageIds[idx + 1]}`]')
  })

  it('卡片先讲业务（中文职责），技术身份退成旁注', () => {
    expect(bare).toContain('{{ TRUNK_COPY[id].title }}')
    expect(bare).toContain('{{ TRUNK_COPY[id].duty }}')
    expect(bare).toContain('class="orch-node__id mono"')
    expect(bare).toContain('{{ id }}-agent')
    // 零件名来自名册，短名上屏、全名放 title
    expect(bare).toContain('v-for="p in stageParts(id)"')
    expect(bare).toContain('stagePartFull(id, p)')
    // 2026-12-06：卡片不再截到 3 个零件（+N 折叠退役），整份名册直接铺开
    expect(bare).not.toContain('stageMoreOf')
    expect(bare).toContain('沉淀掌握度、错因与复习排期，反向校准路径规划与课堂引导')
  })

  it('每张卡带近 N 天调用读数；有失败时才亮红点', () => {
    expect(bare).toContain('stagePulseDays')
    expect(bare).toContain('pulseOf(id).calls')
    expect(bare).toContain('pulseOf(id).failed > 0')
    expect(bare).toContain('class="orch-node__pulse"')
    expect(bare).toContain('class="orch-node__dot"')
  })
})

describe('业务闭环画布 · 连线是量出来的，不靠 CSS 拼', () => {
  it('SVG 连线按节点实际几何计算，节点移动后线跟着走', () => {
    expect(bare).toContain('ref="diagramRef"')
    expect(bare).toContain('v-for="e in flowEdges"')
    expect(bare).toContain(':d="e.d"')
    expect(bare).toContain('orch-arrow-hot')
    expect(bare).toContain('`orch-arrow-${e.kind}`')
    expect(bare).toContain('function computeFlowEdges()')
    expect(bare).toContain('getBoundingClientRect()')
    expect(bare).toContain('ResizeObserver')
  })

  it('连线层在卡片下方且不吃指针，数据包微标签单独一层', () => {
    const svg = ruleOf('.orch-svg')
    expect(svg).toContain('pointer-events: none')
    expect(svg).toContain('z-index: 1')
    expect(ruleOf('.orch-node')).toContain('z-index: 2')
    expect(bare).toContain('v-for="e in labeledEdges"')
    expect(bare).toContain('class="orch-edge-tag"')
    // 走廊里的胶囊要能被点到，压在连线层之上
    expect(ruleOf('.orch-corridor')).toContain('z-index: 3')
  })

  it('四种连线语义各有样式：入口灰、主干实线、底座虚线、旁路点线', () => {
    expect(bare).toContain('.orch-edge--start { stroke: var(--mk-muted); }')
    expect(bare).toContain('.orch-edge--trunk { stroke: var(--mk-role-trunk); stroke-width: 2; }')
    expect(bare).toContain('.orch-edge--base { stroke: var(--mk-role-base); stroke-dasharray: 5 4; }')
    expect(bare).toContain('.orch-edge--bypass { stroke: var(--mk-role-bypass); stroke-dasharray: 4 4; }')
    // 卡片顶条与图例使用同一组角色色，不在页面里另造一套蓝绿紫
    expect(bare).toContain('border-top: 2px solid var(--mk-role-trunk)')
    expect(bare).toContain('border-top: 2px solid var(--mk-role-base)')
    expect(bare).toContain('.orch-legend__line--bypass')
  })
})

describe('业务闭环画布 · 交互与聚光灯', () => {
  it('点卡片开阶段抽屉，点胶囊开数据包抽屉，双击才进阶段工作台', () => {
    expect(bare).toContain('@click="inspectStage(id)"')
    expect(bare).toContain('@dblclick="openStageOverview(id)"')
    expect(bare).toContain('@click="inspectPacket(id, trunkStageIds[idx + 1])"')
    expect(bare).toContain('function inspectStage(id: string)')
    expect(bare).toContain('function inspectPacket(fromId: string, toId: string')
    // 检视器是页级浮层抽屉，不再常驻右栏
    expect(bare).toContain('class="orch-inspector-drawer"')
    expect(bare).toContain(':mode="inspectorMode"')
    expect(bare).toContain(':stage="inspectedStage"')
    expect(bare).toContain(':packet="inspectedPacket"')
  })

  it('悬停只点亮直连对象，其余节点与连线降透明', () => {
    expect(bare).toContain("const topoHover = ref('')")
    expect(bare).toContain('is-focus')
    expect(bare).toMatch(/\.orch-diagram\.is-focus \.orch-node:not\(\.is-hot\),[\s\S]{0,120}opacity: 0\.35;/)
    expect(ruleOf('.orch-edge.is-dim')).toContain('opacity: 0.18')
  })

  it('一级页签保留 roving tabindex + 方向键切换', () => {
    expect(bare).toContain('role="tablist"')
    expect(bare).toContain('@keydown="onTopTabKeydown"')
    expect(bare).toContain(':tabindex="pane === \'overview\' ? 0 : -1"')
    expect(bare).toContain('onTabRowKeydown(e, (i) =>')
  })
})

describe('业务闭环画布 · 口径与动效', () => {
  it('阶段数 / 节点数收在卡头 meta，并带三源口径说明', () => {
    expect(bare).toContain('{{ stages.length }} 阶段 · {{ totalSkills }} 个编排节点')
    expect(bare).toContain(':title="skillKpiTitle"')
    expect(bare).toContain('getStagePulse')
  })

  it('图例三色与页面语义一致（主干实线 / 学情闭环 / 仿真注入）', () => {
    expect(bare).toContain('主干移交')
    expect(bare).toContain('学情闭环')
    expect(bare).toContain('仿真注入')
    expect(bare).toContain('.orch-legend__line--trunk')
    expect(bare).toContain('.orch-legend__line--base')
  })

  it('脉冲点动效有 prefers-reduced-motion 兜底', () => {
    expect(bare).toContain('@media (prefers-reduced-motion: reduce)')
    expect(bare).toContain('.orch-node__dot { animation: none; }')
  })
})
