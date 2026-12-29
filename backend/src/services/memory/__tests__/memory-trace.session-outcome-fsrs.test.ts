/**
 * FSRS 通电（2026-10-07，P1-10 根因）：
 * - `recordSessionOutcome` 对有证据的看板项传 `fsrsGrade` → 经 `fsrsSchedule` 写原生四元组；
 * - 无证据项（pending / review / 无进度变化 / 非法状态）**不传 grade**，
 *   `recordExtraction` 的「无 grade 路径」逐字不变（preserveDueAt 语义）；
 * - 最小「模拟调度」：同一概念连续两节普通课（derived 源）后 fsrsStability 落库并随成绩演进。
 *
 * 证据门语义表见 `fsrs.ts` 的 `fsrsGradeFromOutcome` 注释。
 */
const mockFindUnique = jest.fn()
const mockUpsert = jest.fn()
let nowIso = '2026-10-07T02:00:00.000Z'

interface MockPrismaClient {
  memory_traces: { findUnique: jest.Mock; upsert: jest.Mock };
  learner_evidence: { findMany: jest.Mock; create: jest.Mock; createMany: jest.Mock };
  $transaction?: (fn: (client: MockPrismaClient) => unknown) => unknown;
}

type TraceRow = {
  [key: string]: unknown;
  id?: string;
  userId?: string;
  conceptKey?: string;
  masteryScore?: number;
  stability?: string;
  lastSeenAt: string | number | Date;
  dueAt: string | number | Date;
  extractionCount?: number;
  fsrsStability?: number | null;
  fsrsDifficulty?: number | null;
  fsrsLapses?: number | null;
  fsrsReps?: number | null;
  source?: string;
};

type EvidenceCreateArgs = { data?: Record<string, unknown> };

type UpsertArgs = {
  create: Record<string, unknown>;
  update: Record<string, unknown>;
};

function mockDb(): MockPrismaClient {
  return (jest.requireMock('../../../config/database') as { default: MockPrismaClient }).default;
}

jest.mock('../../../config/database', () => ({
  __esModule: true,
  // findMany：证据幂等预查（2026-10-13 修「一条冲突整批丢」）默认无已存在行
  // create：有 sessionId 时逐行落证据（确定性 id 即并发幂等门，2026-12-02）；
  // $transaction：生产实现把证据插入与痕迹更新放在同一事务里，测试直接以同一 client 回调执行。
  default: (() => {
    const client: MockPrismaClient = {
      memory_traces: { findUnique: mockFindUnique, upsert: mockUpsert },
      learner_evidence: {
        findMany: jest.fn(async () => []),
        create: jest.fn(async (args: EvidenceCreateArgs) => args?.data ?? {}),
        createMany: jest.fn(async () => ({ count: 0 })),
      },
    };
    client.$transaction = (fn) => fn(client);
    return client;
  })(),
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../../../core/clock', () => ({
  simulatedNowOr: () => new Date(nowIso),
}))
jest.mock('../../learner/concept-registry.service', () => ({
  conceptRegistryService: { resolveConcept: jest.fn().mockResolvedValue(null) },
}))

import { memoryTraceService, type SessionKnowledgeOutcome } from '../memory-trace.service'

/** 最小内存痕迹存储：把 upsert 的 create/update 语义落到一行，支撑连续两节模拟调度 */
function installStatefulStore(initial: TraceRow | null) {
  let row = initial as TraceRow
  mockFindUnique.mockImplementation(async () => row)
  mockUpsert.mockImplementation(async (args: UpsertArgs) => {
    if (!row) {
      row = { ...args.create, id: 'mt-test' } as TraceRow
    } else {
      const next: TraceRow = { ...row }
      for (const [key, value] of Object.entries(args.update)) {
        if (value && typeof value === 'object') {
          const increment = (value as { increment?: unknown }).increment
          if (increment !== undefined) {
            next[key] = ((next[key] as number | null | undefined) ?? 0) + (increment as number)
          } else {
            next[key] = value
          }
        } else if (value !== undefined) {
          next[key] = value
        }
      }
      row = next
    }
    return row
  })
  return () => row
}

