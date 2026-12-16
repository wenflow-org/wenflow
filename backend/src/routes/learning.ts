// 学习路由
import express from 'express';
import { z } from 'zod';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import {
  findOwnedLearningPathById,
  findLearningPathById,
  findLearningPathWithMilestones,
  findLearningPathOwner,
  listMilestonesWithTaskIds,
} from '../services/learning/learning-routes.repo';
import learningService from '../services/learning/learning.service';
import { teachingSessionRepository } from '../services/ai-teaching/TeachingSessionRepository';
import { evaluateLessonContractGate } from '../services/ai-teaching/lesson-contract';
import { authMiddleware } from '../middleware/auth.middleware';
import { learningPathsPollingLimiter } from '../middleware/api-rate-limit.middleware';
import { logger } from '../utils/logger';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, ForbiddenError, NotFoundError } from '../core/app-error';
import pathOrchestrator from '../coordinators/path.coordinator';
import { isPathMutationConflictError } from '../services/learning/path-mutation-safety';
import { openSessionClearanceService } from '../services/learning/open-session-clearance.service';
import { applyPathStructuralEdit, type PathStructuralEditInput } from '../services/learning/path-structural-edit.service';
import {
  assertExistingPathGoalTriageAllowed,
  resolveGoalTriageEvidenceForUser,
} from '../services/learning/goal-triage-evidence';
import {
  buildGoalPathRequestFromConversation,
  buildStoredGoalPathRequest,
  extractStoredSourceConversationId,
  parsePromptTemplate,
} from '../services/learning/path-regeneration.service';
import { conceptGraphService } from '../services/learner/concept-graph.service';
import { requestPathKcRetry } from '../services/learning/generation/kc-retry';
import { setRequestContext, getRequestContext } from '../gateway/api-gateway/context';
import type {
  LearningPath,
  LearningPathDetail,
  LearningPathOverviewItem,
  LearningStats,
  Task,
  GenerationLifecycleDTO,
} from '@wenflow/contracts';

/*
 * 以下 Wire 别名只放宽「序列化前/历史数据」与契约 JSON 形状的差异
 * （lifecycle 在服务层是 string、可选字段在 Prisma 行里可能为 null），
 * 其余字段继续由契约约束。
 */
type DesignProgressDTOWire = Omit<GenerationLifecycleDTO['design'], 'status'> & { status: string | null };
type GenerationLifecycleDTOWire = Omit<GenerationLifecycleDTO, 'lifecycle' | 'retryType' | 'design'> & {
  lifecycle: string;
  retryType: string | null;
  design: DesignProgressDTOWire;
};
type LearningPathOverviewItemWire = Omit<LearningPathOverviewItem, 'generationLifecycle'> & {
  generationLifecycle: GenerationLifecycleDTOWire;
};
type TaskLearningPathWire = Omit<NonNullable<Task['learningPath']>, 'name' | 'subject' | 'generationStatus'> & {
  name: string | null;
  subject: string | null;
  /** 任务详情里透传的是完整 learning_paths 行，生成状态未按契约收窄 */
  generationStatus?: Record<string, unknown> | null;
};
type TaskWire = Omit<
  Task,
  | 'description'
  | 'taskType'
  | 'status'
  | 'estimatedMinutes'
  | 'completionRate'
  | 'actualMinutes'
  | 'acceptanceCriteria'
  | 'latestWrapupStatus'
  | 'learningPath'
> & {
  description: string | null;
  taskType: string | null;
  status: string | null;
  estimatedMinutes: number | null;
  completionRate?: number | null;
  actualMinutes?: number | null;
  acceptanceCriteria: string | null;
  latestWrapupStatus: string | null;
  learningPath?: TaskLearningPathWire | null;
};

function readErrorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return '';
}

function readErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

const router = express.Router();

