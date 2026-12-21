import AchievementSystem, { ACHIEVEMENTS } from '../achievement-system';
import { calculateCurrentStreak, calculateLearningEvidenceStreak } from '../achievement.service';
import { parseDayKeyStart } from '../../time/day-boundary';

/** 本地日 + 小时 → 绝对时刻（连击按应用时区本地日，测试数据须按本地日构造） */
const localAt = (dayKey: string, hour: number) =>
  new Date(parseDayKeyStart(dayKey).getTime() + hour * 3600 * 1000);

describe('achievement statistics', () => {
  const now = localAt('2026-07-18', 12);

  it('只统计从今天或昨天开始的连续自然日', () => {
    expect(calculateCurrentStreak([
      localAt('2026-07-18', 8),
      localAt('2026-07-17', 20),
      localAt('2026-07-16', 3),
      localAt('2026-07-16', 10),
    ], now)).toBe(3);

    expect(calculateCurrentStreak([
      localAt('2026-07-17', 8),
      localAt('2026-07-16', 8),
    ], now)).toBe(2);
  });

  it('遇到日期断档时停止累计', () => {
    expect(calculateCurrentStreak([
      localAt('2026-07-18', 8),
      localAt('2026-07-16', 8),
      localAt('2026-07-15', 8),
    ], now)).toBe(1);

    expect(calculateCurrentStreak([
      localAt('2026-07-15', 8),
    ], now)).toBe(0);
  });

  it('本地日界：本地 00:30 的学习算「今天」（UTC 切日会算成昨天）', () => {
    expect(calculateCurrentStreak([localAt('2026-07-18', 0.5)], now)).toBe(1);
  });

  /**
   * 2026-12-01 全链走查 P0-4：成就连击与学习台/学习状态同口径——
   * 当日有学习时长就算，不再要求 completed + wrapup。
   * paused/超时但有真实学习时长的边界日必须计入，0 时长会话不得凑数。
   */
  it('学习证据连击：paused 但有学习时长计入，0 时长不计入', () => {
    expect(calculateLearningEvidenceStreak([
      { startTime: localAt('2026-07-18', 8), duration: 12 },
      { startTime: localAt('2026-07-17', 20), duration: 8 },   // paused 边界日
      { startTime: localAt('2026-07-16', 9), duration: 0 },    // 打开但没学，不计
      { startTime: localAt('2026-07-15', 9), duration: 25 },
    ], now)).toBe(2);

    // 今天没学、昨天学了：从昨天起算（与展示口径一致）
    expect(calculateLearningEvidenceStreak([
      { startTime: localAt('2026-07-17', 8), duration: 10 },
      { startTime: localAt('2026-07-16', 8), duration: 10 },
    ], now)).toBe(2);

    // duration 缺失不当作学习证据
    expect(calculateLearningEvidenceStreak([
      { startTime: localAt('2026-07-18', 8), duration: null },
    ], now)).toBe(0);
  });

  it('路径完成成就展示真实进度', () => {
    const achievement = ACHIEVEMENTS.find(item => item.id === 'path_first');
    expect(achievement).toBeDefined();

    expect(AchievementSystem.getAchievementProgress(achievement!, {
      completedPaths: 1,
    })).toEqual({
      current: 1,
      total: 1,
      percentage: 100,
    });
  });

  it('掌握类成就按已掌握知识点数解锁，不再读 KTL', () => {
    const mastery = ACHIEVEMENTS.filter(item => item.id.startsWith('ktl_'));
    expect(mastery.map(item => item.requirement)).toEqual([
      { type: 'mastered_concepts', value: 3 },
      { type: 'mastered_concepts', value: 5 },
      { type: 'mastered_concepts', value: 10 },
    ]);

    const base = {
      completedTasks: 0,
      currentStreak: 0,
      completedPaths: 0,
      totalPaths: 0,
    };
    const unlockedAt = (masteredConcepts: number) =>
      AchievementSystem.checkAchievements({ ...base, masteredConcepts })
        .filter(item => item.id.startsWith('ktl_'))
        .map(item => item.name);

    expect(unlockedAt(2)).toEqual([]);
    expect(unlockedAt(3)).toEqual(['知识积累']);
    expect(unlockedAt(5)).toEqual(['知识积累', '知识进阶']);
    expect(unlockedAt(10)).toEqual(['知识积累', '知识进阶', '知识深耕']);
  });

  it('去游戏化改名：五个成就保留 id / 解锁条件 / xpReward，只把展示名改为中性表述', () => {
    const renamed = ACHIEVEMENTS.filter(item =>
      ['task_50', 'streak_30', 'ktl_5', 'ktl_7', 'ktl_9'].includes(item.id)
    );
    expect(renamed.map(item => [item.id, item.name, item.xpReward, item.requirement])).toEqual([
      ['task_50', '学习进阶', 200, { type: 'task_count', value: 50 }],
      ['streak_30', '月度坚持', 500, { type: 'streak_days', value: 30 }],
      ['ktl_5', '知识积累', 100, { type: 'mastered_concepts', value: 3 }],
      ['ktl_7', '知识进阶', 300, { type: 'mastered_concepts', value: 5 }],
      ['ktl_9', '知识深耕', 1000, { type: 'mastered_concepts', value: 10 }],
    ]);
    const names = ACHIEVEMENTS.map(item => item.name);
    for (const oldName of ['学习达人', '月度冠军', '知识小成', '知识大成', '知识宗师']) {
      expect(names).not.toContain(oldName);
    }
  });

  it('掌握类成就进度用知识点计数，不用高=坏的 KTL 数值', () => {
    const achievement = ACHIEVEMENTS.find(item => item.id === 'ktl_7');
    expect(achievement).toBeDefined();

    expect(AchievementSystem.getAchievementProgress(achievement!, {
      masteredConcepts: 4,
      ktl: 9,
    })).toEqual({
      current: 4,
      total: 5,
      percentage: 80,
    });
  });

  it('『速成高手』归学习效率（efficiency），不再混入知识掌握类', () => {
    const speed = ACHIEVEMENTS.find(item => item.id === 'speed_learner');
    expect(speed?.type).toBe('efficiency');
    expect(speed?.name).toBe('速成高手');
    // 掌握类只剩三个知识点成就
    expect(ACHIEVEMENTS.filter(item => item.type === 'mastery').map(item => item.id)).toEqual(['ktl_5', 'ktl_7', 'ktl_9']);
  });

  it('定义描述与管理端触发条件同一口径（数字两侧留空格、去掉中文序数）', () => {
    const description = (id: string) => ACHIEVEMENTS.find(item => item.id === id)?.description;
    expect(description('first_task')).toBe('完成 1 个任务');
    expect(description('task_10')).toBe('完成 10 个任务');
    expect(description('streak_3')).toBe('连续学习 3 天');
    expect(description('path_first')).toBe('完成 1 条路径');
    expect(description('ktl_5')).toBe('掌握 3 个知识点');
  });
});

