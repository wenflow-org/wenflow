// @vitest-environment node
/**
 * aux 型 skill 的展示口径（2026-12-09 用户定稿「按 1 走：改措辞，不补声明」）。
 *
 * 背景：`prompts/skills.yaml` 把 teaching-opening / teaching-exit-ticket 等登记为 `kind: aux`，
 * 既有设计明确「aux 不进字段路由」。所以连线图上它们是 0 输入 0 产出——这是如实的，
 * 不是漏声明。但原来的通用 Skill 卡会打出字面「0 产出」，读起来像「这个 skill 什么都没做」，
 * 而 teaching-opening 的开场白其实直接进了课堂首屏消息。
 *
 * 这里锁死三件事：
 *   ① 「在 defSteps 里、但不在 contracts 里」→ kind=aux（不是 skill，也不是 orphan）；
 *   ② aux 卡必须带产物去向说明（不能只剩「0 产出」）；
 *   ③ 真正有字段路由的 skill 不受影响（不能被误判成 aux）。
 */
import { describe, expect, it } from 'vitest'
import { buildStageFlow, type DefStepLike } from '../dataFlow'
import {
  auxConsumeNote,
  auxProductNote,
  AUX_CONSUME_NOTE,
  AUX_PRODUCT_NOTE,
  AUX_PRODUCT_NOTE_FALLBACK,
} from '../orchestratorCopy'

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

const steps = (defs: DefStepLike[], d = detail(['teaching-agent', 'skill:teaching-turn'])) =>
  buildStageFlow('teaching', d, { teaching: d } as never, defs, { teaching: '03 课堂教学' })

describe('aux skill 的展示口径', () => {
  it('在 defSteps 里但不在 contracts 里 → kind=aux，并带产物去向说明', () => {
    const flow = steps([
      { step: 1, agentId: 'skill:teaching-opening', resolved: { displayName: '课堂开场交互生成器 Skill', kind: 'skill' } },
    ])
    const card = flow.steps.find((s) => s.agentId === 'skill:teaching-opening')!
    expect(card.kind).toBe('aux')
    expect(card.auxNote).toBeTruthy()
    // 说明里必须讲清「产物去哪」，不能是一句空话
    expect(card.auxNote).toContain('开场白')
  })

  it('aux 不是 orphan：后者是「该登记的没登记」，前者是「登记口径如此」', () => {
    const flow = steps([
      { step: 1, agentId: 'skill:teaching-opening', resolved: { displayName: '课堂开场交互生成器 Skill', kind: 'skill' } },
    ])
    expect(flow.steps.find((s) => s.agentId === 'skill:teaching-opening')!.kind).not.toBe('orphan')
  })

  it('有字段路由的 skill 不被误判成 aux（即便它也在 defSteps 里）', () => {
    const d = detail(['teaching-agent', 'skill:teaching-turn'], [
      { agentId: 'skill:teaching-turn', fieldId: 'reply', handoff: ['teaching-agent'] },
    ])
    const flow = buildStageFlow(
      'teaching',
      d,
      { teaching: d } as never,
      [{ step: 1, agentId: 'skill:teaching-turn', resolved: { displayName: '教学回合 Skill', kind: 'skill' } }],
      { teaching: '03 课堂教学' },
    )
    const card = flow.steps.find((s) => s.agentId === 'skill:teaching-turn')!
    expect(card.kind).toBe('skill')
    expect(card.auxNote).toBeUndefined()
  })

  it('代码服务不被误判成 aux', () => {
    const flow = steps([
      { step: 1, agentId: 'TeachingContextBuilder', resolved: { displayName: 'TeachingContextBuilder', kind: 'service' } },
    ])
    expect(flow.steps.find((s) => s.agentId === 'TeachingContextBuilder')!.kind).toBe('service')
  })

  it('产物去向词表：已收录的两条都写明产物与去向，未收录的走通用说明（不编造）', () => {
    expect(auxProductNote('skill:teaching-opening')).toContain('课堂首屏消息')
    expect(auxProductNote('skill:teaching-exit-ticket')).toContain('终检题')
    expect(auxProductNote('skill:brand-new-aux')).toBe(AUX_PRODUCT_NOTE_FALLBACK)
    // 通用说明不能假装知道具体去向
    expect(AUX_PRODUCT_NOTE_FALLBACK).not.toMatch(/终检题|开场白/)
  })

  it('每条说明都是一句话说得完的（卡宽 300px，长文案会被切在行中间）', () => {
    // 实测 300px 卡在 fs-micro 下每行约容纳 24-28 个汉字；留出「↳ 」前缀与换行余量
    for (const [agentId, note] of Object.entries({ ...AUX_PRODUCT_NOTE, __fallback: AUX_PRODUCT_NOTE_FALLBACK })) {
      expect(note.length, `${agentId} 的说明过长：${note}`).toBeLessThanOrEqual(40)
    }
    for (const [agentId, note] of Object.entries(AUX_CONSUME_NOTE)) {
      expect(note.length, `${agentId} 的输入说明过长：${note}`).toBeLessThanOrEqual(40)
    }
  })

  /* 2026-12-10 走查：卡上只写「不登记为路由字段」= 自我否定，读者会以为输入也没了。
     第二行补上 YAML 里真实声明的输入来源（aux 的 inputs[].ref，由编排层注入）。 */
  it('输入来源：写明 YAML 声明的 ref，且不编造未收录的 aux', () => {
    expect(auxConsumeNote('skill:teaching-opening')).toContain('scenario')
    expect(auxConsumeNote('skill:teaching-exit-ticket')).toMatch(/taskMaterial|板面/)
    // 未收录 → 空串（宁可少一行，也不编造输入来源）
    expect(auxConsumeNote('skill:brand-new-aux')).toBe('')
  })

  it('aux 卡同时带产物去向与输入来源两行', () => {
    const flow = steps([
      { step: 1, agentId: 'skill:teaching-opening', resolved: { displayName: '课堂开场交互生成器 Skill', kind: 'skill' } },
      { step: 2, agentId: 'skill:teaching-turn', resolved: { displayName: '教学回合 Skill', kind: 'skill' } },
    ])
    const card = flow.steps.find((s) => s.agentId === 'skill:teaching-opening')!
    expect(card.auxNote).toBeTruthy()
    expect(card.auxConsume).toBeTruthy()
  })
})
