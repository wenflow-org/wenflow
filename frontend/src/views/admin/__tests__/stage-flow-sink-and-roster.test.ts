// @vitest-environment node
/**
 * 链尾阶段的写回边 + 名册差集（2026-12-10 用户走查「学情与记忆」）。
 *
 * 两个都是「数据有、图上看不见」的问题，但成因不同：
 *   ① 学情与记忆是链尾阶段：`profile.yaml` 39 条 routing **一条 handoff 都没声明**，
 *      字段最终「累积到学习者状态」。旧边逻辑只认 `handoff 指向本阶段 agent`，
 *      于是整张图一根线都没有，只剩一排孤卡——出口聚合本身已经声明了去向，应当补写回边。
 *   ② 页签写「7 个」而画布只有 4 个 Skill：三个 aux 后台任务既没有 defStep、
 *      也没有字段路由行，被静默丢掉。差集要如实列出来，且**不能**并进主链。
 */
import { describe, expect, it } from 'vitest'
import { buildStageFlow, missingStageSkills, type StageDetailLike } from '../dataFlow'

const routing = (agentId: string, fieldId: string, extra: Record<string, unknown> = {}) => ({
  agentId,
  fieldId,
  render: 'hidden',
  handoff: [],
  internal: false,
  accumulate: false,
  ...extra,
})

function profileDetail(): StageDetailLike {
  return {
    stage: 'profile',
    agents: [{ agentId: 'profile-agent' }, { agentId: 'skill:profile-learner-model' }],
    fields: [
      { fieldId: 'snapshot', promptRole: 'hidden-inference', valueType: 'object' },
      { fieldId: 'profile', promptRole: 'hidden-inference', valueType: 'object' },
    ],
    routings: [
      // 产出方：没有任何 handoff
      routing('skill:profile-learner-model', 'snapshot'),
      routing('skill:profile-learner-model', 'profile'),
      // 桥接 agent 侧：累积写回状态库
      routing('profile-agent', 'snapshot', { accumulate: true }),
      routing('profile-agent', 'profile', { accumulate: true }),
    ],
  } as never
}

const names = { profile: '学情与记忆' }

