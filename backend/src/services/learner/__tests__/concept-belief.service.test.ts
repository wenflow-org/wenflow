const findUnique = jest.fn()
const create = jest.fn()
const updateMany = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { learner_projections: { findUnique, create, updateMany } },
}))
jest.mock('../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))

import {
  updateBelief,
  conceptBeliefService,
  beliefProjectionKey,
  DEFAULT_BKT_PARAMS,
  BKT_PARAM_TIERS,
  validateBktParams,
} from '../concept-belief.service'

describe('concept-belief.service (BKT, 零训练)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    create.mockResolvedValue({})
    updateMany.mockResolvedValue({ count: 1 })
  })

  it('观测为“对”时 pKnowL 上升；为“错”时下降', () => {
    const up = updateBelief(0.3, true)
    const down = updateBelief(0.3, false)
    expect(up).toBeGreaterThan(0.3)
    expect(down).toBeLessThan(0.3)
    expect(up).toBeLessThanOrEqual(1)
    expect(down).toBeGreaterThanOrEqual(0)
  })

  it('重复“对”逐步收敛到高位，且不超过 1', () => {
    let p = DEFAULT_BKT_PARAMS.pL0
    for (let i = 0; i < 20; i += 1) p = updateBelief(p, true)
    expect(p).toBeGreaterThan(0.9)
    expect(p).toBeLessThanOrEqual(1)
  })

  it('applyObservations 用 pL0 初始化新概念并落库', async () => {
    findUnique.mockResolvedValue(null)
    const payload = await conceptBeliefService.applyObservations('u1', 'lp1', [
      { conceptKey: 'c1', observed: true },
      { conceptKey: 'c2', observed: false },
    ])
    expect(payload?.beliefs.c1.pKnowL).toBeGreaterThan(DEFAULT_BKT_PARAMS.pL0)
    expect(payload?.beliefs.c2.pKnowL).toBeLessThanOrEqual(DEFAULT_BKT_PARAMS.pL0)
    expect(payload?.beliefs.c1.observations).toBe(1)
    // 2026-10-24：首建走 create（带唯一 projectionKey），不再是 upsert
    const call = create.mock.calls.at(-1)![0]
    expect(call.data.projectionKey).toBe(beliefProjectionKey('u1', 'lp1'))
    expect(call.data.scope).toBe('beliefs')
  })

  it('读取已有信念后在其上继续更新', async () => {
    findUnique.mockResolvedValue({
      version: 7,
      payload: JSON.stringify({ schemaVersion: 'learner-concept-beliefs-v1', pathId: 'lp1', params: DEFAULT_BKT_PARAMS, beliefs: { c1: { pKnowL: 0.8, observations: 3, lastObservedAt: '' } } }),
    })
    const payload = await conceptBeliefService.applyObservations('u1', 'lp1', [{ conceptKey: 'c1', observed: false }])
    expect(payload?.beliefs.c1.observations).toBe(4)
    expect(payload?.beliefs.c1.pKnowL).toBeLessThan(0.8)
    // 乐观锁：以读取到的 version 为条件更新
    const call = updateMany.mock.calls.at(-1)![0]
    expect(call.where).toEqual({ projectionKey: beliefProjectionKey('u1', 'lp1'), version: 7 })
  })

  it('乐观锁 miss（version 已被并发方推进）→ 重读重放并写回', async () => {
    const rowPayload = (observations: number) => JSON.stringify({
      schemaVersion: 'learner-concept-beliefs-v1', pathId: 'lp1', params: DEFAULT_BKT_PARAMS,
      beliefs: { c1: { pKnowL: 0.5, observations, lastObservedAt: '' } },
    })
    findUnique
      .mockResolvedValueOnce({ version: 7, payload: rowPayload(3) })
      .mockResolvedValueOnce({ version: 8, payload: rowPayload(4) })
    updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })

    const payload = await conceptBeliefService.applyObservations('u1', 'lp1', [{ conceptKey: 'c1', observed: true }])
    // 第二次尝试以新 version 为条件，且基于重读到的 observations=4 继续累加
    expect(payload?.beliefs.c1.observations).toBe(5)
    expect(updateMany).toHaveBeenCalledTimes(2)
    expect(updateMany.mock.calls[1][0].where).toEqual({ projectionKey: beliefProjectionKey('u1', 'lp1'), version: 8 })
  })
})

describe('BKT 参数约束（审计 §4.2(3)：此前既未拟合、也未校验）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    create.mockResolvedValue({})
    updateMany.mockResolvedValue({ count: 1 })
  })

  it('全部分档参数都满足经典约束（pG<0.3、pS≤0.1、pG+pS<1、各值在 0-1）', () => {
    for (const [tier, params] of Object.entries(BKT_PARAM_TIERS)) {
      expect(validateBktParams(params, tier)).toEqual([])
    }
  })

  it('违规参数会被点名（pG 0.35 / pS 0.15 的旧 hard 档就是反例）', () => {
    const issues = validateBktParams({ pL0: 0.2, pT: 0.1, pG: 0.35, pS: 0.15 }, 'legacy-hard')
    expect(issues.join('｜')).toContain('pG≥0.3')
    expect(issues.join('｜')).toContain('pS>0.1')
  })

  it('evidenceId 幂等：同一 evidenceId 只应用一次，重放不写新版本、不增 observations', async () => {
    findUnique.mockResolvedValue(null);
    const first = await conceptBeliefService.applyObservations('u1', 'lp1', [
      { conceptKey: 'c1', observed: true, evidenceId: 'lev-e1' },
    ]);
    expect(first?.appliedEvidenceIds).toEqual(['lev-e1']);
    expect(first?.beliefs.c1.observations).toBe(1);
    const created = create.mock.calls[0][0].data.payload;
    expect(JSON.parse(created).appliedEvidenceIds).toEqual(['lev-e1']);

    findUnique.mockResolvedValue({ version: 1, payload: created });
    const replay = await conceptBeliefService.applyObservations('u1', 'lp1', [
      { conceptKey: 'c1', observed: true, evidenceId: 'lev-e1' },
    ]);
    expect(replay?.beliefs.c1.observations).toBe(1);
    expect(replay?.appliedEvidenceIds).toEqual(['lev-e1']);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('新 evidenceId 追加账本并推进 BKT；同一批重复 evidenceId 只算一次', async () => {
    findUnique.mockResolvedValue(null);
    const first = await conceptBeliefService.applyObservations('u1', 'lp1', [
      { conceptKey: 'c1', observed: true, evidenceId: 'lev-e1' },
    ]);
    const created = create.mock.calls[0][0].data.payload;
    findUnique.mockResolvedValue({ version: 1, payload: created });
    const next = await conceptBeliefService.applyObservations('u1', 'lp1', [
      { conceptKey: 'c1', observed: true, evidenceId: 'lev-e2' },
      { conceptKey: 'c1', observed: true, evidenceId: 'lev-e2' },
      { conceptKey: 'c1', observed: true, evidenceId: 'lev-e1' },
    ]);
    expect(next?.beliefs.c1.observations).toBe(2);
    expect(next?.appliedEvidenceIds).toEqual(['lev-e1', 'lev-e2']);
    expect(next?.beliefs.c1.pKnowL).toBeGreaterThan(first!.beliefs.c1.pKnowL);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
})