describe('recordSessionOutcome：有证据项写原生 FSRS 四元组（P1-10）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    nowIso = '2026-10-07T02:00:00.000Z'
  })

  it('mastered + progress=100 → grade=Easy，create/update 均写 fsrsStability/Difficulty/Lapses/Reps', async () => {
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})

    await memoryTraceService.recordSessionOutcome('u1', [
      { name: '闭包', status: 'mastered', progress: 100 },
    ], 'derived')

    const args = mockUpsert.mock.calls[0][0]
    for (const quad of ['fsrsStability', 'fsrsDifficulty', 'fsrsLapses', 'fsrsReps']) {
      expect(args.create[quad]).toEqual(expect.any(Number))
      expect(args.update[quad]).toEqual(expect.any(Number))
    }
    // Easy 档（满分掌握）稳定期应显著长于 Again：>1 天
    expect(args.create.fsrsStability).toBeGreaterThan(1)
    expect(args.update).toHaveProperty('dueAt')
  })

  it('learning + progress>0 → grade=Hard，同样写原生四元组', async () => {
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})

    await memoryTraceService.recordSessionOutcome('u1', [
      { name: '词法作用域', status: 'learning', progress: 40 },
    ], 'derived')

    const args = mockUpsert.mock.calls[0][0]
    expect(args.update.fsrsStability).toEqual(expect.any(Number))
    expect(args.update.fsrsReps).toBe(1)
    expect(args.update.fsrsLapses).toBe(0)
  })

  it('pending / review / 无进度（progress=0）/ 非法状态 → 不写任何 fsrs* 键（宁缺勿滥）', async () => {
    const cases: Array<{ status: string; progress: number }> = [
      { status: 'pending', progress: 0 },
      { status: 'pending', progress: 60 },   // 未开始的概念不该被记成复习失败
      { status: 'review', progress: 50 },    // 到期复习点由复习事件链单一写入
      { status: 'mastered', progress: 0 },   // 有状态无进度变化
      { status: 'learning', progress: 0 },
      { status: 'bogus', progress: 80 },
    ]
    for (const item of cases) {
      jest.clearAllMocks()
      mockFindUnique.mockResolvedValue(null)
      mockUpsert.mockResolvedValue({})
      await memoryTraceService.recordSessionOutcome('u1', [{ name: `c-${item.status}-${item.progress}`, status: item.status as SessionKnowledgeOutcome['status'], progress: item.progress }], 'derived')
      const args = mockUpsert.mock.calls[0][0]
      // create 分支的既有行为：无 grade 时四列显式写 null（逐字不变）；update 分支则完全不带键
      expect(args.create.fsrsStability).toBeNull()
      expect(args.create.fsrsDifficulty).toBeNull()
      expect(args.create.fsrsLapses).toBeNull()
      expect(args.create.fsrsReps).toBeNull()
      expect(args.update).not.toHaveProperty('fsrsStability')
      expect(args.update).not.toHaveProperty('fsrsDifficulty')
      expect(args.update).not.toHaveProperty('fsrsLapses')
      expect(args.update).not.toHaveProperty('fsrsReps')
      // 无 grade 路径：首次创建仍写 legacy dueAt；已有 FSRS 排程时不覆盖（见下一 describe）
      expect(args.create).toHaveProperty('dueAt')
    }
  })
})

