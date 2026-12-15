import type { NextFunction, Request, Response } from 'express'
import { enforceSyntheticProjectionAccess, getRequiredSyntheticCapability } from '../synthetic-projection.middleware'
import prisma from '../../config/database'

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_sessions: { findUnique: jest.fn() },
    learning_paths: { findUnique: jest.fn() }
  }
}))

interface MockResponse {
  statusCode: number
  body: unknown
  status(code: number): MockResponse
  json(body: unknown): MockResponse
}

function response(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: null,
    status(code: number) { this.statusCode = code; return this },
    json(body: unknown) { this.body = body; return this }
  }
  return res
}

async function invokeEnforce(req: Record<string, unknown>, res: MockResponse, next: jest.Mock) {
  await enforceSyntheticProjectionAccess(
    req as unknown as Request,
    res as unknown as Response,
    next as unknown as NextFunction,
  )
}

describe('synthetic projection access', () => {
  it('映射普通用户 API 到最小 capability', () => {
    expect(getRequiredSyntheticCapability('POST', '/api/goal-conversation/abc/reply')).toBe('goal:write')
    expect(getRequiredSyntheticCapability('GET', '/api/learning/paths/path-1')).toBe('path:read')
    // 失败恢复：真人页面的「重试 / 补跑阶段设计」按钮
    expect(getRequiredSyntheticCapability('GET', '/api/learning/paths/path-1/generation-status')).toBe('path:read')
    expect(getRequiredSyntheticCapability('PATCH', '/api/learning/paths/path-1/retry')).toBe('path:write')
    expect(getRequiredSyntheticCapability('POST', '/api/learning/paths/path-1/retry-stage-design')).toBe('path:write')
    expect(getRequiredSyntheticCapability('POST', '/api/learning/paths/path-1/replan')).toBeNull()
    expect(getRequiredSyntheticCapability('POST', '/api/ai-teaching/sessions/s1/messages')).toBe('teaching:write')
    expect(getRequiredSyntheticCapability('POST', '/api/ai-teaching/tasks/t1/extension-session')).toBe('teaching:write')
    expect(getRequiredSyntheticCapability('GET', '/api/ai-teaching/sessions/s1/detail')).toBe('teaching:write')
    expect(getRequiredSyntheticCapability('GET', '/api/admin/users')).toBeNull()
    // 全流程 VL：课后回学习台读同一组只读接口
    expect(getRequiredSyntheticCapability('GET', '/api/learning/paths')).toBe('dashboard:read')
    expect(getRequiredSyntheticCapability('GET', '/api/learning/stats')).toBe('dashboard:read')
    expect(getRequiredSyntheticCapability('GET', '/api/users/me/sessions?limit=20')).toBe('dashboard:read')
    expect(getRequiredSyntheticCapability('GET', '/api/state/current')).toBe('dashboard:read')
    expect(getRequiredSyntheticCapability('GET', '/api/ai-teaching/review/plan')).toBe('dashboard:read')
    expect(getRequiredSyntheticCapability('GET', '/api/ai-teaching/retention/probes/due')).toBe('dashboard:read')
    expect(getRequiredSyntheticCapability('GET', '/api/ai-teaching/tasks/t1/evaluation/latest')).toBe('dashboard:read')
    expect(getRequiredSyntheticCapability('GET', '/api/adaptive-guidance/copy')).toBe('dashboard:read')
    expect(getRequiredSyntheticCapability('GET', '/api/achievements/all')).toBe('dashboard:read')
  })

  it('默认拒绝 synthetic token 访问未列入白名单的认证接口', async () => {
    const req = {
      method: 'GET',
      originalUrl: '/api/users/me',
      user: { projection: { grantSource: 'synthetic', capabilities: ['goal:write'] } }
    }
    const res = response()
    const next = jest.fn()

    await invokeEnforce(req, res, next)

    expect(res.statusCode).toBe(403)
    expect(next).not.toHaveBeenCalled()
  })

  it('仅在 token 拥有所需 capability 且实验与资源匹配时放行', async () => {
    // eslint-disable-next-line no-extra-semi -- 行首分号是 ASI 保护
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue({
      id: 'vs1',
      userId: 'u1',
      virtualProfileId: 'p1',
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
        blackbox: { control: { conversationId: 'g1' } }
      })
    })
    const req = {
      method: 'POST',
      originalUrl: '/api/goal-conversation/g1/reply',
      user: { projection: {
        grantSource: 'synthetic',
        capabilities: ['goal:write'],
        virtualSessionId: 'vs1',
        targetUserId: 'u1',
        sourceProfileId: 'p1',
        experimentId: 'exp1',
        runId: 'run1'
      } }
    }
    const res = response()
    const next = jest.fn()

    await invokeEnforce(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
  })

  it('拒绝访问当前实验控制面之外的资源', async () => {
    // eslint-disable-next-line no-extra-semi -- 行首分号是 ASI 保护
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue({
      id: 'vs1',
      userId: 'u1',
      virtualProfileId: 'p1',
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
        blackbox: { control: { conversationId: 'g1' } }
      })
    })
    const req = {
      method: 'POST',
      originalUrl: '/api/goal-conversation/other/reply',
      user: { projection: {
        grantSource: 'synthetic', capabilities: ['goal:write'], virtualSessionId: 'vs1',
        targetUserId: 'u1', sourceProfileId: 'p1', experimentId: 'exp1', runId: 'run1'
      } }
    }
    const res = response()
    const next = jest.fn()

    await invokeEnforce(req, res, next)

    expect(res.statusCode).toBe(403)
    expect(next).not.toHaveBeenCalled()
  })

  it('允许尚未创建 conversation 的 Goal start', async () => {
    // eslint-disable-next-line no-extra-semi -- 行首分号是 ASI 保护
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue({
      id: 'vs1',
      userId: 'u1',
      virtualProfileId: 'p1',
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
        blackbox: { control: {} }
      })
    })
    const req = {
      method: 'POST',
      originalUrl: '/api/goal-conversation/start',
      user: { projection: {
        grantSource: 'synthetic', capabilities: ['goal:write'], virtualSessionId: 'vs1',
        targetUserId: 'u1', sourceProfileId: 'p1', experimentId: 'exp1', runId: 'run1'
      } }
    }
    const res = response()
    const next = jest.fn()

    await invokeEnforce(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
  })
})

