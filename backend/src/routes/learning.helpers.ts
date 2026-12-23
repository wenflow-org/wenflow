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
import { evaluateSessionClosable } from '../services/ai-teaching/teaching-closure';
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
import { AppError, isAppError } from '../core/app-error';
import type { LearningPath } from '@wenflow/contracts';


// ---- G5：LLM 计费端点按用户维度限速（额度可经环境变量调整）----
export const parseRateLimitEnvValue = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};
export const llmGenerateUserLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: parseRateLimitEnvValue(process.env.LLM_GENERATE_MAX_PER_HOUR, 20),
  message: { success: false, error: { message: '生成请求过于频繁，请稍后再试' } },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.userId || ipKeyGenerator(req.ip ?? '', 56),
});

// G7：deadline 需为 ISO 日期格式（日期或带时间的完整 ISO 8601）
export const ISO_DEADLINE_REGEX = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** 在 LLM 触发链路前注入业务上下文（pathId 归组，执行日志/瀑布可追溯） */
export const withPathContext = (req: express.Request, pathId?: string | null, conversationId?: string | null) => {
  setRequestContext({
    ...getRequestContext(),
    userId: req.user?.userId || undefined,
    pathId: pathId || undefined,
    conversationId: conversationId || undefined,
    sourceEntry: 'platform',
  });
};

export const toPathMutationConflictError = (error: unknown): AppError | null => {
  if (isAppError(error)) {
    return error.status === 409 && error.code.startsWith('PATH_') ? error : null;
  }
  if (!isPathMutationConflictError(error)) return null;

  const conflict = error as { message: string; code: string; details?: unknown };
  return new AppError(conflict.message, {
    status: 409,
    code: conflict.code,
    ...(conflict.details ? { details: conflict.details } : {})
  });
};

/** goal 层闸门的两种拒绝（#217/#222/#227）：均 422（语义错误而非服务端故障），文案原样透出。 */
export const toGoalTriageRejectionError = (error: unknown): AppError | null => {
  if (isAppError(error)) {
    return error.code === 'GOAL_TRIAGE_REQUIRED' || error.code === 'GOAL_NOT_JUDGEABLE' ? error : null;
  }
  if (!error || typeof error !== 'object') return null;
  const rejection = error as { code?: unknown; message?: string; triage?: unknown };
  if (rejection.code !== 'GOAL_TRIAGE_REQUIRED' && rejection.code !== 'GOAL_NOT_JUDGEABLE') return null;
  return new AppError(rejection.message ?? '请求参数校验失败', {
    status: 422,
    code: rejection.code,
    ...(rejection.triage ? { details: { responseTriage: rejection.triage } } : {})
  });
};

/**
 * 兼容旧调用点：冲突/分诊拒绝统一转成 AppError 交给路由的 next（由全局错误处理器出信封）。
 * 路由注册处负责把本文件抛出的 AppError 转为 next(err)，调用方不再手写错误响应。
 */
export const sendPathMutationConflict = (_res: express.Response, error: unknown): boolean => {
  const appError = toPathMutationConflictError(error);
  if (!appError) return false;
  throw appError;
};

export const sendGoalTriageRejection = (_res: express.Response, error: unknown): boolean => {
  const appError = toGoalTriageRejectionError(error);
  if (!appError) return false;
  throw appError;
};

export const stripPathGenerationInternals = <T>(path: T): LearningPath => {
  if (!path || typeof path !== 'object') return path as LearningPath;
  const {
    aiPromptTemplate: _aiPromptTemplate,
    processDetail: _processDetail,
    activeGenerationRun: _activeGenerationRun,
    activeGenerationRunId: _activeGenerationRunId,
    generationRun: _generationRun,
    ...safePath
  } = path as Record<string, unknown>;
  if (safePath.generationStatus && typeof safePath.generationStatus === 'object') {
    const { core, stageDesign, updatedAt } = safePath.generationStatus as Record<string, unknown>;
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
    } = _generationRun as Record<string, unknown>;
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
  return safePath as unknown as LearningPath;
};

// 所有学习路由都需要认证

export const createGoalSchema = z.object({
  description: z.string().min(1, '学习目标不能为空').max(4096, '学习目标不能超过 4096 字符'),
  subject: z.string().max(200).optional()
});

// 生成学习路径schema
export const generatePathSchema = z.object({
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
    problemContext: z.unknown().optional(),
    priorKnowledge: z.array(z.unknown()).optional(),
    daysPerWeek: z.number().min(1).max(7).optional(),
    confirmedProposal: z.record(z.string(), z.unknown()).optional(),
    conversationHistory: z.array(z.object({ role: z.string(), content: z.string() })).optional()
  }).optional()
});

// 创建学习路径schema
export const createPathSchema = z.object({
  name: z.string().min(1, '路径名称不能为空'),
  title: z.string().optional(),
  description: z.string().optional(),
  deadline: z.string().optional(),
  deadlineText: z.string().optional(),
  estimatedHours: z.number().min(1).max(1000).optional()
});

