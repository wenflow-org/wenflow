import express from 'express';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import { listAdminMemoryTraces } from '../../services/memory/memory-trace.service';
import { authMiddleware } from '../../middleware/auth.middleware';
import { fsrsRetrievability, type FsrsMemoryState } from '../../services/memory/fsrs';
import { AppError, ForbiddenError, isAppError } from '../../core/app-error';

const router = express.Router();
router.use(authMiddleware);

/**
 * GET /api/admin/memory-traces
 * 记忆痕迹管理：返回 memory_traces 列表，含 FSRS 记忆保持率（retrievability）。
 * 供管理后台观察复习调度状态与记忆保持率分布（retrievability 前端可视化的后台先行）。
 *
 * query:
 * - userId?: 指定学习者（缺省查全部）
 * - limit?: 返回条数（默认 50，上限 200）
 * - includeVirtual?: 'true' 时包含虚拟学习者（默认排除）
 */
router.get('/', async (req, res, next) => {
  try {
    const allowed = await checkIsAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }

    const userId = req.query.userId as string | undefined;
    const rawLimit = req.query.limit ? Number(req.query.limit) : 50;
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
    const includeVirtual = String(req.query.includeVirtual || '') === 'true';
    // 测试视角（2026-10-10 用户拍板「真实/测试」互斥视角）：只看虚拟学习者 + 测试/审计账号
    const testOnly = String(req.query.testOnly || '') === 'true';

    const traces = await listAdminMemoryTraces({ userId, includeVirtual, testOnly, limit });

    const now = new Date();
    const rows = traces.map((t) => {
      let retrievability: number | null = null;
      if (t.fsrsStability !== null && t.fsrsStability !== undefined && t.lastSeenAt) {
        const state: FsrsMemoryState = {
          stability: t.fsrsStability,
          difficulty: t.fsrsDifficulty ?? 5,
          reps: t.fsrsReps ?? t.extractionCount,
          lapses: t.fsrsLapses ?? 0,
          lastReviewAt: t.lastSeenAt,
        };
        retrievability = Math.round(fsrsRetrievability(state, now) * 100) / 100;
      }
      return { ...t, retrievability };
    });

    return res.json({ success: true, data: { total: rows.length, rows } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error && error.message ? error.message : '获取记忆痕迹失败', { status: 500 }));
  }
});

export default router;
