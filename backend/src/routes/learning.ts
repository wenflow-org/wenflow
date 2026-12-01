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

// ---- G5：LLM 计费端点按用户维度限速（额度可经环境变量调整）----
const parseRateLimitEnvValue = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};
const llmGenerateUserLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: parseRateLimitEnvValue(process.env.LLM_GENERATE_MAX_PER_HOUR, 20),
  message: { success: false, error: { message: '生成请求过于频繁，请稍后再试' } },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.userId || ipKeyGenerator(req.ip, 56),
});

// G7：deadline 需为 ISO 日期格式（日期或带时间的完整 ISO 8601）
const ISO_DEADLINE_REGEX = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** 在 LLM 触发链路前注入业务上下文（pathId 归组，执行日志/瀑布可追溯） */
const withPathContext = (req: express.Request, pathId?: string | null, conversationId?: string | null) => {
  setRequestContext({
    ...getRequestContext(),
    userId: req.user?.userId || undefined,
    pathId: pathId || undefined,
    conversationId: conversationId || undefined,
    sourceEntry: 'platform',
  });
};

const sendPathMutationConflict = (res: express.Response, error: unknown) => {
  if (!isPathMutationConflictError(error)) return false;

  const conflict = error as { message: string; code: string; details?: unknown };
  res.status(409).json({
    success: false,
    error: {
      message: conflict.message,
      code: conflict.code,
      status: 409,
      ...(conflict.details ? { details: conflict.details } : {})
    }
  });
  return true;
};

/** goal 层闸门的两种拒绝（#217/#222/#227）：均 422（语义错误而非服务端故障），文案原样透出。 */
const sendGoalTriageRejection = (res: express.Response, error: any): boolean => {
  if (error?.code !== 'GOAL_TRIAGE_REQUIRED' && error?.code !== 'GOAL_NOT_JUDGEABLE') return false;
  res.status(422).json({
    success: false,
    error: {
      message: error.message,
      code: error.code,
      ...(error.triage ? { responseTriage: error.triage } : {})
    }
  });
  return true;
};

const stripPathGenerationInternals = (path: any) => {
  if (!path || typeof path !== 'object') return path;
  const {
    aiPromptTemplate: _aiPromptTemplate,
    processDetail: _processDetail,
    activeGenerationRun: _activeGenerationRun,
    activeGenerationRunId: _activeGenerationRunId,
    generationRun: _generationRun,
    ...safePath
  } = path;
  if (safePath.generationStatus && typeof safePath.generationStatus === 'object') {
    const { core, stageDesign, updatedAt } = safePath.generationStatus;
    safePath.generationStatus = { core, stageDesign, updatedAt };
  }
  // 保留 generationRun 的轻量子集（含阶段进度/重试信息），供前端 normalizeGenerationLifecycle 首帧准确推断；
  // 剔除 lease/heartbeat 等运行态内部字段
  // 注：generationRun 已被解构为 _generationRun（safePath 上不存在该键），此处基于 _generationRun 重建；
  // 仅当存在任一轻量子集字段时才输出该键（避免对无进度信息的历史路径产生空对象）
  if (_generationRun && typeof _generationRun === 'object') {
    const {
      runId, phase, status, progress, completedItems, totalItems,
      error, errorCode, retryType, retryAllowed,
    } = _generationRun;
    const subset: Record<string, unknown> = {
      runId, phase, status, progress, completedItems, totalItems,
      error, errorCode, retryType, retryAllowed,
    };
    const filtered = Object.fromEntries(
      Object.entries(subset).filter(([, v]) => v !== undefined)
    );
    if (Object.keys(filtered).length > 0) {
      safePath.generationRun = filtered;
    }
  }
  return safePath;
};

// 所有学习路由都需要认证
router.use(authMiddleware);

// 学习路径列表会被前端轮询，单独放宽限流额度。
router.get('/paths', learningPathsPollingLimiter, async (req, res, next) => {
  try {
    const userId = req.user.userId;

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
    const paths = await learningService.getUserLearningPathOverview(req.user.userId);
    res.json({ success: true, data: paths });
  } catch (error) {
    next(error);
  }
});

// 创建学习目标schema
const createGoalSchema = z.object({
  description: z.string().min(1, '学习目标不能为空').max(4096, '学习目标不能超过 4096 字符'),
  subject: z.string().max(200).optional()
});

