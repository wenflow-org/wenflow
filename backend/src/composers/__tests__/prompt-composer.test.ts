const mockGetActivePrompt = jest.fn()
const mockGatewayExecute = jest.fn()
const mockGatewayResolveRoute = jest.fn()
const mockPromptCallCreate = jest.fn()

jest.mock('../../services/agents/agent-config.service', () => ({
  agentConfigService: { getActivePrompt: mockGetActivePrompt }
}))
jest.mock('../../gateway/api-gateway', () => ({
  getAPIGateway: () => ({ execute: mockGatewayExecute, resolveRoute: mockGatewayResolveRoute })
}))
jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    prompt_call_logs: { create: mockPromptCallCreate }
  }
}))

jest.mock('../../config/telemetry-database', () => ({
  __esModule: true,
  default: jest.requireMock('../../config/database').default,
  isTelemetryDatabaseSplit: () => false
}));

import { callPrompt } from '../prompt-composer'
import { runWithContext } from '../../gateway/api-gateway/context'
import { adaptToRuntimeEnvelope } from '../../services/prompt-lab/envelope-adapter'
import type { PromptCallSpec } from '../types'
import type { RuntimeContract } from '../../services/prompt-lab/runtime-contract'

const ACTIVE_METADATA_RUNTIME_CONTRACT = {
  version: 'prompt-runtime-contract/v1',
  contextMode: 'snapshot-context',
  businessState: {
    domain: 'active-metadata-domain',
    phases: ['active-metadata-phase'],
    defaultPhase: 'active-metadata-phase',
    terminalPhases: ['active-metadata-phase'],
    statusValues: ['succeeded', 'partial', 'blocked', 'failed']
  },
  contextUpdate: {
    mode: 'state-refresh',
    stateOwner: 'model'
  },
  outputEnvelope: 'adapter'
}

