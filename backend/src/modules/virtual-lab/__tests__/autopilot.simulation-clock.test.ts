/**
 * D1-P1-01 回归：blackbox autopilot 必须绑定会话模拟钟。
 *
 * 旧实现从 `./services/simulation-clock-resolver` 兼容层引入解析器，该兼容层对
 * `experiment.mode === 'blackbox-api'` 的会话恒返回 null；而日期模拟已迁入 blackbox，
 * C 端 HTTP 子请求（synthetic-projection 中间件）又按 core 解析器绑模拟钟，于是同一会话
 * 出现「runner 墙钟 / C 端模拟钟」双钟。
 *
 * 本测试**不 mock 解析器**：走真实 `core/simulation-clock-resolver` + `core/clock` 上下文，
 * 构造带会话级 simulationClock 的 blackbox 会话，断言 autopilot 执行链内读到模拟时刻。
 * 若 autopilot 退回兼容层，blackbox 守卫会让 getSimulatedAsOf() 为 null，本用例即红。
 */
const mockSessionFindUnique = jest.fn()
const mockSessionFindMany = jest.fn()
const mockSessionUpdate = jest.fn()
const mockLeaseFindMany = jest.fn()
const mockLeaseDeleteMany = jest.fn()
const mockRunCommand = jest.fn()
const mockAutoStep = jest.fn()

interface TransactionClient {
  virtual_sessions: {
    findUnique: (...args: unknown[]) => unknown
    findMany: (...args: unknown[]) => unknown
    update: (...args: unknown[]) => unknown
  }
}

