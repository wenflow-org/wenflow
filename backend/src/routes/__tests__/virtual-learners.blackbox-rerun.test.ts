const mockPrisma = {
  virtual_sessions: {
    findUnique: jest.fn(),
    create: jest.fn()
  },
  virtual_learner_profiles: {
    findUnique: jest.fn(),
    update: jest.fn()
  }
}
const mockCreateExperimentState = jest.fn()

jest.mock('../../config/database', () => ({ __esModule: true, default: mockPrisma }))
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}))
jest.mock('../../modules/virtual-lab/coordinators/simulation.coordinator', () => ({ __esModule: true, default: {} }))
jest.mock('../../gateway', () => ({ getGateway: jest.fn(() => ({})) }))
jest.mock('../../skills/simulation-persona-designer', () => ({ virtualLearnerPersonaDesignerDefinition: {} }))
jest.mock('../../skills/simulation-scenario-designer', () => ({ virtualLearnerScenarioDesignerDefinition: {} }))
jest.mock('../../skills', () => ({ executeSkill: jest.fn() }))
jest.mock('../../services/learning/learning.service', () => ({ __esModule: true, default: {} }))
jest.mock('../../services/ai-teaching/TeachingSessionRepository', () => ({ teachingSessionRepository: {} }))
jest.mock('../../utils/projection-token', () => ({
  signProjectionToken: jest.fn(),
  verifyProjectionToken: jest.fn()
}))
jest.mock('../../modules/virtual-lab/blackbox-runner', () => ({
  __esModule: true,
  default: { createExperimentState: mockCreateExperimentState }
}))
jest.mock('../../modules/virtual-lab/session-mode', () => ({ assertAssistedSessionMode: jest.fn() }))

import router from '../../modules/virtual-lab/routes/virtual-learners'
import { toErrorPayload } from '../../core/app-error'

interface RouterLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean>
    stack: Array<{ handle: (...args: unknown[]) => unknown }>
  }
}

interface MockResponse {
  status: jest.Mock
  json: jest.Mock
  next: (err?: unknown) => void
}

function getPostHandler(path: string) {
  const layer = (router as unknown as { stack: RouterLayer[] }).stack.find((item) => item.route?.path === path && item.route?.methods?.post)
  if (!layer?.route) throw new Error(`Route not found: ${path}`)
  const handle = layer.route.stack[layer.route.stack.length - 1].handle
  return (req: unknown, res: { next: (err?: unknown) => void }) => handle(req, res, res.next)
}

function createResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn(), next: () => undefined }
  res.status.mockReturnValue(res)
  res.json.mockReturnValue(res)
  res.next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false)
      res.status(payload.status).json(payload.body)
    }
  }
  return res
}

