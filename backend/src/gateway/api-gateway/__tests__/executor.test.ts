process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-with-at-least-thirty-two-characters'

const agentLogCreate = jest.fn()
const attemptCreate = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    agent_call_logs: { create: agentLogCreate },
    llm_execution_attempts: { create: attemptCreate }
  }
}))

jest.mock('../../../config/telemetry-database', () => ({
  __esModule: true,
  default: jest.requireMock('../../../config/database').default,
  isTelemetryDatabaseSplit: () => false
}));

jest.mock('../../../services/agents/agent-request-timeout.service', () => ({
  getDefaultAIRequestTimeoutMs: () => 5000
}))

jest.mock('../../../config/models.config', () => ({
  supportsThinkingMode: () => false,
  getModelDefinition: jest.fn(() => undefined),
  getModelMaxParallelRequests: jest.fn(() => null),
  supportsVision: jest.fn(() => false),
  // 默认按标准上游（支持 system）处理；折叠语义另有 system-fold.test.ts 专项
  providerSupportsSystemRole: jest.fn(() => true),
  resolveModelRef: jest.fn(() => null)
}))

jest.mock('../../../utils/safe-http', () => ({
  safeHttpRequest: jest.fn(),
  safeHttpStreamRequest: jest.fn(),
  UnsafeUrlError: class UnsafeUrlError extends Error {},
  SafeHttpBodyLimitError: class SafeHttpBodyLimitError extends Error {}
}))

import { APIExecutor, resolveConcurrencyKey } from '../executor'
import type { ChatRequest, ResolvedRoute } from '../types'
import type { RetryBudget } from '../retry-budget'
import { createRetryBudget } from '../retry-budget'
import { logger } from '../../../utils/logger'
import { safeHttpRequest, safeHttpStreamRequest } from '../../../utils/safe-http'
import { getModelDefinition, providerSupportsSystemRole, resolveModelRef } from '../../../config/models.config'
import { getInFlight, resetModelConcurrency } from '../model-concurrency'
import type { SafeHttpResponse, SafeHttpStreamRequestOptions } from '../../../utils/safe-http'

const safeHttpRequestMock = safeHttpRequest as jest.Mock
const streamRequestMock = safeHttpStreamRequest as jest.Mock

function spyDelay() {
  return jest.spyOn(
    APIExecutor.prototype as unknown as { delay: (ms: number, signal?: AbortSignal) => Promise<void> },
    'delay'
  ).mockResolvedValue(undefined)
}

const route: ResolvedRoute = {
  providerType: 'openai-compatible',
  providerId: 'test-provider',
  endpoint: 'https://example.com',
  apiKey: 'test-key',
  model: 'test-model',
  temperature: 0.2,
  maxTokens: 128,
  privateNetworkPolicy: 'runtime',
  source: 'platform'
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): SafeHttpResponse<string> {
  return {
    status,
    url: 'https://example.com/v1/chat/completions',
    headers: { 'content-type': 'application/json', ...headers },
    statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
    data: JSON.stringify(body)
  }
}

