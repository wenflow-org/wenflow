// 成就服务
// Achievement Service - Handle achievements unlocking and tracking

import prisma from '../../config/database';
import { withTransaction } from '../../utils/with-transaction';
import { dayKeyOf, addDaysToDayKey } from '../time/day-boundary';
import type { Prisma } from '@prisma/client';
import { logger } from '../../utils/logger';
import AchievementSystem, { ACHIEVEMENTS, type AchievementDefinition } from './achievement-system';
import {
  achievementRecordId,
  achievementTitleAliases,
  canonicalAchievementTitle,
  findAchievementRecordForDefinition,
  renderableAchievementIconUrl,
} from './achievement-compat';
import { computeEffectiveDurationMinutes, hasLearnerTurn } from '../ai-teaching/teaching-session-views';
import { loadTeachingMessagesForIds } from '../ai-teaching/teaching-session-message-store';

interface UserStats {
  completedTasks: number;
  currentStreak: number;
  completedPaths: number;
  totalPaths: number;
  masteredConcepts: number;
  weekCompletionRate?: number;
  timeEfficiency?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** 「已掌握」判定：与 profile-learner-model-agent/profile-aggregator 同口径（masteryScore 0-1）。 */
const MASTERED_SCORE_THRESHOLD = 0.8;

export function calculateCurrentStreak(endTimes: Date[], now = new Date(), tz?: string): number {
  // 连击按**本地日**：调用方传浏览器 IANA 时区时与学习台/账户的 localDateKey 同源；
  // 缺省时 dayKeyOf 回落应用时区 Asia/Shanghai（旧口径不变）。
  const dateKeys = new Set(endTimes.map((date) => dayKeyOf(date, tz)));
  const todayKey = dayKeyOf(now, tz);
  const yesterdayKey = addDaysToDayKey(todayKey, -1);

  let cursor: string | null = dateKeys.has(todayKey)
    ? todayKey
    : dateKeys.has(yesterdayKey)
      ? yesterdayKey
      : null;
  let streak = 0;

  while (cursor !== null && dateKeys.has(cursor)) {
    streak += 1;
    cursor = addDaysToDayKey(cursor, -1);
  }

  return streak;
}

/** 学习证据行：只要当日有真实学习时长就算；不要求这节课被“完成并结算”。 */
export interface LearningEvidenceSession {
  startTime?: Date | null;
  endTime?: Date | null;
  duration?: number | null;
}

/**
 * 连续学习天数——与学习台/学习状态页 `views/learner/streak.ts` 同一口径（2026-12-01 统一）：
 * 从今天（今天没学则从昨天）往前数「当日学习时长 > 0」的连续天数。
 *
 * 旧成就在这里只认 `status='completed' && wrapup != null`，于是同账号会出现
 * 「学习台连续 10 天 / 成就 0/3 / users.streakDays=1」三套读数。
 * paused 但当天有真实学习时长的边界日，本就应该算“学过”。
 */
export function learningEvidenceDates(sessions: LearningEvidenceSession[]): Date[] {
  const dates: Date[] = [];
  for (const session of sessions) {
    if ((session.duration ?? 0) <= 0) continue;
    const at = session.startTime ?? session.endTime;
    if (at) dates.push(at);
  }
  return dates;
}

export function calculateLearningEvidenceStreak(
  sessions: LearningEvidenceSession[],
  now = new Date(),
  tz?: string
): number {
  return calculateCurrentStreak(learningEvidenceDates(sessions), now, tz);
}

class AchievementService {
  /**
   * 检查并解锁成就
   */
  async checkAndUnlockAchievements(userId: string, tz?: string): Promise<AchievementDefinition[]> {
    try {
      // 1. 获取用户统计
      const stats = await this.getUserStats(userId, tz);

      // 2. 检查哪些成就可以解锁
      const unlocked = AchievementSystem.checkAchievements(stats);

      // 3. 过滤掉已经解锁的成就
      const newAchievements: AchievementDefinition[] = [];

      for (const achievement of unlocked) {
        const recordId = achievementRecordId(userId, achievement.id);
        // 2026-12-16 去游戏化改名兼容：旧记录的 title 仍是旧名（如「知识小成」）。
        // 先认稳定主键 ach_{userId}_{achievementId}，再按 type + [新名, 旧名] 兜底；
        // 命中即视为已解锁，不重建记录、不重复 addXp（不做库迁移）。
        const exists = await prisma.achievements.findFirst({
          where: {
            userId,
            OR: [
              { id: recordId },
              { type: achievement.type, title: { in: achievementTitleAliases(achievement) } }
            ]
          }
        });

        if (exists) continue;

        const unlockedAt = new Date();
        try {
          await withTransaction(async (tx) => {
            await tx.achievements.create({
              data: {
                id: recordId,
                userId,
                type: achievement.type,
                title: achievement.name,
                description: achievement.description,
                iconUrl: renderableAchievementIconUrl(achievement.icon),
                completed: true,
                xpReward: achievement.xpReward,
                unlockedAt,
                earnedAt: unlockedAt
              }
            });
            await this.addXp(userId, achievement.xpReward, tx);
          }, { label: 'achievements.unlock' });
        } catch (error) {
          // 稳定主键充当并发 claim；另一请求已解锁时不重复发放 XP。
          if ((error as { code?: string })?.code === 'P2002') continue;
          throw error;
        }

        newAchievements.push(achievement);

        logger.info(`成就解锁: ${achievement.name}`, {
          userId,
          xpReward: achievement.xpReward
        });
      }

      return newAchievements;
    } catch (error) {
      logger.error('检查成就失败:', error);
      throw error;
    }
  }

