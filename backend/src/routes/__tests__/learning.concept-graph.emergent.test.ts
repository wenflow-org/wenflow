/**
 * C 端 GET /api/learning/concept-graph 的涌现候选 overlay（task-12）。
 *
 * 证明：主图响应字段原样保留，新增 emergentCandidates 与 meta.emergentCandidateCount；
 * overlay 抛错时 fail-open（主图仍 200、候选为空、warn）；pathId 参数与归属校验保持原样。
 */
const mockBuildGraphView = jest.fn();
const mockListEmergentCandidateGraph = jest.fn();
const mockFindLearningPathById = jest.fn();
const mockLoggerWarn = jest.fn();

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../../utils/logger', () => ({
  logger: {
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock('../../services/learning/learning-routes.repo', () => ({
  findLearningPathById: (...args: unknown[]) => mockFindLearningPathById(...args),
}));
jest.mock('../../services/learning/learning.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../coordinators/path.coordinator', () => ({ __esModule: true, default: {} }));
jest.mock('../../services/learning/goal-triage-evidence', () => ({ resolveGoalTriageEvidenceForUser: jest.fn() }));
jest.mock('../../services/learner/concept-graph.service', () => ({
  conceptGraphService: { buildGraphView: (...args: unknown[]) => mockBuildGraphView(...args) },
}));
jest.mock('../../services/learner/emergent-candidate-graph.service', () => ({
  listEmergentCandidateGraph: (...args: unknown[]) => mockListEmergentCandidateGraph(...args),
}));
jest.mock('../../services/learning/generation/kc-retry', () => ({ requestPathKcRetry: jest.fn() }));
jest.mock('../learning.helpers', () => ({
  withPathContext: jest.fn(),
  toPathMutationConflictError: jest.fn(() => null),
  toGoalTriageRejectionError: jest.fn(() => null),
  stripPathGenerationInternals: (value: unknown) => value,
  generatePathSchema: {},
  createPathSchema: {},
}));

import { ForbiddenError, NotFoundError } from '../../core/app-error';
import { getConceptGraphHandler } from '../learning.paths.handlers';

type RouteHandler = typeof getConceptGraphHandler;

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

async function run(handler: RouteHandler, req: unknown): Promise<{ res: MockResponse; nextError: unknown }> {
  const res = createResponse();
  let nextError: unknown;
  const next = (error?: unknown) => { nextError = error; };
  type HandlerArgs = Parameters<RouteHandler>;
  await handler(req as HandlerArgs[0], res as unknown as HandlerArgs[1], next as unknown as HandlerArgs[2]);
  return { res, nextError };
}

const baseReq = { user: { userId: 'u1' }, query: {} as Record<string, unknown>, params: {} };

beforeEach(() => {
  jest.clearAllMocks();
  mockBuildGraphView.mockResolvedValue(VIEW);
  mockListEmergentCandidateGraph.mockResolvedValue([OVERLAY_ITEM]);
  mockFindLearningPathById.mockResolvedValue({ id: 'p1', userId: 'u1' });
});

describe('GET /api/learning/concept-graph · 涌现候选 overlay', () => {
  it('保留主图 nodes/edges/meta，合并 emergentCandidates 与 meta.emergentCandidateCount，并把 view.nodes 作为 anchorNodes', async () => {
    const { res, nextError } = await run(getConceptGraphHandler, baseReq);

    expect(nextError).toBeUndefined();
    expect(res.statusCode).toBe(200);
    expect(mockBuildGraphView).toHaveBeenCalledWith('u1', { pathId: null });
    expect(mockListEmergentCandidateGraph).toHaveBeenCalledWith('u1', { pathId: null, anchorNodes: VIEW.nodes });

    const data = res.body!.data;
    expect(res.body!.success).toBe(true);
    expect(data.nodes).toEqual(VIEW.nodes);
    expect(data.edges).toEqual(VIEW.edges);
    expect(data.emergentCandidates).toEqual([OVERLAY_ITEM]);
    expect(data.meta).toEqual({ ...VIEW.meta, emergentCandidateCount: 1 });
    // 原有 meta 字段一个不少，只新增计数
    expect(data.meta).toMatchObject({ nodeCount: 2, edgeCount: 1, totalConcepts: 2, totalEdges: 1, truncated: false, paths: [] });
  });

  it('overlay 抛错 fail-open：主图仍 200 返回，emergentCandidates=[]、count=0，并记 warn', async () => {
    mockListEmergentCandidateGraph.mockRejectedValue(new Error('evidence db down'));
    const { res, nextError } = await run(getConceptGraphHandler, baseReq);

    expect(nextError).toBeUndefined();
    expect(res.statusCode).toBe(200);
    expect(res.body!.success).toBe(true);
    expect(res.body!.data.nodes).toEqual(VIEW.nodes);
    expect(res.body!.data.edges).toEqual(VIEW.edges);
    expect(res.body!.data.emergentCandidates).toEqual([]);
    expect(res.body!.data.meta).toEqual({ ...VIEW.meta, emergentCandidateCount: 0 });
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    expect(String(mockLoggerWarn.mock.calls[0][0])).toContain('涌现候选 overlay');
    expect(mockLoggerWarn.mock.calls[0][1]).toMatchObject({ userId: 'u1', pathId: null, error: 'evidence db down' });
  });

  it('pathId 归属校验通过后，pathId（trim）同时传给主图与 overlay 查询', async () => {
    const { res, nextError } = await run(getConceptGraphHandler, { ...baseReq, query: { pathId: '  p1  ' } });

    expect(nextError).toBeUndefined();
    expect(mockFindLearningPathById).toHaveBeenCalledWith('p1');
    expect(mockBuildGraphView).toHaveBeenCalledWith('u1', { pathId: 'p1' });
    expect(mockListEmergentCandidateGraph).toHaveBeenCalledWith('u1', { pathId: 'p1', anchorNodes: VIEW.nodes });
    expect(res.statusCode).toBe(200);
  });

  it('pathId 权限检查保持原样：路径不存在 NotFound、非本人 Forbidden，且不查主图/overlay', async () => {
    mockFindLearningPathById.mockResolvedValue(null);
    let result = await run(getConceptGraphHandler, { ...baseReq, query: { pathId: 'missing' } });
    expect(result.nextError).toBeInstanceOf(NotFoundError);
    expect(mockBuildGraphView).not.toHaveBeenCalled();
    expect(mockListEmergentCandidateGraph).not.toHaveBeenCalled();

    mockFindLearningPathById.mockResolvedValue({ id: 'p2', userId: 'someone-else' });
    result = await run(getConceptGraphHandler, { ...baseReq, query: { pathId: 'p2' } });
    expect(result.nextError).toBeInstanceOf(ForbiddenError);
    expect(mockBuildGraphView).not.toHaveBeenCalled();
    expect(mockListEmergentCandidateGraph).not.toHaveBeenCalled();
  });

  it('2027-01-01 HOME-01/02：已归档（archived）路径不再提供图谱——按 NotFound 处理，不查主图/overlay', async () => {
    mockFindLearningPathById.mockResolvedValue({ id: 'p_arch', userId: 'u1', status: 'archived' });
    const result = await run(getConceptGraphHandler, { ...baseReq, query: { pathId: 'p_arch' } });
    expect(result.nextError).toBeInstanceOf(NotFoundError);
    expect(mockBuildGraphView).not.toHaveBeenCalled();
    expect(mockListEmergentCandidateGraph).not.toHaveBeenCalled();
  });

  it('2027-01-01 HOME-02：聚合视图的涌现候选只保留当前可见（未归档）路径的线索', async () => {
    mockBuildGraphView.mockResolvedValue({
      ...VIEW,
      meta: { ...VIEW.meta, paths: [{ id: 'p_active', title: '在学路径' }] },
    });
    mockListEmergentCandidateGraph.mockResolvedValue([
      { ...OVERLAY_ITEM, candidateId: 'c_active', pathId: 'p_active' },
      { ...OVERLAY_ITEM, candidateId: 'c_archived', pathId: 'p_archived' },
      { ...OVERLAY_ITEM, candidateId: 'c_global', pathId: null },
    ]);
    const { res, nextError } = await run(getConceptGraphHandler, baseReq);
    expect(nextError).toBeUndefined();
    const ids = res.body!.data.emergentCandidates.map((item: Record<string, unknown>) => item.candidateId);
    expect(ids).toEqual(['c_active', 'c_global']);
    expect(res.body!.data.meta.emergentCandidateCount).toBe(2);
  });
});
