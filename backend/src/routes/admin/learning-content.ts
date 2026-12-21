// 内容管理路由（admin 后台：学习路径治理）
// 挂载: /api/admin/learning-content
// 功能：全局学习路径列表（含统计）/ 路径详情 / 下线与恢复（内容治理）/
//       低质量路径标记 / 路径删除（级联子表由外键处理）
import express, { Request, Response, NextFunction } from 'express';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import { AppError, ConflictError, ForbiddenError, isAppError, NotFoundError } from '../../core/app-error';
import {
  findLearningPathsForAdmin,
  countLearningPathsWhere,
  findLearningPathDetail,
  findLearningPathById,
  findPathConversationId,
  archiveLearningPath,
  restoreLearningPath,
  findLearningPathWithMilestoneCount,
  deleteLearningPath,
  getLearningContentStats,
  findLatestVirtualSessionForPath,
} from '../../services/admin/learning-content.repo';
import { authMiddleware } from '../../middleware/auth.middleware';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../../middleware/audit-context';
import { logger } from '../../utils/logger';
import { buildListScopeWhere, parseExcludeTest, parseUserScope } from '../../utils/test-account';
import simulationCoordinator from '../../modules/virtual-lab/coordinators/simulation.coordinator';
import { regeneratePathCoreFromStoredGoal } from '../../services/learning/path-regeneration.service';
import learningService from '../../services/learning/learning.service';
import { isPathMutationConflictError } from '../../services/learning/path-mutation-safety';
import type { LearningContentStats, LearningPathRow } from '@wenflow/contracts';

type LearningPathsWhereInput = Parameters<typeof findLearningPathsForAdmin>[0];

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;
}

function errorMessage(error: unknown): string | undefined {
  return error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
    ? (error as { message: string }).message
    : undefined;
}

const router = express.Router();

/**
 * 列表行在序列化前线上的字段仍是 Prisma 的 Date；
 * 契约 LearningPathRow 描述的是 JSON（ISO 字符串），这里只放宽时间字段的类型。
 */
type LearningPathRowWire = Omit<LearningPathRow, 'subject' | 'createdAt' | 'updatedAt' | 'lastActivityAt' | 'deadline'> & {
  subject: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  lastActivityAt: Date | string | null;
  deadline: Date | string | null;
};

/** 学科聚合可能含空学科（历史路径未填），前端按字符串消费；这里放宽 subject。 */
type LearningContentStatsWire = Omit<LearningContentStats, 'bySubject'> & {
  bySubject: Array<{ subject: string | null; count: number }>;
};

router.use(authMiddleware);

const ensureAdmin = checkIsAdmin;

/** 路径列表（全局内容治理视图：跨用户内容目录，非单用户视角） */
router.get('/paths', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const status = typeof req.query.status === 'string' && req.query.status.trim() ? String(req.query.status).trim() : undefined;
    const subject = typeof req.query.subject === 'string' && req.query.subject.trim() ? String(req.query.subject).trim() : undefined;
    const keyword = typeof req.query.keyword === 'string' && req.query.keyword.trim() ? String(req.query.keyword).trim() : undefined;
    const includeTest = String(req.query.includeTest || '') === 'true';
    const excludeTest = parseExcludeTest(req.query.excludeTest);
    // 按学习者收窄（学习者详情页的路径作用域选择器要列出「这个人名下的路径」——
    // 此前只能拉全库再前端过滤，治理面越大越不成立）
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim() ? String(req.query.userId).trim() : undefined;

    const where: LearningPathsWhereInput = {};
    if (status) where.status = status;
    if (subject) where.subject = subject;
    if (userId) where.userId = userId;
    if (keyword) {
      where.OR = [
        { title: { contains: keyword } },
        { description: { contains: keyword } },
        { users: { name: { contains: keyword } } },
      ];
    }
    // 默认 = 真实账号；2026-12-05 页面改用三档 scope（real|test|all）。
    // includeTest=1 是按 id 直查虚拟账号路径的逃生口（学习者详情），不是页面视角。
    if (!includeTest) where.users = await buildListScopeWhere(req.query) as LearningPathsWhereInput['users'];

    const [paths, total] = await Promise.all([
      findLearningPathsForAdmin(where, skip, limit),
      countLearningPathsWhere(where),
    ]);

    res.json({
      success: true,
      data: {
        paths: paths.map((p) => ({
          id: p.id,
          title: p.title,
          subject: p.subject,
          status: p.status,
          difficulty: p.difficulty,
          estimatedHours: p.estimatedHours,
          totalMilestones: p.totalMilestones,
          completedMilestones: p.completedMilestones,
          // 子任务口径进度（2026-10-31 外部评审 P1-2）：与学员概览/座舱 Path 步点同源，
          // 避免列表只按已完结里程碑算成 0%
          totalTasks: p.milestones.reduce((acc, m) => acc + m.subtasks.length, 0),
          completedTasks: p.milestones.reduce((acc, m) => acc + m.subtasks.filter((t) => t.status === 'completed').length, 0),
          aiGenerated: p.aiGenerated,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          // 真墙钟「最近活动」（列表排序/展示口径：updatedAt 会被虚拟学习者的模拟钟写成未来日期）
          lastActivityAt: p.lastActivityAt,
          deadline: p.deadline,
          user: p.users
            ? { id: p.users.id, name: p.users.name, email: p.users.email, isVirtualLearner: p.users.isVirtualLearner }
            : null,
          milestoneStatuses: p.milestones.map((m) => m.status),
          milestoneCount: p._count.milestones,
        })) satisfies LearningPathRowWire[],
        pagination: { total, page, limit },
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-learning-content] 获取路径列表失败', { error });
    next(new AppError('获取路径列表失败', { status: 500 }));
  }
});

