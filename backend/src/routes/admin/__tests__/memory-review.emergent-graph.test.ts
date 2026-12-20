/**
 * B 端 GET /api/admin/memory-review/:userId/concept-graph 的涌现候选 overlay（task-12）。
 *
 * 证明：管理员可见主图 + emergentCandidates + meta.emergentCandidateCount；
 * overlay 抛错 fail-open（主图仍 200、候选为空、warn）；ensureAdmin 权限语义保持原样（非管理员 403）。
 */
export {};

type RouteHandler = (...args: unknown[]) => unknown;

const usersFindUnique = jest.fn();
const mockBuildGraphView = jest.fn();
const mockListEmergentCandidateGraph = jest.fn();
const mockLoggerWarn = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    users: { findUnique: usersFindUnique, findMany: jest.fn() },
    memory_traces: { groupBy: jest.fn(), findMany: jest.fn() },
    learner_projections: { findMany: jest.fn() },
    learner_evidence: { findMany: jest.fn() },
  },
}));
jest.mock('../../../middleware/auth.middleware', () => ({ authMiddleware: jest.fn() }));
jest.mock('../../../utils/logger', () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
  },
}));
jest.mock('../../../services/memory/review-plan.service', () => ({
  reviewPlanService: { buildReviewPlan: jest.fn() },
}));
jest.mock('../../../services/learner/ConceptConsolidatorService', () => ({
  CONSOLIDATION_AUDIT_PROJECTION_SCOPE: 'concept-consolidation',
  MERGE_RECORD_EVIDENCE_TYPE: 'concept:merge:applied',
  parseMergeRecord: (payload: string | null) => {
    if (!payload) return null;
    try { return JSON.parse(payload) as unknown; } catch { return null; }
  },
  classifyProposals: (proposals: unknown[] | null | undefined) =>
    (Array.isArray(proposals) ? proposals.map((item) => ({ ...(item as Record<string, unknown>), track: 'review' })) : []),
  conceptConsolidatorService: {
    getAudit: jest.fn(),
    consolidate: jest.fn(),
    applyProposals: jest.fn(),
    rollbackMerge: jest.fn(),
    listAppliedMerges: jest.fn().mockResolvedValue([]),
    listAppliedAliasMerges: jest.fn().mockResolvedValue([]),
    listCandidates: jest.fn().mockResolvedValue(null),
    applyConfirmed: jest.fn(),
    rejectProposals: jest.fn(),
  },
}));
jest.mock('../../../services/learner/concept-graph.service', () => ({
  conceptGraphService: { buildGraphView: (...args: unknown[]) => mockBuildGraphView(...args) },
}));
jest.mock('../../../services/learner/emergent-candidate-graph.service', () => ({
  listEmergentCandidateGraph: (...args: unknown[]) => mockListEmergentCandidateGraph(...args),
}));

import memoryReviewRouter from '../memory-review';
import { toErrorPayload } from '../../../core/app-error';

const VIEW = {
  nodes: [
    {
      id: 'cpt_float', label: '浮点数精度', level: 'concept', taxonomy: null, masteryScore: 0.4,
      stability: 'fragile', extractionCount: 3, lastSeenAt: null, practice: null,
    },
    {
      id: 'cpt_loop', label: '循环结构', level: 'concept', taxonomy: null, masteryScore: null,
      stability: null, extractionCount: 0, lastSeenAt: null, practice: null,
    },
  ],
  edges: [{ fromConceptId: 'cpt_float', toConceptId: 'cpt_loop', relation: 'prerequisite' }],
  meta: { nodeCount: 2, edgeCount: 1, totalConcepts: 2, totalEdges: 1, truncated: false, paths: [] },
};

const OVERLAY_ITEM = {
  candidateId: 'kcc_1',
  label: '浮点数精度丢失',
  claim: '浮点数无法精确表示所有十进制小数',
  kind: 'new_knowledge_point',
  relation: 'extension',
  novelty: 'novel',
  relevance: 'next_lesson',
  confidence: 0.82,
  rationale: '与课堂例子一致',
  anchorKc: '浮点数精度',
  anchorNodeId: 'cpt_float',
  anchorNodeLabel: '浮点数精度',
  quote: '我原来不知道浮点数会精度丢失',
  quoteSource: 'learner_message',
  messageId: 12,
  sessionId: 'sess_1',
  taskId: 'task_1',
  pathId: 'path_1',
  createdAt: '2026-12-20T10:00:00.000Z',
  feedEligible: true,
};

