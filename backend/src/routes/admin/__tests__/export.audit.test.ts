jest.mock('../../../middleware/auth.middleware', () => ({
  authMiddleware: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { userId: 'admin-1', email: 'admin@example.com', isAdmin: true, sessionType: 'admin' };
    next();
  },
}));

jest.mock('../../../services/admin/admin-access.service', () => ({
  checkIsAdmin: jest.fn(async () => true),
}));

jest.mock('../../../services/platform/audit-log.service', () => ({
  createAuditLog: jest.fn(async () => undefined),
}));

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

/* 2026-12-05 口径走查：导出改为按注释落地 buildRealUserWhere（排除虚拟+测试），
   mock 同步换名——原 mock 只有 buildNonVirtualUserWhere，改口径后解得 undefined → 500。 */
jest.mock('../../../utils/test-account', () => ({
  buildRealUserWhere: jest.fn(async (extra: Record<string, unknown>) => ({ ...extra })),
  buildListScopeWhere: jest.fn(async (query: Record<string, unknown>, extra: Record<string, unknown>) => ({
    scope: query.scope ?? 'real',
    isVirtualLearner: false,
    ...extra,
  })),
}));

jest.mock('../../../services/admin/export.repo', () => ({
  listExportUsers: jest.fn(async () => []),
  listExportAgentLogs: jest.fn(async () => []),
  listExportTeachingSessions: jest.fn(async () => []),
  listExportFeedback: jest.fn(async () => []),
  listExportGoalConversations: jest.fn(async () => []),
  listExportAuditLogs: jest.fn(async () => []),
}));

import express from 'express';
import exportRouter from '../export';
import { createAuditLog } from '../../../services/platform/audit-log.service';
import { buildListScopeWhere } from '../../../utils/test-account';
import {
  listExportTeachingSessions,
  listExportFeedback,
  listExportGoalConversations,
} from '../../../services/admin/export.repo';

function getRouteHandler(path: string) {
  const stack = (exportRouter as unknown as {
    stack: Array<{
      route?: {
        path?: string;
        methods?: { get?: boolean };
        stack: Array<{ handle: (...args: unknown[]) => unknown }>;
      };
    }>;
  }).stack;
  const layer = stack.find(
    (item) => item.route?.path === path && item.route?.methods?.get
  );
  if (!layer?.route) throw new Error(`Route not found: GET ${path}`);
  const handlers = layer.route.stack.map((s) => s.handle);
  return handlers[handlers.length - 1];
}

function createMockRes() {
  return {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    send(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
}

describe('admin export 敏感导出审计闭环', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ['/users', 'user'],
    ['/agent-logs', 'agent-log'],
    ['/teaching-sessions', 'teaching-session'],
    ['/feedback', 'feedback'],
    ['/goal-conversations', 'goal-conversation'],
  ])('GET %s 写入 export-data 审计日志（targetType=%s）', async (routePath, expectedTargetType) => {
    const handler = getRouteHandler(routePath);
    const req = {
      method: 'GET',
      originalUrl: `/api/admin/export${routePath}`,
      query: {},
      headers: { 'user-agent': 'jest-test' },
      ip: '127.0.0.1',
      user: { userId: 'admin-1', email: 'admin@example.com' },
    };
    const res = createMockRes();

    await handler(req, res as unknown as express.Response);

    expect(res.statusCode).toBe(200);
    expect(createAuditLog).toHaveBeenCalledTimes(1);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: 'admin-1',
        action: 'export-data',
        targetType: expectedTargetType,
        method: 'GET',
        statusCode: 200,
        success: true,
      })
    );
  });

  it('GET /audit-logs 豁免导出审计以避免自激循环', async () => {
    const handler = getRouteHandler('/audit-logs');
    const req = {
      method: 'GET',
      originalUrl: '/api/admin/export/audit-logs',
      query: {},
      headers: {},
      ip: '127.0.0.1',
      user: { userId: 'admin-1', email: 'admin@example.com' },
    };
    const res = createMockRes();

    await handler(req, res as unknown as express.Response);

    expect(res.statusCode).toBe(200);
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it.each([
    ['/teaching-sessions', listExportTeachingSessions, { scope: 'test' }],
    ['/feedback', listExportFeedback, { scope: 'test' }],
    ['/goal-conversations', listExportGoalConversations, { scope: 'test' }],
  ] as const)('GET %s 按 scope 口径过滤（默认/透传 real|test|all）', async (routePath, repoFn, query) => {
    const handler = getRouteHandler(routePath);
    const req = {
      method: 'GET',
      originalUrl: `/api/admin/export${routePath}?scope=test`,
      query,
      headers: { 'user-agent': 'jest-test' },
      ip: '127.0.0.1',
      user: { userId: 'admin-1', email: 'admin@example.com' },
    };
    const res = createMockRes();

    await handler(req, res as unknown as express.Response);

    expect(res.statusCode).toBe(200);
    expect(buildListScopeWhere).toHaveBeenCalledWith(query, { deletedAt: null });
    expect(repoFn).toHaveBeenCalledWith(
      expect.objectContaining({ users: expect.objectContaining({ scope: 'test', isVirtualLearner: false }) }),
      20000
    );
  });
});
