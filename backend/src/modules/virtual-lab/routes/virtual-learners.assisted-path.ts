/**
 * 自动驾驶运行面 · Path 评审与状态（2026-10-24 架构优化批 1：assisted-runtime.ts 再拆分迁出，
 * 处理器逐字未改）。由 assisted-runtime.ts 在同一个 router 实例上按原顺序调用注册。
 */
import type { Router, Request } from 'express';
import { logger } from '../../../utils/logger';
import learningService from '../../../services/learning/learning.service';
import { findSessionById } from '../services/virtual-session.repo';
import { parseLearningProgress, parseStoryContext } from './virtual-learners.projections';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { AppError, NotFoundError, isAppError } from '../../../core/app-error';

export function registerAssistedPathRoutes(router: Router): void {
/**
 * 查询路径生成状态（前端轮询用）
 * GET /api/admin/virtual-learners/:sessionId/path-status
 */
router.get('/sessions/:sessionId/path-status', async (req: Request, res, next) => {
  try {
    const { sessionId } = req.params;

    const session = await findSessionById(sessionId);

    if (!session) {
      throw new NotFoundError('模拟会话不存在');
    }

    if (!session.learningPathId) {
      return res.json({
        success: true,
        data: {
          status: session.currentStage === 'path' ? 'generating' : 'not_started',
          learningPathId: null,
          path: null,
          pathContext: null
        }
      });
    }

    const learningPath = await learningService.getLearningPath(session.learningPathId);

    if (!learningPath) {
      return res.json({
        success: true,
        data: {
          status: 'not_found',
          learningPathId: session.learningPathId,
          path: null,
          pathContext: null
        }
      });
    }

    const storyContext = parseStoryContext(session);
    const learningProgress = parseLearningProgress(session);
    type PathStatusTask = {
      id?: string;
      title?: string | null;
      order?: number | null;
      knowledgeType?: string | null;
      cognitiveLevel?: string | null;
      displayLabel?: string | null;
      coreConcept?: string | null;
      learningObjectives?: unknown;
      linkedConceptName?: string | null;
      [key: string]: unknown;
    };
    type PathStatusMilestone = {
      stageNumber?: number | null;
      title?: string | null;
      subtasks?: PathStatusTask[];
      [key: string]: unknown;
    };
    const milestones = (learningPath.milestones || []) as unknown as PathStatusMilestone[];
    const firstMilestone: PathStatusMilestone | null = milestones[0] || null;
    const firstTask: PathStatusTask | null = firstMilestone?.subtasks?.[0] || null;
    const activeTask = milestones
      .flatMap((milestone, milestoneIndex) => (milestone.subtasks || []).map((task, taskIndex) => ({
        ...task,
        milestone,
        milestoneIndex,
        taskIndex
      })))
      ?.find((task) => task.id === learningProgress.currentTaskId)
      || null;
    const contextTask = activeTask || firstTask;
    const contextMilestone = activeTask?.milestone || firstMilestone;
    const pathContext = {
      storyContext,
      pathTitle: learningPath.title,
      pathSummary: learningPath.summary || learningPath.description || learningPath.aiPromptTemplate || null,
      subject: learningPath.subject || null,
      currentStageNumber: learningProgress.currentMilestone !== undefined && learningProgress.currentMilestone !== null
        ? Number(learningProgress.currentMilestone) + 1
        : (contextMilestone?.stageNumber || 1),
      currentTaskOrder: learningProgress.currentTaskIdx !== undefined && learningProgress.currentTaskIdx !== null
        ? Number(learningProgress.currentTaskIdx) + 1
        : (contextTask?.order || 1),
      taskProfile: contextTask ? {
        knowledgeType: contextTask.knowledgeType || null,
        cognitiveLevel: contextTask.cognitiveLevel || null,
        displayLabel: contextTask.displayLabel || null,
        coreConcept: contextTask.coreConcept || null,
        learningObjectives: Array.isArray(contextTask.learningObjectives)
          ? contextTask.learningObjectives
          : typeof contextTask.learningObjectives === 'string' && contextTask.learningObjectives.trim()
            ? contextTask.learningObjectives.split(/[,，\n]/).map((item: string) => item.trim()).filter(Boolean)
            : [],
        linkedConceptName: contextTask.linkedConceptName || contextTask.coreConcept || null,
      } : null,
      currentMilestoneTitle: contextMilestone?.title || null,
      currentTaskTitle: contextTask?.title || null,
      taskKnowledgeScope: null,
      cognitiveFrame: null,
      teachingStrategyGuidance: null
    };

    // 路径生成重试信号（新发现问题 #2）：让跑数 harness 能把「生成失败」与「还没好」区分开，
    // 失败时立即止损而不是空等 readyTimeoutMs，并在允许时触发有界自愈重试。
    // 与用户侧 PATCH /paths/:pathId/retry 同源（learningService.getPathGenerationRetry）。
    let pathGeneration: {
      pathId: string;
      status: string;
      retryAllowed: boolean;
      retryType: 'core' | 'stageDesign' | null;
      reason: string;
    } | null = null;
    try {
      const retry = await learningService.getPathGenerationRetry(learningPath.id, session.userId);
      pathGeneration = {
        pathId: learningPath.id,
        status: learningPath.status,
        retryAllowed: retry.allowed,
        retryType: retry.retryType,
        reason: retry.reason
      };
    } catch (retryError) {
      logger.warn('[virtual-learners] path-status 读取生成重试状态失败', {
        sessionId,
        learningPathId: learningPath.id,
        error: (retryError as Error).message
      });
    }

    res.json({
      success: true,
      data: {
        status: learningPath.status,
        learningPathId: learningPath.id,
        path: {
          id: learningPath.id,
          title: learningPath.title,
          name: learningPath.name,
          summary: learningPath.summary || null,
          description: learningPath.description,
          subject: learningPath.subject,
          difficulty: learningPath.difficulty,
          estimatedHours: learningPath.estimatedHours,
          totalMilestones: learningPath.totalMilestones,
          completedMilestones: learningPath.completedMilestones,
          status: learningPath.status,
          aiGenerated: learningPath.aiGenerated,
          generationStatus: learningPath.generationStatus || null,
          sceneSummary: learningPath.sceneSummary || null,
          cognitiveDesign: learningPath.cognitiveDesign || null,
          adjustmentPolicy: learningPath.adjustmentPolicy || null,
          adjustmentEvidence: learningPath.adjustmentEvidence || null,
          canStartLearning: learningPath.canStartLearning,
          learningBlockedReason: learningPath.learningBlockedReason || null,
          replanLineage: learningPath.replanLineage || null,
          createdAt: learningPath.createdAt,
          updatedAt: learningPath.updatedAt,
          milestones: learningPath.milestones,
          stages: learningPath.stages || learningPath.milestones,
          totalStages: learningPath.totalStages || learningPath.totalMilestones,
          // 路径体量（goal 层 scope_size 决定）：供前端展示体量徽章 + 里程碑/子任务目标
          planningHints: (learningPath as unknown as { processDetail?: { framing?: { normalizedInput?: { planningHints?: unknown } } } }).processDetail?.framing?.normalizedInput?.planningHints ?? null
        },
        pathGeneration,
        pathContext
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('查询路径状态失败:', error);
    next(new AppError(asErrorLike(error).message || '查询路径状态失败', { status: 500, expose: true }));
  }
});
}
