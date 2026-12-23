/**
 * Admin 子资源旧前缀 → canonical 改写（Phase 2.2 临时兼容层）
 *
 * 目标：
 * - 10 条映射逐条可验证；
 * - 子路径与 query 原样保留；
 * - 精确前缀匹配（`/api/admin/skills-extra` 不被误伤）；
 * - canonical 原样通过；
 * - 中间件只改 req.url，不动 method/body/originalUrl。
 */
import type { AddressInfo } from 'net';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  LEGACY_ADMIN_PATH_REWRITES,
  rewriteLegacyAdminPath,
  rewriteLegacyAdminPaths
} from '../admin-path-rewrite';

const EXPECTED_MAPPINGS = [
  ['/api/admin/model-registry', '/api/admin/models/registry'],
  ['/api/admin/model-providers', '/api/admin/models/providers'],
  ['/api/admin/infra-models', '/api/admin/models/infra'],
  ['/api/admin/skill-model-configs', '/api/admin/models/skill-configs'],
  ['/api/admin/api-config', '/api/admin/models/api-config'],
  ['/api/admin/skills', '/api/admin/prompts/skills'],
  ['/api/admin/agent-prompts', '/api/admin/prompts/agent-prompts'],
  ['/api/admin/prompt-ops', '/api/admin/prompts/ops'],
  ['/api/admin/prompt-lab', '/api/admin/prompts/lab'],
  ['/api/admin/field-routings', '/api/admin/prompts/field-routings']
] as const;

describe('rewriteLegacyAdminPath：映射表', () => {
  it('恰好 10 条映射，且 legacy / canonical 均唯一', () => {
    expect(LEGACY_ADMIN_PATH_REWRITES).toHaveLength(10);
    expect(LEGACY_ADMIN_PATH_REWRITES.map((item) => [item.legacy, item.canonical])).toEqual(
      EXPECTED_MAPPINGS.map(([legacy, canonical]) => [legacy, canonical])
    );
    expect(new Set(LEGACY_ADMIN_PATH_REWRITES.map((item) => item.legacy)).size).toBe(10);
    expect(new Set(LEGACY_ADMIN_PATH_REWRITES.map((item) => item.canonical)).size).toBe(10);
  });

  it.each(EXPECTED_MAPPINGS)('%s → %s', (legacy, canonical) => {
    expect(rewriteLegacyAdminPath(legacy)).toBe(canonical);
  });
});

describe('rewriteLegacyAdminPath：子路径与 query', () => {
  it.each(EXPECTED_MAPPINGS)('%s 的子路径与 query 原样保留', (legacy, canonical) => {
    const input = `${legacy}/child/path?x=1&y=%2Fkeep`;
    expect(rewriteLegacyAdminPath(input)).toBe(`${canonical}/child/path?x=1&y=%2Fkeep`);
  });

  it('query-only 边界（前缀后直接 ?）也命中', () => {
    expect(rewriteLegacyAdminPath('/api/admin/model-providers?enabled=1')).toBe(
      '/api/admin/models/providers?enabled=1'
    );
    expect(rewriteLegacyAdminPath('/api/admin/prompt-lab?skill=skill%3Ademo')).toBe(
      '/api/admin/prompts/lab?skill=skill%3Ademo'
    );
  });

  it('尾随斜杠保留', () => {
    expect(rewriteLegacyAdminPath('/api/admin/skills/')).toBe('/api/admin/prompts/skills/');
  });
});

describe('rewriteLegacyAdminPath：不误伤与 canonical 直通', () => {
  const UNRELATED = [
    '/api/admin/skills-extra',
    '/api/admin/skills-extra/foo',
    '/api/admin/skill-model-configs-extra',
    '/api/admin/api-configuration',
    '/api/admin/model-registry-extra',
    '/api/admin/prompt-lab-extra',
    '/api/admin/model-providersx',
    '/api/adminx/skills',
    '/api/v1/admin/skills',
    '/api/admin',
    '/api/admin/system/skills',
    '/api/admin/models/providers'
  ];

  it.each(UNRELATED)('%s 原样返回', (url) => {
    expect(rewriteLegacyAdminPath(url)).toBe(url);
  });

  it.each(EXPECTED_MAPPINGS)('canonical %s 原样返回', (_legacy, canonical) => {
    expect(rewriteLegacyAdminPath(canonical)).toBe(canonical);
  });

  it('非 admin 路径原样返回', () => {
    expect(rewriteLegacyAdminPath('/api/learning/paths?page=1')).toBe('/api/learning/paths?page=1');
  });
});

describe('rewriteLegacyAdminPaths：中间件行为', () => {
  function run(url: string, method = 'PATCH', body: unknown = { a: 1 }) {
    const req = {
      url,
      originalUrl: url,
      method,
      body
    } as unknown as Request;
    const res = {} as Response;
    const next = jest.fn() as unknown as NextFunction;
    rewriteLegacyAdminPaths(req, res, next);
    return { req, next: next as unknown as jest.Mock };
  }

  it('只改 req.url，method / body / originalUrl 不变', () => {
    const { req, next } = run('/api/admin/model-providers/foo?x=1');
    expect(req.url).toBe('/api/admin/models/providers/foo?x=1');
    expect(req.originalUrl).toBe('/api/admin/model-providers/foo?x=1');
    expect(req.method).toBe('PATCH');
    expect(req.body).toEqual({ a: 1 });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('canonical URL 经过中间件保持不变且继续 next()', () => {
    const { req, next } = run('/api/admin/prompts/ops/run-eval', 'POST', { payload: true });
    expect(req.url).toBe('/api/admin/prompts/ops/run-eval');
    expect(req.method).toBe('POST');
    expect(req.body).toEqual({ payload: true });
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('app 级：旧 URL 透明命中 canonical router', () => {
  it('旧前缀改写后直接返回业务响应（无 301/308），query 保留', async () => {
    const app = express();
    app.use(rewriteLegacyAdminPaths);
    const canonicalRouter = express.Router();
    canonicalRouter.get('/providers/:id', (req, res) => {
      res.json({ ok: true, id: req.params.id, url: req.url });
    });
    app.use('/api/admin/models', canonicalRouter);

    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/admin/model-providers/foo?x=1`,
        { redirect: 'manual' }
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, id: 'foo', url: '/providers/foo?x=1' });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
