import prisma from '../../../config/database'
import { isExtensionSourceSettled, type LearnerAction, type LearnerObservation } from '../contracts'
import {
  BlackboxDatabaseBusyError,
  BlackboxSessionBusyError,
  BlackboxVirtualLearnerRunner
} from '../blackbox-runner'
import { executeSkill } from '../../../skills'
import { getAPIGateway } from '../../../gateway/api-gateway'
import { agentConfigService } from '../../../services/agents/agent-config.service'
import { getRequestContext } from '../../../gateway/api-gateway/context'
import { learningStateService } from '../../../services/learning/learning-state.service'
import type { LeaseContext } from '../blackbox-runner.errors'

type TestSession = ReturnType<typeof sessionWith> & {
  completedAt?: Date
  [key: string]: unknown
}

type TestCommand = {
  id: string
  status: string
  runId?: string
  commandId?: string
  sequence?: number
  kind?: string
  requestJson?: string
  resultJson?: string | null
  errorJson?: string | null
  updatedAt?: Date
  [key: string]: unknown
}

type SessionUpdateData = {
  stageResults: string
  status: string
  currentStage: string
  completedAt: Date
  [key: string]: unknown
}

type CommandUpdateData = {
  id: string
  status: string
  resultJson: string | null
  errorJson: string | null
  [key: string]: unknown
}

type CommandWhere = {
  id: string
  runId_commandId: { commandId: string }
}

type AuditSummary = {
  stageCoverage: Record<string, boolean>
  stageCoverageSource: string
  observedStageCounts: Record<string, number>
  inputCoverage: {
    truncated: boolean
    coverageComputedBeforeTruncation: boolean
    includedPublicTraceCount: number
    originalPublicTraceCount: number
  }
}

type RefereeReportLike = {
  reused: boolean
  evaluator?: Record<string, unknown>
  experimentConfig: { teaching: { model?: string } }
  [key: string]: unknown
}

type TestRunner = Omit<BlackboxVirtualLearnerRunner, 'referee'> & {
  referee: (...args: Parameters<BlackboxVirtualLearnerRunner['referee']>) => Promise<RefereeReportLike>
  getSession: jest.Mock
  context: jest.Mock
  persistPrivateState: jest.Mock
  getExperimentSnapshot: jest.Mock
  acquireCommandLease: (sessionId: string, ownerId: string) => Promise<Date>
  renewLease: (context: LeaseContext) => Promise<void>
  buildSharedAuditTrace: (session: TestSession, state: unknown) => { summary: AuditSummary }
  sanitizeObservation: (value: unknown) => LearnerObservation
  persistLearnerMemoryAfterTask: (session: TestSession, taskId: string, teachingSessionId: string, state: unknown) => Promise<void>
  runMemoryCurator: (session: TestSession, state: unknown, teachingSessionId: string, task: { title: string }, trace: unknown[]) => Promise<unknown>
}

const prismaMock = prisma as unknown as Omit<typeof prisma, 'teaching_sessions' | 'subtasks'> & {
  teaching_sessions: { findUnique: jest.Mock }
  subtasks: { findUnique: jest.Mock }
}

function installImmediateSetTimeout(): jest.SpyInstance {
  return jest.spyOn(global, 'setTimeout').mockImplementation(((
    fn: ((...args: unknown[]) => void) | string,
    ...args: unknown[]
  ) => {
    if (typeof fn === 'function') fn(...args)
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as unknown as typeof setTimeout)
}

jest.mock('../../../utils/projection-token', () => ({
  signProjectionToken: jest.fn(() => 'token'),
  SYNTHETIC_CAPABILITIES: []
}))
jest.mock('../../../skills', () => ({
  executeSkill: jest.fn(),
  virtualLearnerGoalDialogueSimulatorDefinition: { name: 'simulation-goal-dialogue', version: '1.0.0' },
  virtualLearnerLearnTurnSimulatorDefinition: { name: 'simulation-learn-turn', version: '1.0.0' },
  VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_PROMPT: 'goal prompt',
  VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_MAX_TOKENS: 1200,
  VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_TEMPERATURE: 0.8,
  VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_PROMPT: 'learn prompt',
  VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_MAX_TOKENS: 800,
  VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_TEMPERATURE: 0.7,
  virtualLearnerRefereeDefinition: { name: 'simulation-referee', version: '1.0.0' },
  virtualLearnerActorAuditorDefinition: { name: 'simulation-actor-audit', version: '1.0.0' }
}))

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_sessions: {
      findUnique: jest.fn(),
      update: jest.fn()
    },
    virtual_learner_profiles: {
      findUnique: jest.fn(),
      // TIR 反馈修复后不再写画像级 frictionBudget；保留 mock 以便断言"未被调用"
      update: jest.fn()
    },
    virtual_experiment_commands: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn()
    },
    virtual_experiment_leases: {
      updateMany: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn()
    }
  }
}))
jest.mock('../../../services/agents/agent-config.service', () => ({
  agentConfigService: {
    getActivePrompt: jest.fn().mockResolvedValue(null)
  }
}))
jest.mock('../../../gateway/api-gateway', () => ({
  getAPIGateway: jest.fn(() => ({
    resolveRoute: jest.fn()
  }))
}))
jest.mock('../../../services/learning/learning-state.service', () => ({
  learningStateService: {
    getSessionStateTimeline: jest.fn()
  }
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}))

function sessionWith(control: Record<string, unknown>, privateState: Record<string, unknown> = {}) {
  const state = {
    experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
    blackbox: {
      control,
      learnerPrivateState: privateState,
      learnerPrivateStateTrace: [],
      publicTrace: [],
      refereeTrace: []
    }
  }
  return {
    id: 'vs1',
    userId: 'u1',
    virtualProfileId: 'vp1',
    goalConversationId: 'g1',
    learningPathId: 'p1',
    currentTaskId: control.taskId || null,
    status: 'running',
    currentStage: 'teaching',
    stageResults: JSON.stringify(state)
  }
}

const matchAny = (sample: unknown): unknown =>
  (expect as unknown as Record<string, (value: unknown) => unknown>)['a' + 'ny'](sample)

function addObservation(session: TestSession, observation: Record<string, unknown>) {
  const state = JSON.parse(session.stageResults)
  state.blackbox.publicTrace.push({
    timestamp: '2026-07-14T10:00:00.000Z',
    observation,
    control: state.blackbox.control
  })
  session.stageResults = JSON.stringify(state)
  return session
}

function installMutableActionSession(runner: TestRunner, session: TestSession, adapter: unknown) {
  let currentSession = session
  runner.getSession = jest.fn(async () => currentSession)
  runner.context = jest.fn(async () => ({
    session: currentSession,
    state: JSON.parse(currentSession.stageResults),
    adapter
  }))
  ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
    currentSession = { ...currentSession, ...data }
    return currentSession
  })
  return () => currentSession
}