import {
  parseRateLimitEnvValue,
  llmGenerateUserLimiter,
  ISO_DEADLINE_REGEX,
  withPathContext,
  toPathMutationConflictError,
  toGoalTriageRejectionError,
  stripPathGenerationInternals,
  createGoalSchema,
  generatePathSchema,
  createPathSchema,
  completeTaskSchema,
  replanPathSchema,
  structuralEditSchema,
  TaskCompletionSource,
  resolveTaskCompletionSource,
  assertLessonContractMetForTaskCompletion,
} from './learning.helpers';
import { registerLearningPathMutationRoutes } from './learning.path-mutations.routes';
import { requireUser } from '../middleware/require-user';

/**
 * 多目标台账写接口：字段均可选，出现时约束类型/范围；
 * 归属校验（pathId 属于当前用户、status 白名单）仍在 handler 内，保持既有 400 语义。
 */
const updateGoalBodySchema = z.object({
  status: z.enum(['active', 'paused', 'completed', 'archived']).optional(),
  pathId: z.union([z.string(), z.number()]).nullish(),
  priority: z.coerce.number().finite().nullish(),
  plannedMinutesPerDay: z.coerce.number().min(0).max(1440).nullish(),
  cognitiveBandwidth: z.unknown().optional(),
}).passthrough().prefault({});

/** 今日计划写入：数组上限 20 项、budgetMinutes 0-1440、plannedTasks 字符串数组。 */
const schedulePlanBodySchema = z.object({
  plan: z.array(z.object({
    goalId: z.union([z.string().min(1), z.number()]).transform((value) => String(value)),
    budgetMinutes: z.coerce.number().min(0).max(1440),
    plannedTasks: z.array(z.string()).optional(),
  }).passthrough()).max(20),
}).passthrough();

router.use(authMiddleware);

// 学习路径列表会被前端轮询，单独放宽限流额度。
router.get('/paths', learningPathsPollingLimiter, async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    const paths = (await learningService.getUserLearningPaths(userId)).map(stripPathGenerationInternals);

    res.json({
      success: true,
      data: paths satisfies LearningPath[]
    });
  } catch (error) {
    next(error);
  }
});

/* 导航铃铛专用轻量概览：只返回 id/title/status + 生成 lifecycle。
   铃铛在每一页挂载并 12s/60s 轮询，若复用 /paths 会拿到全部阶段任务正文（实测 290KB），
   与页面自己的 getPaths 叠加成同页两次大请求。路由必须在 /paths/:pathId 之前注册。 */
router.get('/paths/overview', learningPathsPollingLimiter, async (req, res, next) => {
  try {
    const paths = await learningService.getUserLearningPathOverview(requireUser(req).userId);
    res.json({ success: true, data: paths satisfies LearningPathOverviewItemWire[] });
  } catch (error) {
    next(error);
  }
});

// 创建学习目标schema
router.post('/goals', validateBody(createGoalSchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const data = req.body as z.infer<typeof createGoalSchema>;

    const goal = await learningService.createLearningGoal({
      userId,
      description: data.description,
      subject: data.subject
    });

    res.status(201).json({
      success: true,
      data: goal
    });
  } catch (error) {
    next(error);
  }
});

// 获取学习目标列表（可 status 过滤）
router.get('/goals', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const status = typeof req.query.status === 'string' && req.query.status.trim() ? req.query.status.trim() : undefined;

    const goals = await learningService.getLearningGoals(userId, status);

    res.json({
      success: true,
      data: goals
    });
  } catch (error) {
    next(error);
  }
});

// 更新学习目标（多目标预算台账：status/pathId/priority/plannedMinutesPerDay）
const GOAL_STATUS_WHITELIST = ['active', 'paused', 'completed', 'archived'];

