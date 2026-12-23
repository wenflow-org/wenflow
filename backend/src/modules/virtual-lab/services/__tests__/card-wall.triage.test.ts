/**
 * 卡墙索引排除分诊守门哨兵（triage 卡，2026-12-17）。
 *
 * 背景：内置卡库里的 4 张 triage 哨兵（E10/F97/F99/F100）不是普通学习者卡；
 * 混进卡墙会被运营派生并启动，最终 learningPathId=null。
 * 这里钉住：buildCardWallEntries 标 triage；getCardWallIndex 的 cards 与 summary 都排除 triage，
 * 且 derived 不会被 4 张哨兵模板误算成「已派生」。
 */
jest.mock('../virtual-learner-profile.repo', () => ({
  findProfilesForCardWall: jest.fn(),
}))

import * as repo from '../virtual-learner-profile.repo'
import { buildCardWallEntries, cloneCardsToLearners, getCardWallIndex } from '../card-import.service'
import { selectLibraryClearTargets } from '../card-library-admin.service'

const repoMock = repo as unknown as Record<string, jest.Mock>

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'p-normal',
    userId: null,
    profile: JSON.stringify({
      cardKey: 'normal-01',
      personaSeed: { nickname: '普通卡', scenarioCard: { cardKey: 'normal-01' } },
      storyPool: [{ id: 'story-1', title: '普通故事', goalSeed: { expectPlan: true } }],
    }),
    tags: null,
    learningGoal: '普通目标',
    knowledgeLevel: 'beginner',
    presetKey: null,
    users: null,
    ...over,
  }
}

function triageRow(over: Record<string, unknown> = {}) {
  return row({
    id: 'p-triage',
    profile: JSON.stringify({
      cardKey: 'frontier-F99',
      personaSeed: { nickname: '分诊哨兵', scenarioCard: { cardKey: 'frontier-F99', expectPlan: false } },
      storyPool: [{ id: 'story-1', title: '分诊故事', goalSeed: { expectPlan: false } }],
    }),
    learningGoal: '分诊',
    ...over,
  })
}

beforeEach(() => {
  repoMock.findProfilesForCardWall.mockReset()
})

describe('卡墙 triage 字段', () => {
  it('buildCardWallEntries：普通卡 triage=false，哨兵卡 triage=true', () => {
    const [normal, triage] = buildCardWallEntries([row(), triageRow()])
    expect(normal.triage).toBe(false)
    expect(triage.triage).toBe(true)
  })
})

describe('getCardWallIndex 排除 triage 卡', () => {
  it('cards 不含 triage；summary 的 total/builtin/custom/derived 都排除 triage', async () => {
    repoMock.findProfilesForCardWall.mockResolvedValue([
      row(),
      triageRow(),
      row({ id: 'p-preset', presetKey: 'preset-1' }),
      // 普通卡派生实例（应计入 derived）
      row({ id: 'p-instance', userId: 'u-inst', profile: JSON.stringify({ cardKey: 'vl-instance', derivedFrom: { profileId: 'p-normal', name: '普通卡' } }) }),
      // triage 模板的派生实例（与 triage 一起排除，不计入 derived）
      triageRow({ id: 'p-triage-instance', userId: 'u-triage', profile: JSON.stringify({ cardKey: 'vl-triage', derivedFrom: { profileId: 'p-triage', name: '分诊哨兵' }, storyPool: [{ id: 'story-1', title: '分诊故事', goalSeed: { expectPlan: false } }] }) }),
    ])

    const index = await getCardWallIndex()
    expect(index.cards.map((c) => c.profileId).sort()).toEqual(['p-normal', 'p-preset'])
    expect(index.cards.every((c) => c.triage === false)).toBe(true)
    // p-normal 与 p-triage 各已有 1 个派生实例（受保护）、p-preset 为预置卡 → 无可清理候选（含哨兵同口径后仍为 0）
    expect(index.summary).toEqual({ total: 2, builtin: 1, custom: 1, derived: 1, cleanupCandidates: 0 })
    expect(index.cards.find((c) => c.profileId === 'p-normal')?.derivedCount).toBe(1)
  })

  it('只有 triage 卡时卡墙为空，但清理向导仍可清它们 → cleanupCandidates 不误判 0', async () => {
    repoMock.findProfilesForCardWall.mockResolvedValue([triageRow(), triageRow({ id: 'p-triage-2' })])
    const index = await getCardWallIndex()
    expect(index.cards).toEqual([])
    // 卡墙 summary 的 total/builtin/custom/derived 仍排除哨兵；cleanupCandidates 对齐向导 scope=all
    expect(index.summary).toEqual({ total: 0, builtin: 0, custom: 0, derived: 0, cleanupCandidates: 2 })
  })

  it('cleanupCandidates 与清理向导 scope=all 的可删数一致（含哨兵、排除受保护/预置/实例）', async () => {
    const rows = [
      row(),
      triageRow(),
      row({ id: 'p-preset', presetKey: 'preset-1' }),
      row({ id: 'p-builtin', source: 'builtin' }),
      row({ id: 'p-derived', profile: JSON.stringify({ cardKey: 'd-1', personaSeed: { scenarioCard: { cardKey: 'd-1' } }, storyPool: [{ id: 'story-1', title: 's', goalSeed: { expectPlan: true } }] }) }),
      row({ id: 'p-inst', userId: 'u-inst', profile: JSON.stringify({ cardKey: 'vl-inst', derivedFrom: { profileId: 'p-derived', name: 'd' } }) }),
    ]
    repoMock.findProfilesForCardWall.mockResolvedValue(rows)
    const index = await getCardWallIndex()
    const preview = selectLibraryClearTargets(rows as never, { scope: 'all', bundledKeys: new Set() })
    expect(index.summary.cleanupCandidates).toBe(preview.deletable.length)
    expect(index.summary.cleanupCandidates).toBe(2)
  })
})