  /**
   * 获取用户成就列表
   */
  async getUserAchievements(userId: string): Promise<
    Array<{
      id: string;
      type: string;
      title: string;
      description: string;
      iconUrl: string | null;
      xpReward: number;
      earnedAt: Date | null;
    }>
  > {
    try {
      const achievements = await prisma.achievements.findMany({
        where: { userId },
        orderBy: { earnedAt: 'desc' }
      });

      return achievements.map(a => ({
        id: a.id,
        type: a.type ?? 'milestone',
        // 2026-12-16 去游戏化改名兼容：历史旧 title 在读取路径归一为当前规范名。
        title: canonicalAchievementTitle(a.type, a.title),
        description: a.description ?? '',
        iconUrl: renderableAchievementIconUrl(a.iconUrl),
        xpReward: a.xpReward ?? 0,
        earnedAt: a.unlockedAt || a.earnedAt
      }));
    } catch (error) {
      logger.error('获取用户成就失败:', error);
      throw error;
    }
  }

  /**
   * 获取所有成就及其解锁状态
   */
  async getAllAchievementsWithStatus(
    userId: string,
    tz?: string
  ): Promise<
    Array<{
      id: string;
      name: string;
      description: string;
      /** 成就定义里的 icon 本身可缺省（achievement-system.ts），这里如实标成可选 */
      icon?: string;
      xpReward: number;
      type: string;
      unlocked: boolean;
      progress?: {
        current: number;
        total: number;
        percentage: number;
      };
      /** 未解锁时没有；已解锁行的 earnedAt 列本身也可空 */
      earnedAt?: Date | null;
    }>
  > {
    try {
      // 获取用户已解锁的成就
      let userAchievements = await prisma.achievements.findMany({
        where: { userId }
      });

      // 获取用户统计
      const stats = await this.getUserStats(userId, tz);

      const buildRows = () =>
        ACHIEVEMENTS.map(achievement => {
          // 2026-12-16 去游戏化改名兼容：旧 title 记录仍算已解锁（优先稳定记录 id，
          // 再按 type + 当前名/旧名别名）；earnedAt 沿用旧行，缺失时退回 unlockedAt。
          const userAchievement = findAchievementRecordForDefinition(
            userAchievements,
            userId,
            achievement
          );
          const unlocked = Boolean(userAchievement);

          // 计算进度
          const progress = AchievementSystem.getAchievementProgress(
            achievement,
            stats
          );

          return {
            id: achievement.id,
            name: achievement.name,
            description: achievement.description,
            icon: achievement.icon,
            xpReward: achievement.xpReward,
            type: achievement.type,
            unlocked,
            progress,
            earnedAt: userAchievement
              ? (userAchievement.earnedAt ?? userAchievement.unlockedAt ?? null)
              : undefined
          };
        });

      let rows = buildRows();

      // 自愈补授（2026-11-05 UX 审计 P1 state/iphone/9）：解锁复评此前只挂在
      // task_completed 事件——概念掌握达标（mastered_concepts 类，如「知识积累」3/3）
      // 不触发复评，成就页出现「未解锁 · 3 / 3」、学习台周节奏卡同步显示
      // 「即将解锁 · 进度 3/3」（unlocked 取持久化集合 vs progress 实时计算，两处口径脱节）。
      // 读取时发现「实时已达标但未持久化解锁」就跑一次既有检测链补授（幂等：
      // exists 过滤 + 稳定主键 P2002 claim），落库后本接口与学习台同时自愈；
      // 口径一致时零额外开销。
      const hasStaleUnlocked = rows.some(
        r => !r.unlocked && r.progress && r.progress.total > 0 && r.progress.current >= r.progress.total
      );
      if (hasStaleUnlocked) {
        await this.checkAndUnlockAchievements(userId, tz);
        userAchievements = await prisma.achievements.findMany({
          where: { userId }
        });
        rows = buildRows();
      }

      return rows;
    } catch (error) {
      logger.error('获取成就列表失败:', error);
      throw error;
    }
  }

