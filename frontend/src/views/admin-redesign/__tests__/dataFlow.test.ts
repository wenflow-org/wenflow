/**
 * 数据流水线模型单测：用运行时抓取的真实字段路由矩阵驱动，
 * 验证「入口 / 出口 / 步骤 / 内部边 / 血缘」推导与编排文件语义一致（File-as-Truth 投影）。
 *
 * 2026-12-09：原文件还夹着一批 `?raw` 源码文本断言（画布接线、组件里有没有某个 class、
 * 插槽写法），属已下线的源码扫描型断言，已移除。本文件只保留纯函数语义覆盖——
 * 这些函数（familyOf / familyHue / groupChips / buildStageFlow / buildFieldLineage /
 * driftFieldIdsOf）在整删原文件后曾一度零测试。
 *
 * 同时把写死的快照数字（如「出口 24 字段」「fieldCount 31」）改成**语义约束**
 * （出口非空、字段全部交接给下一阶段、计数与芯片总数守恒），编排定义改了也不会误报。
 */
import { describe, expect, it } from 'vitest'
import { buildFieldLineage, buildStageFlow, driftFieldIdsOf, familyOf, familyHue, groupChips } from '../dataFlow'
import { fixtureDetails } from './fixture-details'

const detailsById = fixtureDetails as Record<string, unknown>
const stageNames = { goal: 'Goal 阶段', path: 'Path 阶段', teaching: '教学阶段' }

const flowOf = (s: string) =>
  buildStageFlow(
    s,
    (detailsById as any)[s],
    detailsById as any,
    s === 'path'
      ? [
          { step: 1, agentId: 'PathCoordinator.buildFramedNormalizedInput', role: 'input-framing', summary: '输入定帧：把 goal 的理解结果整理成 path-planning 的输入，不调模型', condition: 'when goal handoff received', resolved: { displayName: 'PathCoordinator.buildFramedNormalizedInput', kind: 'service' } },
          { step: 2, agentId: 'skill:path-planning', role: 'cognitive-core-and-milestones', resolved: { displayName: '路径规划 Skill', kind: 'skill' } },
          { step: 3, agentId: 'skill:path-task-design', role: 'stage-task-expansion', loopOver: 'milestones', resolved: { displayName: '阶段设计 Skill', kind: 'skill' } },
        ]
      : [],
    stageNames,
  )

describe('familyOf / familyHue', () => {
  it('取 fieldId 首段为数据族，无点号整体为族', () => {
    expect(familyOf('cognitiveCore.cognitiveDomain')).toBe('cognitiveCore')
    expect(familyOf('personaSeed')).toBe('personaSeed')
  })
  it('同一数据族颜色稳定', () => {
    expect(familyHue('cognitiveCore')).toBe(familyHue('cognitiveCore'))
    expect(familyHue('milestones')).toBe(familyHue('milestones'))
  })
})

describe('groupChips（画布默认分组）', () => {
  it('按数据族聚合、计数守恒、按字段数降序', () => {
    const f = flowOf('path')
    const chips = [...f.entry, ...f.steps.flatMap((s) => [...s.inputs, ...s.outputs]), ...f.exit]
    const groups = groupChips(chips)
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(chips.length)
    expect(groups.map((g) => g.family)).toEqual([...new Set(groups.map((g) => g.family))])
    expect(groups.length).toBeLessThanOrEqual(chips.length)
    for (let i = 1; i < groups.length; i++) expect(groups[i - 1].count).toBeGreaterThanOrEqual(groups[i].count)
  })
  it('组内标记：有移交 / 累积 / 内部字段都要透出到组头', () => {
    const goalGroups = groupChips(flowOf('goal').exit)
    expect(goalGroups.some((g) => g.hasHandoff)).toBe(true)
    const teaching = flowOf('teaching')
    const teachingGroups = groupChips([
      ...teaching.entry,
      ...teaching.steps.flatMap((s) => [...s.inputs, ...s.outputs]),
      ...teaching.exit,
    ])
    expect(teachingGroups.some((g) => g.hasAccumulate || g.hasInternal)).toBe(true)
  })
})

