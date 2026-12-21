/**
 * 涌现候选审校 → 升格（A10）单测。
 *
 * 覆盖：
 *  - 审校记录的校验（显式 reviewerId、枚举、候选存在、quote 出处、path 对齐）；
 *  - 审校状态机（unreviewed → deferred/verified/rejected；最新审校生效；升格后 promoted 终态）；
 *  - candidateKcs 只读投影：仅 verified 且未升格；不按字面过滤/去重；
 *  - mapping 输出 → 路径级升格账本：结构校验、truthCard 强制 draft、CAS 重试、幂等、失败不落盘；
 *  - 升格**不修改** live kcAnnotation；applyEmergentPromotionLedgerToKcAnnotation 产出新版本副本；
 *  - 多 case（3 个不同学科主题）走同一套路径，无 case 特调。
 */
type AnyRecord = Record<string, unknown>;

jest.mock('../../../config/database', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Row = Record<string, any>;
  const evidenceRows: Row[] = [];
  const pathRows: Row[] = [];
  const sortOccurredDesc = (a: Row, b: Row) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime();
  const matches = (row: Row, where: Row) => {
    if (where.userId !== undefined && row.userId !== where.userId) return false;
    if (where.evidenceType !== undefined && row.evidenceType !== where.evidenceType) return false;
    if (where.pathId !== undefined && row.pathId !== where.pathId) return false;
    return true;
  };
  const prisma: Row = {
    __evidenceRows: evidenceRows,
    __pathRows: pathRows,
    learner_evidence: {
      findMany: jest.fn(async ({ where, take }: Row) => evidenceRows
        .filter((row) => matches(row, where || {}))
        .sort(sortOccurredDesc)
        .slice(0, typeof take === 'number' ? take : 1000)
        .map((row) => ({ ...row }))),
      upsert: jest.fn(async ({ where, create, update }: Row) => {
        const key = where?.eventId_evidenceKey || {};
        const existing = evidenceRows.find((row) => row.eventId === key.eventId && row.evidenceKey === key.evidenceKey);
        if (existing) {
          Object.assign(existing, update || {});
          return { ...existing };
        }
        evidenceRows.push({ ...create, createdAt: new Date('2026-12-20T00:00:00.000Z') });
        return { ...create };
      }),
    },
    learning_paths: {
      findUnique: jest.fn(async ({ where }: Row) => {
        const row = pathRows.find((p) => p.id === where?.id);
        return row ? { ...row } : null;
      }),
      updateMany: jest.fn(async ({ where, data }: Row) => {
        const idx = pathRows.findIndex((p) => (
          p.id === where?.id
          && (where.userId === undefined || p.userId === where.userId)
          && (where.aiPromptTemplate === undefined
            ? true
            : (where.aiPromptTemplate === null ? p.aiPromptTemplate === null : p.aiPromptTemplate === where.aiPromptTemplate))
        ));
        if (idx < 0) return { count: 0 };
        Object.assign(pathRows[idx], data || {});
        return { count: 1 };
      }),
    },
    $transaction: jest.fn(async (fn: (tx: Row) => Promise<unknown>) => fn(prisma)),
  };
  return { __esModule: true, default: prisma };
});

import prisma from '../../../config/database';
import {
  applyEmergentPromotionLedgerToKcAnnotation,
  buildKcMapperInputWithCandidates,
  EmergentPromotionError,
  EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY,
  EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY,
  EMERGENT_CANDIDATE_REVIEW_SCHEMA,
  EMERGENT_KC_PROMOTION_TEMPLATE_KEY,
  listEmergentCandidateBoard,
  listVerifiedCandidateKcs,
  parseEmergentCandidateReviewRecord,
  promoteMappedCandidateToPath,
  readEmergentPromotionLedger,
  recordEmergentCandidateReview,
  resolveNextKcAnnotationFromTemplate,
  type CandidateKcMappingInput,
} from '../emergent-kc-promotion';

const mockPrisma = prisma as unknown as {
  __evidenceRows: AnyRecord[];
  __pathRows: AnyRecord[];
  learner_evidence: { findMany: jest.Mock; upsert: jest.Mock };
  learning_paths: { findUnique: jest.Mock; updateMany: jest.Mock };
  $transaction: jest.Mock;
};

const USER = 'user-1';
const PATH = 'path-1';
const OTHER_USER = 'user-2';
const OTHER_PATH = 'path-2';

const QUOTE_A = '如果已经知道今天下雨，那明天下雨的概率就变了。';
const QUOTE_B = '多卖一件的额外成本就是边际成本。';
const QUOTE_C = '叶绿体把光能转成化学能储存在有机物里。';

function candidatePayload(overrides: AnyRecord = {}): AnyRecord {
  return {
    schema: 'kc:emergent-candidate/v1',
    candidateId: 'cand-1',
    label: '条件概率',
    claim: '条件概率是已知某事件发生时另一事件的概率。',
    kind: 'new_knowledge_point',
    source: 'learner_summary',
    sourceFlags: ['semantic:new_claim'],
    actor: 'learner',
    provenance: { sessionId: 'sess-1', messageId: 12, quote: QUOTE_A, quoteSource: 'learner_message', quoteSha: 'sha-a' },
    status: 'candidate',
    reviewStatus: 'unreviewed',
    relation: 'new_claim',
    novelty: 'novel',
    relevance: 'next_lesson',
    anchorKc: '条件概率',
    confidence: 0.8,
    rationale: '学生自己的说法',
    extractionMethod: 'llm',
    model: 'mock-model',
    extractionRunId: 'run-1',
    createdAt: '2026-12-20T08:00:00.000Z',
    ...overrides,
  };
}

