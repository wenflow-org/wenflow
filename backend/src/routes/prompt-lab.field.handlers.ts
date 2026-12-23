/**
 * Prompt Lab 字段原子增/改/删 handler（P2 #8 路由减薄：从 prompt-lab.ts 拆出）。
 * 本模块只承载 handler 实现；路由注册与 validateBody 挂载仍在 prompt-lab.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../core/app-error';
import { serializeFieldAdd, SkillFieldAddError, SkillFieldEditError } from '../services/prompt-lab/skill-field-shared';
import { addSkillFieldToCoreAndOrchestration } from '../services/prompt-lab/skill-field-add';
import { updateSkillFieldInCoreAndOrchestration } from '../services/prompt-lab/skill-field-edit';
import { deleteSkillFieldFromCoreAndOrchestration } from '../services/prompt-lab/skill-field-delete';
import { requireValidSkillId } from './prompt-lab.helpers';

/**
 * POST /api/admin/prompt-lab/core/:skillId/field
 * 原子加字段（M1）：双文件联动 + 落库 + 复检 + 审计，见 addSkillFieldToCoreAndOrchestration。
 */
export async function addField(req: Request, res: Response, next: NextFunction): Promise<void> {
  const skillId = requireValidSkillId(req.params.skillId);
  await serializeFieldAdd(skillId, async () => {
    try {
      const result = await addSkillFieldToCoreAndOrchestration(skillId, req.body ?? {}, {
        actorId: (req as Request & { user?: { userId?: string } }).user?.userId || 'admin',
      });
      res.json({ success: true, data: result });
    } catch (error) {
      if (error instanceof SkillFieldAddError) {
        next(new AppError(error.message, {
          status: error.status,
          code: error.code,
          details: error.extra,
          expose: true,
        }));
        return;
      }
      console.error('Skill field add error:', error);
      next(new AppError('加字段失败', { status: 500, details: (error as Error).message, expose: true }));
    }
  });
}

/**
 * PATCH /api/admin/prompt-lab/core/:skillId/field/:name
 * 原子改字段：双文件联动 + 回滚 + 落库 update 语义 + 审计 + 复检。
 */
export async function editField(req: Request, res: Response, next: NextFunction): Promise<void> {
  const skillId = requireValidSkillId(req.params.skillId);
  await serializeFieldAdd(skillId, async () => {
    try {
      const result = await updateSkillFieldInCoreAndOrchestration(skillId, String(req.params.name), req.body ?? {}, {
        actorId: (req as Request & { user?: { userId?: string } }).user?.userId || 'admin',
      });
      res.json({ success: true, data: result });
    } catch (error) {
      if (error instanceof SkillFieldEditError) {
        next(new AppError(error.message, {
          status: error.status,
          code: error.code,
          details: error.extra,
          expose: true,
        }));
        return;
      }
      console.error('Skill field update error:', error);
      next(new AppError('改字段失败', { status: 500, details: (error as Error).message, expose: true }));
    }
  });
}

/**
 * DELETE /api/admin/prompt-lab/core/:skillId/field/:name
 * 原子删字段：双文件联动删除 + 回滚 + 落库删除 + 审计 + 复检。
 */
export async function deleteField(req: Request, res: Response, next: NextFunction): Promise<void> {
  const skillId = requireValidSkillId(req.params.skillId);
  await serializeFieldAdd(skillId, async () => {
    try {
      const result = await deleteSkillFieldFromCoreAndOrchestration(skillId, String(req.params.name), {
        actorId: (req as Request & { user?: { userId?: string } }).user?.userId || 'admin',
      });
      res.json({ success: true, data: result });
    } catch (error) {
      if (error instanceof SkillFieldEditError) {
        next(new AppError(error.message, {
          status: error.status,
          code: error.code,
          details: error.extra,
          expose: true,
        }));
        return;
      }
      console.error('Skill field delete error:', error);
      next(new AppError('删字段失败', { status: 500, details: (error as Error).message, expose: true }));
    }
  });
}