describe('APIExecutor retry attempts', () => {
  beforeEach(() => {
    jest.restoreAllMocks()
    safeHttpRequestMock.mockReset()
    agentLogCreate.mockReset().mockResolvedValue({})
    attemptCreate.mockReset().mockResolvedValue({})
  })

  it('第一次 503 后重试一次并成功', async () => {
    safeHttpRequestMock
      .mockResolvedValueOnce(jsonResponse(503, { error: 'temporary unavailable' }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-1',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-retry-success' }
    )

    expect(response.choices[0].message.content).toBe('ok')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
    expect(attemptCreate).toHaveBeenCalledTimes(2)
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      transportAttemptNo: 1,
      success: false,
      retryable: true,
      willRetry: true,
      statusCode: 503,
      errorCategory: 'provider_http'
    }))
    expect(attemptCreate.mock.calls[1][0].data).toEqual(expect.objectContaining({
      transportAttemptNo: 2,
      success: true,
      statusCode: 200
    }))
  })

  it('按执行预算允许两次 Transport Retry', async () => {
    safeHttpRequestMock
      .mockResolvedValueOnce(jsonResponse(503, { error: 'temporary unavailable' }))
      .mockResolvedValueOnce(jsonResponse(503, { error: 'temporary unavailable' }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-third-attempt',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const budget: RetryBudget = {
      id: 'rb-three-attempts',
      limits: { maxUpstreamAttempts: 3, maxTransportRetries: 2, maxLogicalRetries: 0 },
      used: { upstreamAttempts: 0, transportRetries: 0, logicalRetries: 0 },
      policy: {
        defaultRequestTimeoutMs: 120000,
        retryBaseDelayMs: 500,
        maxRetryAfterMs: 5000,
        jitterEnabled: false
      }
    }

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-three-attempts', retryBudget: budget }
    )

    expect(response.choices[0].message.content).toBe('ok')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(3)
    expect(budget.used.transportRetries).toBe(2)
    expect(attemptCreate.mock.calls.at(-1)[0].data.maxAttempts).toBe(3)
  })

  it('认证失败不重试', async () => {
    safeHttpRequestMock.mockResolvedValue(
      jsonResponse(401, { error: 'invalid api key' })
    )
    spyDelay()
    const errorLog = jest.spyOn(logger, 'error').mockImplementation(() => logger)

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-no-retry' }
    )).rejects.toThrow('status 401')

    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
    expect(attemptCreate).toHaveBeenCalledTimes(1)
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      retryable: false,
      willRetry: false,
      errorCategory: 'authentication',
      errorCode: 'AUTH_INVALID'
    }))
    expect(errorLog).toHaveBeenCalledWith(
      '[api-gateway] execution failed',
      expect.objectContaining({ attempts: 1, success: false })
    )
  })

  it('临时 429 rate limit 会重试', async () => {
    safeHttpRequestMock
      .mockResolvedValueOnce(jsonResponse(429, { error: 'rate limit exceeded' }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-after-rate-limit',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-rate-limit' }
    )

    expect(response.choices[0].message.content).toBe('ok')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
  })

  it('429 quota exhaustion 不重试', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(429, { error: 'quota exceeded today' }))
    const delay = spyDelay()

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-quota' }
    )).rejects.toThrow('status 429')

    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      errorCategory: 'quota',
      errorCode: 'QUOTA_EXHAUSTED'
    }))
  })

  it('403 上游临时访问限制会重试', async () => {
    safeHttpRequestMock
      .mockResolvedValueOnce(jsonResponse(403, {
        error: {
          message: "We've detected unusual activity on your account. Access has been temporarily restricted.",
          type: 'AgnesAI_error'
        }
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-after-transient-403',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-transient-403' }
    )

    expect(response.choices[0].message.content).toBe('ok')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
  })

  it('403 永久认证失败不重试', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(403, { error: 'invalid api key' }))
    const delay = spyDelay()

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-permanent-403' }
    )).rejects.toThrow('status 403')

    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      retryable: false,
      errorCategory: 'authentication',
      errorCode: 'AUTH_INVALID'
    }))
  })

  it('阻止数据库密文进入 Authorization', async () => {
    const encryptedRoute = { ...route, apiKey: 'wfsec:v1:v1:iv:cipher:tag' }
    spyDelay()

    await expect(new APIExecutor().execute(
      encryptedRoute,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-encrypted-secret' }
    )).rejects.toThrow('已阻止发送数据库密文')

    expect(safeHttpRequestMock).not.toHaveBeenCalled()
    expect(attemptCreate).not.toHaveBeenCalled()
  })

  it('总 Provider 请求预算耗尽后不再发起网络重试', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(503, { error: 'temporary unavailable' }))
    const budget: RetryBudget = {
      id: 'rb-limited',
      limits: { maxUpstreamAttempts: 1, maxTransportRetries: 1, maxLogicalRetries: 1 },
      used: { upstreamAttempts: 0, transportRetries: 0, logicalRetries: 0 },
      policy: {
        defaultRequestTimeoutMs: 300_000,
        retryBaseDelayMs: 1_000,
        maxRetryAfterMs: 10_000,
        jitterEnabled: true
      }
    }

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-budget', retryBudget: budget }
    )).rejects.toMatchObject({ code: 'RETRY_BUDGET_EXHAUSTED', category: 'provider_http' })

    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
    expect(budget.used.upstreamAttempts).toBe(1)
    expect(budget.exhaustedBy).toBe('upstream-attempts')
  })

  it('HTTP 200 缺少 Chat Completion 结构时记录协议失败', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(200, { error: { message: 'upstream failure' } }))

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-invalid-envelope' }
    )).rejects.toMatchObject({ code: 'INVALID_RESPONSE_SCHEMA' })

    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      success: false,
      errorCategory: 'protocol',
      errorCode: 'INVALID_RESPONSE_SCHEMA'
    }))
    expect(agentLogCreate.mock.calls.at(-1)[0].data).toEqual(expect.objectContaining({
      success: false,
      errorCode: 'INVALID_RESPONSE_SCHEMA'
    }))
  })

  it('HTTP 200 返回空 content 时记录协议失败', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(200, {
      id: 'completion-empty',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: '   ' }, finish_reason: 'stop' }]
    }))

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-empty-content' }
    )).rejects.toMatchObject({ code: 'INVALID_RESPONSE_SCHEMA' })

    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      success: false,
      errorCode: 'INVALID_RESPONSE_SCHEMA'
    }))
  })

  it('兼容 data.choices 包装的合法响应', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(200, {
      model: 'top-level-model',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      data: {
        id: 'completion-wrapped',
        choices: [{ index: 0, message: { role: 'assistant', content: 'wrapped ok' }, finish_reason: 'stop' }]
      }
    }))

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-wrapped-response' }
    )

    expect(response.id).toBe('completion-wrapped')
    expect(response.model).toBe('top-level-model')
    expect(response.usage?.total_tokens).toBe(15)
    expect(response.choices[0].message.content).toBe('wrapped ok')
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      responseModel: 'top-level-model',
      totalTokens: 15
    }))
  })

  it('Attempt 遥测写入失败时在 Gateway 摘要标记不完整', async () => {
    attemptCreate.mockRejectedValueOnce(new Error('database busy'))
    safeHttpRequestMock.mockResolvedValue(jsonResponse(200, {
      id: 'completion-telemetry-failed',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
    }))

    await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-telemetry-failed' }
    )

    const metadata = JSON.parse(agentLogCreate.mock.calls.at(-1)[0].data.metadata)
    expect(metadata.attemptTelemetryComplete).toBe(false)
  })

  it('单次请求超时硬上限与平台可靠性配置同源（600 秒），并写入一致遥测', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(200, {
      id: 'completion-timeout-cap',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
    }))

    await new APIExecutor().execute(
      { ...route, timeoutMs: 600_000 },
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-timeout-cap' }
    )

    expect(safeHttpRequestMock).toHaveBeenCalledWith(
      'https://example.com/v1/chat/completions',
      expect.objectContaining({ timeoutMs: 600_000 })
    )
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      configuredTimeoutMs: 600_000,
      effectiveTimeoutMs: 600_000
    }))
  })

  it('环境默认超时由平台可靠性设置替代，显式路由超时仍优先', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(200, {
      id: 'completion-timeout-source',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
    }))
    const budget: RetryBudget = {
      id: 'rb-timeout-source',
      limits: { maxUpstreamAttempts: 2, maxTransportRetries: 0, maxLogicalRetries: 0 },
      used: { upstreamAttempts: 0, transportRetries: 0, logicalRetries: 0 },
      policy: {
        defaultRequestTimeoutMs: 120_000,
        retryBaseDelayMs: 1_000,
        maxRetryAfterMs: 10_000,
        jitterEnabled: true
      }
    }

    await new APIExecutor().execute(
      { ...route, timeoutMs: 600_000, timeoutSource: 'environment-default' },
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-platform-timeout', retryBudget: budget }
    )
    expect(safeHttpRequestMock).toHaveBeenLastCalledWith(
      'https://example.com/v1/chat/completions',
      expect.objectContaining({ timeoutMs: 120_000 })
    )

    safeHttpRequestMock.mockClear().mockResolvedValue(jsonResponse(200, {
      id: 'completion-route-timeout',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
    }))
    budget.used.upstreamAttempts = 0

    await new APIExecutor().execute(
      { ...route, timeoutMs: 12_345, timeoutSource: 'route-override' },
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-route-timeout', retryBudget: budget }
    )
    expect(safeHttpRequestMock).toHaveBeenLastCalledWith(
      'https://example.com/v1/chat/completions',
      expect.objectContaining({ timeoutMs: 12_345 })
    )
  })

  it('Retry-After 超过自动等待上限时不提前重试', async () => {
    safeHttpRequestMock.mockResolvedValue(jsonResponse(
      429,
      { error: 'rate limit exceeded' },
      { 'retry-after': '60' }
    ))
    const delay = spyDelay()

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-long-retry-after' }
    )).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 60_000 })

    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      retryable: true,
      willRetry: false,
      retryAfterMs: 60_000
    }))
  })

  it('向用户 Endpoint 传递公网策略和请求取消信号', async () => {
    const controller = new AbortController()
    safeHttpRequestMock.mockResolvedValue(jsonResponse(200, {
      id: 'completion-user-provider',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
    }))

    await new APIExecutor().execute(
      { ...route, source: 'user-provider', privateNetworkPolicy: 'public-only' },
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-user-provider', abortSignal: controller.signal }
    )

    expect(safeHttpRequestMock).toHaveBeenCalledWith(
      'https://example.com/v1/chat/completions',
      expect.objectContaining({
        privateNetworkPolicy: 'public-only',
        signal: controller.signal
      })
    )
  })

  it('客户端取消后不重试', async () => {
    safeHttpRequestMock.mockRejectedValue(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' }))
    const delay = spyDelay()

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-canceled', abortSignal: new AbortController().signal }
    )).rejects.toThrow('API request canceled')

    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })

  it('识别 safe-http 的 ETIMEDOUT 并按超时重试', async () => {
    safeHttpRequestMock.mockRejectedValue(Object.assign(new Error('HTTP 请求超时'), { code: 'ETIMEDOUT' }))
    spyDelay()
    // 显式收紧 transport 预算，使断言不随平台默认值漂移（默认值由 reliability-settings 测试钉死）
    const budget = createRetryBudget({ maxTransportRetries: 1 })

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-safe-http-timeout', retryBudget: budget }
    )).rejects.toMatchObject({ code: 'RETRY_BUDGET_EXHAUSTED', category: 'provider_timeout' })

    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
    expect(budget.exhaustedBy).toBe('transport-retries')
  })

  it('重试等待期间取消时不发起第二次请求', async () => {
    const controller = new AbortController()
    safeHttpRequestMock.mockResolvedValue(jsonResponse(503, { error: 'temporary unavailable' }))
    const execution = new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-cancel-backoff', abortSignal: controller.signal }
    )
    setTimeout(() => controller.abort(), 0)

    await expect(execution).rejects.toThrow('API request canceled')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
  })
})

