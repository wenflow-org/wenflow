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

const router = express.Router();

import {
  parseRateLimitEnvValue,
  llmGenerateUserLimiter,
  ISO_DEADLINE_REGEX,
  withPathContext,
  sendPathMutationConflict,
  sendGoalTriageRejection,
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

router.use(authMiddleware);

// 学习路径列表会被前端轮询，单独放宽限流额度。
router.get('/paths', learningPathsPollingLimiter, async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    const paths = (await learningService.getUserLearningPaths(userId)).map(stripPathGenerationInternals);

    res.json({
      success: true,
      data: paths
    });
  } catch (error: any) {
    next(error);
  }
});

/* 导航铃铛专用轻量概览：只返回 id/title/status + 生成 lifecycle。
   铃铛在每一页挂载并 12s/60s 轮询，若复用 /paths 会拿到全部阶段任务正文（实测 290KB），
   与页面自己的 getPaths 叠加成同页两次大请求。路由必须在 /paths/:pathId 之前注册。 */
router.get('/paths/overview', learningPathsPollingLimiter, async (req, res, next) => {
  try {
    const paths = await learningService.getUserLearningPathOverview(requireUser(req).userId);
    res.json({ success: true, data: paths });
  } catch (error) {
    next(error);
  }
});

// 创建学习目标schema
router.post('/goals', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const data = createGoalSchema.parse(req.body);

    const goal = await learningService.createLearningGoal({
      userId,
      description: data.description,
      subject: data.subject
    });

    res.status(201).json({
      success: true,
      data: goal
    });
  } catch (error: any) {
    if (error.name === 'ZodError') {
      return res.status(400).json({
        success: false,
        error: { message: '数据验证失败', details: error.errors }
      });
    }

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
  } catch (error: any) {
    next(error);
  }
});

// 更新学习目标（多目标预算台账：status/pathId/priority/plannedMinutesPerDay）
const GOAL_STATUS_WHITELIST = ['active', 'paused', 'completed', 'archived'];

router.patch('/goals/:goalId', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const goalId = String(req.params.goalId);
    const body = req.body || {};

    // G2：status 白名单校验（与 learning.service updateLearningGoal 的类型枚举一致）
    if (body.status !== undefined && !GOAL_STATUS_WHITELIST.includes(body.status)) {
      logger.warn('[learning] goal status 白名单拒绝', { userId, goalId, status: String(body.status).slice(0, 32) });
      return res.status(400).json({
        success: false,
        error: { message: 'status 无效，仅支持 active/paused/completed/archived' }
      });
    }

    // G2：pathId 必须归属当前用户，防止跨用户引用学习路径
    if (body.pathId !== undefined && body.pathId !== null) {
      const path = await findOwnedLearningPathById(String(body.pathId), userId);
      if (!path) {
        return res.status(400).json({
          success: false,
          error: { message: 'pathId 无效或不属于当前用户' }
        });
      }
    }

    // G2：plannedMinutesPerDay 数值范围 0-1440
    if (body.plannedMinutesPerDay !== undefined) {
      const plannedMinutes = Number(body.plannedMinutesPerDay);
      if (!Number.isFinite(plannedMinutes) || plannedMinutes < 0 || plannedMinutes > 1440) {
        return res.status(400).json({
          success: false,
          error: { message: 'plannedMinutesPerDay 需为 0-1440 的数值' }
        });
      }
    }

    // priority 需为有限数值
    if (body.priority !== undefined && !Number.isFinite(Number(body.priority))) {
      return res.status(400).json({
        success: false,
        error: { message: 'priority 需为数值' }
      });
    }

    const goal = await learningService.updateLearningGoal(userId, goalId, {
      ...(body.status ? { status: body.status } : {}),
      ...(body.pathId !== undefined ? { pathId: body.pathId } : {}),
      ...(body.priority !== undefined ? { priority: Number(body.priority) } : {}),
      ...(body.plannedMinutesPerDay !== undefined ? { plannedMinutesPerDay: Number(body.plannedMinutesPerDay) } : {}),
      ...(body.cognitiveBandwidth !== undefined ? { cognitiveBandwidth: body.cognitiveBandwidth } : {}),
    });

    res.json({ success: true, data: goal });
  } catch (error: any) {
    next(error);
  }
});

