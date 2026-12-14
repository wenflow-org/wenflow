import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { fromZodError } from './app-error';

/**
 * Zod 校验中间件（Phase 2.2）：路由里不再手写
 * `try { schema.parse(req.body) } catch (error) { if (error.name === 'ZodError') ... }`。
 *
 * 失败时 `next(ValidationError)`，由全局错误处理中间件统一输出
 * `400 { success:false, error:{ code:'VALIDATION_ERROR', details:[{path,message,code}] } }`。
 * 成功时把解析结果写回 `req.body` / `req.params` / `req.query`，后续 handler 直接用
 * 已转换（coerce）与已裁剪（strip）的值。
 */

export type RequestPart = 'body' | 'query' | 'params';

/**
 * Express 4 的 `req.query` 是原型上的 getter（没有 setter），严格模式下直接赋值会抛
 * TypeError；必须用 defineProperty 覆盖成自有属性。params/body 是普通属性，直接赋值即可。
 */
function assignParsed(req: Request, part: RequestPart, value: unknown): void {
  if (part === 'query') {
    Object.defineProperty(req, 'query', {
      value,
      writable: true,
      configurable: true,
      enumerable: true
    });
    return;
  }
  (req as unknown as Record<string, unknown>)[part] = value;
}

export function validate<T>(schema: z.ZodType<T>, part: RequestPart = 'body'): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req[part]);
    if (!result.success) {
      next(fromZodError(result.error));
      return;
    }
    assignParsed(req, part, result.data);
    next();
  };
}

export function validateBody<T>(schema: z.ZodType<T>): RequestHandler {
  return validate(schema, 'body');
}

export function validateQuery<T>(schema: z.ZodType<T>): RequestHandler {
  return validate(schema, 'query');
}

export function validateParams<T>(schema: z.ZodType<T>): RequestHandler {
  return validate(schema, 'params');
}

/** 服务层/脚本里需要「解析失败即抛 AppError」时使用（不进 HTTP 中间件链） */
export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw fromZodError(result.error);
  return result.data;
}

/** 异步路由包装：Promise 拒绝统一交给 next(err)，避免每个 handler 手写 try/catch */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    void Promise.resolve(handler(req, res, next)).catch(next);
  };
}
