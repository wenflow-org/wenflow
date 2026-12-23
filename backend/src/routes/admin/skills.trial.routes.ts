import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getGateway } from '../../gateway';
import { getRequestContext, runWithContext } from '../../gateway/api-gateway/context';
import { validateBody } from '../../core/validation';
import { AppError, NotFoundError, isAppError } from '../../core/app-error';

/**
 * 试跑请求体就是该 Skill 的输入契约（`{ skill, sandbox, ... }` 因 skill 而异）。
 * 这里只声明平台注入的两个信封字段，其余字段透传；形状不匹配时 handler 仍映射 422。
 */
const skillTestBodySchema = z.object({
  skill: z.unknown().optional(),
  sandbox: z.unknown().optional(),
}).passthrough().prefault({});
const skillTrialBodySchema = z.object({
  input: z.unknown().optional(),
  overrides: z.unknown().optional(),
}).passthrough().prefault({});

export function registerSkillTrialRoutes(router: Router): void {
  router.post('/:name/test', validateBody(skillTestBodySchema), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name } = req.params;
      const input = req.body;

      const gateway = getGateway();
      const skill = gateway.getSkill(name);

      if (!skill) {
        throw new NotFoundError('Skill not found');
      }

      const startTime = Date.now();
      const result = await gateway.executeSkill(name, input);
      const duration = Date.now() - startTime;

      res.json({
        success: true,
        data: {
          output: result.output,
          success: result.success,
          duration,
          cached: result.cached
        }
      });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      const message = error instanceof Error ? error.message : 'Unknown error';
      // 停用插件是策略拒绝，不是服务故障：409 + 可读文案，避免试跑页显示成「服务异常」。
      if ((error as { code?: string } | null)?.code === 'PLUGIN_DISABLED') {
        next(new AppError(message, { status: 409, code: 'PLUGIN_DISABLED' }));
        return;
      }
      // 试跑输入与 Skill 输入契约不匹配（缺 skill:/sandbox: 注入字段）时，
      // handler 常抛 TypeError（读取 undefined 属性）。给出结构化提示而非裸异常（QA ISSUE-005）。
      const looksLikeInputShapeError =
        error instanceof TypeError
        || /cannot read propert|is not a function|of undefined|of null/i.test(message);
      if (looksLikeInputShapeError) {
        const stack = process.env.NODE_ENV === 'development' && error instanceof Error ? error.stack : undefined;
        next(new AppError(
          `输入可能缺少该 Skill 运行所需字段（如 skill:/sandbox: 注入字段）。请对照「协议」页的输入声明补全后重试。原始错误：${message}`,
          {
            status: 422,
            code: 'SKILL_TRIAL_INPUT_SHAPE',
            ...(stack !== undefined ? { details: { stack } } : {})
          }
        ));
        return;
      }
      const stack = process.env.NODE_ENV === 'development' && error instanceof Error ? error.stack : undefined;
      next(new AppError(message, {
        status: 500,
        expose: true,
        ...(stack !== undefined ? { details: { stack } } : {})
      }));
    }
  });

  /**
   * POST /:name/trial — 在线试跑的「临时参数覆盖」通道（2026-12-03）
   *
   * 与 /test 的区别只在请求信封：`{ input, overrides }`。overrides 通过请求级
   * `promptRuntimeOverride` 注入本次执行（AsyncLocalStorage），只影响这一跑，
   * 不读写 skill_model_configs，也不改任何线上配置。
   * 支持 model / temperature / maxTokens；未给的字段继续继承线上生效值。
   */
  router.post('/:name/trial', validateBody(skillTrialBodySchema), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name } = req.params;
      const body = (req.body || {}) as { input?: unknown; overrides?: Record<string, unknown> };
      const input = body.input ?? {};
      const raw = body.overrides || {};

      const override: {
        modelOverride?: string;
        temperatureOverride?: number;
        maxTokensOverride?: number;
      } = {};
      if (typeof raw.model === 'string' && raw.model.trim()) override.modelOverride = raw.model.trim().slice(0, 200);
      if (typeof raw.temperature === 'number' && Number.isFinite(raw.temperature) && raw.temperature >= 0 && raw.temperature <= 2) {
        override.temperatureOverride = raw.temperature;
      }
      if (typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) && raw.maxTokens >= 256 && raw.maxTokens <= 131072) {
        override.maxTokensOverride = Math.trunc(raw.maxTokens);
      }

      const gateway = getGateway();
      const skill = gateway.getSkill(name);
      if (!skill) {
        throw new NotFoundError('Skill not found');
      }

      const startTime = Date.now();
      const run = () => gateway.executeSkill(name, input);
      const result = Object.keys(override).length
        ? await runWithContext(
            {
              ...getRequestContext(),
              promptRuntimeOverride: {
                ...(getRequestContext().promptRuntimeOverride || {}),
                ...override
              }
            },
            run
          )
        : await run();
      const duration = Date.now() - startTime;

      res.json({
        success: true,
        data: {
          output: result.output,
          success: result.success,
          duration,
          cached: result.cached,
          appliedOverrides: override
        }
      });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      const message = error instanceof Error ? error.message : 'Unknown error';
      if ((error as { code?: string } | null)?.code === 'PLUGIN_DISABLED') {
        next(new AppError(message, { status: 409, code: 'PLUGIN_DISABLED' }));
        return;
      }
      const looksLikeInputShapeError =
        error instanceof TypeError
        || /cannot read propert|is not a function|of undefined|of null/i.test(message);
      if (looksLikeInputShapeError) {
        next(new AppError(
          `输入可能缺少该 Skill 运行所需字段（如 skill:/sandbox: 注入字段）。请对照「协议」页的输入声明补全后重试。原始错误：${message}`,
          { status: 422, code: 'SKILL_TRIAL_INPUT_SHAPE' }
        ));
        return;
      }
      next(new AppError(message, { status: 500, expose: true }));
    }
  });
}
