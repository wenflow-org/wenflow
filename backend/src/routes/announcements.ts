import express, { Request, Response, NextFunction } from 'express';
import { listActiveAnnouncements } from '../services/notifications/announcements.service';
import { logger } from '../utils/logger';
import { AppError, isAppError } from '../core/app-error';

/**
 * 用户端 · 当前生效公告
 * 返回 published 且未过期的公告（新→旧，最多 3 条）
 */
const router = express.Router();

router.get('/active', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const items = await listActiveAnnouncements();
    res.json({ success: true, data: { items } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[announcements] active failed:', error);
    next(new AppError('获取公告失败', { status: 500, expose: true }));
  }
});

export default router;