// 今日预算视图（多目标调度台账）
router.get('/schedule/today', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const schedule = await learningService.getTodaySchedule(userId);
    res.json({ success: true, data: schedule });
  } catch (error: any) {
    next(error);
  }
});

// 今日台账写入
router.post('/schedule/plan', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    // G6：plan 输入校验——数组上限 20 项、budgetMinutes 0-1440、plannedTasks 字符串数组
    const rawPlan = req.body?.plan;
    if (!Array.isArray(rawPlan)) {
      return res.status(400).json({ success: false, error: { message: 'plan 必须为数组' } });
    }
    if (rawPlan.length > 20) {
      return res.status(400).json({ success: false, error: { message: 'plan 最多 20 项' } });
    }

    const plan: Array<{ goalId: string; budgetMinutes: number; plannedTasks?: string[] }> = [];
    for (const item of rawPlan) {
      if (!item || typeof item !== 'object') {
        return res.status(400).json({ success: false, error: { message: 'plan 项格式无效' } });
      }

      const goalId = String(item.goalId || '');
      if (!goalId) {
        return res.status(400).json({ success: false, error: { message: 'plan 项缺少 goalId' } });
      }

      const budgetMinutes = Number(item.budgetMinutes);
      if (!Number.isFinite(budgetMinutes) || budgetMinutes < 0 || budgetMinutes > 1440) {
        return res.status(400).json({ success: false, error: { message: 'budgetMinutes 需为 0-1440 的数值' } });
      }

      let plannedTasks: string[] | undefined;
      if (item.plannedTasks !== undefined) {
        if (!Array.isArray(item.plannedTasks) || item.plannedTasks.some((task: any) => typeof task !== 'string')) {
          return res.status(400).json({ success: false, error: { message: 'plannedTasks 需为字符串数组' } });
        }
        plannedTasks = item.plannedTasks;
      }

      plan.push({ goalId, budgetMinutes, plannedTasks });
    }

    const results = await learningService.planTodaySchedule(userId, plan);
    res.json({ success: true, data: results });
  } catch (error: any) {
    next(error);
  }
});

// 创建学习路径
router.post('/paths', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const data = createPathSchema.parse(req.body);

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
      data: stripPathGenerationInternals(path)
    });
  } catch (error: any) {
    if (error.name === 'ZodError') {
      return res.status(400).json({
        success: false,
        error: { message: '数据验证失败', details: error.errors }
      });
    }

    next(error);
  }
});

// 创建占位课程（立即返回，后台异步生成）

// 生成学习路径
router.post('/paths/generate', llmGenerateUserLimiter, async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const data = generatePathSchema.parse(req.body);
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
      userProfile: data.userProfile,
      goalTriage
    });

    res.status(201).json({
      success: true,
      data: result
    });
  } catch (error: any) {
    if (error.name === 'ZodError') {
      return res.status(400).json({
        success: false,
        error: { message: '数据验证失败', details: error.errors }
      });
    }

    // 分诊闸门的两种拒绝：均 422（语义错误而非服务端故障），文案原样透出。
    if (sendGoalTriageRejection(res, error)) return;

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
      if (!path) return res.status(404).json({ success: false, error: { message: '路径不存在' } });
      if (path.userId !== userId) {
        return res.status(403).json({ success: false, error: { message: '无权访问此路径' } });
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
      return res.status(403).json({
        success: false,
        error: { message: '无权访问此学习路径' }
      });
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
          milestones: (path.milestones || []).map((milestone: any) => ({
            id: milestone.id,
            stageNumber: milestone.stageNumber,
            title: milestone.title,
            description: milestone.description,
            subtasks: (milestone.subtasks || []).map((task: any) => ({
              id: task.id,
              title: task.title,
              description: task.description,
              status: task.status,
              order: task.order
            }))
          })),
          schemaVersion: 'synthetic-user-v1'
        }
      : stripPathGenerationInternals(path);

    res.json({
      success: true,
      data: responsePath
    });
  } catch (error: any) {
    if (error.message === '学习路径不存在') {
      return res.status(404).json({
        success: false,
        error: { message: error.message }
      });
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
  } catch (error: any) {
    const status = Number(error?.status) || 500;
    if (status >= 500) return next(error);
    return res.status(status).json({ success: false, error: { message: error.message, code: error.code } });
  }
});

