import express from 'express';
import { z } from 'zod';
import learningService from '../services/learning/learning.service';
import { teachingSessionRepository } from '../services/ai-teaching/TeachingSessionRepository';
import { AppError, ForbiddenError, NotFoundError } from '../core/app-error';
import { requireUser } from '../middleware/require-user';
import {
  toPathMutationConflictError,
  completeTaskSchema,
  resolveTaskCompletionSource,
  assertLessonContractMetForTaskCompletion,
} from './learning.helpers';
import { readErrorMessage, readErrorCode, type TaskWire } from './learning.wire';

// 获取任务详情
export async function getTaskDetailHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

export async function completeTaskHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
    // 收束门（末问 / 待答检查点 / 末次检查）：与 finalize complete_task 同码同 409。
    const closureCode = readErrorCode(error);
    if (closureCode === 'FINALIZATION_PENDING_CHECKPOINT' || closureCode === 'FINALIZATION_OPEN_QUESTION' || closureCode === 'FINALIZATION_LAST_CHECKPOINT_FAILED') {
      return next(new AppError(message, { status: 409, code: closureCode }));
    }

    const conflictError = toPathMutationConflictError(error);
    if (conflictError) return next(conflictError);

    next(error);
  }
}
