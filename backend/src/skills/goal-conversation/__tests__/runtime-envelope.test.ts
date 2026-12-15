process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-with-at-least-thirty-two-characters'

const executeMock = jest.fn()
const getActivePromptMock = jest.fn()
const createPromptCallMock = jest.fn()

jest.mock('../../../gateway/api-gateway', () => ({
  getAPIGateway: () => ({ execute: executeMock }),
}))

jest.mock('../../../services/agents/agent-config.service', () => ({
  agentConfigService: { getActivePrompt: getActivePromptMock },
}))

jest.mock('../../../services/prompt-composer', () => ({
  composePromptFromAgentRouting: jest.fn(),
  isPromptSupplementEnabled: () => false,
  getRoutingSnapshotHash: jest.fn(async () => 'test-routing-hash'),
}))

jest.mock('../../../services/metrics/telemetry-writer.service', () => ({
  telemetryWriter: {
    createPromptCall: (...args: unknown[]) => createPromptCallMock(...args),
  },
}))

import { goalConversationAgentHandler } from '../index'

const activeContract = {
  version: 'prompt-runtime-contract/v1',
  contextMode: 'snapshot-context',
  businessState: {
    domain: 'active-goal-domain',
    phases: ['understanding', 'proposing', 'ready', 'completed'],
    defaultPhase: 'understanding',
    terminalPhases: ['ready', 'completed'],
    statusValues: ['succeeded', 'partial', 'blocked', 'failed'],
  },
  contextUpdate: {
    mode: 'thread-state',
    stateOwner: 'model',
    description: 'distinct active goal contract',
  },
  outputEnvelope: 'adapter',
}

/**
 * 2026-12-06 澄清契约：clarification 是唯一事实源，nextQuestions 已从 core fields 退场
 * （由后端按 clarification.unknowns 派生）。仍在断言 nextQuestions 的旧夹具里那个键会被就地剥离
 * （不判失败），所以断言应看派生结果而不是「校验报错」。
 */
const validStructuredContent = JSON.stringify({
  reply: '我们先确认你的学习目标。',
  state: {
    stage: 'understanding',
    confidence: 0.66,
  },
  understanding: {
    targetDiscipline: 'TypeScript',
  },
  nextAction: 'ask',
  clarification: {
    core: {
      question: '想先弄懂类型系统还是先用它写出可运行的脚本',
      evidence: ['学习 TypeScript'],
    },
    baseline: {
      known: [],
      unknown: ['更想先补哪一块'],
      misconceptions: [],
      evidence: ['学习 TypeScript'],
    },
    stopping: {
      kind: 'do',
      scope: 'class',
      evidence: 'platform',
      statement: '能不看提示写出带泛型约束的函数并通过类型检查',
    },
    assumptions: [],
    blockingNeed: 'none',
    unknowns: [
      {
        id: 'first-station',
        question: '你每周能投入多少时间？',
        planImpact: 'first-station',
        discriminates: ['时间充裕先补体系', '时间紧先解当下问题'],
      },
    ],
  },
  quickReplies: ['每周五小时', '每周十小时'],
})

function mockActivePrompt(metadata: unknown = {
  promptLab: { runtimeContract: activeContract },
}) {
  getActivePromptMock.mockResolvedValue({
    systemPrompt: 'goal system prompt',
    version: 3,
    temperature: 0.2,
    maxTokens: 1200,
    metadata,
  })
}

