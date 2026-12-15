// 目标对话管理路由（后台管理）
import express from 'express';
import { z } from 'zod';
import {
  findGoalConversationsForAdmin,
  countGoalConversationsWhere,
  findGoalConversationDetail,
  updateGoalConversation,
  deleteGoalConversation,
  findGoalConversationWithUser,
  countAiGeneratedPathsByUser,
  getGoalConversationStatusCounts,
  bucketGoalConversationStatusCounts,
  findRecentGoalConversationsForTrend,
  countDistinctGoalConversationUsers,
} from '../../services/admin/goal-conversation-admin.repo';
import { generateLearningPathFromConversation } from '../../services/learning/goal-conversation.service';
import { buildListScopeWhere, isTestAccountUser } from '../../utils/test-account';
import { logger } from '../../utils/logger';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, NotFoundError, isAppError } from '../../core/app-error';

const router = express.Router();

type GoalConversationListWhere = Parameters<typeof findGoalConversationsForAdmin>[0];
type GoalConversationUpdateData = Parameters<typeof updateGoalConversation>[1];

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** PATCH /:id：status 枚举与 handler 的 ALLOWED_STATUSES 一致（文案一致）；collectedData 原样落库。 */
const goalConversationPatchBodySchema = z.object({
  status: z.enum(['active', 'completed', 'cancelled', 'discarded'], {
    errorMap: () => ({ message: 'status 仅支持 active / completed / cancelled / discarded' })
  }).optional(),
  collectedData: z.unknown().optional()
}).passthrough();

/**
 * 统计口径与漏斗/KPI 一致：列表与 stats 都走 buildListScopeWhere（同一份三档解析），
 * 并补软删。判据取 isTestAccountUser（buildRealUserWhere 内部），不交给 Prisma startsWith——
 * SQLite 的 LIKE 不转义 `_`，前缀 `e2e_` 会连 `e2e.` 开头的真实账号一起滤掉。
 */

/**
 * 获取所有目标对话列表（分页）
 * GET /api/admin/goal-conversations
 */
