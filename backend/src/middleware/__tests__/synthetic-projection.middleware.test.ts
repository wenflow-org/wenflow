import type { NextFunction, Request, Response } from 'express'
import { enforceSyntheticProjectionAccess, getRequiredSyntheticCapability, type SyntheticAugmentedRequest } from '../synthetic-projection.middleware'
import prisma from '../../config/database'
import { getSimulatedAsOf } from '../../core/clock'
import { resolveSessionSimulatedNow } from '../../core/simulation-clock-resolver'

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_sessions: { findUnique: jest.fn() },
    learning_paths: { findUnique: jest.fn() },
    virtual_learner_profiles: { findUnique: jest.fn() },
  }
}))
jest.mock('../../core/simulation-clock-resolver', () => ({
  __esModule: true,
  resolveSessionSimulatedNow: jest.fn(async () => null),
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

describe('单轨 blackbox-api：syntheticTopicPackId 与模拟时钟绑定', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(resolveSessionSimulatedNow as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({ profile: '{}' })
  })

  it('从 DB virtual_sessions.simulationConfig.topicPackId 注入可信 syntheticTopicPackId', async () => {
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue({
      id: 'vs1', userId: 'u1', virtualProfileId: 'p1', createdAt: new Date(),
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
        simulationConfig: { topicPackId: 'pack-draft-1' },
        blackbox: { control: {} }
      })
    })
    const req = {
      method: 'POST',
      originalUrl: '/api/goal-conversation/start',
      headers: {},
      user: { projection: {
        grantSource: 'synthetic', capabilities: ['goal:write'], virtualSessionId: 'vs1',
        targetUserId: 'u1', sourceProfileId: 'p1', experimentId: 'exp1', runId: 'run1'
      } }
    } as Record<string, unknown>
    const res = response()
    const next = jest.fn()
    await invokeEnforce(req, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect((req as unknown as SyntheticAugmentedRequest).syntheticTopicPackId).toBe('pack-draft-1')
  })

  it('启用日期模拟时绑定 resolveSessionSimulatedNow；有 X-Simulation-Clock-AsOf 则按头覆盖', async () => {
    const dbAsOf = new Date('2026-10-03T15:59:59.999Z')
    const headerAsOf = new Date('2026-10-04T15:59:59.999Z')
    ;(resolveSessionSimulatedNow as jest.Mock).mockResolvedValue(dbAsOf)
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue({
      id: 'vs1', userId: 'u1', virtualProfileId: 'p1', createdAt: new Date(),
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
        simulationClock: { enabled: true },
        blackbox: { control: {} }
      })
    })

    let seenDbClock: Date | null = null
    const next1 = jest.fn(() => { seenDbClock = getSimulatedAsOf() })
    await invokeEnforce({
      method: 'POST',
      originalUrl: '/api/goal-conversation/start',
      headers: {},
      user: { projection: {
        grantSource: 'synthetic', capabilities: ['goal:write'], virtualSessionId: 'vs1',
        targetUserId: 'u1', sourceProfileId: 'p1', experimentId: 'exp1', runId: 'run1'
      } }
    }, response(), next1)
    expect(next1).toHaveBeenCalledTimes(1)
    expect((seenDbClock as Date | null)?.toISOString()).toBe(dbAsOf.toISOString())

    let seenHeaderClock: Date | null = null
    const next2 = jest.fn(() => { seenHeaderClock = getSimulatedAsOf() })
    await invokeEnforce({
      method: 'POST',
      originalUrl: '/api/goal-conversation/start',
      headers: { 'x-simulation-clock-asof': headerAsOf.toISOString() },
      user: { projection: {
        grantSource: 'synthetic', capabilities: ['goal:write'], virtualSessionId: 'vs1',
        targetUserId: 'u1', sourceProfileId: 'p1', experimentId: 'exp1', runId: 'run1'
      } }
    }, response(), next2)
    expect(next2).toHaveBeenCalledTimes(1)
    expect((seenHeaderClock as Date | null)?.toISOString()).toBe(headerAsOf.toISOString())
  })

  it('未启用日期模拟时忽略伪造的 X-Simulation-Clock-AsOf 头', async () => {
    ;(resolveSessionSimulatedNow as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue({
      id: 'vs1', userId: 'u1', virtualProfileId: 'p1', createdAt: new Date(),
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
        simulationClock: { enabled: false },
        blackbox: { control: {} }
      })
    })
    let seenClock: Date | null = new Date(0)
    const next = jest.fn(() => { seenClock = getSimulatedAsOf() })
    await invokeEnforce({
      method: 'POST',
      originalUrl: '/api/goal-conversation/start',
      headers: { 'x-simulation-clock-asof': '2030-01-01T00:00:00.000Z' },
      user: { projection: {
        grantSource: 'synthetic', capabilities: ['goal:write'], virtualSessionId: 'vs1',
        targetUserId: 'u1', sourceProfileId: 'p1', experimentId: 'exp1', runId: 'run1'
      } }
    }, response(), next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(seenClock).toBeNull()
  })
})