// 完成任务schema
export const completeTaskSchema = z.object({
  actualMinutes: z.number().optional(),
  subjectiveDifficulty: z.number().min(1).max(10).optional(),
  notes: z.string().optional(),
  // VL blackbox 通道：任务完成后补记课堂 finalization 台账（P1-3）。
  teachingSessionId: z.string().min(1).optional(),
  teachingRevision: z.number().int().nonnegative().optional(),
});

export const replanPathSchema = z.object({
  triggerSource: z.enum(['goal-conversation', 'profile-learner-model-agent', 'ai-teaching', 'admin', 'system', 'api']).optional(),
  reason: z.string().optional(),
  // compress（2026-10-15 双向化）：把目标阶段压到更少任务；overwrite = 等量/按建议重排
  mode: z.enum(['new_version', 'overwrite', 'compress']).optional(),
  stageNumber: z.number().int().positive().optional(),
  fromStageNumber: z.number().int().positive().optional(),
  evidence: z.record(z.string(), z.unknown()).optional(),
  requireConfirmation: z.boolean().optional(),
  previewOnly: z.boolean().optional(),
  clearedSessionIds: z.array(z.string()).optional()
});

// #64 P-39：手动结构编辑（插任务 / 延长 / 缩短 / 删除未开始任务）。
// 顺序权威 = subtasks.order（同阶段内 0..n-1），执行器在事务内重排。
export const structuralEditSchema = z.discriminatedUnion('op', [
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

/** #105 观测统一：任务结算通道（learning.types.ts `completionSource` union 的三个入口子集） */
export type TaskCompletionSource = 'human-ui' | 'learning-api' | 'vl-blackbox';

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
export const resolveTaskCompletionSource = (req: express.Request): TaskCompletionSource => {
  if (req.user?.projection?.grantSource === 'synthetic') return 'vl-blackbox';

  const authorization = req.headers?.authorization;
  if (typeof authorization === 'string' && /^Bearer\s+\S+/i.test(authorization)) return 'learning-api';

  const callerAgent = req.headers?.['x-caller-agent'];
  if (typeof callerAgent === 'string' && callerAgent.trim()) return 'learning-api';

  return 'human-ui';
};

/**
 * 任务结算前的课堂校验（2026-12-18 用户口径）：
 * - 课堂归属 / 任务匹配仍校验；
 * - `met` 只做报告，不再作为 `LESSON_CONTRACT_NOT_MET` 硬门（语义判断不做第二法官）；
 * - 仍走 evaluateSessionClosable 的结构性待答检查点门。
 */
export async function assertLessonContractMetForTaskCompletion(input: {
  userId: string;
  taskId: string;
  teachingSessionId?: string | null;
}): Promise<void> {
  const session = input.teachingSessionId
    ? await teachingSessionRepository.getById(input.teachingSessionId)
    : await teachingSessionRepository.findLatestTutorSession(input.userId, input.taskId);
  // 带 sessionId 时，必须是本人的、本任务的课堂：旧实现遇到他人/不匹配会静默 return 放行。
  if (input.teachingSessionId) {
    if (!session) {
      throw new AppError('课堂会话不存在', { status: 404, code: 'TEACHING_SESSION_NOT_FOUND' });
    }
    if (session.userId !== input.userId) {
      throw new AppError('无权访问该课堂会话', { status: 403, code: 'TEACHING_SESSION_FORBIDDEN' });
    }
    if (session.taskId !== input.taskId) {
      throw new AppError('课堂会话与当前任务不匹配', { status: 409, code: 'TEACHING_SESSION_TASK_MISMATCH' });
    }
  }
  if (!session) return;
  if (session.mode === 'review' || session.mode === 'extension') return;

  // 2026-12-22：与 SessionFinalizationService 的 complete_task 同一道契约硬门。
  // 未达成核心契约时，不能通过评价页「完成任务」旁路把 task 标完成；end_only 仍可退出（不计完成）。
  if (session.status !== undefined) {
    const gate = evaluateLessonContractGate(session.teachingState as Record<string, unknown>);
    if (gate.enforced && !gate.met) {
      const detail = gate.reasons.length ? gate.reasons.join('；') : '核心学习目标还没有达成';
      const error = new Error(`本课还有学习目标没有达成：${detail}。先继续练习，或选择「结束学习（不计入完成）」。`);
      (error as { code?: string; status?: number }).code = 'LESSON_CONTRACT_NOT_MET';
      (error as { code?: string; status?: number }).status = 409;
      throw error;
    }
  }
  // 与 SessionFinalizationService.finalize(complete_task) 同一道收束门：
  // 这条直接完成任务的旁路也要先看末问/检查点/末次检查，不能让未闭合课堂静默结算。
  // endReason 不由客户端 body 决定（complete_task 的异常原因只会来自服务端状态）。
  const closable = evaluateSessionClosable({
    messages: session.messages,
    teachingState: session.teachingState as Record<string, unknown> | null,
    allowOpenQuestion: false,
    // 显式任务完成即学员确认；未答末问留待 wrapup 审计，不再以语义旗标拦完成。
    waiveOpenQuestion: true,
    sessionAlreadyClosed: session.status === 'completed',
  });
  if (!closable.closable) {
    const error = new Error(closable.message || '课堂还有未完成的问答');
    (error as { code?: string; status?: number }).code = closable.code;
    (error as { status?: number }).status = 409;
    throw error;
  }
}
// 完成任务