/** 路径详情（含 milestones + subtasks，供治理页查看内容结构）。
 *  附带 conversationId 反查（2026-10-12 走查拍板：路径不再有独立详情页，统一在会话座舱
 *  的 Path 阶段页签打开 —— 前端凭它把 ?view=path 深链换开 ?view=session-real&stage=path）。 */
router.get('/paths/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const path = await findLearningPathDetail(req.params.id);
    if (!path) throw new NotFoundError('路径不存在');

    // 反查失败不挡详情：conversationId 为 null 时前端走「未关联对话」空态
    const conversationId = await findPathConversationId(path.id).catch(() => null);
    res.json({ success: true, data: { ...path, conversationId } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-learning-content] 获取路径详情失败', { error });
    next(new AppError('获取路径详情失败', { status: 500 }));
  }
});

/** 下线路径（内容治理：用户端不可继续学习；status=archived）。
    状态机守卫（2026-10-10 权限批运行时实锤后补齐，MIMOSA C3）：已归档 → 409。 */
router.post('/paths/:id/archive', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const path = await findLearningPathById(req.params.id);
    if (!path) throw new NotFoundError('路径不存在');
    if (path.status === 'archived') {
      throw new ConflictError('路径已是下线状态，无需重复下线');
    }

    const before = { status: path.status };
    await archiveLearningPath(req.params.id);

    setAuditAction(res, 'learning-content.archive', { targetType: 'learning-path', targetId: path.id });
    setAuditBefore(res, before);
    setAuditAfter(res, { status: 'archived', pathId: path.id, title: path.title });

    res.json({ success: true, data: { id: path.id, status: 'archived' } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-learning-content] 下线路径失败', { error });
    next(new AppError('下线路径失败', { status: 500 }));
  }
});

/** 恢复路径（archived → active）。状态机守卫（2026-10-10，MIMOSA C3）：非 archived → 409。 */
router.post('/paths/:id/restore', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const path = await findLearningPathById(req.params.id);
    if (!path) throw new NotFoundError('路径不存在');
    if (path.status !== 'archived') {
      throw new ConflictError('仅已下线的路径可恢复');
    }

    const before = { status: path.status };
    await restoreLearningPath(req.params.id);

    setAuditAction(res, 'learning-content.restore', { targetType: 'learning-path', targetId: path.id });
    setAuditBefore(res, before);
    setAuditAfter(res, { status: 'active', pathId: path.id, title: path.title });

    res.json({ success: true, data: { id: path.id, status: 'active' } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-learning-content] 恢复路径失败', { error });
    next(new AppError('恢复路径失败', { status: 500 }));
  }
});

/** 重试路径生成（failed/生成停滞路径的运营救援，2026-10-10 跑批实锤：53 条终态死重靠该口子救回 48 条）。
 *  复用会话级 retry-path-generation（virtual-learners.ts）的同一守卫与租约语义：
 *  getPathGenerationRetry 自动判 core=重建主结构 / stageDesign=补齐阶段任务；拒绝时 HTTP 200 +
 *  success:false 透传中文原因。path 不直挂会话 → 按 learningPathId 取最新虚拟会话代发。 */
