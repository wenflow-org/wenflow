const transaction = jest.fn()
const inboxFindUnique = jest.fn()
const usersFindUnique = jest.fn()
const getActiveForConcepts = jest.fn()
const recordDegradation = jest.fn()
// #94 写入侧稳定键：锚定解析是 memory-trace 域的写入契约，消费侧只调用（此处隔离，专测调用口径与落库）
const mockResolveConceptIdSafe = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    domain_event_inbox: { findUnique: inboxFindUnique },
    users: { findUnique: usersFindUnique },
    // #94：锚定路径读取（事务外）——真实实现读 teaching_sessions，默认给一条有路径的会话
    teaching_sessions: { findUnique: jest.fn(async () => ({ learningPathId: 'path-1' })) },
    $transaction: transaction,
  },
}))

jest.mock('../../memory/memory-trace.service', () => {
  const actual = jest.requireActual('../../memory/memory-trace.service')
  return {
    __esModule: true,
    resolveConceptIdSafe: (...args: unknown[]) => mockResolveConceptIdSafe(...args),
    mapKnowledgeStatusToMastery: actual.mapKnowledgeStatusToMastery,
  }
})

// 默认「未解析出身份」（= 未挂靠）：既有用例行为与引入前逐字一致；clearAllMocks 不清实现，故在模块级设默认
mockResolveConceptIdSafe.mockResolvedValue(null)
// D4-01：默认用户仍存在（各用例按需覆盖为 null 验证早退）
usersFindUnique.mockResolvedValue({ id: 'user-1' })

jest.mock('../misconception-ledger.service', () => ({
  __esModule: true,
  getActiveForConcepts: (...args: unknown[]) => getActiveForConcepts(...args),
}))