function addCandidateRow(payload: AnyRecord, opts: { userId?: string; pathId?: string | null; taskId?: string | null; sessionId?: string; occurredAt?: string } = {}): void {
  mockPrisma.__evidenceRows.push({
    id: 'lev_cand_' + String(payload.candidateId),
    eventId: `kcc:${opts.sessionId ?? 'sess-1'}:${payload.candidateId}`,
    evidenceKey: 'kc:emergent-candidate',
    userId: opts.userId ?? USER,
    pathId: opts.pathId === undefined ? PATH : opts.pathId,
    taskId: opts.taskId ?? 'task-1',
    sessionId: opts.sessionId ?? 'sess-1',
    evidenceType: 'kc:emergent-candidate',
    payload: JSON.stringify(payload),
    occurredAt: new Date(opts.occurredAt ?? '2026-12-20T08:00:00.000Z'),
  });
}

function makeTruthCard(kcId: string, conceptId: string, overrides: AnyRecord = {}): AnyRecord {
  return {
    schema: 'truthCard/v1',
    truthCardVersion: 'truthCard/v1@2026-12-20.1',
    conceptId,
    kcId,
    name: '条件概率的定义',
    shortLabel: '条件概率',
    claim: '条件概率是已知某事件发生时另一事件的概率。',
    criteria: [{ id: `${kcId}.c1`, text: '能在具体情境里写出条件概率' }],
    mechanism: '样本空间缩小后重新归一化',
    coreContrasts: ['条件概率 vs 联合概率'],
    boundaryCases: [
      { caseId: 'b1', text: '已知今天下雨', kind: 'in', why: '条件事件发生' },
      { caseId: 'b2', text: '没有条件信息', kind: 'out', why: '退化为无条件概率' },
    ],
    commonMisconceptions: [{ label: '把条件顺序搞反', claim: 'P(A|B)=P(B|A)', correction: '条件概率不等于逆条件概率' }],
    caseBank: [{ caseId: 'c1', text: '明天下雨与今天下雨', role: 'near' }],
    masteryAction: '写出条件概率并说明样本空间',
    transferProbeSeeds: ['新情境一', '新情境二'],
    authorityRefs: [],
    sourceStatus: 'draft',
    reviewedBy: null,
    halfLifeTier: 'core',
    ...overrides,
  };
}

const EXISTING_KC = 'kc-existing-1';

function makeTemplate(withAnnotation = true): AnyRecord {
  return {
    cognitiveCore: { coreConcepts: [{ id: 'concept-1' }, { id: 'concept-2' }] },
    ...(withAnnotation
      ? {
          kcAnnotation: {
            version: 2,
            byStage: { '1': { conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: EXISTING_KC }] }] } },
            conceptKcs: [
              {
                conceptId: 'concept-1',
                kcs: [{
                  kcId: EXISTING_KC,
                  name: '既有主张',
                  shortLabel: '既有',
                  taxonomy: 'conceptual',
                  prerequisiteKCs: [],
                  truthCard: makeTruthCard(EXISTING_KC, 'concept-1', { name: '既有主张', shortLabel: '既有', claim: '既有主张内容' }),
                }],
              },
            ],
            taskKcLinks: [
              { taskKey: 'task-1-0', taskTitle: '任务一', taskId: 'st-1', linkedKCs: [EXISTING_KC] },
              { taskKey: 'task-1-1', taskTitle: '任务二', taskId: 'st-2', linkedKCs: [EXISTING_KC] },
            ],
            kcGraph: {
              nodes: [{ kcId: EXISTING_KC, name: '既有主张', taxonomy: 'conceptual' }],
              edges: [],
            },
          },
        }
      : {}),
  };
}

function addPath(id = PATH, userId = USER, template: AnyRecord | null = makeTemplate()): void {
  mockPrisma.__pathRows.push({
    id,
    userId,
    aiPromptTemplate: template === null ? null : JSON.stringify(template),
  });
}

function mappingOutput(opts: {
  candidateId: string;
  kcId?: string;
  conceptId?: string;
  name?: string;
  shortLabel?: string;
  prerequisiteKCs?: string[];
  taskKcLinks?: AnyRecord[];
  truthCard?: AnyRecord | null;
  extraKc?: AnyRecord;
}): AnyRecord {
  const kcId = opts.kcId ?? 'kc-cand-1';
  const conceptId = opts.conceptId ?? 'concept-1';
  const truthCard = opts.truthCard === undefined
    ? makeTruthCard(kcId, conceptId, { name: opts.name ?? '条件概率的定义', shortLabel: opts.shortLabel ?? '条件概率' })
    : opts.truthCard;
  return {
    conceptKcs: [{
      conceptId,
      kcs: [{
        kcId,
        name: opts.name ?? '条件概率的定义',
        shortLabel: opts.shortLabel ?? '条件概率',
        taxonomy: 'conceptual',
        prerequisiteKCs: opts.prerequisiteKCs ?? [],
        sourceCandidateId: opts.candidateId,
        ...(truthCard ? { truthCard } : {}),
        ...(opts.extraKc ?? {}),
      }],
    }],
    taskKcLinks: opts.taskKcLinks ?? [{ taskKey: 'task-1-0', taskTitle: '任务一', linkedKCs: [kcId] }],
  };
}

async function review(candidateId = 'cand-1', decision: 'verified' | 'rejected' | 'deferred' = 'verified', overrides: AnyRecord = {}) {
  return recordEmergentCandidateReview({
    userId: USER,
    pathId: PATH,
    candidateId,
    decision,
    reviewerId: 'teacher-li',
    reviewerRole: 'teacher',
    note: '审校通过：确为新课标之外的可测目标',
    reviewedAt: '2026-12-20T10:00:00.000Z',
    eventId: `evt-review-${candidateId}-${decision}`,
    ...overrides,
  } as Parameters<typeof recordEmergentCandidateReview>[0]);
}

