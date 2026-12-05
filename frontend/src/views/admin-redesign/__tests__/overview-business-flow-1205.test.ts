/**
 * 总览：双栏工作台（2026-12-05 第八轮，推翻横向 7 列流程图）。
 *
 * 为什么推翻：横向把 7 块硬塞一行，宽屏下必然
 *   - 最右的《仿真与评测》被挤成竖条；
 *   - 《学情与记忆底座》撑成右半全空的巨型绿框；
 *   - 连线只能从卡片正中穿过，压字；
 *   - 底部扁平详情条既留死黑，又与卡片口径打架。
 *
 * 现在是「左 64% 纵向运转架构 + 右 36% 常驻检查器」：
 *   主干自上而下 01 → 通道 → 02 → 通道 → 03；
 *   协同列（仿真 / 底座）与主干逐行对齐，由同一组 grid-row 决定；
 *   所有连线只活在独立行距或列间隙里。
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

describe('双栏工作台 · 主框架', () => {
  it('两栏等高：左 1.8fr / 右 1fr，右区下限 360px', () => {
    const wb = ruleOf('.orch-workbench')
    expect(wb).toContain('display: grid')
    expect(wb).toMatch(/grid-template-columns:\s*minmax\(0, 1\.8fr\)\s+minmax\(360px, 1fr\)/)
  })

  it('工作台吃满卡片剩余高度（否则下半屏是死黑）', () => {
    expect(ruleOf('.orch-workbench')).toMatch(/flex:\s*1 1 auto/)
  })

  it('横向流程图的画布壳整体退役', () => {
    for (const dead of ['orch-topo', 'orch-topo__trunk', 'orch-topo__shared', 'orch-topo__sim', 'orch-looprail']) {
      expect(bare, `${dead} 是横向版的遗留`).not.toContain(dead)
    }
  })
})

describe('双栏工作台 · 左区纵向主干', () => {
  it('主干自上而下三步，每步一张卡（不再并排）', () => {
    expect(ruleOf('.orch-row--r1')).toContain('grid-row: 2')
    expect(ruleOf('.orch-row--r2')).toContain('grid-row: 4')
    expect(ruleOf('.orch-row--r3')).toContain('grid-row: 6')
  })

  it('两条移交通道是独立行（连线只住在这里，不与文字同格）', () => {
    expect(ruleOf('.orch-row--c1')).toContain('grid-row: 3')
    expect(ruleOf('.orch-row--c2')).toContain('grid-row: 5')
    expect(bare).toContain('class="orch-channel__rail"')
    // rail 必须是 flex 子项（独占一列），不能是绝对定位压字
    const rail = ruleOf('.orch-channel__rail')
    expect(rail, 'arrow rail 又变成绝对定位了').not.toContain('position: absolute')
    expect(rail).toMatch(/flex:\s*0 0/)
  })

  it('通道行写清业务交付物 + 移交字段（口径限定词「移交」不可省）', () => {
    expect(bare).toContain('移交 · {{ EDGE_COPY[`${trunkStageIds[0]}-${trunkStageIds[1]}`] }}')
    expect(bare).toContain('移交 · {{ EDGE_COPY[`${trunkStageIds[1]}-${trunkStageIds[2]}`] }}')
    expect(bare).toContain('return `移交 ${fams.slice(0, 3)')
  })

  it('卡片铺开真实零件名，不再只写抽象计数', () => {
    expect(bare).toContain('class="orch-node__part mono"')
    expect(bare).toContain('stagePartFull(')
    // 主干列宽裕：零件不截到 3 个（只有协同列才 slice）
    expect(bare).toContain('stageParts(trunkStageIds[0])')
  })

  it('每张卡都有一句白话职责', () => {
    expect(bare).toContain('class="orch-node__duty"')
    expect(bare).toContain('把模糊想法聊透，敲定学习范围与交付目标')
    expect(bare).toContain('沉淀掌握度、错因与复习排期，反向校准路径与课堂')
  })
})

describe('双栏工作台 · 协同列与主干逐行对齐', () => {
  it('协同块用同一组 grid-row，不是各自往下堆', () => {
    // 仿真与 01 同行（第 2 行）
    expect(bare).toContain('class="orch-row__side"')
    expect(ruleOf('.orch-row > .orch-row__side')).toContain('grid-column: 3')
    // 底座跨 02 行到 03 行
    expect(ruleOf('.orch-row--base')).toContain('grid-row: 4 / span 3')
    expect(ruleOf('.orch-row--base')).toContain('grid-column: 3')
  })

  it('卡片按内容高度，不为了等高把自己撑出空底', () => {
    expect(ruleOf('.orch-row > .orch-node')).toContain('align-self: start')
  })

  it('齿轮列独占箭头住所，线与字物理隔离', () => {
    expect(bare).toContain('class="orch-gear')
    const gear = ruleOf('.orch-gear')
    expect(gear).toContain('position: relative')
    // 齿轮列宽 88px：64px 实测线太短、箭头看不见
    expect(ruleOf('.orch-arch__grid')).toContain('88px')
  })

  it('三条协同箭头各自写清方向与语义', () => {
    expect(bare).toContain('虚拟驱动 · 评测')
    expect(bare).toContain('反哺调路')
    expect(bare).toContain('表现 / 预测')
  })
})

describe('双栏工作台 · 右区常驻检查器', () => {
  it('默认选中首个阶段，两种选中态共用同一块位置', () => {
    expect(bare).toContain("const summaryStageId = ref('goal')")
    expect(bare).toContain("const inspectorKind = ref<'stage' | 'channel'>('stage')")
    expect(bare).toContain('isStageSelected')
    expect(bare).toContain('isChannelSelected')
  })

  it('选中阶段：标题 / 职责 / 三格 KPI / 三层机制 / 收支', () => {
    for (const part of [
      'orch-inspect__title',
      'orch-inspect__duty',
      'orch-inspect__kpis',
      '近 7 天调用',
      '成功率',
      '降级 / 异常',
      '本阶段三层机制',
      '输入与对外移交',
    ]) {
      expect(bare, `缺 ${part}`).toContain(part)
    }
  })

  it('选中通道：源→目标 / 移交总数 / 按族清单', () => {
    expect(bare).toContain('inspectedChannel.fromName')
    expect(bare).toContain('移交字段总数')
    expect(bare).toContain('按数据族分组')
  })

  it('内容不足时余量分给段间距，不堆在底部当「没加载完」', () => {
    expect(ruleOf('.orch-inspect')).toContain('justify-content: space-between')
  })
})

describe('双栏工作台 · 口径唯一真源', () => {
  it('卡片脉搏与检查器 KPI 同源（同一个 pulseOf）', () => {
    // 卡片右上角
    expect(bare).toMatch(/pulseOf\(trunkStageIds\[0\]\)\.calls/)
    // 检查器三格
    expect(bare).toContain('pulseOf(summaryStageId).calls')
    expect(bare).toContain('stageSuccessRate(summaryStageId)')
    // 成功率也读同一对象
    expect(bare).toContain('const p = pulseOf(stageId)')
  })

  it('移交计数三处同源：通道行 / 检查器总数 / 按族清单', () => {
    expect(bare).toContain('function handoffFamilies')
    expect(bare).toContain('function handoffTotal')
    expect(bare).toContain('function channelSummary')
    // 三处都从 handoffFamilies 取
    expect(bare).toContain('return handoffFamilies(fromId, toId).reduce')
    expect(bare).toMatch(/families:\s*handoffFamilies\(fromId, toId\)/)
  })

  it('「本阶段全部产出」与「跨阶段移交」写成两个词，并给出说明', () => {
    // 这是用户在走查里抓到的 32+6+1 vs 23+5+1：不是算错，是口径不同却没说明
    expect(bare).toContain('stageCaliberNote')
    expect(bare).toContain('本阶段共产出 ${produced} 个字段')
    expect(bare).toContain('个跨阶段移交下游')
    expect(bare).toContain('orch-inspect__caliber')
  })

  it('脉搏数据源仍是 agent_call_logs 时间窗，不是进程内计数', () => {
    expect(bare).toContain('getStagePulse')
    expect(bare).toContain('stagePulseDays')
  })
})

describe('双栏工作台 · Quiet UI 与动效', () => {
  it('卡片 1px 中性边 + 顶部 2px 语义色条，悬停不碰顶条', () => {
    const node = ruleOf('.orch-node')
    expect(node).toContain('border: 1px solid var(--mk-line)')
    expect(node).toContain('border-top: 2px solid var(--mk-role-line, transparent)')
    expect(node).toMatch(/background:\s*var\(--mk-surface\)/)
    // 悬停只改三个中性边
    expect(bare).toContain('border-left-color: var(--mk-blue)')
    expect(bare, '又用 border-color 四边简写把顶条刷蓝了').not.toMatch(/\.orch-node:hover[^{]*\{\s*border-color:/)
  })

  it('三色语义：主干冷蓝 / 底座青绿 / 旁路浅紫', () => {
    expect(bare).toContain('--mk-role-line: var(--mk-role-trunk)')
    expect(bare).toContain('--mk-role-line: var(--mk-role-base)')
    expect(bare).toContain('--mk-role-line: var(--mk-role-bypass)')
  })

  it('流光动效 + prefers-reduced-motion 兜底', () => {
    expect(bare).toContain('stroke-dashoffset')
    expect(bare).toContain('orch-flow-down')
    expect(bare).toContain('orch-flow-left')
    expect(bare).toContain('orch-flow-right')
    expect(bare).toContain('prefers-reduced-motion')
  })

  it('悬停聚光灯：非直连对象降到 30%', () => {
    // 多选择器逗号分隔，ruleOf 只认行首单选择器，这里直接比对整段
    expect(bare).toMatch(/\.orch-workbench\.is-focus \.orch-node:not\(\.is-hot\),[\s\S]{0,120}opacity: 0\.3;/)
  })

  it('窄档单列，右区收到下方', () => {
    expect(bare).toMatch(/@media \(max-width: 1240px\)/)
    expect(bare).toContain('.orch-workbench { grid-template-columns: minmax(0, 1fr); }')
  })
})
