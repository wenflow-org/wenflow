import {
  buildEmergentCandidateFeed,
  captureEmergentKcCandidatesForSession,
  selectEmergentCandidatesForFeed,
  selectEmergentCandidatesForFeedFromRows,
  EMERGENT_KC_CANDIDATE_SCHEMA,
  type ExtractEmergentCandidatesArgs,
} from '../emergent-kc-candidates';
import { createHash } from 'node:crypto';
import prisma from '../../../config/database';

jest.mock('../../../config/database', () => {
  const learner_evidence = { upsert: jest.fn().mockResolvedValue({}), deleteMany: jest.fn().mockResolvedValue({ count: 0 }), create: jest.fn().mockResolvedValue({}) };
  return {
    __esModule: true,
    default: {
      learner_evidence,
      $transaction: jest.fn(async (arg: unknown) => {
        if (typeof arg === 'function') return (arg as (tx: unknown) => Promise<unknown>)({ learner_evidence });
        return Promise.all(arg as Promise<unknown>[]);
      }),
    },
  };
});

const baseArgs = (over: Partial<ExtractEmergentCandidatesArgs> = {}): ExtractEmergentCandidatesArgs => ({
  session: { id: 'sess-1', userId: 'u-1', learningPathId: 'path-1', taskId: 'task-1', mode: 'tutor' },
  lessonContract: { coreKcs: [{ kcId: 'kc-1', name: '原计划KC' }] },
  context: { taskKcs: [{ kcId: 'kc-1', name: '原计划KC' }] },
  knowledgeState: [],
  wrapup: { summary: { knowledgeItems: [] } },
  parkingLot: [],
  messages: [],
  occurredAt: new Date('2026-12-20T08:00:00.000Z'),
  ...over,
});

const semanticCandidate = (over: Record<string, unknown> = {}) => ({
  label: '迎角改变流场的因果顺序', claim: '先有迎角改变流场，速度差和压强差才跟着出现',
  kind: 'new_knowledge_point', source: 'learner_summary', actor: 'learner', evidenceMessageId: 501,
  quote: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现', quoteSource: 'learner_message',
  relation: 'new_claim', novelty: 'novel', relevance: 'next_stage', anchorKc: '原计划KC', confidence: 0.86, rationale: '新的因果理解',
  ...over,
});

