import express from 'express';
import { z } from 'zod';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import {
  findOwnedLearningPathById,
  findLearningPathById,
  findLearningPathWithMilestones,
  findLearningPathOwner,
  listMilestonesWithTaskIds,
  updateOwnedLearningPathPromptTemplate,
} from '../services/learning/learning-routes.repo';
import {
  extractPathExtraMaterialIds,
  extractTopicPackId,
  resolvePromptMaterialPacks,
} from '../services/materials/material-prompt-projection';
import { readMaterial, readRecord } from '../services/materials/material-store';
import { warmMaterialVectorIndex } from '../services/materials/material-semantic.service';
import { getOrGenerateMaterialBrief } from '../services/materials/path-material-brief.service';
import learningService from '../services/learning/learning.service';
import { teachingSessionRepository } from '../services/ai-teaching/TeachingSessionRepository';
import { evaluateLessonContractGate } from '../services/ai-teaching/lesson-contract';
import { authMiddleware } from '../middleware/auth.middleware';
import { learningPathsPollingLimiter } from '../middleware/api-rate-limit.middleware';
import { logger } from '../utils/logger';
import { validateBody } from '../core/validation';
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
  PathReplanRequest,
  PathReplanResponse,
  ReplanSignalDTO,
  ReplanSnapshotSummary,
  ReplanRollbackResult,
  StructuralEditResult,
} from '@wenflow/contracts';

/** 服务层的重排信号是 string 枚举值，契约按前端消费收窄；这里只放宽枚举字段。 */
type ReplanSignalDTOWire = Omit<ReplanSignalDTO, 'priority' | 'recommendation' | 'scope'> & {
  priority?: string;
  recommendation?: string;
  scope?: string;
};
/** 后端还接受 'skill:profile-learner-model' / 'teaching-agent' 两个内部触发源（契约未列）；mode 会回显请求原值，阶段号可为 null。 */
type PathReplanRequestWire = Omit<PathReplanRequest, 'triggerSource' | 'mode' | 'stageNumber' | 'fromStageNumber'> & {
  triggerSource?: string;
  mode?: string;
  stageNumber?: number | null;
  fromStageNumber?: number | null;
};
type PathReplanResponseWire = Omit<PathReplanResponse, 'signal' | 'request'> & {
  signal?: ReplanSignalDTOWire | null;
  request?: PathReplanRequestWire | null;
};

import {
  llmGenerateUserLimiter,
  withPathContext,
  sendPathMutationConflict,
  sendGoalTriageRejection,
  replanPathSchema,
  structuralEditSchema,
} from './learning.helpers';
import { requireUser } from '../middleware/require-user';
import { AppError, BadRequestError, ForbiddenError, NotFoundError, ValidationError, isAppError } from '../core/app-error';
import { asErrorLike } from '../modules/virtual-lab/vlab-types';

/**
 * 路径变更请求体：字段均可选（沿用 handler 内的 typeof / Number.isInteger 归一），
 * 这里只约束「出现时必须是正确类型」，避免任意 body 直接进入生成/清场流程。
 */
const pathRetryBodySchema = z.object({
  sourceConversationId: z.string().max(200).optional(),
}).passthrough().prefault({});

const pathRegenerateBodySchema = z.object({
  sourceConversationId: z.string().max(200).optional(),
  adjustments: z.string().max(4000).optional(),
  mode: z.enum(['rebuild-all']).optional(),
  fromStageNumber: z.number().int().positive().optional(),
  clearedSessionIds: z.array(z.string().max(200)).max(200).optional(),
}).passthrough().prefault({});

const abandonOpenSessionsBodySchema = z.object({
  fromStageNumber: z.number().int().positive().optional(),
  stageNumber: z.number().int().positive().optional(),
  sessionIds: z.array(z.string().max(200)).max(200).optional(),
}).passthrough().prefault({});

const replanRollbackBodySchema = z.object({
  snapshotId: z.string().trim().max(200).optional(),
}).passthrough().prefault({});

const MAX_PATH_EXTRA_MATERIALS = 5;

const attachPathExtraMaterialsBodySchema = z.object({
  materialIds: z.array(z.string().trim().min(1).max(120)).min(1).max(MAX_PATH_EXTRA_MATERIALS),
});

