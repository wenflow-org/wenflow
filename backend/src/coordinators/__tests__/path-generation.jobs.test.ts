/**
 * 路径生成 handler 的重试/终态语义（Phase 2.4）。
 *
 * 迁移前这些分支藏在调用方传入的 `onError` 闭包里：瞬态失败在 `runGoalAsync` 内
 * 延迟重试一次，其余失败立即 `markActiveGenerationFailed`。迁移后必须由 handler
 * 依据「是否最后一次 / 是否瞬态」复现同一语义，否则会出现「非瞬态错误空转重试」
 * 或「终态失败把路径永远留在 generating」。
 */
const mockExecute = jest.fn()
const mockMarkFailed = jest.fn()
const mockResetFence = jest.fn()
const mockHandlers = new Map<
  string,
  (payload: QueuedPathGenerationPayload, job: BackgroundJobContext) => Promise<void>
>()

jest.mock('../../services/jobs/background-job.service', () => ({
  __esModule: true,
  NonRetryableBackgroundJobError: class NonRetryableBackgroundJobError extends Error {
    readonly failure: unknown
    constructor(failure: unknown) {
      super(failure instanceof Error ? failure.message : String(failure))
      this.failure = failure
    }
  },
}))
jest.mock('../../services/jobs/background-job.worker', () => ({
  __esModule: true,
  registerBackgroundJobHandler: (
    jobType: string,
    handler: (payload: QueuedPathGenerationPayload, job: BackgroundJobContext) => Promise<void>
  ) => {
    mockHandlers.set(jobType, handler)
  },
}))
jest.mock('../../services/jobs/background-job.context', () => ({
  __esModule: true,
  runWithBackgroundJobContext: (_context: unknown, fn: () => Promise<void>) => fn(),
}))
jest.mock('../../services/learning/generation/run-lifecycle', () => ({
  __esModule: true,
  resetGenerationRunFenceForRetry: (...args: unknown[]) => mockResetFence(...args),
}))
jest.mock('../../services/learning/generation/path-generation.core', () => ({
  __esModule: true,
  markActiveGenerationFailed: (...args: unknown[]) => mockMarkFailed(...args),
}))
jest.mock('../path.coordinator', () => ({
  __esModule: true,
  pathCoordinator: { executeQueuedPathGeneration: (...args: unknown[]) => mockExecute(...args) },
  isProviderTransientPathError: (error: unknown) => /410|ECONN|5\d\d/.test(String((error as Error)?.message)),
}))
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

import {
  PATH_ASYNC_GENERATION_JOB_TYPE,
  PATH_GOAL_GENERATION_JOB_TYPE,
  type QueuedPathGenerationPayload,
} from '../path-generation.queue'
import { NonRetryableBackgroundJobError } from '../../services/jobs/background-job.service'
import type { BackgroundJobContext } from '../../services/jobs/background-job.worker'
import { registerPathGenerationBackgroundJobHandlers } from '../path-generation.jobs'

const failureAction = { type: 'markActiveGenerationFailed' as const, pathId: 'path-1', runId: 'run-1' }

function payload(overrides: Partial<QueuedPathGenerationPayload> = {}): QueuedPathGenerationPayload {
  return {
    kind: 'goal',
    request: { userId: 'user-1', description: '学习 TypeScript' } as QueuedPathGenerationPayload['request'],
    generationRunId: 'run-1',
    retryTransientOnly: true,
    failureAction,
    ...overrides,
  }
}

function handler() {
  registerPathGenerationBackgroundJobHandlers()
  const registered = mockHandlers.get(PATH_GOAL_GENERATION_JOB_TYPE)
  if (!registered) throw new Error('handler 未注册')
  return registered
}

function job(attempts: number, maxAttempts = 2) {
  return {
    jobId: 'job-1',
    jobType: PATH_GOAL_GENERATION_JOB_TYPE,
    attempts,
    maxAttempts,
    workerId: 'worker-1',
  }
}

describe('路径生成 handler', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockExecute.mockResolvedValue(undefined)
    mockMarkFailed.mockResolvedValue(undefined)
    mockResetFence.mockResolvedValue(undefined)
  })

  it('两种 jobType 都注册到同一个 handler', () => {
    registerPathGenerationBackgroundJobHandlers()
    expect(mockHandlers.get(PATH_GOAL_GENERATION_JOB_TYPE)).toBe(handler())
    expect(mockHandlers.get(PATH_ASYNC_GENERATION_JOB_TYPE)).toBe(handler())
  })

  it('成功：执行生成，不触碰围栏与失败收敛', async () => {
    await handler()(payload(), job(1))

    expect(mockExecute).toHaveBeenCalledTimes(1)
    expect(mockResetFence).not.toHaveBeenCalled()
    expect(mockMarkFailed).not.toHaveBeenCalled()
  })

  it('goal 瞬态失败且还有重试次数 → 抛原错误让 worker 退避重试，不提前落终态', async () => {
    mockExecute.mockRejectedValue(new Error('upstream status 410'))

    await expect(handler()(payload(), job(1, 2))).rejects.toThrow('upstream status 410')
    expect(mockMarkFailed).not.toHaveBeenCalled()
    expect(mockResetFence).not.toHaveBeenCalled()
  })

  it('goal 重试时先复位围栏，避免被上次写下的 failed 终态拦死', async () => {
    mockExecute.mockResolvedValue(undefined)

    await handler()(payload(), job(2, 2))

    expect(mockResetFence).toHaveBeenCalledWith('path-1', 'run-1')
    expect(mockExecute).toHaveBeenCalledTimes(1)
  })

  it('goal 瞬态失败但已是最后一次 → 收敛终态并标记不可重试', async () => {
    mockExecute.mockRejectedValue(new Error('upstream status 410'))

    await expect(handler()(payload(), job(2, 2))).rejects.toBeInstanceOf(NonRetryableBackgroundJobError)
    expect(mockMarkFailed).toHaveBeenCalledWith('path-1', expect.any(Error), 'run-1')
  })

  it('非瞬态失败首次即终态（对齐迁移前 onError 立即落 failed）', async () => {
    mockExecute.mockRejectedValue(new Error('GOAL_TRIAGE_REQUIRED'))

    await expect(handler()(payload(), job(1, 2))).rejects.toBeInstanceOf(NonRetryableBackgroundJobError)
    expect(mockMarkFailed).toHaveBeenCalledWith('path-1', expect.any(Error), 'run-1')
  })

  it('async/rebuild 不做瞬态重试：首次失败即收敛终态', async () => {
    mockExecute.mockRejectedValue(new Error('upstream status 410'))

    await expect(
      handler()(payload({ kind: 'async', retryTransientOnly: false }), job(1, 1))
    ).rejects.toBeInstanceOf(NonRetryableBackgroundJobError)
    expect(mockMarkFailed).toHaveBeenCalledWith('path-1', expect.any(Error), 'run-1')
  })

  it('无 failureAction 时仍把不可重试错误落库，但不猜路径状态', async () => {
    mockExecute.mockRejectedValue(new Error('boom'))

    await expect(
      handler()(payload({ failureAction: null }), job(1, 1))
    ).rejects.toBeInstanceOf(NonRetryableBackgroundJobError)
    expect(mockMarkFailed).not.toHaveBeenCalled()
  })

  it('收敛终态本身失败不覆盖原始失败（仍抛不可重试错误）', async () => {
    mockExecute.mockRejectedValue(new Error('boom'))
    mockMarkFailed.mockRejectedValue(new Error('db write failed'))

    await expect(handler()(payload(), job(1, 1))).rejects.toBeInstanceOf(NonRetryableBackgroundJobError)
  })
})