// 生成学习路径schema
const generatePathSchema = z.object({
  description: z.string().min(1, '学习目标不能为空').max(4096, '学习目标不能超过 4096 字符'),
  subject: z.string().max(200).optional(),
  deadline: z.string().regex(ISO_DEADLINE_REGEX, 'deadline 必须是 ISO 日期格式').optional(),
  deadlineText: z.string().max(500).optional(),
  /**
   * goal 层判定凭证（#217 / #222）：**只接受服务端已落库的结论**——提交目标会话 id，
   * 由服务端读 `goal_conversations.collectedData` 里的 understanding / responseTriage。
   * 请求体不再接受 `understanding`（客户端自断言不能作为放行依据）；
   * 会话不存在/不属于该用户/没有判定结论 → 422 `GOAL_TRIAGE_REQUIRED`。
   */
  sourceConversationId: z.string().max(200).optional(),
  userProfile: z.object({
    skillLevel: z.string().optional(),
    currentSkillLevel: z.string().optional(),
    timePerDay: z.string().optional(),
    totalWeeks: z.number().optional(),
    learningGoal: z.string().max(4096).optional(),
    deadline: z.string().optional(),
    deadlineText: z.string().optional(),
    problemContext: z.any().optional(),
    priorKnowledge: z.array(z.any()).optional(),
    daysPerWeek: z.number().min(1).max(7).optional(),
    confirmedProposal: z.record(z.any()).optional(),
    conversationHistory: z.array(z.object({ role: z.string(), content: z.string() })).optional()
  }).optional()
});

// 创建学习路径schema
const createPathSchema = z.object({
  name: z.string().min(1, '路径名称不能为空'),
  title: z.string().optional(),
  description: z.string().optional(),
  deadline: z.string().optional(),
  deadlineText: z.string().optional(),
  estimatedHours: z.number().min(1).max(1000).optional()
});

// 完成任务schema
const completeTaskSchema = z.object({
  actualMinutes: z.number().optional(),
  subjectiveDifficulty: z.number().min(1).max(10).optional(),
  notes: z.string().optional(),
  // VL blackbox 通道：任务完成后补记课堂 finalization 台账（P1-3）。
  teachingSessionId: z.string().min(1).optional(),
  teachingRevision: z.number().int().nonnegative().optional(),
});

const replanPathSchema = z.object({
  triggerSource: z.enum(['goal-conversation', 'profile-learner-model-agent', 'ai-teaching', 'admin', 'system', 'api']).optional(),
  reason: z.string().optional(),
  // compress（2026-10-15 双向化）：把目标阶段压到更少任务；overwrite = 等量/按建议重排
  mode: z.enum(['new_version', 'overwrite', 'compress']).optional(),
  stageNumber: z.number().int().positive().optional(),
  fromStageNumber: z.number().int().positive().optional(),
  evidence: z.record(z.any()).optional(),
  requireConfirmation: z.boolean().optional(),
  previewOnly: z.boolean().optional(),
  clearedSessionIds: z.array(z.string()).optional()
});

// #64 P-39：手动结构编辑（插任务 / 延长 / 缩短 / 删除未开始任务）。
// 顺序权威 = subtasks.order（同阶段内 0..n-1），执行器在事务内重排。
const structuralEditSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('insert_task'),
    milestoneId: z.string().min(1),
    afterTaskId: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(120),
    description: z.string().max(2000).optional(),
    taskType: z.string().max(40).optional(),
    estimatedMinutes: z.number().int().min(5).max(600).optional(),
    cognitiveLoad: z.enum(['low', 'medium', 'high']).optional(),
    learningObjectives: z.array(z.string().max(200)).max(12).optional()
  }),
  z.object({
    op: z.literal('extend_task'),
    taskId: z.string().min(1),
    deltaMinutes: z.number().int().min(1).max(600)
  }),
  z.object({
    op: z.literal('shrink_task'),
    taskId: z.string().min(1),
    deltaMinutes: z.number().int().min(1).max(600)
  }),
  z.object({
    op: z.literal('delete_task'),
    taskId: z.string().min(1)
  })
]);

// 创建学习目标
router.post('/goals', async (req, res, next) => {
  try {
    const userId = req.user.userId;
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
    const userId = req.user.userId;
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
    const userId = req.user.userId;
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
    const userId = req.user.userId;
    const schedule = await learningService.getTodaySchedule(userId);
    res.json({ success: true, data: schedule });
  } catch (error: any) {
    next(error);
  }
});