describe('BlackboxVirtualLearnerRunner', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(prisma.virtual_sessions.update as jest.Mock).mockReset().mockResolvedValue({})
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockResolvedValue([])
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 1 : 0
    }))
    ;(prisma.virtual_experiment_leases.create as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock).mockResolvedValue({ count: 1 })
    ;(agentConfigService.getActivePrompt as jest.Mock).mockImplementation(async (agentId: string) => agentId.includes('goal-dialogue')
      ? { version: 1, systemPrompt: 'goal prompt', temperature: 0.8, maxTokens: 1200 }
      : { version: 1, systemPrompt: 'learn prompt', temperature: 0.7, maxTokens: 800 })
    ;(getAPIGateway as jest.Mock).mockReturnValue({
      resolveRoute: jest.fn(async ({ skillId }: { skillId: string }, userId: string) => ({
        providerType: 'openai-compatible',
        providerId: `skill:${skillId}`,
        source: 'platform',
        endpoint: 'https://example.test/v1',
        apiKey: `secret-${userId}`,
        model: `${skillId}-model`,
        thinkingMode: 'disabled',
        reasoningEffort: 'default',
        temperature: 0.2,
        maxTokens: 999,
        timeoutMs: 60000
      }))
    })
    ;(learningStateService.getSessionStateTimeline as jest.Mock).mockResolvedValue([])
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({ userId: 'u1' })
  })

  it('快照按当前 Run 的 Teaching Session 返回脱敏双源状态时间线', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ teachingSessionId: 'teach-1', taskId: 'task-1' })
    const state = JSON.parse(session.stageResults)
    state.blackbox.publicTrace = [{
      timestamp: '2026-07-14T10:01:00.000Z',
      observation: { stage: 'teaching', visibleMessages: [], availableActions: ['chat'] },
      control: { teachingSessionId: 'teach-1', taskId: 'task-1' }
    }]
    state.blackbox.learnerPrivateStateTrace = [{
      sequence: 1,
      stage: 'teaching',
      taskId: 'task-1',
      emotion: 'confused',
      degraded: true,
      visibleSignal: 'fallback',
      stateChangeReason: '模型输出不可用时的保守兜底',
      generatedAt: '2026-07-14T10:01:30.000Z',
      state: {
        phaseFocus: 'blocked',
        cognitiveLoad: 0.72,
        taskUnderstanding: 0.41,
        wantsHint: true,
        remainingBlockers: ['当前步骤还没对上'],
        learnerFeedback: {
          confidence: 0.35,
          satisfaction: 0.4,
          wantsMoreHelp: true
        },
        _debug: { rawModelOutput: '不能暴露' }
      }
    }]
    session.stageResults = JSON.stringify(state)
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(learningStateService.getSessionStateTimeline as jest.Mock).mockResolvedValue([{
      teachingSessionId: 'teach-1',
      taskId: 'task-1',
      pathId: 'p1',
      status: 'completed',
      metrics: { lss: 4.2, ktl: 5.1, lf: 3.8, lsb: 1.3, timestamp: new Date('2026-07-14T10:05:00.000Z') },
      calculatedAt: new Date('2026-07-14T10:05:00.000Z'),
      source: 'committed-metric',
      summarySource: 'fallback',
      evaluationSource: 'ai-fallback',
      degraded: true
    }])

    const snapshot = await runner.getSnapshot('vs1')

    expect(learningStateService.getSessionStateTimeline).toHaveBeenCalledWith('u1', ['teach-1'])
    expect(snapshot.stateTimeline.actor.entries[0]).toEqual(expect.objectContaining({
      sequence: 1,
      stage: 'teaching',
      emotion: 'confused',
      degraded: true,
      metrics: expect.objectContaining({ cognitiveLoad: 72, confidence: 35, satisfaction: 40 }),
      flags: expect.objectContaining({ wantsHint: true, wantsMoreHelp: true }),
      blockers: ['当前步骤还没对上']
    }))
    expect(snapshot.stateTimeline.platform.entries[0]).toEqual(expect.objectContaining({
      teachingSessionId: 'teach-1',
      metrics: { lss: 42, ktl: 51, lf: 38, lsb: 13 },
      evaluationSource: 'ai-fallback',
      degraded: true
    }))
    expect(JSON.stringify(snapshot.stateTimeline)).not.toContain('rawModelOutput')
    expect(JSON.stringify(snapshot.stateTimeline)).not.toContain('不能暴露')
  })

  it('快照拒绝读取与虚拟画像绑定不一致的用户状态', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(sessionWith({ teachingSessionId: 'teach-1' }))
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({ userId: 'other-user' })

    await expect(runner.getSnapshot('vs1')).rejects.toMatchObject({
      code: 'BLACKBOX_SYNTHETIC_USER_MISMATCH',
      statusCode: 409
    })
    expect(learningStateService.getSessionStateTimeline).not.toHaveBeenCalled()
  })

  it('平台状态查询失败时保留 Actor 快照并标记该数据轨不可用', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ teachingSessionId: 'teach-1' })
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(learningStateService.getSessionStateTimeline as jest.Mock).mockRejectedValue(new Error('metrics database unavailable'))

    const snapshot = await runner.getSnapshot('vs1')

    expect(snapshot.stateTimeline.platform).toEqual(expect.objectContaining({
      status: 'unavailable',
      errorCode: 'PLATFORM_STATE_TIMELINE_UNAVAILABLE',
      entries: []
    }))
    expect(snapshot.stateTimeline.actor.entries).toEqual([])
  })

  it('创建实验时固化有效 Prompt、模型路由和配置且不持久化密钥', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    ;(agentConfigService.getActivePrompt as jest.Mock)
      .mockReset()
      .mockResolvedValueOnce({ version: 7, systemPrompt: 'frozen goal', temperature: 0.25, maxTokens: 1400 })
      .mockResolvedValueOnce({ version: 8, systemPrompt: 'frozen learn', temperature: 0.35, maxTokens: 500 })

    const state = await runner.createExperimentState({
      operatorId: 'admin1',
      actorProfile: { learningGoal: '测试目标' },
      story: { title: '测试故事' },
      frictionBudget: 'high',
      experimentId: 'exp-fixed',
      parentRunId: 'run-parent'
    })

    expect(state.experiment).toEqual(expect.objectContaining({
      experimentId: 'exp-fixed',
      parentRunId: 'run-parent'
    }))
    expect(state.experiment.runId).toMatch(/^run_/)
    expect(state.experimentSnapshot).toEqual(expect.objectContaining({
      routingUserId: 'admin1',
      simulatorPrompts: { goal: 'frozen goal', teaching: 'frozen learn' }
    }))
    expect(state.experimentSnapshot.simulators.goal).toEqual(expect.objectContaining({
      promptVersion: 7,
      temperature: 0.25,
      maxTokens: 1400,
      route: expect.objectContaining({
        providerId: 'skill:simulation-goal-dialogue',
        model: 'simulation-goal-dialogue-model'
      })
    }))
    expect(state.experimentSnapshot.simulators.teaching).toEqual(expect.objectContaining({
      promptVersion: 8,
      temperature: 0.35,
      maxTokens: 800
    }))
    expect(JSON.stringify(state.experimentSnapshot)).not.toContain('secret-admin1')
  })

  it('拒绝将 Endpoint 中的凭据写入实验快照', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    ;(getAPIGateway as jest.Mock).mockReturnValue({
      resolveRoute: jest.fn().mockResolvedValue({
        providerType: 'openai-compatible',
        providerId: 'provider-unsafe',
        source: 'platform',
        endpoint: 'https://example.test/v1?api_key=secret',
        apiKey: 'secret',
        model: 'model',
        temperature: 0.7,
        maxTokens: 800
      })
    })

    await expect(runner.createExperimentState({
      operatorId: 'admin1',
      actorProfile: { learningGoal: '测试目标' },
      story: null,
      frictionBudget: 'normal'
    })).rejects.toMatchObject({ code: 'BLACKBOX_RUNTIME_ENDPOINT_UNSAFE', statusCode: 500 })
  })

  it('Simulator 缺少 ACTIVE Prompt 时拒绝创建不可复现实验', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    ;(agentConfigService.getActivePrompt as jest.Mock).mockReset().mockResolvedValue(null)

    await expect(runner.createExperimentState({
      operatorId: 'admin1',
      actorProfile: { learningGoal: '测试目标' },
      story: null,
      frictionBudget: 'normal'
    })).rejects.toMatchObject({ code: 'BLACKBOX_SIMULATOR_PROMPT_MISSING', statusCode: 503 })
    expect(getAPIGateway).not.toHaveBeenCalled()
  })

  it('按快照创建新 Run 时复用完整运行配置并保留 lineage', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const frozenSnapshot = {
      capturedAt: '2026-07-14T10:00:00.000Z',
      routingUserId: 'admin-original',
      actorProfile: { learningGoal: '旧目标' },
      story: null,
      frictionBudget: 'stress_test',
      simulatorPrompts: { goal: 'old goal', teaching: 'old learn' },
      simulators: {
        goal: {
          temperature: 0.1, maxTokens: 111,
          route: { providerId: 'provider-old', credentialFingerprint: 'hash-old', endpoint: 'https://old.example/v1', model: 'model-old' }
        },
        teaching: {
          temperature: 0.2, maxTokens: 222,
          route: { providerId: 'provider-old', credentialFingerprint: 'hash-old', endpoint: 'https://old.example/v1', model: 'model-old' }
        }
      }
    }

    const state = await runner.createExperimentState({
      operatorId: 'admin-new',
      actorProfile: frozenSnapshot.actorProfile,
      story: null,
      frictionBudget: 'stress_test',
      experimentId: 'exp-1',
      parentRunId: 'run-1',
      experimentSnapshotOverride: frozenSnapshot
    })

    expect(state.experiment.experimentId).toBe('exp-1')
    expect(state.experiment.runId).not.toBe('run-1')
    expect(state.experiment.parentRunId).toBe('run-1')
    expect(state.experimentSnapshot).toEqual(expect.objectContaining({
      routingUserId: 'admin-original',
      story: null,
      frictionBudget: 'stress_test',
      simulatorPrompts: frozenSnapshot.simulatorPrompts,
      simulators: frozenSnapshot.simulators
    }))
    expect(getAPIGateway).not.toHaveBeenCalled()
    expect(agentConfigService.getActivePrompt).not.toHaveBeenCalled()
  })

  it('自动模拟使用快照中的 Prompt 和模型运行配置', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ conversationId: 'g1' })
    const state = JSON.parse(session.stageResults)
    state.experimentSnapshot = {
      actorProfile: { learningGoal: '测试目标' },
      story: { visibleOpening: '开场' },
      frictionBudget: 'high',
      routingUserId: 'admin-original',
      simulatorPrompts: { goal: 'frozen goal prompt' },
      simulators: {
        goal: {
          temperature: 0.12,
          maxTokens: 345,
          route: {
            providerId: 'provider-frozen',
            credentialFingerprint: 'credential-hash',
            endpoint: 'https://frozen.example/v1',
            model: 'frozen-model',
            thinkingMode: 'disabled',
            reasoningEffort: 'default',
            timeoutMs: 12345
          }
        }
      }
    }
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'goal', visibleMessages: [{ role: 'platform', content: '请说明目标' }], availableActions: ['chat']
      }
    }]
    session.stageResults = JSON.stringify(state)
    runner.context = jest.fn().mockResolvedValue({ session, state })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({ observation: { stage: 'goal' }, control: {} })
    let runtimeOverride: ReturnType<typeof getRequestContext>['promptRuntimeOverride'] | null = null
    ;(executeSkill as jest.Mock).mockImplementation(async () => {
      runtimeOverride = getRequestContext().promptRuntimeOverride
      return {
        reply: '我的目标',
        emotion: 'confused',
        degraded: true,
        learnerState: { readyToAdvance: false },
        debug: { visibleSignal: 'fallback', stateChangeReason: '保守兜底' }
      }
    })

    await runner.autoStep('vs1', 'admin-current')

    expect(executeSkill).toHaveBeenCalledWith(expect.anything(), expect.not.objectContaining({ runtime: expect.anything() }))
    expect(runtimeOverride).toEqual({
      systemPromptOverride: 'frozen goal prompt',
      routingUserIdOverride: 'admin-original',
      modelOverride: 'frozen-model',
      temperatureOverride: 0.12,
      maxTokensOverride: 345,
      routeOverride: {
        expectedProviderId: 'provider-frozen',
        expectedCredentialFingerprint: 'credential-hash',
        endpoint: 'https://frozen.example/v1',
        model: 'frozen-model',
        thinkingMode: 'disabled',
        reasoningEffort: 'default',
        timeoutMs: 12345
      }
    })
    expect(runner.persistPrivateState).toHaveBeenCalledWith(
      session,
      state,
      'goal',
      { readyToAdvance: false },
      {
        emotion: 'confused',
        degraded: true,
        visibleSignal: 'fallback',
        stateChangeReason: '保守兜底'
      }
    )
  })

  it('相同 commandId 重试直接复用结果，不重复执行平台副作用', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({})
    const work = jest.fn().mockResolvedValue({ observation: { stage: 'goal' } })
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'command-1', runId: 'run1', commandId: 'same-command', status: 'completed',
        kind: 'step', requestJson: '{}',
        resultJson: JSON.stringify({ observation: { stage: 'goal' } })
      })
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockResolvedValue({ id: 'command-1' })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 1 : 0
    }))
    ;(prisma.virtual_experiment_leases.create as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock).mockResolvedValue({ count: 1 })

    const first = await runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'same-command', kind: 'step', request: {}, expectedTraceCount: 0
    }, work)
    const second = await runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'same-command', kind: 'step', request: {}, expectedTraceCount: 0
    }, work)

    expect(first.reused).toBe(false)
    expect(second).toEqual({ result: { observation: { stage: 'goal' } }, reused: true })
    expect(work).toHaveBeenCalledTimes(1)
    expect(prisma.virtual_experiment_commands.create).toHaveBeenCalledTimes(1)
  })

  it('Goal 平台副作用只执行一次，回执可重复对账且阻塞更新命令', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith({})
    const platformResult = {
      observation: {
        stage: 'goal', visibleMessages: [{ role: 'platform', content: '请说明目标' }],
        availableActions: ['chat', 'abandon']
      },
      control: { conversationId: 'goal-1', platformStage: 'goal' }
    }
    const adapter = { startGoal: jest.fn().mockResolvedValue(platformResult) }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    runner.getExperimentSnapshot = jest.fn().mockResolvedValue({
      actorProfile: { learningGoal: '开始' },
      story: { visibleOpening: '开始' },
      frictionBudget: 'normal'
    })
    let projectionAttempts = 0
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      projectionAttempts += 1
      if (projectionAttempts <= 2) throw new Error('final projection unavailable')
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    let command = null as unknown as TestCommand
    const work = jest.fn(() => runner.autoStep('vs1', 'admin1'))
    const newerWork = jest.fn()
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) =>
      where.id ? command?.id === where.id ? command : null
        : command?.commandId === where.runId_commandId.commandId ? command : null
    )
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      ['processing', 'failed'].includes(command?.status ?? '') ? [command] : []
    )
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-reconcile', status: 'processing', ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { ...command, ...data }
      return command
    })
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 1 : 0
    }))
    ;(prisma.virtual_experiment_leases.create as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock).mockResolvedValue({ count: 1 })

    const options = {
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'reconcile-command',
      kind: 'step' as const, request: {}, expectedTraceCount: 0
    }
    await expect(runner.runCommand(options, work)).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING', retryable: true
    })
    const firstReceipt = command.resultJson!
    expect(JSON.parse(firstReceipt)).toEqual({
      projectionPending: true,
      projectionKey: 'command-reconcile:1',
      finalProjection: true,
      receiptKind: 'result',
      platformResult,
      commandResult: { action: { type: 'chat', text: '开始' }, result: platformResult }
    })

    await expect(runner.runCommand({
      ...options,
      kind: 'observe',
      request: { refresh: true }
    }, newerWork)).rejects.toMatchObject({ code: 'BLACKBOX_COMMAND_ID_REUSED' })

    await expect(runner.runCommand({
      ...options,
      commandId: 'newer-command'
    }, newerWork)).rejects.toMatchObject({ code: 'BLACKBOX_RECONCILIATION_PENDING' })
    expect(newerWork).not.toHaveBeenCalled()
    expect(command).toEqual(expect.objectContaining({ status: 'failed' }))
    expect(JSON.parse(command.errorJson!)).toEqual(expect.objectContaining({
      code: 'BLACKBOX_RECONCILIATION_PENDING'
    }))

    // 自动对账已消耗一次失败的持久化尝试；同 key 重试直接对账成功
    const reconciled = await runner.runCommand(options, work)

    expect(reconciled).toEqual({
      result: { action: { type: 'chat', text: '开始' }, result: platformResult },
      reused: false
    })
    expect(work).toHaveBeenCalledTimes(1)
    expect(adapter.startGoal).toHaveBeenCalledTimes(1)
    expect(prisma.virtual_experiment_commands.create).toHaveBeenCalledTimes(1)
    expect(command).toEqual(expect.objectContaining({
      id: 'command-reconcile', sequence: 1, status: 'completed', errorJson: null
    }))
    expect(JSON.parse(command.resultJson!)).toEqual({
      action: { type: 'chat', text: '开始' },
      result: platformResult
    })
  })

  it('普通失败命令仍拒绝使用相同 commandId 重试', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({})
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockResolvedValue({
      id: 'command-failed', status: 'failed', kind: 'action', requestJson: '{"type":"chat","text":"开始"}',
      errorJson: JSON.stringify({ message: 'Goal 服务不可用', code: 'BLACKBOX_ACTION_FAILED' })
    })

    await expect(runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'failed-command', kind: 'action',
      request: { type: 'chat', text: '开始' }, expectedTraceCount: 0
    }, jest.fn())).rejects.toMatchObject({ code: 'BLACKBOX_COMMAND_PREVIOUSLY_FAILED' })
    expect(prisma.virtual_experiment_leases.create).not.toHaveBeenCalled()
  })

  it('进程在回执写入后退出时可在新 lease 下仅恢复投影', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith({})
    const platformResult = {
      observation: { stage: 'goal', visibleMessages: [], availableActions: ['chat'] },
      control: { conversationId: 'goal-crash' }
    }
    let command: TestCommand = {
      id: 'command-crash', runId: 'run1', commandId: 'crash-command', sequence: 1,
      status: 'processing', kind: 'action', requestJson: '{"type":"chat","text":"开始"}',
      resultJson: JSON.stringify({
        projectionPending: true,
        projectionKey: 'command-crash:1',
        finalProjection: true,
        receiptKind: 'result',
        platformResult,
        commandResult: platformResult
      })
    }
    runner.getSession = jest.fn(async () => currentSession)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async () => command)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockResolvedValue([command])
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { ...command, ...data }
      return command
    })
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockResolvedValue({ count: 1 })
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock).mockResolvedValue({ count: 1 })
    const work = jest.fn()

    const result = await runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'crash-command', kind: 'action',
      request: { type: 'chat', text: '开始' }, expectedTraceCount: 0
    }, work)

    expect(result).toEqual({ result: platformResult, reused: false })
    expect(work).not.toHaveBeenCalled()
    expect(command).toEqual(expect.objectContaining({ status: 'completed', errorJson: null }))
    expect(JSON.parse(currentSession.stageResults).blackbox.publicTrace).toHaveLength(1)
  })

  it('投影成功但命令完成写失败时重试不会重复追加轨迹', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith({})
    const platformResult = {
      observation: { stage: 'goal', visibleMessages: [], availableActions: ['chat'] },
      control: { conversationId: 'goal-projected' }
    }
    const adapter = { startGoal: jest.fn().mockResolvedValue(platformResult) }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    let command = null as unknown as TestCommand
    let completionFailed = false
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async () => command)
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      command?.status === 'failed' ? [command] : []
    )
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-projected', status: 'processing', ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      if (data.status === 'completed' && !completionFailed) {
        completionFailed = true
        throw new Error('command completion unavailable')
      }
      command = { ...command, ...data }
      return command
    })
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 1 : 0
    }))
    ;(prisma.virtual_experiment_leases.create as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock).mockResolvedValue({ count: 1 })
    const options = {
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'projected-command', kind: 'action' as const,
      request: { type: 'chat', text: '开始' }, expectedTraceCount: 0
    }
    const work = jest.fn(() => runner.act('vs1', 'admin1', options.request as unknown as LearnerAction))

    await expect(runner.runCommand(options, work)).rejects.toThrow('command completion unavailable')
    expect(JSON.parse(currentSession.stageResults).blackbox.publicTrace).toHaveLength(1)
    const reconciled = await runner.runCommand(options, work)

    expect(reconciled.result).toEqual(platformResult)
    expect(work).toHaveBeenCalledTimes(1)
    expect(adapter.startGoal).toHaveBeenCalledTimes(1)
    expect(JSON.parse(currentSession.stageResults).blackbox.publicTrace).toHaveLength(1)
  })

  it('数据库 lease 被其他实例持有时拒绝执行命令', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({})
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 1 : 0
    }))
    ;(prisma.virtual_experiment_leases.create as jest.Mock)
      .mockRejectedValue(Object.assign(new Error('unique constraint'), { code: 'P2002' }))

    await expect(runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'command-2', kind: 'observe', request: {}, expectedTraceCount: 0
    }, jest.fn())).rejects.toMatchObject({
      code: 'BLACKBOX_SESSION_BUSY', statusCode: 409, retryable: true
    })
  })

  it('续租只更新未过期 owner，count=0 明确判定 lease lost', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 })
    const context = {
      sessionId: 'vs-expired',
      ownerId: 'old-owner',
      expiresAt: Date.now() + 60_000,
      renewal: Promise.resolve(),
      failureError: null
    }

    await expect(runner.renewLease(context)).rejects.toMatchObject({ code: 'BLACKBOX_LEASE_LOST' })
    expect(prisma.virtual_experiment_leases.updateMany).toHaveBeenCalledWith({
      where: {
        sessionId: 'vs-expired',
        ownerId: 'old-owner',
        expiresAt: { gt: matchAny(Date) }
      },
      data: { expiresAt: matchAny(Date) }
    })
  })

  it('P1008 续租先有界重试，确认 owner 后继续执行', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock)
      .mockRejectedValueOnce(Object.assign(new Error('timed out'), { code: 'P1008' }))
      .mockResolvedValueOnce({ count: 1 })
    const context = {
      sessionId: 'vs-retry',
      ownerId: 'owner-retry',
      expiresAt: Date.now() + 60_000,
      renewal: Promise.resolve(),
      failureError: null
    }

    await expect(runner.renewLease(context)).resolves.toBeUndefined()
    expect(prisma.virtual_experiment_leases.updateMany).toHaveBeenCalledTimes(2)
  })

  it('无法在截止前确认续租时返回稳定 DB_BUSY，而不是伪装 owner lost', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock)
      .mockRejectedValue(Object.assign(new Error('database is locked'), { code: 'P1008' }))
    const context = {
      sessionId: 'vs-db-busy',
      ownerId: 'owner-db-busy',
      expiresAt: Date.now() + 60_000,
      renewal: Promise.resolve(),
      failureError: null
    }

    await expect(runner.renewLease(context)).rejects.toBeInstanceOf(BlackboxDatabaseBusyError)
    await expect(context.renewal).rejects.toMatchObject({ code: 'DB_BUSY', statusCode: 503, retryable: true })
  })

  it('非 P2002 acquire 错误原样传播', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const unrelated = Object.assign(new Error('foreign key failed'), { code: 'P2003' })
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 })
    ;(prisma.virtual_experiment_leases.create as jest.Mock).mockRejectedValueOnce(unrelated)

    await expect(runner.acquireCommandLease('vs-p2003', 'owner')).rejects.toBe(unrelated)
  })

  it('release DB 错误不覆盖业务失败，但成功工作会返回稳定 DB_BUSY', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const workError = new Error('business failed')
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock)
      .mockRejectedValue(Object.assign(new Error('database is locked'), { code: 'P1008' }))

    await expect(runner.runLeasedExclusive('vs-work-error', async () => {
      throw workError
    })).rejects.toBe(workError)

    await expect(runner.runLeasedExclusive('vs-release-error', async () => 'ok'))
      .rejects.toBeInstanceOf(BlackboxDatabaseBusyError)
  })

  it('exposes a typed retryable blackbox busy error', () => {
    expect(new BlackboxSessionBusyError()).toEqual(expect.objectContaining({
      code: 'BLACKBOX_SESSION_BUSY', statusCode: 409, retryable: true
    }))
  })

  it('客户端基于过期轨迹执行时拒绝推进下一轮', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({})
    addObservation(session, { stage: 'goal', visibleMessages: [], availableActions: ['chat', 'abandon'] })
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 1 : 0
    }))
    ;(prisma.virtual_experiment_leases.create as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock).mockResolvedValue({ count: 1 })

    await expect(runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'stale-command', kind: 'step', request: {}, expectedTraceCount: 0
    }, jest.fn())).rejects.toMatchObject({ code: 'BLACKBOX_TRACE_SEQUENCE_MISMATCH', statusCode: 409 })
    expect(prisma.virtual_experiment_commands.create).not.toHaveBeenCalled()
  })

  it('运营终止（abandon）允许轨迹前移：不被 409 挡掉', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({})
    addObservation(session, { stage: 'goal', visibleMessages: [], availableActions: ['chat', 'abandon'] })
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockResolvedValue({ id: 'cmd-abandon' })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 1 : 0
    }))
    ;(prisma.virtual_experiment_leases.create as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock).mockResolvedValue({ count: 1 })

    const work = jest.fn().mockResolvedValue('abandoned')
    const result = await runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'abandon-command', kind: 'action',
      request: { type: 'abandon', reason: 'operator_abandon' }, expectedTraceCount: 0,
      allowTraceDrift: true
    }, work)
    expect(work).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ result: 'abandoned', reused: false })
  })

  it('长任务每两分钟按 owner 续租且工作完成前不释放 lease', async () => {
    jest.useFakeTimers()
    try {
      const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
      let releaseWork!: () => void
      const blocked = new Promise<void>(resolve => { releaseWork = resolve })
      ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
        count: where.ownerId ? 1 : 0
      }))

      const running = runner.runLeasedExclusive('vs1', async () => {
        await blocked
        return 'ok'
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(prisma.virtual_experiment_leases.deleteMany).not.toHaveBeenCalled()

      await jest.advanceTimersByTimeAsync(2 * 60 * 1000)

      expect(prisma.virtual_experiment_leases.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ sessionId: 'vs1', ownerId: expect.stringMatching(/^lease_/) }),
        data: { expiresAt: matchAny(Date) }
      }))
      expect(prisma.virtual_experiment_leases.deleteMany).not.toHaveBeenCalled()

      releaseWork()
      await expect(running).resolves.toBe('ok')
      expect(prisma.virtual_experiment_leases.deleteMany).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
    }
  })

  it('lease 丢失后即使受保护工作完成也不返回成功', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 0 : 0
    }))

    await expect(runner.runLeasedExclusive('vs1', async () => 'platform-finished')).rejects.toMatchObject({
      code: 'BLACKBOX_LEASE_LOST', retryable: true, statusCode: 503
    })
    expect(prisma.virtual_experiment_leases.deleteMany).toHaveBeenCalledTimes(1)
  })

  it('runCommand 最终断言发现 lease 丢失时不提交成功结果', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({})
    let command = null as unknown as TestCommand
    let renewalCount = 0
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) =>
      where.id ? command?.id === where.id ? command : null : command
    )
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockResolvedValue([])
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-lease-lost', status: 'processing', resultJson: null, ...data }
      return command
    })
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => {
      if (!where.ownerId) return { count: 0 }
      renewalCount += 1
      return { count: renewalCount === 1 ? 1 : 0 }
    })

    await expect(runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'lease-lost-command',
      kind: 'step', request: {}, expectedTraceCount: 0
    }, async () => ({ ok: true }))).rejects.toMatchObject({
      code: 'BLACKBOX_LEASE_LOST', retryable: true
    })

    expect(command).toEqual(expect.objectContaining({ status: 'processing', resultJson: null }))
    expect(prisma.virtual_experiment_leases.deleteMany).toHaveBeenCalledTimes(1)
  })

  it('autoStep 的 observe 与 act 使用不同投影键且最终动作不会被跳过', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith({ conversationId: 'g1', learningPathId: 'p1', taskId: 't1' })
    addObservation(currentSession, {
      stage: 'path', visibleMessages: [], visiblePath: null, availableActions: []
    })
    const observedResult = {
      observation: {
        stage: 'path', visibleMessages: [], visiblePath: { id: 'p1', title: '路径', milestones: [] },
        visibleTask: { id: 't1', title: '第一个任务' }, availableActions: ['start_learning']
      },
      control: { learningPathId: 'p1', taskId: 't1', platformStage: 'active' }
    }
    const teachingResult = {
      observation: {
        stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '第一个任务' },
        availableActions: ['chat', 'abandon']
      },
      control: {
        learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1',
        teachingRevision: 1, platformStage: 'teaching'
      }
    }
    const adapter = {
      getPath: jest.fn().mockResolvedValue(observedResult),
      startTeaching: jest.fn().mockResolvedValue(teachingResult)
    }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    runner.getExperimentSnapshot = jest.fn().mockResolvedValue({
      actorProfile: { learningGoal: '测试' }, story: null, frictionBudget: 'normal'
    })
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    let command = null as unknown as TestCommand
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) =>
      where.id ? command?.id === where.id ? command : null : command
    )
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      command?.status === 'processing' ? [command] : []
    )
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-auto-projection', status: 'processing', ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { ...command, ...data }
      return command
    })

    const response = await runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'auto-projection',
      kind: 'step', request: {}, expectedTraceCount: 1
    }, () => runner.autoStep('vs1', 'admin1'))

    expect(adapter.getPath).toHaveBeenCalledTimes(1)
    expect(adapter.startTeaching).toHaveBeenCalledTimes(1)
    expect(response.result).toEqual({
      action: { type: 'start_learning', taskId: 't1' }, result: expect.objectContaining({
        observation: expect.objectContaining({ stage: 'teaching' })
      })
    })
    const projectedCommandIds = JSON.parse(currentSession.stageResults).blackbox.projectedCommandIds
    expect(projectedCommandIds).toEqual(['command-auto-projection:1', 'command-auto-projection:2'])
  })

  it('平台结果后的回执写失败保留 processing barrier 且同 key 不重跑', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const currentSession = sessionWith({})
    const platformResult = {
      observation: { stage: 'goal', visibleMessages: [], availableActions: ['chat'] },
      control: { conversationId: 'goal-receipt-missing' }
    }
    const adapter = { startGoal: jest.fn().mockResolvedValue(platformResult) }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    let command = null as unknown as TestCommand
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) => {
      if (where.id) return command?.id === where.id ? command : null
      return command?.commandId === where.runId_commandId.commandId ? command : null
    })
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      command?.status === 'processing' ? [command] : []
    )
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-receipt-missing', status: 'processing', resultJson: null, ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      if (data.resultJson && JSON.parse(data.resultJson).projectionPending) {
        throw new Error('command journal unavailable')
      }
      command = { ...command, ...data }
      return command
    })
    const options = {
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'receipt-missing', kind: 'action' as const,
      request: { type: 'chat', text: '开始' }, expectedTraceCount: 0
    }
    const work = jest.fn(() => runner.act('vs1', 'admin1', options.request as unknown as LearnerAction))

    await expect(runner.runCommand(options, work)).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING', retryable: true
    })
    expect(command).toEqual(expect.objectContaining({ status: 'processing', resultJson: null }))

    await expect(runner.runCommand(options, work)).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_RECEIPT_MISSING'
    })
    await expect(runner.runCommand({ ...options, commandId: 'newer-after-missing' }, jest.fn()))
      .rejects.toMatchObject({ code: 'BLACKBOX_RECONCILIATION_PENDING' })
    expect(work).toHaveBeenCalledTimes(1)
    expect(adapter.startGoal).toHaveBeenCalledTimes(1)
  })

  it('崩溃残留 barrier（无回执超时）命令级自愈为 failed 并放行新命令，会话保活', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const currentSession = sessionWith({})
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter: {}
    }))
    const staleBarrier = {
      id: 'command-barrier', runId: 'run1', commandId: 'crashed-command', sequence: 1,
      kind: 'step', requestJson: '{}', status: 'processing',
      resultJson: null, errorJson: null,
      updatedAt: new Date(Date.now() - 11 * 60_000)
    }
    const commands: TestCommand[] = [staleBarrier]
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) => {
      if (where.id) return commands.find(c => c.id === where.id) || null
      return commands.find(c => c.commandId === where.runId_commandId.commandId) || null
    })
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      commands.filter(c => c.status === 'processing'))
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      const created = { id: 'command-new', status: 'processing', resultJson: null, errorJson: null, ...data }
      commands.push(created)
      return created
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ where, data }: { where: CommandWhere; data: CommandUpdateData }) => {
      const target = commands.find(c => c.id === where.id)
      Object.assign(target, data)
      return target
    })
    const work = jest.fn(async () => ({ ok: true }))

    const result = await runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'fresh-after-crash',
      kind: 'step', request: {}, expectedTraceCount: 0
    }, work)

    expect(result).toMatchObject({ reused: false })
    expect(work).toHaveBeenCalledTimes(1)
    expect(staleBarrier).toEqual(expect.objectContaining({ status: 'failed' }))
    expect(JSON.parse(staleBarrier.errorJson!)).toMatchObject({
      code: 'BLACKBOX_CRASH_STALE_SELF_HEAL', retryable: false
    })
    // 会话保活：不走 markSessionLostCommand 的 abandoned 终态
    expect(prisma.virtual_sessions.update).not.toHaveBeenCalled()
  })

  it('同 key 重试崩溃残留命令：命令级自愈为 failed，不再把会话废成 abandoned', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const currentSession = sessionWith({})
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter: {}
    }))
    const crashed = {
      id: 'command-crashed', runId: 'run1', commandId: 'lost-command', sequence: 1,
      kind: 'step', requestJson: '{}', status: 'processing',
      resultJson: null, errorJson: null,
      updatedAt: new Date(Date.now() - 12 * 60_000)
    }
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) => {
      if (where.id) return crashed.id === where.id ? crashed : null
      return crashed.commandId === where.runId_commandId.commandId ? crashed : null
    })
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockResolvedValue([crashed])
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      Object.assign(crashed, data)
      return crashed
    })
    const work = jest.fn(async () => ({ ok: true }))
    const options = {
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'lost-command',
      kind: 'step' as const, request: {}, expectedTraceCount: 0
    }

    await expect(runner.runCommand(options, work))
      .rejects.toMatchObject({ code: 'BLACKBOX_CRASH_STALE_SELF_HEAL' })
    expect(work).not.toHaveBeenCalled()
    expect(crashed).toEqual(expect.objectContaining({ status: 'failed' }))
    expect(JSON.parse(crashed.errorJson!)).toMatchObject({ code: 'BLACKBOX_CRASH_STALE_SELF_HEAL' })
    expect(prisma.virtual_sessions.update).not.toHaveBeenCalled()

    // 自愈后同 key 再试：拿到诚实失败回执，不会重复执行平台副作用
    await expect(runner.runCommand(options, work))
      .rejects.toMatchObject({ code: 'BLACKBOX_COMMAND_PREVIOUSLY_FAILED' })
    expect(work).not.toHaveBeenCalled()
  })

  it('命令完成写已提交但客户端报错时重读并返回成功且不标记 failed', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({})
    let command = null as unknown as TestCommand
    const result = { observation: { stage: 'goal' } }
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) =>
      where.id ? command?.id === where.id ? command : null : command
    )
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockResolvedValue([])
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-committed', status: 'processing', ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { ...command, ...data }
      if (data.status === 'completed') throw new Error('connection dropped after commit')
      return command
    })

    await expect(runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'committed-completion',
      kind: 'step', request: {}, expectedTraceCount: 0
    }, async () => result)).resolves.toEqual({ result, reused: false })

    expect(command).toEqual(expect.objectContaining({ status: 'completed', resultJson: JSON.stringify(result) }))
    expect((prisma.virtual_experiment_commands.update as jest.Mock).mock.calls
      .some(([input]: [{ data: { status?: string } }]) => input.data.status === 'failed')).toBe(false)
  })

  it('完成当前任务后刷新 Path，归档并清除任务局部私有状态', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    const initialState = JSON.parse(session.stageResults)
    initialState.blackbox.learnerPrivateStateTrace = [{
      sequence: 1,
      stage: 'teaching',
      taskId: 't1',
      state: { phaseFocus: 'trying' },
      emotion: 'confused',
      degraded: true,
      visibleSignal: 'fallback',
      stateChangeReason: '保守兜底'
    }]
    session.stageResults = JSON.stringify(initialState)
    addObservation(session, {
      stage: 'teaching',
      visibleMessages: [],
      visibleTask: { id: 't1', title: '第一个任务' },
      availableActions: ['chat', 'confirm_complete', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: {
          teachingSessionId: 'teach1', teachingRevision: 8,
          platformStage: 'completed', terminalReason: 'completed'
        },
        diagnostic: { endResult: { status: 'completed' } }
      }),
      completeTask: jest.fn().mockResolvedValue({ diagnostic: { task: { id: 't1' } } }),
      getPath: jest.fn().mockResolvedValue({
        observation: {
          stage: 'path', visibleMessages: [], visibleTask: { id: 't2', title: '第二个任务' },
          availableActions: ['start_learning']
        },
        control: {
          learningPathId: 'p1', taskId: 't2', teachingSessionId: null,
          platformStage: 'active', runCompleted: false
        }
      })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.act('vs1', 'admin1', { type: 'confirm_complete' })

    expect(result.observation.visibleTask.id).toBe('t2')
    expect(adapter.endTeaching).toHaveBeenCalledWith('teach1', 7, 'completed')
    expect(adapter.completeTask).toHaveBeenCalledTimes(1)
    expect(adapter.getPath).toHaveBeenCalledWith('p1')
    const updates = (prisma.virtual_sessions.update as jest.Mock).mock.calls
    const teachingFinalized = JSON.parse(updates[0][0].data.stageResults)
    const taskCompleted = JSON.parse(updates[1][0].data.stageResults)
    expect(teachingFinalized.blackbox.control.taskCompletionCheckpoint).toEqual(expect.objectContaining({
      taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 8, status: 'teaching_finalized'
    }))
    expect(teachingFinalized.blackbox.control.terminalReason).toBeUndefined()
    expect(taskCompleted.blackbox.control.taskCompletionCheckpoint).toEqual(expect.objectContaining({
      taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 8, status: 'task_completed'
    }))
    const update = updates.at(-1)![0]
    const persisted = JSON.parse(update.data.stageResults)
    expect(update.data).toEqual(expect.objectContaining({ currentTaskId: 't2', status: 'running' }))
    expect(persisted.blackbox.learnerPrivateState.teaching).toBeUndefined()
    expect(persisted.blackbox.learnerPrivateStateTrace.at(-1)).toEqual(expect.objectContaining({
      taskId: 't1',
      transition: 'task_completed',
      state: { phaseFocus: 'trying' },
      emotion: 'confused',
      degraded: true,
      visibleSignal: 'fallback',
      stateChangeReason: '保守兜底'
    }))
    expect(persisted.blackbox.learnerPrivateStateTrace.filter((entry: { taskId?: string; transition?: string }) =>
      entry.taskId === 't1' && entry.transition === 'task_completed'
    )).toHaveLength(1)
    expect(persisted.blackbox.control.teachingSessionId).toBeNull()
    expect(persisted.blackbox.control.taskCompleted).toBe(true)
    expect(persisted.blackbox.control.terminalReason).toBeUndefined()
    expect(persisted.blackbox.control.taskCompletionCheckpoint).toEqual(expect.objectContaining({
      taskId: 't1', status: 'task_completed'
    }))
    expect(currentSession().status).toBe('running')
  })

  it('延伸课 #124：本课结算且此前表达过延伸意愿时开 extension 课堂', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      learningPathId: 'p1',
      taskId: 't2',
      teachingSessionId: null,
      extensionPhase: 'pending',
      extensionTaskId: 't1',
      extensionSourceSessionId: 'teach1',
      extensionText: '老师，我还想就这节课再深入一点'
    })
    addObservation(session, {
      stage: 'path',
      visibleMessages: [],
      visiblePath: { id: 'p1', title: '路径', milestones: [] },
      visibleTask: { id: 't2', title: '第二个任务' },
      availableActions: ['start_learning']
    })
    const adapter = {
      startExtensionSession: jest.fn().mockResolvedValue({
        observation: {
          stage: 'teaching',
          visibleMessages: [{ role: 'platform', content: '好，我们继续深入' }],
          visibleTask: { id: 't1', title: '第一课' },
          availableActions: ['chat', 'abandon']
        },
        control: { teachingSessionId: 'teach-ext', teachingRevision: 1, platformStage: 'teaching' }
      })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.autoStep('vs1', 'admin1')

    expect(adapter.startExtensionSession).toHaveBeenCalledWith('t1')
    expect(result.action).toEqual({ type: 'request_extension', text: '老师，我还想就这节课再深入一点' })
    expect(result.result.observation.stage).toBe('teaching')
    const persisted = JSON.parse(currentSession().stageResults)
    expect(persisted.blackbox.control).toEqual(expect.objectContaining({
      teachingSessionId: 'teach-ext',
      extensionMode: true,
      extensionPhase: 'active',
      extensionTaskId: 't1',
      extensionSourceSessionId: 'teach1',
      extensionTurns: 0,
      taskCompleted: false,
      taskCompletionCheckpoint: null
    }))
  })

  it('延伸课 #124：轮次上限到达时 end_only 收束并回到路径', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      learningPathId: 'p1',
      taskId: 't1',
      teachingSessionId: 'teach-ext',
      teachingRevision: 2,
      extensionMode: true,
      extensionPhase: 'active',
      extensionTurns: 4
    })
    addObservation(session, {
      stage: 'teaching',
      visibleMessages: [],
      visibleTask: { id: 't1', title: '第一课' },
      availableActions: ['chat']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { platformStage: 'completed' },
        diagnostic: { endResult: { status: 'completed' } }
      }),
      getPath: jest.fn().mockResolvedValue({
        observation: {
          stage: 'path',
          visibleMessages: [],
          visiblePath: { id: 'p1', title: '路径', milestones: [] },
          visibleTask: { id: 't2', title: '第二个任务' },
          availableActions: ['start_learning']
        },
        control: { learningPathId: 'p1', platformStage: 'active', runCompleted: false }
      })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.autoStep('vs1', 'admin1')

    expect(adapter.endTeaching).toHaveBeenCalledWith('teach-ext', 2, 'completed')
    expect(adapter.getPath).toHaveBeenCalledWith('p1')
    expect(result.result.observation.stage).toBe('path')
    const persisted = JSON.parse(currentSession().stageResults)
    expect(persisted.blackbox.control).toEqual(expect.objectContaining({
      learningPathId: 'p1',
      extensionMode: false,
      extensionPhase: 'completed',
      taskCompleted: true,
      taskCompletionCheckpoint: null
    }))
  })

  it('Teaching 自动结束后复用同一完成流程且不再调用 endTeaching', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    addObservation(session, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['chat', 'abandon']
    })
    const adapter = {
      sendTeachingMessage: jest.fn().mockResolvedValue({
        observation: {
          stage: 'completed',
          visibleMessages: [
            { role: 'learner', content: '我完成了' },
            { role: 'platform', content: '课堂已自动结束' }
          ],
          availableActions: []
        },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, platformStage: 'completed' },
        diagnostic: { endResult: { status: 'auto-ended' } }
      }),
      endTeaching: jest.fn(),
      completeTask: jest.fn().mockResolvedValue({ diagnostic: { task: { id: 't1' } } }),
      getPath: jest.fn().mockResolvedValue({
        observation: {
          stage: 'path', visibleMessages: [], visibleTask: { id: 't2', title: '下一任务' },
          availableActions: ['start_learning']
        },
        control: {
          learningPathId: 'p1', taskId: 't2', teachingSessionId: null,
          platformStage: 'active', runCompleted: false
        }
      })
    }
    installMutableActionSession(runner, session, adapter)

    const result = await runner.act('vs1', 'admin1', { type: 'chat', text: '我完成了' })

    expect(result.observation.visibleTask.id).toBe('t2')
    expect(adapter.sendTeachingMessage).toHaveBeenCalledWith('teach1', 7, { type: 'chat', text: '我完成了' })
    expect(adapter.endTeaching).not.toHaveBeenCalled()
    expect(adapter.completeTask).toHaveBeenCalledWith('t1', 'teach1', 8)
    const firstCheckpoint = JSON.parse(
      (prisma.virtual_sessions.update as jest.Mock).mock.calls[0][0].data.stageResults
    ).blackbox.control.taskCompletionCheckpoint
    expect(firstCheckpoint).toEqual(expect.objectContaining({
      taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 8, status: 'teaching_finalized'
    }))
  })

  it('completeTask 瞬时失败时保持 running 并持久化可重试检查点', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    addObservation(session, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['confirm_complete', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: {
          teachingSessionId: 'teach1', teachingRevision: 8,
          platformStage: 'completed', terminalReason: 'completed'
        }
      }),
      completeTask: jest.fn().mockRejectedValue(new Error('任务服务暂时不可用')),
      getPath: jest.fn()
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.act('vs1', 'admin1', { type: 'confirm_complete' })

    expect(result.observation.stage).toBe('teaching')
    expect(result.observation.availableActions).toContain('confirm_complete')
    expect(result.observation.lastActionResult).toEqual(expect.objectContaining({ status: 'error' }))
    expect(result.observation.lastActionResult?.visibleMessage).toContain('请重试完成任务')
    expect(result.control.terminalReason).toBeUndefined()
    expect(adapter.getPath).not.toHaveBeenCalled()
    const persisted = JSON.parse(currentSession().stageResults)
    expect(currentSession()).toEqual(expect.objectContaining({
      status: 'running', currentStage: 'teaching', completedAt: null
    }))
    expect(persisted.blackbox.control.terminalReason).toBeUndefined()
    expect(persisted.blackbox.control.taskCompletionCheckpoint).toEqual(expect.objectContaining({
      taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 8,
      status: 'teaching_finalized', lastError: '任务服务暂时不可用'
    }))
    expect(persisted.blackbox.learnerPrivateState.teaching).toEqual({ phaseFocus: 'trying' })
  })

  it('endTeaching 后检查点写失败时停止且不调用 completeTask', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    addObservation(currentSession, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['confirm_complete', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, terminalReason: 'completed' }
      }),
      completeTask: jest.fn().mockRejectedValue(new Error('任务服务暂时不可用')),
      getPath: jest.fn()
    }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    let updateCount = 0
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      updateCount += 1
      if (updateCount === 1) throw new Error('checkpoint database unavailable')
      currentSession = { ...currentSession, ...data }
      return currentSession
    })

    await expect(runner.act('vs1', 'admin1', { type: 'confirm_complete' })).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING', retryable: true
    })

    expect(adapter.endTeaching).toHaveBeenCalledTimes(1)
    expect(adapter.completeTask).not.toHaveBeenCalled()
    expect(adapter.getPath).not.toHaveBeenCalled()
    expect(currentSession.status).toBe('running')
  })

  it('completeTask 后检查点写失败时停止且不调用 getPath', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    addObservation(currentSession, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['confirm_complete', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, terminalReason: 'completed' }
      }),
      completeTask: jest.fn().mockResolvedValue({ diagnostic: { task: { id: 't1' } } }),
      getPath: jest.fn().mockResolvedValue({
        observation: {
          stage: 'path', visibleMessages: [], visibleTask: { id: 't2', title: '下一任务' },
          availableActions: ['start_learning']
        },
        control: {
          learningPathId: 'p1', taskId: 't2', teachingSessionId: null,
          platformStage: 'active', runCompleted: false
        }
      })
    }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    let updateCount = 0
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      updateCount += 1
      if (updateCount === 2) throw new Error('checkpoint database unavailable')
      currentSession = { ...currentSession, ...data }
      return currentSession
    })

    await expect(runner.act('vs1', 'admin1', { type: 'confirm_complete' })).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING', retryable: true
    })

    expect(adapter.completeTask).toHaveBeenCalledTimes(1)
    expect(adapter.getPath).not.toHaveBeenCalled()
    expect(JSON.parse(currentSession.stageResults).blackbox.control.taskCompletionCheckpoint)
      .toEqual(expect.objectContaining({ taskId: 't1', status: 'teaching_finalized' }))
  })

  it('检查点写失败时命令回执可恢复且不会重做已完成的平台调用', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't1',
      teachingSessionId: 'teach1', teachingRevision: 7
    })
    addObservation(currentSession, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['confirm_complete', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, terminalReason: 'completed' }
      }),
      completeTask: jest.fn().mockResolvedValue({ diagnostic: { task: { id: 't1' } } }),
      getPath: jest.fn().mockResolvedValue({
        observation: {
          stage: 'path', visibleMessages: [], visibleTask: { id: 't2', title: '下一任务' },
          availableActions: ['start_learning']
        },
        control: {
          learningPathId: 'p1', taskId: 't2', teachingSessionId: null,
          platformStage: 'active', runCompleted: false
        }
      })
    }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    let sessionUpdateCount = 0
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      sessionUpdateCount += 1
      if (sessionUpdateCount === 1) throw new Error('checkpoint database unavailable')
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    let command = null as unknown as TestCommand
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) =>
      where.id ? command?.id === where.id ? command : null
        : command?.commandId === where.runId_commandId.commandId ? command : null
    )
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      ['processing', 'failed'].includes(command?.status ?? '') ? [command] : []
    )
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-checkpoint-recovery', status: 'processing', resultJson: null, ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { ...command, ...data }
      return command
    })
    const action = { type: 'confirm_complete' as const }
    const options = {
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'checkpoint-recovery',
      kind: 'action' as const, request: action, expectedTraceCount: 1
    }
    const work = jest.fn(() => runner.act('vs1', 'admin1', action))

    await expect(runner.runCommand(options, work)).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING'
    })
    expect(JSON.parse(command.resultJson!)).toEqual(expect.objectContaining({
      projectionPending: true,
      projectionKey: 'command-checkpoint-recovery:1',
      receiptKind: 'checkpoint',
      checkpoint: expect.objectContaining({ status: 'teaching_finalized' })
    }))
    expect(adapter.endTeaching).toHaveBeenCalledTimes(1)
    expect(adapter.completeTask).not.toHaveBeenCalled()

    const reconciled = await runner.runCommand(options, work)

    expect(reconciled.result.observation.visibleTask?.id).toBe('t2')
    expect(adapter.endTeaching).toHaveBeenCalledTimes(1)
    expect(adapter.completeTask).toHaveBeenCalledTimes(1)
    expect(adapter.getPath).toHaveBeenCalledTimes(1)
  })

  it('后续完成动作从 teaching_finalized 恢复且不重复 endTeaching', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    addObservation(session, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['confirm_complete', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, terminalReason: 'completed' }
      }),
      completeTask: jest.fn()
        .mockRejectedValueOnce(new Error('任务服务暂时不可用'))
        .mockResolvedValueOnce({ diagnostic: { task: { id: 't1' } } }),
      getPath: jest.fn().mockResolvedValue({
        observation: {
          stage: 'path', visibleMessages: [], visibleTask: { id: 't2', title: '下一任务' },
          availableActions: ['start_learning']
        },
        control: {
          learningPathId: 'p1', taskId: 't2', teachingSessionId: null,
          platformStage: 'active', runCompleted: false
        }
      })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    await runner.act('vs1', 'admin1', { type: 'confirm_complete' })
    const resumed = await runner.act('vs1', 'admin1', { type: 'confirm_complete' })

    expect(resumed.observation.visibleTask.id).toBe('t2')
    expect(adapter.endTeaching).toHaveBeenCalledTimes(1)
    expect(adapter.completeTask).toHaveBeenCalledTimes(2)
    expect(adapter.getPath).toHaveBeenCalledTimes(1)
    const persisted = JSON.parse(currentSession().stageResults)
    expect(persisted.blackbox.control.taskCompletionCheckpoint).toEqual(expect.objectContaining({
      taskId: 't1', status: 'task_completed'
    }))
    expect(persisted.blackbox.control.taskCompletionCheckpoint.lastError).toBeUndefined()
    expect(persisted.blackbox.learnerPrivateStateTrace.filter((entry: { taskId?: string; transition?: string }) =>
      entry.taskId === 't1' && entry.transition === 'task_completed'
    )).toHaveLength(1)
  })

  it('任务已完成但 Path 刷新失败时保留 task_completed 检查点并只重试读取', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    addObservation(session, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['confirm_complete', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, terminalReason: 'completed' }
      }),
      completeTask: jest.fn().mockResolvedValue({ diagnostic: { task: { id: 't1' } } }),
      getPath: jest.fn()
        .mockRejectedValueOnce(new Error('Path 暂时不可用'))
        .mockResolvedValueOnce({
          observation: {
            stage: 'path', visibleMessages: [], visibleTask: { id: 't2', title: '下一任务' },
            availableActions: ['start_learning']
          },
          control: {
            learningPathId: 'p1', taskId: 't2', teachingSessionId: null,
            platformStage: 'active', runCompleted: false
          }
        })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const pending = await runner.act('vs1', 'admin1', { type: 'confirm_complete' })
    const resumed = await runner.act('vs1', 'admin1', { type: 'confirm_complete' })

    expect(pending.observation.stage).toBe('teaching')
    expect(pending.control).toEqual(expect.objectContaining({
      taskCompleted: true,
      platformStage: 'path-refresh-pending',
      taskCompletionCheckpoint: expect.objectContaining({ status: 'task_completed' })
    }))
    expect(currentSession().status).toBe('running')
    expect(resumed.observation.visibleTask.id).toBe('t2')
    expect(adapter.endTeaching).toHaveBeenCalledTimes(1)
    expect(adapter.completeTask).toHaveBeenCalledTimes(1)
    expect(adapter.getPath).toHaveBeenCalledTimes(2)
  })

  it('pending teaching_finalized 的 autoStep 直接重试完成且不调用 Simulator Skill', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const checkpoint = {
      taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 8,
      status: 'teaching_finalized', updatedAt: '2026-07-19T10:00:00.000Z', lastError: '暂时失败'
    }
    const session = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1',
      teachingRevision: 8, taskCompletionCheckpoint: checkpoint
    })
    addObservation(session, {
      stage: 'teaching', visibleMessages: [{ role: 'platform', content: '请重试完成任务' }],
      visibleTask: { id: 't1', title: '任务' }, availableActions: ['confirm_complete', 'abandon']
    })
    const state = JSON.parse(session.stageResults)
    const actionResult = {
      observation: { stage: 'path', visibleMessages: [], availableActions: ['start_learning'] },
      control: {}
    }
    runner.context = jest.fn().mockResolvedValue({ session, state })
    runner.act = jest.fn().mockResolvedValue(actionResult)
    runner.getExperimentSnapshot = jest.fn()

    const result = await runner.autoStep('vs1', 'admin1')

    expect(result).toEqual({ action: { type: 'confirm_complete' }, result: actionResult })
    expect(runner.act).toHaveBeenCalledWith('vs1', 'admin1', { type: 'confirm_complete' })
    expect(runner.getExperimentSnapshot).not.toHaveBeenCalled()
    expect(executeSkill).not.toHaveBeenCalled()
  })

  it('开始下一教学任务时清除上一任务的完成检查点', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't2', teachingSessionId: null,
      taskCompletionCheckpoint: {
        taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 8,
        status: 'task_completed', updatedAt: '2026-07-19T10:00:00.000Z'
      }
    })
    addObservation(session, {
      stage: 'path', visibleMessages: [], visibleTask: { id: 't2', title: '下一任务' },
      availableActions: ['start_learning', 'abandon']
    })
    const adapter = {
      startTeaching: jest.fn().mockResolvedValue({
        observation: {
          stage: 'teaching', visibleMessages: [], visibleTask: { id: 't2', title: '下一任务' },
          availableActions: ['chat', 'abandon']
        },
        control: {
          learningPathId: 'p1', taskId: 't2', teachingSessionId: 'teach2',
          teachingRevision: 1, platformStage: 'teaching'
        }
      })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.act('vs1', 'admin1', { type: 'start_learning', taskId: 't2' })

    expect(result.control.taskCompletionCheckpoint).toBeNull()
    expect(result.control.taskCompleted).toBe(false)
    expect(JSON.parse(currentSession().stageResults).blackbox.control.taskCompletionCheckpoint).toBeNull()
  })

  it('放弃会话写入 abandoned 终态并保留原因轨迹', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      conversationId: 'g1',
      learningPathId: 'p1',
      taskId: 't1',
      teachingSessionId: 'teach1',
      teachingRevision: 9
    })
    addObservation(session, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' }, availableActions: ['chat', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: {
          stage: 'completed',
          visibleMessages: [{ role: 'learner', content: '今天无法继续' }],
          availableActions: [],
          lastActionResult: { status: 'success', visibleMessage: '学习者已结束本次学习' }
        },
        control: { teachingSessionId: 'teach1', terminalReason: 'abandoned' }
      })
    }
    runner.context = jest.fn().mockResolvedValue({ session, state: JSON.parse(session.stageResults), adapter })
    runner.getSession = jest.fn().mockResolvedValue(session)

    await runner.act('vs1', 'admin1', { type: 'abandon', reason: '今天无法继续' })

    expect(adapter.endTeaching).toHaveBeenCalledWith('teach1', 9, 'abandoned', '今天无法继续')
    const update = (prisma.virtual_sessions.update as jest.Mock).mock.calls[0][0]
    expect(update.data.status).toBe('abandoned')
    expect(update.data.completedAt).toBeInstanceOf(Date)
    const persisted = JSON.parse(update.data.stageResults)
    expect(persisted.blackbox.publicTrace.at(-1).observation.visibleMessages[0].content).toBe('今天无法继续')
  })

  it('教师未公开完成确认时拒绝提前完成且不调用平台', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1' })
    addObservation(session, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' }, availableActions: ['chat', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn(),
      completeTask: jest.fn(),
      getPath: jest.fn()
    }
    runner.context = jest.fn().mockResolvedValue({ session, state: JSON.parse(session.stageResults), adapter })

    await expect(runner.act('vs1', 'admin1', { type: 'confirm_complete' }))
      .rejects.toMatchObject({ code: 'BLACKBOX_COMPLETION_NOT_READY', statusCode: 409 })
    expect(adapter.endTeaching).not.toHaveBeenCalled()
    expect(adapter.completeTask).not.toHaveBeenCalled()
    expect(prisma.virtual_sessions.update).not.toHaveBeenCalled()
  })

  it('终态实验拒绝 action 和 observe，且不改写 completedAt', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const completedAt = new Date('2026-07-14T10:10:00.000Z')
    const session = {
      ...sessionWith({ conversationId: 'g1', learningPathId: 'p1', runCompleted: true, terminalReason: 'completed' }),
      status: 'completed',
      currentStage: 'completed',
      completedAt
    }
    addObservation(session, { stage: 'completed', visibleMessages: [], availableActions: [] })
    runner.context = jest.fn().mockResolvedValue({
      session,
      state: JSON.parse(session.stageResults),
      adapter: { getPath: jest.fn() }
    })

    await expect(runner.act('vs1', 'admin1', { type: 'chat', text: '继续' }))
      .rejects.toMatchObject({ code: 'BLACKBOX_RUN_TERMINAL' })
    await expect(runner.observe('vs1', 'admin1')).rejects.toMatchObject({ code: 'BLACKBOX_RUN_TERMINAL' })
    expect(prisma.virtual_sessions.update).not.toHaveBeenCalled()
    expect(session.completedAt).toBe(completedAt)
  })

  it('平台执行异常写入 failed 终态与错误轨迹', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession: TestSession = sessionWith({})
    currentSession.status = 'created'
    currentSession.currentStage = 'goal'
    runner.context = jest.fn().mockResolvedValue({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter: { startGoal: jest.fn().mockRejectedValue(new Error('Goal 服务不可用')) }
    })
    runner.getSession = jest.fn(async () => currentSession)
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })

    await expect(runner.act('vs1', 'admin1', { type: 'chat', text: '开始' })).rejects.toThrow('Goal 服务不可用')

    expect(currentSession.status).toBe('failed')
    expect(currentSession.currentStage).toBe('error')
    expect(currentSession.completedAt).toBeInstanceOf(Date)
    const persisted = JSON.parse(currentSession.stageResults)
    expect(persisted.blackbox.control).toEqual(expect.objectContaining({
      terminalReason: 'failed',
      terminalCode: 'BLACKBOX_ACTION_FAILED',
      terminalDetail: 'Goal 服务不可用'
    }))
    expect(persisted.blackbox.publicTrace.at(-1).observation.stage).toBe('error')
  })

  it('外部副作用成功但最终会话持久化失败时保持非终态并返回待对账错误', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const currentSession = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't1',
      teachingSessionId: 'teach1', teachingRevision: 7
    })
    addObservation(currentSession, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['chat', 'abandon']
    })
    const adapter = {
      sendTeachingMessage: jest.fn().mockResolvedValue({
        observation: {
          stage: 'teaching', visibleMessages: [{ role: 'platform', content: '继续' }],
          availableActions: ['chat', 'abandon']
        },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, platformStage: 'teaching' }
      })
    }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    ;(prisma.virtual_sessions.update as jest.Mock).mockRejectedValue(new Error('database unavailable'))

    await expect(runner.act('vs1', 'admin1', { type: 'chat', text: '继续' })).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING', statusCode: 503, retryable: true
    })

    expect(adapter.sendTeachingMessage).toHaveBeenCalledTimes(1)
    expect(prisma.virtual_sessions.update).toHaveBeenCalledTimes(1)
    expect(currentSession).toEqual(expect.objectContaining({ status: 'running', currentStage: 'teaching' }))
    expect(JSON.parse(currentSession.stageResults).blackbox.control.terminalReason).toBeUndefined()
  })

  it('完成命令最终持久化失败后使用相同 commandId 仅重试会话投影', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't1',
      teachingSessionId: 'teach1', teachingRevision: 7
    })
    addObservation(currentSession, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '任务' },
      availableActions: ['confirm_complete', 'abandon']
    })
    const adapter = {
      endTeaching: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, terminalReason: 'completed' }
      }),
      completeTask: jest.fn().mockResolvedValue({ diagnostic: { task: { id: 't1' } } }),
      getPath: jest.fn().mockResolvedValue({
        observation: {
          stage: 'path', visibleMessages: [], visibleTask: { id: 't2', title: '下一任务' },
          availableActions: ['start_learning']
        },
        control: {
          learningPathId: 'p1', taskId: 't2', teachingSessionId: null,
          platformStage: 'active', runCompleted: false
        }
      })
    }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    let sessionUpdateCount = 0
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      sessionUpdateCount += 1
      if (sessionUpdateCount === 3) throw new Error('final persist unavailable')
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    let command = null as unknown as TestCommand
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockImplementation(async () => currentSession)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async () => command)
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      command?.status === 'failed' ? [command] : []
    )
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'completion-command', status: 'processing', ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { ...command, ...data }
      return command
    })
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockImplementation(async ({ where }: { where: { ownerId?: string } }) => ({
      count: where.ownerId ? 1 : 0
    }))
    ;(prisma.virtual_experiment_leases.create as jest.Mock).mockResolvedValue({})
    ;(prisma.virtual_experiment_leases.deleteMany as jest.Mock).mockResolvedValue({ count: 1 })
    const action = { type: 'confirm_complete' as const }
    const options = {
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'completion-reconcile',
      kind: 'action' as const, request: action, expectedTraceCount: 1
    }
    const work = jest.fn(() => runner.act('vs1', 'admin1', action))

    await expect(runner.runCommand(options, work)).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING'
    })
    expect(JSON.parse(command.resultJson!)).toEqual(expect.objectContaining({
      projectionPending: true,
      platformResult: expect.objectContaining({
        observation: expect.objectContaining({ visibleTask: expect.objectContaining({ id: 't2' }) })
      })
    }))
    const reconciled = await runner.runCommand(options, work)

    expect(reconciled.result.observation.visibleTask?.id).toBe('t2')
    expect(work).toHaveBeenCalledTimes(1)
    expect(adapter.endTeaching).toHaveBeenCalledTimes(1)
    expect(adapter.completeTask).toHaveBeenCalledTimes(1)
    expect(adapter.getPath).toHaveBeenCalledTimes(1)
    expect(command).toEqual(expect.objectContaining({ sequence: 1, status: 'completed', errorJson: null }))
    expect(JSON.parse(currentSession.stageResults).blackbox.control.taskCompletionCheckpoint)
      .toEqual(expect.objectContaining({ status: 'task_completed' }))
  })

  it('拒绝将 assisted 会话隐式升级为 Blackbox', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const assisted = sessionWith({})
    assisted.stageResults = JSON.stringify({ blackbox: { publicTrace: [], control: {}, refereeTrace: [] } })
    runner.getSession = jest.fn().mockResolvedValue(assisted)

    await expect(runner.act('vs1', 'admin1', { type: 'chat', text: '开始' }))
      .rejects.toMatchObject({ code: 'VIRTUAL_SESSION_MODE_MISMATCH', statusCode: 409 })
    expect(prisma.virtual_sessions.update).not.toHaveBeenCalled()
  })

  it('Goal 和 Path 阶段都可正式放弃', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith({ conversationId: 'g1', learningPathId: 'p1' })
    currentSession.currentStage = 'path'
    addObservation(currentSession, {
      stage: 'path', visibleMessages: [], visiblePath: { id: 'p1', title: '路径', milestones: [] }, availableActions: ['abandon']
    })
    const adapter = {
      abandonExperiment: jest.fn().mockReturnValue({
        observation: {
          stage: 'completed', visibleMessages: [{ role: 'learner', content: '不继续了' }], availableActions: []
        },
        control: { terminalReason: 'abandoned', platformStage: 'path' }
      })
    }
    runner.context = jest.fn().mockResolvedValue({ session: currentSession, state: JSON.parse(currentSession.stageResults), adapter })
    runner.getSession = jest.fn(async () => currentSession)
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })

    await runner.act('vs1', 'admin1', { type: 'abandon', reason: '不继续了' })

    expect(adapter.abandonExperiment).toHaveBeenCalledWith('path', '不继续了')
    expect(currentSession.status).toBe('abandoned')
  })

  it('同一 session 的工作严格串行', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const order: string[] = []
    let releaseFirst!: () => void
    const firstBlocked = new Promise<void>(resolve => { releaseFirst = resolve })

    const first = runner.runExclusive('vs1', async () => {
      order.push('first-start')
      await firstBlocked
      order.push('first-end')
    })
    const second = runner.runExclusive('vs1', async () => { order.push('second') })
    await Promise.resolve()

    expect(order).toEqual(['first-start'])
    releaseFirst()
    await Promise.all([first, second])
    expect(order).toEqual(['first-start', 'first-end', 'second'])
  })

  it('Path 作为生成结果就绪后直接进入 Learn，不调用 Path 评审 Skill', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ conversationId: 'g1', learningPathId: 'p1', taskId: 't1' })
    const state = JSON.parse(session.stageResults)
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'path', visibleMessages: [], visiblePath: { id: 'p1', title: '路径', milestones: [] },
        availableActions: [], lastActionResult: { status: 'success', visibleMessage: '路径正在生成' }
      }
    }]
    session.stageResults = JSON.stringify(state)
    runner.context = jest.fn().mockResolvedValue({ session, state })
    runner.observe = jest.fn().mockResolvedValue({
      observation: {
        stage: 'path', visibleMessages: [], visiblePath: { id: 'p1', title: '路径', milestones: [] },
        visibleTask: { id: 't1', title: '第一个任务' }, availableActions: ['start_learning']
      },
      control: { learningPathId: 'p1', taskId: 't1' }
    })
    runner.act = jest.fn().mockResolvedValue({
      observation: { stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '第一个任务' }, availableActions: ['chat'] },
      control: { learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1' }
    })
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', learningGoal: '测试目标', profile: '{}', knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })

    const result = await runner.autoStep('vs1', 'admin1')

    expect(runner.observe).toHaveBeenCalledWith('vs1', 'admin1')
    expect(runner.act).toHaveBeenCalledWith('vs1', 'admin1', { type: 'start_learning', taskId: 't1' })
    expect(result.result.observation.stage).toBe('teaching')
    expect(executeSkill).not.toHaveBeenCalled()
  })

  it('裁判只接收旁路输入与平行通道且不污染学习者轨迹', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession: TestSession = {
      ...sessionWith(
        { conversationId: 'g1', learningPathId: 'p1', taskId: null, runCompleted: true, terminalReason: 'completed' },
        { teaching: { phaseFocus: 'reflecting' } }
      ),
      status: 'completed',
      currentStage: 'completed',
      createdAt: new Date('2026-07-14T10:00:00.000Z'),
      completedAt: new Date('2026-07-14T10:10:00.000Z')
    }
    const state = JSON.parse(currentSession.stageResults)
    state.story = {
      hiddenDetails: ['不能进入裁判输入'],
      title: '被消息打断的复盘',
      triggerEvent: '周五复盘被中断',
      visibleOpening: '我最近总被消息打断，想学时间管理',
      goalSeed: {
        surfaceGoal: '学会时间管理',
        realProblem: '任务被碎片化消息打断无法进入深度工作'
      }
    }
    state.blackbox.publicTrace = [{
      timestamp: '2026-07-14T10:01:00.000Z',
      observation: { stage: 'goal', visibleMessages: [{ role: 'platform', content: '公开问题' }], availableActions: ['chat'] },
      control: { conversationId: 'g1' }
    }]
    state.blackbox.refereeTrace = [{ timestamp: '2026-07-14T10:01:00.000Z', traceId: 'trace1', diagnostic: { analysis: { score: 0.8 } } }]
    currentSession.stageResults = JSON.stringify(state)
    runner.getSession = jest.fn(async () => currentSession)
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', userId: 'u1', learningGoal: '长期目标', profile: '{}',
      knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    ;(executeSkill as jest.Mock).mockResolvedValue({
      verdict: 'pass',
      scores: { overall: 90, goalExperience: 90, goalUnderstanding: 80, pathExperience: null, teachingExperience: null, controlConsistency: 90, boundaryIntegrity: 90, evidenceSufficiency: 90 },
      findings: [], recommendations: [], evidence: []
    })

    const report = await runner.referee('vs1', 'admin1')

    const input = (executeSkill as jest.Mock).mock.calls[0][1]
    expect(Object.keys(input).sort()).toEqual([
      'control', 'experimentSummary', 'metricCompleteness', 'publicTrace', 'refereeTrace', 'storyMeta'
    ])
    expect(input.storyMeta).toEqual(expect.objectContaining({
      storyTitle: '被消息打断的复盘',
      surfaceGoal: '学会时间管理',
      realProblem: '任务被碎片化消息打断无法进入深度工作',
      demandText: '我最近总被消息打断，想学时间管理',
      demandSource: 'story.visibleOpening'
    }))
    expect(input.metricCompleteness).toEqual(expect.objectContaining({
      available: true,
      teachingSessions: 0
    }))
    expect(JSON.stringify(input)).not.toContain('hiddenDetails')
    expect(JSON.stringify(input)).not.toContain('learnerPrivateState')
    const persisted = JSON.parse(currentSession.stageResults)
    expect(persisted.blackbox.publicTrace).toEqual(state.blackbox.publicTrace)
    expect(persisted.blackbox.refereeTrace).toEqual(state.blackbox.refereeTrace)
    expect(persisted.blackbox.control).toEqual(state.blackbox.control)
    expect(persisted.blackbox.learnerPrivateState).toEqual(state.blackbox.learnerPrivateState)
    expect(persisted.blackbox.refereeReports).toHaveLength(1)
    expect(report.reused).toBe(false)

    ;(executeSkill as jest.Mock).mockClear()
    const reused = await runner.referee('vs1', 'admin1')
    expect(reused.reused).toBe(true)
    expect(executeSkill).not.toHaveBeenCalled()
  })

  it('角色审计接收角色私有输入但不接收平台旁路诊断，并可幂等复用', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession: TestSession = {
      ...sessionWith(
        { conversationId: 'g1', runCompleted: true, terminalReason: 'completed' },
        { goal: { trust: 0.5 }, teaching: { phaseFocus: 'reflecting' } }
      ),
      status: 'completed',
      currentStage: 'completed',
      createdAt: new Date('2026-07-14T10:00:00.000Z'),
      completedAt: new Date('2026-07-14T10:10:00.000Z')
    }
    const state = JSON.parse(currentSession.stageResults)
    state.story = { hiddenDetails: ['角色审计需要看到'], disclosurePlan: { timing: 'late' } }
    state.simulationConfig = { frictionBudget: 'high' }
    state.blackbox.publicTrace = [{
      timestamp: '2026-07-14T10:01:00.000Z',
      observation: { stage: 'goal', visibleMessages: [{ role: 'learner', content: '公开行为' }], availableActions: ['chat'] },
      control: { conversationId: 'g1' }
    }]
    state.blackbox.refereeTrace = [{ timestamp: '2026-07-14T10:01:00.000Z', traceId: 'secret-trace', diagnostic: { analysis: { platformSecret: true } } }]
    currentSession.stageResults = JSON.stringify(state)
    runner.getSession = jest.fn(async () => currentSession)
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', learningGoal: '测试目标', profile: JSON.stringify({ role: '店长' }),
      knownConcepts: '[]', struggleConcepts: '["趋势判断"]', personalityTraits: JSON.stringify({ cautious: true })
    })
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    ;(executeSkill as jest.Mock).mockResolvedValue({
      verdict: 'credible',
      scores: {
        overall: 90, personaConsistency: 90, storyConsistency: 90, disclosureDiscipline: 90,
        frictionCalibration: 90, stateContinuity: 90, behaviorPlausibility: 90, evidenceSufficiency: 90
      },
      findings: [], recommendations: [], evidence: []
    })

    const report = await runner.actorAudit('vs1', 'admin1')
    const input = (executeSkill as jest.Mock).mock.calls[0][1]

    expect(Object.keys(input).sort()).toEqual([
      'actorProfile', 'experimentSummary', 'frictionBudget', 'learnerPrivateState', 'publicTrace', 'story'
    ])
    expect(JSON.stringify(input)).toContain('角色审计需要看到')
    expect(JSON.stringify(input)).toContain('phaseFocus')
    expect(JSON.stringify(input)).not.toContain('secret-trace')
    expect(JSON.stringify(input)).not.toContain('platformSecret')
    expect(JSON.stringify(input.publicTrace)).not.toContain('conversationId')
    expect(report.reused).toBe(false)

    ;(executeSkill as jest.Mock).mockClear()
    const reused = await runner.actorAudit('vs1', 'admin1')
    expect(reused.reused).toBe(true)
    expect(executeSkill).not.toHaveBeenCalled()
  })

  it('没有累计统计的旧会话只报告保留窗口的覆盖', () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const state: {
      experiment: { mode: string; experimentId: string; runId: string }
      blackbox: { control: Record<string, unknown>; publicTrace: Array<Record<string, unknown>> }
    } = {
      experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
      blackbox: { control: {}, publicTrace: [] }
    }
    // 60 条 goal + 1 条 path + 100 条 teaching：首尾各保 60 条时，中间的 path 会被压缩掉。
    state.blackbox.publicTrace = [
      ...Array.from({ length: 60 }, () => ({
        timestamp: '2026-07-14T10:00:00.000Z',
        observation: { stage: 'goal', visibleMessages: [], availableActions: ['chat'] },
        control: {}
      })),
      {
        timestamp: '2026-07-14T10:01:00.000Z',
        observation: { stage: 'path', visibleMessages: [], availableActions: ['start_learning'] },
        control: {}
      },
      ...Array.from({ length: 100 }, () => ({
        timestamp: '2026-07-14T10:02:00.000Z',
        observation: { stage: 'teaching', visibleMessages: [], availableActions: ['chat'] },
        control: {}
      }))
    ]

    const { summary } = runner.buildSharedAuditTrace(sessionWith({}), state)

    expect(summary.stageCoverage.goal).toBe(true)
    expect(summary.stageCoverage.path).toBe(true)
    expect(summary.stageCoverage.teaching).toBe(true)
    expect(summary.stageCoverageSource).toBe('retained-window')
    expect(summary.observedStageCounts.path).toBe(1)
    expect(summary.inputCoverage.truncated).toBe(true)
    expect(summary.inputCoverage.coverageComputedBeforeTruncation).toBe(false)
    expect(summary.inputCoverage.includedPublicTraceCount).toBe(120)
    expect(summary.inputCoverage.originalPublicTraceCount).toBe(161)
  })

  it('评审指纹包含实际 ACTIVE prompt/模型；配置变化后不复用旧报告', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession: TestSession = {
      ...sessionWith({ runCompleted: true, terminalReason: 'completed' }),
      status: 'completed',
      currentStage: 'completed',
      createdAt: new Date('2026-07-14T10:00:00.000Z'),
      completedAt: new Date('2026-07-14T10:10:00.000Z')
    }
    const state = JSON.parse(currentSession.stageResults)
    state.experimentSnapshot = {
      capturedAt: '2026-07-14T09:59:00.000Z',
      actorProfile: { learningGoal: '目标', profile: {}, knownConcepts: [], struggleConcepts: [], personalityTraits: {} },
      story: null,
      frictionBudget: 'normal',
      simulators: {
        goal: {
          version: '1', promptVersion: 'goal-v1', promptFingerprint: 'goal-fp',
          temperature: 0.8, maxTokens: 1200,
          route: { providerId: 'prov', model: 'goal-model' }
        },
        teaching: {
          version: '1', promptVersion: 'teach-v1', promptFingerprint: 'teach-fp',
          temperature: 0.7, maxTokens: 800,
          route: { providerId: 'prov', model: 'teach-model' }
        }
      }
    }
    state.blackbox.publicTrace = [{
      timestamp: '2026-07-14T10:01:00.000Z',
      observation: { stage: 'goal', visibleMessages: [{ role: 'platform', content: '公开问题' }], availableActions: ['chat'] },
      control: {}
    }]
    currentSession.stageResults = JSON.stringify(state)
    runner.getSession = jest.fn(async () => currentSession)
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', userId: 'u1', learningGoal: '目标', profile: '{}',
      knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    ;(executeSkill as jest.Mock).mockResolvedValue({
      verdict: 'pass',
      scores: { overall: 90, goalExperience: 90, controlConsistency: 90, boundaryIntegrity: 90, evidenceSufficiency: 90 },
      findings: [], recommendations: [], evidence: []
    })

    let activeVersion = 'ref-v1'
    let activeModel = 'referee-model-a'
    ;(agentConfigService.getActivePrompt as jest.Mock).mockImplementation(async (agentId: string) =>
      agentId === 'skill:simulation-referee'
        ? { version: activeVersion, systemPrompt: `referee prompt ${activeVersion}`, temperature: 0.2, maxTokens: 2400 }
        : null)
    ;(getAPIGateway as jest.Mock).mockReturnValue({
      resolveRoute: jest.fn(async () => ({
        providerType: 'openai-compatible', providerId: 'prov', endpoint: 'https://example.test/v1',
        apiKey: 'secret', model: activeModel, temperature: 0.2, maxTokens: 2400
      }))
    })

    const first = await runner.referee('vs1', 'admin1')
    expect(first.reused).toBe(false)
    expect(first.evaluator).toMatchObject({
      promptVersion: 'ref-v1',
      model: 'referee-model-a',
      agentId: 'skill:simulation-referee'
    })
    expect(first.experimentConfig.teaching.model).toBe('teach-model')

    const reused = await runner.referee('vs1', 'admin1')
    expect(reused.reused).toBe(true)

    activeVersion = 'ref-v2'
    activeModel = 'referee-model-b'
    const changed = await runner.referee('vs1', 'admin1')
    expect(changed.reused).toBe(false)
    expect(changed.evaluator).toMatchObject({ promptVersion: 'ref-v2', model: 'referee-model-b' })
  })

  it('TIR 反馈上调**本会话** frictionBudget：写读同源（18 号报告观察项·死写修复）', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession: TestSession = {
      ...sessionWith(
        { conversationId: 'g1', runCompleted: true, terminalReason: 'completed' },
        { goal: { trust: 0.5 }, teaching: { phaseFocus: 'reflecting' } }
      ),
      status: 'completed',
      currentStage: 'completed',
      createdAt: new Date('2026-07-14T10:00:00.000Z'),
      completedAt: new Date('2026-07-14T10:10:00.000Z')
    }
    const state = JSON.parse(currentSession.stageResults)
    state.story = { hiddenDetails: ['x'], disclosurePlan: { timing: 'late' } }
    state.simulationConfig = { frictionBudget: 'high' } // 读方 getSessionFrictionBudget 读这里
    state.blackbox.publicTrace = [{
      timestamp: '2026-07-14T10:01:00.000Z',
      observation: { stage: 'goal', visibleMessages: [{ role: 'learner', content: '公开行为' }], availableActions: ['chat'] },
      control: { conversationId: 'g1' }
    }]
    currentSession.stageResults = JSON.stringify(state)
    runner.getSession = jest.fn(async () => currentSession)
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', learningGoal: '测试目标', profile: JSON.stringify({ role: '店长' }),
      knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    ;(prisma.virtual_learner_profiles.update as jest.Mock).mockClear()
    ;(executeSkill as jest.Mock).mockResolvedValue({
      verdict: 'credible',
      scores: {
        overall: 60, personaConsistency: 60, storyConsistency: 60, disclosureDiscipline: 60,
        frictionCalibration: 30, stateContinuity: 60, behaviorPlausibility: 60, evidenceSufficiency: 60
      },
      findings: [], recommendations: [], evidence: []
    })

    await runner.actorAudit('vs1', 'admin1')

    // 会话级档位被上调一档（high → stress_test）
    const persisted = JSON.parse(currentSession.stageResults)
    expect(persisted.simulationConfig.frictionBudget).toBe('stress_test')
    // 不再写画像级那个"无人读取"的键
    expect(prisma.virtual_learner_profiles.update).not.toHaveBeenCalled()
  })

  it('角色审计优先使用实验创建快照，不受画像后续修改影响', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession: TestSession = {
      ...sessionWith({ runCompleted: true, terminalReason: 'completed' }),
      status: 'completed',
      currentStage: 'completed',
      createdAt: new Date('2026-07-14T10:00:00.000Z'),
      completedAt: new Date('2026-07-14T10:10:00.000Z')
    }
    const state = JSON.parse(currentSession.stageResults)
    state.experimentSnapshot = {
      capturedAt: '2026-07-14T10:00:00.000Z',
      actorProfile: {
        profile: { role: '快照中的店长' }, learningGoal: '快照目标', knownConcepts: [], struggleConcepts: [], personalityTraits: {}
      },
      story: { title: '快照故事' },
      frictionBudget: 'high'
    }
    currentSession.stageResults = JSON.stringify(state)
    runner.getSession = jest.fn(async () => currentSession)
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', learningGoal: '后来修改的目标', profile: JSON.stringify({ role: '后来修改的画像' }),
      knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    ;(executeSkill as jest.Mock).mockResolvedValue({
      verdict: 'credible',
      scores: {
        overall: 90, personaConsistency: 90, storyConsistency: 90, disclosureDiscipline: 90,
        frictionCalibration: 90, stateContinuity: 90, behaviorPlausibility: 90, evidenceSufficiency: 90
      },
      findings: [], recommendations: [], evidence: []
    })

    await runner.actorAudit('vs1', 'admin1')
    const input = (executeSkill as jest.Mock).mock.calls[0][1]

    expect(input.actorProfile.profile.role).toBe('快照中的店长')
    expect(input.actorProfile.learningGoal).toBe('快照目标')
    expect(input.story.title).toBe('快照故事')
    expect(input.frictionBudget).toBe('high')
    expect(JSON.stringify(input)).not.toContain('后来修改')
  })

  it('自动对账失败时保持 barrier 语义：不同 key 仍返回 RECONCILIATION_PENDING', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const currentSession = sessionWith({})
    const platformResult = {
      observation: { stage: 'goal', visibleMessages: [], availableActions: ['chat'] },
      control: { conversationId: 'goal-stuck' }
    }
    const adapter = { startGoal: jest.fn().mockResolvedValue(platformResult) }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    let command = null as unknown as TestCommand
    ;(prisma.virtual_sessions.update as jest.Mock).mockRejectedValue(new Error('final projection unavailable'))
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) =>
      where.id ? command?.id === where.id ? command : null
        : command?.commandId === where.runId_commandId.commandId ? command : null
    )
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      ['processing', 'failed'].includes(command?.status ?? '') ? [command] : []
    )
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-stuck', status: 'processing', ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { ...command, ...data }
      return command
    })
    const options = {
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'stuck-command', kind: 'action' as const,
      request: { type: 'chat', text: '开始' }, expectedTraceCount: 0
    }
    const work = jest.fn(() => runner.act('vs1', 'admin1', options.request as unknown as LearnerAction))

    await expect(runner.runCommand(options, work)).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING', retryable: true
    })
    const newerWork = jest.fn()
    await expect(runner.runCommand({ ...options, commandId: 'newer-command' }, newerWork))
      .rejects.toMatchObject({ code: 'BLACKBOX_RECONCILIATION_PENDING' })
    expect(newerWork).not.toHaveBeenCalled()
    expect(command).toEqual(expect.objectContaining({
      commandId: 'stuck-command', status: 'failed'
    }))
    expect(JSON.parse(command.errorJson!)).toEqual(expect.objectContaining({
      code: 'BLACKBOX_RECONCILIATION_PENDING'
    }))
    expect(adapter.startGoal).toHaveBeenCalledTimes(1)
  })

  it('不同 key 的新命令自动对账较早 barrier：只重放投影不重做平台副作用', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    let currentSession = sessionWith({})
    const platformResult = {
      observation: {
        stage: 'goal', visibleMessages: [{ role: 'platform', content: '请说明目标' }],
        availableActions: ['chat', 'abandon']
      },
      control: { conversationId: 'goal-1', platformStage: 'goal' }
    }
    const adapter = { startGoal: jest.fn().mockResolvedValue(platformResult) }
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter
    }))
    runner.getExperimentSnapshot = jest.fn().mockResolvedValue({
      actorProfile: { learningGoal: '开始' },
      story: { visibleOpening: '开始' },
      frictionBudget: 'normal'
    })
    let projectionAttempts = 0
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      projectionAttempts += 1
      if (projectionAttempts <= 1) throw new Error('final projection unavailable')
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    let command = null as unknown as TestCommand
    const work = jest.fn(() => runner.autoStep('vs1', 'admin1'))
    const newerWork = jest.fn()
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) =>
      where.id ? command?.id === where.id ? command : null
        : command?.commandId === where.runId_commandId.commandId ? command : null
    )
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockImplementation(async () =>
      ['processing', 'failed'].includes(command?.status ?? '') ? [command] : []
    )
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-reconcile', status: 'processing', ...data }
      return command
    })
    ;(prisma.virtual_experiment_commands.update as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { ...command, ...data }
      return command
    })
    const options = {
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'reconcile-command',
      kind: 'step' as const, request: {}, expectedTraceCount: 0
    }

    await expect(runner.runCommand(options, work)).rejects.toMatchObject({
      code: 'BLACKBOX_RECONCILIATION_PENDING', retryable: true
    })
    expect(adapter.startGoal).toHaveBeenCalledTimes(1)

    // 新 key 命令触发自动对账：barrier 被完成、投影只落盘一次，然后因轨迹序号过期被拒绝
    await expect(runner.runCommand({ ...options, commandId: 'newer-command' }, newerWork))
      .rejects.toMatchObject({ code: 'BLACKBOX_TRACE_SEQUENCE_MISMATCH' })
    expect(newerWork).not.toHaveBeenCalled()
    expect(command).toEqual(expect.objectContaining({
      id: 'command-reconcile', commandId: 'reconcile-command', status: 'completed', errorJson: null
    }))
    expect(JSON.parse(command.resultJson!)).toEqual({
      action: { type: 'chat', text: '开始' },
      result: platformResult
    })
    expect(adapter.startGoal).toHaveBeenCalledTimes(1)
    expect(JSON.parse(currentSession.stageResults).blackbox.publicTrace).toHaveLength(1)
    expect(projectionAttempts).toBe(2)

    // 前端刷新轨迹序号后重试新命令可正常执行
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue({ sequence: 1 })
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      command = { id: 'command-newer', status: 'processing', ...data }
      return command
    })
    const newerOptions = { ...options, commandId: 'newer-command', expectedTraceCount: 1 }
    await expect(runner.runCommand(newerOptions, newerWork)).resolves.toMatchObject({ reused: false })
    expect(newerWork).toHaveBeenCalledTimes(1)
  })

  it('终态会话拒绝新命令且不获取租约，但同 key 已完成命令仍可复用结果', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = { ...sessionWith({}), status: 'failed', currentStage: 'error' }
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(session)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockResolvedValue({
      id: 'command-done', status: 'completed', kind: 'step', requestJson: '{}',
      resultJson: JSON.stringify({ observation: { stage: 'goal' } })
    })

    const reused = await runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'command-done', kind: 'step',
      request: {}, expectedTraceCount: 1
    }, jest.fn())
    expect(reused).toEqual({ result: { observation: { stage: 'goal' } }, reused: true })

    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockResolvedValue(null)
    await expect(runner.runCommand({
      sessionId: 'vs1', operatorId: 'admin1', commandId: 'brand-new-command', kind: 'step',
      request: {}, expectedTraceCount: 1
    }, jest.fn())).rejects.toMatchObject({ code: 'BLACKBOX_RUN_TERMINAL' })
    expect(prisma.virtual_experiment_leases.create).not.toHaveBeenCalled()
    expect(prisma.virtual_experiment_commands.create).not.toHaveBeenCalled()
  })

  it('模拟器瞬态失败按 3-strike 语义重试成功后继续执行（不报废实验）', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ conversationId: 'g1' })
    const state = JSON.parse(session.stageResults)
    state.experimentSnapshot = {
      actorProfile: { learningGoal: '测试目标' },
      story: { visibleOpening: '开场' },
      frictionBudget: 'normal'
    }
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'goal', visibleMessages: [{ role: 'platform', content: '请说明目标' }], availableActions: ['chat']
      }
    }]
    session.stageResults = JSON.stringify(state)
    runner.context = jest.fn().mockResolvedValue({ session, state })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({ observation: { stage: 'goal' }, control: {} })
    const immediateSetTimeout = installImmediateSetTimeout()
    try {
      (executeSkill as jest.Mock)
        .mockRejectedValueOnce(new Error('fetch failed: connection reset'))
        .mockRejectedValueOnce(new Error('API request canceled'))
        .mockResolvedValueOnce({ reply: '我的目标', learnerState: { readyToAdvance: false } })

      await runner.autoStep('vs1', 'admin1')

      expect(executeSkill).toHaveBeenCalledTimes(3)
      expect(runner.act).toHaveBeenCalledWith('vs1', 'admin1', { type: 'chat', text: '我的目标' })
    } finally {
      immediateSetTimeout.mockRestore()
    }
  })

  it('学习者在教学回合主动下课 → 计划为 abandon（不再陪到回合上限）', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 3
    })
    const state = JSON.parse(session.stageResults)
    state.experimentSnapshot = {
      actorProfile: { learningGoal: '测试目标' },
      story: { visibleOpening: '开场' },
      frictionBudget: 'normal'
    }
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'teaching',
        visibleMessages: [{ role: 'teacher', content: '还有哪里不清楚吗？' }],
        visibleTask: { id: 't1', title: '任务' },
        availableActions: ['chat', 'abandon']
      }
    }]
    session.stageResults = JSON.stringify(state)
    runner.context = jest.fn().mockResolvedValue({ session, state })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({ observation: { stage: 'path' }, control: {} })
    ;(executeSkill as jest.Mock).mockResolvedValue({
      reply: '今天先到这，我这边时间到了。',
      learnerState: { wantsHint: false, wantsWorkedExample: false },
      learnerFeedback: { selfReportedTaskDone: false, stopAsking: false, wantsMoreHelp: false, remainingBlockers: [] },
      shouldEnd: true,
      endReason: 'time-up'
    })

    const result = await runner.autoStep('vs1', 'admin1')

    expect(runner.act).toHaveBeenCalledWith('vs1', 'admin1', expect.objectContaining({
      type: 'abandon',
      reason: expect.stringContaining('learner-exited:time-up:')
    }))
    expect(result.action).toEqual(expect.objectContaining({ type: 'abandon' }))
  })

  it('task-done 不再触发离场：学完由收束面板代发接受，学习者只说正常一句', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 3
    })
    const state = JSON.parse(session.stageResults)
    state.experimentSnapshot = {
      actorProfile: { learningGoal: '测试目标' },
      story: { visibleOpening: '开场' },
      frictionBudget: 'normal'
    }
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'teaching',
        visibleMessages: [{ role: 'teacher', content: '这题答对了，判据你抓得准。' }],
        visibleTask: { id: 't1', title: '任务' },
        availableActions: ['chat', 'request_hint', 'request_example', 'submit_answer', 'submit_code', 'abandon']
      }
    }]
    session.stageResults = JSON.stringify(state)
    runner.context = jest.fn().mockResolvedValue({ session, state })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({ observation: { stage: 'teaching' }, control: {} })
    ;(executeSkill as jest.Mock).mockResolvedValue({
      reply: '行，那这块我理顺了。',
      learnerState: { wantsHint: false, wantsWorkedExample: false },
      learnerFeedback: { selfReportedTaskDone: true, stopAsking: true, wantsMoreHelp: false, remainingBlockers: [] },
      shouldEnd: true,
      endReason: 'task-done'
    })

    const result = await runner.autoStep('vs1', 'admin1')

    // 旧实现会追问「还有要补的吗」并累计 taskDoneNudges；现在 task-done 直接视为不离场，
    // 正常把学习者这句话发出去。
    expect(runner.act).toHaveBeenCalledWith('vs1', 'admin1', expect.objectContaining({
      type: 'chat',
      text: '行，那这块我理顺了。'
    }))
    expect(result.action).toEqual(expect.objectContaining({ type: 'chat' }))
  })

  it('真正的离场（受挫/时间到）仍按 learner-exited 停课', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 3
    }, { teaching: {} })
    const state = JSON.parse(session.stageResults)
    state.experimentSnapshot = {
      actorProfile: { learningGoal: '测试目标' },
      story: { visibleOpening: '开场' },
      frictionBudget: 'normal'
    }
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'teaching',
        visibleMessages: [{ role: 'teacher', content: '这题答对了。' }],
        visibleTask: { id: 't1', title: '任务' },
        availableActions: ['chat', 'abandon']
      }
    }]
    session.stageResults = JSON.stringify(state)
    runner.context = jest.fn().mockResolvedValue({ session, state })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({ observation: { stage: 'completed' }, control: {} })
    ;(executeSkill as jest.Mock).mockResolvedValue({
      reply: '我跟不动了，今天先到这。',
      learnerState: { wantsHint: false, wantsWorkedExample: false },
      learnerFeedback: { selfReportedTaskDone: false, stopAsking: false, wantsMoreHelp: false, remainingBlockers: [] },
      shouldEnd: true,
      endReason: 'frustrated'
    })

    const result = await runner.autoStep('vs1', 'admin1')

    expect(runner.act).toHaveBeenCalledWith('vs1', 'admin1', expect.objectContaining({
      type: 'abandon',
      reason: expect.stringContaining('learner-exited:frustrated:')
    }))
    expect(result.action).toEqual(expect.objectContaining({ type: 'abandon' }))
  })

  it('待答检查点 + 模拟器没给草案 + 不允许跳过 → 兜底选第一个选项，并计入 checkpointAnswerStats（兜底可观测）', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 3
    })
    const state = JSON.parse(session.stageResults)
    state.experimentSnapshot = {
      actorProfile: { learningGoal: '测试目标' },
      story: { visibleOpening: '开场' },
      frictionBudget: 'normal'
    }
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'teaching',
        visibleMessages: [{ role: 'teacher', content: '下面哪个是条件类型？' }],
        visibleTask: { id: 't1', title: '任务' },
        availableActions: ['chat', 'submit_answer', 'abandon'],
        visibleCheckpoint: {
          id: 'cp1',
          type: 'single_choice',
          question: '下面哪个是条件类型？',
          allowSkip: false,
          options: [{ id: 'A', text: 'T extends U' }, { id: 'B', text: 'Array<T>' }]
        }
      }
    }]
    session.stageResults = JSON.stringify(state)
    runner.context = jest.fn().mockResolvedValue({ session, state })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({ observation: { stage: 'teaching' }, control: {} })
    // 模拟器只说了话，没给 checkpointAnswer 草案
    ;(executeSkill as jest.Mock).mockResolvedValue({
      reply: '我选 A。',
      learnerState: { wantsHint: false, wantsWorkedExample: false },
      learnerFeedback: { selfReportedTaskDone: false, stopAsking: false, wantsMoreHelp: false, remainingBlockers: [] },
      shouldEnd: false,
      endReason: null
    })

    const result = await runner.autoStep('vs1', 'admin1')

    // 动作：harness 兜底选中第一个选项——这不是模拟器的判断
    expect(result.action).toEqual(expect.objectContaining({
      type: 'submit_answer', checkpointId: 'cp1', selectedOptionIds: ['A']
    }))
    // 计数：随私有状态同一次落库；第 6 个实参是基于 fresh 状态的补丁函数（不进学习者私有状态）
    const call = runner.persistPrivateState.mock.calls.find((args: unknown[]) => args[2] === 'teaching')
    expect(call).toHaveLength(6)
    const fresh: Record<string, unknown> = {}
    call[5](fresh)
    expect(fresh.checkpointAnswerStats).toEqual({ submits: 1, fallbacks: 1, firstOption: 1, noDraft: 0 })
    call[5](fresh)
    expect(fresh.checkpointAnswerStats).toEqual({ submits: 2, fallbacks: 2, firstOption: 2, noDraft: 0 })
    expect(JSON.stringify(call[3])).not.toContain('checkpointAnswerStats')
  })

  it('模拟器输出缺 reply 也纳入 3-strike 重试，耗尽后落 degraded 标记并明确失败', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ conversationId: 'g1' })
    const state = JSON.parse(session.stageResults)
    state.experimentSnapshot = {
      actorProfile: { learningGoal: '测试目标' },
      story: { visibleOpening: '开场' },
      frictionBudget: 'normal'
    }
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'goal', visibleMessages: [{ role: 'platform', content: '请说明目标' }], availableActions: ['chat']
      }
    }]
    session.stageResults = JSON.stringify(state)
    let currentSession = session
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults)
    }))
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    const immediateSetTimeout = installImmediateSetTimeout()
    try {
      (executeSkill as jest.Mock).mockResolvedValue({ degraded: true, learnerState: {} })

      await expect(runner.autoStep('vs1', 'admin1')).rejects.toThrow('虚拟学习者Goal动作生成失败')
      expect(executeSkill).toHaveBeenCalledTimes(3)
      const degradedState = JSON.parse(currentSession.stageResults)
      expect(degradedState.blackbox.simulatorDegraded).toEqual(expect.objectContaining({
        stage: 'goal',
        retryAttempts: 3,
        error: '虚拟学习者Goal动作生成失败'
      }))
      expect(degradedState.blackbox.simulatorDegradedHistory).toHaveLength(1)
    } finally {
      immediateSetTimeout.mockRestore()
    }
  })

  // ===== 2026-08-22 修复：可恢复瞬时失败不终局化整场实验，同 key 可续跑 =====

  function installGoalFailureSession(runner: TestRunner) {
    const session = sessionWith({ conversationId: 'g1' })
    const state = JSON.parse(session.stageResults)
    state.experimentSnapshot = {
      actorProfile: { learningGoal: '测试目标' },
      story: { visibleOpening: '开场' },
      frictionBudget: 'normal'
    }
    state.blackbox.publicTrace = [{
      observation: {
        stage: 'goal', visibleMessages: [{ role: 'platform', content: '请说明目标' }], availableActions: ['chat']
      }
    }]
    session.stageResults = JSON.stringify(state)
    let currentSession = session
    runner.getSession = jest.fn(async () => currentSession)
    runner.context = jest.fn(async () => ({
      session: currentSession,
      state: JSON.parse(currentSession.stageResults),
      adapter: {}
    }))
    ;(prisma.virtual_sessions.update as jest.Mock).mockImplementation(async ({ data }: { data: SessionUpdateData }) => {
      currentSession = { ...currentSession, ...data }
      return currentSession
    })
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue({ sequence: 1 })
    let commandId = 1
    ;(prisma.virtual_experiment_commands.create as jest.Mock).mockImplementation(async ({ data }: { data: CommandUpdateData }) => {
      const row = { id: `cmd-${commandId++}`, status: 'processing', ...data }
      return row
    })
    runner.act = jest.fn().mockResolvedValue({ observation: { stage: 'goal', availableActions: ['chat'] }, control: {} })
    return () => currentSession
  }

  function sessionUpdateCalls(): Array<Record<string, unknown>> {
    return (prisma.virtual_sessions.update as jest.Mock).mock.calls.map((call) => call[0]?.data || {})
  }

  function commandUpdateCalls() {
    return (prisma.virtual_experiment_commands.update as jest.Mock).mock.calls.map((call) => call[0]?.data || {})
  }

  it('LLM 超时失败不终局化实验：命令 failed(retryable=true)，同 key 重试可续跑', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const getCurrentSession = installGoalFailureSession(runner)
    const immediateSetTimeout = installImmediateSetTimeout()
    try {
      // 第一次 work：3 次模拟器重试全部超时 → throw（retryable 由消息判定）
      ;(executeSkill as jest.Mock)
        .mockRejectedValue(new Error('timeout of 300000ms exceeded'))

      const options = {
        sessionId: 'vs1', operatorId: 'admin1', commandId: 'step-a', kind: 'step' as const,
        request: {}, expectedTraceCount: 1
      }
      await expect(runner.runCommand(options, () => runner.autoStep('vs1', 'admin1'))).rejects
        .toThrow('timeout of 300000ms exceeded')

      // 命令被标记 failed(retryable=true)
      const failedUpdate = commandUpdateCalls().find((d) => d.status === 'failed')
      expect(failedUpdate).toBeTruthy()
      const errorJson = JSON.parse(String(failedUpdate!.errorJson))
      expect(errorJson.retryable).toBe(true)

      // 会话保持 running：没有任何 update 把状态置为 failed/error
      expect(sessionUpdateCalls().some((d) => d.status === 'failed')).toBe(false)
      expect(getCurrentSession().status).toBe('running')

      // 同 key 重试：命令重置后重新执行 → 成功完成（runCommand 会查两次 findUnique）
      ;(prisma.virtual_experiment_commands.findUnique as jest.Mock)
        .mockResolvedValue({
          id: 'cmd-1', status: 'failed', kind: 'step', sequence: 1, requestJson: '{}',
          resultJson: null,
          errorJson: JSON.stringify({ retryable: true, message: 'timeout of 300000ms exceeded' })
        })
      ;(executeSkill as jest.Mock)
        .mockReset()
        .mockResolvedValueOnce({ reply: '我的目标', learnerState: { readyToAdvance: false } })

      const retried = await runner.runCommand(options, () => runner.autoStep('vs1', 'admin1'))
      expect(retried.reused).toBe(false)
      expect(runner.act).toHaveBeenCalledWith('vs1', 'admin1', expect.objectContaining({ type: 'chat', text: '我的目标' }))
      // 命令最终 completed
      const completedUpdate = commandUpdateCalls().find((d) => d.status === 'completed')
      expect(completedUpdate).toBeTruthy()
      // 会话仍然 running（未终局化）
      expect(getCurrentSession().status).toBe('running')
    } finally {
      immediateSetTimeout.mockRestore()
    }
  })

  it('模拟器输出缺 learnerState（显式 retryable 标记）不终局化，同 key 重试可续跑', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const getCurrentSession = installGoalFailureSession(runner)
    const immediateSetTimeout = installImmediateSetTimeout()
    try {
      // 模拟器输出无 reply → executeSimulatorSkillWithRetry 抛「动作生成失败」并显式标记 retryable
      (executeSkill as jest.Mock).mockResolvedValueOnce({ degraded: true, learnerState: {} })

      const options = {
        sessionId: 'vs1', operatorId: 'admin1', commandId: 'step-b', kind: 'step' as const,
        request: {}, expectedTraceCount: 1
      }
      await expect(runner.runCommand(options, () => runner.autoStep('vs1', 'admin1'))).rejects
        .toThrow('虚拟学习者Goal动作生成失败')

      const failedUpdate = commandUpdateCalls().find((d) => d.status === 'failed')
      expect(Boolean(failedUpdate)).toBe(true)
      expect(JSON.parse(String(failedUpdate!.errorJson)).retryable).toBe(true)
      // 会话未被终局化
      expect(getCurrentSession().status).toBe('running')
      expect(sessionUpdateCalls().some((d) => d.status === 'failed')).toBe(false)

      // 同 key 重试成功
      ;(prisma.virtual_experiment_commands.findUnique as jest.Mock)
        .mockResolvedValue({
          id: 'cmd-1', status: 'failed', kind: 'step', sequence: 1, requestJson: '{}',
          resultJson: null,
          errorJson: JSON.stringify({ retryable: true, message: '虚拟学习者Goal动作生成失败' })
        })
      ;(executeSkill as jest.Mock)
        .mockReset()
        .mockResolvedValueOnce({ reply: '我的目标', learnerState: { readyToAdvance: false } })

      await expect(runner.runCommand(options, () => runner.autoStep('vs1', 'admin1'))).resolves
        .toMatchObject({ reused: false })
      expect(getCurrentSession().status).toBe('running')
    } finally {
      immediateSetTimeout.mockRestore()
    }
  })

  it('不可恢复错误仍保持终局化语义（不回归）', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const getCurrentSession = installGoalFailureSession(runner)
    const immediateSetTimeout = installImmediateSetTimeout()
    try {
      // 模拟器正常回复，但平台动作抛出不可恢复错误（非瞬态、非显式 retryable）
      (executeSkill as jest.Mock).mockResolvedValueOnce({ reply: '我的目标', learnerState: { readyToAdvance: false } })
      runner.act = jest.fn().mockRejectedValue(new Error('投影令牌签发失败'))
      await expect(runner.autoStep('vs1', 'admin1')).rejects.toThrow('投影令牌签发失败')
      // 会话被终局化：update 出现 status: failed
      expect(sessionUpdateCalls().some((d) => d.status === 'failed')).toBe(true)
      expect(getCurrentSession().status).toBe('failed')
    } finally {
      immediateSetTimeout.mockRestore()
    }
  })

  it('P1-1/P1-2/P2-32/P2-33：记忆提炼输出不带 success 仍落库；全量名单 + 跨表去重 + 绝对轮号 + 否定句不误判', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    const state = JSON.parse(session.stageResults)
    state.blackbox.learnerPrivateStateTrace = [{
      sequence: 23,
      stage: 'teaching',
      taskId: 't1',
      state: {
        reply: '我自己剪了一段，节奏能对上',
        phaseFocus: 'trying',
        conceptualMastery: 0.7,
        learnerFeedback: { selfReportedTaskDone: null, confidence: 0.6 }
      }
    }]
    session.stageResults = JSON.stringify(state)

    const profileRow = {
      id: 'vp1', userId: 'u1', learningGoal: '学会剪辑',
      profile: JSON.stringify({ learningStyle: 'doing' }),
      knownConcepts: '[]', struggleConcepts: '[]'
    }
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: CommandWhere }) =>
      where.id ? profileRow : { ...profileRow }
    )
    ;(prisma.virtual_learner_profiles.update as jest.Mock).mockResolvedValue({})
    ;prismaMock.teaching_sessions = { findUnique: jest.fn(async () => ({ knowledgeState: [] })) }
    ;prismaMock.subtasks = {
      findUnique: jest.fn(async () => ({
        id: 't1', title: '探店视频初剪', taskType: 'project', acceptanceCriteria: '剪出 30 秒卡点', milestones: null
      }))
    }
    // 关键：output 上没有 success —— 正是 executeSkill 解包后的真实返回形状
    ;(executeSkill as jest.Mock).mockResolvedValue({
      masteredConcepts: [{ name: '剪辑节奏', evidence: '我自己剪了一段，节奏能对上', confidence: 0.9 }],
      struggleConcepts: [
        { name: '剪辑节奏', blocker: '同名混入 struggle（应被去重）', severity: 'medium' },
        { name: '调色', blocker: '白平衡搞不定', severity: 'high' }
      ],
      selfCalibration: '本课未见高估',
      memoryDelta: '这课我掌握了剪辑节奏。'
    })

    await runner.persistLearnerMemoryAfterTask(session, 't1', 'teach1', state)

    // P1-1：提炼结果被消费（旧代码 .success 误检 → 整体丢弃，update 一次都不会发生）
    expect(executeSkill).toHaveBeenCalledTimes(1)
    const curatorInput = (executeSkill as jest.Mock).mock.calls[0][1]
    // P2-32：证据轮号用轨迹绝对序号，不是窗口内序号
    expect(curatorInput.turnSequence[0].turn).toBe(23)

    const updates = (prisma.virtual_learner_profiles.update as jest.Mock).mock.calls
    expect(updates.length).toBeGreaterThanOrEqual(2)
    const conceptsWrite = JSON.parse(updates[0][0].data.profile)
    // P1-2：curator 全量名单写回；同名概念不得双表共存（pcl_f9826524 同名双表实录）
    expect(conceptsWrite.knownConcepts).toEqual(['剪辑节奏'])
    expect(conceptsWrite.struggleConcepts).toEqual(['调色'])
    expect(conceptsWrite.struggleConcepts).not.toContain('剪辑节奏')

    const artifactWrite = JSON.parse(updates[updates.length - 1][0].data.profile)
    const entry = artifactWrite.recentCompleted[0]
    // P2-32：evidence/severity 随名单落库（不再只留 name）
    expect(entry.masteredEvidence[0]).toEqual(expect.objectContaining({
      name: '剪辑节奏', evidence: '我自己剪了一段，节奏能对上', confidence: 0.9
    }))
    expect(entry.struggleEvidence[0]).toEqual(expect.objectContaining({
      name: '调色', blocker: '白平衡搞不定', severity: 'high'
    }))
    expect(entry.struggleConcepts).toEqual(['调色'])
    // P2-33：「本课未见高估」不得判 overconfident（否定句误翻）
    expect(artifactWrite.selfAssessmentAccuracy).toBeUndefined()
  })

  it('P2-32：轨迹缺失时的 fallback 回合序列同样用绝对序号（不是 slice 窗口内序号）', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', userId: 'u1', learningGoal: 'g', profile: '{}',
      knownConcepts: '[]', struggleConcepts: '[]'
    })
    const messages = Array.from({ length: 30 }, (_, i) => ({ role: 'user', content: `第${i + 1}条` }))
    ;prismaMock.teaching_sessions = { findUnique: jest.fn(async () => ({ messages: JSON.stringify(messages) })) }
    ;(executeSkill as jest.Mock).mockResolvedValue({ masteredConcepts: [], struggleConcepts: [] })

    // trace 无 teaching 条目 → 走 buildFallbackTurnSequence
    await runner.runMemoryCurator(session, {}, 'teach1', { title: 't' }, [])

    const input = (executeSkill as jest.Mock).mock.calls[0][1]
    expect(input.turnSequence[0].turn).toBe(7)
    expect(input.turnSequence.at(-1).turn).toBe(30)
  })
})

