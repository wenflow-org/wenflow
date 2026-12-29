import type { NextFunction, Request, Response } from 'express'
import { DASHBOARD_READ_PATHS, projectionAccessPolicy } from '../projection-access.middleware'
import { getRequiredSyntheticCapability } from '../synthetic-projection.middleware'

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }))
jest.mock('../../core/simulation-clock-resolver', () => ({
  __esModule: true,
  resolveSessionSimulatedNow: jest.fn(async () => null),
}))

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
    },
  }
  return response
}

function runPolicy(path: string, method = 'GET', projectionOverrides: Record<string, unknown> = {}) {
  const req = {
    method,
    path,
    user: {
      userId: 'target-user',
      email: 'target-user@projection.local',
      projection: {
        active: true,
        targetUserId: 'target-user',
        grantSource: 'access-grant',
        scope: 'dashboard',
        ...projectionOverrides,
      },
    },
  } as unknown as Request
  const res = createResponse()
  const next = jest.fn()
  projectionAccessPolicy({ dashboardReadPaths: DASHBOARD_READ_PATHS })(
    req,
    res as unknown as Response,
    next as unknown as NextFunction,
  )
  return { res, next }
}

/**
 * D6-05（2026-12-29 审计）：access-grant 的 dashboard 范围只放行 dashboardReadPaths，
 * 此前学习台真实在用的 /goals、/schedule/today、/concept-graph、/paths/overview、
 * /paths/:pathId/generation-status、/paths/:pathId/replan-snapshots、/tasks/:taskId、
 * /achievements/all 等静默 403。白名单已收敛到 DASHBOARD_READ_PATHS 单源。
 */
describe('access-grant 学习台只读白名单（D6-05）', () => {
  it.each([
    // /api/learning
    '/stats',
    '/paths',
    '/paths/overview',
    '/paths/path-1',
    '/paths/path-1/generation-status',
    '/paths/path-1/replan-snapshots',
    '/goals',
    '/schedule/today',
    '/concept-graph',
    '/tasks/task-1',
    // /api/achievements
    '/all',
    // /api/state
    '/current',
    '/trends',
    '/warnings',
    // /api/adaptive-guidance
    '/copy',
    // /api/users
    '/me',
    '/me/learner-center',
    '/me/sessions',
    // /api/ai-teaching
    '/sessions/active',
    '/sessions/history',
    '/sessions/session-1/detail',
    '/tasks/task-1/evaluation/latest',
    '/review/plan',
    '/review/due',
    '/retention/probes/due',
  ])('GET %s 放行（不再静默 403）', (path) => {
    const { res, next } = runPolicy(path)
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(200)
  })

  it('只读视角下写方法仍被拒（白名单只放宽 GET/HEAD/OPTIONS）', () => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      const { res, next } = runPolicy('/paths', method)
      expect(next).not.toHaveBeenCalled()
      expect(res.statusCode).toBe(403)
    }
  })

  it('白名单外的端点仍拒绝（不放宽账户/开发者/管理端接口）', () => {
    for (const path of ['/me/agent-logs', '/me/agent-logs/export', '/me/deactivate', '/admin/users']) {
      const { res, next } = runPolicy(path)
      expect(next).not.toHaveBeenCalled()
      expect(res.statusCode).toBe(403)
      expect(res.body).toMatchObject({
        success: false,
        error: { message: expect.stringContaining('学习台视角') },
      })
    }
  })

  it('full 范围不受 dashboard 白名单约束', () => {
    const { next } = runPolicy('/me/agent-logs', 'GET', { scope: 'full' })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('synthetic token 不走 access-grant 白名单（由 synthetic 规则表单独裁决）', () => {
    const { next } = runPolicy('/anything', 'GET', { grantSource: 'synthetic' })
    expect(next).toHaveBeenCalledTimes(1)
  })

  /* 与 synthetic 学习台口径对拍：synthetic 允许的 dashboard:read / path:read 只读端点，
     access-grant 的 dashboard 白名单必须同样放行，避免同一「学习台视角」两套投影行为分叉。 */
  it('synthetic 允许的学习台只读端点，access-grant 白名单全部覆盖', () => {
    const mounts = [
      '/api/learning',
      '/api/achievements',
      '/api/state',
      '/api/adaptive-guidance',
      '/api/users',
      '/api/ai-teaching',
    ]
    const syntheticReadEndpoints = [
      '/api/learning/paths',
      '/api/learning/stats',
      '/api/learning/schedule/today',
      '/api/learning/paths/path-1',
      '/api/learning/paths/path-1/generation-status',
      '/api/users/me/sessions',
      '/api/state/current',
      '/api/state/trends',
      '/api/state/warnings',
      '/api/adaptive-guidance/copy',
      '/api/achievements/all',
      '/api/ai-teaching/review/plan',
      '/api/ai-teaching/review/due',
      '/api/ai-teaching/retention/probes/due',
      '/api/ai-teaching/tasks/task-1/evaluation/latest',
    ]
    for (const fullPath of syntheticReadEndpoints) {
      expect(['dashboard:read', 'path:read']).toContain(getRequiredSyntheticCapability('GET', fullPath))
      const mount = mounts.find((candidate) => fullPath.startsWith(`${candidate}/`))
      expect(mount).toBeDefined()
      const relativePath = fullPath.slice(mount!.length)
      const { next } = runPolicy(relativePath)
      expect(next).toHaveBeenCalledTimes(1)
    }
  })
})