export function registerLearningPathMutationRoutes(router: express.Router): void {
router.patch('/paths/:pathId/retry', validateBody(pathRetryBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;

    // 获取原路径信息
    const path = await findLearningPathById(pathId);

    if (!path) {
      throw new NotFoundError('学习路径不存在');
    }

    if (path.userId !== userId) {
      throw new ForbiddenError('无权访问此学习路径');
    }

    const retry = await learningService.getPathGenerationRetry(pathId, userId);
    if (!retry.allowed || !retry.retryType) {
      throw new BadRequestError(
        retry.reason === 'completed' ? '路径已经生成完成，无需重试' : '当前生成任务未失败或未过期，不能重试'
      );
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
        failureAction: { type: 'markActiveGenerationFailed', pathId, runId },
      });
    } else {
      // 兜底：非 Goal 来源或旧数据缺少正式入口时，退回裸 Path 输入重试。
      pathOrchestrator.runAsync({
        userId,
        description: path.description ?? '',
        subject: path.subject ?? undefined,
        deadline: path.deadline || undefined,
        deadlineText: path.deadlineText || undefined,
        sourceConversationId: dispatchedConversationId,
        goalTriage: existingPathEvidence,
        existingPathId: pathId,
        generationRunId: runId,
        userProfile: {}
      }, {
        failureAction: { type: 'markActiveGenerationFailed', pathId, runId },
      });
    }

    res.json({
      success: true,
      data: { retryType: 'core', runId },
      message: '正在重新生成学习路径'
    });
  } catch (error: unknown) {
    if (sendPathMutationConflict(res, error)) return;
    if (sendGoalTriageRejection(res, error)) return;
    // #238：retryPathEnrichment 抛出的「主结构尚未完成 / 阶段任务仍在生成中 / 已准备完成」
    // 都是「当前状态不能重试」，与 /retry-stage-design（:1249-1259）同一语义、同一句话。
    // 此前这里只映射 409/422，其余落到 next(error) → http-app 的 500 INTERNAL_ERROR。
    const errorMessage = asErrorLike(error).message;
    if (
      errorMessage === '学习路径主结构尚未完成，暂不能继续生成阶段任务'
      || errorMessage === '阶段任务仍在生成中，请稍后查看'
      || errorMessage === '阶段任务已经准备完成，无需重试'
    ) {
      return next(new BadRequestError(errorMessage));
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
router.post('/paths/:pathId/regenerate', llmGenerateUserLimiter, validateBody(pathRegenerateBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;
    withPathContext(req, pathId, String(req.body?.sourceConversationId || ''));

    const adjustments = typeof req.body?.adjustments === 'string' && req.body.adjustments.trim()
      ? req.body.adjustments.trim()
      : null;

    const path = await findLearningPathWithMilestones(pathId);

    if (!path) {
      throw new NotFoundError('学习路径不存在');
    }

    if (path.userId !== userId) {
      throw new ForbiddenError('无权访问此学习路径');
    }

    const tasks = (path.milestones || []).flatMap((milestone) => milestone.subtasks || []);
    const hasInProgress = tasks.some((task) => task.status === 'in_progress');
    const hasCompleted = tasks.some((task) => task.status === 'completed');
    const isRebuildAll = req.body?.mode === 'rebuild-all';

    // 显式整条重建（用户选「学得不好想重来」）：即使有已完成任务也走 replace-path 整建。
    // 已完成任务的历史课堂/记录仍保留在库中（孤儿化），新路径从头规划；
    // 进行中任务与未结束课堂依旧拦截（需先结束/放弃当前任务）。
    if (isRebuildAll) {
      // 前置校验：有进行中任务 → 先看是否真有开放课堂。
      // 2026-12-12 破坏性流程走查：end_only（提前结束不计完成）与超时收尾都会把会话终态化，
      // 但任务停在 in_progress——这是化石标记，不是还在上课。此前只要任务状态是 in_progress
      // 就永久 409，而「完成」被契约门拦住、「暂停/放弃」又没有入口，整条重建成了死路。
      // 现在只在确有挡路课堂时拦截；没有开放课堂则放行，历史课堂仍保留在库中。
      if (hasInProgress) {
        const blockingSessions = await openSessionClearanceService.listBlocking({ pathId, userId });
        if (blockingSessions.length > 0) {
          return sendPathMutationConflict(res, Object.assign(
            new Error('当前任务尚未结束，请先完成、暂停或放弃当前任务后再整条重建'),
            {
              status: 409,
              code: 'PATH_MUTATION_HAS_IN_PROGRESS',
              details: { sessions: blockingSessions }
            }
          ));
        }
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
          failureAction: { type: 'markActiveGenerationFailed', pathId, runId },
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
          failureAction: { type: 'markActiveGenerationFailed', pathId, runId },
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
        failureAction: { type: 'markActiveGenerationFailed', pathId, runId },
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
        } as unknown as Parameters<typeof pathOrchestrator.runAsync>[0]['userProfile']
      }, {
        failureAction: { type: 'markActiveGenerationFailed', pathId, runId },
      });
    }

    res.json({
      success: true,
      data: { runId, adjustments },
      message: adjustments
        ? '正在按你的补充说明重新生成学习路径'
        : '正在重新生成学习路径'
    });
  } catch (error: unknown) {
    if (sendPathMutationConflict(res, error)) return;
    if (sendGoalTriageRejection(res, error)) return;
    next(error);
  }
});