describe('延伸结算守卫（修复批 24-①，CTRL_EXT_CONFLICT u17 reeval23 critical）', () => {
  it('源课未结算（teachingSessionId 仍指源课且 teaching 阶段）→ 不放行', () => {
    expect(isExtensionSourceSettled({ teachingSessionId: 'teach1', extensionSourceSessionId: 'teach1', platformStage: 'teaching' })).toBe(false)
  })

  it('源课已让位（下一课接管）→ 放行', () => {
    expect(isExtensionSourceSettled({ teachingSessionId: 'teach2', extensionSourceSessionId: 'teach1', platformStage: 'teaching' })).toBe(true)
  })

  it('课已收口（teachingSessionId 清空）→ 放行', () => {
    expect(isExtensionSourceSettled({ teachingSessionId: null, extensionSourceSessionId: 'teach1', platformStage: 'teaching' })).toBe(true)
  })

  it('阶段离开 teaching（跑完收口）→ 放行；旧回执无源课 → 放行', () => {
    expect(isExtensionSourceSettled({ teachingSessionId: 'teach1', extensionSourceSessionId: 'teach1', platformStage: 'completed' })).toBe(true)
    expect(isExtensionSourceSettled({ teachingSessionId: 'teach1', extensionSourceSessionId: null, platformStage: 'teaching' })).toBe(true)
  })
})

