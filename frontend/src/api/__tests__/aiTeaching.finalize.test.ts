import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { post, get } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }))

vi.mock('../../utils/api', () => ({
  default: { post, get },
  AI_REQUEST_TIMEOUT: 1000,
}))

import { aiTeachingAPI } from '../aiTeaching'

/**
 * 回归：finalizeSessionReliably 的「新 revision 重试」此前复用同一 Idempotency-Key，
 * 后端按 (sessionId, key) 校验请求体，revision 变化被判为 key 复用，
 * 抛 FINALIZATION_IDEMPOTENCY_KEY_REUSED(409)，用户看到「收束未完成」。
 */
describe('aiTeachingAPI.finalizeSessionReliably 幂等键', () => {
  beforeEach(() => {
    post.mockReset()
    get.mockReset()
  })

  it('complete_task 未完成时以新 revision 重试，且换用新的 Idempotency-Key', async () => {
    post
      .mockResolvedValueOnce({
        data: {
          status: 'ok',
          revision: 5,
          session: { status: 'in_progress' },
          finalization: { taskCompletion: 'not_started' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          status: 'ok',
          revision: 6,
          session: { status: 'completed' },
          finalization: { taskCompletion: 'completed' },
        },
      })

    const result = await aiTeachingAPI.finalizeSessionReliably('sess-1', {
      action: 'complete_task',
      revision: 4,
    })

    expect(post).toHaveBeenCalledTimes(2)
    const firstKey = post.mock.calls[0][2].headers['Idempotency-Key']
    const secondKey = post.mock.calls[1][2].headers['Idempotency-Key']
    expect(firstKey).toBeTruthy()
    expect(secondKey).toBeTruthy()
    expect(secondKey).not.toBe(firstKey)

    // 首次用原始 revision；重试用后端返回的新 revision
    expect(post.mock.calls[0][1].revision).toBe(4)
    expect(post.mock.calls[1][1].revision).toBe(5)
    expect(result.finalization?.taskCompletion).toBe('completed')
  })

  it('首次即完成时不重试（仅一次请求）', async () => {
    post.mockResolvedValueOnce({
      data: {
        status: 'ok',
        revision: 5,
        session: { status: 'completed' },
        finalization: { taskCompletion: 'completed' },
      },
    })

    await aiTeachingAPI.finalizeSessionReliably('sess-2', {
      action: 'complete_task',
      revision: 4,
    })

    expect(post).toHaveBeenCalledTimes(1)
  })

  it('首次抛错（409）时仍会用服务端 revision 换新 key 补偿重试（P1：补偿分支此前不可达）', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('Idempotency-Key 已用于不同的课堂结束请求'), {
      response: { status: 409 },
    }))
    get.mockResolvedValueOnce({
      data: {
        status: 'completed',
        revision: 5,
        session: { status: 'completed' },
        finalization: { sessionClosure: 'completed', taskCompletion: 'not_started' },
      },
    })
    post.mockResolvedValueOnce({
      data: {
        status: 'completed',
        revision: 6,
        session: { status: 'completed' },
        finalization: { taskCompletion: 'completed' },
      },
    })

    const result = await aiTeachingAPI.finalizeSessionReliably('sess-3', {
      action: 'complete_task',
      revision: 4,
    })

    expect(get).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledTimes(2)
    const firstKey = post.mock.calls[0][2].headers['Idempotency-Key']
    const secondKey = post.mock.calls[1][2].headers['Idempotency-Key']
    expect(secondKey).toBeTruthy()
    expect(secondKey).not.toBe(firstKey)
    // 补偿用服务端返回的 revision，而不是原始 revision
    expect(post.mock.calls[1][1].revision).toBe(5)
    expect(result.finalization?.taskCompletion).toBe('completed')
  })

  // #115（2026-10-20）：收束门禁 409「老师刚提了一个问题」曾被吞成
  // 「课堂结束处理尚未完成」——getFinalization 对进行中会话返回 not_started 且
  // finalization 为 null，补偿分支不可达、原文丢失，用户在死胡同里反复重试。
  it('收束门禁 409（如老师末问未回应）原样抛出，不再吞成「课堂结束处理尚未完成」', async () => {
    post.mockRejectedValueOnce({
      message: '老师刚提了一个问题，先回答再结束课堂',
      status: 409,
      response: { status: 409, data: { error: { code: 'FINALIZATION_OPEN_QUESTION', message: '老师刚提了一个问题，先回答再结束课堂' } } },
    })

    await expect(aiTeachingAPI.finalizeSessionReliably('sess-4', {
      action: 'complete_task',
      revision: 4,
    })).rejects.toMatchObject({
      message: '老师刚提了一个问题，先回答再结束课堂',
      status: 409,
    })
    // 明确拒绝不做状态补偿：不查、不重发
    expect(get).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('非门禁类失败（如超时无 response）仍走状态补偿（保留既有自愈）', async () => {
    // 超时：拦截器归一化后没有 response 字段
    post.mockRejectedValueOnce({ message: '请求超时，请稍后重试' })
    get.mockResolvedValueOnce({
      data: {
        status: 'completed',
        revision: 5,
        session: { status: 'completed' },
        finalization: { taskCompletion: 'not_started' },
      },
    })
    post.mockResolvedValueOnce({
      data: {
        status: 'completed',
        revision: 6,
        session: { status: 'completed' },
        finalization: { taskCompletion: 'completed' },
      },
    })

    const result = await aiTeachingAPI.finalizeSessionReliably('sess-5', {
      action: 'complete_task',
      revision: 4,
    })
    expect(get).toHaveBeenCalledTimes(1)
    expect(result.finalization?.taskCompletion).toBe('completed')
  })

  // #115：结算轮询此前封在 API 内部，页面只拿到一个数十秒静默的 Promise。
  it('onProgress 按轮询节奏回传处理中→完成，供页面展示阶段进度', async () => {
    post.mockResolvedValueOnce({
      data: { status: 'processing', pollAfterMs: 1, revision: 5 },
    })
    get.mockResolvedValueOnce({
      data: {
        status: 'processing',
        pollAfterMs: 1,
        revision: 5,
        session: { status: 'completed' },
        finalization: { taskCompletion: 'processing' },
      },
    })
    get.mockResolvedValueOnce({
      data: {
        status: 'completed',
        revision: 5,
        session: { status: 'completed' },
        finalization: { taskCompletion: 'completed' },
      },
    })

    const seen: string[] = []
    const result = await aiTeachingAPI.finalizeSessionReliably('sess-6', {
      action: 'complete_task',
      revision: 4,
    }, (state) => {
      seen.push(String(state.finalization?.taskCompletion || state.status))
    })

    expect(result.finalization?.taskCompletion).toBe('completed')
    expect(seen).toEqual(['processing', 'processing', 'completed'])
  })

  it('onProgress 抛错不影响结算结果', async () => {
    post.mockResolvedValueOnce({
      data: {
        status: 'completed',
        revision: 5,
        session: { status: 'completed' },
        finalization: { taskCompletion: 'completed' },
      },
    })

    const result = await aiTeachingAPI.finalizeSessionReliably('sess-7', {
      action: 'complete_task',
      revision: 4,
    }, () => { throw new Error('progress boom') })

    expect(result.finalization?.taskCompletion).toBe('completed')
  })
})

