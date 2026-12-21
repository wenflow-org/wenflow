/**
 * 2026-12-16 去游戏化改名后的旧解锁记录兼容回归。
 *
 * 五个成就只改展示名，历史 achievements 行的 title 仍是旧名（id 通常仍是稳定主键
 * ach_{userId}_{achievementId}）。这里用 mock prisma 钉住：
 *  1) getAllAchievementsWithStatus：旧记录仍显示已解锁，earnedAt 不丢（优先稳定 id，再按旧名别名）；
 *  2) checkAndUnlockAchievements：旧记录命中后不重建、不重复 addXp；
 *  3) 管理端 /definitions：groupBy(type,title) 的旧名计数归到新定义，新旧相加；
 *  4) 无旧记录时仍照常解锁并只发一次 XP。
 * 全程不连真 DB。
 */

type FindFirstArgs = {
  where: {
    userId?: string;
    OR?: Array<{ id?: string; type?: string; title?: { in?: string[] } }>;
  };
};

type Stats = {
  completedTasks: number;
  currentStreak: number;
  completedPaths: number;
  totalPaths: number;
  masteredConcepts: number;
};

const mockAchievementFindMany = jest.fn();
const mockAchievementFindFirst = jest.fn();
const mockAchievementFindUnique = jest.fn();
const mockAchievementCreate = jest.fn();
const mockUserUpdate = jest.fn();
const mockTx = {
  achievements: { create: mockAchievementCreate },
  users: { update: mockUserUpdate },
};

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    achievements: {
      findMany: mockAchievementFindMany,
      findFirst: mockAchievementFindFirst,
      findUnique: mockAchievementFindUnique,
      create: mockAchievementCreate,
    },
    users: { update: mockUserUpdate },
    $transaction: jest.fn(),
  },
}));

jest.mock('../../../utils/with-transaction', () => ({
  withTransaction: (fn: (tx: unknown) => Promise<unknown>) => fn(mockTx),
}));

jest.mock('../../ai-teaching/teaching-session-views', () => ({
  computeEffectiveDurationMinutes: jest.fn(() => 0),
  hasLearnerTurn: jest.fn(() => false),
}));

jest.mock('../../ai-teaching/teaching-session-message-store', () => ({
  loadTeachingMessagesForIds: jest.fn(async () => new Map()),
}));

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import achievementService from '../achievement.service';
import {
  achievementRecordId,
  achievementTitleAliases,
  achievementTypeAliases,
  canonicalAchievementTitle,
  countUnlocksByDefinition,
  findAchievementRecordForDefinition,
} from '../achievement-compat';
import { ACHIEVEMENTS } from '../achievement-system';

const EMPTY_STATS: Stats = {
  completedTasks: 0,
  currentStreak: 0,
  completedPaths: 0,
  totalPaths: 0,
  masteredConcepts: 0,
};
const EARNED_AT = new Date('2026-11-01T08:00:00.000Z');

function legacyKtl5Row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ach_u1_ktl_5',
    userId: 'u1',
    type: 'mastery',
    title: '知识小成',
    description: '掌握 3 个知识点',
    iconUrl: null,
    completed: true,
    xpReward: 100,
    createdAt: EARNED_AT,
    unlockedAt: EARNED_AT,
    earnedAt: EARNED_AT,
    ...overrides,
  };
}

