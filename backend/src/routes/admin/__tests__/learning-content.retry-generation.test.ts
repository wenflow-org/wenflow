/**
 * POST /paths/:id/retry-generation —— 重试路径生成（统一走学习域重试/重建链路）契约测试
 */
const mockFindLearningPathById = jest.fn();
const mockFindFirst = jest.fn();
const mockCheckIsAdmin = jest.fn();
const mockRegenerateFromGoal = jest.fn();
const mockGetPathGenerationRetry = jest.fn();
const mockRetryPathEnrichment = jest.fn();

jest.mock('../../../services/admin/learning-content.repo', () => ({
  __esModule: true,
  findLearningPathsForAdmin: jest.fn(),
  countLearningPathsWhere: jest.fn(),
  findLearningPathDetail: jest.fn(),
  findLearningPathById: (...args: unknown[]) => mockFindLearningPathById(...args),
  archiveLearningPath: jest.fn(),
  restoreLearningPath: jest.fn(),
  findLearningPathWithMilestoneCount: jest.fn(),
  deleteLearningPath: jest.fn(),
  getLearningContentStats: jest.fn(),
  findLatestVirtualSessionForPath: (learningPathId: string) => mockFindFirst({
    where: { learningPathId },
    orderBy: { createdAt: 'desc' },
  }),
}));

jest.mock('../../../services/admin/admin-access.service', () => ({
  checkIsAdmin: (...args: unknown[]) => mockCheckIsAdmin(...args),
}));

jest.mock('../../../services/learning/path-regeneration.service', () => ({
  __esModule: true,
  regeneratePathCoreFromStoredGoal: (...args: unknown[]) => mockRegenerateFromGoal(...args),
}));

jest.mock('../../../services/learning/learning.service', () => ({
  __esModule: true,
  default: {
    getPathGenerationRetry: (...args: unknown[]) => mockGetPathGenerationRetry(...args),
    retryPathEnrichment: (...args: unknown[]) => mockRetryPathEnrichment(...args),
  },
}));

jest.mock('../../../middleware/auth.middleware', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../../middleware/audit-context', () => ({
  setAuditAction: jest.fn(),
  setAuditBefore: jest.fn(),
  setAuditAfter: jest.fn(),
}));

jest.mock('../../../utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

jest.mock('../../../utils/test-account', () => ({
  buildRealUserWhere: async () => ({}),
}));

import router from '../learning-content';
import { toErrorPayload } from '../../../core/app-error';

type RouteLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean | undefined>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
};

function getPostHandler(path: string) {
  const stack = (router as unknown as { stack: RouteLayer[] }).stack;
  const layer = stack.find(
    (item: RouteLayer) => item.route?.path === path && item.route?.methods?.post
  );
  if (!layer?.route) throw new Error(`POST route not found: ${path}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

interface ErrorResponse {
  status: (code: number) => { json: (payload: unknown) => unknown };
}

function createResponse() {
  const res: { status: jest.Mock; json: jest.Mock } & ErrorResponse = {
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function createNext(res: ErrorResponse) {
  return (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body);
    }
  };
}

function createRequest(overrides: Record<string, unknown> = {}) {
  return {
    user: { userId: 'admin-1' },
    params: { id: 'path-1' },
    body: {},
    ...overrides,
  };
}

const failedPath = { id: 'path-1', userId: 'user-1', title: '失败路径', status: 'failed' };
const session = { id: 'sess-1', learningPathId: 'path-1', status: 'abandoned' };

describe('POST /paths/:id/retry-generation（重试路径生成）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCheckIsAdmin.mockResolvedValue(true);
    mockGetPathGenerationRetry.mockResolvedValue({ allowed: false, retryType: null, reason: 'not-failed' });
    mockRetryPathEnrichment.mockReset();
  });

  it('非管理员 → 403', async () => {
    mockCheckIsAdmin.mockResolvedValue(false);
    const res = createResponse();
    await getPostHandler('/paths/:id/retry-generation')(createRequest(), res, createNext(res));
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
  });

  it('路径不存在 → 404', async () => {
    mockFindLearningPathById.mockResolvedValue(null);
    const res = createResponse();
    await getPostHandler('/paths/:id/retry-generation')(createRequest(), res, createNext(res));
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it('失败态（无论是否有虚拟会话）→ 统一走主结构重建（goal 画像链路），200 + retryType=core', async () => {
    mockFindLearningPathById.mockResolvedValue(failedPath);
    mockFindFirst.mockResolvedValue(session);
    mockRegenerateFromGoal.mockResolvedValue({ runId: 'pgr_goal', mode: 'goal' });
    const res = createResponse();
    await getPostHandler('/paths/:id/retry-generation')(createRequest(), res, createNext(res));

    expect(mockRegenerateFromGoal).toHaveBeenCalledWith(failedPath);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { success: true, retryType: 'core', runId: 'pgr_goal', mode: 'goal' },
    });
  });

  it('active 但 stageDesign 失败（retryAllowed）→ retryPathEnrichment，200 + retryType=stageDesign', async () => {
    mockFindLearningPathById.mockResolvedValue({
      ...failedPath, status: 'active',
      aiPromptTemplate: JSON.stringify({ _generation: { core: 'succeeded', stageDesign: 'failed', lastError: '阶段任务设计超时' } }),
    });
    mockFindFirst.mockResolvedValue(null);
    mockGetPathGenerationRetry.mockResolvedValue({ allowed: true, retryType: 'stageDesign', reason: 'failed' });
    mockRetryPathEnrichment.mockResolvedValue({ accepted: true, retryType: 'stageDesign', mode: 'replace', retryCount: 1, runId: 'pgr_enrich' });
    const res = createResponse();
    await getPostHandler('/paths/:id/retry-generation')(createRequest(), res, createNext(res));

    expect(mockGetPathGenerationRetry).toHaveBeenCalledWith('path-1', 'user-1');
    expect(mockRetryPathEnrichment).toHaveBeenCalledWith('path-1', 'user-1');
    expect(mockRegenerateFromGoal).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { success: true, retryType: 'stageDesign', runId: 'pgr_enrich', mode: 'replace' },
    });
  });

  it('非失败态且未允许 stageDesign 重试 → 409', async () => {
    mockFindLearningPathById.mockResolvedValue({ ...failedPath, status: 'active' });
    mockFindFirst.mockResolvedValue(null);
    mockGetPathGenerationRetry.mockResolvedValue({ allowed: false, retryType: null, reason: 'not-failed' });
    const res = createResponse();
    await getPostHandler('/paths/:id/retry-generation')(createRequest(), res, createNext(res));
    expect(mockRetryPathEnrichment).not.toHaveBeenCalled();
    expect(mockRegenerateFromGoal).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({ message: '当前路径无需重试生成', status: 409 }),
      })
    );
  });

  it('主结构重建失败 → 原因透传（冲突 409）', async () => {
    mockFindLearningPathById.mockResolvedValue(failedPath);
    mockFindFirst.mockResolvedValue(null);
    const conflict = Object.assign(new Error('该路径已有进行中的生成任务'), { code: 'PATH_MUTATION_IN_PROGRESS', status: 409 });
    mockRegenerateFromGoal.mockRejectedValue(conflict);
    const res = createResponse();
    await getPostHandler('/paths/:id/retry-generation')(createRequest(), res, createNext(res));
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, error: expect.objectContaining({ message: '该路径已有进行中的生成任务', status: 409 }) })
    );
  });
});