function evidenceOfType(type: string): AnyRecord[] {
  return mockPrisma.__evidenceRows.filter((row) => row.evidenceType === type);
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: 'EmergentPromotionError', code });
}

const originalPromotionEnabled = process.env.KC_PROMOTION_ENABLED;

beforeEach(() => {
  mockPrisma.__evidenceRows.length = 0;
  mockPrisma.__pathRows.length = 0;
  jest.clearAllMocks();
  delete process.env.KC_PROMOTION_ENABLED;
});

afterAll(() => {
  if (originalPromotionEnabled === undefined) delete process.env.KC_PROMOTION_ENABLED;
  else process.env.KC_PROMOTION_ENABLED = originalPromotionEnabled;
});

describe('审校记录 · 校验（显式人工，不自动 verified）', () => {
  it('显式审校写入 append-only 审校证据行，含候选快照与出处', async () => {
    addCandidateRow(candidatePayload());
    const record = await review();
    expect(record.schema).toBe(EMERGENT_CANDIDATE_REVIEW_SCHEMA);
    expect(record.decision).toBe('verified');
    expect(record.reviewerId).toBe('teacher-li');
    expect(record.candidateSnapshot.quote).toBe(QUOTE_A);
    const rows = evidenceOfType(EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: USER, pathId: PATH, evidenceType: EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY });
    const parsed = parseEmergentCandidateReviewRecord(rows[0].payload);
    expect(parsed).toMatchObject({ candidateId: 'cand-1', decision: 'verified', reviewerId: 'teacher-li' });
  });

  it('占位 reviewerId（system/llm/model/空）不能自签：报 invalid-reviewer / invalid-context', async () => {
    addCandidateRow(candidatePayload());
    for (const bad of ['system', 'LLM', ' Model ', 'assistant', '', '   ', 'auto']) {
      await expectCode(review('cand-1', 'verified', { reviewerId: bad }), bad.trim() ? 'invalid-reviewer' : 'invalid-reviewer');
    }
    expect(evidenceOfType(EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY)).toHaveLength(0);
  });

  it('非法 decision / 不存在的候选 / 候选 path 不属于本路径 / 无 quote 候选 一律拒绝', async () => {
    addCandidateRow(candidatePayload());
    await expectCode(review('cand-1', 'verified', { decision: 'approved' as unknown as 'verified' }), 'invalid-decision');
    await expectCode(review('cand-missing'), 'candidate-not-found');
    await expectCode(review('cand-1', 'verified', { pathId: OTHER_PATH }), 'candidate-not-found');
    addCandidateRow(candidatePayload({ candidateId: 'cand-noquote', provenance: { sessionId: 'sess-1', messageId: 2, quote: '短', quoteSource: 'learner_message', quoteSha: 'x' } }), { occurredAt: '2026-12-20T07:00:00.000Z' });
    await expectCode(review('cand-noquote'), 'candidate-missing-quote');
    expect(evidenceOfType(EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY)).toHaveLength(0);
  });

  it('reviewedAt 非法 → invalid-reviewed-at；同 eventId 重试幂等（uprsert 同一行）', async () => {
    addCandidateRow(candidatePayload());
    await expectCode(review('cand-1', 'verified', { reviewedAt: 'not-a-date' }), 'invalid-reviewed-at');
    const first = await review('cand-1', 'verified', { eventId: 'evt-same' });
    const second = await review('cand-1', 'verified', { eventId: 'evt-same', note: '重试' });
    expect(second.reviewId).toBe(first.reviewId);
    expect(evidenceOfType(EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY)).toHaveLength(1);
  });
});

