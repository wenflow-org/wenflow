/* eslint-disable @typescript-eslint/no-explicit-any -- mock Prisma 返回行 / 宽泛断言需要松散类型 */
/**
 * 路径列表置顶排序（P3 路径卡片菜单）：
 * - getUserLearningPaths / getUserLearningPathsOverview 都 select pinnedAt 并按「置顶优先 → pinnedAt 倒序 → createdAt 倒序」返回；
 * - archived 由 where 过滤（列表默认隐藏，数据保留）。
 */
const mockPrisma: Record<string, any> = {
  learning_paths: { findMany: jest.fn() },
  goal_conversations: { findMany: jest.fn() },
};

jest.mock('../../../../config/database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../../../../config/telemetry-database', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { getUserLearningPathOverview, getUserLearningPaths } from '../path-views.queries';
import { sortPathsPinnedFirst } from '../path-list-order';

function pathRow(id: string, createdAt: string, pinnedAt: string | null, extra: Record<string, unknown> = {}) {
  return {
    id,
    userId: 'u1',
    title: `路径 ${id}`,
    name: `路径 ${id}`,
    description: '描述',
    subject: '测试',
    status: 'active',
    difficulty: 'beginner',
    estimatedHours: 0,
    totalMilestones: 0,
    completedMilestones: 0,
    aiGenerated: false,
    aiPromptTemplate: null,
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
    deadline: null,
    deadlineText: null,
    replanMode: null,
    replanReason: null,
    replanTriggerSource: null,
    sourcePathId: null,
    activeGenerationRunId: null,
    activeGenerationRun: null,
    milestones: [],
    pinnedAt: pinnedAt ? new Date(pinnedAt) : null,
    ...extra,
  };
}

describe('sortPathsPinnedFirst', () => {
  it('置顶在前（按 pinnedAt 倒序），未置顶按 createdAt 倒序；不改入参', () => {
    const input = [
      { id: 'old', createdAt: new Date('2026-12-01T00:00:00Z'), pinnedAt: null },
      { id: 'pin-old', createdAt: new Date('2026-11-01T00:00:00Z'), pinnedAt: new Date('2026-12-10T00:00:00Z') },
      { id: 'new', createdAt: new Date('2026-12-19T00:00:00Z'), pinnedAt: null },
      { id: 'pin-new', createdAt: new Date('2026-10-01T00:00:00Z'), pinnedAt: new Date('2026-12-18T00:00:00Z') },
    ];
    const snapshot = input.map((p) => p.id);
    expect(sortPathsPinnedFirst(input).map((p) => p.id)).toEqual(['pin-new', 'pin-old', 'new', 'old']);
    expect(input.map((p) => p.id)).toEqual(snapshot);
  });

  it('兼容 ISO 字符串与坏日期；相同 pinnedAt 时按 createdAt 倒序', () => {
    const out = sortPathsPinnedFirst([
      { id: 'a', createdAt: '2026-12-01T00:00:00.000Z', pinnedAt: '2026-12-18T00:00:00.000Z' },
      { id: 'b', createdAt: '2026-12-02T00:00:00.000Z', pinnedAt: '2026-12-18T00:00:00.000Z' },
      { id: 'c', createdAt: '2026-12-03T00:00:00.000Z', pinnedAt: 'not-a-date' },
      { id: 'd', createdAt: '2026-12-04T00:00:00.000Z', pinnedAt: null },
    ]);
    expect(out.map((p) => p.id)).toEqual(['b', 'a', 'd', 'c']);
  });
});

describe('路径列表查询：置顶优先 + 默认排除归档', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.goal_conversations.findMany.mockResolvedValue([]);
  });

  it('getUserLearningPaths 按置顶排序并下发 pinnedAt；where 排除 archived', async () => {
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      pathRow('old', '2026-12-01T00:00:00Z', null),
      pathRow('pin', '2026-11-01T00:00:00Z', '2026-12-18T00:00:00Z'),
      pathRow('new', '2026-12-19T00:00:00Z', null),
    ]);
    const list = await getUserLearningPaths('u1');
    expect(list.map((p: any) => p.id)).toEqual(['pin', 'new', 'old']);
    expect(list[0].pinnedAt).toBeInstanceOf(Date);
    expect(list[1].pinnedAt).toBeNull();
    const args = mockPrisma.learning_paths.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ userId: 'u1', status: { not: 'archived' } });
    expect(args.select.pinnedAt).toBe(true);
    expect(args.orderBy).toBeUndefined();
  });

  it('getUserLearningPathOverview 同样置顶优先并排除 archived', async () => {
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      pathRow('a', '2026-12-02T00:00:00Z', null),
      pathRow('pinned', '2026-11-02T00:00:00Z', '2026-12-18T00:00:00Z'),
      pathRow('b', '2026-12-03T00:00:00Z', null),
    ]);
    const overview = await getUserLearningPathOverview('u1');
    expect(overview.map((p) => p.id)).toEqual(['pinned', 'b', 'a']);
    const args = mockPrisma.learning_paths.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ userId: 'u1', status: { not: 'archived' } });
    expect(args.select.pinnedAt).toBe(true);
  });
});