router.patch('/goals/:goalId', validateBody(updateGoalBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const goalId = String(req.params.goalId);
    const body = req.body || {};

    // G2：status 白名单校验（与 learning.service updateLearningGoal 的类型枚举一致）
    if (body.status !== undefined && !GOAL_STATUS_WHITELIST.includes(body.status)) {
      logger.warn('[learning] goal status 白名单拒绝', { userId, goalId, status: String(body.status).slice(0, 32) });
      throw new BadRequestError('status 无效，仅支持 active/paused/completed/archived');
    }

    // G2：pathId 必须归属当前用户，防止跨用户引用学习路径
    if (body.pathId !== undefined && body.pathId !== null) {
      const path = await findOwnedLearningPathById(String(body.pathId), userId);
      if (!path) {
        throw new BadRequestError('pathId 无效或不属于当前用户');
      }
    }

    // G2：plannedMinutesPerDay 数值范围 0-1440
    if (body.plannedMinutesPerDay !== undefined) {
      const plannedMinutes = Number(body.plannedMinutesPerDay);
      if (!Number.isFinite(plannedMinutes) || plannedMinutes < 0 || plannedMinutes > 1440) {
        throw new BadRequestError('plannedMinutesPerDay 需为 0-1440 的数值');
      }
    }

    // priority 需为有限数值
    if (body.priority !== undefined && !Number.isFinite(Number(body.priority))) {
      throw new BadRequestError('priority 需为数值');
    }

    const goal = await learningService.updateLearningGoal(userId, goalId, {
      ...(body.status ? { status: body.status } : {}),
      ...(body.pathId !== undefined ? { pathId: body.pathId } : {}),
      ...(body.priority !== undefined ? { priority: Number(body.priority) } : {}),
      ...(body.plannedMinutesPerDay !== undefined ? { plannedMinutesPerDay: Number(body.plannedMinutesPerDay) } : {}),
      ...(body.cognitiveBandwidth !== undefined ? { cognitiveBandwidth: body.cognitiveBandwidth } : {}),
    });

    res.json({ success: true, data: goal });
  } catch (error) {
    // F-06：服务层对“不存在或不属于当前用户”的目标抛普通 Error('学习目标不存在')，
    // 直接 next 会被兜底成 500；这里按业务语义映射为 404（归属校验仍由服务层完成）。
    if (error instanceof Error && error.message === '学习目标不存在') {
      next(new NotFoundError('学习目标不存在'));
      return;
    }
    next(error);
  }
});

// 今日预算视图（多目标调度台账）
router.get('/schedule/today', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const schedule = await learningService.getTodaySchedule(userId);
    res.json({ success: true, data: schedule });
  } catch (error) {
    next(error);
  }
});

// 今日台账写入
router.post('/schedule/plan', validateBody(schedulePlanBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    // G6：plan 输入校验——数组上限 20 项、budgetMinutes 0-1440、plannedTasks 字符串数组
    const rawPlan = req.body?.plan;
    if (!Array.isArray(rawPlan)) {
      throw new BadRequestError('plan 必须为数组');
    }
    if (rawPlan.length > 20) {
      throw new BadRequestError('plan 最多 20 项');
    }

    const plan: Array<{ goalId: string; budgetMinutes: number; plannedTasks?: string[] }> = [];
    for (const item of rawPlan) {
      if (!item || typeof item !== 'object') {
        throw new BadRequestError('plan 项格式无效');
      }

      const goalId = String(item.goalId || '');
      if (!goalId) {
        throw new BadRequestError('plan 项缺少 goalId');
      }

      const budgetMinutes = Number(item.budgetMinutes);
      if (!Number.isFinite(budgetMinutes) || budgetMinutes < 0 || budgetMinutes > 1440) {
        throw new BadRequestError('budgetMinutes 需为 0-1440 的数值');
      }

      let plannedTasks: string[] | undefined;
      if (item.plannedTasks !== undefined) {
        if (!Array.isArray(item.plannedTasks) || item.plannedTasks.some((task: unknown) => typeof task !== 'string')) {
          throw new BadRequestError('plannedTasks 需为字符串数组');
        }
        plannedTasks = item.plannedTasks;
      }

      plan.push({ goalId, budgetMinutes, plannedTasks });
    }

    const results = await learningService.planTodaySchedule(userId, plan);
    res.json({ success: true, data: results });
  } catch (error) {
    next(error);
  }
});