/**
 * 2026-12-20 r2 P0：结算弹窗「后端早已 completed、前端还停在正在完成课堂结算」。
 * 旧实现先 await 整条 POST（axios 300s 超时），期间零 GET 对账；GET 瞬时失败直接抛；
 * 轮询只看顶层 status（auto-end 后 session.completed 先于 taskCompletion 就绪）。
 */
describe('finalizeSessionReliably：POST 在途并行 GET 监视器与 step 级终态', () => {
  beforeEach(() => {
    post.mockReset()
    get.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  const completedTask = (revision = 5) => ({
    data: {
      status: 'completed',
      revision,
      session: { status: 'completed' },
      finalization: { sessionClosure: 'completed', taskCompletion: 'completed' },
    },
  })

  it('POST 永不 resolve + GET 已 completed → 不等 POST 超时，轮询到 completed 即收尾', async () => {
    vi.useFakeTimers()
    post.mockReturnValue(new Promise(() => {}))
    get.mockResolvedValue(completedTask())

    const pending = aiTeachingAPI.finalizeSessionReliably('sess-hang', { action: 'complete_task', revision: 4 })
    await vi.advanceTimersByTimeAsync(2_000)
    const result = await pending

    expect(result.finalization?.taskCompletion).toBe('completed')
    expect(get).toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('GET 先 processing 后 completed → 按 action step 判终态，完成即退出', async () => {
    vi.useFakeTimers()
    post.mockResolvedValueOnce({ data: { status: 'processing', pollAfterMs: 10, revision: 5 } })
    get.mockResolvedValueOnce({
      data: { status: 'processing', pollAfterMs: 10, revision: 5, session: { status: 'completed' }, finalization: { taskCompletion: 'processing' } },
    })
    get.mockResolvedValueOnce(completedTask(5))

    const pending = aiTeachingAPI.finalizeSessionReliably('sess-poll', { action: 'complete_task', revision: 4 })
    await vi.advanceTimersByTimeAsync(50)
    const result = await pending

    expect(result.finalization?.taskCompletion).toBe('completed')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('GET 瞬时抛错后成功 → 退避重试，不立刻报『结算未完成』', async () => {
    vi.useFakeTimers()
    post.mockReturnValue(new Promise(() => {}))
    get.mockRejectedValueOnce(new Error('network reset'))
    get.mockResolvedValue(completedTask())

    const pending = aiTeachingAPI.finalizeSessionReliably('sess-flaky', { action: 'complete_task', revision: 4 })
    await vi.advanceTimersByTimeAsync(10_000)
    const result = await pending

    expect(result.finalization?.taskCompletion).toBe('completed')
    expect(get.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('POST 返回 session.completed 但 taskCompletion=not_started → 不提前退出，按新 revision+新 key 补偿 claim', async () => {
    post.mockResolvedValueOnce({
      data: { status: 'completed', revision: 5, session: { status: 'completed' }, finalization: { sessionClosure: 'completed', taskCompletion: 'not_started' } },
    })
    post.mockResolvedValueOnce(completedTask(6))

    const result = await aiTeachingAPI.finalizeSessionReliably('sess-gap', { action: 'complete_task', revision: 4 })

    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][1].revision, '补偿用服务端最新 revision').toBe(5)
    expect(post.mock.calls[1][2].headers['Idempotency-Key']).not.toBe(post.mock.calls[0][2].headers['Idempotency-Key'])
    expect(result.finalization?.taskCompletion).toBe('completed')
  })

  it('POST 在途 + GET 读到 auto-end 窗口（session completed / taskCompletion not_started→processing）→ 继续轮询而非提前抛', async () => {
    vi.useFakeTimers()
    post.mockReturnValue(new Promise(() => {}))
    get.mockResolvedValueOnce({
      data: { status: 'completed', revision: 5, session: { status: 'completed' }, finalization: { sessionClosure: 'completed', taskCompletion: 'not_started' } },
    })
    get.mockResolvedValueOnce({
      data: { status: 'processing', pollAfterMs: 10, revision: 5, session: { status: 'completed' }, finalization: { sessionClosure: 'completed', taskCompletion: 'processing' } },
    })
    get.mockResolvedValueOnce(completedTask(5))

    const pending = aiTeachingAPI.finalizeSessionReliably('sess-gap-live', { action: 'complete_task', revision: 4 })
    await vi.advanceTimersByTimeAsync(10_000)
    const result = await pending

    expect(result.finalization?.taskCompletion).toBe('completed')
    expect(get.mock.calls.length).toBe(3)
    expect(post, 'POST 仍在途时不做补偿重发').toHaveBeenCalledTimes(1)
  })
})