describe('callPrompt runtime overrides', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    // 默认无路由回退（resolveRoute 抛错 → routeFallback=null），与既有用例的基线一致；
    // 需要 response_format 链路的用例自行 mockResolvedValue。
    mockGatewayResolveRoute.mockRejectedValue(new Error('no route in test'))
    mockPromptCallCreate.mockResolvedValue({})
    mockGatewayExecute.mockResolvedValue({
      id: 'completion-1',
      model: 'frozen-model',
      choices: [{ index: 0, message: { role: 'assistant', content: '{"value":"ok"}' }, finish_reason: 'stop' }]
    })
  })

  it('冻结 Prompt 可在 ACTIVE 配置缺失时运行并覆盖模型参数与路由', async () => {
    mockGetActivePrompt.mockResolvedValue(null)
    // 通道级结构化输出默认（路由回退层）打开：json 媒介请求应附 response_format
    mockGatewayResolveRoute.mockResolvedValue({
      model: 'route-model', temperature: 0.7, maxTokens: 2000,
      responseFormat: 'json_object', skillParamOverrides: null
    })
    const result = await runWithContext({
      promptRuntimeOverride: {
        systemPromptOverride: 'frozen prompt',
        routingUserIdOverride: 'admin-original',
        modelOverride: 'frozen-model',
        temperatureOverride: 0.15,
        maxTokensOverride: 321,
        routeOverride: {
          expectedProviderId: 'provider-frozen',
          expectedCredentialFingerprint: 'credential-hash',
          endpoint: 'https://frozen.example/v1',
          model: 'frozen-model'
        }
      }
    }, () => callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      requireActivePrompt: true,
      caller: { skillId: 'test' },
      buildUserPayload: () => ({ input: true }),
      normalizeOutput: parsed => parsed
    }, {}))

    expect(result.success).toBe(true)
    expect(mockGatewayExecute).toHaveBeenCalledWith({
      messages: [
        { role: 'system', content: 'frozen prompt' },
        { role: 'user', content: '{"input":true}' }
      ],
      model: 'frozen-model',
      max_tokens: 321,
      temperature: 0.15,
      response_format: { type: 'json_object' },
      stream: true
    }, { skillId: 'test' }, expect.objectContaining({
      userId: 'admin-original',
      promptCallId: expect.stringMatching(/^pcl_/),
      promptAttemptNo: 1
    }))
    expect(mockPromptCallCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        systemPromptVersion: null,
        systemPromptHash: expect.stringMatching(/^[a-f0-9]{64}$/)
      })
    }))
  })

  it('调用点提供 systemPromptOverride 时不记 promptDrift（派生的 default 与 DB 永不相等）', async () => {
    // 复现 teaching-board-design：默认 prompt 是「DB 正文剥掉 mode 标记 + 拼图型契约」的派生版，
    // 实际发出去的是 override。此前仍拿 defaultSystemPrompt 比 DB，107 次调用全被记成 drift。
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'db prompt with markers',
      version: 3,
      metadata: { promptLab: { runtimeContract: ACTIVE_METADATA_RUNTIME_CONTRACT } }
    })
    const result = await runWithContext({
      promptRuntimeOverride: { systemPromptOverride: 'derived prompt + figure guide' },
    }, () => callPrompt({
      agentId: 'skill:test-drift',
      defaultSystemPrompt: 'derived prompt',
      requireActivePrompt: true,
      caller: { skillId: 'test-drift' },
      buildUserPayload: () => ({}),
      normalizeOutput: parsed => parsed
    }, {}))

    expect(result.success).toBe(true)
    expect(result.debug.promptDrift).toBeNull()
    expect(mockPromptCallCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ promptDrift: false })
    }))
  })

  it('没有 override 时仍比对 defaultSystemPrompt 与 DB（真漂移要能报出来）', async () => {
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'db prompt v2',
      version: 2,
      metadata: { promptLab: { runtimeContract: ACTIVE_METADATA_RUNTIME_CONTRACT } }
    })
    const result = await runWithContext({}, () => callPrompt({
      agentId: 'skill:test-real-drift',
      defaultSystemPrompt: 'code default prompt',
      requireActivePrompt: true,
      caller: { skillId: 'test-real-drift' },
      buildUserPayload: () => ({}),
      normalizeOutput: parsed => parsed
    }, {}))

    expect(result.success).toBe(true)
    expect(result.debug.promptDrift?.driftDetected).toBe(true)
  })

  it('Context Envelope 默认不进入 payload，但可用于显式业务投影和 Gateway telemetry', async () => {
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'active prompt',
      version: 1,
      metadata: { promptLab: { runtimeContract: ACTIVE_METADATA_RUNTIME_CONTRACT } }
    })

    const result = await runWithContext({
      contextEnvelope: {
        schemaVersion: 'context-envelope/v1',
        principal: { userId: 'user-envelope' },
        session: {
          sessionId: 'session-1',
          conversationId: 'conversation-1',
          pathId: 'path-1',
          taskId: 'task-1'
        },
        locale: { language: 'zh-CN', timeZone: 'Asia/Shanghai' }
      }
    }, () => callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: (_input, runtime) => ({
        value: 'business-only',
        language: runtime.contextEnvelope.locale?.language,
        contextMode: runtime.runtimeContract.contextMode
      }),
      normalizeOutput: parsed => parsed
    }, {}))

    expect(result.success).toBe(true)
    expect(result.debug.userPayload).toBe(JSON.stringify({
      value: 'business-only',
      language: 'zh-CN',
      contextMode: 'snapshot-context'
    }))
    expect(result.debug.userPayload).not.toContain('session-1')
    expect(mockGatewayExecute).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        sessionId: 'session-1',
        conversationId: 'conversation-1',
        pathId: 'path-1',
        taskId: 'task-1',
        locale: { language: 'zh-CN', timeZone: 'Asia/Shanghai' }
      })
    )
  })

  it('没有 ACTIVE Prompt 或冻结 override 时保持缺失错误', async () => {
    mockGetActivePrompt.mockResolvedValue(null)

    const result = await callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      requireActivePrompt: true,
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed
    }, {})

    expect(result.success).toBe(false)
    expect(result.error?.code).toBe('SKILL_TEST_PROMPT_MISSING')
    expect(mockGatewayExecute).not.toHaveBeenCalled()
    expect(mockPromptCallCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        success: false,
        failureStage: 'prompt_resolution',
        promptAttemptCount: 0
      })
    }))
  })

  it('网关传输失败时不进入 Prompt 逻辑重试并记录 transport 失败', async () => {
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'active prompt',
      version: 1,
      temperature: 0.2,
      maxTokens: 200
    })
    mockGatewayExecute.mockRejectedValue(Object.assign(new Error('provider unavailable'), { code: 'UPSTREAM_503' }))

    await expect(callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      requireActivePrompt: true,
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed,
      retryStrategy: { maxAttempts: 2 }
    }, {})).rejects.toThrow('provider unavailable')

    expect(mockGatewayExecute).toHaveBeenCalledTimes(1)
    expect(mockPromptCallCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        success: false,
        errorCode: 'UPSTREAM_503',
        failureStage: 'transport',
        promptAttemptCount: 1,
        llmRequestCount: 1
      })
    }))
  })

  it('逻辑重试后传输失败时记录最后一次 Gateway 请求身份', async () => {
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'active prompt',
      version: 1,
      temperature: 0.2,
      maxTokens: 200
    })
    mockGatewayExecute
      .mockResolvedValueOnce({
        id: 'completion-invalid',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'not json' }, finish_reason: 'stop' }],
        _gatewayMetadata: {
          llmRequestId: 'gw-first',
          providerId: 'provider-1',
          resolvedModel: 'test-model',
          attemptCount: 1
        }
      })
      .mockRejectedValueOnce(Object.assign(new Error('provider unavailable'), {
        code: 'UPSTREAM_503',
        llmRequestId: 'gw-second',
        providerId: 'provider-1',
        model: 'test-model',
        attemptCount: 2
      }))

    await expect(callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      requireActivePrompt: true,
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed,
      retryStrategy: { maxAttempts: 2 }
    }, {})).rejects.toThrow('provider unavailable')

    expect(mockPromptCallCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        finalLlmRequestId: 'gw-second',
        providerId: 'provider-1',
        model: 'test-model',
        promptAttemptCount: 2,
        llmRequestCount: 2,
        attemptTrace: expect.stringContaining('gw-second')
      })
    }))
  })

  it('将结构化校验问题传给重试回调、重试提示和尝试追踪', async () => {
    mockGetActivePrompt.mockResolvedValue({ systemPrompt: 'active prompt', version: 1 })
    mockGatewayExecute
      .mockResolvedValueOnce({
        choices: [{ index: 0, message: { role: 'assistant', content: '{"value":""}' }, finish_reason: 'stop' }]
      })
      .mockResolvedValueOnce({
        choices: [{ index: 0, message: { role: 'assistant', content: '{"value":"ok"}' }, finish_reason: 'stop' }]
      })
    const onValidationFail = jest.fn(() => '请根据校验问题修正后重新输出 JSON。')

    const result = await callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed,
      validateParsedOutput: parsed => (parsed as { value?: string }).value
        ? { valid: true }
        : {
            valid: false,
            failureReason: '输出未满足字段约束',
            violations: ['value 不能为空', 'value 必须是有效学习目标']
          },
      retryStrategy: { maxAttempts: 2, onValidationFail }
    }, {})

    expect(result.success).toBe(true)
    expect(onValidationFail).toHaveBeenCalledWith(expect.objectContaining({
      attempt: 2,
      failureReason: '输出未满足字段约束',
      violations: ['value 不能为空', 'value 必须是有效学习目标']
    }))
    expect(mockGatewayExecute).toHaveBeenLastCalledWith(expect.objectContaining({
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: 'payload\n\n请根据校验问题修正后重新输出 JSON。\n\n校验问题：\n- value 不能为空\n- value 必须是有效学习目标'
        })
      ])
    }), expect.anything(), expect.anything())
    expect(result.debug.attempts[0]).toEqual(expect.objectContaining({
      failureReason: '输出未满足字段约束',
      violations: ['value 不能为空', 'value 必须是有效学习目标']
    }))

    const telemetryAttemptTrace = JSON.parse(mockPromptCallCreate.mock.calls[0][0].data.attemptTrace)
    expect(telemetryAttemptTrace[0]).toEqual(expect.objectContaining({
      failureReason: '输出未满足字段约束',
      violations: ['value 不能为空', 'value 必须是有效学习目标']
    }))
  })

  it('软校验失败会带反馈重试，重试通过则正常成功', async () => {
    mockGetActivePrompt.mockResolvedValue({ systemPrompt: 'active prompt', version: 1 })
    mockGatewayExecute
      .mockResolvedValueOnce({
        choices: [{ index: 0, message: { role: 'assistant', content: '{"value":"draft"}' }, finish_reason: 'stop' }]
      })
      .mockResolvedValueOnce({
        choices: [{ index: 0, message: { role: 'assistant', content: '{"value":"ok"}' }, finish_reason: 'stop' }]
      })
    const softValidate = jest.fn((parsed: unknown) => (parsed as { value?: string }).value === 'ok'
      ? { valid: true }
      : {
          valid: false,
          failureReason: 'MATERIAL_REFS_MISSING_PATH',
          violations: ['里程碑 1 未给出逐字可核对的资料引用']
        })
    const onValidationFail = jest.fn(() => '请补齐资料引用后重新输出。')

    const result = await callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed,
      softValidateParsedOutput: softValidate,
      retryStrategy: { maxAttempts: 2, onValidationFail }
    }, {})

    expect(result.success).toBe(true)
    expect(result.output).toEqual({ value: 'ok' })
    expect(softValidate).toHaveBeenCalledTimes(2)
    expect(mockGatewayExecute).toHaveBeenCalledTimes(2)
    expect(onValidationFail).toHaveBeenCalledWith(expect.objectContaining({
      attempt: 2,
      failureReason: 'MATERIAL_REFS_MISSING_PATH',
      violations: ['里程碑 1 未给出逐字可核对的资料引用']
    }))
  })

  it('软校验最后一次仍不通过时按当前输出继续，不阻断生成', async () => {
    mockGetActivePrompt.mockResolvedValue({ systemPrompt: 'active prompt', version: 1 })
    mockGatewayExecute.mockResolvedValue({
      choices: [{ index: 0, message: { role: 'assistant', content: '{"value":"draft"}' }, finish_reason: 'stop' }]
    })
    const onValidationFail = jest.fn(() => '请补齐资料引用后重新输出。')

    const result = await callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed,
      softValidateParsedOutput: () => ({
        valid: false,
        failureReason: 'MATERIAL_REFS_MISSING_PATH'
      }),
      retryStrategy: { maxAttempts: 2, onValidationFail }
    }, {})

    expect(result.success).toBe(true)
    expect(result.output).toEqual({ value: 'draft' })
    expect(mockGatewayExecute).toHaveBeenCalledTimes(2)
    expect(onValidationFail).toHaveBeenCalledTimes(1)
  })

  it('为旧式校验器的 failureReason 提供 violations 兼容桥接', async () => {
    mockGetActivePrompt.mockResolvedValue({ systemPrompt: 'active prompt', version: 1 })
    mockGatewayExecute
      .mockResolvedValueOnce({
        choices: [{ index: 0, message: { role: 'assistant', content: '{"value":""}' }, finish_reason: 'stop' }]
      })
      .mockResolvedValueOnce({
        choices: [{ index: 0, message: { role: 'assistant', content: '{"value":"ok"}' }, finish_reason: 'stop' }]
      })
    const onValidationFail = jest.fn(() => null)

    const result = await callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed,
      validateParsedOutput: parsed => (parsed as { value?: string }).value
        ? { valid: true }
        : { valid: false, failureReason: 'value is required' },
      retryStrategy: { maxAttempts: 2, onValidationFail }
    }, {})

    expect(result.success).toBe(true)
    expect(onValidationFail).toHaveBeenCalledWith(expect.objectContaining({
      failureReason: 'value is required',
      violations: ['value is required']
    }))
  })

  it('返回或抛错前等待 Prompt 摘要写入完成', async () => {
    mockGetActivePrompt.mockResolvedValue(null)
    let resolveWrite: () => void = () => undefined
    let markWriteStarted: () => void = () => undefined
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve
    })
    mockPromptCallCreate.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveWrite = resolve
      markWriteStarted()
    }))

    let settled = false
    const execution = callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      requireActivePrompt: true,
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed
    }, {}).then(() => {
      settled = true
    })

    await writeStarted
    expect(settled).toBe(false)
    resolveWrite()
    await execution
    expect(settled).toBe(true)
  })

  it('将 ACTIVE Prompt metadata 的运行契约传给 mapEnvelope 并用于结果 envelope', async () => {
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'active prompt',
      metadata: { promptLab: { runtimeContract: ACTIVE_METADATA_RUNTIME_CONTRACT } }
    })
    const mapEnvelope = jest.fn((output: { value: string }, _input: Record<string, never>, runtimeContract: RuntimeContract) => (
      adaptToRuntimeEnvelope({
        contract: runtimeContract,
        artifact: output,
        phase: runtimeContract.businessState.defaultPhase,
        status: 'succeeded',
        nextState: { source: 'custom-mapper' }
      })
    ))
    const spec: PromptCallSpec<Record<string, never>, { value: string }> = {
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed as { value: string },
      mapEnvelope
    }

    const result = await callPrompt(spec, {})

    expect(result.success).toBe(true)
    expect(mapEnvelope).toHaveBeenCalledWith(
      { value: 'ok' },
      {},
      expect.objectContaining({
        businessState: expect.objectContaining({
          domain: 'active-metadata-domain',
          defaultPhase: 'active-metadata-phase'
        }),
        contextUpdate: expect.objectContaining({ stateOwner: 'model' })
      })
    )
    expect(result.runtimeEnvelope).toEqual(expect.objectContaining({
      businessState: expect.objectContaining({
        domain: 'active-metadata-domain',
        phase: 'active-metadata-phase'
      }),
      contextUpdate: expect.objectContaining({
        mode: 'state-refresh',
        stateOwner: 'model'
      })
    }))
  })

  it('未提供 mapEnvelope 时使用 ACTIVE Prompt metadata 的运行契约进行默认包装', async () => {
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'active prompt',
      metadata: { promptLab: { runtimeContract: ACTIVE_METADATA_RUNTIME_CONTRACT } }
    })

    const result = await callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed
    }, {})

    expect(result.success).toBe(true)
    expect(result.runtimeEnvelope).toEqual(expect.objectContaining({
      artifact: { value: 'ok' },
      businessState: expect.objectContaining({
        domain: 'active-metadata-domain',
        phase: 'active-metadata-phase',
        isTerminal: true
      }),
      contextUpdate: expect.objectContaining({
        mode: 'state-refresh',
        stateOwner: 'model',
        nextState: null
      })
    }))
  })

  it('promptContract output.media=markdown 时默认解析直接透传文本而非抽取 JSON', async () => {
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'compiler system prompt',
      version: 2,
      metadata: {
        promptLab: {
          runtimeContract: ACTIVE_METADATA_RUNTIME_CONTRACT,
          promptContract: {
            version: 'skill-prompt-contract/v2',
            executionMode: 'llm',
            artifactKind: 'compilation',
            interactionMode: 'snapshot',
            input: { transport: 'yaml', schemaSource: 'external-spec' },
            output: { media: 'markdown', schemaSource: 'external-spec', envelope: 'adapter' },
            context: { envelope: 'context-envelope/v1', delivery: 'sidecar' },
            failurePolicy: 'retry'
          }
        }
      }
    })
    mockGatewayExecute.mockResolvedValue({
      id: 'completion-md',
      model: 'frozen-model',
      choices: [{ index: 0, message: { role: 'assistant', content: '## 身份定义\n\n你是一个编译器。\n' }, finish_reason: 'stop' }]
    })

    const result = await callPrompt<{ config: string }, string>({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'yaml payload',
      normalizeOutput: parsed => String(parsed)
    }, { config: 'meta: {}' })

    expect(result.success).toBe(true)
    expect(result.output).toBe('## 身份定义\n\n你是一个编译器。')
    expect(result.debug.extractedJson).toBe('## 身份定义\n\n你是一个编译器。')
  })

  it('promptContract executionMode=code-only 时拒绝进入 LLM 调用链', async () => {
    mockGetActivePrompt.mockResolvedValue({
      systemPrompt: 'should not run',
      metadata: {
        promptLab: {
          promptContract: {
            version: 'skill-prompt-contract/v2',
            executionMode: 'code-only',
            artifactKind: 'code',
            interactionMode: 'none',
            input: { transport: 'none', schemaSource: 'none' },
            output: { media: 'none', schemaSource: 'none', envelope: 'none' },
            context: { envelope: 'none', delivery: 'none' },
            failurePolicy: 'none'
          }
        }
      }
    })

    const result = await callPrompt({
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: parsed => parsed
    }, {})

    expect(result.success).toBe(false)
    expect(result.error?.code).toBe('SKILL_TEST_CODE_ONLY_SKILL')
    expect(mockGatewayExecute).not.toHaveBeenCalled()
    expect(mockPromptCallCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        errorCode: 'SKILL_TEST_CODE_ONLY_SKILL',
        failureStage: 'prompt_resolution'
      })
    }))
  })

  describe('全局请求级流式', () => {
    const MARKDOWN_CONTRACT = {
      version: 'skill-prompt-contract/v2',
      executionMode: 'llm',
      artifactKind: 'text',
      interactionMode: 'turn',
      input: { transport: 'json', schemaSource: 'runtime-validator' },
      output: { media: 'markdown', schemaSource: 'runtime-validator', envelope: 'adapter' },
      context: { envelope: 'context-envelope/v1', delivery: 'sidecar' },
      failurePolicy: 'retry'
    }

    const baseSpec = {
      agentId: 'skill:test',
      defaultSystemPrompt: 'default prompt',
      caller: { skillId: 'test' },
      buildUserPayload: () => 'payload',
      normalizeOutput: (parsed: unknown) => parsed
    } as PromptCallSpec<Record<string, never>, unknown>

    beforeEach(() => {
      mockGetActivePrompt.mockResolvedValue(null)
    })

    it('默认所有 LLM 调用以流式请求发出（stream: true），JSON 类输出不挂 delta 回调', async () => {
      await runWithContext({}, () => callPrompt(baseSpec, {}))

      expect(mockGatewayExecute).toHaveBeenCalledWith(
        expect.objectContaining({ stream: true }),
        expect.anything(),
        expect.not.objectContaining({ onStreamChunk: expect.anything() })
      )
    })

    it('context.stream === false 时显式禁用流式请求', async () => {
      await callPrompt(baseSpec, {}, { stream: false })

      expect(mockGatewayExecute).toHaveBeenCalledWith(
        expect.objectContaining({ stream: false }),
        expect.anything(),
        expect.anything()
      )
    })

    it('请求级 streamRequest 注入且输出 markdown 时，delta 逐字透传并消费 consumed 标记', async () => {
      const onStream = jest.fn()
      mockGetActivePrompt.mockResolvedValue({
        systemPrompt: 'active prompt',
        metadata: { promptLab: { promptContract: MARKDOWN_CONTRACT } }
      })
      mockGatewayExecute.mockImplementation(async (_request: unknown, _caller: unknown, ctx: { onStreamChunk?: (text: string) => void } | undefined) => {
        ctx?.onStreamChunk?.('你')
        ctx?.onStreamChunk?.('好')
        return {
          id: 'c-stream',
          model: 'm',
          choices: [{ index: 0, message: { role: 'assistant', content: '你好' }, finish_reason: 'stop' }]
        }
      })

      const streamRequest: { enabled: boolean; onStream: jest.Mock; consumed?: boolean } = { enabled: true, onStream }
      await runWithContext({ streamRequest }, () => callPrompt(baseSpec, {}))

      expect(mockGatewayExecute).toHaveBeenCalledWith(
        expect.objectContaining({ stream: true }),
        expect.anything(),
        expect.objectContaining({ onStreamChunk: expect.anything() })
      )
      const streamCtx = mockGatewayExecute.mock.calls[0][2] as { onStreamChunk?: unknown }
      expect(typeof streamCtx.onStreamChunk).toBe('function')
      expect(onStream).toHaveBeenCalledWith({ type: 'delta', text: '你' })
      expect(onStream).toHaveBeenCalledWith({ type: 'delta', text: '好' })
      expect(streamRequest.consumed).toBe(true)
    })

    it('请求级 streamRequest 注入但输出为 JSON 时：请求流式、不产生 delta 事件', async () => {
      const onStream = jest.fn()
      mockGetActivePrompt.mockResolvedValue({
        systemPrompt: 'active prompt',
        metadata: { promptLab: { promptContract: { ...MARKDOWN_CONTRACT, output: { ...MARKDOWN_CONTRACT.output, media: 'json' } } } }
      })
      mockGatewayExecute.mockResolvedValue({
        id: 'c-json',
        model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"reply":"ok"}' }, finish_reason: 'stop' }]
      })

      const streamRequest: { enabled: boolean; onStream: jest.Mock; consumed?: boolean } = { enabled: true, onStream }
      await runWithContext({ streamRequest }, () => callPrompt(baseSpec, {}))

      expect(mockGatewayExecute).toHaveBeenCalledWith(
        expect.objectContaining({ stream: true }),
        expect.anything(),
        expect.not.objectContaining({ onStreamChunk: expect.anything() })
      )
      expect(onStream).not.toHaveBeenCalled()
      expect(streamRequest.consumed).toBeUndefined()
    })
  })
})