let getUserStatsSpy: jest.SpyInstance;
let addXpSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  const internals = achievementService as unknown as {
    getUserStats: (userId: string) => Promise<Stats>;
  };
  getUserStatsSpy = jest.spyOn(internals, 'getUserStats').mockResolvedValue({ ...EMPTY_STATS });
  addXpSpy = jest.spyOn(achievementService, 'addXp');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('旧标题解锁记录读取兼容（getAllAchievementsWithStatus）', () => {
  it('旧 title + 稳定 id 记录仍显示已解锁，earnedAt 保留；无稳定 id 时按旧名别名命中', async () => {
    mockAchievementFindMany.mockResolvedValue([
      legacyKtl5Row(),
      {
        ...legacyKtl5Row(),
        id: 'legacy-manual-task50',
        type: 'milestone',
        title: '学习达人',
        earnedAt: null,
        unlockedAt: EARNED_AT,
        xpReward: 200,
      },
    ]);
    getUserStatsSpy.mockResolvedValue({ ...EMPTY_STATS, masteredConcepts: 3 });

    const rows = await achievementService.getAllAchievementsWithStatus('u1');

    const ktl5 = rows.find((r) => r.id === 'ktl_5');
    expect(ktl5).toMatchObject({ name: '知识积累', unlocked: true });
    expect(ktl5?.earnedAt).toEqual(EARNED_AT);

    const task50 = rows.find((r) => r.id === 'task_50');
    expect(task50).toMatchObject({ name: '学习进阶', unlocked: true });
    // earnedAt 缺失时退回 unlockedAt，不丢解锁时间
    expect(task50?.earnedAt).toEqual(EARNED_AT);

    expect(rows.find((r) => r.id === 'ktl_7')?.unlocked).toBe(false);
    // 旧记录被认出 → 不触发自愈补授 / 重建 / 加 XP
    expect(mockAchievementFindMany).toHaveBeenCalledTimes(1);
    expect(mockAchievementCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(addXpSpy).not.toHaveBeenCalled();
  });

  it('稳定记录 id 优先：标题既非新名也非旧名时仍按 id 认作已解锁', async () => {
    mockAchievementFindMany.mockResolvedValue([
      legacyKtl5Row({ title: '人工补发的历史名称' }),
    ]);
    getUserStatsSpy.mockResolvedValue({ ...EMPTY_STATS, masteredConcepts: 3 });

    const rows = await achievementService.getAllAchievementsWithStatus('u1');
    expect(rows.find((r) => r.id === 'ktl_5')).toMatchObject({ unlocked: true, name: '知识积累' });
    expect(rows.find((r) => r.id === 'ktl_5')?.earnedAt).toEqual(EARNED_AT);
  });
});

describe('旧标题解锁记录判重（checkAndUnlockAchievements）', () => {
  it('旧 title 记录命中时 checkAndUnlock 不创建新记录、不 addXp', async () => {
    const legacy = legacyKtl5Row();
    mockAchievementFindFirst.mockImplementation(async (args: FindFirstArgs) => {
      const or = args.where.OR ?? [];
      const hitStableId = or.some((c) => c.id === 'ach_u1_ktl_5');
      const hitLegacyTitle = or.some((c) => c.type === 'mastery' && c.title?.in?.includes('知识小成'));
      return hitStableId || hitLegacyTitle ? legacy : null;
    });
    getUserStatsSpy.mockResolvedValue({ ...EMPTY_STATS, masteredConcepts: 3 });

    const unlocked = await achievementService.checkAndUnlockAchievements('u1');

    expect(unlocked).toEqual([]);
    expect(mockAchievementFindFirst).toHaveBeenCalledTimes(1);
    const where = (mockAchievementFindFirst.mock.calls[0][0] as FindFirstArgs).where;
    expect(where.userId).toBe('u1');
    expect(where.OR).toEqual(expect.arrayContaining([
      { id: 'ach_u1_ktl_5' },
      { type: 'mastery', title: { in: ['知识积累', '知识小成'] } },
    ]));
    expect(mockAchievementCreate).not.toHaveBeenCalled();
    expect(addXpSpy).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('稳定 id 命中时即使标题被改过也不重建、不重复发 XP', async () => {
    mockAchievementFindFirst.mockImplementation(async (args: FindFirstArgs) => {
      const or = args.where.OR ?? [];
      return or.some((c) => c.id === 'ach_u1_ktl_5')
        ? legacyKtl5Row({ title: '人工改过的旧标题' })
        : null;
    });
    getUserStatsSpy.mockResolvedValue({ ...EMPTY_STATS, masteredConcepts: 3 });

    await expect(achievementService.checkAndUnlockAchievements('u1')).resolves.toEqual([]);
    expect(mockAchievementCreate).not.toHaveBeenCalled();
    expect(addXpSpy).not.toHaveBeenCalled();
  });

  it('没有旧记录时照常解锁：写入新名与稳定主键，并只发一次 XP', async () => {
    mockAchievementFindFirst.mockResolvedValue(null);
    mockAchievementCreate.mockResolvedValue({});
    getUserStatsSpy.mockResolvedValue({ ...EMPTY_STATS, masteredConcepts: 3 });

    const unlocked = await achievementService.checkAndUnlockAchievements('u1');

    expect(unlocked.map((a) => a.id)).toEqual(['ktl_5']);
    expect(mockAchievementCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: 'ach_u1_ktl_5',
        userId: 'u1',
        type: 'mastery',
        title: '知识积累',
        xpReward: 100,
      }),
    });
    expect(addXpSpy).toHaveBeenCalledTimes(1);
    expect(addXpSpy).toHaveBeenCalledWith('u1', 100, mockTx);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { xp: { increment: 100 } },
    });
  });
});