describe('goal-conversation runtime envelope contract', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    createPromptCallMock.mockResolvedValue(true)
    mockActivePrompt()
  })

  it('uses ACTIVE metadata contract on validated success', async () => {
    executeMock.mockResolvedValue({
      choices: [{ message: { content: validStructuredContent }, finish_reason: 'stop' }],
      _gatewayMetadata: { attemptCount: 1 },
    })

    const result = await goalConversationAgentHandler(
      { goal: '学习 TypeScript', metadata: {} },
      { userId: 'user-1', conversationHistory: [] } as unknown as Parameters<typeof goalConversationAgentHandler>[1]
    )

    expect(result.success).toBe(true)
    expect(createPromptCallMock).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'skill:goal-conversation',
        success: true,
        failureStage: null,
      })
    )
    expect(result.schemaVersion).toBe('agent-output-v1')
    expect(result.userVisible).toContain('学习目标')
    expect(result.runtimeEnvelope).toEqual(expect.objectContaining({
      businessState: expect.objectContaining({
        domain: 'active-goal-domain',
        phase: 'understanding',
        status: 'succeeded',
      }),
      contextUpdate: expect.objectContaining({
        mode: 'thread-state',
        stateOwner: 'model',
        nextState: expect.objectContaining({
          stage: 'understanding',
          // 2026-12-09 v22：confidence 由 stage 派生（understanding 档代表值 0.5），不再取模型自报的 0.66
          confidence: 0.5,
        }),
      }),
    }))
  })

  it('needsMaterial 通过校验并落到 understanding（goal→path 资料采集缝）', async () => {
    const contentWithNeed = JSON.stringify({
      reply: '这条路依赖《3-6 岁儿童学习与发展指南》。',
      state: { stage: 'proposing', confidence: 0.9 },
      // goal→path 资料采集缝：2026-12-06 契约把 needsMaterial 收进 understanding（core fields 严格校验）
      understanding: {
        targetDiscipline: '幼儿园活动设计',
        needsMaterial: {
          kind: '指南',
          title: '《3-6 岁儿童学习与发展指南》',
          why: '活动设计要有官方依据',
          origin: 'public',
          queries: ['3-6岁儿童学习与发展指南'],
        },
      },
      nextAction: 'propose',
      clarification: {
        core: { question: '按指南把领域目标落到一次活动上', evidence: ['按指南设计活动'] },
        baseline: { known: ['带过小班'], unknown: [], misconceptions: [], evidence: ['按指南设计活动'] },
        stopping: { kind: 'do', scope: 'instance', evidence: 'platform', statement: '产出一份可执行的活动方案' },
        assumptions: [],
        blockingNeed: 'none',
        unknowns: [],
      },
      quickReplies: ['先读指南', '直接给方案'],
      confirmedProposal: {
        learning_direction: '指南落地',
        first_deliverable: '一份活动方案',
        key_stages: ['读懂领域', '设计活动'],
        out_of_scope: [],
        scope_size: 'small',
      },
    })
    executeMock.mockResolvedValue({
      choices: [{ message: { content: contentWithNeed }, finish_reason: 'stop' }],
      _gatewayMetadata: { attemptCount: 1 },
    })

    const result = await goalConversationAgentHandler(
      { goal: '按指南设计活动', metadata: {} },
      { userId: 'user-1', conversationHistory: [] } as unknown as Parameters<typeof goalConversationAgentHandler>[1]
    )

    expect(result.success).toBe(true)
    const internal = result.internal as unknown as {
      ext: { goalConversation: { understanding: { needsMaterial: unknown } } }
    };
    expect(internal.ext.goalConversation.understanding.needsMaterial).toEqual(
      expect.objectContaining({ title: '《3-6 岁儿童学习与发展指南》' })
    )
  })

  it('uses ACTIVE metadata contract on validation failure', async () => {
    executeMock.mockResolvedValue({
      choices: [{ message: { content: '没有结构化输出' }, finish_reason: 'stop' }],
      _gatewayMetadata: { attemptCount: 1 },
    })

    const result = await goalConversationAgentHandler(
      { goal: '学习 TypeScript', metadata: {} },
      { userId: 'user-1', conversationHistory: [] } as unknown as Parameters<typeof goalConversationAgentHandler>[1],
      { maxFormatRetries: 0 }
    )

    expect(result.success).toBe(false)
    expect(result.error).toBe('STRUCTURED_OUTPUT_INVALID')
    expect(createPromptCallMock).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'skill:goal-conversation',
        success: false,
        failureStage: 'validation',
      })
    )
    expect(result.runtimeEnvelope).toEqual(expect.objectContaining({
      businessState: expect.objectContaining({
        domain: 'active-goal-domain',
        status: 'failed',
        reason: 'STRUCTURED_OUTPUT_INVALID',
      }),
      contextUpdate: expect.objectContaining({
        mode: 'thread-state',
        stateOwner: 'model',
      }),
    }))
  })

  it('marks observation mode as partial with ACTIVE metadata contract', async () => {
    executeMock.mockResolvedValue({
      choices: [{ message: { content: '没有结构化输出' }, finish_reason: 'stop' }],
      _gatewayMetadata: { attemptCount: 1 },
    })

    const result = await goalConversationAgentHandler(
      { goal: '学习 TypeScript', metadata: {} },
      { userId: 'user-1', conversationHistory: [] } as unknown as Parameters<typeof goalConversationAgentHandler>[1],
      { maxFormatRetries: 0, allowInvalidStructuredOutput: true }
    )

    expect(result.success).toBe(true)
    expect(result.debug?.observationMode).toBe(true)
    expect(result.runtimeEnvelope).toEqual(expect.objectContaining({
      businessState: expect.objectContaining({
        domain: 'active-goal-domain',
        status: 'partial',
        reason: 'observation-mode',
      }),
    }))
  })

  it('falls back to default contract when ACTIVE metadata is missing', async () => {
    getActivePromptMock.mockResolvedValue({
      systemPrompt: 'goal system prompt',
      version: 1,
      temperature: 0.7,
      maxTokens: 8000,
      metadata: null,
    })
    executeMock.mockResolvedValue({
      choices: [{ message: { content: validStructuredContent }, finish_reason: 'stop' }],
      _gatewayMetadata: { attemptCount: 1 },
    })

    const result = await goalConversationAgentHandler(
      { goal: '学习 TypeScript', metadata: {} },
      { userId: 'user-1', conversationHistory: [] } as unknown as Parameters<typeof goalConversationAgentHandler>[1]
    )

    expect(result.success).toBe(true)
    expect(result.runtimeEnvelope?.businessState?.domain).toBe('goal-conversation')
  })
})