// 预留：基于已学内容重调路径（当前仅返回占位结果）
router.post('/paths/:pathId/replan', llmGenerateUserLimiter, validateBody(replanPathSchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;
    const payload = req.body as z.infer<typeof replanPathSchema>;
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
        : result satisfies PathReplanResponseWire
    });
  } catch (error: unknown) {
    const errorMessage = asErrorLike(error).message;
    if (errorMessage === '学习路径不存在') {
      return next(new NotFoundError(errorMessage));
    }

    if (errorMessage === '无权访问此学习路径') {
      return next(new ForbiddenError(errorMessage));
    }

    if (sendPathMutationConflict(res, error)) return;

    next(error);
  }
});

// #64 P-39：手动结构编辑执行器（插 / 延 / 缩 / 删）。只允许进行中的路径与未完成任务；
// 有开放课堂时按 PATH_MUTATION_HAS_OPEN_SESSION 返回，前端走既有「一键清场 → 重试」闭环。
router.post('/paths/:pathId/structural-edit', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;
    if (req.user?.projection?.active) {
      throw new AppError('Projection 身份不能修改学习路径', {
        status: 403,
        code: 'PATH_STRUCTURAL_EDIT_FORBIDDEN'
      });
    }
    const payload = structuralEditSchema.parse(req.body || {});
    withPathContext(req, pathId);
    const result = await applyPathStructuralEdit({ ...payload, pathId, userId } as PathStructuralEditInput);
    res.json({ success: true, data: result satisfies StructuralEditResult });
  } catch (error: unknown) {
    const zodError = error as { name?: unknown; errors?: unknown } | null;
    if (zodError?.name === 'ZodError') {
      return next(new ValidationError('数据验证失败', zodError.errors));
    }
    if (sendPathMutationConflict(res, error)) return;
    next(error);
  }
});

// 一键清场：把路径调整范围内未结束的 AI 课堂按放弃（learner-abandoned）收尾
// body: { fromStageNumber?, stageNumber?, sessionIds? }
// 返回 cleared/failed/remaining，前端可据此提示并自动重试调整请求
router.post('/paths/:pathId/abandon-open-sessions', validateBody(abandonOpenSessionsBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;
    const fromStageNumber = Number.isInteger(req.body?.fromStageNumber) ? req.body.fromStageNumber : undefined;
    const stageNumber = Number.isInteger(req.body?.stageNumber) ? req.body.stageNumber : undefined;
    const sessionIds = Array.isArray(req.body?.sessionIds) && req.body.sessionIds.length > 0
      ? req.body.sessionIds.filter((x: unknown) => typeof x === 'string')
      : undefined;

    const path = await findLearningPathOwner(pathId);
    if (!path) {
      throw new NotFoundError('学习路径不存在');
    }
    if (path.userId !== userId) {
      throw new ForbiddenError('无权访问此学习路径');
    }

    // 解析调整范围对应的任务集（与 replan 的 fromStage/stage 语义对齐）
    const milestones = await listMilestonesWithTaskIds(pathId);
    const firstOpen = milestones.find((m) => m.status !== 'completed');
    let scopeTaskIds: string[] = [];
    let scopeMilestoneIds: string[] = [];
    if (fromStageNumber) {
      const from = milestones.find((m) => m.stageNumber === fromStageNumber);
      if (from) {
        const scoped = milestones.filter((m) => m.stageNumber >= from.stageNumber && m.status !== 'completed');
        scopeMilestoneIds = scoped.map((m) => m.id);
        scopeTaskIds = scoped.flatMap((m) => (m.subtasks || []).map((t) => t.id));
      }
    } else if (stageNumber) {
      const scoped = milestones.filter((m) => m.stageNumber === stageNumber);
      scopeMilestoneIds = scoped.map((m) => m.id);
      scopeTaskIds = scoped.flatMap((m) => (m.subtasks || []).map((t) => t.id));
    } else if (firstOpen) {
      const scoped = milestones.filter((m) => m.stageNumber >= firstOpen.stageNumber && m.status !== 'completed');
      scopeMilestoneIds = scoped.map((m) => m.id);
      scopeTaskIds = scoped.flatMap((m) => (m.subtasks || []).map((t) => t.id));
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
  } catch (error: unknown) {
    if (isAppError(error)) return next(error);
    logger.error('放弃课堂失败:', error);
    next(error);
  }
});

