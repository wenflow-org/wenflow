const findMany = jest.fn();
const learningPathFindUnique = jest.fn();
const sessionFindMany = jest.fn();
const conceptFindMany = jest.fn();
const projectionFindUnique = jest.fn();
const getBeliefs = jest.fn();
const applyObservations = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    learner_evidence: { findMany },
    learning_paths: { findUnique: learningPathFindUnique },
    teaching_sessions: { findMany: sessionFindMany },
    concepts: { findMany: conceptFindMany },
    learner_projections: { findUnique: projectionFindUnique },
  },
}));
jest.mock('../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../concept-belief.service', () => {
  const actual = jest.requireActual('../concept-belief.service');
  return { ...actual, conceptBeliefService: { getBeliefs, applyObservations } };
});

import { BKT_PARAM_TIERS, DEFAULT_BKT_PARAMS } from '../concept-belief.service';
import {
  TRANSFER_EVIDENCE_BKT_MIN_CONFIDENCE,
  applyActiveTransferEvidenceToBeliefs,
  buildTransferEvidenceDigestEntries,
  hasUnavailableTransferEvidenceJobs,
  selectTransferEvidenceBktObservations,
} from '../transfer-evidence-bkt';

const PATH_LINKS = [
  { taskId: 'task-1', linkedKCs: ['kc-1a', 'kc-1b'] },
  { taskId: 'task-2', linkedKCs: ['kc-1b'] },
];
function pathTemplate(links: unknown[] = PATH_LINKS): string {
  return JSON.stringify({ kcAnnotation: { taskKcLinks: links } });
}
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
      taskId: 'task-1',
      ...overrides,
    }),
  };
}
const ledgerEntry = (evidenceId: string, conceptKey = 'k') => ({
  evidenceId, conceptKey, observed: true, tier: 'medium', params: DEFAULT_BKT_PARAMS, appliedAt: '', pKnowLBefore: 0.3, pKnowLAfter: 0.5,
});

