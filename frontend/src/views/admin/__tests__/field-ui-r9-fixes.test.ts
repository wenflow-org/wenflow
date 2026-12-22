/**
 * 2026-12-21 field-ui 批次回归（用户原话 → 根因 → 守卫）：
 *   A. 字段流转画布「数据族 N ☒」「03 课堂教学 7+ 个 ☒」：U+2304 / U+25B8 / U+25BE /
 *      U+21E2 / U+21E3 / U+27F2 / U+21B3 / U+21B2 这些装饰字形在部分 Windows 字体栈里没有
 *      字形，渲染成缺字方块。画布图标全部改内联 SVG，aux 说明前缀改 → / ← 常用箭头。
 *   B. 01 目标澄清左侧「目标理解 32 移交」vs 右侧出口「33 移交」：出口/入口逐 routing 行
 *      收集，goal-agent 与 skill:goal-conversation 对同一批 5 个 understanding 字段各声明
 *      一次 handoff → 47 行（目标理解 33）而真实字段只有 42（目标理解 28）。现在按 fieldId
 *      去重（出口 42 / 入口 42，目标理解 28）；步骤卡「产出」组头只数真正到达出口的字段，
 *      显示「目标理解 32 移交 28」，与出口卡「目标理解 28 移交」对得上。
 *   C. 系统设置 ?tab=api 的「操作」表头只压在 ⋯ 上：动作列 188px 比最宽动作组（239px）窄，
 *      动作组向左溢出列，右对齐表头只剩末尾的 ⋯。列宽改 256px（4K 递进）+ 表头/动作组同左对齐。
 *   D. Skill 详情依赖胶囊把 learnerProjection 从中间劈开：旧 CSS overflow-wrap:anywhere；
 *      改为只在 : / . 后断行。新建变体输入框 56px：弹窗内撑满字段列并与下拉同高。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import FlowChipGroups from '../FlowChipGroups.vue'
import { buildStageFlow, type FlowChip, type StageDetailLike } from '../dataFlow'
import { readDataFlowGraphSource } from '../../../test-utils/dataFlowGraphSource'

const root = process.cwd()
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')

const routing = (agentId: string, fieldId: string, extra: Record<string, unknown> = {}) => ({
  agentId, fieldId, render: 'visible', handoff: [], internal: false, accumulate: false, ...extra,
})

describe('A · 字段流转画布缺字字形 → SVG / 安全文字', () => {
  const stripComments = (s: string) =>
    s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const risky = /[⌄▸▾⇢⇣⟲↳↲]/gu

  it('连线图聚合源码与 FlowChipGroups 的非注释部分不再含缺字风险字形', () => {
    for (const [name, text] of [
      ['dataFlowGraph（含 DataFlowGraph.vue / dataFlowGraph/*）', readDataFlowGraphSource()],
      ['FlowChipGroups.vue', read('src/views/admin/FlowChipGroups.vue')],
    ] as const) {
      const hits = [...stripComments(text).matchAll(risky)].map((m) => m[0])
      expect(hits, `${name} 仍在模板/字符串/CSS content 里渲染装饰字形`).toEqual([])
    }
  })

  it('数据族展开箭头、分组展开/追踪、出入口图标、循环相位图标都走内联 SVG', () => {
    expect(read('src/views/admin/dataFlowGraph/DfgToolbar.vue')).toMatch(/<svg class="dfg-legend__chev"/)
    expect(read('src/views/admin/FlowChipGroups.vue')).toMatch(/<svg class="dfg-group__chev"/)
    expect(read('src/views/admin/FlowChipGroups.vue')).toMatch(/class="dfg-group__trace"[\s\S]*?<svg/)
    expect(read('src/views/admin/dataFlowGraph/DfgEntryGate.vue')).toMatch(/class="dfg-gate__icon"[^>]*><svg/)
    expect(read('src/views/admin/dataFlowGraph/DfgExitGate.vue')).toMatch(/class="dfg-gate__icon"[^>]*><svg/)
    expect(read('src/views/admin/DataFlowGraph.vue')).toMatch(/class="dfg-lane__loop"[^>]*><svg/)
    // 长程端口徽标用「下游 / 来自」文字，不再用 ↳
    expect(read('src/views/admin/dataFlowGraph/DfgStepCard.vue')).not.toContain("'↳'")
  })

  it('aux 说明前缀与折叠块不再用 CSS content 输出符号字形（R16 起前缀改中文标签）', () => {
    const cards = read('src/views/admin/dataFlowGraph/dfg-cards.css')
    expect(cards).toMatch(/\.dfg-step__auxnote::before\s*\{[\s\S]*?content: '产出：'/)
    expect(cards).toMatch(/\.dfg-step__auxconsume::before\s*\{\s*content: '来源：'/)
    expect(read('src/views/admin/dataFlowGraph/dfg-tail.css')).not.toContain("content: '▸'")
  })
})

describe('B · 目标理解 32/33：入口/出口按字段去重，产出组只数到达出口的字段', () => {
  const goal: StageDetailLike = {
    stage: 'goal',
    agents: [{ agentId: 'goal-agent' }, { agentId: 'skill:goal-conversation' }],
    fields: [
      { fieldId: 'understanding.a' }, { fieldId: 'understanding.b' },
      { fieldId: 'understanding.c' }, { fieldId: 'understanding.internalOnly' },
      { fieldId: 'clarification.x' },
    ],
    routings: [
      // 阶段基座：把 a/b/clarification.x 交给 path
      routing('goal-agent', 'understanding.a', { handoff: ['path'] }),
      routing('goal-agent', 'understanding.b', { handoff: ['path'] }),
      routing('goal-agent', 'clarification.x', { handoff: ['path'] }),
      // 阶段内 skill：对同一批字段再声明一次 handoff → 旧口径会把 a/b/clarification.x 各数两遍
      routing('skill:goal-conversation', 'understanding.a', { handoff: ['goal-agent', 'path'] }),
      routing('skill:goal-conversation', 'understanding.b', { handoff: ['goal-agent', 'path'] }),
      routing('skill:goal-conversation', 'clarification.x', { handoff: ['goal-agent', 'path'] }),
      // 只在 skill 产出、且只交给本阶段基座（不进下游出口）的两个字段
      routing('skill:goal-conversation', 'understanding.c', { handoff: ['goal-agent'] }),
      routing('skill:goal-conversation', 'understanding.internalOnly', { handoff: ['goal-agent'] }),
    ],
  }
  const path: StageDetailLike = {
    stage: 'path', agents: [{ agentId: 'path-agent' }], fields: [], routings: [],
  }
  const names = { goal: '01 目标澄清', path: '02 路径规划' }

  it('出口按 fieldId 去重（不再把 goal-agent + skill 的同一字段数两遍），目标理解 33 → 3', () => {
    const flow = buildStageFlow('goal', goal, { goal, path }, [], names)
    expect(flow.exitTo?.stageId).toBe('path')
    expect(flow.exit.map((c) => c.fieldId).sort()).toEqual(['clarification.x', 'understanding.a', 'understanding.b'])
    expect(new Set(flow.exit.map((c) => c.fieldId)).size).toBe(flow.exit.length)
    expect(flow.exit.filter((c) => c.family === 'understanding')).toHaveLength(2)
  })

  it('下游入口与上游出口同口径（同为去重后的 3 个字段）', () => {
    const goalFlow = buildStageFlow('goal', goal, { goal, path }, [], names)
    const pathFlow = buildStageFlow('path', path, { goal, path }, [], names)
    expect(pathFlow.entry.map((c) => c.fieldId).sort()).toEqual(goalFlow.exit.map((c) => c.fieldId).sort())
    expect(pathFlow.entry).toHaveLength(goalFlow.exit.length)
    expect(pathFlow.entryFrom?.stageId).toBe('goal')
  })

  it('同字段多来源时优先保留直交本阶段 skill 的那条（入口边不丢）', () => {
    const up: StageDetailLike = {
      stage: 'goal',
      agents: [{ agentId: 'goal-agent' }, { agentId: 'skill:goal-conversation' }],
      fields: [{ fieldId: 'understanding.direct' }],
      routings: [
        routing('goal-agent', 'understanding.direct', { handoff: ['path'] }),
        routing('skill:goal-conversation', 'understanding.direct', { handoff: ['path', 'skill:path-planning'] }),
      ],
    }
    const down: StageDetailLike = {
      stage: 'path',
      agents: [{ agentId: 'path-agent' }, { agentId: 'skill:path-planning' }],
      fields: [{ fieldId: 'understanding.direct' }],
      routings: [routing('skill:path-planning', 'understanding.direct')],
    }
    const flow = buildStageFlow('path', down, { goal: up, path: down }, [], names)
    expect(flow.entry).toHaveLength(1)
    expect(flow.entry[0].agentId).toBe('skill:goal-conversation')
    const card = flow.steps.find((s) => s.agentId === 'skill:path-planning')!
    expect(card.inputs.map((c) => c.fieldId)).toContain('understanding.direct')
    expect(flow.edges.some((e) => e.kind === 'entry' && e.toAgent === 'skill:path-planning')).toBe(true)
  })
})

describe('B（展示）· 步骤卡产出组头「移交」只数到达出口的字段', () => {
  const chip = (fieldId: string): FlowChip => ({
    id: `skill:goal-conversation\0${fieldId}`,
    agentId: 'skill:goal-conversation', fieldId, short: fieldId,
    family: 'understanding', hue: '#2f6ae0', description: '', valueType: 'string', role: '',
    render: 'visible', internal: false, accumulate: false, locked: false, lockLevel: '',
    handoffTargets: ['goal-agent'], pathInRawOutput: '', persistKey: '', notes: '', toTags: [],
  })
  const props = {
    chips: [chip('understanding.a'), chip('understanding.b'), chip('understanding.c'), chip('understanding.d')],
    cardKey: 'skill:goal-conversation',
    chipTitle: (c: FlowChip) => c.fieldId,
    focusId: '', relatedIds: new Set<string>(), familyFocus: '', hoverFamily: '',
    hoverChip: '', hoverCard: '', driftFieldIds: new Set<string>(),
  }

  it('产出组：4 个字段中 2 个到达出口 → 显示「移交 2」，与出口卡的数字可对账', () => {
    const w = mount(FlowChipGroups, {
      props: { ...props, role: 'out', downstreamFieldIds: new Set(['understanding.a', 'understanding.b']) },
    })
    const head = w.find('.dfg-group__head')
    expect(head.text().replace(/\s+/g, ' ')).toContain('移交 2')
    expect(head.find('.dfg-group__flag').attributes('title')).toContain('其中 2 个到达本阶段出口')
  })

  it('产出组：没有字段到达出口时不挂「移交」；全部到达时沿用「移交」', () => {
    const none = mount(FlowChipGroups, { props: { ...props, role: 'out', downstreamFieldIds: new Set<string>() } })
    expect(none.find('.dfg-group__flag').exists()).toBe(false)
    const all = mount(FlowChipGroups, {
      props: { ...props, role: 'out', downstreamFieldIds: new Set(['understanding.a', 'understanding.b', 'understanding.c', 'understanding.d']) },
    })
    expect(all.find('.dfg-group__flag').text()).toBe('移交')
  })

  it('入口/输入组（role=entry/in）不传 downstreamFieldIds 时保持原口径；展开箭头是 SVG 且可切换', async () => {
    const w = mount(FlowChipGroups, { props: { ...props, role: 'in' } })
    expect(w.find('.dfg-group__flag').text()).toBe('移交')
    const chev = w.find('.dfg-group__chev')
    expect(chev.element.tagName.toLowerCase()).toBe('svg')
    expect(w.find('.dfg-group__leaves').exists()).toBe(false)
    await w.find('.dfg-group__head').trigger('click')
    expect(w.find('.dfg-group__head').attributes('aria-expanded')).toBe('true')
    expect(w.find('.dfg-group__chev').classes()).toContain('is-open')
    expect(w.find('.dfg-group__leaves').exists()).toBe(true)
    // 追踪最近一次 hover 才显示，但 DOM 里一直是内联 SVG，不是 ⇢ 字形
    expect(w.find('.dfg-group__trace').element.tagName.toLowerCase()).toBe('button')
    expect(w.find('.dfg-group__trace svg').exists()).toBe(true)
  })
})

describe('C · 系统设置 ?tab=api 操作列：表头与动作组同左缘、列宽够装最宽动作组', () => {
  const src = read('src/views/admin/ModelProvidersPanel.vue')

  it('表头与行共用同一条 256px 动作列，4K 档递进放宽', () => {
    // 2026-12-21：为守住已登记文件行数棘轮，共同轨道规则压成单行（语义不变）
    expect(src).toMatch(/\.mpp-models__head,\s*\.mpp-model-row \{\s*grid-template-columns: minmax\(220px, 1\.6fr\) minmax\(140px, 1\.1fr\) minmax\(120px, 0\.8fr\) 256px;/)
    expect(src).toMatch(/@media \(min-width: 2560px\) \{[\s\S]*?0\.8fr\) 280px;/)
    expect(src).toMatch(/@media \(min-width: 3400px\) \{[\s\S]*?0\.8fr\) 350px;/)
  })

  it('操作表头不再右对齐到 ⋯ 上：表头与动作组都从列首开始', () => {
    expect(src).toContain('.mpp-models__head-act { text-align: left; }')
    expect(src).toMatch(/\.mpp-rowacts \{[^}]*justify-self: start;/)
    expect(src).not.toMatch(/\.mpp-models__head-act \{ text-align: right; \}/)
    expect(src).not.toMatch(/\.mpp-rowacts \{[^}]*justify-self: end;/)
  })
})

describe('D · Skill 详情：依赖胶囊不在词中折断；新建变体输入框撑满字段列', () => {
  const eng = read('src/views/admin/skill-design/engineering-tab.vue')
  const ver = read('src/views/admin/skill-design/versions-tab.vue')
  // 2026-12-21：弹窗样式拆到 variant-dialog.css（versions-tab 行数已超棘轮，不再增长）
  const varCss = read('src/views/admin/skill-design/variant-dialog.css')

  it('依赖胶囊只在 : / . 后断行（breakableDep 插零宽空格），不再 overflow-wrap:anywhere', () => {
    expect(eng).toContain('breakableDep(d)')
    expect(eng).toMatch(/function breakableDep[\s\S]*?return dep\.replace\(\/\(\[\.:\]\)\/g, '\$1\\u200b'\)/)
    expect(eng).toMatch(/\.sdp-deps > \.mk-badge \{[^}]*overflow-wrap: break-word;/)
    expect(eng).not.toMatch(/\.sdp-deps > \.mk-badge \{[^}]*overflow-wrap: anywhere;/)
  })

  it('开发者工程元数据折叠头由 content 字形改内联 SVG', () => {
    expect(eng).toMatch(/<svg class="sdp-adv__chev"/)
    expect(eng).not.toContain("content: '▸ '")
    expect(eng).not.toContain("content: '▾ '")
  })

  it('新建变体弹窗输入框 100% 宽（同高 --mk-field-h），源版本下拉 block 撑满', () => {
    expect(varCss).toMatch(/\.sdp-var__dialog \.sdp-var__key,\s*\n\.sdp-var__dialog \.sdp-var__w \{[\s\S]*?width: 100%;[\s\S]*?height: var\(--mk-field-h\);/)
    expect(ver).toContain("import './variant-dialog.css'")
    expect(ver).toMatch(/<MkSelect[\s\S]{0,240}?\bblock\b[\s\S]{0,80}?aria-label="源版本"/)
  })
})