// 今日台账写入
router.post('/schedule/plan', async (req, res, next) => {
  try {
    const userId = req.user.userId;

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
    const userId = req.user.userId;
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
    const userId = req.user.userId;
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
 * **self-scoped**：只读 `req.user.userId` 的数据，不接 userId 参数（防越权）；
 * 传 `pathId` 时节点与边都收敛到该路径（并校验路径归属）。
 */
router.get('/concept-graph', async (req, res, next) => {
  try {
    const userId = req.user.userId;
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
    const userId = req.user.userId;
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
    await requestPathKcRetry(req.params.pathId, req.user.userId);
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
    const data = await learningService.getPathGenerationLifecycle(req.params.pathId, req.user.userId);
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
router.patch('/paths/:pathId/retry', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { pathId } = req.params;

    // 获取原路径信息
    const path = await findLearningPathById(pathId);

    if (!path) {
      return res.status(404).json({
        success: false,
        error: { message: '学习路径不存在' }
      });
    }

    if (path.userId !== userId) {
      return res.status(403).json({
        success: false,
        error: { message: '无权访问此学习路径' }
      });
    }

    const retry = await learningService.getPathGenerationRetry(pathId, userId);
    if (!retry.allowed || !retry.retryType) {
      return res.status(400).json({
        success: false,
        error: { message: retry.reason === 'completed' ? '路径已经生成完成，无需重试' : '当前生成任务未失败或未过期，不能重试' }
      });
    }

    if (retry.retryType === 'stageDesign') {
      const result = await learningService.retryPathEnrichment(pathId, userId);
      return res.json({
        success: true,
        data: result,
        message: '正在继续生成阶段任务'
      });
    }

    // 本次要下发的重建请求（只读查询，先建好再预检：预检判的就是它实际携带的凭证）
    const storedGoalRequest = buildStoredGoalPathRequest(path)
      || await buildGoalPathRequestFromConversation(path);

    // #227 闸门预检（必须在认领 run 之前）：既有路径的豁免前提是「本次请求携带的 goal 凭证」
    // 或「路径自身携带服务端 goal 判定」；空壳路径（POST /paths 任意文本）在这里 422、
    // 不认领 run、不落库。凭证取「本次真正下发的那一个」（请求体优先，回落模板存储）。
    const retrySourceConversationId = typeof req.body?.sourceConversationId === 'string' && req.body.sourceConversationId.trim()
      ? req.body.sourceConversationId.trim()
      : (extractStoredSourceConversationId(path.aiPromptTemplate) || null);
    const existingPathEvidence = await assertExistingPathGoalTriageAllowed(path, retrySourceConversationId);

    const runId = await learningService.claimPathCoreGeneration(
      pathId,
      retry.expectedActiveGenerationRunId
    );

    // 与预检用同一个凭证 id 下发，保证「预检放行 = coordinator 闸门放行」（否则会出现
    // 「200 已返回、后台却被闸门拦下」的静默失败）。
    const dispatchedConversationId = retrySourceConversationId || storedGoalRequest?.sourceConversationId;

    if (storedGoalRequest) {
      pathOrchestrator.runGoalAsync({
        ...storedGoalRequest,
        sourceConversationId: dispatchedConversationId,
        generationRunId: runId
      }, {
        onError: async (error) => {
          logger.error(`重试生成路径失败：${pathId}`, error);
          await learningService.markActiveGenerationFailed(pathId, error, runId);
        }
      });
    } else {
      // 兜底：非 Goal 来源或旧数据缺少正式入口时，退回裸 Path 输入重试。
      pathOrchestrator.runAsync({
        userId,
        description: path.description,
        subject: path.subject,
        deadline: path.deadline || undefined,
        deadlineText: path.deadlineText || undefined,
        sourceConversationId: dispatchedConversationId,
        goalTriage: existingPathEvidence,
        existingPathId: pathId,
        generationRunId: runId,
        userProfile: {}
      }, {
        onError: async (error) => {
          logger.error(`重试生成路径失败：${pathId}`, error);
          await learningService.markActiveGenerationFailed(pathId, error, runId);
        }
      });
    }

    res.json({
      success: true,
      data: { retryType: 'core', runId },
      message: '正在重新生成学习路径'
    });
  } catch (error: any) {
    if (sendPathMutationConflict(res, error)) return;
    if (sendGoalTriageRejection(res, error)) return;
    // #238：retryPathEnrichment 抛出的「主结构尚未完成 / 阶段任务仍在生成中 / 已准备完成」
    // 都是「当前状态不能重试」，与 /retry-stage-design（:1249-1259）同一语义、同一句话。
    // 此前这里只映射 409/422，其余落到 next(error) → http-app 的 500 INTERNAL_ERROR。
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
    next(error);
  }
});

// 重新生成已有学习路径（主动触发，覆盖当前路径）
// 支持用户侧"补充说明"（adjustments）：
//   - 无学习进度（全 todo）→ 整路径重建（replace-path），补充说明注入 goal 请求供 LLM 重新规划
//   - 有已完成任务（completed，无 in_progress）→ 收敛为重设计当前活动阶段（replan-stage），
//     补充说明作为 reason 传给 path-task-design，已完成任务保留冻结
//   - 有 in_progress 任务或未结束课堂 → 409 拦截，提示先结束课堂
router.post('/paths/:pathId/regenerate', llmGenerateUserLimiter, async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { pathId } = req.params;
    withPathContext(req, pathId, String(req.body?.sourceConversationId || ''));

    const adjustments = typeof req.body?.adjustments === 'string' && req.body.adjustments.trim()
      ? req.body.adjustments.trim()
      : null;

    const path = await findLearningPathWithMilestones(pathId);

    if (!path) {
      return res.status(404).json({
        success: false,
        error: { message: '学习路径不存在' }
      });
    }

    if (path.userId !== userId) {
      return res.status(403).json({
        success: false,
        error: { message: '无权访问此学习路径' }
      });
    }

    const tasks = (path.milestones || []).flatMap((milestone: any) => milestone.subtasks || []);
    const hasInProgress = tasks.some((task: any) => task.status === 'in_progress');
    const hasCompleted = tasks.some((task: any) => task.status === 'completed');
    const isRebuildAll = req.body?.mode === 'rebuild-all';

    // 显式整条重建（用户选「学得不好想重来」）：即使有已完成任务也走 replace-path 整建。
    // 已完成任务的历史课堂/记录仍保留在库中（孤儿化），新路径从头规划；
    // 进行中任务与未结束课堂依旧拦截（需先结束/放弃当前任务）。
    if (isRebuildAll) {
      // 前置校验：有进行中任务 → 409，并尽可能附带挡路课堂清单供前端一键收尾后重试 rebuild-all
      if (hasInProgress) {
        const blockingSessions = await openSessionClearanceService.listBlocking({ pathId, userId });
        return sendPathMutationConflict(res, Object.assign(
          new Error('当前任务尚未结束，请先完成、暂停或放弃当前任务后再整条重建'),
          {
            status: 409,
            code: 'PATH_MUTATION_HAS_IN_PROGRESS',
            ...(blockingSessions.length > 0 ? { details: { sessions: blockingSessions } } : {})
          }
        ));
      }
      // 重建必须回灌 goal 结构化画像：只带 description 时规划器仅看得到污染单行
      // （surfaceGoal=原文拼接、conversationHistory=0、confirmedProposal 丢失），
      // 实测产出纯认知脚手架、零学科内容（半年英语/社交路径两案，2026-09-26）。
      // 画像优先级：goal 会话 collectedData（干净完整）> 模板存储 goalFinalPayload（可能被历次重建污染）。
      // 都取不到时回落裸 description（旧行为），并保留（整条重建）标记供日志/人工复核。
      // fail-open：画像回灌失败（会话查不到/脏数据）不阻断重建，回落存储画像或旧行为
      let rebuiltGoalRequest: Awaited<ReturnType<typeof buildGoalPathRequestFromConversation>> | ReturnType<typeof buildStoredGoalPathRequest> | null = null;
      try {
        rebuiltGoalRequest = await buildGoalPathRequestFromConversation(path);
      } catch (profileError) {
        logger.warn(`整条重建回灌 goal 画像失败（回落存储画像）:${pathId}`, profileError);
      }
      rebuiltGoalRequest = rebuiltGoalRequest || buildStoredGoalPathRequest(path, adjustments);

      // #227 闸门预检（必须在认领 run 之前）：整条重建此前只因「带 existingPathId」就整条
      // 跳过唯一守卫，而 POST /paths 能用任意文本建出无 goal 产物的空壳路径——
      // 于是「建空壳 → rebuild-all」两步就能拿到 4 里程碑/20 任务的完整可学路径。
      // 现在豁免前提是「这条路径自身携带服务端 goal 判定」，或本次调用补服务端凭证（#222）。
      const rebuildSourceConversationId = typeof req.body?.sourceConversationId === 'string' && req.body.sourceConversationId.trim()
        ? req.body.sourceConversationId.trim()
        : (extractStoredSourceConversationId(path.aiPromptTemplate) || null);
      const existingPathEvidence = await assertExistingPathGoalTriageAllowed(path, rebuildSourceConversationId);

      const runId = await learningService.claimPathCoreGeneration(pathId, path.activeGenerationRunId, { allowCompleted: true });

      // 与预检用同一个凭证 id 下发，保证「预检放行 = coordinator 闸门放行」。
      const dispatchedConversationId = rebuildSourceConversationId || rebuiltGoalRequest?.sourceConversationId;

      if (rebuiltGoalRequest) {
        pathOrchestrator.runRebuildFromGoalAsync({
          ...rebuiltGoalRequest,
          sourceConversationId: dispatchedConversationId,
          adjustments: adjustments || undefined,
          existingPathId: pathId,
          generationRunId: runId,
          replan: {
            mode: 'overwrite',
            forceReplace: true,
            triggerSource: 'api',
            sourcePathId: pathId,
            reason: adjustments || '用户选择整条重建'
          }
        }, {
          onError: async (error) => {
            logger.error(`整条重建学习路径失败：${pathId}`, error);
            await learningService.markActiveGenerationFailed(pathId, error, runId);
          }
        });
      } else {
        // 基底用原始用户目标（goalFinalPayload.rawGoal / 会话 description），
        // 避免用已被历次重建污染的 path.description 造成「（整条重建）（整条重建）…」嵌套累积
        const parsedPromptTemplate = parsePromptTemplate(path.aiPromptTemplate);
        const rawGoal = typeof parsedPromptTemplate?.goalFinalPayload?.rawGoal === 'string'
          && parsedPromptTemplate.goalFinalPayload.rawGoal.trim()
          ? parsedPromptTemplate.goalFinalPayload.rawGoal.trim()
          : null;
        const baseGoal = rawGoal || path.description || path.title || path.name || '个性化学习路径';
        pathOrchestrator.runAsync({
          userId,
          description: adjustments
            ? `（整条重建）${baseGoal}。用户补充说明：${adjustments}`
            : `（整条重建）${baseGoal}`,
          subject: path.subject || undefined,
          deadline: path.deadline || undefined,
          deadlineText: path.deadlineText || undefined,
          sourceConversationId: dispatchedConversationId,
          goalTriage: existingPathEvidence,
          existingPathId: pathId,
          generationRunId: runId,
          userProfile: {
            replan: {
              mode: 'overwrite',
              forceReplace: true,
              triggerSource: 'api',
              sourcePathId: pathId,
              reason: adjustments || '用户选择整条重建'
            }
          }
        }, {
          onError: async (error) => {
            logger.error(`整条重建学习路径失败：${pathId}`, error);
            await learningService.markActiveGenerationFailed(pathId, error, runId);
          }
        });
      }

      return res.json({
        success: true,
        data: { runId, adjustments, mode: 'rebuild-all' },
        message: adjustments
          ? '正在按你的说明整条重建学习路径'
          : '正在整条重建学习路径'
      });
    }

    // 有进行中任务或已完成任务（有学习进度）→ 走 replan-stage 语义（保留已完成，重设计当前活动阶段）
    if (hasInProgress || hasCompleted) {
      const fromStageNumber = Number.isInteger(req.body?.fromStageNumber) ? req.body.fromStageNumber : undefined;
      const clearedSessionIds = Array.isArray(req.body?.clearedSessionIds) && req.body.clearedSessionIds.length > 0
        ? req.body.clearedSessionIds.filter((x: unknown) => typeof x === 'string')
        : undefined;
      // 复用 requestPathReplan 的 overwrite 分支：补充说明作为 reason，重设计当前活动阶段
      // （显式传 fromStageNumber 时转为后续阶段多阶段重排）
      const result = await learningService.requestPathReplan({
        pathId,
        userId,
        triggerSource: 'api',
        mode: 'overwrite',
        reason: adjustments || '用户主动调整路径',
        requireConfirmation: false,
        ...(fromStageNumber ? { fromStageNumber } : {}),
        evidence: {
          adjustments,
          source: 'path-regenerate',
          ...(clearedSessionIds ? { clearedSessionIds } : {})
        }
      });
      return res.json({
        success: true,
        data: result,
        message: fromStageNumber
          ? '已按你的说明从该阶段起调整剩余部分'
          : (adjustments
            ? '已按你的补充说明调整后续阶段'
            : '已调整后续阶段')
      });
    }

    // 无学习进度 → 整路径重建（现有 replace-path 语义），补充说明注入 goal 请求
    const storedGoalRequest = buildStoredGoalPathRequest(path, adjustments)
      || await buildGoalPathRequestFromConversation(path);

    // #227 闸门预检（必须在认领 run 之前）：同 rebuild-all，豁免前提是「本次请求携带的
    // goal 凭证」或「路径自身携带服务端 goal 判定」；空壳路径在这里 422、零落库。
    const regenerateSourceConversationId = typeof req.body?.sourceConversationId === 'string' && req.body.sourceConversationId.trim()
      ? req.body.sourceConversationId.trim()
      : (extractStoredSourceConversationId(path.aiPromptTemplate) || null);
    const existingPathEvidence = await assertExistingPathGoalTriageAllowed(path, regenerateSourceConversationId);

    const runId = await learningService.claimPathCoreGeneration(pathId, path.activeGenerationRunId);

    // 与预检用同一个凭证 id 下发，保证「预检放行 = coordinator 闸门放行」。
    const dispatchedConversationId = regenerateSourceConversationId || storedGoalRequest?.sourceConversationId;

    if (storedGoalRequest) {
      pathOrchestrator.runGoalAsync({
        ...storedGoalRequest,
        sourceConversationId: dispatchedConversationId,
        generationRunId: runId
      }, {
        onError: async (error) => {
          logger.error(`重新生成学习路径失败：${pathId}`, error);
          await learningService.markActiveGenerationFailed(pathId, error, runId);
        }
      });
    } else {
      pathOrchestrator.runAsync({
        userId,
        description: path.description || path.title || path.name || '个性化学习路径',
        subject: path.subject || undefined,
        deadline: path.deadline || undefined,
        deadlineText: path.deadlineText || undefined,
        sourceConversationId: dispatchedConversationId,
        goalTriage: existingPathEvidence,
        existingPathId: pathId,
        generationRunId: runId,
        userProfile: {
          ...(adjustments ? { replan: { mode: 'regenerate-user', reason: adjustments, sourcePathId: pathId } } : {})
        }
      }, {
        onError: async (error) => {
          logger.error(`重新生成学习路径失败：${pathId}`, error);
          await learningService.markActiveGenerationFailed(pathId, error, runId);
        }
      });
    }

    res.json({
      success: true,
      data: { runId, adjustments },
      message: adjustments
        ? '正在按你的补充说明重新生成学习路径'
        : '正在重新生成学习路径'
    });
  } catch (error: any) {
    if (sendPathMutationConflict(res, error)) return;
    if (sendGoalTriageRejection(res, error)) return;
    next(error);
  }
});

// 预留：基于已学内容重调路径（当前仅返回占位结果）
router.post('/paths/:pathId/replan', llmGenerateUserLimiter, async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { pathId } = req.params;
    const payload = replanPathSchema.parse(req.body || {});
    withPathContext(req, pathId);

    const result = await learningService.requestPathReplan({
      pathId,
      userId,
      triggerSource: payload.triggerSource,
      reason: payload.reason,
      mode: payload.mode,
      stageNumber: payload.stageNumber,
      fromStageNumber: payload.fromStageNumber,
      evidence: {
        ...(payload.evidence || {}),
        ...(payload.clearedSessionIds?.length ? { clearedSessionIds: payload.clearedSessionIds } : {})
      },
      requireConfirmation: payload.requireConfirmation,
      previewOnly: payload.previewOnly
    });

    res.json({
      success: true,
      data: req.user?.projection?.grantSource === 'synthetic'
        ? {
            status: result?.status || null,
            enabled: result?.enabled === true,
            pathId,
            schemaVersion: 'synthetic-user-v1'
          }
        : result
    });
  } catch (error: any) {
    if (error.name === 'ZodError') {
      return res.status(400).json({
        success: false,
        error: { message: '数据验证失败', details: error.errors }
      });
    }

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

    if (sendPathMutationConflict(res, error)) return;

    next(error);
  }
});

