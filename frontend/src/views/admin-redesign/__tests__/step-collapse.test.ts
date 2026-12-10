// @vitest-environment node
/**
 * 紧凑中间态（2026-12-10 用户走查「学情与记忆」：三个代码服务占了 3/4 主链）。
 *
 * 编排定义给连续几步声明同一个 `collapseGroup`，画布把它们折成一张胶囊卡。
 * 约束：
 *   ① **只并相邻同组**——中间夹了别的步骤就另起一张，执行序不能失真；
 *   ② 执行序与每步 summary 保留在 children 里（胶囊是展开式，不是隐藏）；
 *   ③ 成员若带字段路由，芯片并进胶囊，连线别名指向胶囊卡（锚点不丢）。
 */
import { describe, expect, it } from 'vitest'
import { buildStageFlow, type DefStepLike, type StageDetailLike } from '../dataFlow'

function detail(): StageDetailLike {
  return {
    stage: 'profile',
    agents: [{ agentId: 'profile-agent' }],
    fields: [{ fieldId: 'snapshot' }],
    routings: [
      { agentId: 'SvcA', fieldId: 'snapshot', render: 'hidden', handoff: [], internal: false, accumulate: false },
      { agentId: 'profile-agent', fieldId: 'snapshot', render: 'hidden', handoff: [], internal: false, accumulate: true },
    ],
  } as never
}

const svc = (step: number, agentId: string, extra: Partial<DefStepLike> = {}): DefStepLike => ({
  step, agentId, kind: 'service', resolved: { kind: 'service' }, ...extra,
})

const build = (defs: DefStepLike[]) => buildStageFlow('profile', detail(), { profile: detail() }, defs, { profile: '学情与记忆' })

describe('连续同组折成一张胶囊卡', () => {
  it('三步同组 → 一个 service-group，children 保留执行序与 summary', () => {
    const flow = build([
      svc(1, 'SvcA', { collapseGroup: 'chain', collapseLabel: '事件投影与快照刷新', summary: '投影证据' }),
      svc(2, 'SvcB', { collapseGroup: 'chain', summary: '清缓存' }),
      svc(3, 'SvcC', { collapseGroup: 'chain', summary: '重算快照' }),
      svc(4, 'SvcD', { summary: '课后增强' }),
    ])
    expect(flow.steps).toHaveLength(2)
    const group = flow.steps[0]
    expect(group.kind).toBe('service-group')
    expect(group.name).toBe('事件投影与快照刷新')
    expect(group.children?.map((c) => c.agentId)).toEqual(['SvcA', 'SvcB', 'SvcC'])
    expect(group.children?.map((c) => c.summary)).toEqual(['投影证据', '清缓存', '重算快照'])
  })

  it('组名缺省时用首步名字（不编造）', () => {
    const flow = build([svc(1, 'SvcA', { collapseGroup: 'chain' }), svc(2, 'SvcB', { collapseGroup: 'chain' })])
    expect(flow.steps[0].name).toBe('SvcA')
  })

  it('中间夹了别的步骤 → 另起一张，执行序不失真', () => {
    const flow = build([
      svc(1, 'SvcA', { collapseGroup: 'chain' }),
      svc(2, 'SvcX'),
      svc(3, 'SvcB', { collapseGroup: 'chain' }),
    ])
    expect(flow.steps.map((s) => s.kind)).toEqual(['service-group', 'service', 'service-group'])
    expect(flow.steps.map((s) => s.agentId)).toEqual(['SvcA', 'SvcX', 'SvcB'])
  })

  it('没有 collapseGroup 的阶段完全不变（01/02/03 零影响）', () => {
    const flow = build([svc(1, 'SvcA'), svc(2, 'SvcB')])
    expect(flow.steps.map((s) => s.kind)).toEqual(['service', 'service'])
    expect(flow.steps.every((s) => s.children === undefined)).toBe(true)
  })
})

describe('连线别名', () => {
  it('成员卡 → 胶囊卡；胶囊自身与未折叠步骤保持不变', () => {
    const flow = build([
      svc(1, 'SvcA', { collapseGroup: 'chain' }),
      svc(2, 'SvcB', { collapseGroup: 'chain' }),
      svc(3, 'SvcC'),
    ])
    // 未折叠的步骤不进别名表（渲染侧按 `alias[k] || k` 处理，缺省即自身）
    expect(flow.collapseAlias).toEqual({ SvcA: 'SvcA', SvcB: 'SvcA' })
  })

  it('成员的字段芯片并进胶囊（不丢产出，锚点仍可解析）', () => {
    const flow = build([
      svc(1, 'SvcA', { collapseGroup: 'chain' }),
      svc(2, 'SvcB', { collapseGroup: 'chain' }),
    ])
    expect(flow.steps[0].outputs.map((c) => c.fieldId)).toEqual(['snapshot'])
    expect(flow.steps[0].outputs).toHaveLength(1)
  })
})