describe('全流程 VL：当前路径完成后读取另一条路径', () => {
  it('同目标用户的路径详情只读放行；其他用户的路径仍拒绝', async () => {
    // eslint-disable-next-line no-extra-semi -- 行首分号是 ASI 保护
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue({
      id: 'vs1', userId: 'u1', virtualProfileId: 'p1',
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
        blackbox: { control: { learningPathId: 'old-path' } }
      })
    })
    // eslint-disable-next-line no-extra-semi -- 行首分号是 ASI 保护
    ;(prisma.learning_paths.findUnique as jest.Mock).mockResolvedValue({ userId: 'u1' })
    const req = {
      method: 'GET',
      originalUrl: '/api/learning/paths/next-path',
      user: { projection: {
        grantSource: 'synthetic', capabilities: ['path:read'], virtualSessionId: 'vs1',
        targetUserId: 'u1', sourceProfileId: 'p1', experimentId: 'exp1', runId: 'run1'
      } }
    }
    const res = response()
    const next = jest.fn()
    await invokeEnforce(req, res, next)
    expect(next).toHaveBeenCalledTimes(1)

    // eslint-disable-next-line no-extra-semi -- 行首分号是 ASI 保护
    ;(prisma.learning_paths.findUnique as jest.Mock).mockResolvedValue({ userId: 'other-user' })
    const denied = response()
    const deniedNext = jest.fn()
    await invokeEnforce(req, denied, deniedNext)
    expect(denied.statusCode).toBe(403)
    expect(deniedNext).not.toHaveBeenCalled()
  })
})