describe('recordSessionOutcome：session:outcome 证据补齐（B2 第二步，收尾批 C6）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})
  })

  it('逐项落证据（去重同名、confidence 0.6、挂 sessionId/pathId、payload 带 grade）', async () => {
    const create = jest.fn(async (args: EvidenceCreateArgs) => args?.data ?? {})
    const db = mockDb()
    db.learner_evidence.create = create
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})

    const count = await memoryTraceService.recordSessionOutcome(
      'u1',
      [
        { name: '闭包', status: 'mastered', progress: 100 },
        { name: '闭包', status: 'mastered', progress: 100 }, // 同名去重
        { name: '词法作用域', status: 'pending', progress: 0 },
      ],
      'derived', 'accurate', 'path-1', 'sess-9',
    )
    expect(count).toBe(3)
    expect(create).toHaveBeenCalledTimes(2)
    const rows = create.mock.calls.map((call) => call[0].data as { evidenceKey?: string; payload: string })
    expect(rows).toHaveLength(2) // 同名概念只留一行
    const closure = rows.find((r) => r.evidenceKey === 'session:outcome:闭包')!
    expect(closure).toEqual(expect.objectContaining({
      evidenceType: 'session:outcome',
      userId: 'u1',
      pathId: 'path-1',
      sessionId: 'sess-9',
      confidence: 0.6,
    }))
    const payload = JSON.parse(closure.payload)
    expect(payload).toEqual(expect.objectContaining({ conceptKey: '闭包', status: 'mastered', fsrsGrade: 4 }))
    const pending = rows.find((r) => r.evidenceKey === 'session:outcome:词法作用域')!
    expect(JSON.parse(pending.payload).fsrsGrade).toBeNull() // 无证据项 grade=null（宁缺勿滥镜像）
  })

  it('同会话已有 outcome 证据：后续回合只更新掌握度，不再累计 extractionCount、不重复落证据', async () => {
    const create = jest.fn(async (args: EvidenceCreateArgs) => args?.data ?? {})
    const findMany = jest.fn(async () => [
      { id: 'lev_out_sess-9_闭包', evidenceKey: 'session:outcome:闭包' },
    ])
    const db = mockDb()
    db.learner_evidence.create = create
    db.learner_evidence.findMany = findMany
    mockFindUnique.mockResolvedValue({
      id: 'mt1', userId: 'u1', conceptKey: '闭包', masteryScore: 0.7, stability: 'developing',
      lastSeenAt: new Date('2026-10-01T00:00:00.000Z'), extractionCount: 5,
      fsrsStability: 12.5, fsrsDifficulty: 5, fsrsLapses: 0, fsrsReps: 5,
    })
    mockUpsert.mockResolvedValue({})

    await memoryTraceService.recordSessionOutcome(
      'u1',
      [{ name: '闭包', status: 'mastered', progress: 100 }],
      'derived', 'accurate', 'path-1', 'sess-9',
    )

    const args = mockUpsert.mock.calls[0][0]
    expect(args.update).not.toHaveProperty('extractionCount')
    // 重复 outcome 不应重复推进 FSRS（fsrsStability / fsrsReps / dueAt 保持不变）
    expect(args.update).not.toHaveProperty('dueAt')
    expect(args.update).not.toHaveProperty('fsrsReps')
    expect(args.update).not.toHaveProperty('fsrsStability')
    expect(create).not.toHaveBeenCalled()
  })

  it('并发写入者已落证据（P2002）→ 本次不计数、不推进 FSRS，证据插入失败不连坐其它概念', async () => {
    const create = jest.fn(async (args: EvidenceCreateArgs) => {
      if (args?.data?.evidenceKey === 'session:outcome:闭包') {
        const error = new Error('Unique constraint failed') as Error & { code?: string }
        error.code = 'P2002'
        throw error
      }
      return args?.data ?? {}
    })
    const db = mockDb()
    db.learner_evidence.create = create
    db.learner_evidence.findMany = jest.fn(async () => [])
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})

    await memoryTraceService.recordSessionOutcome(
      'u1',
      [
        { name: '闭包', status: 'mastered', progress: 100 },
        { name: '词法作用域', status: 'pending', progress: 0 },
      ],
      'derived', 'accurate', 'path-1', 'sess-9',
    )
    expect(create).toHaveBeenCalledTimes(2)
    const closureArgs = mockUpsert.mock.calls.find((call) =>
      call[0].where.userId_conceptKey.conceptKey === '闭包')[0]
    // 输掉唯一键竞争的一次：只更新掌握度
    expect(closureArgs.update).not.toHaveProperty('extractionCount')
    expect(closureArgs.update).not.toHaveProperty('fsrsStability')
    // 另一个概念照常落库/计数（不被 P2002 连坐）
    const otherArgs = mockUpsert.mock.calls.find((call) =>
      call[0].where.userId_conceptKey.conceptKey === '词法作用域')[0]
    expect(otherArgs.update).toHaveProperty('extractionCount')
  })

  it('证据落库失败不阻断痕迹回写（返回 count 照常）', async () => {
    const db = mockDb()
    db.learner_evidence.createMany = jest.fn(async () => { throw new Error('db busy') })
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})

    const count = await memoryTraceService.recordSessionOutcome('u1', [{ name: '闭包', status: 'mastered', progress: 100 }], 'derived')
    expect(count).toBe(1)
    expect(mockUpsert).toHaveBeenCalledTimes(1)
  })
})

