/**
 * 路径 KC 映射补全（2026-12-01）。
 *
 * 背景：path-kc-mapping 在生成链里是 best-effort，上游超时/空输出会让路径继续以
 * `succeeded` 收尾，图谱只剩很少节点。这里提供一次显式的“重新映射”入口：
 * 读现有任务 → 重跑 path-kc-mapping → 绑 taskId → 落模板并重物化概念图。
 *
 * 与生成链的区别：不重排任务、不改阶段/估时，只补 KC 与图谱；失败仍保留可学习状态，
 * 但把 `_generation.kcMapping` 明确写成 degraded，让 UI 继续显示“图谱不完整”。
 */
import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { recordDegradation } from '../../../skills/degradation-telemetry';
import { conceptGraphService } from '../../learner/concept-graph.service';
import { parsePathPromptTemplate } from '../learning.helpers';
import { resolvePathKcStatus, type PathKcStatus } from '../path-kc-status';
import {
  bindKcLinksToSubtaskIds,
  mapAndPersistKcAnnotation,
  type KcAnnotation,
} from './kc-annotation';

export interface PathKcRetryResult {
  status: PathKcStatus;
  kcCount: number;
  taskLinkCount: number;
}

const inFlight = new Set<string>();

export function isPathKcRetryInFlight(pathId: string): boolean {
  return inFlight.has(pathId);
}

function conflict(message: string, code: string, status: number): Error {
  return Object.assign(new Error(message), { code, status });
}