describe('APIExecutor streaming (SSE)', () => {
  beforeEach(() => {
    jest.restoreAllMocks()
    safeHttpRequestMock.mockReset()
    streamRequestMock.mockReset()
    agentLogCreate.mockReset().mockResolvedValue({})
    attemptCreate.mockReset().mockResolvedValue({})
  })

  function sseResponse(status: number, body: string, headers: Record<string, string> = {}) {
    return async (url: string, options: SafeHttpStreamRequestOptions) => {
      const responseHeaders = { 'content-type': 'text/event-stream', ...headers }
      options.onHeaders?.(status, responseHeaders)
      options.onChunk?.(Buffer.from(body))
      return { status, headers: responseHeaders, url, totalBytes: Buffer.byteLength(body) }
    }
  }

  it('解析 SSE 增量透传并合成完整 ChatResponse（含 usage/finish_reason 遥测）', async () => {
    const sseBody = [
      'data: {"id":"c-stream","model":"test-model","choices":[{"index":0,"delta":{"content":"你"},"finish_reason":null}]}',
      '',
      'data: {"id":"c-stream","model":"test-model","choices":[{"index":0,"delta":{"content":"好"},"finish_reason":null}]}',
      '',
      'data: {"id":"c-stream","model":"test-model","choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}',
      '',
      'data: [DONE]',
      ''
    ].join('\n')
    streamRequestMock.mockImplementation(sseResponse(200, sseBody))

    const deltas: string[] = []
    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }], stream: true },
      { traceId: 'trace-stream', onStreamChunk: (delta) => deltas.push(delta) }
    )

    expect(deltas).toEqual(['你', '好'])
    expect(response.choices[0].message.content).toBe('你好')
    expect(response.choices[0].finish_reason).toBe('stop')
    expect(response.usage).toEqual({ prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 })
    expect(response.id).toBe('c-stream')
    expect(attemptCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
      success: true,
      finishReason: 'stop',
      promptTokens: 10,
      completionTokens: 4
    }))
    expect(streamRequestMock).toHaveBeenCalledWith(
      'https://example.com/v1/chat/completions',
      expect.objectContaining({
        body: expect.objectContaining({ stream: true, stream_options: { include_usage: true } })
      })
    )
  })

  it('内容增量已透传后传输失败不重试', async () => {
    streamRequestMock.mockImplementation(async (url: string, options: SafeHttpStreamRequestOptions) => {
      options.onHeaders?.(200, { 'content-type': 'text/event-stream' })
      options.onChunk?.(Buffer.from('data: {"choices":[{"index":0,"delta":{"content":"半截"}}]}\n\n'))
      throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
    })

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }], stream: true },
      { traceId: 'trace-stream-no-retry', onStreamChunk: () => {}, retryBudget: createRetryBudget() }
    )).rejects.toMatchObject({ code: 'NETWORK_TRANSIENT' })

    expect(streamRequestMock).toHaveBeenCalledTimes(1)
  })

  it('首个内容增量之前失败按重试预算重试', async () => {
    spyDelay()
    const budget = createRetryBudget()
    streamRequestMock
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 请求超时'), { code: 'ETIMEDOUT' }))
      .mockImplementationOnce(sseResponse(200, 'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'))

    const deltas: string[] = []
    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }], stream: true },
      { traceId: 'trace-stream-retry', onStreamChunk: (delta) => deltas.push(delta), retryBudget: budget }
    )

    expect(streamRequestMock).toHaveBeenCalledTimes(2)
    expect(deltas).toEqual(['ok'])
    expect(response.choices[0].message.content).toBe('ok')
  })

  it('非 2xx 状态码在无内容增量时可重试', async () => {
    spyDelay()
    const rateBody = JSON.stringify({ error: 'rate limit exceeded' })
    streamRequestMock
      .mockImplementationOnce(async (url: string, options: SafeHttpStreamRequestOptions) => {
        options.onHeaders?.(429, { 'content-type': 'application/json' })
        options.onChunk?.(Buffer.from(rateBody))
        return { status: 429, headers: { 'content-type': 'application/json' }, url, totalBytes: rateBody.length }
      })
      .mockImplementationOnce(sseResponse(200, 'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'))

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }], stream: true },
      { traceId: 'trace-stream-status-retry', onStreamChunk: () => {}, retryBudget: createRetryBudget() }
    )

    expect(streamRequestMock).toHaveBeenCalledTimes(2)
    expect(response.choices[0].message.content).toBe('ok')
  })

  it('provider 忽略 stream 参数返回 JSON 时回退缓冲解析', async () => {
    const jsonBody = JSON.stringify({
      id: 'c-buffered',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: '完整内容' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 }
    })
    streamRequestMock.mockImplementation(async (url: string, options: SafeHttpStreamRequestOptions) => {
      options.onHeaders?.(200, { 'content-type': 'application/json' })
      options.onChunk?.(Buffer.from(jsonBody))
      return { status: 200, headers: { 'content-type': 'application/json' }, url, totalBytes: jsonBody.length }
    })

    const deltas: string[] = []
    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }], stream: true },
      { traceId: 'trace-stream-json-fallback', onStreamChunk: (delta) => deltas.push(delta) }
    )

    expect(deltas).toEqual([])
    expect(response.choices[0].message.content).toBe('完整内容')
  })

  it('request.stream 但未提供 onStreamChunk 时仍以流式请求发出（JSON 类输出场景）', async () => {
    const sseBody = 'data: {"id":"c-json","model":"test-model","choices":[{"index":0,"delta":{"content":"{\\"reply\\":\\"hi\\",\\"ok\\":true}"},"finish_reason":null}]}\n\ndata: {"id":"c-json","model":"test-model","choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    streamRequestMock.mockImplementation(sseResponse(200, sseBody))

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }], stream: true },
      { traceId: 'trace-stream-no-callback' }
    )

    expect(streamRequestMock).toHaveBeenCalledWith(
      'https://example.com/v1/chat/completions',
      expect.objectContaining({
        body: expect.objectContaining({ stream: true, stream_options: { include_usage: true } })
      })
    )
    expect(response.choices[0].message.content).toBe('{"reply":"hi","ok":true}')
    expect(response.choices[0].finish_reason).toBe('stop')
  })

  it('provider 拒绝 stream_options 时去参数重试一次', async () => {
    const errorBody = JSON.stringify({ error: { message: 'unknown parameter: stream_options' } })
    const bodies: ChatRequest[] = []
    streamRequestMock.mockImplementation(async (url: string, options: SafeHttpStreamRequestOptions) => {
      bodies.push(options.body as ChatRequest)
      if (bodies.length === 1) {
        options.onHeaders?.(400, { 'content-type': 'application/json' })
        options.onChunk?.(Buffer.from(errorBody))
        return { status: 400, headers: { 'content-type': 'application/json' }, url, totalBytes: errorBody.length }
      }
      options.onHeaders?.(200, { 'content-type': 'text/event-stream' })
      options.onChunk?.(Buffer.from('data: {"choices":[{"index":0,"delta":{"content":"retried"}}]}\n\ndata: [DONE]\n\n'))
      return { status: 200, headers: { 'content-type': 'text/event-stream' }, url, totalBytes: 30 }
    })

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }], stream: true },
      { traceId: 'trace-stream-params-fallback', onStreamChunk: () => {} }
    )

    expect(streamRequestMock).toHaveBeenCalledTimes(2)
    expect(bodies[0].stream_options).toEqual({ include_usage: true })
    expect(bodies[1].stream_options).toBeUndefined()
    expect(bodies[1].stream).toBe(true)
    expect(response.choices[0].message.content).toBe('retried')
  })
})

