import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { ValidationError } from '../app-error';
import { asyncHandler, parseInput, validateBody, validateParams, validateQuery } from '../validation';

function fakeRequest(parts: Partial<Record<'body' | 'query' | 'params', unknown>> = {}): Request {
  return {
    body: parts.body ?? {},
    query: parts.query ?? {},
    params: parts.params ?? {}
  } as unknown as Request;
}

function run(middleware: ReturnType<typeof validateBody>, req: Request) {
  const next = jest.fn() as unknown as NextFunction;
  middleware(req, {} as Response, next);
  return next as unknown as jest.Mock;
}

describe('Zod 校验中间件', () => {
  it('body 校验成功：解析结果写回 req.body，未知键被 strip', () => {
    const schema = z.object({ name: z.string().trim(), age: z.coerce.number().int() });
    const req = fakeRequest({ body: { name: '  Ada ', age: '36', extra: true } });

    const next = run(validateBody(schema), req);

    expect(next).toHaveBeenCalledWith();
    expect(req.body).toEqual({ name: 'Ada', age: 36 });
  });

  it('body 校验失败：next(ValidationError)，details 带字段路径', () => {
    const schema = z.object({ name: z.string().min(2, '名字太短') });
    const req = fakeRequest({ body: { name: 'a' } });

    const next = run(validateBody(schema), req);

    const error = next.mock.calls[0][0] as ValidationError;
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.status).toBe(400);
    expect(error.details).toEqual([{ path: 'name', message: '名字太短', code: 'too_small' }]);
  });

  it('query 校验成功：即使 req.query 是原型 getter 也能被覆盖', () => {
    const proto = {};
    Object.defineProperty(proto, 'query', {
      get: () => ({ page: '1' }),
      configurable: true
    });
    const req = Object.assign(Object.create(proto), { body: {}, params: {} }) as Request;
    const schema = z.object({ page: z.coerce.number().int().positive() });

    const next = run(validateQuery(schema), req);

    expect(next).toHaveBeenCalledWith();
    expect(req.query).toEqual({ page: 1 });
  });

  it('params 校验成功并写回', () => {
    const schema = z.object({ sessionId: z.string().uuid() });
    const id = '11111111-1111-4111-8111-111111111111';
    const req = fakeRequest({ params: { sessionId: id } });

    const next = run(validateParams(schema), req);

    expect(next).toHaveBeenCalledWith();
    expect(req.params).toEqual({ sessionId: id });
  });

  it('parseInput 失败时抛 ValidationError，成功时返回解析值', () => {
    const schema = z.object({ count: z.coerce.number().int().positive() });

    expect(parseInput(schema, { count: '3' })).toEqual({ count: 3 });
    expect(() => parseInput(schema, { count: '0' })).toThrow(ValidationError);
  });

  it('asyncHandler 把 Promise 拒绝交给 next', async () => {
    const handler = asyncHandler(async () => {
      throw new ValidationError('异步失败');
    });
    const next = jest.fn() as unknown as NextFunction;

    handler({} as Request, {} as Response, next);
    await new Promise(resolve => setImmediate(resolve));

    expect(next).toHaveBeenCalledWith(expect.any(ValidationError));
  });
});