jest.mock('../../../skills/degradation-telemetry', () => ({
  __esModule: true,
  recordDegradation: (...args: unknown[]) => recordDegradation(...args),
  degradationCause: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

// M-15：实例模拟钟解析在消费者测试里整体 mock（真实实现会连带拉起 settings/repo 依赖）
const mockResolveUserSimulatedNow = jest.fn()
jest.mock('../../../core/simulation-clock-resolver', () => ({
  __esModule: true,
  resolveUserSimulatedNow: (...args: unknown[]) => mockResolveUserSimulatedNow(...args),
}))

import { mapReviewStatusToRating, ReviewCompletedConsumer } from '../ReviewCompletedConsumer'
import { createDomainEvent } from '../../../events/contracts'
import { getSimulatedAsOf, runWithSimulatedClock } from '../../../core/clock'

describe('mapReviewStatusToRating（复习结果 → FSRS 语义评分映射）', () => {
  it('mastered 满进度 → easy + 0.9', () => {
    expect(mapReviewStatusToRating('mastered', 100)).toEqual({ rating: 'easy', masteryScore: 0.9 })
  })

  it('mastered 未满进度 → good + 0.85', () => {
    expect(mapReviewStatusToRating('mastered', 60)).toEqual({ rating: 'good', masteryScore: 0.85 })
  })

  it('learning（推进但未掌握）→ hard + 按 progress 插值', () => {
    expect(mapReviewStatusToRating('learning', 40)).toEqual({ rating: 'hard', masteryScore: 0.52 })
  })

  it('其他状态（未推进，如 review/pending）→ again + 低分', () => {
    expect(mapReviewStatusToRating('review', 50)).toEqual({ rating: 'again', masteryScore: 0.525 })
    expect(mapReviewStatusToRating('pending', 0)).toEqual({ rating: 'again', masteryScore: 0.2 })
  })
})

/**
 * 稳定键幂等（FIX §5-7）：endSession 失败/二次收束会对同一会话重复入队 review:completed，
 * 两条事件 eventId/occurredAt 不同 → 事件级幂等（consumerId+eventId）拦不住。
 * 消费端按「会话 + 概念」稳定键去重：重复事件对同一概念只应用一次。
 */
describe('ReviewCompletedConsumer 稳定键去重', () => {
  interface Tx {
    domain_event_inbox: { findUnique: jest.Mock; create: jest.Mock }
    teaching_sessions: { findUnique: jest.Mock }
    learner_evidence: { findMany: jest.Mock; create: jest.Mock }
    memory_traces: { findUnique: jest.Mock; upsert: jest.Mock; update: jest.Mock; findMany: jest.Mock; count: jest.Mock }
    learner_projections: { upsert: jest.Mock }
  }

  let tx: Tx

  // 跨调用持久化的最小状态：模拟真实 DB（第一条事件写入后，第二条事件能查到）
  let evidenceStore: Array<{ id: string; userId: string; sessionId: string | null; evidenceKey: string; payload: string }>
  let inboxStore: Set<string>

  interface InboxWhere { consumerId_eventId: { eventId: string } }
  interface InboxCreateData { eventId: string }
  interface EvidenceWhere { userId: string; sessionId: string | null; evidenceKey: string; evidenceType?: string }
  interface EvidenceCreateData { id: string; userId: string; sessionId: string | null; evidenceKey: string; payload: string }

  const buildTx = (): Tx => ({
    domain_event_inbox: {
      findUnique: jest.fn(async ({ where }: { where: InboxWhere }) =>
        inboxStore.has(where.consumerId_eventId.eventId) ? { id: 'receipt' } : null),
      create: jest.fn(async ({ data }: { data: InboxCreateData }) => {
        inboxStore.add(data.eventId)
        return {}
      }),
    },
    teaching_sessions: { findUnique: jest.fn().mockResolvedValue({ learningPathId: 'path-1' }) },
    learner_evidence: {
      // 2026-11-22（外部评审 P1.1）：消费者改用 findMany + payload.reviewAttemptId 判定作答身份
      findMany: jest.fn(async ({ where }: { where: EvidenceWhere }) =>
        evidenceStore.filter((row) => row.userId === where.userId
          && row.sessionId === where.sessionId
          && row.evidenceKey === where.evidenceKey
          && (!where.evidenceType || where.evidenceType === 'review:completed'))),
      create: jest.fn(async ({ data }: { data: EvidenceCreateData }) => {
        evidenceStore.push({
          id: data.id, userId: data.userId, sessionId: data.sessionId, evidenceKey: data.evidenceKey,
          payload: data.payload,
        })
        return {}
      }),
    },
    memory_traces: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    learner_projections: { upsert: jest.fn().mockResolvedValue({}) },
  })

  const event = (id: string, occurredAtMs: number) => createDomainEvent({
    id,
    type: 'review:completed',
    aggregateType: 'review',
    aggregateId: 'ts-1',
    userId: 'user-1',
    source: 'session-finalization',
    occurredAt: new Date(occurredAtMs),
    data: {
      sessionId: 'ts-1',
      mode: 'tutor',
      reviewItems: [{ conceptKey: '光合作用', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' }],
    },
  })

  beforeEach(() => {
    jest.clearAllMocks()
    evidenceStore = []
    inboxStore = new Set()
    tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
    getActiveForConcepts.mockResolvedValue([])
  })

  // 2026-11-22 E2E 实证回归（验证批 #2）：applyReview 原来是 `await withTransaction(...)` 无 return，
  // 生产路径返回值恒为 undefined → retention-probe 的 downgraded = summary.appliedItems > 0 读
  // undefined 抛错、永远报「未降级」。两套单测桩都没覆盖真实返回路径，GUI 走查抓到——
  // 本用例锁住返回值契约：事务回调的汇总必须透传出去。
  it('applyReview 返回 ReviewApplySummary（返回值契约，downgraded 口径依赖它）', async () => {
    const summary = await new ReviewCompletedConsumer().applyReview(event('evt-summary', 1_700_000_000_000))
    expect(summary).toEqual({ totalItems: 1, appliedItems: 1, skippedDuplicateItems: 0, skippedNegativeInterval: 0 })
  })

  it('D4-01：用户已删除 → 早退，不写证据/记忆/投影，也不开事务', async () => {
    usersFindUnique.mockResolvedValueOnce(null)
    const summary = await new ReviewCompletedConsumer().handle(event('evt-deleted', 1_700_000_000_000))

    expect(summary).toEqual({ totalItems: 1, appliedItems: 0, skippedDuplicateItems: 0, skippedNegativeInterval: 0 })
    expect(usersFindUnique).toHaveBeenCalledWith({ where: { id: 'user-1' }, select: { id: true } })
    expect(transaction).not.toHaveBeenCalled()
    expect(tx.learner_evidence.create).not.toHaveBeenCalled()
    expect(tx.memory_traces.upsert).not.toHaveBeenCalled()
  })

  it('首次事件写入证据与 FSRS 痕迹', async () => {
    await new ReviewCompletedConsumer().handle(event('evt-1', 1_700_000_000_000))

    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(1)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)
    expect(tx.learner_evidence.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ evidenceKey: 'review:result:光合作用', sessionId: 'ts-1', pathId: 'path-1' }) })
    )
    expect(tx.domain_event_inbox.create).toHaveBeenCalledTimes(1)
  })

  // B1 / P1-10：learner_evidence.pathId 必须与 memory_traces.pathId 同源（事务内从同一
  // sessionPathId 写入）。概念归并的 attachOriginPaths 按 learner_evidence.pathId 取
  // 归属路径标题（pathTitles）；此前证据行不带 pathId，归属路径永远为空。
  it('learner_evidence.pathId 与 memory_traces.pathId 同源（会话所属路径）', async () => {
    await new ReviewCompletedConsumer().handle(event('evt-path', 1_700_000_000_000))

    const evidenceData = tx.learner_evidence.create.mock.calls[0][0].data
    const traceCreate = tx.memory_traces.upsert.mock.calls[0][0].create
    expect(evidenceData.pathId).toBe('path-1')
    expect(traceCreate.pathId).toBe('path-1')
    expect(evidenceData.sessionId).toBe('ts-1')
  })

  it('FSRS 调度基准 = 事件 occurredAt 而非处理时刻（C4 时钟漏点：模拟日历下 dueAt 不漂移）', async () => {
    // 事件发生在 2023-11-14（固定历史时刻）；若调度误用墙钟，lastSeenAt 会落到处理当天
    await new ReviewCompletedConsumer().handle(event('evt-clock', 1_700_000_000_000))

    const upsert = tx.memory_traces.upsert.mock.calls[0][0]
    expect(upsert.create.lastSeenAt.toISOString()).toBe(new Date(1_700_000_000_000).toISOString())
    expect(upsert.update.lastSeenAt.toISOString()).toBe(new Date(1_700_000_000_000).toISOString())
    // dueAt 从事件时刻起算（首个 good/hard 间隔约 1-5 天量级，必须晚于事件时刻、
    // 且远早于「墙钟 + 间隔」的错误值——用 10 天硬帽把漂移钉死）
    const dueAtMs = upsert.create.dueAt.getTime()
    expect(dueAtMs).toBeGreaterThan(1_700_000_000_000)
    expect(dueAtMs).toBeLessThan(1_700_000_000_000 + 10 * 24 * 3600 * 1000)
  })

  it('同会话同概念的第二个事件（不同 eventId，模拟 end_only 后再 complete_task 二次收束）只应用一次', async () => {
    const consumer = new ReviewCompletedConsumer()
    await consumer.handle(event('evt-1', 1_700_000_000_000))
    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(1)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)

    // 第二条事件：不同 eventId / occurredAt，但同会话同概念——必须被稳定键拦下
    await consumer.handle(event('evt-2', 1_700_000_060_000))

    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(1)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)
    expect(tx.learner_evidence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: 'user-1', sessionId: 'ts-1', evidenceKey: 'review:result:光合作用' }) })
    )
    // 两条事件各自登记收据（事件级幂等仍独立成立）
    expect(tx.domain_event_inbox.create).toHaveBeenCalledTimes(2)
  })

  /**
   * 旧口径钉死（2026-11-22 更新）：不带 reviewAttemptId 的事件（课堂温故/重复收束）
   * 稳定键仍是 (sessionId, conceptKey)——同会话同概念的第二次作答只记一次。
   * 带 reviewAttemptId 的事件（延迟保持探针）走独立身份，见下方探针回归。
   */
  it('同一会话内对同一概念的两次独立作答（同 sessionId+conceptKey）只记一次（旧口径钉死）', async () => {
    const consumer = new ReviewCompletedConsumer()
    // 两次独立作答：不同 eventId、不同 occurredAt、不同结果（learning → mastered）
    await consumer.handle(event('answer-1', 1_700_000_000_000))
    await consumer.handle(createDomainEvent({
      id: 'answer-2',
      type: 'review:completed',
      aggregateType: 'review',
      aggregateId: 'ts-1',
      userId: 'user-1',
      source: 'session-finalization',
      occurredAt: new Date(1_700_000_300_000),
      data: {
        sessionId: 'ts-1',
        mode: 'tutor',
        reviewItems: [{ conceptKey: '光合作用', label: '光合作用', status: 'mastered', progress: 100, masteryScore: 0.9, rating: 'easy' }],
      },
    }))

    // 第二次作答被稳定键拦下：只有第一条（learning/hard）落库
    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(1)
    expect(tx.learner_evidence.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ evidenceKey: 'review:result:光合作用' }) })
    )
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)
  })

  it('不同会话的同名概念各自应用（稳定键按会话分键，不误吞跨会话复习）', async () => {
    const consumer = new ReviewCompletedConsumer()
    await consumer.handle(event('evt-s1', 1_700_000_000_000))
    await consumer.handle(createDomainEvent({
      id: 'evt-s2',
      type: 'review:completed',
      aggregateType: 'review',
      aggregateId: 'ts-2',
      userId: 'user-1',
      source: 'session-finalization',
      occurredAt: new Date(1_700_000_060_000),
      data: {
        sessionId: 'ts-2',
        mode: 'tutor',
        reviewItems: [{ conceptKey: '光合作用', label: '光合作用', status: 'mastered', progress: 100, masteryScore: 0.9, rating: 'easy' }],
      },
    }))

    // 会话不同 → 稳定键不同 → 两次都应用
    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(2)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(2)
  })

  it('概念键按归一口径写入：引号/尾标点不再产生第二条 trace', async () => {
    const quoted = createDomainEvent({
      id: 'evt-quoted',
      type: 'review:completed',
      aggregateType: 'review',
      aggregateId: 'ts-1',
      userId: 'user-1',
      source: 'session-finalization',
      occurredAt: new Date(1_700_000_000_000),
      data: {
        sessionId: 'ts-1',
        mode: 'tutor',
        reviewItems: [{ conceptKey: '「光合作用」。', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' }],
      },
    })

    await new ReviewCompletedConsumer().handle(quoted)

    expect(tx.memory_traces.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId_conceptKey: { userId: 'user-1', conceptKey: '光合作用' } },
    }))
    expect(tx.learner_evidence.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ evidenceKey: 'review:result:光合作用' }),
    }))
  })

  it('历史 raw 键行仍被继续更新，不新建重复行', async () => {
    tx.memory_traces.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'mt-legacy',
        conceptKey: '「光合作用」',
        masteryScore: 0.5,
        extractionCount: 1,
        lastSeenAt: new Date(1_600_000_000_000),
      })

    await new ReviewCompletedConsumer().handle(createDomainEvent({
      id: 'evt-legacy-raw',
      type: 'review:completed',
      aggregateType: 'review',
      aggregateId: 'ts-1',
      userId: 'user-1',
      source: 'session-finalization',
      occurredAt: new Date(1_700_000_000_000),
      data: {
        sessionId: 'ts-1',
        mode: 'tutor',
        reviewItems: [{ conceptKey: '「光合作用」', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' }],
      },
    }))

    expect(tx.memory_traces.findUnique).toHaveBeenNthCalledWith(1, {
      where: { userId_conceptKey: { userId: 'user-1', conceptKey: '光合作用' } },
    })
    expect(tx.memory_traces.findUnique).toHaveBeenNthCalledWith(2, {
      where: { userId_conceptKey: { userId: 'user-1', conceptKey: '「光合作用」' } },
    })
    expect(tx.memory_traces.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'mt-legacy' } }))
    expect(tx.memory_traces.upsert).not.toHaveBeenCalled()
  })

  it('延迟保持探针（带 reviewAttemptId）：同会话同概念已有课堂温故行，探针仍独立应用（外部评审 P1.1）', async () => {
    const consumer = new ReviewCompletedConsumer()
    // 课堂温故先落一行（无 reviewAttemptId）
    await consumer.handle(event('warmup-1', 1_700_000_000_000))
    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(1)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)

    // 48–72h 后探针作答：同会话同概念，但事件带独立作答身份 → 不得被课堂稳定键吞掉
    await consumer.handle(createDomainEvent({
      id: 'probe-evt-1',
      type: 'review:completed',
      aggregateType: 'review',
      aggregateId: 'probe-1',
      userId: 'user-1',
      source: 'retention-probe',
      occurredAt: new Date(1_700_000_000_000 + 48 * 3600 * 1000),
      data: {
        sessionId: 'ts-1',
        mode: 'retention-probe',
        reviewAttemptId: 'probe-1',
        reviewItems: [{ conceptKey: '光合作用', label: '光合作用', status: 'mastered', progress: 90, masteryScore: 0.85, rating: 'good' }],
      },
    }))

    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(2)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(2)
    // 作答身份随证据行留痕（同 evidenceKey 家族内区分课堂温故与探针）
    const probeCreate = tx.learner_evidence.create.mock.calls[1][0]
    expect(JSON.parse(probeCreate.data.payload).reviewAttemptId).toBe('probe-1')
  })

  it('同 reviewAttemptId 的事件重放只应用一次；新探针（新身份）再应用一次', async () => {
    const consumer = new ReviewCompletedConsumer()
    const probeEvent = (eventId: string, attemptId: string, occurredAtMs: number) => createDomainEvent({
      id: eventId,
      type: 'review:completed',
      aggregateType: 'review',
      aggregateId: attemptId,
      userId: 'user-1',
      source: 'retention-probe',
      occurredAt: new Date(occurredAtMs),
      data: {
        sessionId: 'ts-1',
        mode: 'retention-probe',
        reviewAttemptId: attemptId,
        reviewItems: [{ conceptKey: '光合作用', label: '光合作用', status: 'mastered', progress: 90, masteryScore: 0.85, rating: 'good' }],
      },
    })

    const t0 = 1_700_000_000_000 + 48 * 3600 * 1000
    await consumer.handle(probeEvent('probe-evt-a', 'probe-a', t0))
    // 不同 eventId、同一作答身份（模拟同一探针的重复投递）：身份级去重拦下
    await consumer.handle(probeEvent('probe-evt-a-replay', 'probe-a', t0 + 1_000))
    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(1)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)

    // 新探针（新身份）：独立作答再次应用
    await consumer.handle(probeEvent('probe-evt-b', 'probe-b', t0 + 24 * 3600 * 1000))
    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(2)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(2)
  })

  it('已应用过（learner_evidence 已有同会话同概念行）的事件直接跳过，不重复写证据/FSRS', async () => {
    // 预置一条已应用证据（等价于另一进程/更早事件已处理该点）
    evidenceStore.push({ id: 'lev_existing', userId: 'user-1', sessionId: 'ts-1', evidenceKey: 'review:result:光合作用', payload: '{}' })

    await new ReviewCompletedConsumer().handle(event('evt-2', 1_700_000_060_000))

    expect(tx.learner_evidence.create).not.toHaveBeenCalled()
    expect(tx.memory_traces.upsert).not.toHaveBeenCalled()
    // 事件本身仍登记收据（幂等收尾）
    expect(tx.domain_event_inbox.create).toHaveBeenCalledTimes(1)
  })

  it('同一事件内重复的同名概念只处理一次', async () => {
    const dup = createDomainEvent({
      id: 'evt-3',
      type: 'review:completed',
      aggregateType: 'review',
      aggregateId: 'ts-1',
      userId: 'user-1',
      source: 'session-finalization',
      data: {
        sessionId: 'ts-1',
        mode: 'tutor',
        reviewItems: [
          { conceptKey: '光合作用', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' },
          { conceptKey: '光合作用', label: '光合作用', status: 'mastered', progress: 100, masteryScore: 0.9, rating: 'easy' },
        ],
      },
    })

    await new ReviewCompletedConsumer().handle(dup)

    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(1)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)
  })

  it('不同概念各自应用（稳定键按概念分键）', async () => {
    const multi = createDomainEvent({
      id: 'evt-4',
      type: 'review:completed',
      aggregateType: 'review',
      aggregateId: 'ts-1',
      userId: 'user-1',
      source: 'session-finalization',
      data: {
        sessionId: 'ts-1',
        mode: 'tutor',
        reviewItems: [
          { conceptKey: '光合作用', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' },
          { conceptKey: '呼吸作用', label: '呼吸作用', status: 'mastered', progress: 100, masteryScore: 0.9, rating: 'easy' },
        ],
      },
    })

    await new ReviewCompletedConsumer().handle(multi)

    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(2)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(2)
  })

  it('事件级幂等（收据已存在）时不进入稳定键分支', async () => {
    tx.domain_event_inbox.findUnique.mockResolvedValue({ id: 'inbox_existing' })

    await new ReviewCompletedConsumer().handle(event('evt-5', 1_700_000_120_000))

    expect(tx.learner_evidence.findMany).not.toHaveBeenCalled()
    expect(tx.learner_evidence.create).not.toHaveBeenCalled()
    expect(tx.memory_traces.upsert).not.toHaveBeenCalled()
  })
})