describe('APIExecutor P1：重试耗尽与截断空输出', () => {
  const definitionMock = getModelDefinition as jest.Mock

  beforeEach(() => {
    jest.restoreAllMocks()
    safeHttpRequestMock.mockReset()
    streamRequestMock.mockReset()
    agentLogCreate.mockReset().mockResolvedValue({})
    attemptCreate.mockReset().mockResolvedValue({})
    definitionMock.mockReturnValue(undefined)
  })

  /* 2026-11-04 用户「去掉降级这个功能，不要」：主候选失败不再换模型重试。
     这一条是那次下线的验收点——同一条 429 上游只被调用一次，错误原样抛出。 */
  it('主候选 429 耗尽后直接失败，不再换模型重试（降级已下线）', async () => {
    definitionMock.mockImplementation((id: string) => (id === 'fallback-model' ? { id } : undefined))
    safeHttpRequestMock.mockResolvedValueOnce(jsonResponse(429, { error: 'rate limited' }))

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-no-fallback', retryBudget: createRetryBudget({ maxTransportRetries: 0, maxUpstreamAttempts: 2 }) }
    )).rejects.toMatchObject({ statusCode: 429 })
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)
    expect(safeHttpRequestMock.mock.calls[0][1].body.model).toBe('test-model')
    // 遥测里也不再写降级记账字段
    const meta = JSON.parse(agentLogCreate.mock.calls.at(-1)![0].data.metadata)
    expect(meta).not.toHaveProperty('fallbackFrom')
    expect(meta).not.toHaveProperty('fallbackTrail')
  })

  it('空内容 + finish_reason=length → 关闭思考重试（TRUNCATED_EMPTY_OUTPUT）', async () => {
    safeHttpRequestMock
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-truncated',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }]
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-ok',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-truncated' }
    )

    expect(response.choices[0].message.content).toBe('ok')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
    expect(safeHttpRequestMock.mock.calls[0][1].body.thinking).toBeUndefined()
    expect(safeHttpRequestMock.mock.calls[1][1].body.thinking).toEqual({ type: 'disabled' })
  })

  it('有内容但 finish_reason=length → 判 TRUNCATED_OUTPUT，重试时同样关闭思考', async () => {
    // 2026-12-09 之前这里当成功返回：下游拿到被 max_tokens 截断的半个 JSON，
    // 解析失败后再变成一个看不出原因的空回复（真课 a1772ad0 就是这样拖了 5 轮 x 200 秒）。
    safeHttpRequestMock
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-truncated-content',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"reply":"半句话' }, finish_reason: 'length' }]
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-ok',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"reply":"ok"}' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-truncated-content' }
    )

    expect(response.choices[0].message.content).toBe('{"reply":"ok"}')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
    expect(safeHttpRequestMock.mock.calls[1][1].body.thinking).toEqual({ type: 'disabled' })
  })

  it('LP-5：canDisableThinking:false 的模型空输出重试不发 disabled，改追加推理预算（LP-2 默认模式也先预留）', async () => {
    definitionMock.mockImplementation((id: string) => (id === 'muse-ember-1.1' ? {
      id,
      supportsThinking: true,
      canDisableThinking: false,
      reasoningReserveTokens: 8192,
      reasoningEfforts: ['low', 'medium', 'high'],
      maxOutputTokens: 131072
    } : undefined))
    safeHttpRequestMock
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-muse-empty',
        model: 'muse-ember-1.1',
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }]
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-muse-ok',
        model: 'muse-ember-1.1',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const museRoute: ResolvedRoute = { ...route, model: 'muse-ember-1.1' }
    const response = await new APIExecutor().execute(
      museRoute,
      { messages: [{ role: 'user', content: 'hello' }], max_tokens: 32 },
      { traceId: 'trace-muse-no-disable' }
    )

    expect(response.choices[0].message.content).toBe('ok')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
    const first = safeHttpRequestMock.mock.calls[0][1].body
    const second = safeHttpRequestMock.mock.calls[1][1].body
    // 首趟：default 模式也预留推理预算（32 + 8192），但不显式发 thinking
    expect(first.thinking).toBeUndefined()
    expect(first.max_tokens).toBe(32 + 8192)
    // 重试：不再发无效的 disabled，声明预算 +1 reserve → wire 32 + 2×8192
    expect(second.thinking).toBeUndefined()
    expect(second.max_tokens).toBe(32 + 8192 + 8192)
  })

  it('LP-5：路由显式 disabled + 关不掉思考的模型（agnes-2.5）：不发 disabled，仍预留并在重试追加预算', async () => {
    definitionMock.mockImplementation((id: string) => (id === 'agnes-2.5-flash' ? {
      id,
      supportsThinking: true,
      canDisableThinking: false,
      reasoningReserveTokens: 8192,
      reasoningEfforts: ['low', 'medium', 'high'],
      maxOutputTokens: 65536
    } : undefined))
    safeHttpRequestMock
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-agnes-empty',
        model: 'agnes-2.5-flash',
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }]
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-agnes-ok',
        model: 'agnes-2.5-flash',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const agnesRoute: ResolvedRoute = { ...route, model: 'agnes-2.5-flash', thinkingMode: 'disabled' }
    const response = await new APIExecutor().execute(
      agnesRoute,
      { messages: [{ role: 'user', content: 'hello' }], max_tokens: 32 },
      { traceId: 'trace-agnes-disabled' }
    )

    expect(response.choices[0].message.content).toBe('ok')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
    const first = safeHttpRequestMock.mock.calls[0][1].body
    const second = safeHttpRequestMock.mock.calls[1][1].body
    expect(first.thinking).toBeUndefined()
    expect(first.max_tokens).toBe(32 + 8192)
    expect(second.thinking).toBeUndefined()
    expect(second.max_tokens).toBe(32 + 8192 + 8192)
  })
})