describe('getCardWallIndex 档位与可清理候选（R16）', () => {
  const cardRow = (id: string, cardKey: string, tags: string[] | null, extra: Record<string, unknown> = {}) => row({
    id,
    tags: tags ? JSON.stringify(tags) : null,
    profile: JSON.stringify({
      cardKey,
      personaSeed: { scenarioCard: { cardKey } },
      storyPool: [{ id: 'story-1', title: '故事', goalSeed: { expectPlan: true } }],
    }),
    ...extra,
  })

  it('tier：tags 档位码优先；tags 缺失时 golden 卡号可回推；frontier 卡号不误判；无档位不编造', async () => {
    repoMock.findProfilesForCardWall.mockResolvedValue([
      cardRow('p-tags', 'golden-E03-catti-ce-only', ['golden-100', 'E', 'mastery']),
      cardRow('p-key', 'golden-B14-c-pointer', null),
      cardRow('p-frontier', 'frontier-F02', ['frontier-100', 'F1', 'repair']),
      cardRow('p-none', 'vl-12345678', null),
    ])
    const index = await getCardWallIndex()
    const tierById = Object.fromEntries(index.cards.map((c) => [c.profileId, c.tier]))
    expect(tierById).toEqual({ 'p-tags': 'E', 'p-key': 'B', 'p-frontier': 'F1', 'p-none': '' })
  })

  it('cleanupCandidates：只数无实例、非预置、非 builtin 的身份卡', async () => {
    repoMock.findProfilesForCardWall.mockResolvedValue([
      cardRow('p-clean', 'golden-A01-clean', ['golden-100', 'A']),
      cardRow('p-derived', 'golden-A02-derived', ['golden-100', 'A']),
      cardRow('p-derived-instance', 'vl-derived', null, {
        userId: 'u-inst',
        profile: JSON.stringify({ cardKey: 'vl-derived', derivedFrom: { profileId: 'p-derived', name: '派生' } }),
      }),
      cardRow('p-preset', 'preset-1', null, { presetKey: 'preset-1' }),
      cardRow('p-builtin', 'builtin-1', null, { source: 'builtin' }),
    ])
    const index = await getCardWallIndex()
    expect(index.cards.map((c) => c.profileId).sort()).toEqual(['p-builtin', 'p-clean', 'p-derived', 'p-preset'])
    expect(index.summary.cleanupCandidates).toBe(1)
  })
})


describe('cloneCardsToLearners 不允许派生分诊哨兵', () => {
  it('triage 模板直接进派生入口也拒绝：不创建账号/实例，按 failed 逐项回报', async () => {
    repoMock.findProfilesForCardWall.mockResolvedValue([triageRow()])
    const out = await cloneCardsToLearners([{ profileId: 'p-triage' }])
    expect(out.created).toEqual([])
    expect(out.failed).toEqual([
      { profileId: 'p-triage', reason: '分诊守门样例不会生成学习路径，不能派生为普通虚拟学习者' },
    ])
  })
})