describe('候选审校状态板 + candidateKcs 读模型（只投影 verified）', () => {
  it('未审校 → deferred → verified → rejected → 再 verified：最新审校生效，只有 verified 进 candidateKcs', async () => {
    addCandidateRow(candidatePayload());
    const state = async () => (await listEmergentCandidateBoard(USER, { pathId: PATH })).items[0].state;
    expect(await state()).toBe('unreviewed');
    expect(await listVerifiedCandidateKcs(USER, { pathId: PATH })).toEqual([]);

    await review('cand-1', 'deferred', { reviewedAt: '2026-12-20T09:00:00.000Z', eventId: 'e1' });
    expect(await state()).toBe('deferred');
    expect(await listVerifiedCandidateKcs(USER, { pathId: PATH })).toEqual([]);

    await review('cand-1', 'verified', { reviewedAt: '2026-12-20T10:00:00.000Z', eventId: 'e2' });
    expect(await state()).toBe('verified');
    const kcs = await listVerifiedCandidateKcs(USER, { pathId: PATH });
    expect(kcs).toHaveLength(1);
    expect(kcs[0]).toMatchObject({ candidateId: 'cand-1', quote: QUOTE_A, verifiedBy: 'teacher-li', echoSourceCandidateId: 'cand-1' });

    await review('cand-1', 'rejected', { reviewedAt: '2026-12-20T11:00:00.000Z', eventId: 'e3' });
    expect(await state()).toBe('rejected');
    expect(await listVerifiedCandidateKcs(USER, { pathId: PATH })).toEqual([]);

    await review('cand-1', 'verified', { reviewedAt: '2026-12-20T12:00:00.000Z', eventId: 'e4' });
    expect(await state()).toBe('verified');
    expect(await listVerifiedCandidateKcs(USER, { pathId: PATH })).toHaveLength(1);
  });

  it('多用户/多路径隔离：只读本用户本路径的候选与审校', async () => {
    addCandidateRow(candidatePayload({ candidateId: 'cand-a', label: 'A' }), { occurredAt: '2026-12-20T08:00:00.000Z' });
    addCandidateRow(candidatePayload({ candidateId: 'cand-b', label: 'B', provenance: { sessionId: 'sess-2', messageId: 3, quote: QUOTE_B, quoteSource: 'learner_message', quoteSha: 'sha-b' } }), { pathId: OTHER_PATH, occurredAt: '2026-12-20T08:05:00.000Z' });
    addCandidateRow(candidatePayload({ candidateId: 'cand-c', label: 'C' }), { userId: OTHER_USER, pathId: OTHER_PATH, occurredAt: '2026-12-20T08:06:00.000Z' });
    await review('cand-a', 'verified');
    const board = await listEmergentCandidateBoard(USER, { pathId: PATH });
    expect(board.items.map((i) => i.candidateId)).toEqual(['cand-a']);
    expect(board.counts.verified).toBe(1);
    const userWide = await listEmergentCandidateBoard(USER);
    expect(userWide.items.map((i) => i.candidateId).sort()).toEqual(['cand-a', 'cand-b']);
    expect((await listEmergentCandidateBoard(OTHER_USER)).items.map((i) => i.candidateId)).toEqual(['cand-c']);
    const otherBoard = await listEmergentCandidateBoard(OTHER_USER, { pathId: PATH });
    expect(otherBoard.items).toEqual([]);
  });

  it('候选行被新一轮抽取清掉后：审校快照仍可见（candidateAvailable=false），verified 仍可产出 candidateKcs', async () => {
    addCandidateRow(candidatePayload());
    await review('cand-1', 'verified');
    // 原地移除候选行（模拟同 session 重新抽取后旧候选行被替换/清空；不能改数组引用，闭包持有的是同一数组）
    for (let i = mockPrisma.__evidenceRows.length - 1; i >= 0; i -= 1) {
      if (mockPrisma.__evidenceRows[i].evidenceType === 'kc:emergent-candidate') mockPrisma.__evidenceRows.splice(i, 1);
    }
    const board = await listEmergentCandidateBoard(USER, { pathId: PATH });
    expect(board.items).toHaveLength(1);
    expect(board.items[0]).toMatchObject({ candidateId: 'cand-1', state: 'verified', candidateAvailable: false });
    expect(board.items[0].quote).toBe(QUOTE_A);
    const kcs = await listVerifiedCandidateKcs(USER, { pathId: PATH });
    expect(kcs).toHaveLength(1);
    expect(kcs[0]).toMatchObject({ candidateId: 'cand-1', quote: QUOTE_A, verifiedBy: 'teacher-li' });
  });

  it('candidateKcs 只运输不解释：不从 label 字面合并/过滤（同名不同 candidateId 各自保留）', async () => {
    addCandidateRow(candidatePayload({ candidateId: 'cand-x', label: '同一个名字', claim: '主张一' }), { occurredAt: '2026-12-20T08:00:00.000Z' });
    addCandidateRow(candidatePayload({ candidateId: 'cand-y', label: '同一个名字', claim: '主张二' }), { occurredAt: '2026-12-20T08:10:00.000Z' });
    await review('cand-x', 'verified', { reviewedAt: '2026-12-20T10:00:00.000Z', eventId: 'ex' });
    await review('cand-y', 'verified', { reviewedAt: '2026-12-20T10:01:00.000Z', eventId: 'ey' });
    const kcs = await listVerifiedCandidateKcs(USER, { pathId: PATH });
    expect(kcs.map((k) => k.candidateId).sort()).toEqual(['cand-x', 'cand-y']);
    // 原样运输：回显字段、label、claim 均来自候选/审校记录，不增不改
    expect(kcs.map((k) => k.label)).toEqual(['同一个名字', '同一个名字']);
    expect(kcs.map((k) => k.claim).sort()).toEqual(['主张一', '主张二']);
    // 接线点：附到 kcMapper 输入上不修改原对象
    const base: AnyRecord = { subtasks: [{ taskKey: 'task-1-0' }], existingKcs: [] };
    const wired = buildKcMapperInputWithCandidates(base, kcs);
    expect(wired.candidateKcs).toHaveLength(2);
    expect(base.candidateKcs).toBeUndefined();
  });

  it('candidateKcs 投影字段完整（quote/出处/审校人），无审校注释时为 null', async () => {
    addCandidateRow(candidatePayload());
    await review('cand-1', 'verified', { note: null });
    const kcs = await listVerifiedCandidateKcs(USER, { pathId: PATH });
    expect(kcs[0]).toEqual({
      candidateId: 'cand-1',
      label: '条件概率',
      claim: '条件概率是已知某事件发生时另一事件的概率。',
      kind: 'new_knowledge_point',
      quote: QUOTE_A,
      messageId: 12,
      sessionId: 'sess-1',
      taskId: 'task-1',
      actor: 'learner',
      source: 'learner_summary',
      verifiedBy: 'teacher-li',
      verifiedAt: '2026-12-20T10:00:00.000Z',
      reviewNote: null,
      reviewId: expect.stringMatching(/^rvw_/),
      echoSourceCandidateId: 'cand-1',
    });
  });
});