describe('管理端旧名计数映射与归一', () => {
  it('groupBy(type,title) 的旧名计数归到当前定义，新旧名相加', () => {
    const counts = countUnlocksByDefinition([
      { type: 'mastery', title: '知识小成', _count: { _all: 2 } },
      { type: 'mastery', title: '知识积累', _count: { _all: 1 } },
      { type: 'mastery', title: '知识大成', _count: { _all: 4 } },
      { type: 'mastery', title: '知识宗师', _count: { _all: 5 } },
      { type: 'milestone', title: '学习达人', _count: { _all: 6 } },
      { type: 'streak', title: '月度冠军', _count: { _all: 7 } },
      { type: 'milestone', title: '未知成就', _count: { _all: 9 } },
    ]);

    expect(counts.get('ktl_5')).toBe(3);
    expect(counts.get('ktl_7')).toBe(4);
    expect(counts.get('ktl_9')).toBe(5);
    expect(counts.get('task_50')).toBe(6);
    expect(counts.get('streak_30')).toBe(7);
    expect(counts.has('first_task')).toBe(false);
  });

  it('旧 title 归一为规范新名，未知 title 原样返回', () => {
    expect(canonicalAchievementTitle('mastery', '知识小成')).toBe('知识积累');
    expect(canonicalAchievementTitle('mastery', '知识大成')).toBe('知识进阶');
    expect(canonicalAchievementTitle('mastery', '知识宗师')).toBe('知识深耕');
    expect(canonicalAchievementTitle('milestone', '学习达人')).toBe('学习进阶');
    expect(canonicalAchievementTitle('streak', '月度冠军')).toBe('月度坚持');
    expect(canonicalAchievementTitle('milestone', '不同的成就')).toBe('不同的成就');
  });

  it('别名与稳定 id 匹配工具：五个改名词条齐全，稳定 id 优先', () => {
    expect(ACHIEVEMENTS.filter((a) => ['task_50', 'streak_30', 'ktl_5', 'ktl_7', 'ktl_9'].includes(a.id)).map((a) => a.name)).toEqual([
      '学习进阶',
      '月度坚持',
      '知识积累',
      '知识进阶',
      '知识深耕',
    ]);
    expect(achievementTitleAliases({ id: 'ktl_5', name: '知识积累' })).toEqual(['知识积累', '知识小成']);
    expect(achievementRecordId('u1', 'ktl_5')).toBe('ach_u1_ktl_5');

    const stable = { id: 'ach_u1_ktl_5', type: 'mastery', title: '其他标题' };
    const legacy = { id: 'legacy-row', type: 'mastery', title: '知识小成' };
    const definition = { id: 'ktl_5', type: 'mastery', name: '知识积累' } as const;
    expect(findAchievementRecordForDefinition([legacy, stable], 'u1', definition)).toBe(stable);
    expect(findAchievementRecordForDefinition([legacy], 'u1', definition)).toBe(legacy);
  });

  it('速成高手改归学习效率后，旧 mastery 记录仍归到当前定义（读取/计数/判重）', () => {
    const definition = ACHIEVEMENTS.find((a) => a.id === 'speed_learner');
    expect(definition?.type).toBe('efficiency');
    expect(achievementTypeAliases({ id: 'speed_learner', type: 'efficiency' })).toEqual(['efficiency', 'mastery']);
    expect(canonicalAchievementTitle('mastery', '速成高手')).toBe('速成高手');

    const counts = countUnlocksByDefinition([
      { type: 'mastery', title: '速成高手', _count: { _all: 2 } },
      { type: 'efficiency', title: '速成高手', _count: { _all: 1 } },
    ]);
    expect(counts.get('speed_learner')).toBe(3);

    const legacy = { id: 'legacy-speed', type: 'mastery', title: '速成高手' };
    expect(findAchievementRecordForDefinition([legacy], 'u1', definition!)).toBe(legacy);
  });
});