// 重排快照列表（R8 选项 B：快照 + 一键回退）——「调整前的安排已留存，可随时回退」
router.get('/paths/:pathId/replan-snapshots', async (req, res, next) => {
  try {
    const data = await learningService.listPathReplanSnapshots({
      pathId: req.params.pathId,
      userId: requireUser(req).userId,
    });
    res.json({ success: true, data: data satisfies ReplanSnapshotSummary[] });
  } catch (error: unknown) {
    const errorLike = asErrorLike(error);
    if (errorLike.status === 403) {
      return next(new ForbiddenError(errorLike.message));
    }
    if (errorLike.message === '学习路径不存在') {
      return next(new NotFoundError(errorLike.message));
    }
    next(error);
  }
});

// 回退到某次重排之前
router.post('/paths/:pathId/replan-rollback', validateBody(replanRollbackBodySchema), async (req, res, next) => {
  try {
    const snapshotId = typeof req.body?.snapshotId === 'string' && req.body.snapshotId.trim()
      ? req.body.snapshotId.trim()
      : null;
    const data = await learningService.rollbackPathReplan({
      pathId: req.params.pathId,
      userId: requireUser(req).userId,
      snapshotId,
    });
    res.json({ success: true, data: data satisfies ReplanRollbackResult });
  } catch (error: unknown) {
    if (isPathMutationConflictError(error)) {
      return next(new AppError(error.message, {
        status: error.status || 409,
        code: error.code,
        details: error.details,
      }));
    }
    const errorLike = asErrorLike(error);
    if (errorLike.message === '学习路径不存在') {
      return next(new NotFoundError(errorLike.message));
    }
    next(error);
  }
});

// 查询路径当前关联资料（区分方向包权威资料、C 端初始资料与中途追加资料）
router.get('/paths/:pathId/materials', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;
    const path = await findOwnedLearningPathById(pathId, userId);
    if (!path) throw new NotFoundError('学习路径不存在');

    const parsed = (parsePromptTemplate(path.aiPromptTemplate || null) || {}) as Record<string, unknown>;
    const topicPackId = extractTopicPackId(parsed);
    const extraIds = extractPathExtraMaterialIds(parsed);
    const extraIdSet = new Set(extraIds);
    const sceneFraming = parsed.sceneFraming as { normalizedInput?: unknown } | undefined;
    const packContainer = sceneFraming?.normalizedInput ?? parsed.normalizedInput ?? parsed;
    const initialPacks = resolvePromptMaterialPacks(packContainer);

    const items: Array<{
      materialId: string | null;
      title: string;
      materialRole: 'topic_pack' | 'learner_extra' | 'web_reference';
      addedMidPath: boolean;
      sourceUrl: string | null;
    }> = [];
    const seenIds = new Set<string>();

    // 中途追加的 C 端个人资料置顶展示
    for (const id of extraIds) {
      const record = readRecord(userId, id);
      if (!record || record.origin === 'web' || record.archivedAt) continue;
      seenIds.add(id);
      items.push({
        materialId: record.id,
        title: String(record.name || '').replace(/\.[^.]+$/, '') || record.name,
        materialRole: 'learner_extra',
        addedMidPath: true,
        sourceUrl: `attachment://${encodeURIComponent(record.name)}`,
      });
    }

    for (const raw of initialPacks) {
      const pack = (raw as { pack?: Record<string, unknown> } | null | undefined)?.pack;
      if (!pack || typeof pack !== 'object') continue;
      const id = typeof pack.materialId === 'string' && pack.materialId.trim() ? pack.materialId.trim() : null;
      if (id && seenIds.has(id)) continue;
      if (id) seenIds.add(id);
      const explicitRole = pack.materialRole;
      const origin = typeof pack.origin === 'string' ? pack.origin : '';
      const role: 'topic_pack' | 'learner_extra' | 'web_reference' =
        explicitRole === 'topic_pack' || explicitRole === 'learner_extra' || explicitRole === 'web_reference'
          ? explicitRole
          : origin === 'web'
            ? 'web_reference'
            : (id && readRecord(userId, id) ? 'learner_extra' : topicPackId ? 'topic_pack' : 'learner_extra');
      items.push({
        materialId: id,
        title: typeof pack.title === 'string' ? pack.title : '未命名资料',
        materialRole: role,
        addedMidPath: Boolean(id && extraIdSet.has(id)),
        sourceUrl: typeof pack.sourceUrl === 'string' ? pack.sourceUrl : null,
      });
    }

    res.json({
      success: true,
      data: {
        pathId,
        topicPackId,
        extraMaterialIds: extraIds,
        items,
      },
    });
  } catch (error: unknown) {
    if (isAppError(error)) return next(error);
    next(error);
  }
});

