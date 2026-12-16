import express from 'express';
import { z } from 'zod';
import { findOwnedLearningPathById } from '../services/learning/learning-routes.repo';
import learningService from '../services/learning/learning.service';
import { logger } from '../utils/logger';
import { BadRequestError, NotFoundError } from '../core/app-error';
import { requireUser } from '../middleware/require-user';
import { createGoalSchema } from './learning.helpers';
import type { LearningStats } from '@wenflow/contracts';

/** 更新学习目标（多目标预算台账：status/pathId/priority/plannedMinutesPerDay） */
const GOAL_STATUS_WHITELIST = ['active', 'paused', 'completed', 'archived'];

// 创建学习目标
export async function createGoalHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

// 获取学习目标列表（可 status 过滤）
export async function listGoalsHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

export async function updateGoalHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

// 今日预算视图（多目标调度台账）
export async function getTodayScheduleHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  try {
    const userId = requireUser(req).userId;
    const schedule = await learningService.getTodaySchedule(userId);
    res.json({ success: true, data: schedule });
  } catch (error) {
    next(error);
  }
}

// 今日台账写入
export async function planTodayScheduleHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}

// 获取学习统计
export async function getLearningStatsHandler(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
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
}