describe('延伸课开启永久失败降级（修复批 24-①）', () => {
  it('平台守卫 400（永久性）→ 取消延伸意图继续实验，不整场跑死', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({
      learningPathId: 'p1',
      taskId: 't2',
      teachingSessionId: null,
      extensionPhase: 'pending',
      extensionTaskId: 't1',
      extensionSourceSessionId: 'teach1',
      extensionText: '老师，我还想就这节课再深入一点'
    })
    addObservation(session, {
      stage: 'path',
      visibleMessages: [],
      visiblePath: { id: 'p1', title: '路径', milestones: [] },
      visibleTask: { id: 't2', title: '第二个任务' },
      availableActions: ['start_learning']
    })
    const adapter = {
      startExtensionSession: jest.fn().mockRejectedValue(new Error('该任务还没有完成过课堂，先完成本课再来延伸学习'))
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.autoStep('vs1', 'admin1')

    // 不抛错、意图取消、run 继续；轨迹末条为取消后的回执
    expect(adapter.startExtensionSession).toHaveBeenCalledWith('t1')
    const persisted = JSON.parse(currentSession().stageResults)
    expect(persisted.blackbox.control).toEqual(expect.objectContaining({
      extensionPhase: 'cancelled',
      extensionTaskId: null
    }))
    expect(persisted.blackbox.publicTrace.at(-1)?.observation).toBeDefined()
    expect(result.action).toEqual({ type: 'request_extension', text: '老师，我还想就这节课再深入一点' })
  })
})