/**
 * P0 连续天数打架（2026-12-20 外部实测）：仪表盘/账户按**浏览器本地日**算 streak，
 * 成就接口此前固定用应用时区 Asia/Shanghai。同一批会话在 UTC 本地只有 1 天、在沪口径是 2 天。
 * 现在 tz 由调用方透传；缺省仍回落应用时区（旧调用方/旧测试口径不变）。
 */
describe('连续学习天数的时区口径（tz 透传：UTC vs Asia/Shanghai）', () => {
  // 2026-12-19T19:00Z = 上海 12-20 03:00 = UTC 12-19 19:00 = 洛杉矶 12-19 11:00
  const now = new Date('2026-12-19T19:00:00.000Z');
  const sessions = [
    // UTC 12-19 / 上海 12-19 08:30 / 洛杉矶 12-18 16:30
    { startTime: new Date('2026-12-19T00:30:00.000Z'), duration: 10 },
    // UTC 12-19 / 上海 12-20 02:00 / 洛杉矶 12-19 10:00
    { startTime: new Date('2026-12-19T18:00:00.000Z'), duration: 15 },
  ];

  it('同一批会话：UTC 本地连续 1 天，Asia/Shanghai 连续 2 天（复现 1 vs 2）', () => {
    expect(calculateLearningEvidenceStreak(sessions, now, 'UTC')).toBe(1);
    expect(calculateLearningEvidenceStreak(sessions, now, 'Asia/Shanghai')).toBe(2);
  });

  it('负时区（America/Los_Angeles）也按本地日：12-18 + 12-19 → 2 天', () => {
    expect(calculateLearningEvidenceStreak(sessions, now, 'America/Los_Angeles')).toBe(2);
  });

  it('缺省 tz 保留应用时区 Asia/Shanghai（旧调用方口径不变）', () => {
    expect(calculateLearningEvidenceStreak(sessions, now)).toBe(2);
    expect(calculateLearningEvidenceStreak(sessions, now, 'Asia/Shanghai')).toBe(2);
  });

  it('calculateCurrentStreak 直接接 tz：UTC 只认 12-19 一天', () => {
    const stamps = sessions.map((s) => s.startTime);
    expect(calculateCurrentStreak(stamps, now, 'UTC')).toBe(1);
    expect(calculateCurrentStreak(stamps, now, 'Asia/Shanghai')).toBe(2);
    expect(calculateCurrentStreak(stamps, now)).toBe(2);
  });

  it('duration=0 的会话在任何时区都不计学习日', () => {
    expect(calculateLearningEvidenceStreak([
      { startTime: sessions[0].startTime, duration: 0 },
      { startTime: sessions[1].startTime, duration: 0 },
    ], now, 'Asia/Shanghai')).toBe(0);
  });
});
