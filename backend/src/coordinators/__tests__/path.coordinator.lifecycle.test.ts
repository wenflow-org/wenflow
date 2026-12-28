const mockGenerateLearningPath = jest.fn()
const mockMarkActiveGenerationFailed = jest.fn()
const mockEnqueueBackgroundJob = jest.fn()
const mockResolveExistingPathEvidence = jest.fn()

jest.mock('../../services/learning/learning.service', () => ({
  __esModule: true,
  default: {
    generateLearningPath: mockGenerateLearningPath,
    markActiveGenerationFailed: mockMarkActiveGenerationFailed,
  }
}))
jest.mock('../../services/jobs/background-job.service', () => ({
  __esModule: true,
  NonRetryableBackgroundJobError: class NonRetryableBackgroundJobError extends Error {},
  enqueueBackgroundJob: (...args: unknown[]) => mockEnqueueBackgroundJob(...args),
}))
jest.mock('../../services/jobs/background-job.context', () => ({
  __esModule: true,
  captureBackgroundJobContext: () => ({ userId: 'user-1' }),
}))
jest.mock('../../services/agents/agent-config.service', () => ({
  getPathAgentInputConfig: jest.fn()
}))
// #227：既有路径的凭证解析要读 DB（路径行 + 关联目标会话），本文件只测后台任务生命周期，
// 故把解析器桩掉——闸门本身（assertPathGenerationAllowed / 判定口径）保持真实。
jest.mock('../../services/learning/goal-triage-evidence', () => ({
  __esModule: true,
  resolveGoalTriageEvidenceForPathId: (...args: unknown[]) => mockResolveExistingPathEvidence(...args)
}))
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() }
}))

import { pathCoordinator } from '../path.coordinator'
import type { QueuedPathGenerationPayload } from '../path-generation.queue'

// #217：generate 是生成路径的唯一动作入口，要求带 goal 层判定凭证。
// 本文件只测后台任务生命周期，给一份可判定的凭证即可（不改变任何断言）。
const GOAL_TRIAGE_EVIDENCE = {
  goalTriage: { understanding: { primary_block_type: 'capability', recurrence: 'recurring' } }
}

/** 取最近一次入队的 payload；`executeQueuedPathGeneration` 就是 handler 的真实执行体。 */
function lastPayload(): QueuedPathGenerationPayload {
  const calls = mockEnqueueBackgroundJob.mock.calls
  return (calls[calls.length - 1][0] as { payload: QueuedPathGenerationPayload }).payload
}