describe('callPrompt 传输层有界重试（修复批 5a）', () => {
  /** 仿 GatewayExecutionError：网关标记可重试的传输类失败（u04 形态：流中 watchdog 掐断） */
  function transportTimeoutError(): Error {
    return Object.assign(new Error('API request timed out after 97675ms (stream watchdog: idle 60000ms / total 300000ms)'), {
      retryable: true,
      category: 'provider_timeout',
      code: 'ATTEMPT_TIMEOUT',
    })
  }

  function baseSpec(transportMaxRetries?: number) {
    return {
      agentId: 'skill:test-transport',
      defaultSystemPrompt: 'default prompt',
      requireActivePrompt: true,
      caller: { skillId: 'test-transport' },
      buildUserPayload: () => ({ input: true }),
      normalizeOutput: (parsed: unknown) => parsed,
      ...(transportMaxRetries === undefined ? {} : { retryStrategy: { maxAttempts: 1, transportMaxRetries } }),
    }
  }

  beforeEach(() => {
    jest.clearAllMocks()
    mockGatewayResolveRoute.mockRejectedValue(new Error('no route in test'))
    mockPromptCallCreate.mockResolvedValue({})
    // requireActivePrompt 需要活动 prompt（缺省冻结路径靠 promptRuntimeOverride，这里不用）
    mockGetActivePrompt.mockResolvedValue({ systemPrompt: 'active prompt', version: 1 })
  })

  it('传输失败后按 transportMaxRetries 预算重试一次 → 第二次成功', async () => {
    mockGatewayExecute
      .mockRejectedValueOnce(transportTimeoutError())
      .mockResolvedValue({
        id: 'c-2', model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"value":"ok"}' }, finish_reason: 'stop' }]
      })

    const result = await runWithContext({}, () => callPrompt(baseSpec(1), {}))

    expect(result.success).toBe(true)
    expect(mockGatewayExecute).toHaveBeenCalledTimes(2)
    // 遥测记录两次尝试（第一次 transport_failed + 第二次 success）
    expect(mockPromptCallCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ promptAttemptCount: 2, failureStage: null })
    }))
  })

  it('缺省 transportMaxRetries=0 → 传输失败立即上抛，行为与历史一致', async () => {
    mockGatewayExecute.mockRejectedValue(transportTimeoutError())

    await expect(runWithContext({}, () => callPrompt(baseSpec(), {}))).rejects.toThrow('timed out')
    expect(mockGatewayExecute).toHaveBeenCalledTimes(1)
  })

  it('caller_abort 不重试：请求方已放弃，重试无人收货', async () => {
    mockGatewayExecute.mockRejectedValue(Object.assign(new Error('API request canceled'), {
      retryable: true, category: 'caller_abort', code: 'CALLER_ABORTED',
    }))

    await expect(runWithContext({}, () => callPrompt(baseSpec(1), {}))).rejects.toThrow('canceled')
    expect(mockGatewayExecute).toHaveBeenCalledTimes(1)
  })

  it('预算到顶：transportMaxRetries=1 两次传输失败 → 第 2 次后终局', async () => {
    mockGatewayExecute.mockRejectedValue(transportTimeoutError())

    await expect(runWithContext({}, () => callPrompt(baseSpec(1), {}))).rejects.toThrow('timed out')
    expect(mockGatewayExecute).toHaveBeenCalledTimes(2)
    expect(mockPromptCallCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ success: false, failureStage: 'transport' })
    }))
  })

  it('校验重试不越 maxAttempts 预算：transportMaxRetries 引入后校验失败仍只花逻辑预算', async () => {
    // 第一次传输失败（重试）→ 第二次返回缺 reply 的非法输出 → 校验失败在 maxAttempts=1 已到顶，不再重试
    mockGatewayExecute
      .mockRejectedValueOnce(transportTimeoutError())
      .mockResolvedValue({
        id: 'c-3', model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"knowledge":{}}' }, finish_reason: 'stop' }]
      })

    const spec = {
      ...baseSpec(1),
      validateParsedOutput: (parsed: unknown) => (
        parsed && typeof parsed === 'object' && (parsed as { reply?: unknown }).reply
          ? { valid: true as const }
          : { valid: false as const, failureReason: 'REPLY_MISSING' }
      ),
    }
    const result = await runWithContext({}, () => callPrompt(spec, {}))
    expect(result.success).toBe(false)
    // 只有 2 次 LLM 调用：1 传输失败 + 1 校验失败；校验失败不消耗传输预算轮次（无第 3 次调用）
    expect(mockGatewayExecute).toHaveBeenCalledTimes(2)
    expect(result.error?.message).toBe('REPLY_MISSING')
  })
})