describe('recordSessionOutcome：无 grade 路径逐字不变（preserveDueAt，18 号报告 N5）', () => {
  beforeEach(() => jest.clearAllMocks())

  it('已有 FSRS 排程 + 无证据项 → update 不带 dueAt、不带 fsrs*（既有长间隔不被压回）', async () => {
    mockFindUnique.mockResolvedValue({
      id: 'mt1', userId: 'u1', conceptKey: '概念', masteryScore: 0.5, stability: 'developing',
      lastSeenAt: new Date('2026-10-01T00:00:00.000Z'), extractionCount: 3,
      fsrsStability: 12.5, fsrsDifficulty: 5, fsrsLapses: 0, fsrsReps: 3,
    })
    mockUpsert.mockResolvedValue({})

    await memoryTraceService.recordSessionOutcome('u1', [{ name: '概念', status: 'review', progress: 50 }], 'derived')

    const args = mockUpsert.mock.calls[0][0]
    expect(args.update).not.toHaveProperty('dueAt')
    expect(args.update).not.toHaveProperty('fsrsStability')
    expect(args.update.masteryScore).toBe(0.525)
    expect(args.update.lastSeenAt).toBeInstanceOf(Date)
  })
})

describe('最小模拟调度：derived 源开始产 fsrsStability 的代码路径', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    nowIso = '2026-10-07T02:00:00.000Z'
  })

  it('同一概念连续两节普通课（mastered→mastered）后，痕迹从无 FSRS 变为有 FSRS 且稳定性递增', async () => {
    const read = installStatefulStore(null)

    // 第 1 节：引导下掌握（progress 60 → Good）
    await memoryTraceService.recordSessionOutcome('u1', [{ name: '定积分换元', status: 'mastered', progress: 60 }], 'derived')
    const afterFirst = read()
    expect(afterFirst.fsrsStability).toBeGreaterThan(0)
    expect(afterFirst.source).toBe('derived')
    const stability1 = afterFirst.fsrsStability

    // 第 2 节（3 天后）：再次判定掌握（progress 100 → Easy）
    nowIso = '2026-10-10T02:00:00.000Z'
    await memoryTraceService.recordSessionOutcome('u1', [{ name: '定积分换元', status: 'mastered', progress: 100 }], 'derived')
    const afterSecond = read()
    expect(afterSecond.fsrsStability).toBeGreaterThan(stability1)
    expect(afterSecond.fsrsReps).toBe(2)
    expect(afterSecond.source).toBe('derived')
  })

  it('无证据项不推进 FSRS 状态；但已早于本次回顾的旧排期会按当前稳定性重锚', async () => {
    /* 2026-12-05（学习状态 → 记忆与调度 走查 P0-1）：
       原断言是「dueAt 原样保留」，但它其实锁住了一个自相矛盾的读数——
       无证据项（pending / 无 grade）虽不推进 FSRS 状态，却**仍然**推进 lastSeenAt
       （update 分支无条件写 now），于是库里出现 `dueAt(10-15) < lastSeenAt(10-20)`，
       界面读成「2 次 · 最近 5 天前」+「已逾期 5 天」+「记忆强度 8x%」三条互相打架。
       正确语义分两半：
         ① FSRS 状态（stability/difficulty/reps）不被无证据项推动 —— 这条不变，继续守；
         ② 旧 dueAt 若已早于本次写入的 lastSeenAt，就按当前稳定性重排，
            不能让排期落在「上次回顾之前」。 */
    const read = installStatefulStore(null)

    await memoryTraceService.recordSessionOutcome('u1', [{ name: '向量', status: 'mastered', progress: 100 }], 'derived')
    const scheduled = read()
    expect(scheduled.fsrsStability).toBeGreaterThan(1)

    nowIso = '2026-10-20T02:00:00.000Z'
    await memoryTraceService.recordSessionOutcome('u1', [{ name: '向量', status: 'pending', progress: 0 }], 'derived')
    const afterPending = read()
    // ① FSRS 状态不被无证据项推进
    expect(afterPending.fsrsStability).toBe(scheduled.fsrsStability)
    // ② 排期不再早于上次回顾（用户报的「刚复习过却已逾期」正是这条被破坏）
    expect(new Date(afterPending.dueAt).getTime()).toBeGreaterThan(new Date(afterPending.lastSeenAt).getTime())
    // 重锚用当前稳定性（interval = I(R,S)），而不是退回 legacy 的 ~1 天
    const heldMs = new Date(afterPending.dueAt).getTime() - new Date(afterPending.lastSeenAt).getTime()
    expect(heldMs / 86400000).toBeGreaterThanOrEqual(1)
  })

  it('证据普通写库失败（非 P2002）时不推进 FSRS，串行重试成功时只推进一次', async () => {
    const dbMock = mockDb()
    const createMock = dbMock.learner_evidence.create as jest.Mock
    const findManyMock = dbMock.learner_evidence.findMany as jest.Mock
    const getRow = installStatefulStore(null)

    findManyMock.mockResolvedValue([])
    createMock
      .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
      .mockImplementationOnce(async (args: unknown) => {
        if (args && typeof args === 'object' && 'data' in args) {
          return (args as { data?: unknown }).data ?? {};
        }
        return {};
      })

    // 第 1 次：证据写库普通失败 → 不得推进 FSRS，也不得累计 extractionCount
    await memoryTraceService.recordSessionOutcome(
      'u-fsrs',
      [{ name: '线性回归', status: 'learning', progress: 0.6 }],
      'derived',
      'accurate',
      'path-1',
      'sess-retry-1'
    )

    const afterFailedEvidence = getRow()
    expect(afterFailedEvidence).toBeTruthy()
    expect(afterFailedEvidence.extractionCount).toBe(0)
    expect(afterFailedEvidence.fsrsReps).toBeNull()
    expect(afterFailedEvidence.fsrsStability).toBeNull()

    // 第 2 次（串行重试，同一 sessionId）：证据写库成功 → 仅推进这一次 FSRS
    await memoryTraceService.recordSessionOutcome(
      'u-fsrs',
      [{ name: '线性回归', status: 'learning', progress: 0.6 }],
      'derived',
      'accurate',
      'path-1',
      'sess-retry-1'
    )

    const afterRetry = getRow()
    expect(afterRetry.extractionCount).toBe(1)
    expect(afterRetry.fsrsReps).toBe(1)
    expect(afterRetry.fsrsStability).toBeGreaterThan(0)
  })

  it('同会话重复 outcome 且旧 dueAt 已过期 → 不推进 lastSeenAt，也不保留 dueAt<lastSeenAt 的矛盾排期', async () => {
    const db = mockDb()
    db.learner_evidence.findMany = jest.fn(async () => [
      { id: 'lev_out_sess-dup_概念', evidenceKey: 'session:outcome:概念' },
    ])
    const oldLastSeen = new Date('2026-10-01T00:00:00.000Z')
    const overdueDue = new Date('2026-10-08T00:00:00.000Z')
    mockFindUnique.mockResolvedValue({
      id: 'mt1', userId: 'u1', conceptKey: '概念', masteryScore: 0.5, stability: 'developing',
      lastSeenAt: oldLastSeen, dueAt: overdueDue, extractionCount: 3,
      fsrsStability: 12.5, fsrsDifficulty: 5, fsrsLapses: 0, fsrsReps: 3,
    })
    mockUpsert.mockResolvedValue({})
    nowIso = '2026-10-20T02:00:00.000Z'

    await memoryTraceService.recordSessionOutcome(
      'u1', [{ name: '概念', status: 'mastered', progress: 100 }], 'derived', 'accurate', 'path-1', 'sess-dup',
    )

    const args = mockUpsert.mock.calls[0][0]
    expect(args.update).not.toHaveProperty('lastSeenAt')
    expect(args.update).not.toHaveProperty('dueAt')
    expect(args.update).not.toHaveProperty('extractionCount')
  })
})
describe('recordSessionOutcome：skipFsrs（复习课 FSRS 单一写入者，D3-03 P0）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    nowIso = '2026-12-29T02:00:00.000Z'
    const db = mockDb()
    db.learner_evidence.create = jest.fn(async (args: EvidenceCreateArgs) => args?.data ?? {})
    db.learner_evidence.findMany = jest.fn(async () => [])
  })

  it('skipFsrs=true：只更新掌握度，不写 FSRS 四元组、不动 dueAt、不 +extractionCount', async () => {
    const existing = {
      id: 'mt-fsrs-1', userId: 'u-review', conceptKey: '闭包',
      masteryScore: 0.4, stability: 'fragile',
      lastSeenAt: new Date('2026-12-01T00:00:00.000Z'),
      dueAt: new Date('2026-12-20T00:00:00.000Z'),
      extractionCount: 2,
      fsrsStability: 3.5, fsrsDifficulty: 5.2, fsrsLapses: 1, fsrsReps: 2,
    }
    const getRow = installStatefulStore(existing)
    const create = mockDb().learner_evidence.create as jest.Mock

    const count = await memoryTraceService.recordSessionOutcome(
      'u-review',
      [{ name: '闭包', status: 'mastered', progress: 100 }],
      'derived', 'accurate', 'path-1', 'sess-review-1',
      { skipFsrs: true },
    )

    expect(count).toBe(1)
    const args = mockUpsert.mock.calls[0][0]
    // 掌握度照常更新（只有 FSRS 让位给 review:completed 消费者）
    expect(args.update.masteryScore).toEqual(expect.any(Number))
    expect(args.update.masteryScore).not.toBe(existing.masteryScore)
    // FSRS 四元组 / 到期 / 提取次数 / lastSeenAt 均不推进
    for (const key of ['fsrsStability', 'fsrsDifficulty', 'fsrsLapses', 'fsrsReps', 'dueAt', 'extractionCount', 'lastSeenAt']) {
      expect(args.update).not.toHaveProperty(key)
    }
    const row = getRow()
    expect(row.extractionCount).toBe(2)
    expect(row.fsrsStability).toBe(3.5)
    expect(row.fsrsReps).toBe(2)
    expect(row.dueAt).toEqual(existing.dueAt)
    // 证据仍落（测量面可追溯），但 payload.fsrsGrade=null（明确未评级）
    expect(create).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(String((create.mock.calls[0][0] as { data: { payload: string } }).data.payload))
    expect(payload.fsrsGrade).toBeNull()
    expect(payload.status).toBe('mastered')
  })

  it('skipFsrs=true 且概念首次出现：create 写 extractionCount=0 / fsrs 四列为 null', async () => {
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})
    await memoryTraceService.recordSessionOutcome(
      'u-review', [{ name: '新概念', status: 'mastered', progress: 100 }],
      'derived', 'accurate', 'path-1', 'sess-review-2', { skipFsrs: true },
    )
    const args = mockUpsert.mock.calls[0][0]
    expect(args.create.extractionCount).toBe(0)
    expect(args.create.fsrsStability).toBeNull()
    expect(args.create.fsrsDifficulty).toBeNull()
    expect(args.create.fsrsLapses).toBeNull()
    expect(args.create.fsrsReps).toBeNull()
  })

  it('skipFsrs+skipEvidence（复习课收尾）：不落 session:outcome 证据、不查旧证据，只更新掌握度', async () => {
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})
    const create = mockDb().learner_evidence.create as jest.Mock
    const findMany = mockDb().learner_evidence.findMany as jest.Mock

    await memoryTraceService.recordSessionOutcome(
      'u-review', [{ name: '复习概念', status: 'mastered', progress: 100 }],
      'derived', 'accurate', 'path-1', 'sess-review-evidence',
      { skipFsrs: true, skipEvidence: true },
    )

    expect(create).not.toHaveBeenCalled()
    expect(findMany).not.toHaveBeenCalled()
    const args = mockUpsert.mock.calls[0][0]
    expect(args.update.masteryScore).toEqual(expect.any(Number))
    expect(args.create.extractionCount).toBe(0)
    expect(args.create.fsrsStability).toBeNull()
  })

  it('skipFsrs=false（tutor 默认路径）行为不变：照常写 FSRS 四元组并 +1 extractionCount', async () => {
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})
    await memoryTraceService.recordSessionOutcome(
      'u-tutor', [{ name: '闭包', status: 'mastered', progress: 100 }],
      'derived', 'accurate', 'path-1', 'sess-tutor-1', { skipFsrs: false },
    )
    const args = mockUpsert.mock.calls[0][0]
    expect(args.create.extractionCount).toBe(1)
    expect(args.create.fsrsStability).toEqual(expect.any(Number))
  })
})