// 创建学习路径
router.post('/paths', validateBody(createPathSchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const data = req.body as z.infer<typeof createPathSchema>;

    const path = await learningService.createLearningPath({
      userId,
      name: data.name,
      title: data.title || data.name,
      description: data.description
    });

    // #227 复核：手工建路径会在库里写「无 goal 判定」标记（`aiPromptTemplate`），
    // 但它是内部 JSON blob，不该随 201 响应透出（改动前该字段是 null）。
    res.status(201).json({
      success: true,
      data: stripPathGenerationInternals(path) satisfies LearningPath
    });
  } catch (error) {
    next(error);
  }
});

// 创建占位课程（立即返回，后台异步生成）

// 生成学习路径
router.post('/paths/generate', llmGenerateUserLimiter, validateBody(generatePathSchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const data = req.body as z.infer<typeof generatePathSchema>;
    withPathContext(req);

    // 生成路径动作的前置闸门（#217/#222）：闸门本身在 pathOrchestrator.generate 里（唯一动作入口），
    // 这里只负责把**服务端产出的**判定凭证传下去。凭证来自 `goal_conversations.collectedData`，
    // 且必须与该会话的目标（description + 已完成状态）绑定——借一场自己的 judgeable 会话
    // 为另一个目标建路径、或拿未完成会话的兜底分诊，都解析不出凭证。
    // 请求体里的 understanding 不再参与放行（那是 #222 的绕过面：客户端自断言 judgeable）。
    // 会话不存在/不属于该用户/目标不匹配/未完成/没有结论 → 下传 null，由闸门拒绝
    // （GOAL_TRIAGE_REQUIRED）；命中硬阻断 → GOAL_NOT_JUDGEABLE；两种都不生成、不落库。
    const goalTriage = data.sourceConversationId
      ? await resolveGoalTriageEvidenceForUser({
          conversationId: data.sourceConversationId,
          userId,
          description: data.description,
        })
      : null;

    const result = await pathOrchestrator.generate({
      userId,
      description: data.description,
      subject: data.subject,
      deadline: data.deadline ? new Date(data.deadline) : undefined,
      deadlineText: data.deadlineText,
      userProfile: data.userProfile as unknown as Parameters<typeof pathOrchestrator.generate>[0]['userProfile'],
      goalTriage
    });

    res.status(201).json({
      success: true,
      data: result
    });
  } catch (error) {
    // 分诊闸门的两种拒绝：均 422（语义错误而非服务端故障），文案原样透出。
    const triageError = toGoalTriageRejectionError(error);
    if (triageError) return next(triageError);

    next(error);
  }
});

/**
 * GET /api/learning/concept-graph?pathId=
 * 学习者自己的知识点图（画布用）：节点 = 自己的概念（带掌握度），边 = 前置/属于。
 * **self-scoped**：只读 `requireUser(req).userId` 的数据，不接 userId 参数（防越权）；
 * 传 `pathId` 时节点与边都收敛到该路径（并校验路径归属）。
 */
router.get('/concept-graph', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const pathId = typeof req.query.pathId === 'string' && req.query.pathId.trim() ? req.query.pathId.trim() : null;
    if (pathId) {
      const path = await findLearningPathById(pathId);
      if (!path) throw new NotFoundError('路径不存在');
      if (path.userId !== userId) {
        throw new ForbiddenError('无权访问此路径');
      }
    }
    const view = await conceptGraphService.buildGraphView(userId, { pathId });
    res.json({ success: true, data: view });
  } catch (error) {
    next(error);
  }
});