describe('emergent KC candidates — semantic capture (2026-12-20)', () => {
  const upsert = prisma.learner_evidence.upsert as jest.Mock;
  const deleteMany = prisma.learner_evidence.deleteMany as jest.Mock;
  beforeEach(() => { upsert.mockClear(); deleteMany.mockClear(); });

  it('capture 使用语义抽取结果，并把模型分诊字段原样写入 ledger', async () => {
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, model: 'deepseek-v4.1-flash', candidates: [semanticCandidate()] });
    const args = baseArgs({
      messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }],
      knowledgeState: [{ name: '原计划KC', status: 'learning' }],
    });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor, extractionRunId: 'run-1' });
    expect(result.extractionMethod).toBe('llm');
    expect(result.extractionRunId).toBe('run-1');
    expect(result.model).toBe('deepseek-v4.1-flash');
    expect(result.candidates).toBe(1);
    expect(semanticExtractor).toHaveBeenCalledTimes(1);
    expect(semanticExtractor.mock.calls[0][0].baselineSignals).toMatchObject({ coreKcNames: ['原计划KC'] });
    // 代码不再用 status/progress<0.8 推导 stillLearning；原始 knowledgeState 原样交给模型。
    expect(semanticExtractor.mock.calls[0][0].baselineSignals.stillLearning).toEqual([]);
    expect(semanticExtractor.mock.calls[0][0].knowledgeState).toEqual([{ name: '原计划KC', status: 'learning' }]);
    expect(upsert).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(upsert.mock.calls[0][0].create.payload);
    expect(payload).toMatchObject({
      extractionRunId: 'run-1',
      schema: EMERGENT_KC_CANDIDATE_SCHEMA, label: '迎角改变流场的因果顺序', kind: 'new_knowledge_point', source: 'learner_summary', actor: 'learner',
      status: 'candidate', reviewStatus: 'unreviewed', relation: 'new_claim', novelty: 'novel', relevance: 'next_stage', anchorKc: '原计划KC', confidence: 0.86,
      extractionMethod: 'llm', model: 'deepseek-v4.1-flash', provenance: { messageId: 501, quoteSource: 'learner_message' },
    });
    expect(payload.sourceFlags).toEqual(expect.arrayContaining(['semantic:new_claim']));
    expect(upsert.mock.calls[0][0].create.confidence).toBe(0.86);
  });

  it('语义成功但候选无 quote / 重复 label 时不入账（不做规则补抽取）', async () => {
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [
      semanticCandidate({ quote: '' }),
      semanticCandidate(), semanticCandidate({ claim: '重复 label 的另一句' }),
    ] });
    const args = baseArgs({ messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }] });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor });
    expect(result.extractionMethod).toBe('llm');
    expect(result.candidates).toBe(1);
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('显式空判决（raw=0,accepted=0）是合法语义结论：清掉该 session 旧候选、不写新行', async () => {
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, candidates: [], rawCandidateCount: 0, droppedCandidateCount: 0 });
    const args = baseArgs({ knowledgeState: [{ name: '新知识点A', status: 'learning' }], messages: [{ id: 11, role: 'user', content: '最受启发的是：新知识点A的关键是看边界条件，而不是套公式。' }] });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor, extractionRunId: 'run-empty' });
    expect(result.extractionMethod).toBe('llm');
    expect(result.extractionStatus).toBe('empty');
    expect(result.extractionRunId).toBe('run-empty');
    expect(result.candidates).toBe(0);
    expect(upsert).not.toHaveBeenCalled();
    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany.mock.calls[0][0].where).toEqual({ userId: 'u-1', sessionId: 'sess-1', evidenceType: 'kc:emergent-candidate' });
  });

  it('有原始候选但全部被校验丢弃（all_dropped）：不当作空判决、不删旧集', async () => {
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, candidates: [], rawCandidateCount: 2, droppedCandidateCount: 2 });
    const result = await captureEmergentKcCandidatesForSession(baseArgs({ messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }] }), { semanticExtractor });
    expect(result.extractionStatus).toBe('all_dropped');
    expect(result.rawCandidateCount).toBe(2);
    expect(result.droppedCandidateCount).toBe(2);
    expect(result.candidates).toBe(0);
    expect(deleteMany).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('语义抽取失败：本次不产生候选、不回退规则抽取（设计原理：代码不做语义判断）', async () => {
    const semanticExtractor = jest.fn().mockRejectedValue(new Error('gateway down'));
    const args = baseArgs({
      knowledgeState: [{ name: '新知识点A', status: 'learning' }],
      messages: [{ id: 11, role: 'user', content: '最受启发的是：新知识点A的关键是看边界条件，而不是套公式。' }],
    });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor });
    expect(result.extractionMethod).toBe('unavailable');
    expect(result.extractionStatus).toBe('unavailable');
    expect(result.candidates).toBe(0);
    expect(result.written).toBe(0);
    expect(upsert).not.toHaveBeenCalled();
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('测试环境未注入抽取器 / skipSemantic：不触发真实 LLM，也不回退规则', async () => {
    const result = await captureEmergentKcCandidatesForSession(baseArgs({ knowledgeState: [{ name: '新知识点A', status: 'learning' }] }));
    expect(result.extractionMethod).toBe('unavailable');
    expect(result.candidates).toBe(0);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('最多收 MAX 3 条语义候选', async () => {
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [
      semanticCandidate({ label: '候选一', claim: '候选一' }),
      semanticCandidate({ label: '候选二', claim: '候选二' }),
      semanticCandidate({ label: '候选三', claim: '候选三' }),
      semanticCandidate({ label: '候选四', claim: '候选四' }),
    ] });
    const result = await captureEmergentKcCandidatesForSession(baseArgs({ messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }] }), { semanticExtractor });
    expect(result.candidates).toBe(3);
    expect(upsert).toHaveBeenCalledTimes(3);
  });
  it('重跑语义抽取成功且 label 漂移：同一 session 用最新成功候选集替换旧候选（按 eventId 身份，不做语义相似）', async () => {
    const args = baseArgs({ messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }] });
    const first = jest.fn().mockResolvedValue({ ok: true, model: 'm1', candidates: [semanticCandidate({ label: '旧说法' })] });
    await captureEmergentKcCandidatesForSession(args, { semanticExtractor: first, extractionRunId: 'run-old' });
    expect(upsert).toHaveBeenCalledTimes(1);
    const oldEventId = upsert.mock.calls[0][0].where.eventId_evidenceKey.eventId;
    upsert.mockClear(); deleteMany.mockClear();
    const second = jest.fn().mockResolvedValue({ ok: true, model: 'm2', candidates: [semanticCandidate({ label: '新说法' })] });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor: second, extractionRunId: 'run-new' });
    expect(result.extractionMethod).toBe('llm');
    expect(result.extractionRunId).toBe('run-new');
    expect(deleteMany).toHaveBeenCalledTimes(1);
    const where = deleteMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ userId: 'u-1', sessionId: 'sess-1', evidenceType: 'kc:emergent-candidate' });
    expect(where.eventId.notIn).toHaveLength(1);
    expect(where.eventId.notIn).not.toContain(oldEventId);
    expect(upsert).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(upsert.mock.calls[0][0].create.payload);
    expect(payload.label).toBe('新说法');
    expect(payload.extractionRunId).toBe('run-new');
  });

  it('已有候选后：显式空判决清空旧集；all_dropped/失败保留旧集（fail-open）', async () => {
    const args = baseArgs({ messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }] });
    const seed = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [semanticCandidate()] });
    await captureEmergentKcCandidatesForSession(args, { semanticExtractor: seed, extractionRunId: 'run-seed' });
    expect(upsert).toHaveBeenCalledTimes(1);
    upsert.mockClear(); deleteMany.mockClear();
    const empty = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [], rawCandidateCount: 0, droppedCandidateCount: 0 });
    const emptyRes = await captureEmergentKcCandidatesForSession(args, { semanticExtractor: empty, extractionRunId: 'run-empty' });
    expect(emptyRes.extractionStatus).toBe('empty');
    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(upsert).not.toHaveBeenCalled();
    deleteMany.mockClear();
    const dropped = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [], rawCandidateCount: 1, droppedCandidateCount: 1 });
    const droppedRes = await captureEmergentKcCandidatesForSession(args, { semanticExtractor: dropped, extractionRunId: 'run-drop' });
    expect(droppedRes.extractionStatus).toBe('all_dropped');
    expect(deleteMany).not.toHaveBeenCalled();
    const failed = jest.fn().mockRejectedValue(new Error('timeout'));
    const failedRes = await captureEmergentKcCandidatesForSession(args, { semanticExtractor: failed });
    expect(failedRes.extractionStatus).toBe('unavailable');
    expect(deleteMany).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

});