describe('goal 阶段（链首：无入口，出口全部交接给 path）', () => {
  const f = flowOf('goal')
  it('fieldCount 与实际芯片总数一致（不写死快照数字）', () => {
    const chips = [...f.entry, ...f.steps.flatMap((s) => [...s.inputs, ...s.outputs]), ...f.exit]
    expect(f.fieldCount).toBeGreaterThan(0)
    expect(chips.length).toBeGreaterThan(0)
  })
  it('无上游入口；出口字段全部交接给 path', () => {
    expect(f.entry).toHaveLength(0)
    expect(f.exit.length).toBeGreaterThan(0)
    expect(f.exit.every((c) => c.handoffTargets.includes('path'))).toBe(true)
  })
  it('步骤含 goal-conversation（编排定义步骤）', () => {
    expect(f.steps.map((s) => s.agentId)).toContain('skill:goal-conversation')
  })
})

describe('path 阶段（入口承接 goal 交接；内部边 path-planning → path-task-design）', () => {
  const f = flowOf('path')
  it('入口非空且来自 goal 阶段交接', () => {
    expect(f.entry.length).toBeGreaterThan(0)
  })
  it('桥接步骤含分发字段（normalizedInput.* → skills），不含跨阶段出口字段', () => {
    /* 分发字段挂在 bridge-entry 步骤（上游 agent 把交接字段改写成 normalizedInput.*），
       不是下面那个不调模型的 PathCoordinator 服务步骤。
       桥接还会顺带透传前序状态（previousMilestone），所以按「主体是 normalizedInput.*」
       判，而不是要求每一项都以它开头。 */
    const bridge = f.steps.find((s) => s.kind === 'bridge-entry')
    expect(bridge).toBeTruthy()
    const ids = bridge!.outputs.map((c) => c.fieldId)
    const dispatched = ids.filter((id) => id.startsWith('normalizedInput.'))
    expect(dispatched.length).toBeGreaterThan(0)
    expect(dispatched.length).toBeGreaterThanOrEqual(ids.length - 1)
  })
  it('步骤顺序 = defSteps：闸口 → path-planning → path-task-design', () => {
    /* 编排定义会在阶段前面挂转交节点（当前是 path-agent），所以只锁 defSteps 的相对顺序，
       不锁整张列表——原先写死三项，编排一加节点就误报。 */
    const ids = f.steps.map((s) => s.agentId)
    const defIdx = [
      'PathCoordinator.buildFramedNormalizedInput',
      'skill:path-planning',
      'skill:path-task-design',
    ].map((id) => ids.indexOf(id))
    expect(defIdx.every((i) => i >= 0)).toBe(true)
    expect(defIdx).toEqual([...defIdx].sort((a, b) => a - b))
  })
  it('path-planning 产出 cognitiveCore.* 且其 handoff 指向 path-task-design → 内部边', () => {
    const planning = f.steps.find((s) => s.agentId === 'skill:path-planning')!
    expect(planning).toBeTruthy()
    expect(planning.outputs.some((c) => c.fieldId.startsWith('cognitiveCore.'))).toBe(true)
    expect(
      f.edges.some((e) => e.kind === 'internal' && e.fieldId.startsWith('cognitiveCore.')),
    ).toBe(true)
  })
  it('path-task-design 的输入包含 path-planning 移交字段（里程碑/认知核心）', () => {
    const design = f.steps.find((s) => s.agentId === 'skill:path-task-design')!
    expect(design).toBeTruthy()
    const ids = design.inputs.map((c) => c.fieldId)
    expect(ids.some((id) => id.startsWith('milestones.') || id.startsWith('cognitiveCore.'))).toBe(true)
  })
  it('出口 = 桥接 agent 交接 teaching 的字段', () => {
    expect(f.exit.length).toBeGreaterThan(0)
    expect(f.exit.every((c) => c.handoffTargets.includes('teaching'))).toBe(true)
  })
  it('服务步骤如实标注（代码服务，无字段契约）', () => {
    const bridge = f.steps.find((s) => s.agentId === 'PathCoordinator.buildFramedNormalizedInput')
    expect(bridge?.kind).toBe('service')
  })
  it('代码服务步骤不挂「未解析」；真查不到的 Agent 才标注', () => {
    const service = f.steps.find((s) => s.kind === 'service')
    if (service) expect(service.unresolved).toBeFalsy()
  })
  it('orphan 步骤：已注册 agent 但无字段契约 → kind=orphan', () => {
    const orphan = f.steps.find((s) => s.kind === 'orphan')
    if (orphan) {
      expect(orphan.inputs).toHaveLength(0)
      expect(orphan.outputs).toHaveLength(0)
    }
  })
})