describe('promoteMappedCandidateToPath · 审校门槛与 mapping 校验', () => {
  beforeEach(() => {
    addCandidateRow(candidatePayload());
    addPath();
  });

  it('无审校 / 最新审校非 verified → 拒绝升格（不写模板、不写升格证据）', async () => {
    await expectCode(promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-p1', mappingOutput: mappingOutput({ candidateId: 'cand-1' }),
    }), 'review-required');
    await review('cand-1', 'rejected', { reviewedAt: '2026-12-20T09:00:00.000Z', eventId: 'e-rej' });
    await expectCode(promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-p1', mappingOutput: mappingOutput({ candidateId: 'cand-1' }),
    }), 'review-not-verified');
    await review('cand-1', 'deferred', { reviewedAt: '2026-12-20T09:30:00.000Z', eventId: 'e-def' });
    await expectCode(promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-p1', mappingOutput: mappingOutput({ candidateId: 'cand-1' }),
    }), 'review-not-verified');
    expect(evidenceOfType(EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY)).toHaveLength(0);
    expect(readEmergentPromotionLedger(mockPrisma.__pathRows[0].aiPromptTemplate)).toBeNull();
  });

  it('mapping 未回显 sourceCandidateId / 重复回显 / concept 未知 / 前置未知 / kcId 冲突 均拒绝', async () => {
    await review('cand-1', 'verified');
    const base = { userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-p1' };
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: { conceptKcs: [], taskKcLinks: [] } }), 'mapping-missing-candidate');
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'someone-else' }) }), 'mapping-missing-candidate');
    const dup = mappingOutput({ candidateId: 'cand-1' });
    (dup.conceptKcs as AnyRecord[])[0].kcs = [
      ...((dup.conceptKcs as AnyRecord[])[0].kcs as AnyRecord[]),
      { ...(((dup.conceptKcs as AnyRecord[])[0].kcs as AnyRecord[])[0] as AnyRecord), kcId: 'kc-cand-2' },
    ];
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: dup }), 'mapping-ambiguous-candidate');
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', conceptId: 'concept-ghost' }) }), 'unknown-concept-id');
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', prerequisiteKCs: ['kc-ghost'] }) }), 'mapping-unknown-prerequisite');
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', kcId: EXISTING_KC }) }), 'kc-id-collision');
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', kcId: 'kc has space' }) }), 'mapping-invalid-kc-id');
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', prerequisiteKCs: ['kc-cand-1'] }) }), 'mapping-invalid-prerequisite');
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', taskKcLinks: [{ taskKey: 'task-ghost', taskTitle: '不存在的任务', linkedKCs: ['kc-cand-1'] }] }) }), 'mapping-unknown-task-link');
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: '任务一', linkedKCs: ['kc-cand-1', 'kc-ghost'] }] }) }), 'mapping-unknown-linked-kc');
    expect(evidenceOfType(EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY)).toHaveLength(0);
    expect(readEmergentPromotionLedger(mockPrisma.__pathRows[0].aiPromptTemplate)).toBeNull();
  });

  it('truthCard 结构非法 → mapping-invalid-truth-card；criteria id 未带 kcId 前缀 → mapping-criterion-id-mismatch', async () => {
    await review('cand-1', 'verified');
    const base = { userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-p1' };
    const badCard = makeTruthCard('kc-cand-1', 'concept-1', { criteria: [] });
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', truthCard: badCard }) }), 'mapping-invalid-truth-card');
    const wrongIdCard = makeTruthCard('kc-cand-1', 'concept-1', { criteria: [{ id: 'other.c1', text: '标准' }] });
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: mappingOutput({ candidateId: 'cand-1', truthCard: wrongIdCard }) }), 'mapping-criterion-id-mismatch');
    const noCard = mappingOutput({ candidateId: 'cand-1', truthCard: null });
    await expectCode(promoteMappedCandidateToPath({ ...base, mappingOutput: noCard }), 'mapping-missing-truth-card');
  });

  it('模型自报 verified/假 authorityRefs 一律被降级为 draft（路径升格 ≠ 真值审校）', async () => {
    await review('cand-1', 'verified');
    const claimed = makeTruthCard('kc-cand-1', 'concept-1', {
      sourceStatus: 'verified',
      reviewedBy: 'emergent-kc-extract',
      reviewedAt: '2026-12-20T10:00:00.000Z',
      authorityRefs: [{ refId: 'a1', sourceType: 'textbook', citation: '某教材', quote: '原文', locator: 'p1', verifiedBy: 'teacher-li', verifiedAt: '2026-12-20T10:00:00.000Z' }],
    });
    const result = await promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-p1',
      mappingOutput: mappingOutput({ candidateId: 'cand-1', truthCard: claimed }),
      now: new Date('2026-12-20T12:00:00.000Z'),
    });
    expect(result.promotion.truthCard.sourceStatus).toBe('draft');
    expect(result.promotion.truthCard.reviewedBy).toBeNull();
    expect(result.promotion.truthCard.authorityRefs.every((ref) => ref.verifiedBy === null && ref.verifiedAt === null)).toBe(true);
  });

  it('path 不存在或属于别的用户 → path-not-found（不越权写别人的路径）', async () => {
    await review('cand-1', 'verified');
    const mapping = mappingOutput({ candidateId: 'cand-1' });
    await expectCode(promoteMappedCandidateToPath({ userId: OTHER_USER, pathId: PATH, candidateId: 'cand-1', eventId: 'e', mappingOutput: mapping }), 'candidate-not-found');
    await expectCode(promoteMappedCandidateToPath({ userId: USER, pathId: 'path-missing', candidateId: 'cand-1', eventId: 'e', mappingOutput: mapping }), 'candidate-not-found');
    // 候选在，但路径 userId 不一致
    const otherCandidate = candidatePayload({ candidateId: 'cand-2' });
    addCandidateRow(otherCandidate, { pathId: 'path-other', occurredAt: '2026-12-20T08:01:00.000Z' });
    await recordEmergentCandidateReview({ userId: USER, pathId: 'path-other', candidateId: 'cand-2', decision: 'verified', reviewerId: 'teacher-li', reviewedAt: '2026-12-20T10:00:00.000Z', eventId: 'e-other' });
    addPath('path-other', OTHER_USER, makeTemplate());
    await expectCode(promoteMappedCandidateToPath({ userId: USER, pathId: 'path-other', candidateId: 'cand-2', eventId: 'e2', mappingOutput: mappingOutput({ candidateId: 'cand-2' }) }), 'path-not-found');
  });
});