describe('emergent KC candidates — feed projection', () => {
  it('只收带可追溯原话（quote≥8）的候选；缺 quote 不进 feed；按 label 去重并截断', () => {
    const base = { schema: EMERGENT_KC_CANDIDATE_SCHEMA, candidateId: 'kcc_x', claim: 'c', kind: 'new_knowledge_point' as const, source: 'learner_summary' as const, actor: 'learner' as const, status: 'candidate' as const, reviewStatus: 'unreviewed' as const, createdAt: '2026-12-20T00:00:00Z' };
    const rows = [
      { payload: JSON.stringify({ ...base, candidateId: 'kcc_1', label: '候选一', provenance: { sessionId: 's', messageId: 1, quote: '一句话足够长的学习者原话引用', quoteSource: 'learner_message', quoteSha: 'x' }, relation: 'new_claim', novelty: 'novel', relevance: 'next_stage' }), taskId: 't' },
      { payload: JSON.stringify({ ...base, candidateId: 'kcc_1b', label: '候选一', provenance: { sessionId: 's', messageId: 2, quote: '另一句足够长的原话引用', quoteSource: 'learner_message', quoteSha: 'y' } }) },
      { payload: JSON.stringify({ ...base, candidateId: 'kcc_2', label: '无 quote', provenance: { sessionId: 's', messageId: null, quote: null, quoteSource: 'none', quoteSha: null } }) },
      { payload: JSON.stringify({ ...base, candidateId: 'kcc_3', label: '候选三', provenance: { sessionId: 's', messageId: 3, quote: '第三句足够长的原话引用', quoteSource: 'learner_message', quoteSha: 'z' }, relation: 'boundary', novelty: 'partial', relevance: 'next_lesson' }), taskId: 't' },
    ];
    const feed = buildEmergentCandidateFeed(rows);
    expect(feed.map((f) => f.label)).toEqual(['候选一', '候选三']);
    expect(feed[0]).toMatchObject({ relation: 'new_claim', novelty: 'novel', relevance: 'next_stage', taskId: 't' });
    expect(feed[1]).toMatchObject({ relation: 'boundary', novelty: 'partial', relevance: 'next_lesson' });
  });

  it('bad payload 跳过不抛错', () => {
    expect(buildEmergentCandidateFeed([{ payload: 'not-json' }, { payload: '{}' }, { payload: null }])).toEqual([]);
  });
});

