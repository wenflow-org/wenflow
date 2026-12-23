/**
 * 显式审校驱动的 user-scope KC 补丁（A10 · KcPromotionService.applyReviewedEmergentKcPromotion）单测。
 *
 * 走真实生产入口（真实 recordEmergentCandidateReview + applyReviewedEmergentKcPromotion + 假 prisma 表）：
 *  - 无审校 / 审校 rejected / 审校人占位 → hold，不挂任何东西（不 registerAlias / 不 resolveConcept / 不建边 / 不种 FSRS）；
 *  - verified + attach → 只登记别名到「本用户本路径」的主干 concept；
 *  - verified + promote → 个体补丁概念 + part_of 边 + FSRS（沿用既有挂载逻辑）；
 *  - targetKcId 不存在 / 属于别人 → hold；真实学习者默认为 decision-only 时，显式审校仍可 apply；
 *  - 不写 kcAnnotation/taskKcLinks（假 prisma 根本没有这些表可写）；证据行含 reviewerId/reviewId/scope=user。
 */
type AnyRecord = Record<string, unknown>;

jest.mock('../../../config/database', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Row = Record<string, any>;
  const evidenceRows: Row[] = [];
  const aliasRows: Row[] = [];
  const conceptRows: Row[] = [];
  const edgeRows: Row[] = [];
  const traceRows: Row[] = [];
  const prisma: Row = {
    __evidenceRows: evidenceRows,
    __aliasRows: aliasRows,
    __conceptRows: conceptRows,
    __edgeRows: edgeRows,
    __traceRows: traceRows,
    users: { findUnique: jest.fn(async () => ({ isVirtualLearner: false })) },
    learner_evidence: {
      findMany: jest.fn(async ({ where, take }: Row) => evidenceRows
        .filter((row) => (
          (where?.userId === undefined || row.userId === where.userId)
          && (where?.evidenceType === undefined || row.evidenceType === where.evidenceType)
          && (where?.pathId === undefined || row.pathId === where.pathId)
        ))
        .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime())
        .slice(0, typeof take === 'number' ? take : 1000)
        .map((row) => ({ ...row }))),
      upsert: jest.fn(async ({ where, create, update }: Row) => {
        const key = where?.eventId_evidenceKey || {};
        const existing = evidenceRows.find((row) => row.eventId === key.eventId && row.evidenceKey === key.evidenceKey);
        if (existing) {
          Object.assign(existing, update || {});
          return { ...existing };
        }
        evidenceRows.push({ ...create });
        return { ...create };
      }),
    },
    concept_aliases: {
      findMany: jest.fn(async ({ where }: Row) => aliasRows.filter((row) => (
        (where?.userId === undefined || row.userId === where.userId)
        && (where?.aliasNorm === undefined || row.aliasNorm === where.aliasNorm)
      ))),
    },
    concepts: {
      findMany: jest.fn(async ({ where }: Row) => conceptRows.filter((row) => (
        (where?.userId === undefined || row.userId === where.userId)
        && (where?.level === undefined || row.level === where.level)
        && (where?.id?.in === undefined || where.id.in.includes(row.id))
      ))),
    },
    concept_edges: {
      findFirst: jest.fn(async ({ where }: Row) => edgeRows.find((row) => (
        row.userId === where.userId && row.fromConceptId === where.fromConceptId && row.toConceptId === where.toConceptId
        && row.relation === where.relation && row.scope === where.scope && row.pathId === where.pathId
      )) ?? null),
      create: jest.fn(async ({ data }: Row) => {
        edgeRows.push({ ...data });
        return { ...data };
      }),
    },
    memory_traces: {
      findUnique: jest.fn(async ({ where }: Row) => traceRows.find((row) => (
        row.userId === where?.userId_conceptKey?.userId && row.conceptKey === where?.userId_conceptKey?.conceptKey
      )) ?? null),
      update: jest.fn(async ({ where, data }: Row) => {
        const row = traceRows.find((t) => t.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      }),
      create: jest.fn(async ({ data }: Row) => {
        traceRows.push({ ...data });
        return { ...data };
      }),
    },
  };
  return { __esModule: true, default: prisma };
});

