/**
 * R16 字段流转回归（2026-12-22，HEAD a5ebe5c23；用户原话 → 事实 → 守卫）
 *
 * 真实接口（GET /api/admin/prompts/field-routings/stages/goal，本轮本机 admin 实测）：
 *   - goal 97 条 routing；其中 handoff 指向 path 的 47 行 → 按 fieldId 去重后 42 个字段；
 *   - understanding 共 32 个字段：handoff 指向 path 的 33 行（其中 5 个字段被
 *     goal-agent 与 skill:goal-conversation 各声明一次）→ 去重后 28 个字段。
 *   - 步骤卡产出组：目标理解 32 个字段，其中 28 个到达出口 → 组头「目标理解 32 移交 28」；
 *     右侧出口卡「目标理解 28 移交」/「42 字段」。去重前右侧会显示 33 / 47（R9 已修）。
 *
 * 本文件同时锁两件事：
 *   A. 真实形状 fixture 下的 32/28/42 口径与可见说明（左入口=上游声明，右出口=实际到达）；
 *   B. 字段流转画布不再依赖符号字形（▸/▾/⟲/⇢/⌄/↳ 等；R16 把剩余的 → 前缀改中文标签），
 *      避免部分 Windows 字体栈渲染成 ☒。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import FlowChipGroups from '../FlowChipGroups.vue'
import { buildStageFlow, type FlowChip, type StageDetailLike } from '../dataFlow'
import { dfgScopeNote } from '../dataFlowGraph/helpers'

const root = process.cwd()
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')
const stripComments = (s: string) =>
  s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

const GOAL_AGENT = 'goal-agent'
const GOAL_SKILL = 'skill:goal-conversation'
const NAMES = { goal: '01 目标澄清', path: '02 路径规划' }

/* ===== 真实接口形状的 goal fixture（55 字段 / 97 路由行） ===== */
const understanding = Array.from({ length: 32 }, (_, i) => `understanding.f${String(i + 1).padStart(2, '0')}`)
const pathUnderstanding = understanding.slice(0, 28)
/** 同一批 5 个 understanding 字段被基座 agent 与阶段内 skill 各声明一次（真实数据里的双计来源） */
const dupUnderstanding = pathUnderstanding.slice(0, 5)
const clarification = Array.from({ length: 9 }, (_, i) => `clarification.c${i + 1}`)
const proposal = Array.from({ length: 5 }, (_, i) => `confirmedProposal.p${i + 1}`)
const others = [
  'nextAction', 'proposalAction', 'state.phase', 'goalConversation.round', 'userVisible.reply',
  'state.turn', 'goalConversation.mode', 'proposalAction.kind', 'userVisible.hint',
]

const field = (fieldId: string): StageDetailLike['fields'][number] => ({
  fieldId, family: fieldId.split('.')[0], valueType: 'string', promptRole: 'soft-info',
})
const routing = (
  agentId: string, fieldId: string, handoff: string[],
): StageDetailLike['routings'][number] => ({
  agentId, fieldId, render: 'visible', handoff, internal: false, accumulate: false,
})

const goal: StageDetailLike = {
  stage: 'goal',
  fields: [...understanding, ...clarification, ...proposal, ...others].map(field),
  agents: [{ agentId: GOAL_AGENT }, { agentId: GOAL_SKILL }],
  routings: [
    // 基座 agent：28 个 understanding + 9 个 clarification + 5 个 confirmedProposal 交给 path（42 行）
    ...pathUnderstanding.map((f) => routing(GOAL_AGENT, f, ['path'])),
    ...clarification.map((f) => routing(GOAL_AGENT, f, ['path'])),
    ...proposal.map((f) => routing(GOAL_AGENT, f, ['path'])),
    // 阶段内 skill 产出全部 55 个字段；其中 5 个 understanding 再声明一次 path（与基座重复的 5 行）
    ...understanding.map((f) => routing(GOAL_SKILL, f, dupUnderstanding.includes(f) ? [GOAL_AGENT, 'path'] : [GOAL_AGENT])),
    ...clarification.map((f) => routing(GOAL_SKILL, f, [GOAL_AGENT])),
    ...proposal.map((f) => routing(GOAL_SKILL, f, [GOAL_AGENT])),
    ...others.map((f) => routing(GOAL_SKILL, f, [])),
  ],
}
const path: StageDetailLike = {
  stage: 'path',
  fields: [...pathUnderstanding, ...clarification, ...proposal].map(field),
  agents: [{ agentId: 'path-agent' }],
  routings: [],
}
const defs = [{ agentId: GOAL_SKILL, displayName: '目标对话' }]