describe('APIExecutor：截断判失败的语义（2026-12-09）', () => {
  beforeEach(() => {
    jest.restoreAllMocks()
    safeHttpRequestMock.mockReset()
    streamRequestMock.mockReset()
    agentLogCreate.mockReset().mockResolvedValue({})
    attemptCreate.mockReset().mockResolvedValue({})
  })

  function sseContentChunk(content: string): Buffer {
    return Buffer.from(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`)
  }

  it('parseChatResponseBody：length + 有内容 → TRUNCATED_OUTPUT；length + 空 → TRUNCATED_EMPTY_OUTPUT', () => {
    const executor = new APIExecutor() as unknown as { parseChatResponseBody: (responseText: string, requestUrl: string, contentType: string, statusCode: number) => unknown }
    expect(() => executor.parseChatResponseBody(
      JSON.stringify({ choices: [{ message: { content: '半句' }, finish_reason: 'length' }] }),
      'https://example.com/v1/chat/completions', 'application/json', 200
    )).toThrow(expect.objectContaining({ code: 'TRUNCATED_OUTPUT', retryable: true }))

    expect(() => executor.parseChatResponseBody(
      JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }] }),
      'https://example.com/v1/chat/completions', 'application/json', 200
    )).toThrow(expect.objectContaining({ code: 'TRUNCATED_EMPTY_OUTPUT' }))
  })

  it('流式 finish_reason=length 且内容非空 → TRUNCATED_OUTPUT（不再当成功返回）', async () => {
    streamRequestMock.mockImplementation(async (url: string, options: SafeHttpStreamRequestOptions) => {
      options.onHeaders?.(200, { 'content-type': 'text/event-stream' })
      options.onChunk?.(sseContentChunk('{"reply":"半句话'))
      options.onChunk?.(Buffer.from(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })}\n\ndata: [DONE]\n\n`
      ))
      return { status: 200, headers: { 'content-type': 'text/event-stream' }, url, totalBytes: 64 }
    })

    await expect(new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }], stream: true },
      { traceId: 'trace-stream-truncated', onStreamChunk: () => {} }
    )).rejects.toMatchObject({ code: 'TRUNCATED_OUTPUT', category: 'protocol', retryable: true })
  })

  it('超时重试时关闭思考（不在原地再撞一次同样的墙）', async () => {
    const timeoutError: Error & { code?: string } = new Error('API request timed out after 120ms (per-attempt cap 5000ms)')
    timeoutError.code = 'ETIMEDOUT'
    safeHttpRequestMock
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'completion-ok',
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      }))
    spyDelay()

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-timeout-thinking-off' }
    )

    expect(response.choices[0].message.content).toBe('ok')
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(2)
    expect(safeHttpRequestMock.mock.calls[0][1].body.thinking).toBeUndefined()
    expect(safeHttpRequestMock.mock.calls[1][1].body.thinking).toEqual({ type: 'disabled' })
  })
})