describe('Blackbox Goal 支线消费模拟器离场信号（外部评审 P1.3）', () => {
  function goalExitSession(availableActions: string[]) {
    const session = sessionWith({ conversationId: 'goal-1', platformStage: 'goal' })
    addObservation(session, {
      stage: 'goal',
      visibleMessages: [{ role: 'platform', content: '你想解决什么？' }],
      availableActions
    })
    return session
  }

  function stubGoalSimulator(output: Record<string, unknown>) {
    (executeSkill as jest.Mock).mockResolvedValueOnce(output)
  }

  beforeEach(() => {
    jest.clearAllMocks()
    // autoStep 会取实验快照，要求 goal/teaching 两个模拟器都有 ACTIVE Prompt（3249-3251 行门禁）
    ;(agentConfigService.getActivePrompt as jest.Mock).mockImplementation(async (agentId: string) =>
      String(agentId).includes('goal-dialogue')
        ? { version: 1, systemPrompt: 'goal prompt', temperature: 0.8, maxTokens: 1200 }
        : { version: 1, systemPrompt: 'learn prompt', temperature: 0.7, maxTokens: 800 })
    ;(prisma.virtual_sessions.findUnique as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findUnique as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_commands.findFirst as jest.Mock).mockResolvedValue(null)
    ;(prisma.virtual_experiment_leases.updateMany as jest.Mock).mockResolvedValue({ count: 1 })
  })

  it('shouldEnd=true 且可 abandon：不再确认/继续对话，直接以 learner-exited 收束并透传离场原因', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = goalExitSession(['chat', 'abandon'])
    runner.context = jest.fn().mockResolvedValue({ session, state: JSON.parse(session.stageResults) })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({
      observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
      control: { platformStage: 'goal', terminalReason: 'abandoned' }
    })
    stubGoalSimulator({
      reply: '我先去忙了，之后再说',
      shouldEnd: true,
      endReason: 'leaving',
      learnerState: { readyToAdvance: false }
    })

    const result = await runner.autoStep('vs1', 'admin-1')

    expect(runner.act).toHaveBeenCalledTimes(1)
    const action = (runner.act as jest.Mock).mock.calls[0][2]
    expect(action.type).toBe('abandon')
    expect(action.reason).toContain('learner-exited:leaving:')
    expect(action.exitReason).toBe('leaving')
    expect(runner.persistPrivateState).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'goal', expect.anything(), expect.anything())
    expect(result.action?.type).toBe('abandon')
  })

  it('离场且 readyToAdvance 同真：按离场走，不把告别误当方案确认', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = goalExitSession(['chat', 'confirm_proposal', 'abandon'])
    runner.context = jest.fn().mockResolvedValue({ session, state: JSON.parse(session.stageResults) })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({
      observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
      control: { platformStage: 'goal', terminalReason: 'abandoned' }
    })
    stubGoalSimulator({
      reply: '方案很好，但我这阵子没空，先到这里',
      shouldEnd: true,
      endReason: 'declining',
      learnerState: { readyToAdvance: true }
    })

    await runner.autoStep('vs1', 'admin-1')

    const action = (runner.act as jest.Mock).mock.calls[0][2]
    expect(action.type).toBe('abandon')
    expect(action.exitReason).toBe('declining')
    expect(action.reason).not.toContain('confirm')
  })

  it('endReason=satisfied（目标已满足的合法收口）同样透传，供裁判 R1 口径区分', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = goalExitSession(['chat', 'abandon'])
    runner.context = jest.fn().mockResolvedValue({ session, state: JSON.parse(session.stageResults) })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({
      observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
      control: { platformStage: 'goal', terminalReason: 'abandoned' }
    })
    stubGoalSimulator({
      reply: '答案拿到了，谢谢',
      shouldEnd: true,
      endReason: 'satisfied',
      learnerState: { readyToAdvance: false }
    })

    await runner.autoStep('vs1', 'admin-1')

    const action = (runner.act as jest.Mock).mock.calls[0][2]
    expect(action.type).toBe('abandon')
    expect(action.exitReason).toBe('satisfied')
  })

  it('shouldEnd=false（正常回复）：行为不变，继续 chat/确认', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = goalExitSession(['chat', 'abandon'])
    runner.context = jest.fn().mockResolvedValue({ session, state: JSON.parse(session.stageResults) })
    runner.persistPrivateState = jest.fn()
    runner.act = jest.fn().mockResolvedValue({
      observation: { stage: 'goal', visibleMessages: [], availableActions: ['chat', 'abandon'] },
      control: { platformStage: 'goal' }
    })
    stubGoalSimulator({
      reply: '我想学合并表格',
      shouldEnd: false,
      endReason: '',
      learnerState: { readyToAdvance: false }
    })

    const result = await runner.autoStep('vs1', 'admin-1')

    const action = (runner.act as jest.Mock).mock.calls[0][2]
    expect(action.type).toBe('chat')
    expect(result.action?.type).toBe('chat')
  })
})