const transactionClient: TransactionClient = {
  virtual_sessions: {
    findUnique: (...args: unknown[]) => mockSessionFindUnique(...args),
    findMany: (...args: unknown[]) => mockSessionFindMany(...args),
    update: (...args: unknown[]) => mockSessionUpdate(...args),
  },
}
const mockTransaction = jest.fn(async (fn: (client: TransactionClient) => unknown, _opts?: unknown) => fn(transactionClient))
jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_sessions: {
      findUnique: (...args: unknown[]) => mockSessionFindUnique(...args),
      findMany: (...args: unknown[]) => mockSessionFindMany(...args),
      update: (...args: unknown[]) => mockSessionUpdate(...args),
    },
    virtual_experiment_leases: {
      findMany: (...args: unknown[]) => mockLeaseFindMany(...args),
      deleteMany: (...args: unknown[]) => mockLeaseDeleteMany(...args),
    },
    $transaction: (fn: (client: TransactionClient) => unknown, opts?: unknown) => mockTransaction(fn, opts),
  },
}))
jest.mock('../blackbox-runner', () => ({
  __esModule: true,
  default: {
    runCommand: mockRunCommand,
    autoStep: mockAutoStep,
    observe: jest.fn(),
  },
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))
// 并发设置固定为测试值，禁止本套件读取 system 库配置或运行时凭据。
jest.mock('../services/virtual-lab-settings.service', () => ({
  DEFAULT_AUTOPILOT_CONCURRENCY_LIMIT: 10,
  getRuntimeVirtualLabSettings: jest.fn(async () => ({ autopilotConcurrencyLimit: 10 })),
}))
// 真实解析链只依赖 getVirtualLabSettings（system 库）；这里只 mock 设置读取，不 mock 解析器本身。
const mockGetVirtualLabSettings = jest.fn()
jest.mock('../../../core/virtual-lab-settings', () => ({
  __esModule: true,
  getVirtualLabSettings: (...args: unknown[]) => mockGetVirtualLabSettings(...args),
  DEFAULT_VIRTUAL_LAB_SETTINGS: {
    virtualLearnerRpmLimit: 0,
    autopilotConcurrencyLimit: 10,
    dateSimulation: {
      enabled: false,
      timezone: 'Asia/Shanghai',
      defaultPaceDaysPerAdvance: 1,
      maxSimulatedDays: 90,
      pauseOnIntervention: false,
      autoAdvanceEnabled: false,
      courseWeekdays: [1, 2, 3, 4, 5],
      lessonsPerDay: 1,
    },
  },
}))

import { AutopilotService } from '../autopilot.service'

interface SessionRecord {
  id: string
  userId: string
  status: string
  currentStage: string
  learningPathId: string | null
  stageResults: string
  logs: string
  virtual_learner_profiles: { id: string; userId: string; profile: string }
  [key: string]: unknown
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function buildBlackboxSession(simulationClock: Record<string, unknown> | null): SessionRecord {
  return {
    id: 's1',
    userId: 'u1',
    status: 'running',
    currentStage: 'goal',
    learningPathId: null,
    stageResults: JSON.stringify({
      experiment: { mode: 'blackbox-api', experimentId: 'exp-1', runId: 'run-1' },
      blackbox: { control: {}, publicTrace: [{ observation: { stage: 'goal', availableActions: ['chat'] } }] },
      ...(simulationClock ? { simulationClock } : {}),
    }),
    logs: '[]',
    virtual_learner_profiles: { id: 'vp1', userId: 'u1', profile: '{}' },
  }
}

describe('AutopilotService × 会话模拟钟（D1-P1-01 blackbox 同钟）', () => {
  let service: AutopilotService
  let sessionRecord: SessionRecord

  const autopilotOf = () => JSON.parse(sessionRecord.stageResults).autopilot || null

  async function waitTerminal(timeoutMs = 3000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const st = autopilotOf()
      if (st && !['running', 'idle'].includes(st.status)) return st
      await wait(20)
    }
    throw new Error('autopilot 未在预期时间内到达终态: ' + JSON.stringify(autopilotOf()))
  }

  beforeEach(() => {
    jest.clearAllMocks()
    service = new AutopilotService()
    mockGetVirtualLabSettings.mockResolvedValue({
      dateSimulation: {
        enabled: false,
        timezone: 'Asia/Shanghai',
        defaultPaceDaysPerAdvance: 1,
        maxSimulatedDays: 90,
        pauseOnIntervention: false,
        autoAdvanceEnabled: false,
        courseWeekdays: [1, 2, 3, 4, 5],
        lessonsPerDay: 1,
      },
    })
    mockSessionFindUnique.mockImplementation(async () => sessionRecord)
    mockSessionUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) sessionRecord[key] = value
      }
      return sessionRecord
    })
    jest.spyOn(service as unknown as { pause: () => Promise<void> }, 'pause').mockResolvedValue(undefined)
  })

  it('blackbox 会话 + 会话级日期模拟：autopilot 执行链内 getSimulatedAsOf() 等于会话模拟时刻', async () => {
    sessionRecord = buildBlackboxSession({
      enabled: true,
      baseDate: '2026-10-01',
      dayIndex: 2,
      timezone: 'Asia/Shanghai',
      simulatedNow: '2026-10-03T15:59:59.999Z',
    })
    const { getSimulatedAsOf } = await import('../services/simulation-clock-context')
    const seen: Array<Date | null> = []
    mockRunCommand.mockImplementation(async () => {
      seen.push(getSimulatedAsOf())
      const sr = JSON.parse(sessionRecord.stageResults)
      sr.blackbox.publicTrace.push({ observation: { stage: 'path', availableActions: ['abandon'] } })
      sessionRecord.stageResults = JSON.stringify(sr)
      return { result: { stage: 'path' }, reused: false }
    })

    await service.start('s1', { target: 'stage' })
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(seen.length).toBeGreaterThan(0)
    for (const asOf of seen) {
      expect(asOf?.toISOString()).toBe('2026-10-03T15:59:59.999Z')
    }
  })

  it('blackbox 会话但日期模拟未启用：不建模拟钟上下文（行为零变化）', async () => {
    sessionRecord = buildBlackboxSession(null)
    const { getSimulatedAsOf } = await import('../services/simulation-clock-context')
    const seen: Array<Date | null> = []
    mockRunCommand.mockImplementation(async () => {
      seen.push(getSimulatedAsOf())
      const sr = JSON.parse(sessionRecord.stageResults)
      sr.blackbox.publicTrace.push({ observation: { stage: 'path', availableActions: ['abandon'] } })
      sessionRecord.stageResults = JSON.stringify(sr)
      return { result: { stage: 'path' }, reused: false }
    })

    await service.start('s1', { target: 'stage' })
    const final = await waitTerminal()

    expect(final.status).toBe('completed')
    expect(seen.length).toBeGreaterThan(0)
    for (const asOf of seen) {
      expect(asOf).toBeNull()
    }
  })
})
