const findMany = jest.fn();
const getBeliefs = jest.fn();
const applyObservations = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { learner_evidence: { findMany } },
}));
jest.mock('../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../concept-belief.service', () => ({
  conceptBeliefService: { getBeliefs, applyObservations },
}));

import {
  TRANSFER_EVIDENCE_BKT_MIN_CONFIDENCE,
  applyActiveTransferEvidenceToBeliefs,
  selectTransferEvidenceBktObservations,
} from '../transfer-evidence-bkt';

function evidence(id: string, overrides: Record<string, unknown> = {}): { id: string; payload: string } {
  return {
    id,
    payload: JSON.stringify({
      status: 'active',
      truthCardSourceStatus: 'verified',
      independent: true,
      correct: true,
      level: 'far',
      confidence: 0.86,
      wrongConcept: null,
      kcName: '向量线性组合是系数乘箭头再相加',
      kcId: 'kc-1a',
      ...overrides,
    }),
  };
}

describe('transfer-evidence-bkt: evidence → BKT reducer（通用）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    findMany.mockResolvedValue([]);
    getBeliefs.mockResolvedValue(null);
    applyObservations.mockImplementation(async (_u: string, _p: string, observations: Array<{ evidenceId: string }>) => ({
      appliedEvidenceIds: observations.map((o) => o.evidenceId),
      beliefs: {},
    }));
  });

  it('只选 verified/active/independent/correct/near·far/conf≥.70/无 wrongConcept，映射 kcName→conceptKey', () => {
    const rows = [
      evidence('lev-ok1'),
      evidence('lev-ok2', { level: 'near', kcName: '秩等于向量组中独立方向的个数' }),
      evidence('lev-cued', { independent: false, independence: 'cued' }),
      evidence('lev-needs-review', { status: 'needs_review' }),
      evidence('lev-draft', { truthCardSourceStatus: 'draft' }),
      evidence('lev-wrong', { wrongConcept: '把秩当作箭头个数' }),
      evidence('lev-lowconf', { confidence: 0.69 }),
      evidence('lev-restate', { level: 'restate' }),
      evidence('lev-nokc', { kcName: '   ' }),
      evidence('lev-ok1'),
      { id: 'lev-bad', payload: 'not-json' },
    ];
    const sel = selectTransferEvidenceBktObservations(rows);
    expect(sel.observations).toEqual([
      { evidenceId: 'lev-ok1', conceptKey: '向量线性组合是系数乘箭头再相加', observed: true },
      { evidenceId: 'lev-ok2', conceptKey: '秩等于向量组中独立方向的个数', observed: true },
    ]);
    expect(sel.skippedReasons).toMatchObject({
      'not-independent': 1, 'not-active': 1, 'truthcard-not-verified': 1, 'wrong-concept': 1,
      'confidence-below-threshold': 1, 'level-not-transfer': 1, 'missing-concept-key': 1,
      'duplicate-evidence-id': 1, 'invalid-payload': 1,
    });
    expect(TRANSFER_EVIDENCE_BKT_MIN_CONFIDENCE).toBe(0.7);
  });

  it('读取 transfer:evidence 并只把新 evidenceId 应用一次（重复调用不再 applyObservations）', async () => {
    findMany.mockResolvedValue([evidence('lev-1'), evidence('lev-2', { independent: false })]);
    getBeliefs.mockResolvedValue(null);
    const first = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', pathId: 'lp1', evidenceType: 'transfer:evidence' },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: { id: true, payload: true },
    });
    expect(applyObservations).toHaveBeenCalledTimes(1);
    expect(applyObservations).toHaveBeenCalledWith('u1', 'lp1', [
      { evidenceId: 'lev-1', conceptKey: '向量线性组合是系数乘箭头再相加', observed: true },
    ]);
    expect(first).toMatchObject({ rowsScanned: 2, eligible: 1, alreadyApplied: 0, newlyApplied: 1, beliefsCreatedOrUpdated: true });

    // 账本已有 lev-1：重复 review 直接返回，不再调用 BKT 写入
    getBeliefs.mockResolvedValue({ appliedEvidenceIds: ['lev-1'], beliefs: {} });
    applyObservations.mockClear();
    const second = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(applyObservations).not.toHaveBeenCalled();
    expect(second).toMatchObject({ rowsScanned: 2, eligible: 1, alreadyApplied: 1, newlyApplied: 0, beliefsCreatedOrUpdated: false });
  });

  it('已应用部分 evidence 时只把未应用的传给 BKT（不重复加观测）', async () => {
    findMany.mockResolvedValue([evidence('lev-1'), evidence('lev-2')]);
    getBeliefs.mockResolvedValue({ appliedEvidenceIds: ['lev-1'], beliefs: {} });
    const res = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(applyObservations).toHaveBeenCalledWith('u1', 'lp1', [
      { evidenceId: 'lev-2', conceptKey: '向量线性组合是系数乘箭头再相加', observed: true },
    ]);
    expect(res).toMatchObject({ eligible: 2, alreadyApplied: 1, newlyApplied: 1 });
  });

  it('无 eligible evidence 不读/不写 beliefs；写入失败返回新建 0 但保持结果（由 review fail-open）', async () => {
    findMany.mockResolvedValue([evidence('lev-cued', { independent: false })]);
    const none = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(getBeliefs).not.toHaveBeenCalled();
    expect(applyObservations).not.toHaveBeenCalled();
    expect(none).toMatchObject({ eligible: 0, newlyApplied: 0 });

    findMany.mockResolvedValue([evidence('lev-3')]);
    getBeliefs.mockResolvedValue(null);
    applyObservations.mockResolvedValue(null);
    const failed = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(failed).toMatchObject({ eligible: 1, newlyApplied: 0, beliefsCreatedOrUpdated: false });
  });

  it('同一 learner message + KC 的多 criterion 行只产 1 个 BKT observation（far > near；账本只记代表行）', async () => {
    const rows = [
      evidence('lev-c1', { quote: { messageId: 777 }, kcId: 'kc-1b', level: 'near', confidence: 0.85 }),
      evidence('lev-c2', { quote: { messageId: 777 }, kcId: 'kc-1b', level: 'far', confidence: 0.80 }),
      evidence('lev-other', { quote: { messageId: 777 }, kcId: 'kc-1a', level: 'near', confidence: 0.80 }),
    ];
    const sel = selectTransferEvidenceBktObservations(rows);
    expect(sel.observations.map((o) => o.evidenceId)).toEqual(['lev-c2', 'lev-other']);
    expect(sel.skippedReasons).toMatchObject({ 'duplicate-message-kc': 1 });

    findMany.mockResolvedValue(rows);
    getBeliefs.mockResolvedValue(null);
    const res = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(res).toMatchObject({ rowsScanned: 3, eligible: 2, newlyApplied: 2 });
    expect(applyObservations).toHaveBeenCalledTimes(1);
    const passed = applyObservations.mock.calls[0][2] as Array<{ evidenceId: string }>;
    expect(passed.map((o) => o.evidenceId)).toEqual(['lev-c2', 'lev-other']);

    getBeliefs.mockResolvedValue({ appliedEvidenceIds: ['lev-c2', 'lev-other'], beliefs: {} });
    applyObservations.mockClear();
    const replay = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(replay).toMatchObject({ alreadyApplied: 2, newlyApplied: 0 });
    expect(applyObservations).not.toHaveBeenCalled();
  });
});
