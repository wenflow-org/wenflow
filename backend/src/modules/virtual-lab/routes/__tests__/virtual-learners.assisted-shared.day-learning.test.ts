/**
 * D1-P2-01 / D1-P2-04 回归：runBlackboxDayLearning 的当天学习执行语义。
 *
 * D1-P2-01：runWithSimulatedClock 内已落库的课时完成数在后续 step 抛异常时不得丢失——
 * catch 必须仍返回 started/chunks（chunks>0 → 路由推进时钟），而不是统一回 {started:false,chunks:0}。
 * D1-P2-04：executedSteps>0 但未完成任何课时（completedDelta===0）不得返回 started:true，
 * 否则 advance-day 会白消耗一个模拟日。
 */
const mockFindSessionById = jest.fn()
const mockRunCommand = jest.fn()
const mockObserve = jest.fn()
const mockAutoStep = jest.fn()

jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../../blackbox-runner', () => ({
  __esModule: true,
  default: {
    runCommand: (...args: unknown[]) => mockRunCommand(...args),
    observe: (...args: unknown[]) => mockObserve(...args),
    autoStep: (...args: unknown[]) => mockAutoStep(...args),
  },
}))
jest.mock('../../services/session-lease.service', () => ({
  __esModule: true,
  runWithSessionLease: async (_id: string, work: (assertLeaseOwned: () => Promise<void>) => unknown) => work(async () => undefined),
}))
jest.mock('../../services/virtual-session.repo', () => ({
  __esModule: true,
  findSessionById: (...args: unknown[]) => mockFindSessionById(...args),
  deleteSessionLeases: jest.fn(),
  markSessionAbandoned: jest.fn(),
  createAdminAuditLog: jest.fn(),
  findLiveSessionsByProfiles: jest.fn(async () => []),
}))
jest.mock('../../autopilot.service', () => ({
  __esModule: true,
  autopilotService: { stop: jest.fn(async () => undefined) },
}))
jest.mock('../../../../services/platform/virtual-session-log-store', () => ({
  __esModule: true,
  appendSessionLogs: jest.fn(async () => undefined),
}))
jest.mock('../../session-mode', () => ({
  __esModule: true,
  assertBlackboxSessionMode: jest.fn(),
}))
// session-factory 会拉起 blackbox-runner 等重模块；这里只需 parseJson / 预算枚举
jest.mock('../../session-factory', () => ({
  __esModule: true,
  SIMULATION_FRICTION_BUDGETS: ['none', 'low', 'normal', 'high', 'stress_test'],
  parseJson: (raw: unknown, fallback: unknown) => {
    try { return typeof raw === 'string' && raw ? JSON.parse(raw) : fallback } catch { return fallback }
  },
}))

import { runBlackboxDayLearning } from '../virtual-learners.assisted-shared'

const SIM_DAY = '2026-09-17'
const AS_OF = new Date('2026-09-17T15:59:59.000Z') // Asia/Shanghai 当日 23:59:59

function sessionWith(completedTasks: number, status = 'running') {
  return {
    id: 's1',
    status,
    stageResults: JSON.stringify({
      blackbox: {
        control: { completedTasks },
        publicTrace: [{ observation: { stage: 'teaching', availableActions: ['submit_answer'] } }],
      },
    }),
  }
}

function run(lessonsPerDay = 1) {
  return runBlackboxDayLearning('s1', {
    lessonsPerDay,
    operatorId: 'admin-1',
    asOf: AS_OF,
    simulatedDay: SIM_DAY,
    pathWaitPollMs: 1,
    pathWaitMaxPolls: 2,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  mockObserve.mockResolvedValue({})
  mockAutoStep.mockResolvedValue({})
})

describe('D1-P2-01：中途异常仍返回已落库的 completedDelta', () => {
  it('第 1 节课已完成、第 2 步抛异常 → 解析为 started:true, chunks:1（而非 started:false/reverted）', async () => {
    let completedTasks = 0
    let stepCalls = 0
    mockFindSessionById.mockImplementation(async () => sessionWith(completedTasks))
    mockRunCommand.mockImplementation(async (_cmd: unknown, work: () => Promise<unknown>) => {
      stepCalls += 1
      if (stepCalls === 2) throw new Error('simulator exploded')
      await work()
      completedTasks = 1
      return { result: { result: { control: { taskCompleted: true } } } }
    })

    const result = await run(2)

    expect(result).toEqual({
      started: true,
      chunks: 1,
      error: 'simulator exploded',
      executedSteps: 1,
    })
    expect(stepCalls).toBe(2)
  })

  it('异常发生在第一次 step（0 节课完成）→ started:false, chunks:0', async () => {
    mockFindSessionById.mockResolvedValue(sessionWith(0))
    mockRunCommand.mockRejectedValue(new Error('command failed'))

    const result = await run(2)

    expect(result.started).toBe(false)
    expect(result.chunks).toBe(0)
    expect(result.error).toBe('command failed')
    expect(result.executedSteps).toBe(0)
  })
})

describe('D1-P2-04：executedSteps>0 但未完成任何课时不得返回 started:true', () => {
  it('走了 25 步但 completedTasks 未增长 → started:false + 未完成任何课程', async () => {
    mockFindSessionById.mockResolvedValue(sessionWith(0))
    mockRunCommand.mockImplementation(async (_cmd: unknown, work: () => Promise<unknown>) => {
      await work()
      return { result: { result: { control: { taskCompleted: false } } } }
    })

    const result = await run(1)

    expect(result.started).toBe(false)
    expect(result.chunks).toBe(0)
    expect(result.error).toBe('当天未完成任何课程')
    expect(mockRunCommand).toHaveBeenCalledTimes(25) // maxSteps = max(25, lessons*25)
  })

  it('会话已 completed 且本轮没有新增课时 → started:false（不再用 executedSteps 兜底成 true）', async () => {
    mockFindSessionById.mockResolvedValue(sessionWith(0, 'completed'))

    const result = await run(1)

    expect(result.started).toBe(false)
    expect(result.chunks).toBe(0)
    expect(result.error).toBe('会话已完成，当天未完成任何课程')
    expect(mockRunCommand).not.toHaveBeenCalled()
  })

  it('completedTasks 增长（completedDelta>0）→ 仍返回 started:true, chunks 为已完成课时数', async () => {
    let completedTasks = 0
    mockFindSessionById.mockImplementation(async () => sessionWith(completedTasks))
    mockRunCommand.mockImplementation(async (_cmd: unknown, work: () => Promise<unknown>) => {
      await work()
      completedTasks += 1
      return { result: { result: { control: { taskCompleted: true } } } }
    })

    const result = await run(2)

    expect(result).toEqual({ started: true, chunks: 2 })
  })
})
