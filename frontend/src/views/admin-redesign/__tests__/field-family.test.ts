// @vitest-environment node
/**
 * 数据族的声明优先（2026-12-10 用户走查「学情与记忆」）。
 *
 * 背景：数据族一直是前端按 fieldId 首段（`.` 之前）推的。对 `snapshot.dynamicState`
 * 这类带命名空间的键成立；对 `headline` / `paceHint` / `depthDetail` 这类扁平键不成立——
 * 每个字段各成一族，一张卡平铺 7 行裸英文键，和中文族名混排。
 *
 * 编排文件现在可以显式声明 `fields[].family`（落 field_definitions.metadata.family）。
 * 这里锁三件事：
 *   ① 声明优先于前缀推导；
 *   ② 没声明时行为不变（01/02/03 的键都带命名空间，不能因为这次改动换族）；
 *   ③ 后端老响应只有 metadata.family 时也要认（兼容）。
 */
import { describe, expect, it } from 'vitest'
import { buildStageFlow, groupChips, type StageDetailLike } from '../dataFlow'

function detail(fields: StageDetailLike['fields'], fieldIds: string[]): StageDetailLike {
  return {
    stage: 'profile',
    agents: [{ agentId: 'profile-agent' }, { agentId: 'skill:profile-adaptive-copy' }],
    fields,
    routings: fieldIds.map((fieldId) => ({
      agentId: 'skill:profile-adaptive-copy',
      fieldId,
      render: 'visible',
      handoff: [],
      internal: false,
      accumulate: false,
    })),
  } as never
}

const stages = { profile: '学情与记忆' }
const build = (d: StageDetailLike) => buildStageFlow('profile', d, { profile: d }, [], stages)

describe('数据族：声明优先', () => {
  it('扁平键声明了 family → 聚成一族（不再 7 行裸字段）', () => {
    const d = detail(
      [
        { fieldId: 'headline', family: 'adaptive' },
        { fieldId: 'paceHint', family: 'adaptive' },
        { fieldId: 'warningCopy', family: 'adaptive' },
      ],
      ['headline', 'paceHint', 'warningCopy'],
    )
    const card = build(d).steps.find((s) => s.agentId === 'skill:profile-adaptive-copy')!
    expect(new Set(card.outputs.map((c) => c.family))).toEqual(new Set(['adaptive']))
    expect(groupChips(card.outputs)).toHaveLength(1)
    expect(groupChips(card.outputs)[0].count).toBe(3)
  })

  it('没声明 family 时退回 fieldId 首段（老行为不变）', () => {
    const d = detail(
      [{ fieldId: 'snapshot.dynamicState' }, { fieldId: 'snapshot.replanSignal' }],
      ['snapshot.dynamicState', 'snapshot.replanSignal'],
    )
    const card = build(d).steps.find((s) => s.agentId === 'skill:profile-adaptive-copy')!
    expect(new Set(card.outputs.map((c) => c.family))).toEqual(new Set(['snapshot']))
  })

  it('声明优先于前缀：带命名空间的键也能被归入声明族', () => {
    const d = detail([{ fieldId: 'snapshot.dynamicState', family: 'prediction' }], ['snapshot.dynamicState'])
    const card = build(d).steps.find((s) => s.agentId === 'skill:profile-adaptive-copy')!
    expect(card.outputs[0].family).toBe('prediction')
  })

  it('后端只回 metadata.family（老响应）时同样生效', () => {
    const d = detail([{ fieldId: 'stallRisk', metadata: { family: 'prediction' } }], ['stallRisk'])
    const card = build(d).steps.find((s) => s.agentId === 'skill:profile-adaptive-copy')!
    expect(card.outputs[0].family).toBe('prediction')
  })

  it('族计数按声明族去重（同一族 3 个字段只算 3，不另起 3 族）', () => {
    const d = detail(
      [
        { fieldId: 'headline', family: 'adaptive' },
        { fieldId: 'subtitle', family: 'adaptive' },
        { fieldId: 'stallRisk', family: 'prediction' },
      ],
      ['headline', 'subtitle', 'stallRisk'],
    )
    const flow = build(d)
    expect(flow.families.map((f) => f.name).sort()).toEqual(['adaptive', 'prediction'])
    expect(flow.families.find((f) => f.name === 'adaptive')!.count).toBe(2)
  })
})
