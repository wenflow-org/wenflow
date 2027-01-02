// @vitest-environment node
/**
 * 03 教学阶段的「业务流程」展示口径（2026-12-09 用户：希望比较清楚地看到业务流程是什么）。
 *
 * 背景：这一阶段原本把 8 个步骤平铺成一条左→右的链，读起来像「按顺序各跑一遍」。
 * 真实执行体是 `LearnStage` 状态机（services/ai-teaching/teaching-classroom-flow.ts:31）：
 * 开场一次 → 回合循环 N 次 → 收尾一次，中间的伴学/检查点/出口测验都在回合内条件触发。
 *
 * 这里锁三件事：
 *   ① 相位来自编排定义 `step.phase` 的显式声明，不由前端按 condition 文本猜；
 *   ② 没有声明相位的阶段（01/02 这种线性链）不产生相位带 —— 不能凭空分组；
 *   ③ 代码服务的产物（variableGraph，非路由字段）要透出，避免 0 产出被读成「什么都没做」。
 */
import { describe, expect, it } from 'vitest'
import { buildStageFlow, buildPhaseLanes, mergeLanesByGroup, type DefStepLike } from '../dataFlow'
import { laneMeta, phaseMeta, timingMeta } from '../orchestratorCopy'

function detail(agents: string[], routings: Array<{ agentId: string; fieldId: string; handoff?: string[] }> = []) {
  return {
    stage: 'teaching',
    agents: agents.map((agentId) => ({ agentId })),
    fields: routings.map((r) => ({ fieldId: r.fieldId, promptRole: 'hidden-inference', valueType: 'string' })),
    routings: routings.map((r) => ({
      agentId: r.agentId,
      fieldId: r.fieldId,
      render: 'hidden',
      handoff: r.handoff ?? [],
      internal: false,
      accumulate: false,
    })),
  } as never
}

const stages = { teaching: '03 课堂教学' }

describe('业务相位：来自编排定义声明', () => {
  it('phase 原样透传到步骤上（前端不推断）', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'skill:teaching-turn', phase: 'loop', resolved: { kind: 'skill' } },
      { step: 2, agentId: 'skill:teaching-wrapup', phase: 'close', resolved: { kind: 'skill' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent', 'skill:teaching-turn', 'skill:teaching-wrapup']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'skill:teaching-turn')!.phase).toBe('loop')
    expect(flow.steps.find((s) => s.agentId === 'skill:teaching-wrapup')!.phase).toBe('close')
  })

  it('没声明 phase 的步骤 phase 是 undefined（01/02 不会凭空长出一条带）', () => {
    const defs: DefStepLike[] = [{ step: 1, agentId: 'skill:path-planning', resolved: { kind: 'skill' } }]
    const d = detail(['path-agent', 'skill:path-planning'])
    const flow = buildStageFlow('path', d, { path: d } as never, defs, { path: '02 路径规划' })
    expect(flow.steps.every((s) => s.phase === undefined)).toBe(true)
  })

  it('同一相位可覆盖多张卡：连续 4 步 loop 只表达为「一段」而不是 4 个标签', () => {
    const agents = ['teaching-agent', 'skill:teaching-turn', 'skill:teaching-peer-reinforcement', 'skill:teaching-exit-ticket', 'skill:teaching-wrapup']
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'skill:teaching-turn', phase: 'loop' },
      { step: 2, agentId: 'skill:teaching-peer-reinforcement', phase: 'loop' },
      { step: 3, agentId: 'skill:teaching-exit-ticket', phase: 'loop' },
      { step: 4, agentId: 'skill:teaching-wrapup', phase: 'close' },
    ]
    const flow = buildStageFlow('teaching', detail(agents), { teaching: detail([]) } as never, defs, stages)
    const phases = flow.steps.filter((s) => !s.sidecar).map((s) => s.phase)
    // 连续同相位在渲染层折成一行（phaseLanes 的输入就是这个序列）
    const lanes: Array<{ phase: string; span: number }> = []
    for (const p of phases) {
      const last = lanes[lanes.length - 1]
      if (last && last.phase === (p || '')) last.span += 1
      else lanes.push({ phase: p || '', span: 1 })
    }
    const loopLane = lanes.find((b) => b.phase === 'loop')
    expect(loopLane?.span).toBe(3)
  })
})