// 获取学习路径详情
router.get('/paths/:pathId', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;

    const path = await learningService.getLearningPath(pathId);
    
    // 验证权限：确保路径属于当前用户
    if (path.userId !== userId) {
      throw new ForbiddenError('无权访问此学习路径');
    }

    const responsePath = req.user?.projection?.grantSource === 'synthetic'
      ? {
          id: path.id,
          title: path.title,
          name: path.name,
          summary: path.summary || null,
          description: path.description,
          subject: path.subject,
          difficulty: path.difficulty,
          estimatedHours: path.estimatedHours,
          status: path.status,
          canStartLearning: path.canStartLearning,
          learningBlockedReason: path.learningBlockedReason || null,
          milestones: ((path.milestones || []) as unknown as Array<{
            id: string;
            stageNumber: number;
            title?: string | null;
            description?: string | null;
            subtasks?: Array<{
              id: string;
              title?: string | null;
              description?: string | null;
              status?: string | null;
              order?: number | null;
            }> | null;
          }>).map((milestone) => ({
            id: milestone.id,
            stageNumber: milestone.stageNumber,
            title: milestone.title,
            description: milestone.description,
            subtasks: (milestone.subtasks || []).map((task) => ({
              id: task.id,
              title: task.title,
              description: task.description,
              status: task.status,
              order: task.order
            }))
          })),
          schemaVersion: 'synthetic-user-v1'
        }
      : stripPathGenerationInternals(path) satisfies LearningPathDetail;

    res.json({
      success: true,
      data: responsePath
    });
  } catch (error) {
    const message = readErrorMessage(error);
    if (message === '学习路径不存在') {
      return next(new NotFoundError(message));
    }

    next(error);
  }
});

// 补全知识图谱（2026-12-01）：KC 映射失败后路径仍可学，但图/复习不完整。
// 后台重跑，202 立即返回；前端轮询详情里的 kcStatus 观察结果。
router.post('/paths/:pathId/kc-retry', async (req, res, next) => {
  try {
    await requestPathKcRetry(req.params.pathId, requireUser(req).userId);
    return res.status(202).json({ success: true, data: { accepted: true } });
  } catch (error) {
    const errorRecord = error && typeof error === 'object'
      ? error as { status?: unknown; code?: unknown }
      : null;
    const status = Number(errorRecord?.status) || 500;
    if (status >= 500) return next(error);
    return next(new AppError(readErrorMessage(error), {
      status,
      ...(errorRecord?.code ? { code: String(errorRecord.code) } : {})
    }));
  }
});

// 轮询路径生成状态，仅返回渲染状态所需的轻量数据。
router.get('/paths/:pathId/generation-status', learningPathsPollingLimiter, async (req, res, next) => {
  try {
    const data = await learningService.getPathGenerationLifecycle(req.params.pathId, requireUser(req).userId);
    res.json({ success: true, data: data satisfies GenerationLifecycleDTOWire });
  } catch (error) {
    const message = readErrorMessage(error);
    if (message === '学习路径不存在') {
      return next(new NotFoundError(message));
    }
    if (message === '无权访问此学习路径') {
      return next(new ForbiddenError(message));
    }
    next(error);
  }
});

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
router.delete('/paths/:pathId', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;

    await learningService.deleteLearningPath(pathId, userId);

    res.json({
      success: true,
      message: '学习路径已删除'
    });
  } catch (error) {
    const message = readErrorMessage(error);
    if (message === '学习路径不存在') {
      return next(new NotFoundError(message));
    }

    if (message === '无权删除此学习路径') {
      return next(new ForbiddenError(message));
    }

    const conflictError = toPathMutationConflictError(error);
    if (conflictError) return next(conflictError);

    next(error);
  }
});

// 获取任务详情
router.get('/tasks/:taskId', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { taskId } = req.params;

    const task = await learningService.getTaskById(taskId, userId);

    res.json({
      success: true,
      data: task satisfies TaskWire
    });
  } catch (error) {
    const message = readErrorMessage(error);
    if (message === '任务不存在') {
      return next(new NotFoundError(message));
    }

    if (message === '无权访问此任务') {
      return next(new ForbiddenError(message));
    }

    next(error);
  }
});