describe('PathCoordinator background lifecycle', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockEnqueueBackgroundJob.mockResolvedValue({ id: 'job-1' })
    mockResolveExistingPathEvidence.mockResolvedValue(null)
  })

  it('runAsync 只入队（不立即生成），payload 可序列化且不带函数', async () => {
    mockGenerateLearningPath.mockResolvedValue({ id: 'path-1' })
    pathCoordinator.runAsync({ userId: 'user-1', description: '学习 TypeScript', ...GOAL_TRIAGE_EVIDENCE })

    expect(mockEnqueueBackgroundJob).toHaveBeenCalledTimes(1)
    const enqueued = mockEnqueueBackgroundJob.mock.calls[0][0]
    expect(enqueued.jobType).toBe('learning.path.async-generation')
    expect(enqueued.maxAttempts).toBe(1)
    expect(enqueued.dedupeKey).toBeNull()
    expect(mockGenerateLearningPath).not.toHaveBeenCalled()

    const payload = enqueued.payload
    expect(payload).toMatchObject({
      kind: 'async',
      retryTransientOnly: false,
      failureAction: null,
    })
    // 关键：闭包 hooks 已消失，payload 必须 JSON 可序列化（可落库、可跨进程重放）。
    expect(() => JSON.stringify(payload)).not.toThrow()

    await pathCoordinator.executeQueuedPathGeneration(payload)
    expect(mockGenerateLearningPath).toHaveBeenCalledTimes(1)
  })

  it('generation 失败时把原始错误透出，由 handler 决定终态收敛', async () => {
    mockGenerateLearningPath.mockRejectedValue(new Error('generation failed'))
    pathCoordinator.runAsync({ userId: 'user-1', description: '学习 TypeScript', ...GOAL_TRIAGE_EVIDENCE })

    await expect(
      pathCoordinator.executeQueuedPathGeneration(lastPayload())
    ).rejects.toThrow('generation failed')
    // 该收敛动作在 handler 的 catch 里执行，coordinator 不吞错也不提前标记。
    expect(mockMarkActiveGenerationFailed).not.toHaveBeenCalled()
  })

  it('入队失败保持 fail-open，并按 failureAction 收敛占位状态（对齐旧 onError）', async () => {
    mockEnqueueBackgroundJob.mockRejectedValue(new Error('db locked'))
    const failureAction = {
      type: 'markActiveGenerationFailed' as const,
      pathId: 'path-1',
      runId: 'run-1',
    }
    pathCoordinator.runAsync(
      { userId: 'user-1', description: '学习 TypeScript', existingPathId: 'path-1', generationRunId: 'run-1', ...GOAL_TRIAGE_EVIDENCE },
      { failureAction }
    )

    await new Promise((resolve) => setImmediate(resolve))
    expect(mockGenerateLearningPath).not.toHaveBeenCalled()
    expect(mockMarkActiveGenerationFailed).toHaveBeenCalledWith('path-1', expect.any(Error), 'run-1')
  })

  it('runGoalAsync 只对瞬态错误重试一次，且把 failureAction 落进 payload', () => {
    const failureAction = {
      type: 'markActiveGenerationFailed' as const,
      pathId: 'path-1',
      runId: 'run-1',
    }
    pathCoordinator.runGoalAsync(
      { userId: 'user-1', rawGoal: '学习 TypeScript', existingPathId: 'path-1', generationRunId: 'run-1', ...GOAL_TRIAGE_EVIDENCE },
      { failureAction }
    )

    const enqueued = mockEnqueueBackgroundJob.mock.calls[0][0]
    expect(enqueued.jobType).toBe('learning.path.goal-generation')
    expect(enqueued.maxAttempts).toBe(2)
    expect(enqueued.dedupeKey).toBe('learning.path.goal-generation:run-1')
    expect(enqueued.payload).toMatchObject({
      kind: 'goal',
      retryTransientOnly: true,
      failureAction,
    })
  })

  it('runRebuildFromGoalAsync 把 replan 拆成独立可序列化字段', () => {
    const replan = { mode: 'overwrite' as const, forceReplace: true, reason: '重来' }
    pathCoordinator.runRebuildFromGoalAsync({
      userId: 'user-1',
      rawGoal: '学习 TypeScript',
      existingPathId: 'path-1',
      generationRunId: 'run-1',
      replan,
      ...GOAL_TRIAGE_EVIDENCE,
    })

    const payload = lastPayload()
    expect(payload.kind).toBe('rebuild')
    expect(payload.replan).toEqual(replan)
    expect(payload.request).not.toHaveProperty('replan')
  })

  // #227 语义订正：此前这一条断言「带 existingPathId 就不需要判定凭证」——那正是
  // 「空壳路径（POST /paths 任意文本）+ rebuild-all」绕过闸门的根据。豁免前提改为
  // 「这条路径自身携带服务端产出的 goal 判定」，因此旧断言按新契约拆成两条：
  // 路径自身有判定产物 → 照常生成；一条都没有 → 闸门拦下、不进入 generation。
  it('既有路径自身携带判定产物（如模板 visibleSummary）→ 照常进入 generation', async () => {
    mockGenerateLearningPath.mockResolvedValue({ id: 'path-1' })
    mockResolveExistingPathEvidence.mockResolvedValue({
      visibleSummary: { platformJudgment: 'judgeable_output', skillNature: 'tool_operation' }
    })
    pathCoordinator.runAsync({ userId: 'user-1', description: '学习 TypeScript', existingPathId: 'path-1' })

    await pathCoordinator.executeQueuedPathGeneration(lastPayload())
    expect(mockResolveExistingPathEvidence).toHaveBeenCalledWith(expect.objectContaining({
      pathId: 'path-1',
      userId: 'user-1'
    }))
    expect(mockGenerateLearningPath).toHaveBeenCalledTimes(1)
  })

  it('既有路径没有任何判定产物（空壳路径）→ 闸门拦下，不进入 generation', async () => {
    mockGenerateLearningPath.mockResolvedValue({ id: 'path-1' })
    mockResolveExistingPathEvidence.mockResolvedValue(null)
    pathCoordinator.runAsync({ userId: 'user-1', description: '学习 TypeScript', existingPathId: 'path-1' })

    await expect(
      pathCoordinator.executeQueuedPathGeneration(lastPayload())
    ).rejects.toThrow(/目标判定结论/)
    expect(mockGenerateLearningPath).not.toHaveBeenCalled()
  })

  it('新建路径（无 existingPathId）没有判定凭证时直接失败，且不进入 generation', async () => {
    mockGenerateLearningPath.mockResolvedValue({ id: 'path-1' })
    pathCoordinator.runAsync({ userId: 'user-1', description: '学习 TypeScript' })

    await expect(
      pathCoordinator.executeQueuedPathGeneration(lastPayload())
    ).rejects.toThrow(/目标判定结论/)
    expect(mockGenerateLearningPath).not.toHaveBeenCalled()
  })

  it('MilestoneRationale 回读未通过只作 flagged-only 观测：不抛错、不阻断返回路径', async () => {
    const result = {
      id: 'path-1',
      aiPromptTemplate: JSON.stringify({ suggestedMilestones: [{ name: '起点', stage: 1 }] }),
    }
    mockGenerateLearningPath.mockResolvedValue(result)
    await expect(pathCoordinator.generate({
      userId: 'user-1',
      description: '学习 TypeScript',
      clarification: {
        core: { question: '想解决什么', evidence: ['目标'] },
        baseline: { known: [], unknown: [], misconceptions: [], evidence: ['起点'] },
        stopping: { kind: 'explain', scope: 'class', evidence: 'platform', statement: '能解释清楚' },
        assumptions: [],
        blockingNeed: 'none',
        unknowns: [],
      },
      ...GOAL_TRIAGE_EVIDENCE,
    } as never)).resolves.toBe(result)
  })
})