describe('emergent KC candidates — triage-field-only feed selection (no code semantic heuristics)', () => {
  const item = (label: string, extra: Record<string, unknown> = {}) => ({
    candidateId: 'kcc_' + label.length, label, claim: label, kind: 'new_knowledge_point' as const, source: 'learner_summary' as const,
    quote: '这是一句足够长的学习者原话引用', messageId: 1, sessionId: 's', taskId: null, ...extra,
  });

  it('keeps valid triaged next_stage candidate even if its label overlaps existing baseline text', () => {
    const result = selectEmergentCandidatesForFeed([
      item('机翼先改变流场的因果顺序', { novelty: 'novel' as const, relation: 'new_claim' as const, relevance: 'next_stage' as const }),
    ], { allowedRelevance: ['next_stage'] });
    expect(result.candidates.map((c) => c.label)).toEqual(['机翼先改变流场的因果顺序']);
    expect(result.dropped).toEqual([]);
  });

  it('drops untriaged legacy rows (code cannot judge them) and semantic drops by model fields', () => {
    const result = selectEmergentCandidatesForFeed([
      item('旧未分诊候选'),
      item('复述', { novelty: 'partial' as const, relation: 'restatement' as const, relevance: 'next_stage' as const }),
      item('已覆盖', { novelty: 'already_covered' as const, relation: 'new_claim' as const, relevance: 'next_stage' as const }),
      item('误解', { novelty: 'novel' as const, relation: 'misconception' as const, relevance: 'next_stage' as const }),
      item('低相关', { novelty: 'novel' as const, relation: 'new_claim' as const, relevance: 'low' as const }),
      item('下节候选', { novelty: 'novel' as const, relation: 'extension' as const, relevance: 'next_lesson' as const }),
      item('下阶段候选', { novelty: 'novel' as const, relation: 'boundary' as const, relevance: 'next_stage' as const }),
    ], { allowedRelevance: ['next_stage'] });
    expect(result.candidates.map((c) => c.label)).toEqual(['下阶段候选']);
    expect(result.dropped.map((d) => d.reason)).toEqual(expect.arrayContaining([
      'semantic_untriaged', 'semantic_restatement', 'semantic_already_covered', 'semantic_misconception', 'semantic_relevance',
    ]));
    expect(result.dropped).toHaveLength(6);
  });

  it('without allowedRelevance, next_lesson triaged candidates are kept but low is dropped', () => {
    const result = selectEmergentCandidatesForFeed([
      item('下节候选', { novelty: 'novel' as const, relation: 'extension' as const, relevance: 'next_lesson' as const }),
      item('低相关', { novelty: 'novel' as const, relation: 'new_claim' as const, relevance: 'low' as const }),
    ]);
    expect(result.candidates.map((c) => c.label)).toEqual(['下节候选']);
    expect(result.dropped[0]).toMatchObject({ reason: 'semantic_relevance' });
  });
});

