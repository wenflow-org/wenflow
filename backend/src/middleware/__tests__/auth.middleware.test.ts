export {}

process.env.JWT_SECRET = 'test-jwt-secret-with-at-least-thirty-two-characters'

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    users: {
      findUnique: jest.fn(async () => ({ deletedAt: null, tokenVersion: 0 }))
    },
    projection_access_grants: {
      findUnique: jest.fn(),
      update: jest.fn()
    }
  }
}))

jest.mock('../../utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn() }
}))

import type { Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { adminAuthMiddleware, authMiddleware, authWithProjectionGrant } from '../auth.middleware'
import { signSessionToken } from '../../utils/session-token'

interface TestResponse {
  statusCode: number
  body: unknown
  status(code: number): TestResponse
  json(payload: unknown): TestResponse
}

function createResponse(): Response & TestResponse {
  const response: TestResponse = {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload
      return this
    }
  }
  return response as unknown as Response & TestResponse
}

function createRequest(token: string): Request {
  return {
    headers: { authorization: `Bearer ${token}` }
  } as unknown as Request
}

describe('auth middleware session domains', () => {
  it('普通认证接受带 tokenVersion 的用户 Token 并建立用户会话上下文', async () => {
    const token = signSessionToken({ userId: 'user-1', email: 'user@example.com', tokenVersion: 0 }, 'user', '1h')
    const req = createRequest(token)
    const res = createResponse()
    const next = jest.fn()

    await authMiddleware(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(req.user).toEqual({
      userId: 'user-1',
      email: 'user@example.com',
      isAdmin: false,
      sessionType: 'user'
    })
  })

  it('普通认证拒绝无 tokenVersion 的 legacy 用户 Token（401）', async () => {
    const token = signSessionToken({ userId: 'user-1', email: 'user@example.com' }, 'user', '1h')
    const req = createRequest(token)
    const res = createResponse()
    const next = jest.fn()

    await authMiddleware(req, res, next)

    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('普通认证拒绝 Admin Bearer Token', async () => {
    const token = signSessionToken({
      userId: 'admin-1',
      email: 'admin@example.com',
      isAdmin: true
    }, 'admin', '1h')
    const req = createRequest(token)
    const res = createResponse()
    const next = jest.fn()

    await authMiddleware(req, res, next)

    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('Admin 认证拒绝普通用户 Bearer Token', async () => {
    const token = signSessionToken({ userId: 'user-1', email: 'user@example.com' }, 'user', '1h')
    const req = createRequest(token)
    const res = createResponse()
    const next = jest.fn()

    await adminAuthMiddleware(req, res, next)

    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it.each([
    ['GET', 'read-only', false, 403],
    ['GET', 'read-only', true, 200],
    ['POST', 'read-only', true, 403],
    ['DELETE', 'read-only', true, 403],
    ['POST', 'write-enabled', true, 200],
    ['POST', 'write-enabled', false, 403],
  ] as const)('%s 的 %s 授权（路由开放 %s）返回 %s', async (method, accessMode, enabled, status) => {
    const req = {
      headers: {}, method, path: '/test',
      user: { userId: 'user-1', projection: { active: true, grantSource: 'access-grant', scope: 'full', scopeDefinition: JSON.stringify({ accessMode }) } },
    } as unknown as Request
    const res = createResponse()
    const next = jest.fn()
    const middleware = enabled ? authWithProjectionGrant() : authMiddleware
    await middleware(req, res, next)
    expect(res.statusCode).toBe(status)
    expect(next).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
    if (status === 200) {
      await authMiddleware(req, res, next)
      expect(next).toHaveBeenCalledTimes(2)
    }
  })

  it('外层 Admin 认证建立上下文后，旧子路由的重复普通认证保持幂等', async () => {
    const req = {
      headers: {},
      user: {
        userId: 'admin-1',
        email: 'admin@example.com',
        isAdmin: true,
        sessionType: 'admin'
      }
    } as unknown as Request
    const res = createResponse()
    const next = jest.fn()

    await authMiddleware(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
  })
})

/**
 * 2026-12-09：`nbf` 位于未来的 Token 抛 NotBeforeError，其 name 不是 'JsonWebTokenError'，
 * 旧实现按 name 判类漏掉，落到 500「认证失败」。令牌类失败必须一律 401。
 */
describe('令牌失败状态码（NotBeforeError 回归）', () => {
  const secret = process.env.JWT_SECRET as string

  async function callWithToken(token: string) {
    const req = createRequest(token)
    const res = createResponse()
    const next = jest.fn()
    await authMiddleware(req, res, next)
    return { res, next }
  }

  it('nbf 在未来的用户 Token → 401，不是 500', async () => {
    const token = jwt.sign(
      { userId: 'user-1', type: 'user', nbf: Math.floor(Date.now() / 1000) + 600 },
      secret,
      { expiresIn: '10m', issuer: 'wenflow', audience: 'wenflow:user' }
    )
    const { res, next } = await callWithToken(token)
    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('nbf 在未来的 Admin Token 走 adminAuthMiddleware → 401，不是 500', async () => {
    const token = jwt.sign(
      { userId: 'admin-1', type: 'admin', isAdmin: true, nbf: Math.floor(Date.now() / 1000) + 600 },
      secret,
      { expiresIn: '10m', issuer: 'wenflow', audience: 'wenflow:admin' }
    )
    const req = createRequest(token)
    const res = createResponse()
    const next = jest.fn()
    await adminAuthMiddleware(req, res, next)
    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('过期 Token 仍是 401', async () => {
    const token = jwt.sign({ userId: 'user-1', type: 'user' }, secret, {
      expiresIn: -60, issuer: 'wenflow', audience: 'wenflow:user'
    })
    const { res } = await callWithToken(token)
    expect(res.statusCode).toBe(401)
  })
})

/** 投影 token 的 claim 校验失败必须回 401（而不是 500），且不得放行 next。 */
describe('x-projection-token 非法 claim → 401', () => {
  const secret = process.env.JWT_SECRET as string

  async function callWithProjection(token: string) {
    const req = { headers: { 'x-projection-token': token } } as unknown as Request
    const res = createResponse()
    const next = jest.fn()
    await authMiddleware(req, res, next)
    return { res, next }
  }

  it('type 非 projection 的签名 token → 401 且 next 未调用', async () => {
    const token = jwt.sign(
      { targetUserId: 'u1', issuedByAdminId: 'admin-1', type: 'user', scope: 'full' },
      secret,
      { expiresIn: '10m' }
    )
    const { res, next } = await callWithProjection(token)
    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('synthetic token 缺 capability → 401 且 next 未调用', async () => {
    const token = jwt.sign(
      {
        targetUserId: 'u1',
        issuedByAdminId: 'admin-1',
        sourceProfileId: 'p1',
        grantSource: 'synthetic',
        experimentId: 'exp-1',
        runId: 'run-1',
        scope: 'full',
        type: 'projection',
      },
      secret,
      { expiresIn: '10m' }
    )
    const { res, next } = await callWithProjection(token)
    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })
})