describe('transfer-evidence-bkt: evidence → BKT reducer（通用）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    findMany.mockResolvedValue([]);
    getBeliefs.mockResolvedValue(null);
    learningPathFindUnique.mockResolvedValue({ aiPromptTemplate: pathTemplate() });
    sessionFindMany.mockResolvedValue([{ id: 'sess-1', taskId: 'task-1' }]);
    conceptFindMany.mockResolvedValue([
      { id: 'cpt-1a', canonicalLabel: '向量线性组合是系数乘箭头再相加', level: 'kc' },
      { id: 'cpt-1b', canonicalLabel: '秩等于向量组中独立方向的个数', level: 'kc' },
    ]);
    projectionFindUnique.mockResolvedValue(null);
    applyObservations.mockImplementation(async (_u: string, _p: string, observations: Array<{ evidenceId: string }>, options?: { reconcileEvidenceIds?: string[] }) => {
      const ids = options?.reconcileEvidenceIds ?? observations.map((o) => o.evidenceId);
      return {
        appliedEvidenceIds: ids,
        appliedEvidenceLedger: ids.map((id) => ({ evidenceId: id, conceptKey: 'k', observed: true, tier: 'medium', params: DEFAULT_BKT_PARAMS, appliedAt: '', pKnowLBefore: 0.3, pKnowLAfter: 0.5 })),
        beliefs: {},
      };
    });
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
    // 纯选择器（不带 scope）：只做字段/结构过滤与 name→key 映射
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
    const first = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', pathId: 'lp1', evidenceType: 'transfer:evidence' },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: { id: true, payload: true, taskId: true, sessionId: true, recordClass: true },
    });
    expect(applyObservations).toHaveBeenCalledTimes(1);
    const passed = applyObservations.mock.calls[0][2] as Array<Record<string, unknown>>;
    expect(passed).toEqual([expect.objectContaining({
      evidenceId: 'lev-1', conceptKey: '向量线性组合是系数乘箭头再相加', observed: true, tier: 'medium', params: DEFAULT_BKT_PARAMS,
    })]);
    expect(applyObservations.mock.calls[0][3]).toEqual({ reconcileEvidenceIds: ['lev-1'] });
    expect(first).toMatchObject({ rowsScanned: 2, eligible: 1, alreadyApplied: 0, newlyApplied: 1, rolledBack: 0, beliefsCreatedOrUpdated: true });

    getBeliefs.mockResolvedValue({ appliedEvidenceIds: ['lev-1'], appliedEvidenceLedger: [ledgerEntry('lev-1')], beliefs: {} });
    applyObservations.mockClear();
    const second = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(applyObservations).not.toHaveBeenCalled();
    expect(second).toMatchObject({ rowsScanned: 2, eligible: 1, alreadyApplied: 1, newlyApplied: 0, rolledBack: 0, beliefsCreatedOrUpdated: false });
  });

  it('已应用部分 evidence 时只把未应用的传给 BKT（不重复加观测）', async () => {
    findMany.mockResolvedValue([evidence('lev-1'), evidence('lev-2')]);
    getBeliefs.mockResolvedValue({ appliedEvidenceIds: ['lev-1'], appliedEvidenceLedger: [ledgerEntry('lev-1')], beliefs: {} });
    const res = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(applyObservations).toHaveBeenCalledWith('u1', 'lp1', [expect.objectContaining({ evidenceId: 'lev-2' })], { reconcileEvidenceIds: ['lev-1', 'lev-2'] });
    expect(res).toMatchObject({ eligible: 2, alreadyApplied: 1, newlyApplied: 1, rolledBack: 0 });
  });

  it('无 eligible evidence 不写 beliefs；写入失败返回新建 0 但保持结果（由 review fail-open）', async () => {
    findMany.mockResolvedValue([evidence('lev-cued', { independent: false })]);
    const none = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(applyObservations).not.toHaveBeenCalled();
    expect(none).toMatchObject({ eligible: 0, newlyApplied: 0 });

    findMany.mockResolvedValue([evidence('lev-3')]);
    getBeliefs.mockResolvedValue(null);
    applyObservations.mockResolvedValue(null);
    const failed = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(failed).toMatchObject({ eligible: 1, newlyApplied: 0, rolledBack: 0, beliefsCreatedOrUpdated: false });
  });

  it('同一 learner message + KC 的多 criterion 行只产 1 个 BKT observation（far > near；账本只记代表行）', async () => {
    const rows = [
      evidence('lev-c1', { quote: { messageId: 777 }, kcId: 'kc-1b', kcName: '秩等于向量组中独立方向的个数', level: 'near', confidence: 0.85 }),
      evidence('lev-c2', { quote: { messageId: 777 }, kcId: 'kc-1b', kcName: '秩等于向量组中独立方向的个数', level: 'far', confidence: 0.80 }),
      evidence('lev-other', { quote: { messageId: 777 }, kcId: 'kc-1a', level: 'near', confidence: 0.80 }),
    ];
    const sel = selectTransferEvidenceBktObservations(rows);
    expect(sel.observations.map((o) => o.evidenceId)).toEqual(['lev-c2', 'lev-other']);
    expect(sel.skippedReasons).toMatchObject({ 'duplicate-message-kc': 1 });

    findMany.mockResolvedValue(rows);
    const res = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(res).toMatchObject({ rowsScanned: 3, eligible: 2, newlyApplied: 2 });
    expect(applyObservations).toHaveBeenCalledTimes(1);
    const passed = applyObservations.mock.calls[0][2] as Array<{ evidenceId: string }>;
    expect(passed.map((o) => o.evidenceId)).toEqual(['lev-c2', 'lev-other']);

    getBeliefs.mockResolvedValue({ appliedEvidenceIds: ['lev-c2', 'lev-other'], appliedEvidenceLedger: [ledgerEntry('lev-c2'), ledgerEntry('lev-other')], beliefs: {} });
    applyObservations.mockClear();
    const replay = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(replay).toMatchObject({ alreadyApplied: 2, newlyApplied: 0, rolledBack: 0 });
    expect(applyObservations).not.toHaveBeenCalled();
  });

  it('scope 校验：hub/concept 永不获 BKT；未开 task、非 taskKcLinks、概念身份冲突均跳过', async () => {
    // hub：kcName 命中 level=concept 的概念
    conceptFindMany.mockResolvedValueOnce([{ id: 'cpt-hub', canonicalLabel: '向量线性组合是系数乘箭头再相加', level: 'concept' }]);
    findMany.mockResolvedValue([evidence('lev-hub')]);
    const hub = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(hub).toMatchObject({ eligible: 0, skippedReasons: { 'hub-concept': 1 } });
    expect(applyObservations).not.toHaveBeenCalled();

    // 未开 task：没有 active/completed teaching_session
    sessionFindMany.mockResolvedValueOnce([]);
    findMany.mockResolvedValue([evidence('lev-unopened')]);
    const unopened = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(unopened).toMatchObject({ eligible: 0, skippedReasons: { 'task-not-opened': 1 } });

    // kcId 不在 taskKcLinks
    findMany.mockResolvedValue([evidence('lev-unlinked', { kcId: 'kc-zzz' })]);
    const unlinked = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(unlinked).toMatchObject({ eligible: 0, skippedReasons: { 'kc-not-linked-to-task': 1 } });

    // task 自己的链接严格生效：task-2 只链接 kc-1b（同 path 并集含 kc-1a 也不算）
    sessionFindMany.mockResolvedValueOnce([{ id: 'sess-2', taskId: 'task-2' }]);
    findMany.mockResolvedValue([
      evidence('lev-t2-a', { taskId: 'task-2', kcId: 'kc-1a' }),
      evidence('lev-t2-b', { taskId: 'task-2', kcId: 'kc-1b', kcName: '秩等于向量组中独立方向的个数' }),
    ]);
    const strict = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(strict).toMatchObject({ eligible: 1, skippedReasons: { 'kc-not-linked-to-task': 1 } });
    const strictPassed = applyObservations.mock.calls.at(-1)![2] as Array<{ evidenceId: string }>;
    expect(strictPassed.map((o) => o.evidenceId)).toEqual(['lev-t2-b']);

    // task 自身没有链接记录（如 demo/重映射 taskId）→ 回退同 path 的 taskKcLinks 并集
    sessionFindMany.mockResolvedValueOnce([{ id: 'sess-demo', taskId: 'task-demo' }]);
    findMany.mockResolvedValue([evidence('lev-demo', { taskId: 'task-demo' })]);
    const fallback = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(fallback).toMatchObject({ eligible: 1 });

    // path 完全没有 taskKcLinks → 一律不观测
    learningPathFindUnique.mockResolvedValueOnce({ aiPromptTemplate: pathTemplate([]) });
    findMany.mockResolvedValue([evidence('lev-nolinks')]);
    const noLinks = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(noLinks).toMatchObject({ eligible: 0, skippedReasons: { 'task-kc-links-missing': 1 } });

    // conceptId 与 kcName 指向不同概念 → 隔离不观测
    conceptFindMany.mockResolvedValueOnce([
      { id: 'cpt-1a', canonicalLabel: '向量线性组合是系数乘箭头再相加', level: 'kc' },
      { id: 'cpt-2x', canonicalLabel: '另一个概念', level: 'kc' },
    ]);
    findMany.mockResolvedValue([evidence('lev-conflict', { conceptId: 'cpt-2x' })]);
    const conflict = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(conflict).toMatchObject({ eligible: 0, skippedReasons: { 'concept-identity-conflict': 1 } });
  });

  it('conceptId→conceptKey 反查：直接命中 canonical concepts 行时用 canonicalLabel 作 conceptKey', async () => {
    conceptFindMany.mockResolvedValue([{ id: 'cpt-canon', canonicalLabel: '规范概念键', level: 'kc' }]);
    findMany.mockResolvedValue([evidence('lev-canon', { conceptId: 'cpt-canon' })]);
    const res = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(res).toMatchObject({ eligible: 1, newlyApplied: 1 });
    const passed = applyObservations.mock.calls[0][2] as Array<{ conceptKey: string }>;
    expect(passed[0].conceptKey).toBe('规范概念键');
  });

  it('难度档位：只读 concept-load 缓存（LLM 判定）；缺档位走 medium', async () => {
    projectionFindUnique.mockResolvedValue({
      payload: JSON.stringify({ profiles: { hardkey: { label: '向量线性组合是系数乘箭头再相加', conceptKey: 'hardkey', difficultyBand: 'high', judgedAt: new Date().toISOString() } } }),
    });
    findMany.mockResolvedValue([evidence('lev-hard')]);
    await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    const passed = applyObservations.mock.calls.at(-1)![2] as Array<{ tier: string; params: unknown }>;
    expect(passed[0]).toMatchObject({ tier: 'hard', params: BKT_PARAM_TIERS.hard });
    expect(projectionFindUnique).toHaveBeenCalledWith({ where: { projectionKey: 'concept-load-profiles-v1:u1' }, select: { payload: true } });
  });

  it('负证据：correct=false + wrongConcept 产 observed:false；正负同 KC 冲突零观测；addressed/teacherInduced 不计', async () => {
    findMany.mockResolvedValue([evidence('lev-neg', { correct: false, wrongConcept: '把秩当作箭头个数', quote: { messageId: 900 } })]);
    const neg = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(neg).toMatchObject({ eligible: 1, newlyApplied: 1 });
    const negPassed = applyObservations.mock.calls.at(-1)![2] as Array<{ observed: boolean; evidenceId: string }>;
    expect(negPassed[0]).toMatchObject({ evidenceId: 'lev-neg', observed: false });

    applyObservations.mockClear();
    findMany.mockResolvedValue([
      evidence('lev-pos', { quote: { messageId: 901 } }),
      evidence('lev-neg2', { correct: false, wrongConcept: '把秩当作箭头个数', quote: { messageId: 902 } }),
    ]);
    const conflict = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(conflict).toMatchObject({ eligible: 0, skippedReasons: { 'conflicting-polarity': 2 } });
    expect(applyObservations).not.toHaveBeenCalled();

    findMany.mockResolvedValue([
      evidence('lev-addressed', { correct: false, wrongConcept: '旧误解', repairStatus: 'addressed' }),
      evidence('lev-teacher', { correct: false, wrongConcept: '教师诱导', teacherInduced: true }),
      evidence('lev-bare-neg', { correct: false, wrongConcept: '   ' }),
    ]);
    const skipped = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(skipped).toMatchObject({
      eligible: 0,
      skippedReasons: { 'wrong-concept-addressed': 1, 'teacher-induced-wrong': 1, 'negative-without-wrong-concept': 1 },
    });
  });

  it('evidence 被重判（superseded/cued）后撤销已应用 BKT 并返回 rolledBack/reconciledEvidenceIds', async () => {
    findMany.mockResolvedValue([
      evidence('lev-1', { quote: { messageId: 1 } }),
      evidence('lev-2', { quote: { messageId: 2 }, status: 'superseded' }),
    ]);
    getBeliefs.mockResolvedValue({
      appliedEvidenceIds: ['lev-1', 'lev-2'],
      appliedEvidenceLedger: [ledgerEntry('lev-1'), ledgerEntry('lev-2')],
      beliefs: {},
    });
    const res = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(res).toMatchObject({ eligible: 1, alreadyApplied: 1, newlyApplied: 0, rolledBack: 1, reconciledEvidenceIds: ['lev-2'], beliefsCreatedOrUpdated: true });
    expect(applyObservations).toHaveBeenCalledWith('u1', 'lp1', [], { reconcileEvidenceIds: ['lev-1'] });

    // 全部 evidence 都不再 eligible：仍要读账本并撤销
    applyObservations.mockClear();
    getBeliefs.mockResolvedValue({ appliedEvidenceIds: ['lev-2'], appliedEvidenceLedger: [ledgerEntry('lev-2')], beliefs: {} });
    findMany.mockResolvedValue([evidence('lev-2', { quote: { messageId: 2 }, status: 'disputed' })]);
    const allGone = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(allGone).toMatchObject({ eligible: 0, rolledBack: 1, reconciledEvidenceIds: ['lev-2'], beliefsCreatedOrUpdated: true });
    expect(applyObservations).toHaveBeenCalledWith('u1', 'lp1', [], { reconcileEvidenceIds: [] });

    // 旧版 appliedEvidenceIds 无明细账本 → 不能精确撤销，保留以防重复计数并如实回报
    applyObservations.mockClear();
    getBeliefs.mockResolvedValue({ appliedEvidenceIds: ['legacy-1'], beliefs: {} });
    findMany.mockResolvedValue([evidence('lev-new', { quote: { messageId: 3 } })]);
    const legacy = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(legacy).toMatchObject({ newlyApplied: 1, rolledBack: 0, unreconcilableEvidenceIds: ['legacy-1'] });
  });

  it('recordClass 非 evidence 的行不参与；scope 校验读失败 → fail-open 跳过本轮且不撤销', async () => {
    findMany.mockResolvedValue([{ ...evidence('lev-artifact'), recordClass: 'artifact' }]);
    const artifact = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(artifact).toMatchObject({ eligible: 0, skippedReasons: { 'record-class-not-evidence': 1 } });

    findMany.mockResolvedValue([evidence('lev-1')]);
    learningPathFindUnique.mockRejectedValueOnce(new Error('db down'));
    const unavailable = await applyActiveTransferEvidenceToBeliefs('u1', 'lp1');
    expect(unavailable).toMatchObject({ eligible: 0, skippedReasons: { 'scope-validation-unavailable': 1 } });
    expect(applyObservations).not.toHaveBeenCalled();
  });
});