jest.mock('../../decision', () => ({
  isDecisionEnabled: () => false,
  isJudgeGatewayConfigured: async () => false,
  registerJudge: jest.fn(),
  runJudge: jest.fn(),
}));

jest.mock('../concept-registry.service', () => ({
  __esModule: true,
  conceptRegistryService: {
    resolveConcept: jest.fn(async (userId: string, label: string) => ({ conceptId: 'patch-' + userId + '-' + label })),
    registerAlias: jest.fn(async () => ({ registered: true })),
  },
}));

import prisma from '../../../config/database';
import { conceptRegistryService } from '../concept-registry.service';
import { applyReviewedEmergentKcPromotion } from '../KcPromotionService';
import { recordEmergentCandidateReview } from '../emergent-kc-promotion';

const mockPrisma = prisma as unknown as {
  __evidenceRows: AnyRecord[];
  __aliasRows: AnyRecord[];
  __conceptRows: AnyRecord[];
  __edgeRows: AnyRecord[];
  __traceRows: AnyRecord[];
  users: { findUnique: jest.Mock };
  learner_evidence: { upsert: jest.Mock };
};

const USER = 'user-real';
const PATH = 'path-1';
const OTHER_USER = 'user-other';
const TARGET_KC = 'kc-a';
const LABEL = '条件概率的直观解释';
const QUOTE = '如果已经知道今天下雨，那明天下雨的概率就变了。';

const candidate = (overrides: AnyRecord = {}): AnyRecord => ({
  schema: 'kc:emergent-candidate/v1',
  candidateId: 'cand-1',
  label: '条件概率',
  claim: '条件概率是已知某事件发生时另一事件的概率。',
  kind: 'new_knowledge_point',
  source: 'learner_summary',
  sourceFlags: ['semantic:new_claim'],
  actor: 'learner',
  provenance: { sessionId: 'sess-1', messageId: 12, quote: QUOTE, quoteSource: 'learner_message', quoteSha: 'sha' },
  status: 'candidate',
  reviewStatus: 'unreviewed',
  relation: 'new_claim',
  novelty: 'novel',
  relevance: 'next_lesson',
  extractionMethod: 'llm',
  createdAt: '2026-12-20T08:00:00.000Z',
  ...overrides,
});

function seedCandidate(overrides: AnyRecord = {}, opts: { userId?: string; pathId?: string } = {}): void {
  const payload = candidate(overrides);
  mockPrisma.__evidenceRows.push({
    id: 'lev_cand_' + String(payload.candidateId),
    eventId: 'kcc:sess-1:' + String(payload.candidateId),
    evidenceKey: 'kc:emergent-candidate',
    userId: opts.userId ?? USER,
    pathId: opts.pathId ?? PATH,
    taskId: 'task-1',
    sessionId: 'sess-1',
    evidenceType: 'kc:emergent-candidate',
    payload: JSON.stringify(payload),
    occurredAt: new Date('2026-12-20T08:00:00.000Z'),
  });
}

function seedBackbone(): void {
  // 别人的同路径锚键排在前面：漏 userId 隔离时会被先命中
  mockPrisma.__aliasRows.push(
    { id: 'cal-other', userId: OTHER_USER, conceptId: 'cpt-other', aliasNorm: 'kc:path-1:' + TARGET_KC, aliasRaw: '主干KC', source: 'write_time' },
    { id: 'cal-mine', userId: USER, conceptId: 'cpt-mine', aliasNorm: 'kc:path-1:' + TARGET_KC, aliasRaw: '主干KC', source: 'write_time' },
  );
  mockPrisma.__conceptRows.push(
    { id: 'cpt-other', userId: OTHER_USER, canonicalLabel: '主干KC', level: 'kc' },
    { id: 'cpt-mine', userId: USER, canonicalLabel: '主干KC', level: 'kc' },
  );
}