describe('APIExecutor P2：本地并发闸门', () => {
  const definitionMock = getModelDefinition as jest.Mock

  beforeEach(() => {
    jest.restoreAllMocks()
    safeHttpRequestMock.mockReset()
    streamRequestMock.mockReset()
    agentLogCreate.mockReset().mockResolvedValue({})
    attemptCreate.mockReset().mockResolvedValue({})
    definitionMock.mockReturnValue(undefined)
    resetModelConcurrency()
  })

  it('配置上限后，超出的并发请求不发往上游（与 429 同构 → 走失败/降级链路）', async () => {
    // 通过 models.config 的能力注册表声明 test-model 的并发上限 = 1
    definitionMock.mockImplementation((id: string) => (id === 'test-model' ? { id, maxParallelRequests: 1 } : undefined))
    let releaseHttp: (value: SafeHttpResponse<string>) => void = () => {}
    safeHttpRequestMock.mockImplementation(() => new Promise<SafeHttpResponse<string>>((resolve) => { releaseHttp = resolve }))

    const first = new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-conc-1', retryBudget: createRetryBudget({ maxTransportRetries: 0, maxUpstreamAttempts: 1 }) }
    )
    await Promise.resolve()

    const second = new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-conc-2', retryBudget: createRetryBudget({ maxTransportRetries: 0, maxUpstreamAttempts: 1 }) }
    )
    await expect(second).rejects.toBeDefined()
    expect(safeHttpRequestMock).toHaveBeenCalledTimes(1)

    releaseHttp(jsonResponse(200, {
      id: 'completion-conc',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
    }))
    const response = await first
    expect(response.choices[0].message.content).toBe('ok')
    // 释放后槽位归还（部署键 = provider|endpoint|model）
    expect(getInFlight('test-provider|https://example.com|test-model')).toBe(0)
  })
})

