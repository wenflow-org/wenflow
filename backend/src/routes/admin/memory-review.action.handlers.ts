/**
 * Admin Memory Review 写入/处置类 handler（P2 #8 路由减薄：从 admin/memory-review.ts 拆出）。
 * 覆盖：确认名单 apply / 驳回 reject / 回滚 rollback / 强制重观察 recompute。
 * 本模块只承载 handler 实现；路由注册与 validateBody 挂载仍在 admin/memory-review.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import { findUserIdOnly } from '../../services/admin/memory-review.repo';
import { AppError, BadRequestError, ForbiddenError, NotFoundError, isAppError } from '../../core/app-error';
import { logger } from '../../utils/logger';
import { conceptConsolidatorService } from '../../services/learner/ConceptConsolidatorService';
import { ensureAdmin, parseAmbiguousPair } from './memory-review.helpers';

/**
 * POST /api/admin/memory-review/:userId/apply
 * 执行确认名单（outlet C「POST apply（批量，body 带确认列表）」——事务化 apply 引擎）：
 * - canonicals：勾选的归并建议（按 canonical 匹配，逐别名成对执行 applyKeyMerge）；
 * - ambiguous：确认的「需人工看」对（a ← b：b 并入 a）；
 * - drops：确认清理的散键（dropCandidates.conceptKey，走 applyKeyDrop）。
 * 名单由前端勾选、服务端再校验一次（只执行审计里真实存在的建议，其余落 skipped）；
 * 每条都在事务里完成全部表迁移 + 按次凭据（防重放）+ 审计快照，可经 rollback 还原。
 * includeNeedsReview：旧契约参数，兼容保留——R7 后「需人工看」项必须显式进 ambiguous 名单。
 */
export async function applyMemoryReview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await ensureAdmin(req.user?.userId))) {
      throw new ForbiddenError('需要管理员权限');
    }
    const { userId } = req.params;
    const canonicals = Array.isArray(req.body?.canonicals)
      ? req.body.canonicals.map((item: unknown) => String(item || '').trim()).filter(Boolean)
      : [];
    const ambiguous = Array.isArray(req.body?.ambiguous)
      ? req.body.ambiguous
        .map(parseAmbiguousPair)
        .filter((item: { a: string; b: string }) => item.a && item.b)
      : [];
    const drops = Array.isArray(req.body?.drops)
      ? req.body.drops.map((item: unknown) => String(item || '').trim()).filter(Boolean)
      : [];
    if (canonicals.length === 0 && ambiguous.length === 0 && drops.length === 0) {
      throw new BadRequestError('缺少要执行的确认项（canonicals / ambiguous / drops）');
    }
    const user = await findUserIdOnly(userId);
    if (!user) {
      throw new NotFoundError('用户不存在');
    }
    const result = await conceptConsolidatorService.applyConfirmed(userId, { canonicals, ambiguous, drops });
    res.json({ success: true, data: result });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin/memory-review] 执行归并失败:', error);
    next(new AppError('执行归并失败', { status: 500 }));
  }
}

/**
 * POST /api/admin/memory-review/:userId/reject
 * 驳回建议（outlet C「POST reject」）：三组建议各自的主键可选携带（一次可驳一组或多组）。
 * 服务端留痕（audit.rejected）、移出待办，之后不再重复给出同一条建议。
 */
export async function rejectMemoryReview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await ensureAdmin(req.user?.userId))) {
      throw new ForbiddenError('需要管理员权限');
    }
    const { userId } = req.params;
    const canonicals = Array.isArray(req.body?.canonicals)
      ? req.body.canonicals.map((item: unknown) => String(item || '').trim()).filter(Boolean)
      : [];
    const ambiguous = Array.isArray(req.body?.ambiguous)
      ? req.body.ambiguous
        .map(parseAmbiguousPair)
        .filter((item: { a: string; b: string }) => item.a && item.b)
      : [];
    const drops = Array.isArray(req.body?.drops)
      ? req.body.drops.map((item: unknown) => String(item || '').trim()).filter(Boolean)
      : [];
    if (canonicals.length === 0 && ambiguous.length === 0 && drops.length === 0) {
      throw new BadRequestError('缺少要驳回的建议（canonicals / ambiguous / drops）');
    }
    const user = await findUserIdOnly(userId);
    if (!user) throw new NotFoundError('用户不存在');
    const result = await conceptConsolidatorService.rejectProposals(userId, { canonicals, ambiguous, drops });
    res.json({ success: true, data: result });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin/memory-review] 驳回建议失败:', error);
    next(new AppError('驳回建议失败', { status: 500 }));
  }
}

/**
 * POST /api/admin/memory-review/:userId/rollback
 * 回滚指定归并：胜出者还原成合并前整行，被删除行按整行快照重建。
 * body: { canonicals: string[] }
 */
export async function rollbackMemoryReview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await ensureAdmin(req.user?.userId))) {
      throw new ForbiddenError('需要管理员权限');
    }
    const { userId } = req.params;
    const canonicals = Array.isArray(req.body?.canonicals)
      ? req.body.canonicals.map((item: unknown) => String(item || '').trim()).filter(Boolean)
      : [];
    if (canonicals.length === 0) {
      throw new BadRequestError('缺少要回滚的归并项（canonicals）');
    }
    const user = await findUserIdOnly(userId);
    if (!user) throw new NotFoundError('用户不存在');
    const result = await conceptConsolidatorService.rollbackMerge(userId, canonicals);
    res.json({ success: true, data: result });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin/memory-review] 回滚归并失败:', error);
    next(new AppError('回滚归并失败', { status: 500 }));
  }
}

/**
 * POST /api/admin/memory-review/:userId/recompute
 * 强制跑一次「概念归并观察」（observe：只记录建议，不动 memory_traces）。
 * 用于人工核对归并准确率；执行请走 apply（逐条勾选）。
 */
export async function recomputeMemoryReview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await ensureAdmin(req.user?.userId))) {
      throw new ForbiddenError('需要管理员权限');
    }
    const { userId } = req.params;
    const user = await findUserIdOnly(userId);
    if (!user) throw new NotFoundError('用户不存在');
    const audit = await conceptConsolidatorService.consolidate(userId, {
      mode: 'observe',
      force: true,
    });
    res.json({ success: true, data: { audit } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin/memory-review] 重新观察失败:', error);
    next(new AppError('重新观察失败', { status: 500 }));
  }
}