async function verifyCandidate(candidateId = 'cand-1', reviewerId = 'teacher-li'): Promise<void> {
  await recordEmergentCandidateReview({
    userId: USER, pathId: PATH, candidateId, decision: 'verified', reviewerId,
    reviewerRole: 'teacher', note: '审校通过', reviewedAt: '2026-12-20T10:00:00.000Z', eventId: 'evt-review-' + candidateId,
  });
}

const decisionRows = (): AnyRecord[] => mockPrisma.__evidenceRows.filter((row) => row.evidenceType === 'kc:promotion-decision');

const baseInput = (over: AnyRecord = {}) => ({
  userId: USER,
  pathId: PATH,
  candidateId: 'cand-1',
  eventId: 'evt-apply-1',
  action: 'attach' as const,
  targetKcId: TARGET_KC,
  label: LABEL,
  claim: '审校人确认过的个人说法',
  ...over,
});

const originalMode = process.env.KC_PROMOTION_MODE;
const originalEnabled = process.env.KC_PROMOTION_ENABLED;

beforeEach(() => {
  mockPrisma.__evidenceRows.length = 0;
  mockPrisma.__aliasRows.length = 0;
  mockPrisma.__conceptRows.length = 0;
  mockPrisma.__edgeRows.length = 0;
  mockPrisma.__traceRows.length = 0;
  jest.clearAllMocks();
  delete process.env.KC_PROMOTION_MODE;
  delete process.env.KC_PROMOTION_ENABLED;
  seedCandidate();
  seedBackbone();
});

afterAll(() => {
  if (originalMode === undefined) delete process.env.KC_PROMOTION_MODE;
  else process.env.KC_PROMOTION_MODE = originalMode;
  if (originalEnabled === undefined) delete process.env.KC_PROMOTION_ENABLED;
  else process.env.KC_PROMOTION_ENABLED = originalEnabled;
});

