/**
 * 手动补跑决策日志分诊（2026-10-21 research 分支并入）。
 *
 * 从 platform.ts 抽出：路由文件已接近超大文件容差，手动分诊只是一次服务调用 +
 * 权限/错误映射，放进独立模块避免为了一个端点抬高主路由。
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { logger } from '../../utils/logger';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import { triageUnclassifiedFailures } from '../../services/admin/log-triage.service';
import { AppError, ForbiddenError, isAppError } from '../../core/app-error';

/* limit 可选：非数字/非正整数回落 undefined（既有口径），正整数上限 50。 */
const manualLogTriageBodySchema = z.object({
  limit: z.preprocess((value) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 50) : undefined;
  }, z.number().optional()),
}).passthrough().prefault({});

async function manualLogTriageHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const allowed = await checkIsAdmin(req.user?.userId);
    if (!allowed) {
      next(new ForbiddenError('需要管理员权限'));
      return;
    }
    const limitRaw = Number((req.body || {}).limit);
    const maxSignatures = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50) : undefined;
    const outcome = await triageUnclassifiedFailures({ maxSignatures });
    res.json({ success: true, data: outcome });
  } catch (error) {
    logger.error('[admin-platform] 手动分诊失败', { error });
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : '分诊执行失败', { status: 500, expose: true }));
  }
}

/* 注册点在 platform.logs.routes.ts（不在本批可改范围内）：以 handler 链导出，
   validateBody 仍先于业务 handler 执行；鉴权保持 handler 内的 checkIsAdmin。 */
export const runManualLogTriage: RequestHandler[] = [
  validateBody(manualLogTriageBodySchema),
  manualLogTriageHandler,
];