describe('代码服务的运行时产物（非路由字段）', () => {
  const varGraph = {
    contextBuilder: ['scenario', 'learner', 'knowledge', 'controls'],
    checkpointEngine: ['pendingCheckpoint'],
  }

  it('variableNode 指向 variableGraph 的键 → 透出为 internalVars', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'TeachingContextBuilder', kind: 'service', variableNode: 'contextBuilder', resolved: { kind: 'service' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages, varGraph)
    expect(flow.steps.find((s) => s.agentId === 'TeachingContextBuilder')!.internalVars)
      .toEqual(['scenario', 'learner', 'knowledge', 'controls'])
  })

  it('有字段路由的步骤不再列一遍（避免与产出芯片复读）', () => {
    const d = detail(['teaching-agent', 'TeachingContextBuilder'], [
      { agentId: 'TeachingContextBuilder', fieldId: 'reply', handoff: ['teaching-agent'] },
    ])
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'TeachingContextBuilder', kind: 'service', variableNode: 'contextBuilder', resolved: { kind: 'service' } },
    ]
    const flow = buildStageFlow('teaching', d, { teaching: d } as never, defs, stages, varGraph)
    expect(flow.steps.find((s) => s.agentId === 'TeachingContextBuilder')!.internalVars).toBeUndefined()
  })

  it('没给 variableGraph 时静默降级（不崩、不编造）', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'TeachingContextBuilder', kind: 'service', variableNode: 'contextBuilder', resolved: { kind: 'service' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'TeachingContextBuilder')!.internalVars).toBeUndefined()
  })
})

describe('服务卡标题：用业务名而不是机器 id', () => {
  it('definition.displayName 优先于 resolved.displayName 与 agentId', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'AITeachingCoordinator.submitCheckpoint', kind: 'service', displayName: '提交检查点', resolved: { kind: 'service', displayName: 'AITeachingCoordinator.submitCheckpoint' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages)
    const step = flow.steps.find((s) => s.agentId === 'AITeachingCoordinator.submitCheckpoint')!
    expect(step.name).toBe('提交检查点')
    // 机器 id 仍在卡头下方等宽小字里（核编排时查得到）
    expect(step.agentId).toBe('AITeachingCoordinator.submitCheckpoint')
  })

  it('没写 displayName 时退回 resolved / agentId（不把名字变成空）', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'skill:teaching-turn', resolved: { kind: 'skill', displayName: '教学回合 Skill' } },
      { step: 2, agentId: 'SomeService', kind: 'service', resolved: { kind: 'service' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'skill:teaching-turn')!.name).toBe('教学回合 Skill')
    expect(flow.steps.find((s) => s.agentId === 'SomeService')!.name).toBe('SomeService')
  })
})

