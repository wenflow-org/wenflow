import express, { Request, Response, NextFunction } from 'express';
import { logger } from '../../utils/logger';
import { parseExcludeTest, parseUserScope } from '../../utils/test-account';
import { getPlatformActivityFeed } from '../../services/admin/platform-activity.service';
import { listTeachingSessionsDebug } from '../../services/admin/platform-teaching-sessions.service';
import { AppError } from '../../core/app-error';
import { ACTIVITY_CACHE_TTL_MS, overviewStatsCache } from './platform.caches';

export function registerPlatformActivityRoutes(router: express.Router): void {
  /**
   * GET /api/admin/activity
   * 获取最近活动日志
   * 服务端缓存：60s TTL（ACTIVITY_CACHE_TTL_MS，动态流标注「实时」故独立短窗）；key 含 excludeTest 与 limit。
   */
  router.get('/activity', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = parseInt(req.query.limit as string) || 50;
      // excludeTest=1 时过滤虚拟学习者与测试/审计账号（合成流量）
      const excludeTest = String(req.query.excludeTest || '') === '1';
      const cacheKey = `activity:${excludeTest ? 1 : 0}:${limit}`;
      const cached = overviewStatsCache.get(cacheKey);
      if (cached && Date.now() - cached.cachedAt < ACTIVITY_CACHE_TTL_MS) {
        return res.json({ success: true, data: cached.payload });
      }
      const data = await getPlatformActivityFeed({ limit, excludeTest });
      overviewStatsCache.set(cacheKey, { payload: data, cachedAt: Date.now() });
      res.json({ success: true, data });
    } catch (error) {
      logger.error('[admin-platform] 获取活动日志失败', { error });
      next(new AppError('获取活动日志失败', { status: 500, expose: true }));
    }
  });

  /**
   * GET /api/admin/teaching-sessions
   * 教学会话调试视图：聚焦 wrapup / advisory
   * 列表进度（遗留项「教学会话进度列」）：progress = 任务 x/y + 里程碑 n/m（milestones/subtasks 现表推导）
   */
  router.get('/teaching-sessions', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = Math.max(1, Math.min(1000, parseInt(req.query.limit as string) || 20));
      const userId = (req.query.userId as string) || undefined;
      // 按路径收窄（学习者详情页的路径作用域选择器）：teaching_sessions.learningPathId 实测 248/248 非空
      const pathId = (req.query.pathId as string) || undefined;
      const status = (req.query.status as string) || undefined;
      // 课堂类型筛选：tutor / review / extension（非法值忽略，不报错——列表筛选按容错处理）
      const modeRaw = String(req.query.mode || '');
      const mode = ['tutor', 'review', 'extension'].includes(modeRaw) ? modeRaw : undefined;
      const onlyWithAdvisory = String(req.query.onlyWithAdvisory || '') === 'true';
      const onlyMissingWrapup = String(req.query.onlyMissingWrapup || '') === 'true';
      // 默认 = 真实账号；2026-12-05 页面改用三档 scope（real|test|all）。
      // includeTest=true 是学习者详情按 id 直查虚拟账号会话的逃生口，不是页面视角。
      const includeTest = String(req.query.includeTest || '') === 'true';
      const excludeTest = parseExcludeTest(req.query.excludeTest);
      const scope = req.query.scope === undefined ? undefined : parseUserScope(req.query.scope);

      const data = await listTeachingSessionsDebug({
        page,
        limit,
        userId,
        pathId,
        status,
        mode,
        onlyWithAdvisory,
        onlyMissingWrapup,
        includeTest,
        scope,
        excludeTest,
      });

      res.json({
        success: true,
        data,
      });
    } catch (error) {
      logger.error('[admin-platform] 获取教学会话调试数据失败', { error });
      next(new AppError('获取教学会话调试数据失败', { status: 500, expose: true }));
    }
  });
}