router.post('/paths/:pathId/retry-stage-design', llmGenerateUserLimiter, async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;
    withPathContext(req, pathId);

    const result = await learningService.retryPathEnrichment(pathId, userId);

    res.json({
      success: true,
      data: result,
      message: '正在继续生成阶段任务'
    });
  } catch (error) {
    const message = readErrorMessage(error);
    if (message === '学习路径不存在') {
      return next(new NotFoundError(message));
    }

    if (message === '无权访问此学习路径') {
      return next(new ForbiddenError(message));
    }

    if (
      message === '学习路径主结构尚未完成，暂不能继续生成阶段任务'
      || message === '阶段任务仍在生成中，请稍后查看'
      || message === '阶段任务已经准备完成，无需重试'
    ) {
      return next(new BadRequestError(message));
    }

    const conflictError = toPathMutationConflictError(error);
    if (conflictError) return next(conflictError);

    next(error);
  }
});

router.post('/tasks/:taskId/complete', validateBody(completeTaskSchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { taskId } = req.params;

    const data = req.body as z.infer<typeof completeTaskSchema>;

    // 完成权威收口：与课堂 finalize 同一道门；未达成直接 409，不进入结算。
    await assertLessonContractMetForTaskCompletion({
      userId,
      taskId,
      teachingSessionId: data.teachingSessionId ?? null,
    });

    const task = await learningService.completeTask({
      taskId,
      userId,
      actualMinutes: data.actualMinutes,
      subjectiveDifficulty: data.subjectiveDifficulty,
      notes: data.notes,
      completionSource: resolveTaskCompletionSource(req),
      // #147（回归 #204）：blackbox VL 先 endTeaching(end_only) 再走本端点——会话已闭合，
      // 本次完成不会再产出 lesson:completed；带上会话 id 让事件消费者跳过重复刷新，并由
      // sessionClosedBeforeCompletion 让 completeTask 补做一次 eager 刷新（否则本路
      // 不传 sessionId 时 eager + 消费者会双刷同一投影键）。「已闭合」前提由紧随其后的
      // recordDirectTaskCompletion 强制（未闭合会以 FINALIZATION_SESSION_NOT_CLOSED 拒绝）。
      ...(data.teachingSessionId
        ? { sessionId: data.teachingSessionId, sessionClosedBeforeCompletion: true }
        : {}),
    });

    // P1-3：blackbox VL 先 endTeaching(end_only) 再走本端点结算任务；
    // 带上 teachingSessionId 时补记 complete_task 台账（不重复结算任务）。
    if (data.teachingSessionId) {
      await teachingSessionRepository.recordDirectTaskCompletion(
        data.teachingSessionId,
        userId,
        resolveTaskCompletionSource(req),
        data.teachingRevision
      );
    }

    res.json({
      success: true,
      data: req.user?.projection?.grantSource === 'synthetic'
        ? {
            id: task.task?.id || taskId,
            status: task.task?.status || 'completed',
            completedAt: task.task?.completedAt || null,
            alreadyCompleted: task.alreadyCompleted === true,
            schemaVersion: 'synthetic-user-v1'
          }
        : task
    });
  } catch (error) {
    const message = readErrorMessage(error);
    if (message === '无权访问此任务') {
      return next(new ForbiddenError(message));
    }

    // 课堂契约门：业务性拒绝（不是服务端错误），按 409 交给全局信封，避免落进 500。
    if (readErrorCode(error) === 'LESSON_CONTRACT_NOT_MET') {
      return next(new AppError(message, { status: 409, code: 'LESSON_CONTRACT_NOT_MET' }));
    }

    const conflictError = toPathMutationConflictError(error);
    if (conflictError) return next(conflictError);

    next(error);
  }
});

// 获取学习统计
router.get('/stats', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    const stats = await learningService.getLearningStats(userId);

    res.json({
      success: true,
      data: stats satisfies LearningStats
    });
  } catch (error) {
    next(error);
  }
});

export default router;