describe('相位分行 buildPhaseLanes（2026-12-09 布局优化）', () => {
  const s = (phase?: string, id = '') => ({ phase, agentId: id || phase || 'x' })

  it('连续同相位合并成一行，不同相位换行', () => {
    const lanes = buildPhaseLanes([s('build', 'a'), s('open', 'b'), s('loop', 'c'), s('loop', 'd'), s('close', 'e')])
    expect(lanes.map((l) => [l.phase, l.steps.length])).toEqual([['build', 1], ['open', 1], ['loop', 2], ['close', 1]])
  })

  it('整条链都没有 phase → 空数组（01/02 退回原来的单行布局，不能凭空分组）', () => {
    expect(buildPhaseLanes([s(undefined, 'a'), s(undefined, 'b')])).toEqual([])
    expect(buildPhaseLanes([])).toEqual([])
  })

  it('无 phase 的步骤并入下一条有相位的行（闸口胶囊属于它后面那一段）', () => {
    const lanes = buildPhaseLanes([s(undefined, 'gate'), s('loop', 'turn')])
    expect(lanes).toHaveLength(1)
    expect(lanes[0].phase).toBe('loop')
    expect(lanes[0].steps.map((x) => x.agentId)).toEqual(['gate', 'turn'])
  })

  it('无 phase 的步骤在中间时并入上一条行（不另起一行）', () => {
    const lanes = buildPhaseLanes([s('build', 'b1'), s(undefined, 'mid'), s('close', 'c1')])
    expect(lanes.map((l) => [l.phase, l.steps.map((x) => x.agentId)])).toEqual([
      ['build', ['b1', 'mid']],
      ['close', ['c1']],
    ])
  })

  it('不丢卡：所有输入步骤都恰好出现在某一行里', () => {
    const input = [s(undefined, 'a'), s('loop', 'b'), s(undefined, 'c'), s('loop', 'd'), s(undefined, 'e')]
    const out = buildPhaseLanes(input).flatMap((l) => l.steps.map((x) => x.agentId))
    expect(out.sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
  })
})

describe('展示分组合行：装配 + 开场 → 进入课堂（2026-12-10 死黑走查）', () => {
  const groupOf = (phase?: string) => (phase === 'build' || phase === 'open' ? 'enter' : phase || '')
  const s = (phase?: string, id = '') => ({ phase, agentId: id || phase || 'x' })

  it('相邻的 build + open 并成一行，行 id 换成组 id', () => {
    const lanes = mergeLanesByGroup(buildPhaseLanes([s('build', 'ctx'), s('open', 'op'), s('loop', 't1'), s('close', 'w')]), groupOf)
    expect(lanes.map((l) => [l.phase, l.steps.map((x) => x.agentId)])).toEqual([
      ['enter', ['ctx', 'op']],
      ['loop', ['t1']],
      ['close', ['w']],
    ])
  })

  it('同组相位被别的相位隔开时不跨行合并（卡片顺序不能失真）', () => {
    const lanes = mergeLanesByGroup(buildPhaseLanes([s('build', 'a'), s('loop', 'b'), s('open', 'c')]), groupOf)
    expect(lanes.map((l) => l.phase)).toEqual(['enter', 'loop', 'enter'])
  })

  it('合行不丢卡、不改卡片自身的 phase（语义仍按原相位）', () => {
    const input = [s(undefined, 'gate'), s('build', 'ctx'), s('open', 'op'), s('loop', 't'), s('loop', 'peer'), s('close', 'w'), s('close', 'adv')]
    const lanes = mergeLanesByGroup(buildPhaseLanes(input), groupOf)
    expect(lanes.flatMap((l) => l.steps.map((x) => x.agentId))).toEqual(input.map((x) => x.agentId))
    expect(lanes.find((l) => l.phase === 'enter')!.steps.find((x) => x.agentId === 'op')!.phase).toBe('open')
  })

  it('不改变行数判断：没有 phase 的链仍然不分行', () => {
    expect(mergeLanesByGroup(buildPhaseLanes([s(undefined, 'a')]), groupOf)).toEqual([])
  })

  it('行头文案按分组取（进入课堂），未登记相位退回原相位文案', () => {
    expect(laneMeta('enter').label).toBe('进入课堂')
    expect(laneMeta('enter').repeat).toContain('开场')
    expect(laneMeta('loop')).toEqual(phaseMeta('loop'))
    expect(laneMeta('')).toEqual({ label: '', repeat: '', hint: '' })
  })
})

describe('运行时对象流向 step.feeds（2026-12-10 用户：装配看不出交给了谁）', () => {
  it('feeds 原样透传到步骤上（画布据此画虚线对象边）', () => {
    const defs: DefStepLike[] = [
      {
        step: 1,
        agentId: 'TeachingContextBuilder',
        kind: 'service',
        variableNode: 'contextBuilder',
        feeds: ['skill:teaching-opening', 'skill:teaching-turn'],
        resolved: { kind: 'service' },
      },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'TeachingContextBuilder')!.feeds)
      .toEqual(['skill:teaching-opening', 'skill:teaching-turn'])
  })

  it('callsSkills 透传：代码服务内部的 LLM 调用要能在卡上标出来', () => {
    const defs: DefStepLike[] = [
      {
        step: 1,
        agentId: 'TeachingContextBuilder',
        kind: 'service',
        callsSkills: ['skill:profile-learning-predict'],
        resolved: { kind: 'service' },
      },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'TeachingContextBuilder')!.callsSkills)
      .toEqual(['skill:profile-learning-predict'])
  })

  it('没声明 callsSkills 的服务保持「纯代码」语义（不默认假设有模型调用）', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'LearnerEvidenceProjector', kind: 'service', resolved: { kind: 'service' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'LearnerEvidenceProjector')!.callsSkills).toBeUndefined()
  })

  it('没声明 feeds 的步骤不产生对象边（不编造流向）', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'TeachingContextBuilder', kind: 'service', resolved: { kind: 'service' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'TeachingContextBuilder')!.feeds).toBeUndefined()
  })

  it('timing 原样透传并映射 T0/T1/T2 中文时间线标签', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'TeachingPrecheckService', kind: 'service', phase: 'loop', timing: 'T0-sync', resolved: { kind: 'service' } },
      { step: 2, agentId: 'skill:teaching-turn', kind: 'skill', phase: 'loop', timing: 'T1-stream', resolved: { kind: 'skill' } },
      { step: 3, agentId: 'skill:teaching-observer', kind: 'skill', phase: 'loop', timing: 'T2-async', resolved: { kind: 'skill' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent', 'skill:teaching-turn', 'skill:teaching-observer']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'TeachingPrecheckService')!.timing).toBe('T0-sync')
    expect(flow.steps.find((s) => s.agentId === 'skill:teaching-turn')!.timing).toBe('T1-stream')
    expect(flow.steps.find((s) => s.agentId === 'skill:teaching-observer')!.timing).toBe('T2-async')
    expect(timingMeta('T0-sync')).toMatchObject({ label: 'T0 前置同步', tone: 't0' })
    expect(timingMeta('T1-stream')).toMatchObject({ label: 'T1 主流式', tone: 't1' })
    expect(timingMeta('T2-async')).toMatchObject({ label: 'T2 异步旁路', tone: 't2' })
    expect(timingMeta(undefined).label).toBe('')
  })

  it('infraModels 原样透传到流转步骤', () => {
    const defs: DefStepLike[] = [
      { step: 1, agentId: 'TeachingPrecheckService', kind: 'service', phase: 'loop', timing: 'T0-sync', infraModels: ['Decision (SystemOne)'], resolved: { kind: 'service' } },
    ]
    const flow = buildStageFlow('teaching', detail(['teaching-agent']), { teaching: detail([]) } as never, defs, stages)
    expect(flow.steps.find((s) => s.agentId === 'TeachingPrecheckService')!.infraModels)
      .toEqual(['Decision (SystemOne)'])
  })
})