/** 触发后台补全的入口：路由只负责 HTTP 映射，鉴权/去重/后台重跑都在这里。 */
export async function requestPathKcRetry(pathId: string, userId: string): Promise<void> {
  const path = await prisma.learning_paths.findUnique({
    where: { id: pathId },
    select: { userId: true },
  });
  if (!path) throw conflict('学习路径不存在', 'PATH_NOT_FOUND', 404);
  if (path.userId !== userId) throw conflict('无权访问此学习路径', 'PATH_FORBIDDEN', 403);
  if (inFlight.has(pathId)) throw conflict('知识图谱正在补全，请稍后再试', 'KC_RETRY_BUSY', 409);
  void retryPathKcMapping({ pathId, userId }).catch((error) => {
    logger.warn('[learning] KC 图谱补全失败', {
      pathId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

async function markKcDegraded(pathId: string, template: Record<string, unknown>, reason: string): Promise<void> {
  const nextTemplate = {
    ...template,
    _generation: {
      ...(template?._generation && typeof template._generation === 'object' ? template._generation : {}),
      kcMapping: 'degraded',
      kcMappingError: reason.slice(0, 300),
      kcMappingAt: new Date().toISOString(),
    },
  };
  await prisma.learning_paths.update({
    where: { id: pathId },
    data: { aiPromptTemplate: JSON.stringify(nextTemplate), updatedAt: new Date() },
  });
  recordDegradation({
    source: 'learning/path-generation.kc-mapping-retry',
    faultCategory: /timeout|timed out|超时/i.test(reason) ? 'NETWORK_TIMEOUT' : 'UPSTREAM_EMPTY',
    severity: 'P2_DEGRADED',
    impactedDimensions: ['path.kcAnnotation', 'path.conceptGraph'],
    mitigationApplied: 'path-without-kc-graph',
    rootCauseMessage: reason,
  });
}

/**
 * 同步重跑一条路径的 KC 映射。调用方（路由）负责把它放进后台任务，
 * 避免 HTTP 请求被一次 1–5 分钟的上游调用钉住。
 */
export async function retryPathKcMapping(input: {
  pathId: string;
  userId: string;
}): Promise<PathKcRetryResult> {
  const { pathId, userId } = input;
  if (inFlight.has(pathId)) {
    throw conflict('知识图谱正在补全，请稍后再试', 'KC_RETRY_BUSY', 409);
  }
  inFlight.add(pathId);
  try {
    const path = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      include: {
        milestones: {
          orderBy: { stageNumber: 'asc' },
          include: { subtasks: { orderBy: { order: 'asc' } } },
        },
      },
    });
    if (!path || path.userId !== userId) {
      throw conflict('学习路径不存在', 'PATH_NOT_FOUND', 404);
    }

    const subtasks = path.milestones.flatMap((milestone) => milestone.subtasks.map((task) => ({
      // 现有任务没有生成期的 taskKey；直接用 subtasks.id 作为稳定键，模型回显后即可绑定。
      taskKey: task.id,
      title: task.title,
      type: task.taskType,
      linkedConcept: task.linkedConceptName,
      knowledgeType: task.knowledgeType,
      cognitiveLevel: task.cognitiveLevel,
      description: task.description,
      acceptanceHint: task.acceptanceCriteria,
    })));
    if (subtasks.length === 0) {
      return { status: 'skipped', kcCount: 0, taskLinkCount: 0 };
    }

    const template = parsePathPromptTemplate(path.aiPromptTemplate || null);
    const annotation = await mapAndPersistKcAnnotation({
      pathId,
      userId,
      template,
      milestones: path.milestones.map((milestone) => ({
        stageNumber: milestone.stageNumber,
        title: milestone.title,
        coreConcept: milestone.coreConceptName || milestone.coreConceptId,
        description: milestone.description,
        goal: milestone.goal,
      })),
      subtasks,
      // 先不落库：拿到输出后要按真实 subtaskId 绑定，避免把 taskKey 形态写进模板。
      persist: async () => undefined,
      materialize: async () => ({ prerequisite: 0, partOf: 0, prerequisiteConcept: 0, prerequisiteUser: 0, skipped: 0 }),
    });

    if (!annotation) {
      await markKcDegraded(pathId, template, 'kc-retry-empty-output');
      return { status: 'degraded', kcCount: 0, taskLinkCount: 0 };
    }

    const bound = bindKcLinksToSubtaskIds(
      annotation,
      new Map(subtasks.map((task) => [task.taskKey, task.taskKey]))
    ) as KcAnnotation;
    if ((bound.conceptKcs?.length || 0) === 0 || (bound.taskKcLinks?.length || 0) === 0) {
      await markKcDegraded(pathId, template, 'kc-retry-empty-links');
      return { status: 'degraded', kcCount: bound.conceptKcs?.length || 0, taskLinkCount: bound.taskKcLinks?.length || 0 };
    }
    const nextTemplate = {
      ...template,
      kcAnnotation: bound,
      _generation: {
        ...(template?._generation && typeof template._generation === 'object' ? template._generation : {}),
        kcMapping: 'succeeded',
        kcMappingError: null,
        kcMappingAt: new Date().toISOString(),
      },
    };
    await prisma.learning_paths.update({
      where: { id: pathId },
      data: { aiPromptTemplate: JSON.stringify(nextTemplate), updatedAt: new Date() },
    });

    try {
      await conceptGraphService.materializePathGraph({
        userId,
        pathId,
        kcAnnotation: bound,
        cognitiveCore: template?.cognitiveCore || template?.cognitiveDesign || null,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn('[path-kc-retry] 概念图物化失败，回退为可重试降级态', {
        pathId,
        error: msg,
      });
      await markKcDegraded(pathId, nextTemplate, `kc-retry-materialize-failed:${msg.slice(0, 120)}`);
      return { status: 'degraded', kcCount: bound.conceptKcs?.length || 0, taskLinkCount: bound.taskKcLinks?.length || 0 };
    }

    const view = resolvePathKcStatus(nextTemplate, subtasks.length);
    logger.info('[path-kc-retry] KC 图谱补全完成', {
      pathId,
      kcCount: bound.conceptKcs?.length || 0,
      taskLinkCount: bound.taskKcLinks?.length || 0,
    });
    return {
      status: view.status,
      kcCount: bound.conceptKcs?.length || 0,
      taskLinkCount: bound.taskKcLinks?.length || 0,
    };
  } finally {
    inFlight.delete(pathId);
  }
}
