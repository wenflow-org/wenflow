// 学习状态追踪路由
import express, { type Request, type Response, type NextFunction } from 'express';
import learningStateService from '../services/learning/learning-state.service';
import type { LearningStateWarning } from '../services/learning/learning-state.service';
import { authMiddleware } from '../middleware/auth.middleware';
import { logger } from '../utils/logger';
import { UnauthorizedError } from '../core/app-error';

const router = express.Router();

// 应用认证中间件
router.use(authMiddleware);

/**
 * 获取当前学习状态
 * GET /state/current
 */
router.get('/current', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      throw new UnauthorizedError('用户未认证');
    }

    const currentState = await learningStateService.getCurrentStateDisplay(userId);

    if (!currentState) {
      return res.status(200).json({
        success: true,
        data: null,
        message: '暂无学习数据'
      });
    }

    const suggestion = learningStateService.generateDisplaySuggestion(currentState);

    // currentState 已经是展示尺度 (0-100)
    res.json({
      success: true,
      data: {
        lss: currentState.lss,
        ktl: currentState.ktl,
        lf: currentState.lf,
        lsb: currentState.lsb,
        updatedAt: currentState.updatedAt,
        mature: currentState.mature,
        verdict: currentState.verdict,
        suggestion
      }
    });
  } catch (error) {
    logger.error('[state-tracking-route] 获取当前学习状态失败', { error });
    next(error);
  }
});

/**
 * 获取学习趋势数据
 * GET /state/trends?days=7
 * GET /state/trends?range=all
 */
router.get('/trends', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    const days = parseInt(req.query.days as string, 10) || 30;
    const rangeMode = req.query.range === 'all' ? 'all' : 'recent';

    if (!userId) {
      throw new UnauthorizedError('用户未认证');
    }

    const trendWindow = await learningStateService.getStateTrendWindow(userId, {
      days,
      mode: rangeMode,
    });

    res.json({
      success: true,
      data: {
        trends: trendWindow.trends,
        range: trendWindow.range,
        days: trendWindow.range.requestedDays === 'all'
          ? trendWindow.range.actualDays
          : trendWindow.range.requestedDays
      }
    });
  } catch (error) {
    logger.error('[state-tracking-route] 获取学习趋势失败', { error });
    next(error);
  }
});

/**
 * 获取学习预警
 * GET /state/warnings
 */
router.get('/warnings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      throw new UnauthorizedError('用户未认证');
    }

    const warnings = await learningStateService.checkWarnings(userId);

    res.json({
      success: true,
      data: {
        warnings,
        hasWarnings: warnings.length > 0,
        criticalCount: warnings.filter((w: LearningStateWarning) => w.level === 'critical').length
      }
    });
  } catch (error) {
    logger.error('[state-tracking-route] 获取学习预警失败', { error });
    next(error);
  }
});

export default router;