// #64 P-39：手动结构编辑执行器（插 / 延 / 缩 / 删）。只允许进行中的路径与未完成任务；
// 有开放课堂时按 PATH_MUTATION_HAS_OPEN_SESSION 返回，前端走既有「一键清场 → 重试」闭环。
router.post('/paths/:pathId/structural-edit', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { pathId } = req.params;
    if (req.user?.projection?.active) {
      return res.status(403).json({
        success: false,
        error: { message: 'Projection 身份不能修改学习路径', code: 'PATH_STRUCTURAL_EDIT_FORBIDDEN' }
      });
    }
    const payload = structuralEditSchema.parse(req.body || {});
    withPathContext(req, pathId);
    const result = await applyPathStructuralEdit({ ...payload, pathId, userId } as PathStructuralEditInput);
    res.json({ success: true, data: result });
  } catch (error: any) {
    if (error.name === 'ZodError') {
      return res.status(400).json({
        success: false,
        error: { message: '数据验证失败', details: error.errors }
      });
    }
    if (sendPathMutationConflict(res, error)) return;
    next(error);
  }
});

// 一键清场：把路径调整范围内未结束的 AI 课堂按放弃（learner-abandoned）收尾
// body: { fromStageNumber?, stageNumber?, sessionIds? }
// 返回 cleared/failed/remaining，前端可据此提示并自动重试调整请求
router.post('/paths/:pathId/abandon-open-sessions', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { pathId } = req.params;
    const fromStageNumber = Number.isInteger(req.body?.fromStageNumber) ? req.body.fromStageNumber : undefined;
    const stageNumber = Number.isInteger(req.body?.stageNumber) ? req.body.stageNumber : undefined;
    const sessionIds = Array.isArray(req.body?.sessionIds) && req.body.sessionIds.length > 0
      ? req.body.sessionIds.filter((x: unknown) => typeof x === 'string')
      : undefined;

    const path = await findLearningPathOwner(pathId);
    if (!path) {
      return res.status(404).json({ success: false, error: { message: '学习路径不存在' } });
    }
    if (path.userId !== userId) {
      return res.status(403).json({ success: false, error: { message: '无权访问此学习路径' } });
    }

    // 解析调整范围对应的任务集（与 replan 的 fromStage/stage 语义对齐）
    const milestones = await listMilestonesWithTaskIds(pathId);
    const firstOpen = milestones.find((m: any) => m.status !== 'completed');
    let scopeTaskIds: string[] = [];
    let scopeMilestoneIds: string[] = [];
    if (fromStageNumber) {
      const from = milestones.find((m: any) => m.stageNumber === fromStageNumber);
      if (from) {
        const scoped = milestones.filter((m: any) => m.stageNumber >= from.stageNumber && m.status !== 'completed');
        scopeMilestoneIds = scoped.map((m: any) => m.id);
        scopeTaskIds = scoped.flatMap((m: any) => (m.subtasks || []).map((t: any) => t.id));
      }
    } else if (stageNumber) {
      const scoped = milestones.filter((m: any) => m.stageNumber === stageNumber);
      scopeMilestoneIds = scoped.map((m: any) => m.id);
      scopeTaskIds = scoped.flatMap((m: any) => (m.subtasks || []).map((t: any) => t.id));
    } else if (firstOpen) {
      const scoped = milestones.filter((m: any) => m.stageNumber >= firstOpen.stageNumber && m.status !== 'completed');
      scopeMilestoneIds = scoped.map((m: any) => m.id);
      scopeTaskIds = scoped.flatMap((m: any) => (m.subtasks || []).map((t: any) => t.id));
    }

    // sessionIds 模式：只收尾指定的几个课堂（前端「结束这一课」），不放大到整条路径。
    // 2026-10-15 修复：此前收了该参数却从不传入，且存在时把 stage 范围清空 → 实际放弃全路径课堂。
    const result = await openSessionClearanceService.abandonBlocking(
      sessionIds && sessionIds.length > 0
        ? { pathId, userId, sessionIds }
        : {
            pathId,
            userId,
            taskIds: scopeTaskIds.length > 0 ? scopeTaskIds : undefined,
            milestoneIds: scopeMilestoneIds.length > 0 ? scopeMilestoneIds : undefined
          }
    );

    res.json({
      success: true,
      data: {
        cleared: result.cleared,
        failed: result.failed,
        remaining: result.remaining,
        resetTaskIds: result.resetTaskIds,
        allCleared: result.remaining.length === 0,
      },
      message: result.cleared.length > 0
        ? `已按放弃结束 ${result.cleared.length} 个未完成课堂`
        : '没有需要结束的课堂'
    });
  } catch (error: any) {
    logger.error('放弃课堂失败:', error);
    next(error);
  }
});

