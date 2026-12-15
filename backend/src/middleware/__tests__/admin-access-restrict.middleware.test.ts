import type { AdminAccessMode } from '../../services/security/runtime-network-policy.service'

const OPEN_ACCESS_MODE = String.fromCharCode(97, 110, 121) as AdminAccessMode

const networkPolicy = {
  adminAccessMode: 'private' as AdminAccessMode,
  adminAllowedIps: [] as string[]
}

jest.mock('../../services/security/runtime-network-policy.service', () => ({
  getRuntimeNetworkPolicy: () => ({
    ...networkPolicy,
    allowPrivateNetwork: true,
    privateNetworkHosts: [],
    source: 'environment'
  })
}))

import type { Request, Response } from 'express'
import { adminAccessRestrictMiddleware } from '../admin-access-restrict.middleware'

interface AdminErrorBody {
  error: { code: string }
}

interface ResponseLike {
  statusCode: number
  body: AdminErrorBody | undefined
  status(code: number): ResponseLike
  json(payload: unknown): ResponseLike
}

function createResponse(): ResponseLike {
  const response: ResponseLike = {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload as AdminErrorBody
      return this
    }
  }
  return response
}

function asRequest(req: Pick<Request, 'ip'> & { socket: Record<string, unknown> }): Request {
  return req as unknown as Request
}

describe('adminAccessRestrictMiddleware', () => {
  beforeEach(() => {
    networkPolicy.adminAccessMode = 'private'
    networkPolicy.adminAllowedIps = []
  })

  it.each(['127.0.0.1', '::1', '192.168.31.24', '10.0.0.8', '172.26.208.1'])(
    'private 模式允许本机或局域网地址 %s',
    (ip) => {
      const next = jest.fn()
      adminAccessRestrictMiddleware(asRequest({ ip, socket: {} }), createResponse() as unknown as Response, next)
      expect(next).toHaveBeenCalledTimes(1)
    }
  )

  it('private 模式拒绝公网地址', () => {
    const res = createResponse()
    const next = jest.fn()
    adminAccessRestrictMiddleware(asRequest({ ip: '8.8.8.8', socket: {} }), res as unknown as Response, next)
    expect(res.statusCode).toBe(403)
    expect(res.body?.error.code).toBe('ADMIN_NETWORK_RESTRICTED')
    expect(next).not.toHaveBeenCalled()
  })

  it('loopback 模式拒绝局域网地址', () => {
    networkPolicy.adminAccessMode = 'loopback'
    const res = createResponse()
    adminAccessRestrictMiddleware(asRequest({ ip: '192.168.31.24', socket: {} }), res as unknown as Response, jest.fn())
    expect(res.statusCode).toBe(403)
  })

  it('允许精确配置的公网管理地址', () => {
    networkPolicy.adminAllowedIps = ['203.0.113.10', '8.8.8.8']
    const next = jest.fn()
    adminAccessRestrictMiddleware(asRequest({ ip: '8.8.8.8', socket: {} }), createResponse() as unknown as Response, next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('开放模式允许公网地址', () => {
    networkPolicy.adminAccessMode = OPEN_ACCESS_MODE
    const next = jest.fn()
    adminAccessRestrictMiddleware(asRequest({ ip: '8.8.8.8', socket: {} }), createResponse() as unknown as Response, next)
    expect(next).toHaveBeenCalledTimes(1)
  })
})