// 渐进式路径中途追加 C 端额外资料：仅影响后续待设计阶段、重排与课堂上下文，不改写已完成阶段
router.post('/paths/:pathId/materials', validateBody(attachPathExtraMaterialsBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId } = req.params;
    const path = await findOwnedLearningPathById(pathId, userId);
    if (!path) throw new NotFoundError('学习路径不存在');

    const incomingIds = Array.from(
      new Set((req.body.materialIds as string[]).map((id) => id.trim()).filter(Boolean))
    );
    const validIds: string[] = [];
    const invalidIds: string[] = [];
    for (const id of incomingIds) {
      const rec = readRecord(userId, id);
      if (rec && rec.origin !== 'web' && !rec.archivedAt) validIds.push(rec.id);
      else invalidIds.push(id);
    }
    if (validIds.length === 0) {
      throw new BadRequestError('未找到可挂载的个人资料（仅支持已上传的文本资料）', { invalidIds });
    }

    const parsed = (parsePromptTemplate(path.aiPromptTemplate || null) || {}) as Record<string, unknown>;
    const existingExtraIds = extractPathExtraMaterialIds(parsed);
    const mergedExtraIds = Array.from(new Set([...validIds, ...existingExtraIds])).slice(0, MAX_PATH_EXTRA_MATERIALS);
    const nextTemplate = {
      ...parsed,
      extraMaterials: {
        materialIds: mergedExtraIds,
        updatedAt: new Date().toISOString(),
      },
    };
    await updateOwnedLearningPathPromptTemplate(pathId, userId, JSON.stringify(nextTemplate));

    // 后台预热新挂资料的向量索引与 Brief（fail-open，加速下一阶段渐进设计与课堂召回）
    for (const id of validIds) {
      const loaded = readMaterial(userId, id);
      if (loaded) {
        warmMaterialVectorIndex(loaded.record, loaded.markdown);
        void getOrGenerateMaterialBrief(loaded.record).catch(() => null);
      }
    }

    res.json({
      success: true,
      data: {
        pathId,
        extraMaterialIds: mergedExtraIds,
        attachedIds: validIds,
        ignoredIds: invalidIds,
      },
      message: '已为当前学习路径补充个人资料，将在后续阶段设计与课堂中生效',
    });
  } catch (error: unknown) {
    if (isAppError(error)) return next(error);
    next(error);
  }
});

// 从路径移除中途追加的 C 端额外资料（不影响已完成阶段的历史记录）
router.delete('/paths/:pathId/materials/:materialId', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { pathId, materialId } = req.params;
    const cleanMaterialId = String(materialId || '').trim();
    if (!cleanMaterialId) throw new BadRequestError('缺少资料 ID');

    const path = await findOwnedLearningPathById(pathId, userId);
    if (!path) throw new NotFoundError('学习路径不存在');

    const parsed = (parsePromptTemplate(path.aiPromptTemplate || null) || {}) as Record<string, unknown>;
    const existingExtraIds = extractPathExtraMaterialIds(parsed);
    const nextExtraIds = existingExtraIds.filter((id) => id !== cleanMaterialId);
    const nextTemplate = {
      ...parsed,
      extraMaterials: {
        materialIds: nextExtraIds,
        updatedAt: new Date().toISOString(),
      },
    };
    await updateOwnedLearningPathPromptTemplate(pathId, userId, JSON.stringify(nextTemplate));

    res.json({
      success: true,
      data: {
        pathId,
        removedMaterialId: cleanMaterialId,
        extraMaterialIds: nextExtraIds,
      },
    });
  } catch (error: unknown) {
    if (isAppError(error)) return next(error);
    next(error);
  }
});

// 删除学习路径
}