describe('链尾阶段：写回边（无 handoff 也要有线）', () => {
  it('没有 exitTo（链尾）时，产出方 → 出口 仍画出写回边', () => {
    const d = profileDetail()
    const flow = buildStageFlow('profile', d, { profile: d }, [], names)
    expect(flow.exitTo).toBeNull()
    expect(flow.exit.map((c) => c.fieldId).sort()).toEqual(['profile', 'snapshot'])
    const exitEdges = flow.edges.filter((e) => e.kind === 'exit')
    expect(exitEdges.map((e) => e.fieldId).sort()).toEqual(['profile', 'snapshot'])
    // 边指向出口槽位，不是某个内部卡
    expect(exitEdges.every((e) => flow.exit.some((c) => c.id === e.to))).toBe(true)
  })

  it('同一字段不会因为两条 routing 重复画两根（id 去重）', () => {
    const d = profileDetail()
    const flow = buildStageFlow('profile', d, { profile: d }, [], names)
    const ids = flow.edges.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('有真实下游交接的阶段不受影响：只按 handoff 画出口边', () => {
    const d = {
      stage: 'path',
      agents: [{ agentId: 'path-agent' }, { agentId: 'skill:path-planning' }],
      fields: [{ fieldId: 'plan', promptRole: 'hidden-inference', valueType: 'object' }],
      routings: [
        routing('skill:path-planning', 'plan', { handoff: ['path-agent'] }),
        routing('path-agent', 'plan', { handoff: ['teaching'] }),
      ],
    } as never
    const flow = buildStageFlow('path', d, { path: d }, [], { path: '02 路径规划' })
    expect(flow.exitTo?.stageId).toBe('teaching')
    expect(flow.edges.filter((e) => e.kind === 'exit')).toHaveLength(1)
  })
})

describe('名册差集：画布上没画的 skill 要列出来', () => {
  const roster = [
    { id: 'skill:profile-learner-model', name: '学习者画像建模' },
    { id: 'skill:profile-state-review', name: '学习状态复盘' },
    { id: 'skill:profile-concept-load', name: '概念负担定档' },
  ]

  it('既没 defStep 也没路由行的 skill 落在差集里（前导 skill: 不影响比对）', () => {
    const d = profileDetail()
    const flow = buildStageFlow('profile', d, { profile: d }, [], names)
    expect(missingStageSkills(roster, flow).map((s) => s.id)).toEqual([
      'skill:profile-state-review',
      'skill:profile-concept-load',
    ])
  })

  it('旁路 skill 也算「画出来了」，不进差集', () => {
    const d = profileDetail()
    const flow = buildStageFlow('profile', d, { profile: d }, [], names)
    // learner-model 在 agents 里、不在 defSteps 里 → sidecar，但确实在画布上
    expect(flow.steps.find((s) => s.agentId === 'skill:profile-learner-model')?.sidecar).toBe(true)
    expect(missingStageSkills(roster, flow).some((s) => s.id === 'skill:profile-learner-model')).toBe(false)
  })

  it('名册为空时静默返回空（不崩）', () => {
    const d = profileDetail()
    const flow = buildStageFlow('profile', d, { profile: d }, [], names)
    expect(missingStageSkills([], flow)).toEqual([])
  })
})

describe('旁路卡的中文名来自 Agent 名册', () => {  it('没有 defStep / resolved 时用名册名，而不是裸 skillId', () => {
    const d = profileDetail()
    const flow = buildStageFlow(
      'profile', d, { profile: d }, [], names,
      undefined,
      { 'skill:profile-learner-model': '学习者画像建模' },
    )
    expect(flow.steps.find((s) => s.agentId === 'skill:profile-learner-model')!.name).toBe('学习者画像建模')
  })

  it('没传名册时退回 skillId（不编造）', () => {
    const d = profileDetail()
    const flow = buildStageFlow('profile', d, { profile: d }, [], names)
    expect(flow.steps.find((s) => s.agentId === 'skill:profile-learner-model')!.name).toBe('profile-learner-model')
  })
})

describe('上游字段直接指向阶段内 skill：入口不再悬空', () => {
  it('entry chip 并入目标卡输入组，并画出带 toAgent 的入口边', () => {
    const profile = profileDetail()
    const teaching = {
      stage: 'teaching',
      agents: [{ agentId: 'teaching-agent' }],
      fields: [{ fieldId: 'knowledgeStateSummary', promptRole: 'hidden-inference', valueType: 'string' }],
      routings: [routing('teaching-agent', 'knowledgeStateSummary', { handoff: ['skill:profile-learning-predict'] })],
    } as never
    const profileWithPredict = {
      ...profile,
      agents: [...profile.agents, { agentId: 'skill:profile-learning-predict' }],
    } as never
    const flow = buildStageFlow(
      'profile', profileWithPredict, { profile: profileWithPredict, teaching }, [], names,
    )
    const card = flow.steps.find((s) => s.agentId === 'skill:profile-learning-predict')!
    expect(card.inputs.map((c) => c.fieldId)).toEqual(['knowledgeStateSummary'])
    const entryEdge = flow.edges.find((e) => e.kind === 'entry')!
    expect(entryEdge.toAgent).toBe('skill:profile-learning-predict')
    expect(entryEdge.fieldId).toBe('knowledgeStateSummary')
  })

  it('没有桥接装配器时，入口字段也不会被塞进闸口（闸口根本不存在）', () => {
    const profile = profileDetail()
    const teaching = {
      stage: 'teaching',
      agents: [{ agentId: 'teaching-agent' }],
      fields: [{ fieldId: 'knowledgeStateSummary', promptRole: 'hidden-inference', valueType: 'string' }],
      routings: [routing('teaching-agent', 'knowledgeStateSummary', { handoff: ['profile'] })],
    } as never
    const flow = buildStageFlow('profile', profile, { profile, teaching }, [], names)
    expect(flow.entry).toHaveLength(1)
    // 交给阶段本身、阶段内没人认领 → 不造假边
    expect(flow.edges.filter((e) => e.kind === 'entry')).toHaveLength(0)
  })
})

describe('编排层汇总：没有 agent 路由行的阶段（仿真）', () => {
  it('全部 handoff 指向本阶段 agent、且没有桥接行 → 出口取「回传编排层」，并按字段去重', () => {
    const d = {
      stage: 'simulation',
      agents: [{ agentId: 'simulation-agent' }, { agentId: 'SvcA' }, { agentId: 'SvcB' }],
      fields: [
        { fieldId: 'epistemicGrounding' },
        { fieldId: 'reply' },
      ],
      routings: [
        routing('SvcA', 'epistemicGrounding', { handoff: ['simulation-agent', 'SvcB'] }),
        routing('SvcA', 'reply', { handoff: ['simulation-agent'] }),
        routing('SvcB', 'reply', { handoff: ['simulation-agent'] }),
      ],
    } as never
    const flow = buildStageFlow('simulation', d, { simulation: d }, [], { simulation: '仿真与评测' })
    expect(flow.exitKind).toBe('orchestrator')
    // reply 被两个 skill 回传，出口只留一条（按字段去重）
    expect(flow.exit.map((c) => c.fieldId).sort()).toEqual(['epistemicGrounding', 'reply'])
    expect(flow.edges.filter((e) => e.kind === 'exit').length).toBeGreaterThanOrEqual(2)
  })

  it('有桥接行的阶段仍按老口径（写回状态库），不误判成编排层汇总', () => {
    const d = profileDetail()
    const flow = buildStageFlow('profile', d, { profile: d }, [], names)
    expect(flow.exitKind).toBe('state')
  })
})

describe('跨阶段出口与入口同口径：阶段内 skill 的 handoff 也要算出口', () => {
  it('goal 的 skill:goal-conversation 交给 path 的字段在出口和入口各算 1 次', () => {
    const goal = {
      stage: 'goal',
      agents: [{ agentId: 'goal-agent' }, { agentId: 'skill:goal-conversation' }],
      fields: [{ fieldId: 'goalCore' }, { fieldId: 'understanding' }],
      routings: [
        routing('goal-agent', 'goalCore', { handoff: ['path'] }),
        routing('skill:goal-conversation', 'understanding', { handoff: ['path'] }),
      ],
    } as never
    const path = {
      stage: 'path',
      agents: [{ agentId: 'path-agent' }, { agentId: 'skill:path-planning' }],
      fields: [{ fieldId: 'pathCore' }],
      routings: [],
    } as never
    const names = { goal: '01 目标', path: '02 路径' }
    const goalFlow = buildStageFlow('goal', goal, { goal, path }, [], names)
    const pathFlow = buildStageFlow('path', path, { goal, path }, [], names)
    expect(goalFlow.exit.map((c) => c.fieldId).sort()).toEqual(['goalCore', 'understanding'])
    expect(pathFlow.entry.map((c) => c.fieldId).sort()).toEqual(['goalCore', 'understanding'])
    expect(goalFlow.exit).toHaveLength(pathFlow.entry.length)
    expect(pathFlow.entryFrom?.stageId).toBe('goal')
  })
})