describe('POST blackbox-rerun', () => {
  const actorProfile = { profile: { role: '快照角色' }, learningGoal: '快照目标' }
  const runtimeSnapshot = {
    capturedAt: '2026-07-17T08:00:00.000Z',
    routingUserId: 'admin-original',
    actorProfile,
    story: null,
    frictionBudget: 'high',
    simulatorPrompts: { goal: 'goal prompt', teaching: 'learn prompt' },
    simulators: {
      goal: {
        temperature: 0.2,
        maxTokens: 1200,
        route: {
          providerId: 'provider-1', credentialFingerprint: 'hash-1', endpoint: 'https://example.test/v1', model: 'model-1'
        }
      },
      teaching: {
        temperature: 0.3,
        maxTokens: 800,
        route: {
          providerId: 'provider-1', credentialFingerprint: 'hash-1', endpoint: 'https://example.test/v1', model: 'model-1'
        }
      }
    }
  }

  beforeEach(() => {
    jest.clearAllMocks()
    mockPrisma.virtual_learner_profiles.findUnique.mockResolvedValue({
      id: 'profile-1',
      userId: 'user-1',
      profile: JSON.stringify({ role: '后来修改的画像', storyPool: [{ id: '', title: '' }] }),
      learningGoal: '后来修改的目标',
      knownConcepts: '[]',
      struggleConcepts: '[]',
      personalityTraits: '{}'
    })
    mockCreateExperimentState.mockImplementation(async (input: {
      experimentId?: string
      parentRunId?: string
      experimentSnapshotOverride?: Record<string, unknown>
    }) => ({
      experiment: {
        experimentId: input.experimentId,
        runId: 'run-new',
        parentRunId: input.parentRunId,
        mode: 'blackbox-api'
      },
      experimentSnapshot: input.experimentSnapshotOverride,
      blackbox: { publicTrace: [], control: {}, refereeTrace: [], learnerPrivateState: {}, learnerPrivateStateTrace: [] }
    }))
    mockPrisma.virtual_sessions.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data }))
  })

  it('仅终态源 Run 使用完整快照创建新 lineage，忽略请求中的摩擦覆盖', async () => {
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({
      id: 'source-session',
      virtualProfileId: 'profile-1',
      status: 'completed',
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp-1', runId: 'run-1' },
        experimentSnapshot: runtimeSnapshot
      })
    })
    const handler = getPostHandler('/sessions/:sessionId/blackbox-rerun')
    const res = createResponse()

    await handler({
      params: { sessionId: 'source-session' },
      user: { userId: 'admin-new' },
      body: { frictionBudget: 'none' }
    }, res)

    expect(mockCreateExperimentState).toHaveBeenCalledWith({
      operatorId: 'admin-new',
      actorProfile,
      story: null,
      frictionBudget: 'high',
      experimentId: 'exp-1',
      parentRunId: 'run-1',
      experimentSnapshotOverride: runtimeSnapshot
    })
    expect(mockPrisma.virtual_learner_profiles.update).not.toHaveBeenCalled()
    expect(mockPrisma.virtual_sessions.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        virtualProfileId: 'profile-1',
        status: 'created',
        currentStage: 'goal',
        logs: '[]'
      })
    })
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      data: expect.objectContaining({
        experiment: expect.objectContaining({
          experimentId: 'exp-1',
          runId: 'run-new',
          parentRunId: 'run-1'
        })
      })
    }))
  })

  it('triage 快照默认拒绝重跑；显式 allowTriageStory=true 才放行（golden-eval / 手工评测）', async () => {
    const triageSnapshot = {
      ...runtimeSnapshot,
      story: { title: '分诊故事', goalSeed: { expectPlan: false } },
    }
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({
      id: 'triage-session',
      virtualProfileId: 'profile-1',
      status: 'completed',
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp-1', runId: 'run-1' },
        experimentSnapshot: triageSnapshot
      })
    })
    const handler = getPostHandler('/sessions/:sessionId/blackbox-rerun')

    const denied = createResponse()
    await handler({
      params: { sessionId: 'triage-session' },
      user: { userId: 'admin-new' },
      body: {}
    }, denied)
    expect(denied.status).toHaveBeenCalledWith(400)
    expect(denied.json).toHaveBeenCalledWith({
      success: false,
      error: '这个故事是分诊守门样例，不会生成学习路径，不能作为普通实验运行',
      code: 'TRIAGE_STORY_NOT_RUNNABLE',
    })
    expect(mockPrisma.virtual_sessions.create).not.toHaveBeenCalled()

    const allowed = createResponse()
    await handler({
      params: { sessionId: 'triage-session' },
      user: { userId: 'admin-new' },
      body: { allowTriageStory: true }
    }, allowed)
    expect(mockPrisma.virtual_sessions.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        virtualProfileId: 'profile-1',
        status: 'created',
        currentStage: 'goal'
      })
    })
    expect(allowed.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      data: expect.objectContaining({
        experiment: expect.objectContaining({ experimentId: 'exp-1', runId: 'run-new' })
      })
    }))
  })

  it('旧 Run 缺少完整运行时快照时拒绝伪同配置重跑', async () => {
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({
      id: 'legacy-session',
      virtualProfileId: 'profile-1',
      status: 'failed',
      stageResults: JSON.stringify({
        experiment: { mode: 'blackbox-api', experimentId: 'exp-1', runId: 'run-1' },
        experimentSnapshot: { actorProfile, frictionBudget: 'high' }
      })
    })
    const handler = getPostHandler('/sessions/:sessionId/blackbox-rerun')
    const res = createResponse()

    await handler({
      params: { sessionId: 'legacy-session' },
      user: { userId: 'admin-new' },
      body: {}
    }, res)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        message: '旧实验缺少完整运行时快照，不能保证同配置重跑',
        code: 'CONFLICT',
        status: 409,
      },
    })
    expect(mockCreateExperimentState).not.toHaveBeenCalled()
    expect(mockPrisma.virtual_sessions.create).not.toHaveBeenCalled()
  })
})
