/**
 * P0 连续学习天数打架（2026-12-20）：成就接口的 streak 现在接受浏览器 IANA tz。
 * 同一批会话 + 同一 now：tz=UTC 进度 1 天，tz=Asia/Shanghai 2 天，缺省回落应用时区 2 天。
 * 用假时钟 + mock prisma，不连真库。
 */
const mockAchievementsFindMany = jest.fn();
const mockSubtaskCount = jest.fn();
const mockPathsFindMany = jest.fn();
const mockMemoryCount = jest.fn();
const mockTeachingFindMany = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    achievements: { findMany: mockAchievementsFindMany },
    subtasks: { count: mockSubtaskCount },
    learning_paths: { findMany: mockPathsFindMany },
    memory_traces: { count: mockMemoryCount },
    teaching_sessions: { findMany: mockTeachingFindMany },
  },
}));
jest.mock('../../../utils/with-transaction', () => ({ withTransaction: (fn: (tx: unknown) => Promise<unknown>) => fn({}) }));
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

type Row = { id: string; progress?: { current: number; total: number } };
const streakOf = (rows: Row[], id = 'streak_3') => rows.find((r) => r.id === id)?.progress?.current;

describe('achievementService.getAllAchievementsWithStatus：tz 透传到连续天数', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // 2026-12-19T19:00Z = 上海 12-20 03:00 / UTC 12-19 19:00
    jest.useFakeTimers().setSystemTime(new Date('2026-12-19T19:00:00.000Z'));
    mockAchievementsFindMany.mockResolvedValue([]);
    mockSubtaskCount.mockResolvedValue(0);
    mockPathsFindMany.mockResolvedValue([]);
    mockMemoryCount.mockResolvedValue(0);
    mockTeachingFindMany.mockResolvedValue([
      // 12-19 00:30Z：UTC 12-19 / 上海 12-19 08:30
      { id: 's1', status: 'paused', teachingState: null, messages: null, updatedAt: new Date('2026-12-19T00:30:00Z'), startTime: new Date('2026-12-19T00:30:00Z'), endTime: null, duration: 10 },
      // 12-19 18:00Z：UTC 12-19 / 上海 12-20 02:00
      { id: 's2', status: 'completed', teachingState: null, messages: null, updatedAt: new Date('2026-12-19T18:15:00Z'), startTime: new Date('2026-12-19T18:00:00Z'), endTime: new Date('2026-12-19T18:15:00Z'), duration: 15 },
    ]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('同一批会话：tz=UTC → 1 天；tz=Asia/Shanghai → 2 天（持之以恒/七日坚持/月度坚持同源）', async () => {
    const utcRows = await achievementService.getAllAchievementsWithStatus('u1', 'UTC');
    expect(streakOf(utcRows, 'streak_3')).toBe(1);
    expect(streakOf(utcRows, 'streak_7')).toBe(1);
    expect(streakOf(utcRows, 'streak_30')).toBe(1);

    const shRows = await achievementService.getAllAchievementsWithStatus('u1', 'Asia/Shanghai');
    expect(streakOf(shRows, 'streak_3')).toBe(2);
    expect(streakOf(shRows, 'streak_7')).toBe(2);
    expect(streakOf(shRows, 'streak_30')).toBe(2);
  });

  it('缺省 tz 保留服务端应用时区（Asia/Shanghai）→ 2 天', async () => {
    const rows = await achievementService.getAllAchievementsWithStatus('u1');
    expect(streakOf(rows)).toBe(2);
  });

  it('成就窗口覆盖 31 天；状态口径与 /users/me/sessions 对齐（排除 superseded、保留 discarded）', async () => {
    await achievementService.getAllAchievementsWithStatus('u1', 'UTC');
    const where = mockTeachingFindMany.mock.calls[0][0].where;
    expect(where.userId).toBe('u1');
    expect(where.status).toEqual({ not: 'superseded' });
    expect(where.startTime.gte.getTime()).toBeLessThan(new Date('2026-12-19T00:30:00Z').getTime());
  });
});