/**
 * B2 memory scope 投影写入器（拍板 #14，2026-10-08）：learner_projections 的 memory scope
 * 此前全库 0 行（唯一没有写入器的 scope）——复习事件落账后须写/刷新该学习者的记忆面投影。
 */
describe('ReviewCompletedConsumer memory 投影写入（B2）', () => {
  interface Tx {
    domain_event_inbox: { findUnique: jest.Mock; create: jest.Mock }
    teaching_sessions: { findUnique: jest.Mock }
    learner_evidence: { findFirst: jest.Mock; findMany: jest.Mock; create: jest.Mock }
    memory_traces: { findUnique: jest.Mock; upsert: jest.Mock; update: jest.Mock; findMany: jest.Mock; count: jest.Mock }
    learner_projections: { upsert: jest.Mock }
  }

  const buildTx = (): Tx => ({
    domain_event_inbox: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    teaching_sessions: { findUnique: jest.fn().mockResolvedValue({ learningPathId: 'path-1' }) },
    learner_evidence: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({}) },
    memory_traces: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([
        {
          conceptKey: '光合作用', label: '光合作用', masteryScore: 0.5, stability: 'fragile',
          lastSeenAt: new Date(1_700_000_000_000), dueAt: new Date(1_700_086_400_000),
          extractionCount: 1, fsrsStability: 2.5, fsrsDifficulty: 5.2, fsrsReps: 1, fsrsLapses: 0,
          pathId: 'path-1',
        },
      ]),
      count: jest.fn()
        .mockResolvedValueOnce(7)   // traceCount
        .mockResolvedValueOnce(2),  // dueCount
    },
    learner_projections: { upsert: jest.fn().mockResolvedValue({}) },
  })

  const event = createDomainEvent({
    id: 'evt-mem-1',
    type: 'review:completed',
    aggregateType: 'review',
    aggregateId: 'ts-1',
    userId: 'user-1',
    source: 'session-finalization',
    occurredAt: new Date(1_700_000_060_000),
    data: {
      sessionId: 'ts-1',
      mode: 'review',
      reviewItems: [{ conceptKey: '光合作用', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' }],
    },
  })

  it('复习事件落账后 upsert memory scope 投影（scope/memory、键含 schema 前缀、generatedAt=事件时刻）', async () => {
    const tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
    getActiveForConcepts.mockResolvedValue([])

    await new ReviewCompletedConsumer().handle(event)

    expect(tx.learner_projections.upsert).toHaveBeenCalledTimes(1)
    const call = tx.learner_projections.upsert.mock.calls[0][0]
    expect(call.where.projectionKey).toBe('memory-projection-v1:user-1')
    expect(call.create.scope).toBe('memory')
    expect(call.create.generatedAt.toISOString()).toBe(new Date(1_700_000_060_000).toISOString())
    expect(call.update.generatedAt.toISOString()).toBe(new Date(1_700_000_060_000).toISOString())
    const payload = JSON.parse(call.create.payload)
    expect(payload).toEqual(expect.objectContaining({
      schemaVersion: 'memory-projection-v1',
      traceCount: 7,
      dueCount: 2,
      lastReviewSessionId: 'ts-1',
    }))
    expect(payload.traces[0]).toEqual(expect.objectContaining({
      conceptKey: '光合作用',
      fsrs: { stability: 2.5, difficulty: 5.2, reps: 1, lapses: 0 },
    }))
  })

  // #67 P-42：traceCount=0 时不再 upsert 空投影（读侧无法区分「从未复习」与「复习但无痕迹」）。
  it('没有痕迹时不写空投影，事件照常消费', async () => {
    const tx = buildTx()
    tx.memory_traces.findMany.mockResolvedValue([])
    tx.memory_traces.count.mockReset()
    tx.memory_traces.count.mockResolvedValue(0)
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
    getActiveForConcepts.mockResolvedValue([])

    await new ReviewCompletedConsumer().handle(event)

    expect(tx.learner_projections.upsert).not.toHaveBeenCalled()
    expect(tx.domain_event_inbox.create).toHaveBeenCalledTimes(1)
  })
})