describe('promoteMappedCandidateToPath · 成功路径 / 幂等 / CAS / 不碰 live kcAnnotation', () => {
  beforeEach(() => {
    addCandidateRow(candidatePayload());
    addPath();
  });

  it('verified + 合法 mapping → 写升格证据 + 模板 emergentKcPromotion 账本；live kcAnnotation 原样不动', async () => {
    await review('cand-1', 'verified');
    const beforeRaw = mockPrisma.__pathRows[0].aiPromptTemplate as string;
    const beforeAnnotation = JSON.parse(beforeRaw).kcAnnotation;

    const result = await promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-prom-1',
      mappingOutput: mappingOutput({ candidateId: 'cand-1', prerequisiteKCs: [EXISTING_KC] }),
      now: new Date('2026-12-20T12:00:00.000Z'),
    });

    expect(result.idempotent).toBe(false);
    expect(result.pathVersion).toBe(1);
    expect(result.promotion).toMatchObject({
      candidateId: 'cand-1', kcId: 'kc-cand-1', conceptId: 'concept-1', reviewerId: 'teacher-li', pathVersion: 1,
      prerequisiteKCs: [EXISTING_KC],
    });
    expect(result.promotion.truthCard.sourceStatus).toBe('draft');

    const afterTemplate = JSON.parse(mockPrisma.__pathRows[0].aiPromptTemplate as string);
    // live kcAnnotation 完全未改（当前课堂/路径读侧零变化）
    expect(afterTemplate.kcAnnotation).toEqual(beforeAnnotation);
    const ledger = readEmergentPromotionLedger(afterTemplate);
    expect(ledger).not.toBeNull();
    expect(ledger!.version).toBe(1);
    expect(ledger!.versions).toHaveLength(1);
    expect(ledger!.versions[0].promotions[0].kcId).toBe('kc-cand-1');
    expect(ledger!.versions[0].delta.conceptKcs[0].kcs[0]).toMatchObject({
      kcId: 'kc-cand-1', sourceCandidateId: 'cand-1', promotionId: result.promotion.promotionId,
    });
    expect(ledger!.versions[0].delta.taskKcLinks).toEqual([
      { taskKey: 'task-1-0', taskTitle: '任务一', linkedKCs: ['kc-cand-1'] },
    ]);
    expect(ledger!.versions[0].delta.kcGraph.edges).toEqual([{ from: EXISTING_KC, to: 'kc-cand-1', relation: 'prerequisite' }]);

    // 升格证据行（eventId 幂等）
    const promos = evidenceOfType(EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY);
    expect(promos).toHaveLength(1);
    expect(promos[0]).toMatchObject({ userId: USER, pathId: PATH });
    expect(JSON.parse(promos[0].payload as string)).toMatchObject({ candidateId: 'cand-1', kcId: 'kc-cand-1', pathVersion: 1 });

    // 状态板：promoted 终态；不再出现在 candidateKcs
    const board = await listEmergentCandidateBoard(USER, { pathId: PATH });
    expect(board.items[0].state).toBe('promoted');
    expect(board.items[0].promotion).toMatchObject({ kcId: 'kc-cand-1', pathVersion: 1 });
    expect(await listVerifiedCandidateKcs(USER, { pathId: PATH })).toEqual([]);
  });

  it('升格后即使再有 rejected 审校，状态仍为 promoted（终态）；重复升格（新 eventId）被拒', async () => {
    await review('cand-1', 'verified');
    const mapping = mappingOutput({ candidateId: 'cand-1' });
    await promoteMappedCandidateToPath({ userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-1', mappingOutput: mapping });
    await review('cand-1', 'rejected', { reviewedAt: '2026-12-20T13:00:00.000Z', eventId: 'evt-late-reject' });
    const board = await listEmergentCandidateBoard(USER, { pathId: PATH });
    expect(board.items[0].state).toBe('promoted');
    await expectCode(promoteMappedCandidateToPath({ userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-2', mappingOutput: mapping }), 'already-promoted');
  });

  it('同一 eventId 重放幂等：不新增版本/证据；不同 kcId 的重复尝试不会覆盖已有升格', async () => {
    await review('cand-1', 'verified');
    const first = await promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-idem',
      mappingOutput: mappingOutput({ candidateId: 'cand-1' }),
    });
    const second = await promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-idem',
      mappingOutput: mappingOutput({ candidateId: 'cand-1', kcId: 'kc-other' }),
    });
    expect(second.idempotent).toBe(true);
    expect(second.promotion.promotionId).toBe(first.promotion.promotionId);
    expect(second.pathVersion).toBe(1);
    const ledger = readEmergentPromotionLedger(mockPrisma.__pathRows[0].aiPromptTemplate);
    expect(ledger!.versions).toHaveLength(1);
    expect(evidenceOfType(EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY)).toHaveLength(1);
  });

  it('CAS：并发的模板修改导致首次 updateMany=0 → 重读重试后成功；连续冲突 3 次 → path-write-conflict 且不写证据', async () => {
    await review('cand-1', 'verified');
    const mapping = mappingOutput({ candidateId: 'cand-1' });
    const realImpl = mockPrisma.learning_paths.updateMany.getMockImplementation();
    mockPrisma.learning_paths.updateMany.mockImplementationOnce(async () => ({ count: 0 }));
    const result = await promoteMappedCandidateToPath({ userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'evt-cas-1', mappingOutput: mapping });
    expect(result.idempotent).toBe(false);
    expect(result.pathVersion).toBe(1);
    expect(evidenceOfType(EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY)).toHaveLength(1);
    expect(realImpl).toBeTruthy();

    // 第二个候选：连续 3 次冲突 → 失败、不写升格证据、不改模板
    addCandidateRow(candidatePayload({ candidateId: 'cand-conflict', label: '冲突候选', provenance: { sessionId: 'sess-9', messageId: 99, quote: QUOTE_B, quoteSource: 'learner_message', quoteSha: 'sha-b' } }), { occurredAt: '2026-12-20T08:02:00.000Z' });
    await review('cand-conflict', 'verified', { eventId: 'evt-review-conflict' });
    const templateBefore = mockPrisma.__pathRows[0].aiPromptTemplate as string;
    mockPrisma.learning_paths.updateMany.mockImplementation(async () => ({ count: 0 }));
    try {
      await expectCode(promoteMappedCandidateToPath({
        userId: USER, pathId: PATH, candidateId: 'cand-conflict', eventId: 'evt-conflict',
        mappingOutput: mappingOutput({ candidateId: 'cand-conflict', kcId: 'kc-cand-conflict' }),
      }), 'path-write-conflict');
    } finally {
      mockPrisma.learning_paths.updateMany.mockImplementation(realImpl as (...args: unknown[]) => unknown);
    }
    expect(mockPrisma.__pathRows[0].aiPromptTemplate).toBe(templateBefore);
    expect(evidenceOfType(EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY)).toHaveLength(1);
  });

  it('第二个候选升格 → version 2；applyPromotionLedger 合入新 annotation 副本（不改入参、幂等、合并任务链接）', async () => {
    await review('cand-1', 'verified', { reviewedAt: '2026-12-20T10:00:00.000Z', eventId: 'ev1' });
    await promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-1', eventId: 'ep1',
      mappingOutput: mappingOutput({ candidateId: 'cand-1', prerequisiteKCs: [EXISTING_KC] }),
      now: new Date('2026-12-20T12:00:00.000Z'),
    });
    addCandidateRow(candidatePayload({ candidateId: 'cand-2', label: '边际成本', claim: '边际成本是每多一单位产量的成本增量。', provenance: { sessionId: 'sess-2', messageId: 21, quote: QUOTE_B, quoteSource: 'learner_message', quoteSha: 'sha-b' } }), { occurredAt: '2026-12-20T08:05:00.000Z' });
    await review('cand-2', 'verified', { reviewedAt: '2026-12-20T10:05:00.000Z', eventId: 'ev2' });
    const r2 = await promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: 'cand-2', eventId: 'ep2',
      mappingOutput: mappingOutput({
        candidateId: 'cand-2', kcId: 'kc-cand-2', conceptId: 'concept-2',
        name: '边际成本的定义', shortLabel: '边际成本',
        truthCard: makeTruthCard('kc-cand-2', 'concept-2', { name: '边际成本的定义', shortLabel: '边际成本', claim: '边际成本是每多一单位产量的成本增量。' }),
        prerequisiteKCs: [EXISTING_KC],
        taskKcLinks: [{ taskKey: 'task-1-1', taskTitle: '任务二', linkedKCs: ['kc-cand-2'] }],
      }),
      now: new Date('2026-12-20T12:05:00.000Z'),
    });
    expect(r2.pathVersion).toBe(2);
    const template = JSON.parse(mockPrisma.__pathRows[0].aiPromptTemplate as string);
    const ledger = readEmergentPromotionLedger(template);
    expect(ledger!.versions.map((v) => v.version)).toEqual([1, 2]);
    const baseAnnotation = JSON.parse(JSON.stringify(template.kcAnnotation)) as AnyRecord;
    const merged = applyEmergentPromotionLedgerToKcAnnotation(baseAnnotation, ledger);
    // 入参未被修改
    expect(baseAnnotation).toEqual(template.kcAnnotation);
    const groups = merged.conceptKcs as AnyRecord[];
    expect(groups.map((g) => g.conceptId)).toEqual(['concept-1', 'concept-2']);
    expect((groups[0].kcs as AnyRecord[]).map((k) => k.kcId)).toEqual([EXISTING_KC, 'kc-cand-1']);
    expect((groups[1].kcs as AnyRecord[]).map((k) => k.kcId)).toEqual(['kc-cand-2']);
    const links = merged.taskKcLinks as AnyRecord[];
    expect(links.find((l) => l.taskId === 'st-1')).toMatchObject({ linkedKCs: [EXISTING_KC, 'kc-cand-1'] });
    expect(links.find((l) => l.taskId === 'st-2')).toMatchObject({ linkedKCs: [EXISTING_KC, 'kc-cand-2'] });
    const graph = merged.kcGraph as { nodes: AnyRecord[]; edges: AnyRecord[] };
    expect(graph.nodes.map((n) => n.kcId)).toEqual([EXISTING_KC, 'kc-cand-1', 'kc-cand-2']);
    expect(graph.edges).toHaveLength(2);
    // 幂等：重复合并结果一致
    expect(applyEmergentPromotionLedgerToKcAnnotation(merged, ledger)).toEqual(merged);
    // 模板读侧 helper 产出同一副本；原始模板仍不改 kcAnnotation
    const next = resolveNextKcAnnotationFromTemplate(template);
    expect(next).toEqual(merged);
    expect(template.kcAnnotation).toEqual(baseAnnotation);
  });

  it('无升格账本时 resolveNextKcAnnotationFromTemplate 原样返回当前 annotation', () => {
    const template = makeTemplate();
    expect(resolveNextKcAnnotationFromTemplate(template)).toEqual(template.kcAnnotation);
    expect(resolveNextKcAnnotationFromTemplate({})).toBeNull();
  });
});