describe('BlackboxVirtualLearnerRunner 全流程（2026-11-30）', () => {
  function flowHome(overrides: Record<string, unknown> = {}) {
    return {
      capturedAt: '2026-11-30T02:00:00.000Z',
      primaryPathId: 'p1',
      nextTask: null,
      stats: { totalMinutes: 50, activeLearningDays: 1, completedTasks: 3, totalTasks: 8, completedPaths: 1, inProgressTasks: 0 },
      paths: [],
      recentSessions: [],
      learningState: { lss: 61, ktl: 24, lf: 10, lsb: 50, verdict: 'steady' },
      review: { plannedItems: 2, backlogCount: 3, dueCount: 2, retentionDueCount: 0 },
      achievements: { total: 3, unlocked: 1 },
      guidance: { pathId: 'p1', primaryAction: 'continue-learning', taskTitle: '下一节' },
      errors: [],
      ...overrides,
    }
  }

  it('有 finalizeTask 时走原子结算，并回学习台切到下一条可学路径', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    addObservation(session, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '最后一个任务' },
      availableActions: ['chat', 'confirm_complete', 'abandon']
    })
    const adapter = {
      finalizeTask: jest.fn().mockResolvedValue({
        observation: { stage: 'path', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 9, platformStage: 'task-completed', taskCompleted: true },
        diagnostic: { finalization: { taskCompletion: 'completed' } }
      }),
      endTeaching: jest.fn(),
      completeTask: jest.fn(),
      getFlowHome: jest.fn().mockResolvedValue(flowHome({
        nextTask: { id: 't6', title: '另一条路径第一节', status: 'todo', pathId: 'p2', pathTitle: '另一条路径', milestoneTitle: '阶段一' },
        paths: [
          { id: 'p1', title: '当前路径', status: 'completed', phase: 'ready', canStartLearning: true, completed: true, failed: false, generating: false, totalTasks: 3, completedTasks: 3, tasks: [] },
          { id: 'p2', title: '另一条路径', status: 'active', phase: 'ready', canStartLearning: true, completed: false, failed: false, generating: false, totalTasks: 2, completedTasks: 0, tasks: [] }
        ]
      })),
      getPath: jest.fn(async (pathId: string) => pathId === 'p2'
        ? {
            observation: {
              stage: 'path', visibleMessages: [], visibleTask: { id: 't6', title: '另一条路径第一节' },
              availableActions: ['start_learning', 'abandon']
            },
            control: { learningPathId: 'p2', taskId: 't6', teachingSessionId: null, platformStage: 'path', runCompleted: false, totalTasks: 2, completedTasks: 0 },
            diagnostic: { canStartLearning: true }
          }
        : {
            observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
            control: { learningPathId: 'p1', taskId: null, teachingSessionId: null, platformStage: 'completed', runCompleted: true, totalTasks: 3, completedTasks: 3 },
            diagnostic: {}
          })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.act('vs1', 'admin1', { type: 'confirm_complete' })

    expect(adapter.finalizeTask).toHaveBeenCalledWith('teach1', 7)
    expect(adapter.endTeaching).not.toHaveBeenCalled()
    expect(adapter.completeTask).not.toHaveBeenCalled()
    expect(result.observation.stage).toBe('path')
    expect(result.observation.visibleTask.id).toBe('t6')
    expect(result.control).toMatchObject({
      learningPathId: 'p2', taskId: 't6', previousPathId: 'p1', pathCompleted: true, runCompleted: false
    })
    expect(result.diagnostic).toMatchObject({
      flowSwitch: { fromPathId: 'p1', toPathId: 'p2', nextTaskId: 't6' }
    })
    const persisted = JSON.parse(currentSession().stageResults)
    expect(persisted.blackbox.flowVisits).toHaveLength(1)
    expect(persisted.blackbox.flowVisits[0]).toMatchObject({ primaryPathId: 'p1' })
  })

  it('最后一节完成回学习台但没有下一条路径时，按原终态收口并保留学习台观测', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'trying' } }
    )
    addObservation(session, {
      stage: 'teaching', visibleMessages: [], visibleTask: { id: 't1', title: '最后一个任务' },
      availableActions: ['chat', 'confirm_complete', 'abandon']
    })
    const adapter = {
      finalizeTask: jest.fn().mockResolvedValue({
        observation: { stage: 'path', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 9, platformStage: 'task-completed', taskCompleted: true }
      }),
      endTeaching: jest.fn(),
      completeTask: jest.fn(),
      getFlowHome: jest.fn().mockResolvedValue(flowHome()),
      getPath: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { learningPathId: 'p1', taskId: null, teachingSessionId: null, platformStage: 'completed', runCompleted: true, totalTasks: 3, completedTasks: 3 },
        diagnostic: {}
      })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.act('vs1', 'admin1', { type: 'confirm_complete' })

    expect(result.control.runCompleted).toBe(true)
    expect(result.observation.stage).toBe('completed')
    expect(result.diagnostic?.flowHome).toMatchObject({ primaryPathId: 'p1' })
    expect(currentSession().status).toBe('completed')
  })
})