router.post('/paths/:id/retry-generation', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const path = await findLearningPathById(req.params.id);
    if (!path) throw new NotFoundError('路径不存在');

    const session = await findLatestVirtualSessionForPath(path.id);
    if (!session) {
      /* 真实学习者的路径没有虚拟会话（2026-10-22 修复）：退回学员端「重新生成」同一条链路——
         目标画像回灌的 core 重建，避免后台冒出一个点了必然 409 的按钮。
         只对真正失败的路径开放；生成中/已完成等状态仍按原口径拒绝。 */
      if (path.status !== 'failed') {
        /* stageDesign 失败（core 已产出骨架，path.status 仍 active）的真实路径同样没有虚拟会话：
           复用学员侧同一个「补齐阶段任务」入口（retryPathEnrichment 自带 retryAllowed 门禁），
           否则真实失败路径只能看原因、页内「重试生成」永远 409。仅 retryType=stageDesign 走这里，
           其余非失败态保持原 409 语义。 */
        let stageDesignRetry = false;
        try {
          const retry = await learningService.getPathGenerationRetry(path.id, path.userId);
          stageDesignRetry = retry.allowed && retry.retryType === 'stageDesign';
        } catch {
          stageDesignRetry = false;
        }
        if (stageDesignRetry) {
          try {
            const result = await learningService.retryPathEnrichment(path.id, path.userId);
            setAuditAction(res, 'learning-content.retry-generation', { targetType: 'learning-path', targetId: path.id });
            setAuditAfter(res, { pathId: path.id, title: path.title, retryType: 'stageDesign', runId: result.runId ?? null, mode: result.mode ?? null, success: true });
            return res.json({ success: true, data: { success: true, retryType: 'stageDesign', runId: result.runId ?? null, mode: result.mode ?? null } });
          } catch (enrichError) {
            const msg = errorMessage(enrichError) || '重试路径生成失败';
            const status = isPathMutationConflictError(enrichError) || /阶段任务|生成中|无需重试|尚未完成/.test(msg) ? 409 : 500;
            next(new AppError(msg, { status }));
            return;
          }
        }
        throw new ConflictError('该路径没有关联的虚拟学习会话，无法重试生成');
      }
      try {
        const run = await regeneratePathCoreFromStoredGoal(path);
        setAuditAction(res, 'learning-content.retry-generation', { targetType: 'learning-path', targetId: path.id });
        setAuditAfter(res, { pathId: path.id, title: path.title, retryType: 'core', runId: run.runId, mode: run.mode, success: true });
        return res.json({ success: true, data: { success: true, retryType: 'core', runId: run.runId, mode: run.mode } });
      } catch (fallbackError) {
        const conflict = isPathMutationConflictError(fallbackError);
        // #227：goal 层闸门拒绝（路径自身既无判定产物、也无来源会话凭证）是语义错误，
        // 与学员端入口一致按 422 透出，别再伪装成服务端 500。
        const failureCode = errorCode(fallbackError);
        const failureMessage = errorMessage(fallbackError);
        const triageRejected = failureCode === 'GOAL_TRIAGE_REQUIRED'
          || failureCode === 'GOAL_NOT_JUDGEABLE';
        const status = conflict ? 409 : (triageRejected ? 422 : 500);
        logger.warn('[admin-learning-content] 无虚拟会话，回退主结构重建失败', { pathId: path.id, error: failureMessage });
        const message = status < 500 ? (failureMessage || '重试路径生成失败') : '重试路径生成失败';
        next(new AppError(message, { status }));
        return;
      }
    }

    const result = await simulationCoordinator.runLeasedExclusive(session.id, async (assertLeaseOwned) => {
      await assertLeaseOwned();
      return simulationCoordinator.retryPathGeneration(session.id);
    });

    setAuditAction(res, 'learning-content.retry-generation', { targetType: 'learning-path', targetId: path.id });
    setAuditAfter(res, { pathId: path.id, title: path.title, sessionId: session.id, retryType: result.retryType ?? null, runId: result.runId ?? null, success: result.success });

    res.json({ success: result.success, data: result, error: result.error });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-learning-content] 重试路径生成失败', { error });
    next(new AppError('重试路径生成失败', { status: 500 }));
  }
});

/** 删除路径（级联删除 milestones/subtasks/会话引用；危险操作，审计留痕） */
router.delete('/paths/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const path = await findLearningPathWithMilestoneCount(req.params.id);
    if (!path) throw new NotFoundError('路径不存在');

    setAuditAction(res, 'learning-content.delete', { targetType: 'learning-path', targetId: path.id });
    setAuditBefore(res, { pathId: path.id, title: path.title, milestoneCount: path._count.milestones });
    setAuditAfter(res, null);

    await deleteLearningPath(req.params.id);
    logger.info('[admin-learning-content] 删除学习路径', { adminId: req.user?.userId, pathId: path.id });

    res.json({ success: true });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-learning-content] 删除路径失败', { error });
    next(new AppError('删除路径失败', { status: 500 }));
  }
});

/** 内容统计（治理页顶部：总数 / 按状态分布 / 按学科分布 / 里程碑与任务总量） */
router.get('/stats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    // 口径与 /paths 同一入口：scope=real|test|all；旧 excludeTest 仍兼容
    const includeTest = String(req.query.includeTest || '') === 'true';
    const excludeTest = parseExcludeTest(req.query.excludeTest);
    const scope = req.query.scope === undefined ? undefined : parseUserScope(req.query.scope);
    const [total, byStatus, bySubject, totalMilestones, totalTasks] = await getLearningContentStats(includeTest, excludeTest, scope);

    res.json({
      success: true,
      data: {
        total,
        byStatus: Object.fromEntries(byStatus.map((g) => [g.status, g._count._all])),
        bySubject: bySubject
          .map((g) => ({ subject: g.subject, count: g._count._all }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10),
        totalMilestones,
        totalTasks,
      } satisfies LearningContentStatsWire,
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-learning-content] 获取内容统计失败', { error });
    next(new AppError('获取内容统计失败', { status: 500 }));
  }
});

export default router;
