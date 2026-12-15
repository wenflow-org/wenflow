/**
 * Agent API 路由（仅保留 /list，供前端模型配置页使用）
 */

import { Router, Request, Response, NextFunction } from 'express';
import { getGateway } from '../gateway';
import { AppError, isAppError } from '../core/app-error';

const router = Router();

/**
 * 获取所有 Agent 列表
 */
router.get('/list', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const gateway = getGateway();
    const agents = gateway.matchAgents({});

    res.json({
      success: true,
      data: agents.map(a => ({
        id: a.definition.id,
        name: a.definition.name,
        version: a.definition.version,
        type: a.definition.type,
        category: a.definition.category,
        description: a.definition.description,
        capabilities: a.definition.capabilities,
        stats: a.definition.stats
      }))
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : 'Unknown error', { status: 500, expose: true }));
  }
});

export default router;
