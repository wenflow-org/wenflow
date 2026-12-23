/**
 * 管理端学习路径列表「最近活动」取值口径（2026-10-14 用户纠偏「列表排序改用真实钟列」）
 *
 * 病根：虚拟学习者的日期模拟把 `learning_paths.updatedAt` 写成模拟日（通常是未来日期），
 * 列表直接按 updatedAt 排序会让虚拟路径霸榜、真实学习者永沉底，前端 timeAgo 还会把未来时间
 * 渲染成「刚刚」。本护栏锁：`lastActivityAt` 只取真墙钟锚点 —— future updatedAt 被丢弃，
 * 名下会话 createdAt 参与取值；且 orderBy 不再走 updatedAt。
 */
const mockPrisma = {
  users: { findMany: jest.fn() },
  learning_paths: { findMany: jest.fn(), count: jest.fn(), groupBy: jest.fn() },
  milestones: { count: jest.fn() },
  subtasks: { count: jest.fn() },
  teaching_sessions: { groupBy: jest.fn() },
};

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));

import { findLearningPathsForAdmin, getLearningContentStats } from '../learning-content.repo';
import { buildListScopeWhere, buildScopeUserWhere } from '../../../utils/test-account';

const row = (id: string, createdAt: string, updatedAt: string) => ({
  id,
  title: `path ${id}`,
  subject: null,
  status: 'active',
  difficulty: 'beginner',
  estimatedHours: 10,
  totalMilestones: 1,
  completedMilestones: 0,
  aiGenerated: true,
  createdAt: new Date(createdAt),
  updatedAt: new Date(updatedAt),
  deadline: null,
  users: { id: 'u1', name: 'n', email: 'e', isVirtualLearner: true },
  milestones: [],
  _count: { milestones: 0 },
});

beforeEach(() => {
  mockPrisma.learning_paths.findMany.mockReset();
  mockPrisma.teaching_sessions.groupBy.mockReset();
  mockPrisma.teaching_sessions.groupBy.mockResolvedValue([]);
  mockPrisma.users.findMany.mockReset();
  mockPrisma.users.findMany.mockResolvedValue([]);
  mockPrisma.learning_paths.count.mockReset();
  mockPrisma.learning_paths.count.mockResolvedValue(0);
  mockPrisma.learning_paths.groupBy.mockReset();
  mockPrisma.learning_paths.groupBy.mockResolvedValue([]);
  mockPrisma.milestones.count.mockReset();
  mockPrisma.milestones.count.mockResolvedValue(0);
  mockPrisma.subtasks.count.mockReset();
  mockPrisma.subtasks.count.mockResolvedValue(0);
});

describe('findLearningPathsForAdmin · 真墙钟「最近活动」', () => {
  it('orderBy 走真墙钟 createdAt，不按 updatedAt（虚拟路径的 updatedAt 是模拟钟写的未来日期）', async () => {
    mockPrisma.learning_paths.findMany.mockResolvedValue([]);
    await findLearningPathsForAdmin({}, 0, 10);
    expect(mockPrisma.learning_paths.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
    );
  });

  it('未来 updatedAt（模拟钟产物）被丢弃，回落 createdAt', async () => {
    const future = new Date(Date.now() + 30 * 24 * 3600e3).toISOString();
    mockPrisma.learning_paths.findMany.mockResolvedValue([row('lp1', '2026-10-13T00:00:00Z', future)]);

    const [p] = await findLearningPathsForAdmin({}, 0, 10);
    expect(p.lastActivityAt?.toISOString()).toBe('2026-10-13T00:00:00.000Z');
  });

  it('名下会话 createdAt（真墙钟）晚于 createdAt 时参与取值', async () => {
    const future = new Date(Date.now() + 30 * 24 * 3600e3).toISOString();
    mockPrisma.learning_paths.findMany.mockResolvedValue([row('lp1', '2026-10-13T00:00:00Z', future)]);
    mockPrisma.teaching_sessions.groupBy.mockResolvedValue([
      { learningPathId: 'lp1', _max: { createdAt: new Date('2026-10-13T08:00:00Z') } },
    ]);

    const [p] = await findLearningPathsForAdmin({}, 0, 10);
    expect(p.lastActivityAt?.toISOString()).toBe('2026-10-13T08:00:00.000Z');
  });

  it('非未来 updatedAt（真墙钟）保留，取最大值为最近活动', async () => {
    mockPrisma.learning_paths.findMany.mockResolvedValue([row('lp1', '2026-10-01T00:00:00Z', '2026-10-05T00:00:00Z')]);

    const [p] = await findLearningPathsForAdmin({}, 0, 10);
    expect(p.lastActivityAt?.toISOString()).toBe('2026-10-05T00:00:00.000Z');
  });
});