describe('多 case（3 个不同学科主题）走同一套审校→升格路径（无 case 特调）', () => {
  const CASES: Array<{ candidateId: string; kcId: string; conceptId: string; label: string; claim: string; quote: string; taskKey: string; taskId: string }> = [
    { candidateId: 'cand-prob', kcId: 'kc-prob-1', conceptId: 'concept-1', label: '条件概率', claim: '条件概率是已知条件事件时的概率。', quote: QUOTE_A, taskKey: 'task-1-0', taskId: 'st-1' },
    { candidateId: 'cand-econ', kcId: 'kc-econ-1', conceptId: 'concept-2', label: '边际成本', claim: '边际成本是每多一单位产量的成本增量。', quote: QUOTE_B, taskKey: 'task-1-1', taskId: 'st-2' },
    { candidateId: 'cand-bio', kcId: 'kc-bio-1', conceptId: 'concept-1', label: '光合作用的光反应', claim: '光反应把光能转换为 ATP 与 NADPH 中的化学能。', quote: QUOTE_C, taskKey: 'task-1-0', taskId: 'st-1' },
  ];

  it.each(CASES)('case $label：审校 verified → candidateKcs 出现 → 升格 version+1 → promoted 且 kcAnnotation 不动', async (c) => {
    addCandidateRow(candidatePayload({ candidateId: c.candidateId, label: c.label, claim: c.claim, provenance: { sessionId: `sess-${c.candidateId}`, messageId: 7, quote: c.quote, quoteSource: 'learner_message', quoteSha: 'sha' } }), { sessionId: `sess-${c.candidateId}`, taskId: c.taskId });
    addPath(PATH, USER, makeTemplate());
    expect(await listVerifiedCandidateKcs(USER, { pathId: PATH })).toEqual([]);

    await review(c.candidateId, 'verified', { eventId: `ev-${c.candidateId}` });
    const pending = await listVerifiedCandidateKcs(USER, { pathId: PATH });
    expect(pending.map((k) => k.candidateId)).toEqual([c.candidateId]);

    const before = JSON.parse(mockPrisma.__pathRows[0].aiPromptTemplate as string).kcAnnotation;
    const result = await promoteMappedCandidateToPath({
      userId: USER, pathId: PATH, candidateId: c.candidateId, eventId: `ep-${c.candidateId}`,
      mappingOutput: mappingOutput({
        candidateId: c.candidateId, kcId: c.kcId, conceptId: c.conceptId, name: c.label, shortLabel: c.label,
        truthCard: makeTruthCard(c.kcId, c.conceptId, { name: c.label, shortLabel: c.label, claim: c.claim }),
        prerequisiteKCs: [EXISTING_KC],
        taskKcLinks: [{ taskKey: c.taskKey, taskTitle: c.taskKey === 'task-1-0' ? '任务一' : '任务二', linkedKCs: [c.kcId] }],
      }),
    });
    expect(result.pathVersion).toBe(1);
    const after = JSON.parse(mockPrisma.__pathRows[0].aiPromptTemplate as string);
    expect(after.kcAnnotation).toEqual(before);
    const board = await listEmergentCandidateBoard(USER, { pathId: PATH });
    expect(board.items.find((i) => i.candidateId === c.candidateId)?.state).toBe('promoted');
    const next = resolveNextKcAnnotationFromTemplate(after) as AnyRecord;
    const allKcIds = (next.conceptKcs as AnyRecord[]).flatMap((g) => (g.kcs as AnyRecord[]).map((k) => k.kcId));
    expect(allKcIds).toContain(c.kcId);
    // 新 KC 挂到对应任务上（既有 KC 保留，并集）
    const link = (next.taskKcLinks as AnyRecord[]).find((l) => l.taskId === c.taskId);
    expect(link?.linkedKCs).toEqual([EXISTING_KC, c.kcId]);
  });
});

