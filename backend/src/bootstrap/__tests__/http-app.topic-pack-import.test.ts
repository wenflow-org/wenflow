/**
 * 专题包导入体上限集成测试（post-merge）：
 * 全局 express.json 2mb 会跳过 /api/admin/topic-packs/import；admin 路由在鉴权链后按 TOPIC_PACK_IMPORT_BODY_LIMIT（当前 50mb）再解析。
 * 这里用真实 express + 临时端口验证：>2MB 的合法 bundle 能通过，超过路由上限返回 JSON 413。
 */
import express from 'express';
import { AddressInfo } from 'net';
import { createHttpApp, registerErrorHandlers } from '../http-app';
import { ApplicationLifecycle } from '../../services/platform/application-lifecycle.service';
import type { ReadinessService } from '../../services/platform/readiness.service';
import { TOPIC_PACK_IMPORT_BODY_LIMIT } from '../../services/topic-pack/topic-pack.contract';

function buildApp() {
  const lifecycle = new ApplicationLifecycle();
  const app = createHttpApp({
    lifecycle,
    readinessService: { check: jest.fn() } as unknown as ReadinessService,
  });
  // 与 routes/admin/topic-packs.ts 的 /import 路由同形（鉴权链在其他测试已覆盖，这里只验 body 解析）。
  app.post('/api/admin/topic-packs/import', express.json({ limit: TOPIC_PACK_IMPORT_BODY_LIMIT }), (req, res) => {
    const body = req.body as { format?: string; pad?: string };
    res.json({ success: true, data: { format: body.format, padLength: body.pad?.length ?? 0 } });
  });
  registerErrorHandlers(app);
  return app;
}

async function postJson(app: ReturnType<typeof createHttpApp>, payload: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/admin/topic-packs/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('专题包导入 JSON 体上限（全局 2mb 跳过、路由按 TOPIC_PACK_IMPORT_BODY_LIMIT 单独解析）', () => {
  it('>2MB 的合法导入 bundle 能到达路由（不再被全局 2mb 解析器 413）', async () => {
    const pad = 'x'.repeat(2.5 * 1024 * 1024);
    const payload = JSON.stringify({ format: 'topic-pack', pad });
    expect(Buffer.byteLength(payload)).toBeGreaterThan(2 * 1024 * 1024);
    const { status, body } = await postJson(buildApp(), payload);
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { format: 'topic-pack', padLength: pad.length } });
  });

  it('超过路由体上限的 bundle 返回统一 JSON 信封 413（不是 HTML/挂起）', async () => {
    const limitMb = Number.parseInt(TOPIC_PACK_IMPORT_BODY_LIMIT, 10);
    expect(limitMb).toBeGreaterThan(2);
    const pad = 'x'.repeat(limitMb * 1024 * 1024 + 1024);
    const payload = JSON.stringify({ format: 'topic-pack', pad });
    const { status, body } = await postJson(buildApp(), payload);
    expect(status).toBe(413);
    expect(body).toMatchObject({ success: false, error: { status: 413, code: 'PAYLOAD_TOO_LARGE' } });
  }, 20000);
});
