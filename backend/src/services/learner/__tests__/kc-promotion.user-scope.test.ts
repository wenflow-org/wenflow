/**
 * 用户 KC 升格的用户隔离回归（2026-12-03）。
 *
 * 锚键 `kc:<pathId>:<kcId>` 是用户级的（`concept_aliases` 唯一键 = userId + aliasNorm）：
 * 同一 pathId 可以在多个学习者名下各有一套（库内实测 lp_1794505141732_kyz4mkz 同属 2 个用户）。
 * 主干读取若不按 userId 过滤，会拿到别人的 conceptId，attach/promote 就把本用户的别名和
 * part_of 边挂到别人的概念上。
 *
 * 走生产接线（真实 evaluateLessonKcPromotion + 假 prisma 表），假表如实执行 where 条件，
 * 并把**别人的锚键排在前面**——漏掉 userId 时词面首个命中的就是别人的概念。
 */
jest.mock('../../../config/database', () => {
  type AliasRow = { id: string; userId: string; conceptId: string; aliasNorm: string; aliasRaw: string; source: string };
  type ConceptRow = { id: string; userId: string; canonicalLabel: string; level: string };
  type LedgerRow = {
    id: string; userId: string; conceptId: string | null; conceptKey: string; canonicalLabel: string | null;
    hypothesis: string; evidence: string | null; status: string; confidence: number; occurrenceCount: number;
    lastSessionId: string | null;
  };

  const aliasRows: AliasRow[] = [];
  const conceptRows: ConceptRow[] = [];
  const ledgerRows: LedgerRow[] = [];

  return {
    __esModule: true,
    default: {
      concept_aliases: {
        __rows: aliasRows,
        findMany: jest.fn(async ({ where }: { where: { userId?: string; aliasNorm?: { startsWith?: string } } }) =>
          aliasRows.filter((row) =>
            (where.userId === undefined || row.userId === where.userId)
            && (where.aliasNorm?.startsWith === undefined || row.aliasNorm.startsWith(where.aliasNorm.startsWith)))),
      },
      concepts: {
        __rows: conceptRows,
        findMany: jest.fn(async ({ where }: { where: { id?: { in?: string[] }; userId?: string; level?: string } }) =>
          conceptRows.filter((row) =>
            (where.id?.in === undefined || where.id.in.includes(row.id))
            && (where.userId === undefined || row.userId === where.userId)
            && (where.level === undefined || row.level === where.level))),
      },
      misconception_ledger: {
        __rows: ledgerRows,
        findMany: jest.fn(async ({ where }: { where: { userId?: string; lastSessionId?: string | null; status?: { in?: string[] } } }) =>
          ledgerRows.filter((row) =>
            (where.userId === undefined || row.userId === where.userId)
            && (where.lastSessionId === undefined || row.lastSessionId === where.lastSessionId)
            && (where.status?.in === undefined || where.status.in.includes(row.status)))),
      },
      learning_paths: { findUnique: jest.fn(async () => ({ title: '几何全等判定' })) },
      users: { findUnique: jest.fn(async () => ({ isVirtualLearner: true })) },
      learner_evidence: { upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => create) },
    },
  };
});

// 运营者不启用决策模型 → 确定性兜底；主干是否覆盖完全由 loadBackbone 的结果决定。
jest.mock('../../decision', () => ({
  decide: jest.fn(),
  isDecisionEnabled: () => false,
  isDecisionConfigured: () => false,
  isJudgeGatewayConfiguredSync: () => false,
  isJudgeGatewayConfigured: jest.fn(async () => false),
  registerJudge: jest.fn(),
  runJudge: jest.fn(),
}));

jest.mock('../concept-registry.service', () => ({
  __esModule: true,
  conceptRegistryService: {
    resolveConcept: jest.fn(async () => null),
    registerAlias: jest.fn(async () => ({ registered: true })),
  },
}));

import prisma from '../../../config/database';
import { conceptRegistryService } from '../concept-registry.service';
import { isJudgeGatewayConfigured, runJudge } from '../../decision';
import { evaluateLessonKcPromotion } from '../KcPromotionService';

const mockPrisma = prisma as unknown as {
  concept_aliases: { __rows: Array<Record<string, string>> };
  concepts: { __rows: Array<Record<string, string>> };
  misconception_ledger: { __rows: Array<Record<string, unknown>> };
  learner_evidence: { upsert: jest.Mock };
};

const KC_LABEL = '用AAS判定三角形全等';
const PATH_ID = 'path-1';

/** 别人的锚键排在前面：不过滤 userId 时，词面首个命中的就是 user-a 的概念 */
const seedTwoUsersSharingPath = () => {
  mockPrisma.concept_aliases.__rows.push(
    { id: 'cal-a', userId: 'user-a', conceptId: 'cpt-a-aas', aliasNorm: `kc:${PATH_ID}:kc-1a`, aliasRaw: KC_LABEL, source: 'write_time' },
    { id: 'cal-b', userId: 'user-b', conceptId: 'cpt-b-aas', aliasNorm: `kc:${PATH_ID}:kc-1a`, aliasRaw: KC_LABEL, source: 'write_time' },
  );
  mockPrisma.concepts.__rows.push(
    { id: 'cpt-a-aas', userId: 'user-a', canonicalLabel: KC_LABEL, level: 'kc' },
    { id: 'cpt-b-aas', userId: 'user-b', canonicalLabel: KC_LABEL, level: 'kc' },
  );
};