describe('EmergentPromotionError / 解析器健壮性', () => {
  it('parseEmergentCandidateReviewRecord 拒绝坏 schema / 非法 decision / 缺快照', () => {
    expect(parseEmergentCandidateReviewRecord(null)).toBeNull();
    expect(parseEmergentCandidateReviewRecord({ schema: 'other' })).toBeNull();
    expect(parseEmergentCandidateReviewRecord({
      schema: EMERGENT_CANDIDATE_REVIEW_SCHEMA, reviewId: 'r', candidateId: 'c', userId: 'u', pathId: 'p',
      decision: 'maybe', reviewerId: 'teacher', reviewedAt: '2026-12-20T10:00:00.000Z', candidateSnapshot: { label: 'x', quote: QUOTE_A },
    })).toBeNull();
  });

  it('readEmergentPromotionLedger 对缺失/坏 schema 返回 null（fail-open）；parseTemplateJson 容错', () => {
    expect(readEmergentPromotionLedger(null)).toBeNull();
    expect(readEmergentPromotionLedger('not json')).toBeNull();
    expect(readEmergentPromotionLedger({ [EMERGENT_KC_PROMOTION_TEMPLATE_KEY]: { schema: 'wrong', versions: [] } })).toBeNull();
    expect(readEmergentPromotionLedger({ [EMERGENT_KC_PROMOTION_TEMPLATE_KEY]: { schema: 'kc:emergent-promotion-ledger/v1', version: 1, versions: [] } })).toMatchObject({ version: 1, versions: [] });
  });

  it('EmergentPromotionError 带 code 与 name', () => {
    const error = new EmergentPromotionError('x', 'boom');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('x');
    expect(error.name).toBe('EmergentPromotionError');
  });

  it('CandidateKcMappingInput 类型可被外部调用方消费（编译期契约）', () => {
    const sample: CandidateKcMappingInput = {
      candidateId: 'c', label: 'l', claim: 'c', kind: 'new_knowledge_point', quote: QUOTE_A,
      messageId: 1, sessionId: 's', taskId: null, actor: 'learner', source: 'learner_summary',
      verifiedBy: 'teacher', verifiedAt: '2026-12-20T10:00:00.000Z', reviewNote: null, reviewId: 'r', echoSourceCandidateId: 'c',
    };
    expect(sample.candidateId).toBe('c');
  });
});
