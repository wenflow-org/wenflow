// 学习路由
import express from 'express';
import { authMiddleware } from '../middleware/auth.middleware';
import { learningPathsPollingLimiter } from '../middleware/api-rate-limit.middleware';
import { validateBody } from '../core/validation';
import {
  llmGenerateUserLimiter,
  createGoalSchema,
  generatePathSchema,
  createPathSchema,
  completeTaskSchema,
} from './learning.helpers';
import { updateGoalBodySchema, schedulePlanBodySchema } from './learning.schemas';
import { registerLearningPathMutationRoutes } from './learning.path-mutations.routes';
import {
  createGoalHandler,
  listGoalsHandler,
  updateGoalHandler,
  getTodayScheduleHandler,
  planTodayScheduleHandler,
  getLearningStatsHandler,
} from './learning.goals.handlers';
import {
  listLearningPathsHandler,
  getPathsOverviewHandler,
  createPathHandler,
  generatePathHandler,
  getConceptGraphHandler,
  getLearningPathDetailHandler,
  retryPathKcHandler,
  getPathGenerationStatusHandler,
  deleteLearningPathHandler,
  updateLearningPathHandler,
  retryStageDesignHandler,
} from './learning.paths.handlers';
import { getTaskDetailHandler, completeTaskHandler } from './learning.tasks.handlers';

const router = express.Router();

router.use(authMiddleware);

// 学习路径列表会被前端轮询，单独放宽限流额度。
router.get('/paths', learningPathsPollingLimiter, listLearningPathsHandler);

/* 导航铃铛专用轻量概览：只返回 id/title/status + 生成 lifecycle。
   铃铛在每一页挂载并 12s/60s 轮询，若复用 /paths 会拿到全部阶段任务正文（实测 290KB），
   与页面自己的 getPaths 叠加成同页两次大请求。路由必须在 /paths/:pathId 之前注册。 */
router.get('/paths/overview', learningPathsPollingLimiter, getPathsOverviewHandler);

// 创建学习目标
router.post('/goals', validateBody(createGoalSchema), createGoalHandler);

// 获取学习目标列表（可 status 过滤）
router.get('/goals', listGoalsHandler);

// 更新学习目标（多目标预算台账：status/pathId/priority/plannedMinutesPerDay）
router.patch('/goals/:goalId', validateBody(updateGoalBodySchema), updateGoalHandler);

// 今日预算视图（多目标调度台账）
router.get('/schedule/today', getTodayScheduleHandler);

// 今日台账写入
router.post('/schedule/plan', validateBody(schedulePlanBodySchema), planTodayScheduleHandler);

// 创建学习路径
router.post('/paths', validateBody(createPathSchema), createPathHandler);

// 生成学习路径
router.post('/paths/generate', llmGenerateUserLimiter, validateBody(generatePathSchema), generatePathHandler);

// 学习者知识点图（self-scoped）
router.get('/concept-graph', getConceptGraphHandler);

// 获取学习路径详情
router.get('/paths/:pathId', getLearningPathDetailHandler);

// 用户级路径操作：重命名 / 置顶 / 归档（归属校验 + 状态边界在 handler/service 内）
router.patch('/paths/:pathId', updateLearningPathHandler);

// 补全知识图谱（2026-12-01）：KC 映射失败后路径仍可学，但图/复习不完整。
router.post('/paths/:pathId/kc-retry', retryPathKcHandler);

// 轮询路径生成状态，仅返回渲染状态所需的轻量数据。
router.get('/paths/:pathId/generation-status', learningPathsPollingLimiter, getPathGenerationStatusHandler);

/**
 * 路由帧：把子路由 handler 的异步拒绝转交 next(err)。
 * learning.path-mutations.routes 通过共享 helper 抛 AppError（catch 内 throw），Express 4 不接管
 * async 拒绝；这里统一转发，保证错误仍走全局 AppError 信封。
 */
function forwardAsyncRouteErrors(target: express.Router): express.Router {
  const routeMethods = new Set(['get', 'post', 'patch', 'put', 'delete']);
  const wrapHandler = (handler: express.RequestHandler): express.RequestHandler => {
    if (handler.length >= 4) return handler;
    return (req, res, next) => {
      try {
        const result = (handler as (
          req: express.Request,
          res: express.Response,
          next: express.NextFunction
        ) => unknown)(req, res, next);
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          return Promise.resolve(result).catch(next) as unknown as void;
        }
      } catch (error) {
        next(error);
      }
      return undefined;
    };
  };
  return new Proxy(target, {
    get(routerTarget, prop, receiver) {
      const value = Reflect.get(routerTarget, prop, receiver) as unknown;
      if (typeof value !== 'function') return value;
      if (typeof prop !== 'string' || !routeMethods.has(prop)) {
        return (value as (...args: unknown[]) => unknown).bind(routerTarget);
      }
      return (path: unknown, ...handlers: express.RequestHandler[]) => {
        const wrapped = handlers.map((handler, index) =>
          index === handlers.length - 1 ? wrapHandler(handler) : handler
        );
        return (value as (path: unknown, ...handlers: express.RequestHandler[]) => unknown)
          .call(routerTarget, path, ...wrapped);
      };
    }
  });
}

// 重试生成失败的路径
registerLearningPathMutationRoutes(forwardAsyncRouteErrors(router));
router.delete('/paths/:pathId', deleteLearningPathHandler);

// 获取任务详情
router.get('/tasks/:taskId', getTaskDetailHandler);

router.post('/paths/:pathId/retry-stage-design', llmGenerateUserLimiter, retryStageDesignHandler);

router.post('/tasks/:taskId/complete', validateBody(completeTaskSchema), completeTaskHandler);

// 获取学习统计
router.get('/stats', getLearningStatsHandler);

export default router;
