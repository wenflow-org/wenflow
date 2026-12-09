import prisma from '../../config/database';
import telemetryPrisma from '../../config/telemetry-database';
import { buildRealUserWhere } from '../../utils/test-account';
import { classifyFailureCategory } from './failure-classification';

/**
 * 平台最近动态（GET /api/admin/activity 的数据层）。
 * 由 routes/admin/platform.ts 下沉：近 24h 窗口内的会话/注册/完成任务/失败事件/管理端授权使用。
 */
export async function getPlatformActivityFeed(params: {
  limit: number;
  excludeTest: boolean;
}): Promise<unknown> {
  const { limit, excludeTest } = params;
  // excludeTest 时用单点口径排除虚拟学习者与测试/审计账号（判据见 utils/test-account.ts，
  // 不能交给 Prisma startsWith：SQLite 的 LIKE 不转义 `_`，`e2e_` 会连 `e2e.` 一起滤掉）
  const ACTIVITY_USER_WHERE = excludeTest
    ? await buildRealUserWhere()
    : { isVirtualLearner: false };
  // 动态时间窗：仅近 24h（前端卡片标注「近 24h」；7 天前旧条目不再混入）
  // 上界 now：VL 模拟日允许进入真实未来，不能把未来完成记录当已发生。
  const activityWindowEnd = new Date();
  const activityWindowStart = new Date(activityWindowEnd.getTime() - 24 * 3600000);

  // 最近的学习会话
  // 列裁剪（2026-10-01 性能实测）：无 select 时整行返回含 messages 大列
  // （活跃会话均摊数百 KB/行），30 条即 13.7MB 响应。feed 只消费 id/subject/topic/
  // status/时间戳/taskId，精确 select 后响应 ~50KB。
  const realUserWhere = excludeTest ? await buildRealUserWhere({ deletedAt: null }) : { deletedAt: null };
  const [recentSessions, recentUsers, completedTasks, recentFailures] = await Promise.all([
    prisma.teaching_sessions.findMany({
      take: limit,
      orderBy: { startTime: 'desc' },
      where: {
        users: ACTIVITY_USER_WHERE,
        startTime: { gte: activityWindowStart, lte: activityWindowEnd },
      },
      select: {
        id: true,
        userId: true,
        taskId: true,
        subject: true,
        topic: true,
        status: true,
        startTime: true,
        updatedAt: true,
        learningPathId: true,
        users: {
          select: { id: true, email: true, name: true },
        },
      },
    }),
    prisma.users.findMany({
      take: 20,
      orderBy: { createdAt: 'desc' },
      where: {
        ...realUserWhere,
        createdAt: { gte: activityWindowStart, lte: activityWindowEnd },
      },
      select: {
        id: true,
        email: true,
        name: true,
        createdAt: true,
      },
    }),
    prisma.subtasks.findMany({
      take: 20,
      where: {
        status: 'completed',
        // 口径（2026-12-08）：subtasks.users 关系建在 usersId 上、生产路径从不写入（恒 null），
        // 该列与关系已随迁移删除。改走 milestones → learning_paths → users（建在 userId 上，可靠），
        // 与 learning-content.repo / platform-overview 的同款修复一致。feed 只消费 title/completedAt。
        milestones: { learning_paths: { users: ACTIVITY_USER_WHERE } },
        completedAt: { gte: activityWindowStart, lte: activityWindowEnd },
      },
      orderBy: { completedAt: 'desc' },
      select: {
        id: true,
        title: true,
        userId: true,
        completedAt: true,
      },
    }),
    telemetryPrisma.agent_call_logs.findMany({
      take: 10,
      where: {
        calledAt: { gte: activityWindowStart, lte: activityWindowEnd },
        success: false,
        sourceEntry: { not: 'system-canary' },
      },
      orderBy: { calledAt: 'desc' },
      select: {
        id: true,
        agentId: true,
        executionLayer: true,
        errorCode: true,
        errorCategory: true,
        error: true,
        triageCategory: true,
        calledAt: true,
        statusCode: true,
      },
    }),
  ]);

  const sessionTaskIds = Array.from(new Set(recentSessions.map((session) => session.taskId).filter(Boolean)));
  const sessionTasks = sessionTaskIds.length > 0
    ? await prisma.subtasks.findMany({
        where: { id: { in: sessionTaskIds } },
        select: { id: true, title: true },
      })
    : [];
  const sessionTaskMap = new Map(sessionTasks.map((task) => [task.id, task]));

  const [recentProjectionGrantUses, activeProjectionGrantCount] = await Promise.all([
    prisma.projection_access_grants.findMany({
      take: 20,
      where: {
        lastUsedAt: { not: null }
      },
      orderBy: { lastUsedAt: 'desc' },
      include: {
        users: {
          select: { id: true, email: true, name: true }
        }
      }
    }),
    prisma.projection_access_grants.count({
      where: {
        revokedAt: null,
        expiresAt: { gt: new Date() }
      }
    })
  ]);

  const adminIds = Array.from(new Set(
    recentProjectionGrantUses
      .map((grant) => grant.lastUsedByAdminId)
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
  ));

  const adminUsers = adminIds.length > 0
    ? await prisma.users.findMany({
        where: { id: { in: adminIds } },
        select: { id: true, email: true, name: true }
      })
    : [];
  const adminUserMap = new Map(adminUsers.map((user) => [user.id, user]));

  return {
    recentSessions: recentSessions.map((session) => ({
      ...session,
      user: session.users
        ? {
            id: session.users.id,
            email: session.users.email,
            name: session.users.name,
          }
        : null,
      task: sessionTaskMap.get(session.taskId)
        ? {
            id: session.taskId,
            title: sessionTaskMap.get(session.taskId)?.title,
          }
        : null,
    })),
    recentUsers,
    completedTasks,
    recentFailures: recentFailures.map((log) => ({
      id: log.id,
      agentId: log.agentId,
      executionLayer: log.executionLayer,
      errorCode: log.errorCode,
      // 归一到归因同款类别（空类别行启发式归并），保证跳转筛选计数一致
      errorCategory: classifyFailureCategory({
        errorCategory: log.errorCategory,
        errorCode: log.errorCode,
        error: log.error,
        triageCategory: log.triageCategory,
      }),
      error: log.error,
      calledAt: log.calledAt,
      statusCode: log.statusCode,
    })),
    activeProjectionGrantCount,
    recentProjectionGrantUses: recentProjectionGrantUses.map((grant) => ({
      id: grant.id,
      scope: grant.scope,
      purpose: grant.purpose || null,
      expiresAt: grant.expiresAt,
      revokedAt: grant.revokedAt,
      useCount: grant.useCount,
      lastUsedAt: grant.lastUsedAt,
      user: grant.users
        ? {
            id: grant.users.id,
            email: grant.users.email,
            name: grant.users.name,
          }
        : null,
      adminUser: grant.lastUsedByAdminId
        ? (() => {
            const adminUser = adminUserMap.get(grant.lastUsedByAdminId)
            return adminUser
              ? {
                  id: adminUser.id,
                  email: adminUser.email,
                  name: adminUser.name,
                }
              : {
                  id: grant.lastUsedByAdminId,
                  email: null,
                  name: '管理员'
                }
          })()
        : null,
    }))
  };
}