interface MockResponse {
  statusCode: number;
  body: { success: boolean; data: Record<string, unknown> & { meta: Record<string, unknown>; nodes: unknown[]; emergentCandidates: unknown[] } } | undefined;
  status: jest.Mock;
  json: jest.Mock;
}

function createResponse(): MockResponse {
  const res: MockResponse = { statusCode: 200, body: undefined, status: jest.fn(), json: jest.fn() };
  res.status.mockImplementation((code: number) => { res.statusCode = code; return res; });
  res.json.mockImplementation((payload: unknown) => {
    res.body = payload as MockResponse['body'];
    return res;
  });
  return res;
}

async function run(handler: RouteHandler, req: unknown): Promise<MockResponse> {
  const res = createResponse();
  const next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body);
    }
  };
  await handler(req, res, next);
  return res;
}

interface RouteLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack: Array<{ handle: RouteHandler }>;
  };
}

function getRouteHandler(router: unknown, path: string, method: string): RouteHandler {
  const layer = (router as { stack: RouteLayer[] }).stack.find(
    (item) => item.route?.path === path && item.route?.methods?.[method],
  );
  if (!layer || !layer.route) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

const adminReq = { user: { userId: 'admin-1' }, params: { userId: 'u1' }, query: {} as Record<string, unknown> };

beforeEach(() => {
  jest.clearAllMocks();
  usersFindUnique.mockResolvedValue({ isAdmin: true });
  mockBuildGraphView.mockResolvedValue(VIEW);
  mockListEmergentCandidateGraph.mockResolvedValue([OVERLAY_ITEM]);
});

describe('GET /api/admin/memory-review/:userId/concept-graph · 涌现候选 overlay', () => {
  it('管理员：保留主图 nodes/edges/meta，合并 emergentCandidates 与 meta.emergentCandidateCount，anchorNodes=view.nodes', async () => {
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/concept-graph', 'get'), {
      ...adminReq,
      query: { pathId: ' p1 ' },
    });

    expect(res.statusCode).toBe(200);
    expect(usersFindUnique).toHaveBeenCalledWith({ where: { id: 'admin-1' }, select: { isAdmin: true } });
    expect(mockBuildGraphView).toHaveBeenCalledWith('u1', { pathId: 'p1' });
    expect(mockListEmergentCandidateGraph).toHaveBeenCalledWith('u1', { pathId: 'p1', anchorNodes: VIEW.nodes });

    const data = res.body!.data;
    expect(res.body!.success).toBe(true);
    expect(data.nodes).toEqual(VIEW.nodes);
    expect(data.edges).toEqual(VIEW.edges);
    expect(data.emergentCandidates).toEqual([OVERLAY_ITEM]);
    expect(data.meta).toEqual({ ...VIEW.meta, emergentCandidateCount: 1 });
    expect(data.meta).toMatchObject({ nodeCount: 2, edgeCount: 1, totalConcepts: 2, totalEdges: 1, truncated: false, paths: [] });
  });

  it('overlay 抛错 fail-open：主图仍 200 返回，emergentCandidates=[]、count=0，并记 warn', async () => {
    mockListEmergentCandidateGraph.mockRejectedValue(new Error('overlay boom'));
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/concept-graph', 'get'), { ...adminReq });

    expect(res.statusCode).toBe(200);
    expect(res.body!.success).toBe(true);
    expect(res.body!.data.nodes).toEqual(VIEW.nodes);
    expect(res.body!.data.edges).toEqual(VIEW.edges);
    expect(res.body!.data.emergentCandidates).toEqual([]);
    expect(res.body!.data.meta).toEqual({ ...VIEW.meta, emergentCandidateCount: 0 });
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    expect(String(mockLoggerWarn.mock.calls[0][0])).toContain('涌现候选 overlay');
    expect(mockLoggerWarn.mock.calls[0][1]).toMatchObject({ userId: 'u1', pathId: null, error: 'overlay boom' });
  });

  it('ensureAdmin 保持原样：非管理员 403，且不查主图/overlay', async () => {
    usersFindUnique.mockResolvedValue({ isAdmin: false });
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/concept-graph', 'get'), { ...adminReq });

    expect(res.statusCode).toBe(403);
    expect(mockBuildGraphView).not.toHaveBeenCalled();
    expect(mockListEmergentCandidateGraph).not.toHaveBeenCalled();
  });
});