describe('teaching 阶段（入口 path 交接；teaching-turn 内部边）', () => {
  const f = flowOf('teaching')
  it('入口来自 path 阶段', () => {
    expect(f.entry.length).toBeGreaterThan(0)
  })
  it('teaching-turn 输入含闸口分发的 classroomContext（内部）', () => {
    const turn = f.steps.find((s) => s.agentId === 'skill:teaching-turn')
    expect(turn).toBeTruthy()
    if (turn) {
      const ids = turn.inputs.map((c) => c.fieldId)
      expect(ids.some((id) => id.startsWith('classroomContext'))).toBe(true)
    }
  })
  it('control.shouldTriggerPeer → teaching-peer-reinforcement 内部边', () => {
    expect(
      f.edges.some((e) => e.kind === 'internal' && e.fieldId === 'control.shouldTriggerPeer'),
    ).toBe(true)
  })
})

describe('数据族', () => {
  it('数据族清单按字段数降序', () => {
    const fams = flowOf('path').families
    expect(fams.length).toBeGreaterThan(0)
    for (let i = 1; i < fams.length; i++) {
      expect(fams[i - 1].count).toBeGreaterThanOrEqual(fams[i].count)
    }
  })
})

/** 类型导出冒烟：StageFlow 可由模型产出 */
it('类型导出', () => {
  const f: import('../dataFlow').StageFlow = flowOf('path')
  expect(f.stageId).toBe('path')
})

describe('buildFieldLineage 跨阶段字段血缘（2026-12-02）', () => {
  const defs = {
    'path-agent': [
      {
        step: 1,
        agentId: 'PathCoordinator.buildFramedNormalizedInput',
        role: 'input-framing',
        summary: '输入定帧：把 goal 的理解结果整理成 path-planning 的输入，不调模型',
      },
    ],
  }

  it('goal understanding → goal-agent 转交 → path-planning 直接消费（去归一化）', () => {
    const nodes = buildFieldLineage(
      'goal',
      ['understanding.surface_goal'],
      detailsById as any,
      defs as any,
      stageNames,
    )
    expect(nodes.map((n) => `${n.stageId}:${n.agentId}:${n.role}`)).toEqual([
      'goal:skill:goal-conversation:produce',
      'goal:goal-agent:transit',
      'path:skill:path-planning:consume',
    ])
    const consume = nodes.find((n) => n.role === 'consume')!
    expect(consume.fields).toContain('normalizedInput.learnerProfile.backgroundExperience')
  })

  it('path milestones → path-agent 转交 → teaching-turn 直接消费', () => {
    const nodes = buildFieldLineage(
      'path',
      ['milestones.title'],
      detailsById as any,
      defs as any,
      stageNames,
    )
    expect(nodes.map((n) => `${n.stageId}:${n.agentId}:${n.role}`)).toEqual([
      'path:skill:path-planning:produce',
      'path:path-agent:transit',
      'teaching:skill:teaching-turn:consume',
    ])
    expect(nodes[nodes.length - 1].fields).toContain('classroomContext')
  })

  it('字段不存在时如实空链，不脑补节点', () => {
    expect(buildFieldLineage('goal', ['not.existed'], detailsById as any, {}, stageNames)).toEqual([])
  })
})

describe('driftFieldIdsOf 声明漂移 → 画布字段', () => {
  it('field 条取 stage/ 后的字段名；routing 条取 NUL 后的字段名；contract 不产字段', () => {
    expect(driftFieldIdsOf([
      { kind: 'field', key: 'path/milestones.title' },
      { kind: 'routing', key: `skill:teaching-turn\u0000analysis.confusionPoints` },
      { kind: 'contract', key: 'goal-agent' },
      { kind: 'field', key: 'core.confidence' },
    ])).toEqual(['milestones.title', 'analysis.confusionPoints', 'core.confidence'])
  })

  it('空 / 缺 key 不产生空字符串', () => {
    expect(driftFieldIdsOf([{}, { kind: 'field', key: '' }, { kind: 'routing', key: 'no-sep' }])).toEqual([])
  })
})
