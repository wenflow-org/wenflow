/**
 * 学习证据接口 /:userId/evidence 的路径生成事件去重（2026-12-05 走查）。
 *
 * 渐进式生成是「一个阶段跑完发一条」，重跑/重试会让同一条路径的同一批产出再发一次，
 * 管理端时间线上就是两条逐字相同的「路径生成 · 阶段 1 · 3 个任务 / 1 个里程碑」。
 * 读侧按「路径 + 声明阶段 + 产出规模」折叠并保留最新一条；不同阶段的不会被误折叠。
 * 同时锁住行内文案不再重复事件标题里的「生成」。
 */
const mockListDomainEvidence = jest.fn();
const mockFindCalibrationEvidence = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { learning_paths: { findMany: jest.fn().mockResolvedValue([]) } },
}));
jest.mock('../../../middleware/auth.middleware', () => ({ authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next() }));
jest.mock('../../../services/admin/admin-access.service', () => ({ checkIsAdmin: jest.fn().mockResolvedValue(true) }));
jest.mock('../../../modules/virtual-lab/services/simulated-clock-scope', () => ({
  withUserSimulatedClock: (_userId: string, fn: (cached: boolean) => unknown) => fn(false),
}));
jest.mock('../../../services/learner/LearnerSnapshotRefreshService', () => ({
  learnerSnapshotRefreshService: {
    refresh: jest.fn(),
    getLatest: jest.fn(),
    isVirtualLearner: jest.fn().mockResolvedValue(false),
    listDomainEvidence: (...args: unknown[]) => mockListDomainEvidence(...args),
  },
}));
jest.mock('../../../services/learning/learning-state.service', () => ({
  __esModule: true,
  default: { getStateTrendWindow: jest.fn().mockResolvedValue({ trends: [] }) },
}));
jest.mock('../../../services/admin/profile-learner-models.repo', () => ({
  findCalibrationEvidence: (...args: unknown[]) => mockFindCalibrationEvidence(...args),
  findDisplayPathFallback: jest.fn(),
  findPathHistory: jest.fn(),
  findSubtaskTitlesByIds: jest.fn(),
}));
jest.mock('../../../agents/profile-learner-model-agent/profile-aggregator', () => ({
  profileAggregator: { buildPathNarrative: jest.fn() },
}));

import { learnerSnapshotRefreshService } from '../../../services/learner/LearnerSnapshotRefreshService';
import router from '../profile-learner-models';

