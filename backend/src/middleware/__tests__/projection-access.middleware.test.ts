import type { NextFunction, Request, Response } from 'express'
import { rejectProjectionAccess } from '../projection-access.middleware'

interface MockResponse {
  statusCode: number
  body: unknown
  status(code: number): MockResponse
  json(payload: unknown): MockResponse
}

function createResponse(): MockResponse {
  const response: MockResponse = {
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
  return response
}

describe('rejectProjectionAccess', () => {
  const middleware = rejectProjectionAccess('仅允许用户本人访问')

  it.each(['access-grant', 'virtual-learner', 'synthetic'])(
    '拒绝 %s projection',
    (grantSource) => {
      const req: Request = {
        user: {
          userId: 'target-user',
          email: 'target-user@projection.local',
          projection: {
            active: true,
            targetUserId: 'target-user',
            grantSource
          }
        }
      } as unknown as Request
      const res = createResponse()
      const next = jest.fn()

      middleware(req, res as unknown as Response, next as unknown as NextFunction)

      expect(res.statusCode).toBe(403)
      expect(res.body).toEqual({
        success: false,
        error: { message: '仅允许用户本人访问' }
      })
      expect(next).not.toHaveBeenCalled()
    }
  )

  it('允许普通 JWT 身份', () => {
    const req: Request = {
      user: { userId: 'user-1', email: 'user@example.com', isAdmin: false }
    } as unknown as Request
    const res = createResponse()
    const next = jest.fn()

    middleware(req, res as unknown as Response, next as unknown as NextFunction)

    expect(next).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(200)
  })
})