router.get('/', async (req: express.Request, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.max(1, Math.min(1000, parseInt(req.query.limit as string) || 20));
    const status = req.query.status as string;
    const userId = req.query.userId as string;
    // 数据隔离（A3）：默认只算真实账号（排除虚拟学习者与测试/审计账号）。
    // 2026-12-05：页面改用三档范围（scope=real|test|all），scope=test 时单看测试账号。
    // includeTest=true 仍是**按 id 直查**的逃生口（学习者详情打开虚拟账号的目标对话），不是页面视角。
    const includeTest = String(req.query.includeTest || '') === 'true';
    const scopeWhere = await buildListScopeWhere(req.query, { deletedAt: null });

    const skip = (page - 1) * limit;

    const where: GoalConversationListWhere = {};

    if (status) {
      where.status = status;
    }

    if (userId) {
      where.userId = userId;
    }

    /* 默认 = 真实账号；scope=test 单看测试/审计账号，scope=all 看全部非虚拟。
       includeTest=true 是**按 id 直查**（学习者详情打开虚拟账号的目标对话）用的逃生口，
       不是页面视角。虚拟学习者不进本页列表。 */
    if (!includeTest) {
      where.users = scopeWhere as GoalConversationListWhere['users'];
    }

    const [conversations, total] = await Promise.all([
      findGoalConversationsForAdmin(where, skip, limit),
      countGoalConversationsWhere(where)
    ]);

    res.json({
      success: true,
      data: {
        conversations: conversations.map((c) => ({
          ...c,
          /** 数据隔离标记（includeTest=true 时供前端灰标：虚拟学习者 / 测试账号） */
          isVirtualLearner: !!c.users?.isVirtualLearner,
          isTestAccount: isTestAccountUser(c.users),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('获取目标对话列表失败:', error);
    next(new AppError(errorMessage(error, '获取对话列表失败'), { status: 500, expose: true }));
  }
});

/**
 * 获取单个对话详情
 * GET /api/admin/goal-conversations/:id
 */
router.get('/:id', async (req: express.Request, res, next) => {
  try {
    const { id } = req.params;

    const conversation = await findGoalConversationDetail(id);

    if (!conversation) {
      throw new NotFoundError('对话不存在');
    }

    res.json({
      success: true,
      data: conversation
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('获取对话详情失败:', error);
    next(new AppError(errorMessage(error, '获取对话详情失败'), { status: 500, expose: true }));
  }
});

/**
 * 更新对话状态
 * PATCH /api/admin/goal-conversations/:id
 */
router.patch('/:id', validateBody(goalConversationPatchBodySchema), async (req: express.Request, res, next) => {
  try {
    const { id } = req.params;
    const { status, collectedData } = req.body;

    const ALLOWED_STATUSES = ['active', 'completed', 'cancelled', 'discarded'];
    if (status !== undefined && (typeof status !== 'string' || !ALLOWED_STATUSES.includes(status))) {
      throw new BadRequestError(`status 仅支持 ${ALLOWED_STATUSES.join(' / ')}`);
    }

    const updateData: GoalConversationUpdateData = {};
    if (status) {
      updateData.status = status;
    }
    if (collectedData) {
      updateData.collectedData = collectedData;
    }

    const conversation = await updateGoalConversation(id, updateData);

    res.json({
      success: true,
      data: conversation
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('更新对话失败:', error);
    next(new AppError(errorMessage(error, '更新对话失败'), { status: 500, expose: true }));
  }
});

/**
 * 删除对话
 * DELETE /api/admin/goal-conversations/:id
 */
router.delete('/:id', async (req: express.Request, res, next) => {
  try {
    const { id } = req.params;

  await deleteGoalConversation(id);

    res.json({
      success: true,
      message: '对话已删除'
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('删除对话失败:', error);
    next(new AppError(errorMessage(error, '删除对话失败'), { status: 500, expose: true }));
  }
});

/**
 * 重新生成学习路径
 * POST /api/admin/goal-conversations/:id/regenerate-path
 */
router.post('/:id/regenerate-path', async (req: express.Request, res, next) => {
  try {
    const { id } = req.params;
    
    // 验证对话是否存在
    const conversation = await findGoalConversationWithUser(id);

    if (!conversation) {
      throw new NotFoundError('对话不存在');
    }

    // 获取已生成的路径数量（通过查询该用户的 AI 生成路径）
    const existingPathsCount = await countAiGeneratedPathsByUser(conversation.userId);

    // 调用服务生成新的学习路径
    const pathData = await generateLearningPathFromConversation(id);

    /* 2026-11-01 实测修复：本入口返回的就是 learning_paths 行本身（`fullPath`），
       不是 `{ learningPath }` 信封——旧写法读 `pathData.learningPath?.id` 恒取到 undefined，
       于是前端 toast 只能显示「已生成路径「未命名」」，行上的 pathId 也永远回填不上，
       对话一直停在「未生成路径」。两种形状都认，服务侧换信封也不会再断。 */
    const generatedPath = (pathData as { learningPath?: { id?: string; name?: string; title?: string; totalWeeks?: number } })?.learningPath
      ?? (pathData as { id?: string; name?: string; title?: string; totalWeeks?: number } | null);

    res.json({
      success: true,
      data: {
        learningPathId: generatedPath?.id,
        learningPathName: generatedPath?.name || generatedPath?.title,
        totalWeeks: generatedPath?.totalWeeks,
        version: existingPathsCount + 1,
        totalVersions: existingPathsCount + 1
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('重新生成学习路径失败:', error);
    next(new AppError(errorMessage(error, '重新生成学习路径失败'), { status: 500, expose: true }));
  }
});

/**
 * 获取统计信息
 * GET /api/admin/goal-conversations/stats
 */
router.get('/stats/overview', async (req: express.Request, res, next) => {
  try {
    // 口径随页头三段器联动（2026-12-05）：scope 与 GET / 同一入口解析，
    // 否则分布条/完成率与列表不同源（这正是「表里 3 行、KPI 说 60 条」的成因）。
    const includeTest = String(req.query.includeTest || '') === 'true';
    const userWhere = includeTest ? {} : await buildListScopeWhere(req.query, { deletedAt: null });
    const [statusRows, distinctUsers] = await Promise.all([
      getGoalConversationStatusCounts(userWhere),
      countDistinctGoalConversationUsers(userWhere)
    ]);
    /* 分桶口径（2026-11-02 P2-2）：与列表的四个状态档一一对应，「已取消」含回收、
       total 含列表没单列一档的 discarded——四档之和可以不等于 total，属预期。 */
    const { total, active, completed, cancelled, failed } = bucketGoalConversationStatusCounts(statusRows);

    // 获取最近 7 天的对话趋势（含 7 天内完成但更早创建的对话，保证「当日完成」完整）
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const recentConversations = await findRecentGoalConversationsForTrend(userWhere, sevenDaysAgo);

    // 按日期分组统计（口径修复：新增按创建日归集；「完成」按完成时间（completedAt）
    // 归集 = 当日实际完成数，而非「当日创建、查询时点已完成」；
    // 老数据兼容：completed 状态但 completedAt 为空时用 updatedAt 兜底）
    const dailyStats: Record<string, { total: number; active: number; completed: number; cancelled: number }> = {};
    recentConversations.forEach(conv => {
      const date = conv.createdAt.toISOString().split('T')[0];
      if (!dailyStats[date]) {
        dailyStats[date] = { total: 0, active: 0, completed: 0, cancelled: 0 };
      }
      dailyStats[date].total++;
      if (conv.status === 'active') dailyStats[date].active++;
      if (conv.status === 'cancelled') dailyStats[date].cancelled++;
      if (conv.status === 'completed') {
        const doneAt = conv.completedAt || conv.updatedAt;
        const doneDate = doneAt ? doneAt.toISOString().split('T')[0] : date;
        if (!dailyStats[doneDate]) {
          dailyStats[doneDate] = { total: 0, active: 0, completed: 0, cancelled: 0 };
        }
        dailyStats[doneDate].completed++;
      }
    });

    res.json({
      success: true,
      data: {
        total,
        active,
        completed,
        cancelled,
        failed,
        distinctUsers,
        completionRate: total > 0 ? ((completed / total) * 100).toFixed(2) : '0',
        dailyStats: Object.entries(dailyStats).map(([date, stats]) => ({
          date,
          ...stats
        }))
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('获取统计信息失败:', error);
    next(new AppError(errorMessage(error, '获取统计信息失败'), { status: 500, expose: true }));
  }
});

export default router;