describe('APIExecutor onWireRequest（最终请求体测试缝）', () => {
  const providerSupportsMock = providerSupportsSystemRole as jest.Mock

  beforeEach(() => {
    jest.restoreAllMocks()
    safeHttpRequestMock.mockReset()
    agentLogCreate.mockReset().mockResolvedValue({})
    attemptCreate.mockReset().mockResolvedValue({})
    spyDelay()
    safeHttpRequestMock.mockResolvedValue(jsonResponse(200, {
      id: 'completion-wire',
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 }
    }))
  })

  afterEach(() => {
    providerSupportsMock.mockReturnValue(true)
  })

  it('折叠通道：钩子拿到的是折叠后请求体（无 system 角色）', async () => {
    providerSupportsMock.mockReturnValue(false)
    let captured: ChatRequest | null = null
    await new APIExecutor().execute(
      route,
      {
        messages: [
          { role: 'system', content: 'SYS-RULES' },
          { role: 'user', content: 'U1' },
        ],
        top_p: 0.9,
      },
      { traceId: 'trace-wire-fold', onWireRequest: (body) => { captured = body } }
    )
    expect(captured).not.toBeNull()
    expect(captured!.messages).toEqual([{ role: 'user', content: 'SYS-RULES\n\n---\nU1' }])
    // 参数同样以最终生效值出现在请求体里
    expect(captured!.top_p).toBe(0.9)
    expect(captured!.model).toBe('test-model')
  })

  it('标准通道：钩子拿到保留 system 的原始消息数组', async () => {
    providerSupportsMock.mockReturnValue(true)
    let captured: ChatRequest | null = null
    await new APIExecutor().execute(
      route,
      {
        messages: [
          { role: 'system', content: 'SYS-RULES' },
          { role: 'user', content: 'U1' },
        ],
      },
      { traceId: 'trace-wire-native', onWireRequest: (body) => { captured = body } }
    )
    expect(captured!.messages).toEqual([
      { role: 'system', content: 'SYS-RULES' },
      { role: 'user', content: 'U1' },
    ])
  })
})

