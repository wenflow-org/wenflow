import express from 'express';
import { z } from 'zod';
import { findLearningPathById } from '../services/learning/learning-routes.repo';
import learningService from '../services/learning/learning.service';
import { AppError, BadRequestError, ForbiddenError, NotFoundError } from '../core/app-error';
import { parseInput } from '../core/validation';
import pathOrchestrator from '../coordinators/path.coordinator';
import { resolveGoalTriageEvidenceForUser } from '../services/learning/goal-triage-evidence';
import { conceptGraphService } from '../services/learner/concept-graph.service';
import {
  listEmergentCandidateGraph,
  type EmergentCandidateGraphItem,
} from '../services/learner/emergent-candidate-graph.service';
import { requestPathKcRetry } from '../services/learning/generation/kc-retry';
import { requireUser } from '../middleware/require-user';
import { logger } from '../utils/logger';
import {
  withPathContext,
  toPathMutationConflictError,
  toGoalTriageRejectionError,
  stripPathGenerationInternals,
  generatePathSchema,
  createPathSchema,
} from './learning.helpers';
import {
  readErrorMessage,
  type GenerationLifecycleDTOWire,
  type LearningPathOverviewItemWire,
  type LearningPath,
  type LearningPathDetail,
} from './learning.wire';

export async function listLearningPathsHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

/* 导航铃铛专用轻量概览：只返回 id/title/status + 生成 lifecycle。
   铃铛在每一页挂载并 12s/60s 轮询，若复用 /paths 会拿到全部阶段任务正文（实测 290KB），
   与页面自己的 getPaths 叠加成同页两次大请求。路由必须在 /paths/:pathId 之前注册。 */
export async function getPathsOverviewHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  try {
    const paths = await learningService.getUserLearningPathOverview(requireUser(req).userId);
    res.json({ success: true, data: paths satisfies LearningPathOverviewItemWire[] });
  } catch (error) {
    next(error);
  }
}

// 创建学习路径
export async function createPathHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

// 生成学习路径
export async function generatePathHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

/**
 * GET /api/learning/concept-graph?pathId=
 * 学习者自己的知识点图（画布用）：节点 = 自己的概念（带掌握度），边 = 前置/属于。
 * **self-scoped**：只读 `requireUser(req).userId` 的数据，不接 userId 参数（防越权）；
 * 传 `pathId` 时节点与边都收敛到该路径（并校验路径归属）。
 */
export async function getConceptGraphHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  try {
    const userId = requireUser(req).userId;
    const pathId = typeof req.query.pathId === 'string' && req.query.pathId.trim() ? req.query.pathId.trim() : null;
    if (pathId) {
      const path = await findLearningPathById(pathId);
      if (!path) throw new NotFoundError('路径不存在');
      if (path.userId !== userId) {
        throw new ForbiddenError('无权访问此路径');
      }
      // 已归档（已下线）路径不再提供图谱读取：学习端路径列表与图谱下拉都已不返回它，
      // 旧链接/书签直达时按「不存在」处理（404 → 页面给出「查看全部图谱」出口），
      // 不把下架路径的旧概念图重新露出来（C 端体验审查 HOME-01/02/03）。
      if (path.status === 'archived') {
        throw new NotFoundError('路径已下线');
      }
    }
    const view = await conceptGraphService.buildGraphView(userId, { pathId });
    // 涌现候选只读 overlay：失败 fail-open 返回空数组并记 warn，绝不破坏主图响应。
    let emergentCandidates: EmergentCandidateGraphItem[] = [];
    try {
      emergentCandidates = await listEmergentCandidateGraph(userId, { pathId, anchorNodes: view.nodes });
      // 聚合视图的候选同样只保留可见（未归档）路径：避免图谱排除归档路径后，候选面板仍混入下架路径线索。
      if (!pathId && view.meta.paths.length > 0) {
        const visiblePathIds = new Set(view.meta.paths.map((item) => item.id));
        emergentCandidates = emergentCandidates.filter((item) => !item.pathId || visiblePathIds.has(item.pathId));
      }
    } catch (error) {
      logger.warn('[learning/concept-graph] 涌现候选 overlay 读取失败，已降级为空列表', {
        userId,
        pathId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    res.json({
      success: true,
      data: {
        ...view,
        emergentCandidates,
        meta: { ...view.meta, emergentCandidateCount: emergentCandidates.length },
      },
    });
  } catch (error) {
    next(error);
  }
}

// 获取学习路径详情
export async function getLearningPathDetailHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

// 补全知识图谱（2026-12-01）：KC 映射失败后路径仍可学，但图/复习不完整。
// 后台重跑，202 立即返回；前端轮询详情里的 kcStatus 观察结果。
export async function retryPathKcHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

// 轮询路径生成状态，仅返回渲染状态所需的轻量数据。
export async function getPathGenerationStatusHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

// 删除学习路径（重试生成失败的路径等 mutation 已由 path-mutations 子路由注册）
export async function deleteLearningPathHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

/**
 * PATCH /api/learning/paths/:pathId —— 用户级重命名 / 置顶 / 归档。
 * 校验：归属（403）、存在性（404）、标题 1-120 字（trim 后）、字段类型/未知字段（400）、
 * 状态边界（409：已归档不可改 / 生成中仅可置顶）。成功返回更新后的最小路径摘要。
 */
const patchLearningPathBodySchema = z.object({
  title: z.string().trim().min(1, '路径标题不能为空').max(120, '路径标题不能超过 120 个字符').optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
}).strict()
  .refine((value) => value.title !== undefined || value.pinned !== undefined || value.archived !== undefined, {
    message: '至少提供一个要修改的字段',
  })
  .refine((value) => value.archived !== true || (value.title === undefined && value.pinned === undefined), {
    message: '归档时不能同时修改标题或置顶状态',
  });

export async function updateLearningPathHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  try {
    const userId = requireUser(req).userId;
    const input = parseInput(patchLearningPathBodySchema, req.body);
    const updated = await learningService.updateLearningPath(req.params.pathId, userId, input);
    const message = updated.status === 'archived'
      ? '学习路径已归档'
      : (input.title !== undefined && input.pinned !== undefined
          ? '学习路径已更新'
          : (input.title !== undefined
              ? '路径标题已更新'
              : (input.pinned === true ? '路径已置顶' : '已取消置顶')));
    res.json({ success: true, data: updated, message });
  } catch (error) {
    // parseInput 的 ValidationError 与服务层 AppError（归属/状态冲突）原样交给全局错误信封；未知错误保持 500。
    next(error);
  }
}

export async function retryStageDesignHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}