const seedCandidate = (overrides: Partial<{ conceptId: string | null; conceptKey: string }> = {}) => {
  mockPrisma.misconception_ledger.__rows.push({
    id: 'mc-1', userId: 'user-b', conceptId: null, conceptKey: 'AAS判定三角形全等',
    canonicalLabel: 'AAS的边须为夹边', hypothesis: '把任意一组对应边都当成夹边', evidence: null,
    status: 'confirmed', confidence: 75, occurrenceCount: 3, lastSessionId: 'session-1',
    ...overrides,
  });
};

const run = () => evaluateLessonKcPromotion({
  userId: 'user-b', pathId: PATH_ID, sessionId: 'session-1', eventId: 'evt-1', occurredAt: new Date(),
});

const decisionPayload = () => {
  const args = mockPrisma.learner_evidence.upsert.mock.calls[0]?.[0] as { create: { payload: string } } | undefined;
  if (!args) throw new Error('learner_evidence.upsert 未被调用');
  return JSON.parse(args.create.payload) as {
    action: string; reason: string; mode: string; fallback: string | null; applied: boolean;
    applyResult: { parentConceptId?: string } | null;
  };
};

const originalMode = process.env.KC_PROMOTION_MODE;
const originalEnabled = process.env.KC_PROMOTION_ENABLED;

describe('用户 KC 升格：主干读取按 userId 隔离', () => {
  beforeEach(() => {
    process.env.KC_PROMOTION_MODE = 'apply';
    delete process.env.KC_PROMOTION_ENABLED;
    for (const table of [mockPrisma.concept_aliases, mockPrisma.concepts, mockPrisma.misconception_ledger]) {
      table.__rows.length = 0;
    }
    jest.clearAllMocks();
  });

  afterEach(() => {
    if (originalMode === undefined) delete process.env.KC_PROMOTION_MODE;
    else process.env.KC_PROMOTION_MODE = originalMode;
    if (originalEnabled === undefined) delete process.env.KC_PROMOTION_ENABLED;
    else process.env.KC_PROMOTION_ENABLED = originalEnabled;
  });

  it('同一路径的锚键同属两个用户时，别名只挂到本用户的主干概念上', async () => {
    seedTwoUsersSharingPath();
    seedCandidate();

    const summary = await run();

    expect(summary).toMatchObject({ candidates: 1, applied: 1, actions: { attach: 1, promote: 0, hold: 0 } });
    expect(conceptRegistryService.registerAlias).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-b', conceptId: 'cpt-b-aas', source: 'kc-promotion',
    }));
    expect(conceptRegistryService.registerAlias).not.toHaveBeenCalledWith(expect.objectContaining({ conceptId: 'cpt-a-aas' }));
    expect(decisionPayload()).toMatchObject({
      action: 'attach', mode: 'deterministic-fallback', fallback: 'disabled', applied: true,
      applyResult: { parentConceptId: 'cpt-b-aas' },
    });
  });

  it('本用户在该路径下没有主干锚键时不借用他人的：fail-closed 为 hold，不登记任何别名', async () => {
    seedTwoUsersSharingPath();
    // 只有 user-a 在这条路径下物化过主干
    mockPrisma.concept_aliases.__rows.splice(1, 1);
    mockPrisma.concepts.__rows.splice(1, 1);
    seedCandidate();

    const summary = await run();

    expect(summary).toMatchObject({ candidates: 1, applied: 0, actions: { attach: 0, promote: 0, hold: 1 } });
    expect(conceptRegistryService.registerAlias).not.toHaveBeenCalled();
    expect(conceptRegistryService.resolveConcept).not.toHaveBeenCalled();
    expect(decisionPayload()).toMatchObject({
      action: 'hold', reason: 'no-parent-concept', mode: 'deterministic-fallback', fallback: 'disabled', applied: false,
    });
  });

  it('决策模型/候选给出的父节点不在本用户主干集合 → hold parent-not-in-backbone，不挂载', async () => {
    seedTwoUsersSharingPath();
    seedCandidate({ conceptId: 'cpt-foreign' });
    (isJudgeGatewayConfigured as jest.Mock).mockResolvedValueOnce(true);
    (runJudge as jest.Mock).mockResolvedValueOnce({
      ok: true,
      value: { realGap: 0.9, covered: 0.9 },
      provider: 'test-provider',
      model: 'test-model',
    });

    const summary = await run();

    expect(summary).toMatchObject({ candidates: 1, applied: 0, actions: { hold: 1 } });
    expect(conceptRegistryService.registerAlias).not.toHaveBeenCalled();
    expect(conceptRegistryService.resolveConcept).not.toHaveBeenCalled();
    expect(decisionPayload()).toMatchObject({ action: 'hold', reason: 'parent-not-in-backbone', applied: false });
  });
});