describe('emergent KC candidates — filter-then-cap transport order (2026-12-20 research)', () => {
  const row = (label: string, relevance: 'next_stage' | 'next_lesson', candidateId: string) => ({
    payload: JSON.stringify({
      schema: EMERGENT_KC_CANDIDATE_SCHEMA, candidateId, label, claim: label, kind: 'new_knowledge_point', source: 'learner_summary', actor: 'learner',
      status: 'candidate', reviewStatus: 'unreviewed', createdAt: '2026-12-20T00:00:00Z', relation: 'boundary', novelty: 'partial', relevance,
      provenance: { sessionId: 's', messageId: 1, quote: '这是一句足够长的学习者原话引用', quoteSource: 'learner_message', quoteSha: 'x' },
    }),
    taskId: 't',
  });

  it('先按 relevance 过滤，再 label 身份去重，最后才 cap；前 5 条 next_lesson 不再挤掉后面的 next_stage', () => {
    const rows = [
      ...Array.from({ length: 5 }, (_, i) => row('下节候选' + i, 'next_lesson', 'kcc_l' + i)),
      row('同名候选', 'next_lesson', 'kcc_same_lesson'),
      row('同名候选', 'next_stage', 'kcc_same_stage'),
      row('后置 next_stage', 'next_stage', 'kcc_stage'),
    ];
    const result = selectEmergentCandidatesForFeedFromRows(rows, { allowedRelevance: ['next_stage'], limit: 2 });
    expect(result.candidates.map((c) => c.label)).toEqual(['同名候选', '后置 next_stage']);
    expect(result.candidates[0].candidateId).toBe('kcc_same_stage');
  });

  it('默认上限 5，且 dropped 保留语义过滤原因', () => {
    const rows = [
      ...Array.from({ length: 4 }, (_, i) => row('阶段候选' + i, 'next_stage', 'kcc_s' + i)),
      row('下节候选', 'next_lesson', 'kcc_l'),
      row('阶段候选4', 'next_stage', 'kcc_s4'),
    ];
    const result = selectEmergentCandidatesForFeedFromRows(rows, { allowedRelevance: ['next_stage'] });
    expect(result.candidates).toHaveLength(5);
    expect(result.candidates.map((c) => c.label)).toEqual(['阶段候选0', '阶段候选1', '阶段候选2', '阶段候选3', '阶段候选4']);
    expect(result.dropped).toEqual([{ label: '下节候选', reason: 'semantic_relevance' }]);
  });
});