/**
 * #缓存口径（2026-11-08）：上游 DeepSeek 新版只回 prompt_tokens_details.cached_tokens，
 * 不回 uncached_tokens —— 实测 2305/3675 行 promptCacheMissTokens 为 NULL。
 * 量测脚本用 hit/(hit+miss) 时 NULL 被当 0，命中率虚报成 100%。
 * 护栏锁：上游缺 miss 时必须由 prompt_tokens - cached 推导，且上游真给了 miss 时不得覆盖。
 */
describe('前缀缓存 miss 推导（#缓存口径）', () => {
  const baseResponse = (usage: Record<string, unknown>) => jsonResponse(200, {
    id: 'completion-cache',
    model: 'test-model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1000, completion_tokens: 8, total_tokens: 1008, ...usage },
  })

  beforeEach(() => {
    jest.restoreAllMocks()
    safeHttpRequestMock.mockReset()
    agentLogCreate.mockReset().mockResolvedValue({})
    attemptCreate.mockReset().mockResolvedValue({})
  })

  const lastAttemptData = () => attemptCreate.mock.calls.at(-1)?.[0].data as Record<string, unknown>;

  async function run(usage: Record<string, unknown>) {
    safeHttpRequestMock.mockResolvedValue(baseResponse(usage));
    await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hello' }] },
      { traceId: 'trace-cache-miss' }
    );
    return lastAttemptData();
  }

  it('上游只回 cached_tokens 时，miss = prompt_tokens - hit（不再留 NULL）', async () => {
    const data = await run({ prompt_tokens_details: { cached_tokens: 640 } });
    expect(data.promptCacheHitTokens).toBe(640);
    expect(data.promptCacheMissTokens).toBe(360);
  });

  it('上游确实给了 uncached_tokens 时优先用上游值，不重复推导', async () => {
    const data = await run({ prompt_tokens_details: { cached_tokens: 640, uncached_tokens: 300 } });
    expect(data.promptCacheMissTokens).toBe(300);
  });

  it('旧版 prompt_cache_miss_tokens 形态同样优先', async () => {
    const data = await run({ prompt_cache_hit_tokens: 512, prompt_cache_miss_tokens: 488 });
    expect(data.promptCacheHitTokens).toBe(512);
    expect(data.promptCacheMissTokens).toBe(488);
  });

  it('完全没有缓存字段时不臆造 miss（保持 null）', async () => {
    const data = await run({});
    expect(data.promptCacheHitTokens).toBeNull();
    expect(data.promptCacheMissTokens).toBeNull();
  });

  it('hit 大于 prompt_tokens 的异常值不产生负数 miss', async () => {
    const data = await run({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 200 } });
    expect(data.promptCacheMissTokens).toBeNull();
  });
});

describe('resolveConcurrencyKey & SSE trailing flush', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    safeHttpRequestMock.mockReset();
    streamRequestMock.mockReset();
    agentLogCreate.mockReset().mockResolvedValue({});
    attemptCreate.mockReset().mockResolvedValue({});
  });

  it('skill:* 覆盖 route.providerId 时仍按模型归属 canonical provider 合并并发键', () => {
    (resolveModelRef as jest.Mock).mockReturnValue({ providerId: 'platform' });
    const k1 = resolveConcurrencyKey({ providerId: 'skill:teaching-turn', endpoint: 'https://api.example/v1', model: 'deepseek-v4.1-flash' });
    const k2 = resolveConcurrencyKey({ providerId: 'skill:path-planning', endpoint: 'https://api.example/v1', model: 'deepseek-v4.1-flash' });
    expect(k1).toBe('platform|https://api.example/v1|deepseek-v4.1-flash');
    expect(k2).toBe(k1);
  });

  it('SSE 流末尾缺少空行时仍通过 parser.finish() 刷出最后的 usage 帧', async () => {
    streamRequestMock.mockImplementation(async (_url: string, opts: SafeHttpStreamRequestOptions) => {
      opts.onHeaders(200, { 'content-type': 'text/event-stream' });
      opts.onChunk(Buffer.from('data: {"id":"s1","model":"test-model","choices":[{"delta":{"content":"hello"}}]}\n\n'));
      // 最后一帧没有尾部空行
      opts.onChunk(Buffer.from('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}'));
    });

    const response = await new APIExecutor().execute(
      route,
      { messages: [{ role: 'user', content: 'hi' }], stream: true },
      { traceId: 'trace-sse-finish' }
    );
    expect(response.choices[0].message.content).toBe('hello');
    expect(response.usage?.total_tokens).toBe(12);
  });
});