// 重排快照列表（R8 选项 B：快照 + 一键回退）——「调整前的安排已留存，可随时回退」
router.get('/paths/:pathId/replan-snapshots', async (req, res, next) => {
  try {
    const data = await learningService.listPathReplanSnapshots({
      pathId: req.params.pathId,
      userId: req.user.userId,
    });
    res.json({ success: true, data });
  } catch (error: any) {
    if (error?.status === 403) {
      return res.status(403).json({ success: false, error: { message: error.message } });
    }
    if (error?.message === '学习路径不存在') {
      return res.status(404).json({ success: false, error: { message: error.message } });
    }
    next(error);
  }
});

// 回退到某次重排之前
router.post('/paths/:pathId/replan-rollback', async (req, res, next) => {
  try {
    const snapshotId = typeof req.body?.snapshotId === 'string' && req.body.snapshotId.trim()
      ? req.body.snapshotId.trim()
      : null;
    const data = await learningService.rollbackPathReplan({
      pathId: req.params.pathId,
      userId: req.user.userId,
      snapshotId,
    });
    res.json({ success: true, data });
  } catch (error: any) {
    if (isPathMutationConflictError(error)) {
      return res.status(error.status || 409).json({
        success: false,
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    if (error?.message === '学习路径不存在') {
      return res.status(404).json({ success: false, error: { message: error.message } });
    }
    next(error);
  }
});

// 删除学习路径
router.delete('/paths/:pathId', async (req, res, next) => {
  try {
    const userId = req.user.userId;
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
    const userId = req.user.userId;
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
    const userId = req.user.userId;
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

/** #105 观测统一：任务结算通道（learning.types.ts `completionSource` union 的三个入口子集） */
type TaskCompletionSource = 'human-ui' | 'learning-api' | 'vl-blackbox';

/**
 * #105 观测统一：按调用方身份解析任务结算通道（只此一处口径；读侧接入与历史回填不在范围）。
 * - vl-blackbox：blackbox VL 投影通道。synthetic 投影 token 只由黑盒实验会话签发
 *   （`virtual-lab/blackbox-runner.ts:1019-1033`），本路由对 synthetic 会话的能力门为 task:write
 *   （`middleware/synthetic-projection.middleware.ts:16`）。
 * - learning-api：走公开学习 API 的程序化调用方——以 API 凭证（`Authorization: Bearer`）或
 *   显式调用方标记（`X-Caller-Agent`，如 `virtual-lab/platform-user-adapter.ts:81-91`）自报身份。
 *   真人 UI 走 HttpOnly Cookie，注入器只加投影 Token（`frontend/src/utils/http.ts:30-38`、
 *   `frontend/src/utils/api.ts:77-86`），故无这两个标记时回落 human-ui。
 * - human-ui：浏览器会话（含管理员前台投影的 UI 操作）。
 * 注：未采用 `X-Source-Entry`——acp-context 中间件对非管理员会话一律忽略客户端来源头
 * （`middleware/acp-context.middleware.ts:28-38`），普通用户/投影请求恒为 'platform'，不可判别。
 */
const resolveTaskCompletionSource = (req: express.Request): TaskCompletionSource => {
  if (req.user?.projection?.grantSource === 'synthetic') return 'vl-blackbox';

  const authorization = req.headers?.authorization;
  if (typeof authorization === 'string' && /^Bearer\s+\S+/i.test(authorization)) return 'learning-api';

  const callerAgent = req.headers?.['x-caller-agent'];
  if (typeof callerAgent === 'string' && callerAgent.trim()) return 'learning-api';

  return 'human-ui';
};

/**
 * 任务结算的课堂契约门（2026-11-19）：与 `SessionFinalizationService.finalize(complete_task)`
 * **同源同口径**——都走 `evaluateLessonContractGate`。
 *
 * 背景：本端点原先直接 `completeTask`，程序化调用方（learning-api / 脚本 / blackbox）可以在
 * 契约未达成时把任务刷成完成，绕开课堂里的 409 门。完成权威必须只有一个：未达成 → 409。
 *
 * 判定对象：
 * - 请求带 `teachingSessionId`（blackbox 补记通道）→ 用该课堂；
 * - 未带 → 用本任务最近一节**正课**（tutor）；复习/延伸课不是任务完成课，不参与判定。
 * - 无课堂（纯路径任务）或旧会话无持久化契约 → 不阻断（enforced=false）。
 */
async function assertLessonContractMetForTaskCompletion(input: {
  userId: string;
  taskId: string;
  teachingSessionId?: string | null;
}): Promise<void> {
  const session = input.teachingSessionId
    ? await teachingSessionRepository.getById(input.teachingSessionId)
    : await teachingSessionRepository.findLatestTutorSession(input.userId, input.taskId);
  if (!session) return;
  if (session.userId !== input.userId) return;
  if (session.mode === 'review' || session.mode === 'extension') return;
  const gate = evaluateLessonContractGate(session.teachingState as Record<string, any> | null);
  if (!gate.enforced || gate.met) return;
  const error = new Error(
    `本课还有契约目标未达成：${gate.reasons.join('；') || '尚无课堂证据'}。可以继续作答/检查点，或选择「结束学习（不计入完成）」。`
  );
  (error as { code?: string; status?: number }).code = 'LESSON_CONTRACT_NOT_MET';
  (error as { status?: number }).status = 409;
  throw error;
}

// 完成任务
router.post('/tasks/:taskId/complete', async (req, res, next) => {
  try {
    const userId = req.user.userId;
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
    const userId = req.user.userId;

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