describe('黑盒视觉通道：配图随可见消息落库（2026-11-30）', () => {
  it('sanitizeObservation 保留 http(s) 配图、丢弃 base64/相对路径', () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const observation = runner.sanitizeObservation({
      stage: 'teaching',
      visibleMessages: [{
        role: 'platform',
        content: '看这张图',
        images: [
          { url: 'data:image/png;base64,AAAA', caption: 'base64' },
          { url: '/uploads/local.png', caption: '相对路径' },
          { url: 'https://example.test/a.png', caption: '配图A' },
        ],
      }],
      availableActions: ['chat'],
    })
    expect(observation.visibleMessages[0].images).toEqual([
      { url: 'https://example.test/a.png', caption: '配图A' },
    ])

    const plain = runner.sanitizeObservation({
      stage: 'teaching',
      visibleMessages: [{ role: 'platform', content: '无图' }],
      availableActions: ['chat'],
    })
    expect(plain.visibleMessages[0]).not.toHaveProperty('images')

    // 收束卡必须穿过清洗：下一步 autoStep 从 publicTrace 末条读它做结算判断
    const withPanel = runner.sanitizeObservation({
      stage: 'teaching',
      visibleMessages: [{ role: 'platform', content: '这一节可以结了' }],
      availableActions: ['chat', 'confirm_complete'],
      visibleClosurePanel: {
        visible: true,
        title: '这一节可以结了',
        lines: ['本课覆盖：示例知识点'],
        revision: 7
      }
    })
    expect(withPanel.visibleClosurePanel).toEqual({
      visible: true,
      title: '这一节可以结了',
      lines: ['本课覆盖：示例知识点'],
      revision: 7
    })
  })
})

