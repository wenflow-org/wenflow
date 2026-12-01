/**
 * 手动补跑决策日志分诊（2026-10-21 research 分支并入）。
 *
 * 从 platform.ts 抽出：路由文件已接近超大文件容差，手动分诊只是一次服务调用 +
 * 权限/错误映射，放进独立模块避免为了一个端点抬高主路由。
 */
import type { Request, Response } from 'express';
import { logger } from '../../utils/logger';
import { checkIsAdmin } from '../../services/admin-access.service';
import { triageUnclassifiedFailures } from '../../services/admin/log-triage.service';

export async function runManualLogTriage(req: Request, res: Response): Promise<void> {
  try {
    const allowed = await checkIsAdmin(req.user?.userId);
    if (!allowed) {
      res.status(403).json({ success: false, error: { message: '需要管理员权限' } });
      return;
    }
    const limitRaw = Number((req.body || {}).limit);
    const maxSignatures = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50) : undefined;
    const outcome = await triageUnclassifiedFailures({ maxSignatures });
    res.json({ success: true, data: outcome });
  } catch (error) {
    logger.error('[admin-platform] 手动分诊失败', { error });
    res.status(500).json({
      success: false,
      error: { message: error instanceof Error ? error.message : '分诊执行失败' },
    });
  }
}
