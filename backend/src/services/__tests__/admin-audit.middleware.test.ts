// admin-audit.middleware 单元测试：写库、黑名单、失败记录、脱敏、增强层合并
jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    admin_audit_logs: { create: jest.fn() }
  }
}));

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() }
}));

import type { Request, Response } from 'express';
import prisma from '../../config/database';
import { adminAuditMiddleware, resetAuditDedupWindow } from '../../middleware/admin-audit.middleware';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../../middleware/audit-context';

const create = prisma.admin_audit_logs.create as jest.Mock;

interface TestRequest {
  method: string;
  baseUrl: string;
  path: string;
  originalUrl: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
  ip: string;
  params: Record<string, unknown>;
  user: { userId: string; email: string; isAdmin: boolean; sessionType: string };
}

function createRequest(overrides: Partial<TestRequest> = {}): Request {
  const request: TestRequest = {
    method: 'POST',
    baseUrl: '/api/admin/users',
    path: '/',
    originalUrl: '/api/admin/users/',
    body: {},
    headers: { 'user-agent': 'jest-agent' },
    ip: '127.0.0.1',
    params: {},
    user: { userId: 'admin-1', email: 'admin@example.com', isAdmin: true, sessionType: 'admin' },
    ...overrides
  };
  return request as unknown as Request;
}

interface TestResponse {
  locals: Record<string, unknown>;
  statusCode: number;
  on(event: string, cb: () => void): TestResponse;
  emit(event: string): void;
  getHeader(name: string): string | undefined;
}

function createResponse(statusCode = 200): Response & TestResponse {
  const listeners: Record<string, () => void> = {};
  const res: TestResponse = {
    locals: {},
    statusCode,
    on(event: string, cb: () => void) {
      listeners[event] = cb;
      return res;
    },
    emit(event: string) {
      listeners[event]?.();
    },
    getHeader() {
      return undefined;
    }
  };
  return res as unknown as Response & TestResponse;
}