describe('C4 evidenceDigest 纯投影（只取 active + recordClass=evidence）', () => {
  it('只收 active 行；needs_review/disputed/superseded 与 recordClass!=evidence 排除；字段透传含负证据', () => {
    const activePayload = JSON.stringify({
      status: 'active', kcId: 'kc-1a', conceptId: 'cpt-1', kcName: 'x', level: 'far', independence: 'spontaneous',
      correct: true, wrongConcept: null, quote: { messageId: 102, start: 0, end: 5, sha256: 'abc', text: 'hello' },
      truthCardVersion: 'tc-1', taskId: 'task-1', sessionId: 'sess-1',
    });
    const rows = [
      { id: 'ev1', recordClass: 'evidence', occurredAt: new Date('2026-12-20T01:00:00.000Z'), payload: activePayload },
      {
        id: 'ev-neg', recordClass: 'evidence', occurredAt: '2026-12-20T01:01:00.000Z',
        payload: JSON.stringify({ status: 'active', kcId: 'kc-1b', conceptId: null, level: 'near', independence: 'spontaneous', correct: false, wrongConcept: '错误概念', truthCardVersion: 2 }),
      },
      { id: 'ev-draft', recordClass: 'evidence', payload: JSON.stringify({ status: 'needs_review', kcId: 'kc-1a', level: 'far', independence: 'spontaneous' }) },
      { id: 'ev-disputed', recordClass: 'evidence', payload: JSON.stringify({ status: 'disputed', kcId: 'kc-1a' }) },
      { id: 'ev-superseded', recordClass: 'evidence', payload: JSON.stringify({ status: 'superseded', kcId: 'kc-1a' }) },
      { id: 'ev-artifact', recordClass: 'artifact', payload: activePayload },
      { id: 'ev-event', recordClass: 'event', payload: activePayload },
      { id: 'ev-bad', payload: 'not-json' },
    ];
    const digest = buildTransferEvidenceDigestEntries(rows);
    expect(digest.map((d) => d.evidenceId)).toEqual(['ev1', 'ev-neg']);
    expect(digest[0]).toMatchObject({
      evidenceId: 'ev1', kcId: 'kc-1a', conceptId: 'cpt-1', taskId: 'task-1', sessionId: 'sess-1',
      level: 'far', independence: 'spontaneous', correct: true, wrongConcept: null, status: 'active',
      occurredAt: '2026-12-20T01:00:00.000Z', truthCardVersion: 'tc-1',
      quote: { messageId: 102, start: 0, end: 5, sha256: 'abc', text: 'hello' },
    });
    expect(digest[1]).toMatchObject({
      evidenceId: 'ev-neg', correct: false, wrongConcept: '错误概念', level: 'near', independence: 'spontaneous',
      taskId: null, sessionId: null, quote: null, truthCardVersion: 2,
    });
    // 迁移前的旧行（无 recordClass）按兼容口径接受；不因迁移窗口丢已 active 的证据
    expect(buildTransferEvidenceDigestEntries([{ id: 'ev-legacy', payload: activePayload }]).map((d) => d.evidenceId)).toEqual(['ev-legacy']);
  });
});

describe('C8 evidenceUnavailable：pending/failed job 表示评测未完成（不是没学会）', () => {
  it('pending/failed → true；全部 completed / 空 / 坏 payload → false', () => {
    expect(hasUnavailableTransferEvidenceJobs([JSON.stringify({ status: 'completed' }), JSON.stringify({ status: 'pending' })])).toBe(true);
    expect(hasUnavailableTransferEvidenceJobs([JSON.stringify({ status: 'failed' })])).toBe(true);
    expect(hasUnavailableTransferEvidenceJobs([JSON.stringify({ status: 'completed' }), JSON.stringify({ status: 'judging' })])).toBe(false);
    expect(hasUnavailableTransferEvidenceJobs(['not-json', null, undefined, JSON.stringify({ status: 'completed' })])).toBe(false);
    expect(hasUnavailableTransferEvidenceJobs([])).toBe(false);
  });
});