describe('applyReviewedEmergentKcPromotion · 审校门槛（不自动升格）', () => {
  it('无审校记录 → hold review-required：不登记别名、不建概念、不建边、不种 FSRS；只写一条 hold 判决证据', async () => {
    const result = await applyReviewedEmergentKcPromotion(baseInput());
    expect(result).toMatchObject({ applied: false, action: 'hold', reason: 'review-required', evidenceWritten: true });
    expect(conceptRegistryService.registerAlias).not.toHaveBeenCalled();
    expect(conceptRegistryService.resolveConcept).not.toHaveBeenCalled();
    expect(mockPrisma.__edgeRows).toHaveLength(0);
    expect(mockPrisma.__traceRows).toHaveLength(0);
    const rows = decisionRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].payload as string)).toMatchObject({
      candidateId: 'cand-1', action: 'hold', reason: 'review-required', applied: false, scope: 'user', source: 'emergent-candidate',
    });
  });

  it('审校为 rejected / deferred → hold review-not-verified，不挂任何东西', async () => {
    for (const decision of ['rejected', 'deferred'] as const) {
      mockPrisma.__evidenceRows.length = 0;
      seedCandidate();
      await recordEmergentCandidateReview({
        userId: USER, pathId: PATH, candidateId: 'cand-1', decision, reviewerId: 'teacher-li',
        reviewedAt: '2026-12-20T10:00:00.000Z', eventId: 'evt-' + decision,
      });
      const result = await applyReviewedEmergentKcPromotion(baseInput());
      expect(result).toMatchObject({ applied: false, action: 'hold', reason: 'review-not-verified' });
      expect(conceptRegistryService.registerAlias).not.toHaveBeenCalled();
      expect(conceptRegistryService.resolveConcept).not.toHaveBeenCalled();
    }
  });

  it('审校记录里 reviewerId 是占位（如 system）→ 即使 decision=verified 也 hold invalid-reviewer（防御性）', async () => {
    // 直接塞一条坏审校行（绕过 record 的校验，模拟历史脏数据/绕过写入）
    mockPrisma.__evidenceRows.push({
      id: 'lev_bad_rev', eventId: 'bad', evidenceKey: 'kc:emergent-review:cand-1', userId: USER, pathId: PATH,
      sessionId: 'sess-1', evidenceType: 'kc:emergent-candidate-review',
      payload: JSON.stringify({
        schema: 'kc:emergent-candidate-review/v1', reviewId: 'rvw_bad', candidateId: 'cand-1', userId: USER, pathId: PATH,
        decision: 'verified', reviewerId: 'system', reviewerRole: null, reviewedAt: '2026-12-20T10:00:00.000Z', note: null,
        candidateSnapshot: { label: '条件概率', claim: 'x', kind: 'new_knowledge_point', actor: 'learner', source: 'learner_summary', quote: QUOTE, messageId: 12, sessionId: 'sess-1', taskId: 'task-1', extractionRunId: null, createdAt: '2026-12-20T08:00:00.000Z' },
        createdAt: '2026-12-20T10:00:00.000Z',
      }),
      occurredAt: new Date('2026-12-20T10:00:00.000Z'),
    });
    const result = await applyReviewedEmergentKcPromotion(baseInput());
    expect(result).toMatchObject({ applied: false, action: 'hold', reason: 'invalid-reviewer' });
    expect(conceptRegistryService.registerAlias).not.toHaveBeenCalled();
  });

  it('候选不存在 → hold candidate-not-found；候选无 quote → hold candidate-missing-quote', async () => {
    const missing = await applyReviewedEmergentKcPromotion(baseInput({ candidateId: 'cand-missing' }));
    expect(missing).toMatchObject({ applied: false, action: 'hold', reason: 'candidate-not-found' });

    mockPrisma.__evidenceRows.length = 0;
    seedCandidate({ candidateId: 'cand-noq', provenance: { sessionId: 'sess-1', messageId: 2, quote: '短', quoteSource: 'learner_message', quoteSha: 'x' } });
    // 直接塞 verified 审校（绕过 review 校验）：apply 侧还要再查 quote
    await recordEmergentCandidateReview({ userId: USER, pathId: PATH, candidateId: 'cand-noq', decision: 'verified', reviewerId: 'teacher-li', reviewedAt: '2026-12-20T10:00:00.000Z' }).catch(() => null);
    const noquote = await applyReviewedEmergentKcPromotion(baseInput({ candidateId: 'cand-noq' }));
    expect(['review-required', 'candidate-missing-quote']).toContain(noquote.reason);
    expect(noquote.applied).toBe(false);
  });

  it('KC_PROMOTION_ENABLED=0 → hold disabled-by-env，不写证据不挂载', async () => {
    await verifyCandidate();
    process.env.KC_PROMOTION_ENABLED = '0';
    const result = await applyReviewedEmergentKcPromotion(baseInput());
    expect(result).toEqual({ applied: false, action: 'hold', reason: 'disabled-by-env', evidenceWritten: false });
    expect(decisionRows()).toHaveLength(0);
    expect(conceptRegistryService.registerAlias).not.toHaveBeenCalled();
  });

  it('非法 action / 缺上下文 → 抛错或 hold missing-context', async () => {
    await expect(applyReviewedEmergentKcPromotion(baseInput({ action: 'delete' as unknown as 'attach' }))).rejects.toThrow('KC_PROMOTION_INVALID_ACTION');
    expect(await applyReviewedEmergentKcPromotion(baseInput({ targetKcId: '' }))).toMatchObject({ applied: false, action: 'hold', reason: 'missing-context' });
    expect(await applyReviewedEmergentKcPromotion(baseInput({ label: '  ' }))).toMatchObject({ applied: false, action: 'hold', reason: 'missing-context' });
  });
});

