/**
 * Learning Metrics API Routes
 *
 * 提供学习状态追踪相关接口
 */

import express, { type Request, type Response, type NextFunction } from 'express';
import { authMiddleware } from '../middleware/auth.middleware';
import {
  getLearningMetrics,
  getLearningHistory,
  generateLearningStateAdvice,
} from '../services/metrics/LearningMetricService';
import { logger } from '../utils/logger';
import { AppError } from '../core/app-error';

const router = express.Router();

// 获取当前学习指标
router.get('/current', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId as string;

    const metrics = await getLearningMetrics(userId);

    if (!metrics) {
      return res.json({
        success: true,
        data: null,
        message: '暂无学习数据',
      });
    }

    const advice = generateLearningStateAdvice(metrics);

    res.json({
      success: true,
      data: {
        ...metrics,
        advice,
      },
    });
  } catch (error) {
    logger.error('[metrics-route] failed to get current metrics', { error });
    next(new AppError('Failed to get learning metrics', { status: 500, expose: true }));
  }
});

// 获取学习历史数据（用于图表）
router.get('/history', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId as string;

    const history = await getLearningHistory(userId);

    res.json({
      success: true,
      data: history,
    });
  } catch (error) {
    logger.error('[metrics-route] failed to get learning history', { error });
    next(new AppError('Failed to get learning history', { status: 500, expose: true }));
  }
});

// 获取学习状态建议
router.get('/advice', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId as string;

    const metrics = await getLearningMetrics(userId);

    if (!metrics) {
      return res.json({
        success: true,
        data: [],
        message: '暂无学习数据，无法生成建议',
      });
    }

    const advice = generateLearningStateAdvice(metrics);

    res.json({
      success: true,
      data: advice,
    });
  } catch (error) {
    logger.error('[metrics-route] failed to get learning advice', { error });
    next(new AppError('Failed to get learning advice', { status: 500, expose: true }));
  }
});

export default router;