/*
 * R11（2026-12-21）：用户选「真实」仍见 wf_test_/wenflow_trial。根因是账号前缀清单漏收（不是
 * scope 参数丢失）：/paths 与 /stats 都经 buildScopeUserWhere('real')，同一份 users where。
 * 这里锁：两端入口产出的 where 完全一致 → KPI 与列表同源；且三档对 wf_test_/wenflow_trial 归类正确。
 */
describe('R11 · 学习路径 scope=real：列表与 KPI 同源，wf_test_/wenflow_trial 不算真实账号', () => {
  const users = [
    { id: 'u-real', name: '陈晓', email: 'chenxiao@example.com', isVirtualLearner: false },
    { id: 'u-wf-test', name: 'wf_test_20261219', email: 'wf_test_20261219@wenflow.local', isVirtualLearner: false },
    { id: 'u-trial', name: 'wenflow_trial_20261220', email: 'wenflow_trial_20261220@wenflow.local', isVirtualLearner: false },
    { id: 'u-qa', name: 'vcheck_abc', email: 'vcheck_abc@wenflow.local', isVirtualLearner: false },
    { id: 'u-virtual', name: '虚拟', email: 'virtual_1@test.local', isVirtualLearner: true },
  ];
  const expectedRealNotIn = ['u-qa', 'u-trial', 'u-wf-test'];

  beforeEach(() => {
    mockPrisma.users.findMany.mockResolvedValue(users);
  });

  it('列表 where = 统计 where（同一份 real where），排除 wf_test_/wenflow_trial/QA/虚拟', async () => {
    const listWhere = await buildListScopeWhere({ scope: 'real' });
    const statsWhere = await buildScopeUserWhere('real');
    expect(listWhere).toEqual(statsWhere);
    expect(statsWhere.isVirtualLearner).toBe(false);
    expect(statsWhere.deletedAt).toBeNull();
    // 复制后排序，别原地改 statsWhere（后面还要用同一对象比对 KPI 查询入参）
    expect([...(statsWhere.id as { notIn: string[] }).notIn].sort()).toEqual([...expectedRealNotIn].sort());

    await getLearningContentStats(false, true, 'real');
    // 5 个 KPI 查询共用同一份 users where（总/按状态/按学科/里程碑/子任务）
    expect(mockPrisma.learning_paths.count).toHaveBeenCalledWith({ where: { users: statsWhere } });
    expect(mockPrisma.learning_paths.groupBy).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { users: statsWhere } }));
    expect(mockPrisma.learning_paths.groupBy).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { users: statsWhere } }));
    expect(mockPrisma.milestones.count).toHaveBeenCalledWith({ where: { learning_paths: { users: statsWhere } } });
    expect(mockPrisma.subtasks.count).toHaveBeenCalledWith({ where: { milestones: { learning_paths: { users: statsWhere } } } });
  });

  it('scope=test 正清单含 wf_test_/wenflow_trial 且不含虚拟；scope=all 仅排虚拟', async () => {
    const testWhere = await buildScopeUserWhere('test');
    expect((testWhere.id as { in: string[] }).in.sort()).toEqual(['u-qa', 'u-trial', 'u-wf-test'].sort());
    expect(testWhere.deletedAt).toBeNull();
    const allWhere = await buildScopeUserWhere('all');
    expect(allWhere).toMatchObject({ isVirtualLearner: false, deletedAt: null });
    expect(allWhere.id).toBeUndefined();
  });
});