  /**
   * 获取用户统计（用于成就检测）
   */
  private async getUserStats(userId: string, tz?: string): Promise<UserStats> {
    try {
      // 完成的任务数
      const completedTasks = await prisma.subtasks.count({
        where: {
          userId,
          status: 'completed'
        }
      });

      // 完成的学习路径数（所有 milestone 均 completed）
      const pathsWithAllMilestonesCompleted = await prisma.learning_paths.findMany({
        where: { userId },
        select: {
          id: true,
          status: true,
          milestones: {
            select: { status: true }
          }
        }
      });

      // 失败或仍在生成的占位路径不属于“应完成路径”。
      const eligiblePaths = pathsWithAllMilestonesCompleted.filter(path =>
        path.milestones.length > 0 && path.status !== 'failed' && path.status !== 'generating'
      );
      const completedPaths = eligiblePaths.filter(path =>
        path.milestones.every(m => m.status === 'completed')
      ).length;
      const totalPaths = eligiblePaths.length;

      // 已掌握知识点：只把真正提取过的痕迹当证据，排除 KT 幽灵痕（extractionCount=0）。
      const masteredConcepts = await prisma.memory_traces.count({
        where: {
          userId,
          masteryScore: { gte: MASTERED_SCORE_THRESHOLD },
          extractionCount: { gt: 0 }
        }
      });

      // streak 只需覆盖最长 30 天成就；口径与学习台/账户（/users/me/sessions 的 fields=calendar）一致：
      // 当日有学习时长 > 0；状态只排除 superseded（无真实进展的回收重开行），保留 discarded
      // （用户点「重新开始」的旧会话，duration 是真实有效时长）。此前 not:'discarded' 既漏算
      // discarded 又把 superseded 算进来，同一批会话的连续天数会与学习台/账户对不上。
      const streakWindowStart = new Date(Date.now() - 31 * DAY_MS);
      const rawSessions = await prisma.teaching_sessions.findMany({
        where: {
          userId,
          status: { not: 'superseded' },
          startTime: { gte: streakWindowStart }
        },
        select: {
          id: true,
          status: true,
          teachingState: true,
          messages: true,
          updatedAt: true,
          startTime: true,
          endTime: true,
          duration: true,
        },
        orderBy: { startTime: 'desc' }
      });

      // 2026-12-02：缺 duration 的行按消息重算时必须水合侧表消息，否则 computeEffectiveDurationMinutes
      // 拿不到消息、只能按墙上时间兜出 ≥1 分钟——空会话（开了就关/超时）会被算成学习日，
      // 成就连击与学习台再次分叉。侧表无行且旧列也无消息 → 空会话，按 0 处理。
      const needMessageIds = rawSessions
        .filter((session) => !(Number(session.duration) > 0))
        .map((session) => session.id);
      const messagesById = needMessageIds.length
        ? await loadTeachingMessagesForIds(needMessageIds)
        : new Map<string, Array<Record<string, unknown>> | null>();

      const sessions = rawSessions.map((session) => {
        const hydratedMessages = messagesById.get(session.id) ?? session.messages ?? [];
        // 没有学生回合 = 没有学习证据（空会话/只有开场白/超时收束）→ 0，不计学习日。
        const hasTurn = hasLearnerTurn({ messages: hydratedMessages });
        return {
          startTime: session.startTime,
          endTime: session.endTime,
          duration:
            session.duration != null && session.duration > 0
              ? session.duration
              : hasTurn
                ? computeEffectiveDurationMinutes({
                    ...session,
                    messages: hydratedMessages,
                  } as unknown as Parameters<typeof computeEffectiveDurationMinutes>[0])
                : 0,
        };
      });

      const currentStreak = calculateLearningEvidenceStreak(sessions, new Date(), tz);

      return {
        completedTasks,
        currentStreak,
        completedPaths,
        totalPaths,
        masteredConcepts
      };
    } catch (error) {
      logger.error('获取用户统计失败:', error);
      throw error;
    }
  }

  /**
   * 触发成就检测（在特定事件后调用）
   */
  async triggerAchievementCheck(
    userId: string,
    eventType: 'task_completed' | 'session_ended' | 'path_completed'
  ): Promise<AchievementDefinition[]> {
    logger.info(`触发成就检测: ${eventType}`, { userId });

    return await this.checkAndUnlockAchievements(userId);
  }

  /**
   * users.xp 唯一写入口（边界契约 B3：xp 收敛到成就域服务）
   * @param tx 可选事务客户端（调用方在事务内时传入，参与同一事务）
   */
  async addXp(userId: string, amount: number, tx?: Prisma.TransactionClient): Promise<void> {
    const client = tx ?? prisma;
    await client.users.update({
      where: { id: userId },
      data: { xp: { increment: amount } },
    });
  }
}

export default new AchievementService();
