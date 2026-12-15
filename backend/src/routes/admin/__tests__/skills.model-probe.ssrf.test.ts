/**
 * POST /admin/skills/:name/model-probe 路由级 SSRF 防护回归（安全审计 M3 路由接线）。
 *
 * validateExternalUrl 的地址判定已有 utils/__tests__/safe-http.test.ts 覆盖；
 * 这里锁路由接线：探测地址必须经过校验，被拒时 400 且绝不调用 safeHttpStreamRequest。
 */
import type { Router } from 'express';

const mockResolve = jest.fn();
const mockGetActivePrompt = jest.fn();
const mockSafeHttpStreamRequest = jest.fn();

jest.mock('../../../gateway/api-gateway/router', () => ({
  APIRouter: class {
    resolve(...args: unknown[]) {
      return mockResolve(...args);
    }
  },
}));

jest.mock('../../../services/agents/agent-config.service', () => ({
  AgentConfigService: class {
    getActivePrompt(...args: unknown[]) {
      return mockGetActivePrompt(...args);
    }
  },
}));

jest.mock('../../../utils/safe-http', () => {
  const actual = jest.requireActual('../../../utils/safe-http');
  return {
    ...actual,
    safeHttpStreamRequest: (...args: unknown[]) => mockSafeHttpStreamRequest(...args),
  };
});

import { registerSkillDiagnosticRoutes } from '../skills.diagnostics.routes';
import { toErrorPayload } from '../../../core/app-error';

interface CapturedRoute {
  path: string;
  handlers: unknown[];
}

function captureRoutes(): CapturedRoute[] {
  const routes: CapturedRoute[] = [];
  const router = {
    post(path: string, ...handlers: unknown[]) {
      routes.push({ path, handlers });
      return router;
    },
    get(path: string, ...handlers: unknown[]) {
      routes.push({ path, handlers });
      return router;
    },
  };
  registerSkillDiagnosticRoutes(router as unknown as Router);
  return routes;
}

function createRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

function createNext(res: ReturnType<typeof createRes>) {
  return (error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false);
      res.status(payload.status).json(payload.body);
    }
  };
}

function modelProbeHandler(routes: CapturedRoute[]) {
  const route = routes.find((item) => item.path === '/:name/model-probe');
  if (!route) throw new Error('未注册 model-probe 路由');
  const handler = route.handlers[route.handlers.length - 1];
  if (typeof handler !== 'function') throw new Error('model-probe handler 不是函数');
  return handler as (req: unknown, res: unknown, next: unknown) => Promise<unknown>;
}

describe('POST /admin/skills/:name/model-probe SSRF 防护', () => {
  beforeEach(() => {
    mockResolve.mockReset();
    mockGetActivePrompt.mockReset();
    mockSafeHttpStreamRequest.mockReset();
  });

  it('用户 provider 指向本机地址时返回 400，且不发起上游请求', async () => {
    mockResolve.mockResolvedValue({
      model: 'test-model',
      endpoint: 'http://127.0.0.1:8080/v1',
      thinkingMode: 'default',
      reasoningEffort: 'default',
      source: 'user-provider',
    });
    mockGetActivePrompt.mockResolvedValue({ systemPrompt: '你是测试助手' });

    const handler = modelProbeHandler(captureRoutes());
    const res = createRes();
    await handler(
      { params: { name: 'teaching-turn' }, body: {}, user: { userId: 'admin-1' } },
      res,
      createNext(res),
    );

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({
          message: expect.stringContaining('探测目标地址被拒绝'),
        }),
      }),
    );
    expect(mockSafeHttpStreamRequest).not.toHaveBeenCalled();
  });

  it('平台路由指向 metadata 地址时同样被拒', async () => {
    mockResolve.mockResolvedValue({
      model: 'test-model',
      endpoint: 'http://169.254.169.254/latest/meta-data',
      thinkingMode: 'default',
      reasoningEffort: 'default',
      source: 'platform',
      privateNetworkPolicy: 'public-only',
    });
    mockGetActivePrompt.mockResolvedValue({ systemPrompt: '你是测试助手' });

    const handler = modelProbeHandler(captureRoutes());
    const res = createRes();
    await handler(
      { params: { name: 'teaching-turn' }, body: {}, user: { userId: 'admin-1' } },
      res,
      createNext(res),
    );

    expect(res.statusCode).toBe(400);
    expect(mockSafeHttpStreamRequest).not.toHaveBeenCalled();
  });
});