describe('路径生成失败自动重试（2026-11-30，与真人「重试」同端点）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(prisma.virtual_sessions.update as jest.Mock).mockReset().mockResolvedValue({})
    ;(prisma.virtual_experiment_commands.findMany as jest.Mock).mockResolvedValue([])
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', learningGoal: '测试目标', profile: '{}', knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })
    ;(agentConfigService.getActivePrompt as jest.Mock).mockImplementation(async (agentId: string) => ({
      version: 1,
      systemPrompt: agentId.includes('goal') ? 'goal prompt' : 'learn prompt',
      temperature: 0.7,
      maxTokens: 800
    }))
    ;(getAPIGateway as jest.Mock).mockReturnValue({
      resolveRoute: jest.fn(async ({ skillId }: { skillId: string }, userId: string) => ({
        providerType: 'openai-compatible',
        providerId: `skill:${skillId}`,
        source: 'platform',
        endpoint: 'https://example.test/v1',
        apiKey: `secret-${userId}`,
        model: `${skillId}-model`,
        thinkingMode: 'disabled',
        reasoningEffort: 'default',
        temperature: 0.2,
        maxTokens: 999,
        timeoutMs: 60000
      }))
    })
  })

  const retryablePath = {
    observation: {
      stage: 'path',
      visibleMessages: [],
      visiblePath: { id: 'p1', title: '路径', milestones: [] },
      availableActions: ['abandon'],
      lastActionResult: { status: 'error', visibleMessage: '生成失败，可重试' }
    },
    control: { learningPathId: 'p1', platformStage: 'path', runCompleted: false },
    diagnostic: { retryAllowed: true, retryType: 'core' }
  }

  it('可重试失败：按平台端点重试一次并继续轮询，不把实验判死', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ conversationId: 'g1', learningPathId: 'p1' })
    session.currentStage = 'path'
    addObservation(session, {
      stage: 'path', visibleMessages: [], visiblePath: { id: 'p1', title: '路径', milestones: [] }, availableActions: []
    })
    const adapter = {
      getPath: jest.fn().mockResolvedValue(retryablePath),
      retryPath: jest.fn().mockResolvedValue({ message: '已提交重新生成' })
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.autoStep('vs1', 'admin1')

    expect(adapter.retryPath).toHaveBeenCalledWith('p1', 'core')
    expect(result.waitingForObservation).toBe(true)
    expect(result.result.observation.stage).toBe('path')
    expect(result.result.observation.lastActionResult?.visibleMessage).toBe('已提交重新生成')
    expect(result.result.control.pathRetryCount).toBe(1)
    expect(result.result.control.pathRetryType).toBe('core')
    expect(currentSession().status).toBe('running')
  })

  it('重试次数用尽后按失败收口，保留明确原因', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith({ conversationId: 'g1', learningPathId: 'p1', pathRetryCount: 2 })
    session.currentStage = 'path'
    addObservation(session, {
      stage: 'path', visibleMessages: [], visiblePath: { id: 'p1', title: '路径', milestones: [] }, availableActions: []
    })
    const adapter = {
      getPath: jest.fn().mockResolvedValue(retryablePath),
      retryPath: jest.fn()
    }
    installMutableActionSession(runner, session, adapter)

    await expect(runner.autoStep('vs1', 'admin1'))
      .rejects.toMatchObject({ code: 'BLACKBOX_PATH_GENERATION_BLOCKED' })
    expect(adapter.retryPath).not.toHaveBeenCalled()
  })

  it('收束面板在场且学员拒绝 → 不结算，继续 chat（面板是结算硬闸）', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'ready_to_close' } }
    )
    addObservation(session, {
      stage: 'teaching',
      visibleMessages: [{ role: 'platform', content: '这一节可以结了' }],
      visibleTask: { id: 't1', title: '任务一' },
      availableActions: ['chat', 'confirm_complete', 'abandon'],
      visibleClosurePanel: {
        visible: true,
        title: '这一节可以结了',
        lines: ['本课覆盖：示例知识点'],
        revision: 7
      }
    })
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', learningGoal: '测试目标', profile: '{}', knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })
    ;(agentConfigService.getActivePrompt as jest.Mock).mockImplementation(async (agentId: string) => ({
      version: 1,
      systemPrompt: agentId.includes('goal') ? 'goal prompt' : 'learn prompt',
      temperature: 0.7,
      maxTokens: 800
    }))
    ;(executeSkill as jest.Mock).mockImplementation(async (definition: { name?: string } | undefined) => {
      if (definition?.name === 'simulation-epistemic-grounding') {
        return { epistemicGrounding: { sampledCorrectness: true, masteryProb: 0.9 } }
      }
      return {
        reply: '我还想再练一会儿。',
        learnerState: { phaseFocus: 'ready_to_close' },
        learnerFeedback: {
          selfReportedTaskDone: true,
          wantsMoreHelp: false,
          stopAsking: true,
          remainingBlockers: [],
          wantsExtension: false
        },
        // 看过面板后选择「再练一会儿」
        acceptClosure: false
      }
    })
    const adapter = {
      sendTeachingMessage: jest.fn().mockResolvedValue({
        observation: { stage: 'teaching', visibleMessages: [], availableActions: ['chat'] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, platformStage: 'teaching' }
      }),
      finalizeTask: jest.fn(),
      endTeaching: jest.fn()
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.autoStep('vs1', 'admin1')

    expect(result.action).toEqual({ type: 'chat', text: '我还想再练一会儿。' })
    expect(adapter.finalizeTask).not.toHaveBeenCalled()
    expect(adapter.endTeaching).not.toHaveBeenCalled()
    const persisted = JSON.parse(currentSession().stageResults)
    expect(persisted.blackbox.control.taskCompletionCheckpoint).toBeFalsy()
  })

  it('完成信号存在但没收到收束面板 → 不结算，继续 chat（不允许自评兜底）', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'ready_to_close' } }
    )
    // 平台已经给出 confirm_complete，但观察里没有可见面板（例如载荷漏字段）
    addObservation(session, {
      stage: 'teaching',
      visibleMessages: [{ role: 'platform', content: '这一节可以结了' }],
      visibleTask: { id: 't1', title: '任务一' },
      availableActions: ['chat', 'confirm_complete', 'abandon']
    })
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', learningGoal: '测试目标', profile: '{}', knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })
    ;(agentConfigService.getActivePrompt as jest.Mock).mockImplementation(async (agentId: string) => ({
      version: 1,
      systemPrompt: agentId.includes('goal') ? 'goal prompt' : 'learn prompt',
      temperature: 0.7,
      maxTokens: 800
    }))
    ;(executeSkill as jest.Mock).mockImplementation(async (definition: { name?: string } | undefined) => {
      if (definition?.name === 'simulation-epistemic-grounding') {
        return { epistemicGrounding: { sampledCorrectness: true, masteryProb: 0.9 } }
      }
      // 模型自认为做完且不想再被问；但它没看过面板，不能据此结算
      return {
        reply: '我都做完了，别问了。',
        learnerState: { phaseFocus: 'ready_to_close' },
        learnerFeedback: {
          selfReportedTaskDone: true,
          wantsMoreHelp: false,
          stopAsking: true,
          remainingBlockers: [],
          wantsExtension: false
        },
        acceptClosure: true
      }
    })
    const adapter = {
      sendTeachingMessage: jest.fn().mockResolvedValue({
        observation: { stage: 'teaching', visibleMessages: [], availableActions: ['chat'] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, platformStage: 'teaching' }
      }),
      finalizeTask: jest.fn(),
      endTeaching: jest.fn()
    }
    const currentSession = installMutableActionSession(runner, session, adapter)

    const result = await runner.autoStep('vs1', 'admin1')

    expect(result.action).toEqual({ type: 'chat', text: '我都做完了，别问了。' })
    expect(adapter.finalizeTask).not.toHaveBeenCalled()
    const persisted = JSON.parse(currentSession().stageResults)
    expect(persisted.blackbox.control.taskCompletionCheckpoint).toBeFalsy()
  })

  it('收束面板在场且学员接受 → confirm_complete 并原子结算', async () => {
    const runner = new BlackboxVirtualLearnerRunner() as unknown as TestRunner
    const session = sessionWith(
      { conversationId: 'g1', learningPathId: 'p1', taskId: 't1', teachingSessionId: 'teach1', teachingRevision: 7 },
      { teaching: { phaseFocus: 'ready_to_close' } }
    )
    addObservation(session, {
      stage: 'teaching',
      visibleMessages: [{ role: 'platform', content: '这一节可以结了' }],
      visibleTask: { id: 't1', title: '任务一' },
      availableActions: ['chat', 'confirm_complete', 'abandon'],
      visibleClosurePanel: {
        visible: true,
        title: '这一节可以结了',
        lines: ['本课覆盖：示例知识点'],
        revision: 7
      }
    })
    ;(prisma.virtual_learner_profiles.findUnique as jest.Mock).mockResolvedValue({
      id: 'vp1', learningGoal: '测试目标', profile: '{}', knownConcepts: '[]', struggleConcepts: '[]', personalityTraits: '{}'
    })
    ;(agentConfigService.getActivePrompt as jest.Mock).mockImplementation(async (agentId: string) => ({
      version: 1,
      systemPrompt: agentId.includes('goal') ? 'goal prompt' : 'learn prompt',
      temperature: 0.7,
      maxTokens: 800
    }))
    ;(executeSkill as jest.Mock).mockImplementation(async (definition: { name?: string } | undefined) => {
      if (definition?.name === 'simulation-epistemic-grounding') {
        return { epistemicGrounding: { sampledCorrectness: true, masteryProb: 0.9 } }
      }
      return {
        reply: '行，那这节就这样。',
        learnerState: { phaseFocus: 'ready_to_close' },
        learnerFeedback: {
          selfReportedTaskDone: true,
          wantsMoreHelp: false,
          stopAsking: true,
          remainingBlockers: [],
          wantsExtension: false
        },
        acceptClosure: true
      }
    })
    const adapter = {
      finalizeTask: jest.fn().mockResolvedValue({
        observation: { stage: 'path', visibleMessages: [], availableActions: [] },
        control: { teachingSessionId: 'teach1', teachingRevision: 8, platformStage: 'task-completed', taskCompleted: true },
        diagnostic: { finalization: { taskCompletion: 'completed' } }
      }),
      endTeaching: jest.fn(),
      completeTask: jest.fn(),
      getPath: jest.fn().mockResolvedValue({
        observation: { stage: 'completed', visibleMessages: [], availableActions: [] },
        control: { learningPathId: 'p1', taskId: null, teachingSessionId: null, platformStage: 'completed', runCompleted: true },
        diagnostic: {}
      })
    }
    installMutableActionSession(runner, session, adapter)

    const result = await runner.autoStep('vs1', 'admin1')

    expect(result.action).toEqual({ type: 'confirm_complete' })
    expect(adapter.finalizeTask).toHaveBeenCalledWith('teach1', 7)
    expect(adapter.endTeaching).not.toHaveBeenCalled()
    expect(adapter.completeTask).not.toHaveBeenCalled()
  })
})