describe('adminAuditMiddleware', () => {
  beforeEach(() => {
    create.mockReset();
    resetAuditDedupWindow();
  });

  it('响应 finish 时异步写入一条操作审计记录', () => {
    const req = createRequest({ body: { email: 'a@b.com', name: 'alice' } });
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    res.emit('finish');

    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      adminId: 'admin-1',
      adminName: 'admin@example.com',
      action: 'user-create',
      targetType: 'user',
      targetId: null,
      method: 'POST',
      path: '/api/admin/users/',
      statusCode: 200,
      success: true,
      ip: '127.0.0.1',
      userAgent: 'jest-agent',
      beforeJson: null,
      afterJson: null,
      requestJson: JSON.stringify({ email: 'a@b.com', name: 'alice' })
    });
    expect(typeof data.durationMs).toBe('number');
  });

  it('记录 ACP 响应头 X-Trace-Id（审计 → 执行日志关联键）', () => {
    const req = createRequest();
    const res = createResponse();
    res.getHeader = (name: string) => (name === 'X-Trace-Id' ? 'trace-123' : undefined);
    adminAuditMiddleware(req, res, jest.fn());
    res.emit('finish');

    const data = create.mock.calls[0][0].data;
    expect(data.traceId).toBe('trace-123');
  });

  it('专题包导入只记结构化摘要，不深拷贝/序列化资料正文', () => {
    const req = createRequest({
      method: 'POST',
      baseUrl: '/api/admin/topic-packs',
      path: '/import',
      originalUrl: '/api/admin/topic-packs/import',
      headers: { 'user-agent': 'jest-agent', 'content-length': String(50 * 1024 * 1024) },
      body: {
        format: 'topic-pack',
        version: 1,
        pack: { slug: 'ops-pack', title: '运营资料大包' },
        materials: [
          { displayName: 'm1', checksum: 'sha256:aaa', markdown: 'A'.repeat(1024) },
          { displayName: 'm2', checksum: 'sha256:bbb', markdown: 'B'.repeat(512) },
        ],
      },
    });
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    res.emit('finish');

    const data = create.mock.calls[0][0].data;
    expect(data.action).toBe('topic-pack-import');
    expect(data.requestJson).not.toContain('AAAA');
    expect(JSON.parse(data.requestJson)).toEqual(expect.objectContaining({
      summary: 'topic-pack-import',
      title: '运营资料大包',
      slug: 'ops-pack',
      materialCount: 2,
      totalBytes: 1536,
      checksums: ['sha256:aaa', 'sha256:bbb'],
      checksumCount: 2,
    }));
  });

  it('普通大请求体（content-length 超阈值）只记字节数/顶层键摘要，不序列化正文值', () => {
    const secret = 'SECRET_BODY_'.repeat(500);
    const req = createRequest({
      method: 'POST',
      baseUrl: '/api/admin/users',
      path: '/',
      originalUrl: '/api/admin/users/',
      headers: { 'user-agent': 'jest-agent', 'content-length': String(1024 * 1024) },
      body: { description: secret, name: 'alice' },
    });
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    res.emit('finish');

    const data = create.mock.calls[0][0].data;
    expect(data.requestJson).not.toContain('SECRET_BODY_');
    expect(JSON.parse(data.requestJson)).toEqual({
      summary: 'large-request-body',
      truncated: true,
      bytes: 1024 * 1024,
      keys: ['description', 'name'],
    });
  });

  it('query 的 token/key/secret 参数与 body 密码字段脱敏', () => {
    const req = createRequest({
      method: 'POST',
      baseUrl: '/api/admin/users',
      path: '/u1',
      originalUrl: '/api/admin/users/u1?token=abc123&page=2',
      params: { id: 'u1' },
      body: { password: 'hunter2', name: 'alice' }
    });
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    res.emit('finish');

    const data = create.mock.calls[0][0].data;
    expect(data.path).toBe('/api/admin/users/u1?token=***&page=2');
    expect(data.targetId).toBe('u1');
    expect(JSON.parse(data.requestJson)).toEqual({ password: '[REDACTED]', name: 'alice' });
  });

  it('专题包访问口令（字段名 code）不落审计明文，审计仍能区分「改了哪个包」', () => {
    const req = createRequest({
      method: 'PUT',
      baseUrl: '/api/admin/topic-packs',
      path: '/pack-1/access-code',
      originalUrl: '/api/admin/topic-packs/pack-1/access-code',
      params: { id: 'pack-1' },
      body: { code: '482913' }
    });
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    res.emit('finish');

    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0][0].data;
    expect(data.action).toBe('topic-pack-access-code');
    expect(data.targetId).toBe('pack-1');
    expect(JSON.parse(data.requestJson)).toEqual({ code: '[REDACTED]' });
    expect(data.requestJson).not.toContain('482913');
    expect(data.afterJson).toBeNull();
  });

  it('两个不同口令的连续修改不会因脱敏后被幂等去重吞掉第二条审计', () => {
    const makeReq = (code: string) => createRequest({
      method: 'PUT',
      baseUrl: '/api/admin/topic-packs',
      path: '/pack-2/access-code',
      originalUrl: '/api/admin/topic-packs/pack-2/access-code',
      params: { id: 'pack-2' },
      body: { code }
    });
    const first = createResponse();
    adminAuditMiddleware(makeReq('111111'), first, jest.fn());
    first.emit('finish');
    const second = createResponse();
    adminAuditMiddleware(makeReq('222222'), second, jest.fn());
    second.emit('finish');

    expect(create).toHaveBeenCalledTimes(2);
  });

  it('GET/HEAD/OPTIONS 只读请求不落库（含失败响应）', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const req = createRequest({
        method,
        baseUrl: '/api/admin/users',
        path: '/',
        originalUrl: `/api/admin/users/?page=1`
      });
      const okRes = createResponse(200);
      adminAuditMiddleware(req, okRes, jest.fn());
      okRes.emit('finish');
      expect(create).not.toHaveBeenCalled();

      const failedRes = createResponse(500);
      adminAuditMiddleware(req, failedRes, jest.fn());
      failedRes.emit('finish');
      expect(create).not.toHaveBeenCalled();
    }
  });

  it('黑名单命中且为 GET 时同样完全跳过（黑名单仅对写方法生效）', () => {
    const req = createRequest({
      method: 'GET',
      baseUrl: '/api/admin/virtual-learners',
      path: '/sessions/s1/step',
      originalUrl: '/api/admin/virtual-learners/sessions/s1/step'
    });
    const res = createResponse(500);
    adminAuditMiddleware(req, res, jest.fn());
    res.emit('finish');
    expect(create).not.toHaveBeenCalled();
  });

  it('高频执行路由成功时跳过落库，失败时才记录', () => {
    const stepReq = createRequest({
      method: 'POST',
      baseUrl: '/api/admin/virtual-learners',
      path: '/sessions/s1/step',
      originalUrl: '/api/admin/virtual-learners/sessions/s1/step'
    });

    const okRes = createResponse(200);
    adminAuditMiddleware(stepReq, okRes, jest.fn());
    okRes.emit('finish');
    expect(create).not.toHaveBeenCalled();

    const failedRes = createResponse(500);
    adminAuditMiddleware(stepReq, failedRes, jest.fn());
    failedRes.emit('finish');
    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0][0].data;
    expect(data.success).toBe(false);
    expect(data.statusCode).toBe(500);
  });

  it('未知路径回退为 method + path 原文', () => {
    const req = createRequest({
      method: 'POST',
      baseUrl: '/api/admin/platform',
      path: '/stats',
      originalUrl: '/api/admin/platform/stats'
    });
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    res.emit('finish');

    const data = create.mock.calls[0][0].data;
    expect(data.action).toBe('POST /api/admin/platform/stats');
    expect(data.targetType).toBeNull();
  });

  it('规则表漏登记的写路径也按资源域补 targetType（Skill 试跑/模型测试/会话恢复/卡库加载）', () => {
    const cases: Array<{ path: string; targetType: string }> = [
      { path: '/prompts/skills/teaching-turn/test', targetType: 'skill' },
      { path: '/models/providers/platform/test', targetType: 'model-provider' },
      { path: '/models/api-config/test', targetType: 'api-config' },
      { path: '/virtual-learners/sessions/s1/resume', targetType: 'virtual-session' },
      { path: '/virtual-learners/cards/library/load', targetType: 'virtual-learner' }
    ];
    for (const c of cases) {
      create.mockClear();
      resetAuditDedupWindow();
      const req = createRequest({
        method: 'POST',
        baseUrl: '/api/admin',
        path: c.path,
        originalUrl: `/api/admin${c.path}`
      });
      const res = createResponse();
      adminAuditMiddleware(req, res, jest.fn());
      res.emit('finish');
      expect(create.mock.calls[0][0].data.targetType).toBe(c.targetType);
    }
  });

  it('虚拟学习者域写操作命中 virtual 语义动作（A5 审计语义化）', () => {
    const cases: Array<{ method: string; baseUrl: string; path: string; action: string; targetType: string }> = [
      { method: 'POST', baseUrl: '/api/admin/virtual-learners', path: '/', action: 'virtual-create', targetType: 'virtual-learner' },
      { method: 'PUT', baseUrl: '/api/admin/virtual-learners', path: '/p1', action: 'virtual-update', targetType: 'virtual-learner' },
      { method: 'DELETE', baseUrl: '/api/admin/virtual-learners', path: '/p1', action: 'virtual-delete', targetType: 'virtual-learner' },
      { method: 'POST', baseUrl: '/api/admin/virtual-learners', path: '/p1/draft-stories', action: 'virtual-story-generate', targetType: 'virtual-learner' },
      { method: 'POST', baseUrl: '/api/admin/virtual-learners', path: '/p1/generate-story', action: 'virtual-story-generate', targetType: 'virtual-learner' },
      { method: 'PUT', baseUrl: '/api/admin/virtual-learners', path: '/p1/stories/0', action: 'virtual-story-update', targetType: 'virtual-learner' },
      { method: 'DELETE', baseUrl: '/api/admin/virtual-learners', path: '/p1/stories/0', action: 'virtual-story-delete', targetType: 'virtual-learner' },
      { method: 'POST', baseUrl: '/api/admin/virtual-learners', path: '/p1/start-session', action: 'virtual-session-start', targetType: 'virtual-session' },
      { method: 'POST', baseUrl: '/api/admin/virtual-learners', path: '/p1/start-blackbox-session', action: 'virtual-session-start', targetType: 'virtual-session' },
      { method: 'DELETE', baseUrl: '/api/admin/virtual-learners', path: '/sessions/s1', action: 'virtual-session-delete', targetType: 'virtual-session' },
      { method: 'POST', baseUrl: '/api/admin/virtual-learners', path: '/sessions/reclaim-stale', action: 'virtual-session-stale-reclaim', targetType: 'virtual-session' },
      { method: 'POST', baseUrl: '/api/admin/virtual-learners', path: '/sessions/terminate', action: 'virtual-session-batch-terminate', targetType: 'virtual-session' }
    ];

    for (const c of cases) {
      create.mockClear();
      const req = createRequest({
        method: c.method,
        baseUrl: c.baseUrl,
        path: c.path,
        originalUrl: `${c.baseUrl}${c.path}`,
        params: { id: 'p1' }
      });
      const res = createResponse();
      adminAuditMiddleware(req, res, jest.fn());
      res.emit('finish');

      expect(create).toHaveBeenCalledTimes(1);
      const data = create.mock.calls[0][0].data;
      expect(data.action).toBe(c.action);
      expect(data.targetType).toBe(c.targetType);
    }
  });

  it('虚拟人删除路径不误吞会话删除（/:id 与 /sessions/:sessionId 语义区分）', () => {
    const profileReq = createRequest({
      method: 'DELETE',
      baseUrl: '/api/admin/virtual-learners',
      path: '/p1',
      originalUrl: '/api/admin/virtual-learners/p1',
      params: { id: 'p1' }
    });
    const profileRes = createResponse();
    adminAuditMiddleware(profileReq, profileRes, jest.fn());
    profileRes.emit('finish');
    expect(create.mock.calls[0][0].data.action).toBe('virtual-delete');

    create.mockClear();
    const sessionReq = createRequest({
      method: 'DELETE',
      baseUrl: '/api/admin/virtual-learners',
      path: '/sessions/s1',
      originalUrl: '/api/admin/virtual-learners/sessions/s1',
      params: { id: 's1' }
    });
    const sessionRes = createResponse();
    adminAuditMiddleware(sessionReq, sessionRes, jest.fn());
    sessionRes.emit('finish');
    expect(create.mock.calls[0][0].data.action).toBe('virtual-session-delete');
  });

  it('增强层 before/after 中的敏感字段在序列化时被脱敏', () => {
    const req = createRequest({
      method: 'PUT',
      baseUrl: '/api/admin/api-config',
      path: '/',
      originalUrl: '/api/admin/api-config/'
    });
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    setAuditAction(res, 'api-config-update', { targetType: 'api-config' });
    setAuditBefore(res, { apiUrl: 'https://old.example/v1', apiKey: 'sk-old-secret-key' });
    setAuditAfter(res, { apiUrl: 'https://new.example/v1', apiKey: 'sk-new-secret-key', defaultModel: 'gpt-4o' });
    res.emit('finish');

    const data = create.mock.calls[0][0].data;
    expect(data.action).toBe('api-config-update');
    expect(JSON.parse(data.beforeJson)).toEqual({ apiUrl: 'https://old.example/v1', apiKey: '[REDACTED]' });
    expect(JSON.parse(data.afterJson)).toEqual({
      apiUrl: 'https://new.example/v1',
      apiKey: '[REDACTED]',
      defaultModel: 'gpt-4o'
    });
  });

  it('res.locals.audit 增强信息合并进同一条记录', () => {
    const req = createRequest({
      method: 'PATCH',
      baseUrl: '/api/admin/users',
      path: '/u1/role',
      originalUrl: '/api/admin/users/u1/role',
      params: { id: 'u1' }
    });
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    setAuditAction(res, 'user-role-change', { targetType: 'user', targetId: 'u1' });
    setAuditBefore(res, { id: 'u1', role: 'user', isAdmin: false });
    setAuditAfter(res, { id: 'u1', role: 'admin', isAdmin: true });
    res.emit('finish');

    const data = create.mock.calls[0][0].data;
    expect(data.action).toBe('user-role-change');
    expect(data.targetType).toBe('user');
    expect(data.targetId).toBe('u1');
    expect(data.beforeJson).toBe(JSON.stringify({ id: 'u1', role: 'user', isAdmin: false }));
    expect(data.afterJson).toBe(JSON.stringify({ id: 'u1', role: 'admin', isAdmin: true }));
  });

  it('审计写库失败仅告警，不影响主流程', () => {
    create.mockRejectedValueOnce(new Error('db down'));
    const req = createRequest();
    const res = createResponse();
    adminAuditMiddleware(req, res, jest.fn());
    expect(() => res.emit('finish')).not.toThrow();

    return Promise.resolve().then(() => {
      // fire-and-forget 的 rejection 已被 catch 吞掉（无未处理拒绝即通过）
    });
  });

  it('低频接口也映射为语义动作（投影令牌 / 开始学习 / 自动驾驶停止 / 卡派生）', () => {
    const cases: Array<[string, string, string]> = [
      ['POST', '/api/admin/virtual-learners/p1/projection-token', 'virtual-projection-token'],
      ['POST', '/api/admin/virtual-learners/sessions/s1/start-learning', 'virtual-session-start-learning'],
      ['POST', '/api/admin/virtual-learners/sessions/s1/autopilot/stop', 'virtual-session-autopilot-stop'],
      // 批量新建端点 2026-10-25 退役（建号只在卡库），改由卡派生覆盖「批量建实例」这条动作
      ['POST', '/api/admin/virtual-learners/cards/clone', 'virtual-card-clone'],
      // 子资源前缀收口后，审计匹配的是 rewrite 之后的 canonical 路径
      ['POST', '/api/admin/prompts/ops/run-eval', 'prompt-eval-run'],
      ['POST', '/api/admin/prompts/lab/compile-core', 'prompt-compile-core'],
      ['PATCH', '/api/admin/models/providers/p1', 'model-provider-update'],
    ];
    for (const [method, originalUrl, action] of cases) {
      create.mockClear();
      const req = createRequest({ method, baseUrl: '', path: originalUrl, originalUrl, params: {} });
      const res = createResponse();
      adminAuditMiddleware(req, res, jest.fn());
      res.emit('finish');
      expect(create.mock.calls[0][0].data.action).toBe(action);
    }
  });
});
