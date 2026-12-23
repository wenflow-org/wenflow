import prisma from '../../config/database';
import type { Prisma } from '@prisma/client';

/**
 * 成就管理仓储（routes/admin/achievements.ts 的取数层）。
 * 发放/撤回走 withTransaction（tx.* 在路由内编排），此处只承载非事务取数。
 */

/** 每个成就定义（type×title）已被解锁的用户数。
 *  where 由调用方给定读数口径：定义卡与解锁记录表必须同源，否则同一页两套数对不上。 */
export function groupAchievementUnlockCounts(where: Prisma.achievementsWhereInput = {}) {
  return prisma.achievements.groupBy({
    by: ['type', 'title'],
    where,
    _count: { _all: true },
  });
}

export function listAchievementRecordsForAdmin(where: Prisma.achievementsWhereInput, orderBy: Prisma.achievementsOrderByWithRelationInput[], skip: number, limit: number) {
  return prisma.achievements.findMany({
    where,
    orderBy,
    skip,
    take: limit,
    include: {
      users: {
        select: { id: true, name: true, email: true, isVirtualLearner: true },
      },
    },
  });
}

export function countAchievementRecords(where: Prisma.achievementsWhereInput) {
  return prisma.achievements.count({ where });
}

/** 手动发放前置：目标用户存在性与虚拟标记 */
export function findUserGrantTarget(userId: string) {
  return prisma.users.findUnique({ where: { id: userId }, select: { id: true, isVirtualLearner: true } });
}

/** 发放去重：同用户同类型同标题（含 2026-12-16 改名前的历史旧名）已解锁则拒绝。
 *  调用方还会先按稳定记录 id（ach_{userId}_{achievementId}）查一次；旧记录 title 仍是
 *  旧名时，这里用别名列表兜底，避免改名后手动发放重复 +XP。 */
export function findUserAchievementOfType(
  userId: string,
  type: string,
  title: string,
  legacyTitles: readonly string[] = []
) {
  const titles = Array.from(new Set([title, ...legacyTitles]));
  return prisma.achievements.findFirst({
    where: { userId, type, title: { in: titles } },
  });
}

export function findAchievementRecord(recordId: string) {
  return prisma.achievements.findUnique({ where: { id: recordId } });
}