// 轮询路径生成状态，仅返回渲染状态所需的轻量数据。
router.get('/paths/:pathId/generation-status', learningPathsPollingLimiter, async (req, res, next) => {
  try {
    const data = await learningService.getPathGenerationLifecycle(req.params.pathId, requireUser(req).userId);
    res.json({ success: true, data });
  } catch (error: any) {
    if (error.message === '学习路径不存在') {
      return res.status(404).json({ success: false, error: { message: error.message } });
    }
    if (error.message === '无权访问此学习路径') {
      return res.status(403).json({ success: false, error: { message: error.message } });
    }
    next(error);
  }
});

// 重试生成失败的路径
registerLearningPathMutationRoutes(router);
router.delete('/paths/:pathId', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;

    await learningService.deleteLearningPath(pathId, userId);

    res.json({
      success: true,
      message: '学习路径已删除'
    });
  } catch (error: any) {
    if (error.message === '学习路径不存在') {
      return res.status(404).json({
        success: false,
        error: { message: error.message }
      });
    }

    if (error.message === '无权删除此学习路径') {
      return res.status(403).json({
        success: false,
        error: { message: error.message }
      });
    }

    if (sendPathMutationConflict(res, error)) return;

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
      data: task
    });
  } catch (error: any) {
    if (error.message === '任务不存在') {
      return res.status(404).json({
        success: false,
        error: { message: error.message }
      });
    }

    if (error.message === '无权访问此任务') {
      return res.status(403).json({
        success: false,
        error: { message: error.message }
      });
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
  } catch (error: any) {
    if (error.message === '学习路径不存在') {
      return res.status(404).json({
        success: false,
        error: { message: error.message }
      });
    }

    if (error.message === '无权访问此学习路径') {
      return res.status(403).json({
        success: false,
        error: { message: error.message }
      });
    }

    if (
      error.message === '学习路径主结构尚未完成，暂不能继续生成阶段任务'
      || error.message === '阶段任务仍在生成中，请稍后查看'
      || error.message === '阶段任务已经准备完成，无需重试'
    ) {
      return res.status(400).json({
        success: false,
        error: { message: error.message }
      });
    }

    if (sendPathMutationConflict(res, error)) return;

    next(error);
  }
});

router.post('/tasks/:taskId/complete', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { taskId } = req.params;

    const data = completeTaskSchema.parse(req.body);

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
  } catch (error: any) {
    if (error.name === 'ZodError') {
      return res.status(400).json({
        success: false,
        error: { message: '数据验证失败', details: error.errors }
      });
    }

    if (error.message === '无权访问此任务') {
      return res.status(403).json({
        success: false,
        error: { message: error.message }
      });
    }

    // 课堂契约门：业务性拒绝（不是服务端错误），按 409 直接返回，避免落进全局 500 日志通道。
    if (error.code === 'LESSON_CONTRACT_NOT_MET') {
      return res.status(409).json({
        success: false,
        error: { message: error.message, code: 'LESSON_CONTRACT_NOT_MET', status: 409 }
      });
    }

    if (sendPathMutationConflict(res, error)) return;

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
      data: stats
    });
  } catch (error: any) {
    next(error);
  }
});

export default router;

