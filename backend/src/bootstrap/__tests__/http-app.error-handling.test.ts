/**
 * 错误处理中间件契约（#215）：413 响应体不得回吐堆栈/服务器绝对路径，
 * 且请求体超限要单独映射为 413 / PAYLOAD_TOO_LARGE，而不是通用 500 / INTERNAL_ERROR。
 * 用真实 express + 临时端口（不依赖 supertest，与 readyz 测试同风格）。
 */
import express from 'express';
import { AddressInfo } from 'net';
import { z } from 'zod';
import { ConflictError } from '../../core/app-error';
import { validateBody } from '../../core/validation';
import { registerErrorHandlers } from '../http-app';

function buildApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.post('/echo', (_req, res) => res.json({ ok: true }));
  app.get('/boom', () => {
    throw new Error('boom-internal');
  });
  app.post(
    '/validated',
    validateBody(z.object({ name: z.string().min(2, '名字太短') })),
    (req, res) => res.json({ ok: true, body: req.body })
  );
  app.get('/conflict', () => {
    throw new ConflictError('重复提交', { idempotencyKey: 'k1' });
  });
  registerErrorHandlers(app);
  return app;
}

interface ErrorResponseBody {
  success?: boolean;
  ok?: boolean;
  body?: unknown;
  error: {
    status?: number;
    code?: string;
    stack?: unknown;
    message?: string;
    details?: unknown;
  };
}

async function request(
  app: express.Express,
  init: { method: string; path: string; body?: string }
): Promise<{ status: number; body: ErrorResponseBody }> {
  const server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${init.path}`, {
      method: init.method,
      headers: { 'content-type': 'application/json' },
      body: init.body
    });
    return { status: response.status, body: await response.json() as ErrorResponseBody };
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe('错误处理契约（#215）', () => {
  it('请求体超限 → 413 / PAYLOAD_TOO_LARGE，且响应不含 stack / 绝对路径', async () => {
    // 约 3MB 的合法 JSON，超过 2mb 上限
    const big = JSON.stringify({ data: 'x'.repeat(3 * 1024 * 1024) });
    const { status, body } = await request(buildApp(), { method: 'POST', path: '/echo', body: big });

    expect(status).toBe(413);
    expect(body.success).toBe(false);
    expect(body.error.status).toBe(413);
    expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(body.error.stack).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('node_modules');
    expect(JSON.stringify(body)).not.toMatch(/[A-Za-z]:\\\\/);
  });

  it('非法 JSON → 400 / INVALID_JSON，不回吐解析器原文', async () => {
    const { status, body } = await request(buildApp(), {
      method: 'POST',
      path: '/echo',
      body: '{"broken":'
    });

    expect(status).toBe(400);
    expect(body.error.code).toBe('INVALID_JSON');
    expect(body.error.message).toBe('请求体不是合法 JSON');
  });

  it('未预期错误 → 500 / INTERNAL_ERROR，响应不含 stack', async () => {
    const { status, body } = await request(buildApp(), { method: 'GET', path: '/boom' });

    expect(status).toBe(500);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.stack).toBeUndefined();
    // 非生产环境仍保留可读的 message（不含堆栈）
    expect(body.error.message).toBe('boom-internal');
  });

  it('Zod 校验失败 → 400 / VALIDATION_ERROR，details 带字段路径', async () => {
    const { status, body } = await request(buildApp(), {
      method: 'POST',
      path: '/validated',
      body: JSON.stringify({ name: 'a' })
    });

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toBe('名字太短');
    expect(body.error.details).toEqual([{ path: 'name', message: '名字太短', code: 'too_small' }]);
  });

  it('校验通过后 handler 拿到解析值', async () => {
    const { status, body } = await request(buildApp(), {
      method: 'POST',
      path: '/validated',
      body: JSON.stringify({ name: 'Ada' })
    });

    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, body: { name: 'Ada' } });
  });

  it('AppError → 使用声明的 status/code 并带 details', async () => {
    const { status, body } = await request(buildApp(), { method: 'GET', path: '/conflict' });

    expect(status).toBe(409);
    expect(body).toEqual({
      success: false,
      error: {
        message: '重复提交',
        code: 'CONFLICT',
        status: 409,
        details: { idempotencyKey: 'k1' }
      }
    });
  });

  it('404 与错误响应同形（success=false + code）', async () => {
    const { status, body } = await request(buildApp(), { method: 'GET', path: '/missing' });

    expect(status).toBe(404);
    expect(body).toEqual({
      success: false,
      error: { message: 'Not Found', code: 'NOT_FOUND', status: 404 }
    });
  });
});