describe('A · 真实接口形状 fixture：goal 32 字段 / 28 移交 / 出口 42，不再出现 33', () => {
  it('复现旧口径的原始行数：47 行 path 声明、understanding 33 行（去重前会显示 33）', () => {
    const pathRows = goal.routings.filter((r) => (r.handoff as string[]).includes('path'))
    expect(goal.routings).toHaveLength(97)
    expect(pathRows).toHaveLength(47)
    expect(pathRows.filter((r) => r.fieldId.startsWith('understanding.'))).toHaveLength(33)
  })

  it('出口按 fieldId 去重：42 个字段 / 目标理解 28 个（老口径 47 / 33 不再上屏）', () => {
    const flow = buildStageFlow('goal', goal, { goal, path }, defs, NAMES)
    expect(flow.fieldCount).toBe(55)
    expect(flow.exit.length).toBe(42)
    expect(new Set(flow.exit.map((c) => c.fieldId)).size).toBe(42)
    expect(flow.exit.filter((c) => c.family === 'understanding')).toHaveLength(28)
    expect(flow.exitTo?.stageId).toBe('path')
    expect(flow.exit.some((c) => c.fieldId.startsWith('understanding.') && dupUnderstanding.includes(c.fieldId))).toBe(true)
  })

  it('下游入口与上游出口同口径：path 入口 42 个字段，和 goal 出口逐字段一致', () => {
    const flow = buildStageFlow('goal', goal, { goal, path }, defs, NAMES)
    const pathFlow = buildStageFlow('path', path, { goal, path }, [], NAMES)
    expect(pathFlow.entryFrom?.stageId).toBe('goal')
    expect(pathFlow.entry).toHaveLength(42)
    expect(pathFlow.entry.map((c) => c.fieldId).sort()).toEqual(flow.exit.map((c) => c.fieldId).sort())
  })

  it('步骤卡产出组：32 个字段里 28 个到达出口 → 组头「目标理解 32 移交 28」，与右侧「28 移交」可对账', () => {
    const flow = buildStageFlow('goal', goal, { goal, path }, defs, NAMES)
    const step = flow.steps.find((s) => s.agentId === GOAL_SKILL)!
    expect(step.outputs).toHaveLength(55)
    expect(step.outputs.filter((c) => c.family === 'understanding')).toHaveLength(32)

    const w = mount(FlowChipGroups, {
      props: {
        chips: step.outputs,
        role: 'out',
        cardKey: GOAL_SKILL,
        chipTitle: (c: FlowChip) => c.fieldId,
        focusId: '', relatedIds: new Set<string>(), familyFocus: '', hoverFamily: '',
        hoverChip: '', hoverCard: '', driftFieldIds: new Set<string>(),
        downstreamFieldIds: new Set(flow.exit.map((c) => c.fieldId)),
      },
    })
    const heads = w.findAll('.dfg-group__head')
    const head = heads.find((h) => h.find('.dfg-group__name').text() === '目标理解')!
    expect(head).toBeTruthy()
    expect(head.find('.dfg-group__count').text()).toBe('32')
    expect(head.find('.dfg-group__flag').text()).toBe('移交 28')
    expect(head.find('.dfg-group__flag').attributes('title')).toContain('组内 32 个字段，其中 28 个到达本阶段出口')
    const clar = heads.find((h) => h.find('.dfg-group__name').text() === '澄清契约')!
    expect(clar.find('.dfg-group__flag').text()).toBe('移交')
  })

  it('口径说明可见文案：左入口=上游声明 / 右出口=实际到达 / 产出组「移交 N」=到达出口的字段数', () => {
    const flow = buildStageFlow('goal', goal, { goal, path }, defs, NAMES)
    const note = dfgScopeNote(flow, 0, flow.exit.length)
    expect(note).toContain('左入口 = 上游声明')
    expect(note).toContain('右出口 = 实际到达')
    expect(note).toContain('步骤卡产出组「移交 N」= 组内到达出口的字段数')
    expect(note).toContain('本阶段为链首，无上游入口')
    expect(note).toContain('出口 42 字段')
    const pathFlow = buildStageFlow('path', path, { goal, path }, [], NAMES)
    expect(dfgScopeNote(pathFlow, pathFlow.entry.length, pathFlow.exit.length)).toContain('入口 42 字段')

    const main = read('src/views/admin/DataFlowGraph.vue')
    expect(main).toMatch(/<p v-if="flow" class="dfg-scope" data-testid="dfg-scope-note">\{\{ scopeNote \}\}<\/p>/)
    expect(main).toContain('dfgScopeNote(flow.value, entryVisible.value.length, exitVisible.value.length)')
    expect(read('src/views/admin/dataFlowGraph/dfg-shell.css')).toMatch(/\.dfg-scope \{[\s\S]*?overflow-wrap: anywhere;/)
  })
})

describe('B · 字段流转不再依赖符号字形（☒ 缺字）', () => {
  it('R16 替换后的文件在非注释源码里不再含装饰符号字形', () => {
    const risky = /[⌄▸▾⇢⇣⟲↳↲☒]/gu
    for (const [name, text] of [
      ['DfgStepCard.vue', read('src/views/admin/dataFlowGraph/DfgStepCard.vue')],
      ['FieldLineageBar.vue', read('src/views/admin/FieldLineageBar.vue')],
      ['StageFlowBoard.vue', read('src/views/admin/StageFlowBoard.vue')],
      ['dataFlowGraph（含 DataFlowGraph.vue / dataFlowGraph/*）',
        ['DataFlowGraph.vue', 'DfgToolbar.vue', 'DfgEntryGate.vue', 'DfgExitGate.vue', 'DfgStepCard.vue', 'dfg-cards.css', 'dfg-shell.css', 'dfg-tail.css', 'useDfgModel.ts']
          .map((f) => read(f === 'DataFlowGraph.vue' ? 'src/views/admin/DataFlowGraph.vue' : `src/views/admin/dataFlowGraph/${f}`)).join('\n')],
    ] as const) {
      expect([...stripComments(text).matchAll(risky)].map((m) => m[0]), name).toEqual([])
    }
  })

  it('剩余的 → 说明前缀改中文标签 / CSS 箭头 / 间隔点，不靠字体覆盖', () => {
    const cards = stripComments(read('src/views/admin/dataFlowGraph/dfg-cards.css'))
    expect(cards).toContain("content: '产出：'")
    expect(cards).toContain("content: '来源：'")
    expect(cards).not.toContain("content: '→")
    expect(cards).not.toContain("content: '←")

    const stepCard = stripComments(read('src/views/admin/dataFlowGraph/DfgStepCard.vue'))
    expect(stepCard).toContain('对象去向')
    expect(stepCard).toContain('内部 LLM 调用')
    expect(stepCard).not.toContain('对象 →')
    expect(stepCard).not.toContain('内部 LLM →')
    expect(stepCard).not.toContain('>→ {{ stageZh')

    const model = stripComments(read('src/views/admin/dataFlowGraph/useDfgModel.ts'))
    expect(model).not.toContain("join(' → ')")
    expect(model).toContain("join(' · ')")

    const lineage = stripComments(read('src/views/admin/FieldLineageBar.vue'))
    expect(lineage).not.toContain("content: '→'")
    expect(lineage).toMatch(/\.flb__node \+ \.flb__node::before \{[\s\S]*?content: '';[\s\S]*?border-top: 1\.5px solid/)
  })
})