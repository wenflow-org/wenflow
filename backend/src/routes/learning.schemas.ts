import { z } from 'zod';

/**
 * 多目标台账写接口：字段均可选，出现时约束类型/范围；
 * 归属校验（pathId 属于当前用户、status 白名单）仍在 handler 内，保持既有 400 语义。
 */
export const updateGoalBodySchema = z.object({
  status: z.enum(['active', 'paused', 'completed', 'archived']).optional(),
  pathId: z.union([z.string(), z.number()]).nullish(),
  priority: z.coerce.number().finite().nullish(),
  plannedMinutesPerDay: z.coerce.number().min(0).max(1440).nullish(),
  cognitiveBandwidth: z.unknown().optional(),
}).passthrough().prefault({});

/** 今日计划写入：数组上限 20 项、budgetMinutes 0-1440、plannedTasks 字符串数组。 */
export const schedulePlanBodySchema = z.object({
  plan: z.array(z.object({
    goalId: z.union([z.string().min(1), z.number()]).transform((value) => String(value)),
    budgetMinutes: z.coerce.number().min(0).max(1440),
    plannedTasks: z.array(z.string()).optional(),
  }).passthrough()).max(20),
}).passthrough();