describe('recordSessionOutcome：会话内去重键归一化（D4-03）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    nowIso = '2026-12-29T02:00:00.000Z'
    const db = mockDb()
    db.learner_evidence.create = jest.fn(async (args: EvidenceCreateArgs) => args?.data ?? {})
    db.learner_evidence.findMany = jest.fn(async () => [])
    mockFindUnique.mockResolvedValue(null)
    mockUpsert.mockResolvedValue({})
  })

  it('evidenceKey 与确定性 id 统一用 normKey，payload 保留原始名', async () => {
    const create = mockDb().learner_evidence.create as jest.Mock

    const count = await memoryTraceService.recordSessionOutcome(
      'u1',
      [{ name: '光合作用：光反应阶段', status: 'mastered', progress: 100 }],
      'derived', 'accurate', 'path-1', 'sess-drift',
    )

    expect(count).toBe(1)
    expect(create).toHaveBeenCalledTimes(1)
    const data = create.mock.calls[0][0].data as Record<string, unknown>
    // 与 recordExtraction 的 trace 键同口径：冒号从句/标点漂移前归一为「光合作用」
    expect(data.evidenceKey).toBe('session:outcome:光合作用')
    expect(data.id).toBe('lev_out_sess-drift_光合作用')
    expect(JSON.parse(String(data.payload)).conceptKey).toBe('光合作用：光反应阶段')
  })

  it('历史 raw-key 证据 + 现行归一化键 → 同一概念命中会话内去重，不重复落证据/不推进 FSRS', async () => {
    const create = mockDb().learner_evidence.create as jest.Mock
    const findMany = mockDb().learner_evidence.findMany as jest.Mock
    // 旧写入：evidenceKey/id 用未归一化的 raw 名（带冒号从句）
    findMany.mockResolvedValue([
      {
        id: 'lev_out_sess-drift_光合作用：光反应阶段',
        evidenceKey: 'session:outcome:光合作用：光反应阶段',
      },
    ])
    mockFindUnique.mockResolvedValue({
      id: 'mt1', userId: 'u1', conceptKey: '光合作用', masteryScore: 0.5, stability: 'developing',
      lastSeenAt: new Date('2026-10-01T00:00:00.000Z'), extractionCount: 3,
      fsrsStability: 12.5, fsrsDifficulty: 5, fsrsLapses: 0, fsrsReps: 3,
    })

    await memoryTraceService.recordSessionOutcome(
      'u1',
      [{ name: '「光合作用」：不同从句', status: 'mastered', progress: 100 }],
      'derived', 'accurate', 'path-1', 'sess-drift',
    )

    // 预查按会话读取全部 session:outcome 证据后在内存归一化，兼容历史 raw-key 行
    expect(findMany).toHaveBeenCalledWith({
      where: { sessionId: 'sess-drift', evidenceType: 'session:outcome' },
      select: { id: true, evidenceKey: true },
    })
    expect(create).not.toHaveBeenCalled()
    const args = mockUpsert.mock.calls[0][0]
    expect(args.update).not.toHaveProperty('extractionCount')
    expect(args.update).not.toHaveProperty('fsrsStability')
    expect(args.update).not.toHaveProperty('dueAt')
  })

  it('同一会话第二次收束名称标点漂移 → 归一化后命中已有证据，只更新掌握度', async () => {
    const create = mockDb().learner_evidence.create as jest.Mock
    const findMany = mockDb().learner_evidence.findMany as jest.Mock
    findMany.mockResolvedValue([
      { id: 'lev_out_sess-drift_光合作用', evidenceKey: 'session:outcome:光合作用' },
    ])
    mockFindUnique.mockResolvedValue({
      id: 'mt1', userId: 'u1', conceptKey: '光合作用', masteryScore: 0.6, stability: 'developing',
      lastSeenAt: new Date('2026-10-01T00:00:00.000Z'), extractionCount: 1,
      fsrsStability: 8, fsrsDifficulty: 5, fsrsLapses: 0, fsrsReps: 1,
    })

    await memoryTraceService.recordSessionOutcome(
      'u1',
      [{ name: '光合作用。', status: 'mastered', progress: 100 }],
      'derived', 'accurate', 'path-1', 'sess-drift',
    )

    expect(create).not.toHaveBeenCalled()
    const args = mockUpsert.mock.calls[0][0]
    expect(args.update).not.toHaveProperty('extractionCount')
    expect(args.update).not.toHaveProperty('fsrsStability')
    expect(args.update).not.toHaveProperty('dueAt')
  })
})