function evidenceHandler() {
  const stack = (router as unknown as {
    stack: Array<{
      route?: {
        path?: string;
        methods?: { get?: boolean };
        stack: Array<{ handle: (...args: unknown[]) => unknown }>;
      };
    }>;
  }).stack;
  const layer = stack.find(
    (item) => item.route?.path === '/:userId/evidence' && item.route?.methods?.get,
  );
  if (!layer?.route) throw new Error('Route not found: GET /:userId/evidence');
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

const PATH = 'lp_1';

let seq = 0;
function event(evidenceType: string, occurredAt: string, payload: Record<string, unknown> | null, pathId: string | null = PATH) {
  seq += 1;
  return {
    id: `ev_${seq}`,
    evidenceType,
    confidence: 1,
    occurredAt: new Date(occurredAt),
    pathId,
    taskId: null,
    sessionId: null,
    payload: payload ? JSON.stringify(payload) : null,
  };
}

async function callEvidence() {
  const res = createResponse();
  await evidenceHandler()(
    { params: { userId: 'u1' }, query: {}, user: { userId: 'admin1' } },
    res,
  );
  return res;
}

beforeEach(() => {
  seq = 0;
  mockListDomainEvidence.mockReset();
  mockFindCalibrationEvidence.mockReset().mockResolvedValue([]);
  (learnerSnapshotRefreshService.refresh as jest.Mock).mockResolvedValue({
    knowledgeMemory: { currentPath: { recentEvidence: [] } },
  });
});

describe('GET /:userId/evidence · 路径生成事件折叠', () => {
  it('同路径同阶段同规模的重复事件只留最新一条', async () => {
    mockListDomainEvidence.mockResolvedValue([
      event('path:generated', '2026-12-05T10:00:00.000Z', { stageNumbers: [1], taskCount: 3, milestoneCount: 1 }),
      event('path:generated', '2026-12-05T09:00:00.000Z', { stageNumbers: [1], taskCount: 3, milestoneCount: 1 }),
      event('path:generated', '2026-12-05T08:00:00.000Z', { stageNumbers: [1], taskCount: 3, milestoneCount: 1 }),
    ]);
    const res = await callEvidence();
    const body = res.json.mock.calls[0][0];
    expect(body.data.domain).toHaveLength(1);
    expect(body.data.domain[0].happenedAt).toBe('2026-12-05T10:00:00.000Z');
  });

  it('不同阶段的生成事件都要保留（渐进式生成本来就是一阶段一条）', async () => {
    mockListDomainEvidence.mockResolvedValue([
      event('path:generated', '2026-12-05T10:00:00.000Z', { stageNumbers: [2], taskCount: 4, milestoneCount: 1 }),
      event('path:generated', '2026-12-05T09:00:00.000Z', { stageNumbers: [1], taskCount: 3, milestoneCount: 1 }),
    ]);
    const res = await callEvidence();
    expect(res.json.mock.calls[0][0].data.domain).toHaveLength(2);
  });

  it('不同路径的相同规模不互相折叠', async () => {
    mockListDomainEvidence.mockResolvedValue([
      event('path:generated', '2026-12-05T10:00:00.000Z', { stageNumbers: [1], taskCount: 3 }, 'lp_b'),
      event('path:generated', '2026-12-05T09:00:00.000Z', { stageNumbers: [1], taskCount: 3 }, 'lp_a'),
    ]);
    const res = await callEvidence();
    expect(res.json.mock.calls[0][0].data.domain).toHaveLength(2);
  });

  it('非路径生成事件不受影响（同类型重复也照常保留）', async () => {
    mockListDomainEvidence.mockResolvedValue([
      event('goal:understanding:updated', '2026-12-05T10:00:00.000Z', { surfaceGoal: '写出周报取数查询' }),
      event('goal:understanding:updated', '2026-12-05T09:00:00.000Z', { surfaceGoal: '写出周报取数查询' }),
    ]);
    const res = await callEvidence();
    expect(res.json.mock.calls[0][0].data.domain).toHaveLength(2);
  });

  it('折叠后阶段号不跳号：两阶段各留一条时读作阶段 1 / 阶段 2', async () => {
    // 老事件没有 stageNumbers，靠同路径时间升序排名；被折叠的行不参与排名
    mockListDomainEvidence.mockResolvedValue([
      event('path:generated', '2026-12-05T10:00:00.000Z', { taskCount: 4, milestoneCount: 1 }),
      event('path:generated', '2026-12-05T09:30:00.000Z', { taskCount: 4, milestoneCount: 1 }),
      event('path:generated', '2026-12-05T09:00:00.000Z', { taskCount: 3, milestoneCount: 1 }),
    ]);
    const res = await callEvidence();
    const domain = res.json.mock.calls[0][0].data.domain;
    // 09:30 与 10:00 规模相同 → 折叠；剩 09:00 与 10:00 两条
    expect(domain).toHaveLength(2);
    expect(domain[0].detail).toContain('阶段 2')
    expect(domain[1].detail).toContain('阶段 1')
  });

  it('行内文案不再重复事件标题的「生成」', async () => {
    mockListDomainEvidence.mockResolvedValue([
      event('path:generated', '2026-12-05T10:00:00.000Z', { stageNumbers: [1], taskCount: 3, milestoneCount: 1 }),
    ]);
    const res = await callEvidence();
    const detail = res.json.mock.calls[0][0].data.domain[0].detail;
    expect(detail).toBe('阶段 1 · 3 个任务 / 1 个里程碑');
    expect(detail).not.toContain('生成');
  });

  it('产出规模缺失时给「已完成」，不留空行内文', async () => {
    mockListDomainEvidence.mockResolvedValue([
      event('path:generated', '2026-12-05T10:00:00.000Z', { stageNumbers: [1] }),
    ]);
    const res = await callEvidence();
    expect(res.json.mock.calls[0][0].data.domain[0].detail).toBe('阶段 1 · 已完成');
  });
});