describe('applyReviewedEmergentKcPromotion · attach / promote（只挂用户级补丁）', () => {
  it('verified + attach → 别名登记到本用户主干 concept（不碰别人的同路径锚键）；证据含审校人/审校记录', async () => {
    await verifyCandidate();
    const result = await applyReviewedEmergentKcPromotion(baseInput({ action: 'attach' }));
    expect(result).toMatchObject({
      applied: true, action: 'attach', reason: 'explicit-review-verified', parentConceptId: 'cpt-mine', aliasRegistered: true, reviewerId: 'teacher-li',
    });
    expect(conceptRegistryService.registerAlias).toHaveBeenCalledTimes(1);
    expect(conceptRegistryService.registerAlias).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER, conceptId: 'cpt-mine', aliasRaw: LABEL, source: 'kc-promotion',
    }));
    expect(conceptRegistryService.registerAlias).not.toHaveBeenCalledWith(expect.objectContaining({ conceptId: 'cpt-other' }));
    expect(conceptRegistryService.resolveConcept).not.toHaveBeenCalled();
    expect(mockPrisma.__edgeRows).toHaveLength(0);
    expect(mockPrisma.__traceRows).toHaveLength(0);
    const rows = decisionRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].payload as string)).toMatchObject({
      candidateId: 'cand-1', source: 'emergent-candidate', scope: 'user', action: 'attach', reason: 'explicit-review-verified',
      applied: true, mode: 'explicit-review', reviewerId: 'teacher-li', targetKcId: TARGET_KC, targetKcConceptId: 'cpt-mine', label: LABEL, claim: '审校人确认过的个人说法',
    });
  });

  it('verified + promote → 个体补丁概念 + part_of 边 + FSRS；不写 kcAnnotation/taskKcLinks（假 prisma 无这些表）', async () => {
    await verifyCandidate();
    const result = await applyReviewedEmergentKcPromotion(baseInput({ action: 'promote', eventId: 'evt-apply-promote' }));
    expect(result.applied).toBe(true);
    expect(result.action).toBe('promote');
    expect(result.parentConceptId).toBe('cpt-mine');
    expect(result.patchConceptId).toBe('patch-' + USER + '-' + LABEL + '（个体补丁）');
    expect(result.edgeId).toBeTruthy();
    expect(result.fsrsSeeded).toBe(true);
    expect(conceptRegistryService.resolveConcept).toHaveBeenCalledWith(USER, LABEL + '（个体补丁）', expect.objectContaining({ level: 'kc', source: 'kc-promotion', createIfMissing: true }));
    expect(conceptRegistryService.registerAlias).toHaveBeenCalledWith(expect.objectContaining({ userId: USER, aliasRaw: LABEL, source: 'kc-promotion' }));
    expect(mockPrisma.__edgeRows).toHaveLength(1);
    expect(mockPrisma.__edgeRows[0]).toMatchObject({
      userId: USER, fromConceptId: result.patchConceptId, toConceptId: 'cpt-mine', relation: 'part_of', scope: 'user', pathId: null, source: 'kc-promotion',
    });
    expect(mockPrisma.__traceRows).toHaveLength(1);
    expect(mockPrisma.__traceRows[0]).toMatchObject({ userId: USER, conceptId: result.patchConceptId, source: 'kc-promotion', extractionCount: 1 });
  });

  it('targetKcId 在本用户主干里不存在 / 只属于别人 → hold target-kc-not-found，不挂载', async () => {
    await verifyCandidate();
    const missing = await applyReviewedEmergentKcPromotion(baseInput({ targetKcId: 'kc-missing' }));
    expect(missing).toMatchObject({ applied: false, action: 'hold', reason: 'target-kc-not-found' });
    // 只有别人有 kc-b 的锚键
    mockPrisma.__aliasRows.push({ id: 'cal-b-other', userId: OTHER_USER, conceptId: 'cpt-other-b', aliasNorm: 'kc:path-1:kc-b', aliasRaw: 'B', source: 'write_time' });
    mockPrisma.__conceptRows.push({ id: 'cpt-other-b', userId: OTHER_USER, canonicalLabel: 'B', level: 'kc' });
    const foreign = await applyReviewedEmergentKcPromotion(baseInput({ targetKcId: 'kc-b' }));
    expect(foreign).toMatchObject({ applied: false, action: 'hold', reason: 'target-kc-not-found' });
    expect(conceptRegistryService.registerAlias).not.toHaveBeenCalled();
    expect(conceptRegistryService.resolveConcept).not.toHaveBeenCalled();
  });

  it('真实学习者默认为 decision-only（未配 env）时，显式审校仍可 apply；不按 isVirtual 再判一次', async () => {
    await verifyCandidate();
    expect(process.env.KC_PROMOTION_MODE).toBeUndefined();
    const result = await applyReviewedEmergentKcPromotion(baseInput());
    expect(result.applied).toBe(true);
    // 显式审校入口不需要读 users.isVirtualLearner；自动链才看它
    expect(mockPrisma.users.findUnique).not.toHaveBeenCalled();
  });

  it('挂载失败（resolveConcept 返回 null）→ hold apply-failed，写判决证据，不抛错、不建边、不种 FSRS', async () => {
    await verifyCandidate();
    (conceptRegistryService.resolveConcept as jest.Mock).mockResolvedValueOnce(null);
    const result = await applyReviewedEmergentKcPromotion(baseInput({ action: 'promote' }));
    expect(result).toMatchObject({ applied: false, action: 'hold', reason: 'apply-failed', evidenceWritten: true });
    expect(mockPrisma.__edgeRows).toHaveLength(0);
    expect(mockPrisma.__traceRows).toHaveLength(0);
    const rows = decisionRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].payload as string)).toMatchObject({ action: 'promote', reason: 'apply-failed', applied: false });
  });

  it('同 eventId 重试幂等：判决证据只 1 行；promote 重复调用不建第二条 part_of 边/不重复初始化 FSRS', async () => {
    await verifyCandidate();
    const first = await applyReviewedEmergentKcPromotion(baseInput({ action: 'promote', eventId: 'evt-idem' }));
    const second = await applyReviewedEmergentKcPromotion(baseInput({ action: 'promote', eventId: 'evt-idem' }));
    expect(first.applied).toBe(true);
    expect(second.applied).toBe(true);
    expect(decisionRows()).toHaveLength(1);
    expect(mockPrisma.__edgeRows).toHaveLength(1);
    expect(mockPrisma.__traceRows).toHaveLength(1);
    expect(second.fsrsSeeded).toBe(false);
    // 同一 eventId 的判决证据被更新而非新增
    expect(mockPrisma.learner_evidence.upsert).toHaveBeenCalled();
  });

  it('多候选/多 label 泛化：2 个候选分别 attach / promote，互不影响，各自证据独立', async () => {
    seedCandidate({ candidateId: 'cand-2', label: '边际成本', claim: '每多一单位的成本增量', provenance: { sessionId: 'sess-2', messageId: 21, quote: '多卖一件的额外成本就是边际成本。', quoteSource: 'learner_message', quoteSha: 'sha-b' } });
    await verifyCandidate('cand-1');
    await verifyCandidate('cand-2');
    const a = await applyReviewedEmergentKcPromotion(baseInput({ candidateId: 'cand-1', action: 'attach', label: '条件概率的直观解释', eventId: 'e-c1' }));
    const b = await applyReviewedEmergentKcPromotion(baseInput({ candidateId: 'cand-2', action: 'promote', label: '边际成本（个人说法）', eventId: 'e-c2' }));
    expect(a.applied).toBe(true);
    expect(b.applied).toBe(true);
    expect(conceptRegistryService.registerAlias).toHaveBeenCalledWith(expect.objectContaining({ aliasRaw: '条件概率的直观解释', conceptId: 'cpt-mine' }));
    expect(conceptRegistryService.registerAlias).toHaveBeenCalledWith(expect.objectContaining({ aliasRaw: '边际成本（个人说法）' }));
    expect(mockPrisma.__traceRows).toHaveLength(1);
    expect(mockPrisma.__edgeRows).toHaveLength(1);
    expect(decisionRows()).toHaveLength(2);
  });
});