/**
 * #94 写入侧稳定键（2026-10-19）：复习链此前**从不写 conceptId**（复习来源的痕迹长期「未挂靠」）。
 * 现在按 item.kcId 先做锚定（`resolveConceptIdSafe`：先稳定键、未命中回落文本名），
 * 契约与写入主链一致：解析成功 → create 落 conceptId / update 覆盖；
 * 解析失败 → create 落 null、update 不触碰既有值。
 */
describe('ReviewCompletedConsumer kcId 锚定（#94 写入侧稳定键）', () => {
  interface Tx {
    domain_event_inbox: { findUnique: jest.Mock; create: jest.Mock }
    teaching_sessions: { findUnique: jest.Mock }
    learner_evidence: { findFirst: jest.Mock; findMany: jest.Mock; create: jest.Mock }
    memory_traces: { findUnique: jest.Mock; upsert: jest.Mock; update: jest.Mock; findMany: jest.Mock; count: jest.Mock }
    learner_projections: { upsert: jest.Mock }
  }

  const buildTx = (): Tx => ({
    domain_event_inbox: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    teaching_sessions: { findUnique: jest.fn().mockResolvedValue({ learningPathId: 'path-1' }) },
    learner_evidence: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({}) },
    memory_traces: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    learner_projections: { upsert: jest.fn().mockResolvedValue({}) },
  })

  const eventWith = (reviewItems: unknown[]) => createDomainEvent({
    id: 'evt-kc-1',
    type: 'review:completed',
    aggregateType: 'review',
    aggregateId: 'ts-1',
    userId: 'user-1',
    source: 'session-finalization',
    occurredAt: new Date(1_700_000_000_000),
    data: { sessionId: 'ts-1', mode: 'review', reviewItems },
  })

  beforeEach(() => {
    jest.clearAllMocks()
    // clearAllMocks 不清实现：显式回默认「未解析出身份」（各用例再按需覆盖）
    mockResolveConceptIdSafe.mockResolvedValue(null)
    getActiveForConcepts.mockResolvedValue([])
  })

  it('有 kcId：按 (路径, kcId) 锚定解析，命中的身份写进痕迹（create 与 update 都覆盖）', async () => {
    const tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
    getActiveForConcepts.mockResolvedValue([])
    mockResolveConceptIdSafe.mockResolvedValue('cpt_kc_1')

    await new ReviewCompletedConsumer().handle(eventWith([
      { conceptKey: '光合作用', kcId: 'kc-1a', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' },
    ]))

    // 锚定口径：路径 + kcId 原样传给写入域（未命中回落由该函数内部保证）
    expect(mockResolveConceptIdSafe).toHaveBeenCalledWith('user-1', '光合作用', 'path-1', 'kc-1a')
    const upsert = tx.memory_traces.upsert.mock.calls[0][0]
    expect(upsert.create.conceptId).toBe('cpt_kc_1')
    expect(upsert.update.conceptId).toBe('cpt_kc_1')
    // 稳定键随证据留痕（可回溯）
    const payload = JSON.parse(tx.learner_evidence.create.mock.calls[0][0].data.payload)
    expect(payload.kcId).toBe('kc-1a')
  })

  it('无 kcId：照旧不锚定（kcId 传 null 交写入域回落文本名），痕迹落「未挂靠」', async () => {
    const tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
    getActiveForConcepts.mockResolvedValue([])
    // 回落语义在写入域内部（resolveConceptIdSafe 的文本名分支）：此处返回其回落结果
    mockResolveConceptIdSafe.mockResolvedValue('cpt_by_name')

    await new ReviewCompletedConsumer().handle(eventWith([
      { conceptKey: '光合作用', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' },
    ]))

    expect(mockResolveConceptIdSafe).toHaveBeenCalledWith('user-1', '光合作用', 'path-1', null)
    const upsert = tx.memory_traces.upsert.mock.calls[0][0]
    expect(upsert.create.conceptId).toBe('cpt_by_name')
  })

  it('未解析出身份（注册表故障）：create 落 null（未挂靠）、update 不触碰既有 conceptId', async () => {
    const tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
    getActiveForConcepts.mockResolvedValue([])
    mockResolveConceptIdSafe.mockResolvedValue(null)

    await new ReviewCompletedConsumer().handle(eventWith([
      { conceptKey: '光合作用', kcId: 'kc-1a', label: '光合作用', status: 'mastered', progress: 100, masteryScore: 0.9, rating: 'easy' },
    ]))

    const upsert = tx.memory_traces.upsert.mock.calls[0][0]
    expect(upsert.create.conceptId).toBeNull()
    expect(upsert.update).not.toHaveProperty('conceptId')
  })

  it('会话路径读失败：本次禁用锚定（宁缺勿错，不拿无路径键凭空建第二个身份），复习照常落库', async () => {
    const prismaMock = jest.requireMock('../../../config/database').default as {
      teaching_sessions: { findUnique: jest.Mock };
    }
    prismaMock.teaching_sessions.findUnique.mockRejectedValueOnce(new Error('db locked'))
    const tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
    getActiveForConcepts.mockResolvedValue([])
    mockResolveConceptIdSafe.mockResolvedValue('cpt_never')

    await new ReviewCompletedConsumer().handle(eventWith([
      { conceptKey: '光合作用', kcId: 'kc-1a', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' },
    ]))

    expect(mockResolveConceptIdSafe).not.toHaveBeenCalled()
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)
    expect(tx.memory_traces.upsert.mock.calls[0][0].create.conceptId).toBeNull()
  })
})

/**
 * M-15（2026-10-29 夜间审计）：消费者跑在 outbox worker 后台上文，此前无模拟钟 ALS。
 * 消费者自身按 event.occurredAt 落库（C4 纪律，上方用例已钉），绑钟是给消费链内
 * 任何 now 类读取用的上下文保障；未启用日期模拟的实例行为零变化。
 */
describe('ReviewCompletedConsumer 模拟钟绑定（M-15）', () => {
  interface Tx {
    domain_event_inbox: { findUnique: jest.Mock; create: jest.Mock }
    teaching_sessions: { findUnique: jest.Mock }
    learner_evidence: { findFirst: jest.Mock; findMany: jest.Mock; create: jest.Mock }
    memory_traces: { findUnique: jest.Mock; upsert: jest.Mock; update: jest.Mock; findMany: jest.Mock; count: jest.Mock }
    learner_projections: { upsert: jest.Mock }
  }

  const buildTx = (): Tx => ({
    domain_event_inbox: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    teaching_sessions: { findUnique: jest.fn().mockResolvedValue({ learningPathId: 'path-1' }) },
    learner_evidence: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({}) },
    memory_traces: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockImplementation(async () => {
        // 捕获写库时点所处 ALS 上下文（模拟钟绑定行为直接可观测点）
        capturedAsOf.push(getSimulatedAsOf())
        return {}
      }),
      findMany: jest.fn().mockResolvedValue([{ conceptKey: '光合作用' }]),
      update: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(1),
    },
    learner_projections: { upsert: jest.fn().mockResolvedValue({}) },
  })

  let capturedAsOf: Array<Date | null>
  let tx: Tx

  const clockEvent = () => createDomainEvent({
    id: 'evt-m15',
    type: 'review:completed',
    aggregateType: 'review',
    aggregateId: 'ts-1',
    userId: 'user-1',
    source: 'session-finalization',
    occurredAt: new Date(1_700_000_000_000),
    data: {
      sessionId: 'ts-1',
      mode: 'tutor',
      reviewItems: [{ conceptKey: '光合作用', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' }],
    },
  })

  beforeEach(() => {
    jest.clearAllMocks()
    mockResolveConceptIdSafe.mockResolvedValue(null)
    getActiveForConcepts.mockResolvedValue([])
    capturedAsOf = []
    tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
  })

  it('实例启用日期模拟 → 消费链在实例模拟钟上下文内执行', async () => {
    mockResolveUserSimulatedNow.mockResolvedValue(new Date('2026-10-03T15:59:59.999Z'))

    await new ReviewCompletedConsumer().handle(clockEvent())

    expect(mockResolveUserSimulatedNow).toHaveBeenCalledWith('user-1')
    expect(capturedAsOf.length).toBeGreaterThan(0)
    for (const asOf of capturedAsOf) {
      expect(asOf?.toISOString()).toBe('2026-10-03T15:59:59.999Z')
    }
  })

  it('未启用日期模拟（解析 null）→ 不建模拟钟上下文（真实墙钟行为零变化），落库照常', async () => {
    mockResolveUserSimulatedNow.mockResolvedValue(null)

    await new ReviewCompletedConsumer().handle(clockEvent())

    expect(capturedAsOf.length).toBeGreaterThan(0)
    for (const asOf of capturedAsOf) {
      expect(asOf).toBeNull()
    }
    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(1)
    expect(tx.memory_traces.upsert).toHaveBeenCalledTimes(1)
  })

  it('已在模拟钟上下文内 → 不覆盖外层绑定', async () => {
    mockResolveUserSimulatedNow.mockResolvedValue(new Date('2026-10-03T15:59:59.999Z'))

    await runWithSimulatedClock(new Date('2025-01-01T00:00:00.000Z'), () =>
      new ReviewCompletedConsumer().handle(clockEvent()))

    expect(mockResolveUserSimulatedNow).not.toHaveBeenCalled()
    for (const asOf of capturedAsOf) {
      expect(asOf?.toISOString()).toBe('2025-01-01T00:00:00.000Z')
    }
  })
})

/**
 * #158：复习落库 stability 与课内 canonical 映射同口径。
 * 旧口径「没到 mastered 一律 fragile」会让一次「复习了但只到 hard」（status=learning）直接
 * 绕过 LearnerKnowledgeMemoryService 的脆弱证据门（extractionCount≥3 且已过 7 天），
 * 把「刚学一半」判成 fragile。新口径：learning→developing；只有真未答出（rating=again）才 fragile。
 */
describe('ReviewCompletedConsumer · 复习 stability 映射（#158）', () => {
  interface Tx {
    domain_event_inbox: { findUnique: jest.Mock; create: jest.Mock }
    teaching_sessions: { findUnique: jest.Mock }
    learner_evidence: { findFirst: jest.Mock; findMany: jest.Mock; create: jest.Mock }
    memory_traces: { findUnique: jest.Mock; upsert: jest.Mock; update: jest.Mock; findMany: jest.Mock; count: jest.Mock }
    learner_projections: { upsert: jest.Mock }
  }

  const buildTx = (): Tx => ({
    domain_event_inbox: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    teaching_sessions: { findUnique: jest.fn().mockResolvedValue({ learningPathId: 'path-1' }) },
    learner_evidence: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({}) },
    memory_traces: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    learner_projections: { upsert: jest.fn().mockResolvedValue({}) },
  })

  const eventWith = (reviewItems: unknown[]) => createDomainEvent({
    id: 'evt-158',
    type: 'review:completed',
    aggregateType: 'review',
    aggregateId: 'ts-1',
    userId: 'user-1',
    source: 'session-finalization',
    occurredAt: new Date(1_700_000_000_000),
    data: { sessionId: 'ts-1', mode: 'review', reviewItems },
  })

  beforeEach(() => {
    jest.clearAllMocks()
    mockResolveConceptIdSafe.mockResolvedValue(null)
    getActiveForConcepts.mockResolvedValue([])
  })

  it('复习一次、rating=hard、未到 mastered → 写 developing（不再直接 fragile）', async () => {
    const tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))

    await new ReviewCompletedConsumer().handle(eventWith([
      { conceptKey: '光合作用', label: '光合作用', status: 'learning', progress: 40, masteryScore: 0.5, rating: 'hard' },
    ]))

    const upsert = tx.memory_traces.upsert.mock.calls[0][0]
    expect(upsert.create.stability).toBe('developing')
    expect(upsert.update.stability).toBe('developing')
  })

  it('复习判定 mastered → stable；本次未答出（rating=again）→ 维持 fragile', async () => {
    const tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))

    await new ReviewCompletedConsumer().handle(eventWith([
      { conceptKey: '光合作用', label: '光合作用', status: 'mastered', progress: 100, masteryScore: 0.9, rating: 'easy' },
      { conceptKey: '呼吸作用', label: '呼吸作用', status: 'not-recalled', progress: 0, masteryScore: 0.5, rating: 'again' },
    ]))

    const calls = tx.memory_traces.upsert.mock.calls.map((call) => call[0])
    const mastered = calls.find((call) => call.create.conceptKey === '光合作用')
    const again = calls.find((call) => call.create.conceptKey === '呼吸作用')
    expect(mastered.create.stability).toBe('stable')
    expect(again.create.stability).toBe('fragile')
  })

  it('同一事件内前 40 字符相同的两个长 conceptKey 生成不碰撞的证据 id', async () => {
    const tx = buildTx()
    transaction.mockImplementation(async (callback: (client: Tx) => Promise<unknown>) => callback(tx))
    const sharedPrefix = 'A'.repeat(45)
    const key1 = `${sharedPrefix}-variant-one`
    const key2 = `${sharedPrefix}-variant-two`

    await new ReviewCompletedConsumer().handle(eventWith([
      { conceptKey: key1, label: key1, status: 'mastered', progress: 100, masteryScore: 0.9, rating: 'good' },
      { conceptKey: key2, label: key2, status: 'mastered', progress: 100, masteryScore: 0.9, rating: 'good' },
    ]))

    expect(tx.learner_evidence.create).toHaveBeenCalledTimes(2)
    const id1 = tx.learner_evidence.create.mock.calls[0][0].data.id
    const id2 = tx.learner_evidence.create.mock.calls[1][0].data.id
    expect(id1).not.toBe(id2)
  })
})
