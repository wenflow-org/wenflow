import { z } from 'zod';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  GENERIC_SERVER_ERROR_MESSAGE,
  NotFoundError,
  PayloadTooLargeError,
  UnauthorizedError,
  ValidationError,
  fromZodError,
  normalizeError,
  statusToCode,
  toErrorPayload
} from '../app-error';

describe('app-error 统一错误体系', () => {
  it('statusToCode 覆盖常用 4xx/5xx，未知状态按区间兜底', () => {
    expect(statusToCode(400)).toBe('BAD_REQUEST');
    expect(statusToCode(401)).toBe('UNAUTHORIZED');
    expect(statusToCode(404)).toBe('NOT_FOUND');
    expect(statusToCode(409)).toBe('CONFLICT');
    expect(statusToCode(413)).toBe('PAYLOAD_TOO_LARGE');
    expect(statusToCode(418)).toBe('BAD_REQUEST');
    expect(statusToCode(500)).toBe('INTERNAL_ERROR');
    expect(statusToCode(502)).toBe('INTERNAL_ERROR');
  });

  it('子类默认 status/code/expose 正确', () => {
    expect(new BadRequestError('bad')).toMatchObject({ status: 400, code: 'BAD_REQUEST', expose: true });
    expect(new UnauthorizedError()).toMatchObject({ status: 401, code: 'UNAUTHORIZED', expose: true });
    expect(new ForbiddenError()).toMatchObject({ status: 403, code: 'FORBIDDEN', expose: true });
    expect(new NotFoundError()).toMatchObject({ status: 404, code: 'NOT_FOUND', expose: true });
    expect(new ConflictError()).toMatchObject({ status: 409, code: 'CONFLICT', expose: true });
    expect(new PayloadTooLargeError()).toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE', expose: true });
    expect(new ValidationError()).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', expose: true });
    expect(new AppError('boom')).toMatchObject({ status: 500, code: 'INTERNAL_ERROR', expose: false });
  });

  it('ZodError → ValidationError，details 带字段路径与 issue code', () => {
    const schema = z.object({
      name: z.string().min(2, '名字太短'),
      nested: z.object({ age: z.number().int() })
    });
    const parsed = schema.safeParse({ name: 'a', nested: { age: 'x' } });
    expect(parsed.success).toBe(false);

    const validation = fromZodError(parsed.error!);

    expect(validation.status).toBe(400);
    expect(validation.code).toBe('VALIDATION_ERROR');
    expect(validation.message).toBe('名字太短');
    expect(validation.details).toEqual([
      { path: 'name', message: '名字太短', code: 'too_small' },
      { path: 'nested.age', message: expect.any(String), code: 'invalid_type' }
    ]);
  });

  it('根级 issue 的 path 记为 (root)', () => {
    const parsed = z.string().safeParse(123);
    expect(parsed.success).toBe(false);

    const validation = fromZodError(parsed.error!);

    expect((validation.details as Array<{ path: string }>)[0].path).toBe('(root)');
  });

  it('AppError 4xx 保留 message 与 details，production 也不脱敏', () => {
    const normalized = normalizeError(new BadRequestError('参数不对', { field: 'x' }), true);

    expect(normalized).toEqual({
      status: 400,
      code: 'BAD_REQUEST',
      message: '参数不对',
      details: { field: 'x' },
      expose: true
    });
  });

  it('AppError 5xx 在 production 脱敏、开发态保留 message', () => {
    const error = new AppError('数据库连接失败');

    expect(normalizeError(error, true).message).toBe(GENERIC_SERVER_ERROR_MESSAGE);
    expect(normalizeError(error, false).message).toBe('数据库连接失败');
  });

  it('兼容历史错误：带 status 的 Error 按原状态映射，production 下 5xx 脱敏', () => {
    const notFound = Object.assign(new Error('找不到路径'), { status: 404 });
    expect(normalizeError(notFound, true)).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      message: '找不到路径'
    });

    const serverError = Object.assign(new Error('内部细节'), { status: 500, code: 'DB_ERROR' });
    expect(normalizeError(serverError, true)).toMatchObject({
      status: 500,
      code: 'DB_ERROR',
      message: GENERIC_SERVER_ERROR_MESSAGE
    });
  });

  it('body-parser 超限错误统一为 413 / PAYLOAD_TOO_LARGE / 中文提示', () => {
    const payloadTooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
      type: 'entity.too.large'
    });

    expect(normalizeError(payloadTooLarge, true)).toEqual({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: '请求体过大',
      expose: true
    });
  });

  it('未知错误：开发态保留 message，生产态通用文案；非 Error 也归一', () => {
    expect(normalizeError(new Error('boom'), false)).toMatchObject({ status: 500, message: 'boom' });
    expect(normalizeError(new Error('boom'), true).message).toBe(GENERIC_SERVER_ERROR_MESSAGE);
    expect(normalizeError('oops', true).message).toBe(GENERIC_SERVER_ERROR_MESSAGE);
  });

  it('toErrorPayload：生产态 5xx 同时隐藏 message 与 details', () => {
    const error = new AppError('db exploded', { status: 500, code: 'DB_DOWN', details: { sql: 'select *' } });
    const { body } = toErrorPayload(error, true);

    expect(body.error.message).toBe(GENERIC_SERVER_ERROR_MESSAGE);
    expect(body.error).not.toHaveProperty('details');
  });

  it('toErrorPayload 不包含 stack，details 缺省时不输出该字段', () => {
    const { status, body } = toErrorPayload(new NotFoundError('不存在'), false);

    expect(status).toBe(404);
    expect(body).toEqual({
      success: false,
      error: { message: '不存在', code: 'NOT_FOUND', status: 404 }
    });
    expect(JSON.stringify(body)).not.toContain('stack');
  });
});