describe('emergent KC candidates — persisted run verdict ledger (2026-12-20 research P0)', () => {
  const createRun = prisma.learner_evidence.create as jest.Mock;
  const upsertRun = prisma.learner_evidence.upsert as jest.Mock;
  const deleteManyRun = prisma.learner_evidence.deleteMany as jest.Mock;
  beforeEach(() => { createRun.mockClear(); upsertRun.mockClear(); deleteManyRun.mockClear(); });
  const runPayloadOf = (call: unknown[]) => JSON.parse((call[0] as { data: { payload: string } }).data.payload);

  it('accepted：写 run ledger（raw/accepted/dropped/dropReasons/runId/model）且不污染候选 upsert', async () => {
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, model: 'm-run', candidates: [semanticCandidate()], rawCandidateCount: 1, droppedCandidateCount: 0, dropReasons: {} });
    const args = baseArgs({ messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }] });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor, extractionRunId: 'run-accepted' });
    expect(result.dropReasons).toEqual({});
    expect(createRun).toHaveBeenCalledTimes(1);
    const data = createRun.mock.calls[0][0].data;
    expect(data).toMatchObject({
      eventId: 'kccrun:sess-1:run-accepted', evidenceKey: 'kc:emergent-candidate-run', evidenceType: 'kc:emergent-candidate-run',
      sessionId: 'sess-1', userId: 'u-1', pathId: 'path-1', taskId: 'task-1', measurementType: 'kc-candidate-run', confidence: 1,
    });
    expect(runPayloadOf(createRun.mock.calls[0])).toMatchObject({
      schema: 'kc:emergent-candidate-run/v1', runId: 'run-accepted', sessionId: 'sess-1', extractionStatus: 'accepted', extractionMethod: 'llm',
      model: 'm-run', rawCandidateCount: 1, acceptedCandidateCount: 1, droppedCandidateCount: 0, dropReasons: {},
    });
  });

  it('all_dropped：写 run 账本；dropReasons 保留模型层丢弃计数（raw=3,accepted=0）', async () => {
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [], rawCandidateCount: 3, droppedCandidateCount: 3, dropReasons: { invalid_enum: 2, quote_not_found: 1 } });
    const result = await captureEmergentKcCandidatesForSession(baseArgs(), { semanticExtractor, extractionRunId: 'run-empty2' });
    expect(result.extractionStatus).toBe('all_dropped');
    expect(result.dropReasons).toEqual({ invalid_enum: 2, quote_not_found: 1 });
    expect(createRun).toHaveBeenCalledTimes(1);
    expect(runPayloadOf(createRun.mock.calls[0])).toMatchObject({ extractionStatus: 'all_dropped', rawCandidateCount: 3, acceptedCandidateCount: 0, droppedCandidateCount: 3, dropReasons: { invalid_enum: 2, quote_not_found: 1 } });
  });

  it('unavailable：同样写一条 run ledger 便于观测失败率；不删旧候选', async () => {
    const failed = jest.fn().mockRejectedValue(new Error('gateway down'));
    const result = await captureEmergentKcCandidatesForSession(baseArgs(), { semanticExtractor: failed, extractionRunId: 'run-fail' });
    expect(result.extractionStatus).toBe('unavailable');
    expect(result.extractionRunId).toBe('run-fail');
    expect(deleteManyRun).not.toHaveBeenCalled();
    expect(upsertRun).not.toHaveBeenCalled();
    expect(createRun).toHaveBeenCalledTimes(1);
    expect(runPayloadOf(createRun.mock.calls[0])).toMatchObject({ runId: 'run-fail', extractionStatus: 'unavailable', extractionMethod: 'unavailable', model: null, rawCandidateCount: 0, acceptedCandidateCount: 0 });
  });
});
describe('emergent KC candidates — A12 码点截断 / NFKC 身份键 / 展示原文不改写', () => {
  const upsert = prisma.learner_evidence.upsert as jest.Mock;
  beforeEach(() => { upsert.mockClear(); });

  it('payload 截断按码点（代理对不劈半）：label≤80 / claim≤200 / quote≤280 / rationale≤240 / anchorKc≤120', async () => {
    const glyph = String.fromCodePoint(0x20000); // 补充平面汉字，UTF-16 下是 2 个 code unit
    const semanticExtractor = jest.fn().mockResolvedValue({
      ok: true, model: 'm',
      candidates: [semanticCandidate({
        label: glyph.repeat(90), claim: glyph.repeat(210), quote: glyph.repeat(300),
        rationale: glyph.repeat(250), anchorKc: glyph.repeat(130),
      })],
    });
    const result = await captureEmergentKcCandidatesForSession(baseArgs(), { semanticExtractor, extractionRunId: 'run-cp' });
    expect(result.candidates).toBe(1);
    const payload = JSON.parse(upsert.mock.calls[0][0].create.payload);
    expect(payload.label).toBe(glyph.repeat(80));
    expect(payload.claim).toBe(glyph.repeat(200));
    expect(payload.provenance.quote).toBe(glyph.repeat(280));
    expect(payload.rationale).toBe(glyph.repeat(240));
    expect(payload.anchorKc).toBe(glyph.repeat(120));
    // 80 个补充平面字符 = 160 个 UTF-16 code unit；旧 `.slice(0, 80)` 只会留下 40 个字符。
    expect(payload.label.length).toBe(160);
    const expectedId = 'kcc_' + createHash('sha1').update('sess-1|' + glyph.repeat(80), 'utf8').digest('hex').slice(0, 20);
    expect(payload.candidateId).toBe(expectedId);
  });

  it('candidateId 用 NFKC 身份键：全角/半角 label 派生同一 candidateId 与 eventId；展示 label 仍为模型原文', async () => {
    const full = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [semanticCandidate({ label: 'ＡＢＣ 定义' })] });
    await captureEmergentKcCandidatesForSession(baseArgs(), { semanticExtractor: full, extractionRunId: 'run-full' });
    const firstPayload = JSON.parse(upsert.mock.calls[0][0].create.payload);
    const firstEventId = upsert.mock.calls[0][0].where.eventId_evidenceKey.eventId;
    upsert.mockClear();
    const half = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [semanticCandidate({ label: 'abc定义' })] });
    await captureEmergentKcCandidatesForSession(baseArgs(), { semanticExtractor: half, extractionRunId: 'run-half' });
    const secondPayload = JSON.parse(upsert.mock.calls[0][0].create.payload);
    const secondEventId = upsert.mock.calls[0][0].where.eventId_evidenceKey.eventId;
    expect(firstPayload.candidateId).toBe(secondPayload.candidateId);
    expect(firstEventId).toBe(secondEventId);
    expect(firstPayload.label).toBe('ＡＢＣ 定义');
    expect(secondPayload.label).toBe('abc定义');
    const expectedId = 'kcc_' + createHash('sha1').update('sess-1|abc定义', 'utf8').digest('hex').slice(0, 20);
    expect(firstPayload.candidateId).toBe(expectedId);
  });
});
