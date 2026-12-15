/**
 * Admin · 记忆与复习观测（GET /memory-review、GET /:userId、POST /:userId/recompute）
 *
 * 覆盖：
 * - 权限：非管理员 403（三个入口）
 * - 总览：按痕迹倒序 + 到期计数（口径与 review-plan 一致：extractionCount > 0）+ 审计汇总 + 虚拟学习者排除
 * - 明细：同族重复分组（size > 1 = 「过多过杂」证据）+ 到期预览按记忆强度升序
 * - 重新观察：只走 observe + force，不暴露执行
 */

export {}

type RouteHandler = (...args: unknown[]) => unknown

interface ReviewUserRow {
  userId: string
  [key: string]: unknown
}

interface ReviewDuePreviewRow {
  conceptKey: string
  retention: number
  [key: string]: unknown
}

interface ReviewViewData {
  users: ReviewUserRow[]
  totals: {
    fragmentation: { duplicateLabelRatio: number; [key: string]: unknown }
    [key: string]: unknown
  }
  sort: { key: string; order: string }
  summary: Record<string, unknown>
  duePreview: ReviewDuePreviewRow[]
  duplicatedFamilies: Array<Record<string, unknown>>
  reviewPlan: { backlogCount: number; relearnSuggestions: unknown[] }
  audit: { mode?: string } | null
  fragmentation: Record<string, unknown>
  dueSort: { key: string; order: string }
  appliedMerges: {
    rollbackable: Array<Record<string, unknown>>
    rolledBack: Array<Record<string, unknown>>
    legacyWindowOnly: Array<Record<string, unknown>>
  }
  appliedAliasMerges: {
    rollbackable: Array<Record<string, unknown>>
  }
  proposals: Array<Record<string, unknown>>
  rejected: unknown
  nodes: Array<Record<string, unknown>>
  meta: { nodeCount: number }
  applied: number
  skipped: unknown[]
  rolledBack: number
  [key: string]: unknown
}

interface ReviewResponseBody {
  data: ReviewViewData
}

interface MockResponse {
  statusCode: number
  body: ReviewResponseBody
  status(code: number): MockResponse
  json(payload: unknown): MockResponse
}

const usersFindUnique = jest.fn()
const usersFindMany = jest.fn()
const tracesGroupBy = jest.fn()
const tracesFindMany = jest.fn()
const projectionsFindMany = jest.fn()
const evidenceFindMany = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    users: { findUnique: usersFindUnique, findMany: usersFindMany },
    memory_traces: { groupBy: tracesGroupBy, findMany: tracesFindMany },
    learner_projections: { findMany: projectionsFindMany },
    learner_evidence: { findMany: evidenceFindMany },
  },
}))

jest.mock('../../../middleware/auth.middleware', () => ({ authMiddleware: jest.fn() }))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}))

const buildReviewPlan = jest.fn()
jest.mock('../../../services/memory/review-plan.service', () => ({
  reviewPlanService: { buildReviewPlan: (...args: unknown[]) => buildReviewPlan(...args) },
}))

const getAudit = jest.fn()
const consolidate = jest.fn()
const applyProposals = jest.fn()
const rollbackMerge = jest.fn()
const listAppliedMerges = jest.fn()
const listAppliedAliasMerges = jest.fn()
const listCandidates = jest.fn()
const applyConfirmed = jest.fn()
const rejectProposals = jest.fn()
jest.mock('../../../services/learner/ConceptConsolidatorService', () => ({
  CONSOLIDATION_AUDIT_PROJECTION_SCOPE: 'concept-consolidation',
  MERGE_RECORD_EVIDENCE_TYPE: 'concept:merge:applied',
  parseMergeRecord: (payload: string | null) => {
    if (!payload) return null
    try { return JSON.parse(payload) } catch { return null }
  },
  classifyProposals: (proposals: Array<Record<string, unknown>> | null | undefined) => (proposals ?? []).map((p) => ({ ...p, track: 'review' })),
  // 路由读侧的 computeFragmentationMetrics（repo，未 mock）依赖这个纯函数：
  // 给一个与实现同语义的替身（normalizeConceptKey + 小写/全半角折叠/去空白）
  conceptFormKey: (raw: unknown) => {
    let s = String(raw ?? '').trim().replace(/\s+/g, ' ').replace(/[「」『』"'“”‘’]/g, '')
    const colon = s.search(/[：:]/)
    if (colon >= 4) s = s.slice(0, colon)
    s = s.replace(/[。．.，,、；;！!？?~～\-—…\s]+$/g, '')
    return s.toLowerCase().replace(/[\uFF01-\uFF5E]/g, (ch: string) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/\s+/g, '')
  },
  conceptConsolidatorService: {
    getAudit: (...args: unknown[]) => getAudit(...args),
    consolidate: (...args: unknown[]) => consolidate(...args),
    applyProposals: (...args: unknown[]) => applyProposals(...args),
    rollbackMerge: (...args: unknown[]) => rollbackMerge(...args),
    listAppliedMerges: (...args: unknown[]) => listAppliedMerges(...args),
    listAppliedAliasMerges: (...args: unknown[]) => listAppliedAliasMerges(...args),
    listCandidates: (...args: unknown[]) => listCandidates(...args),
    applyConfirmed: (...args: unknown[]) => applyConfirmed(...args),
    rejectProposals: (...args: unknown[]) => rejectProposals(...args),
  },
}))

jest.mock('../../../services/learner/concept-graph.service', () => ({
  conceptGraphService: { buildGraphView: jest.fn() },
}))

import memoryReviewRouter from '../memory-review'
import { conceptGraphService } from '../../../services/learner/concept-graph.service'
import { toErrorPayload } from '../../../core/app-error'

const mergeRecord = (over: Record<string, unknown> = {}) => ({
  mergeId: 'mrg_1', canonical: '离开前翻页立好', aliases: ['离开前翻页立好：动作先于评价'],
  winnerId: 'r1', mergedFields: {}, winnerBefore: { id: 'r1' }, deletedRows: [{ id: 'r2', conceptKey: 'b' }],
  appliedAt: '2026-09-15T00:00:00Z', rolledBackAt: null, ...over,
})

interface RouteLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean>
    stack: Array<{ handle: RouteHandler }>
  }
}

function getRouteHandler(router: unknown, path: string, method: string): RouteHandler {
  const layer = (router as { stack: RouteLayer[] }).stack.find(
    (item) => item.route?.path === path && item.route?.methods?.[method]
  )
  if (!layer || !layer.route) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`)
  return layer.route.stack[layer.route.stack.length - 1].handle
}

function createResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: undefined as unknown as ReviewResponseBody,
    status: jest.fn((code: number) => {
      res.statusCode = code
      return res
    }),
    json: jest.fn((payload: unknown) => {
      res.body = payload as ReviewResponseBody
      return res
    }),
  }
  return res
}

async function run(handler: RouteHandler, req: unknown): Promise<MockResponse> {
  const res = createResponse()
  const next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false)
      res.status(payload.status).json(payload.body)
    }
  }
  await handler(req, res, next)
  return res
}

const adminReq = { user: { userId: 'admin-1' }, query: {}, params: {} }

const auditPayload = {
  mode: 'observe',
  generatedAt: '2026-09-15T10:00:00.000Z',
  stats: { candidates: 12, proposed: 4, autoApplicable: 2, applied: 0, deleted: 0 },
  ambiguous: [{ a: 'x', b: 'y', reason: 'r' }],
  dropCandidates: [],
  proposals: [],
  appliedMerges: [],
}

beforeEach(() => {
  jest.clearAllMocks()
  usersFindUnique.mockResolvedValue({ isAdmin: true })
  // 缺省：没有按次留档凭据、没有审计（各用例按需覆盖）
  // tracesFindMany 缺省空数组：总览的「薄弱项/平均强度/最近复习」三列读数走
  // findTracesForStrengthAgg → memory_traces.findMany（b7b21d41 新增），不设桩会 undefined 不可迭代
  tracesFindMany.mockResolvedValue([])
  evidenceFindMany.mockResolvedValue([])
  projectionsFindMany.mockResolvedValue([])
  listAppliedMerges.mockResolvedValue([])
  listAppliedAliasMerges.mockResolvedValue([])
  listCandidates.mockResolvedValue(null)
  applyConfirmed.mockResolvedValue({ applied: 0, skipped: [], merges: [], drops: [], audit: null })
  rejectProposals.mockResolvedValue({ rejected: 0, skipped: [], audit: null })
  ;(conceptGraphService.buildGraphView as jest.Mock).mockResolvedValue({
    nodes: [{ id: 'cpt_1', label: '分组键唯一性', level: 'concept', taxonomy: null, masteryScore: 0.4, stability: 'fragile', extractionCount: 3, lastSeenAt: null }],
    edges: [],
    meta: { nodeCount: 1, edgeCount: 0, totalConcepts: 1, totalEdges: 0, truncated: false },
  })
})

describe('权限', () => {
  it('非管理员访问三个入口都 403', async () => {
    usersFindUnique.mockResolvedValue({ isAdmin: false })
    const list = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq })
    expect(list.statusCode).toBe(403)
    const detail = await run(getRouteHandler(memoryReviewRouter, '/:userId', 'get'), { ...adminReq, params: { userId: 'u1' } })
    expect(detail.statusCode).toBe(403)
    const recompute = await run(getRouteHandler(memoryReviewRouter, '/:userId/recompute', 'post'), { ...adminReq, params: { userId: 'u1' } })
    expect(recompute.statusCode).toBe(403)
  })
})

describe('总览', () => {
  it('按痕迹倒序 + 到期口径 + 审计汇总 + 只排除虚拟学习者（测试账号照常计入）+ 碎片率口径', async () => {
    usersFindMany
      // 第 1 次：虚拟学习者 id 清单（默认口径只排除虚拟；测试账号是普通账号，只是行内备注）
      .mockResolvedValueOnce([
        { id: 'virtual-1', name: '虚拟甲', email: 'virtual_a@test.local', isVirtualLearner: true },
      ])
      // 第 2 次：展示行
      .mockResolvedValueOnce([
        { id: 'u1', name: '小明', email: 'a@b.c', isVirtualLearner: false },
        { id: 'u2', name: '小红', email: 'd@e.f', isVirtualLearner: false },
      ])
    tracesGroupBy
      .mockResolvedValueOnce([
        { userId: 'u1', _count: { _all: 20 } },
        { userId: 'u2', _count: { _all: 5 } },
      ])
      .mockResolvedValueOnce([{ userId: 'u1', _count: { _all: 9 } }])
      // outlet(D)：未挂靠散键（conceptId 为空）跨用户计数
      .mockResolvedValueOnce([{ userId: 'u1', _count: { _all: 4 } }])
    projectionsFindMany.mockResolvedValue([
      { userId: 'u1', payload: JSON.stringify(auditPayload), generatedAt: new Date('2026-09-15T10:00:00Z') },
      { userId: 'u2', payload: '{bad json', generatedAt: new Date('2026-09-15T09:00:00Z') },
    ])

    const res = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq })
    const body = res.body.data

    expect(body.users.map((row) => row.userId)).toEqual(['u1', 'u2'])
    expect(body.users[0]).toMatchObject({ name: '小明', traces: 20, due: 9 })
    expect(body.users[0].audit).toMatchObject({ proposed: 4, autoApplicable: 2, ambiguous: 1, applied: 0, deleted: 0 })
    expect(body.users[1].audit).toBeNull() // 脏 payload 不影响其它行
    expect(body.totals).toMatchObject({ users: 2, traces: 25, due: 9, usersWithAudit: 2, proposed: 4 })
    // outlet(D)：跨用户合计只暴露可全量聚合的两个口径
    expect(body.totals).toMatchObject({ pendingReview: 1, unattachedScatterKeys: 4 })
    expect(body.users[0].pendingReviewQueueDepth).toBe(1)   // 0 proposals + 1 ambiguous + 0 drops
    expect(body.users[1].pendingReviewQueueDepth).toBe(0)

    // 到期口径：dueAt <= now 且 extractionCount > 0（与复习队列一致，排除 kt-estimate 孤儿）
    const dueCall = tracesGroupBy.mock.calls[1][0]
    expect(dueCall.where.extractionCount).toEqual({ gt: 0 })
    expect(dueCall.where.dueAt.lte).toBeInstanceOf(Date)
    // 默认口径排除清单＝只有虚拟学习者（2026-10-21 拍板：测试账号照常计入）
    expect(tracesGroupBy.mock.calls[0][0].where.userId).toEqual({ notIn: ['virtual-1'] })
  })

  it('碎片率与分页无关（2026-10-28 数据审计：duplicateLabelRatio 此前随 limit 变化 0↔0.12）', async () => {
    const trace = (userId: string, conceptKey: string) => ({
      userId, conceptKey, label: conceptKey, conceptId: 'cpt-x', masteryScore: 0.6,
      extractionCount: 3, lastSeenAt: new Date(), dueAt: null,
      fsrsStability: null, fsrsDifficulty: null, fsrsLapses: null, fsrsReps: null,
    })
    // u1 一条独立痕迹；u3 两条同族（重复）痕迹 —— 重复全在「页外用户」上，
    // 旧实现只聚合当前页（limit=2 时 u3 不在页内）→ 比率被低估成 0
    const pageRows = [trace('u1', '独立概念')]
    const offPageRows = [trace('u3', '同族概念'), trace('u3', '同族概念')]
    const allRows = [...pageRows, ...offPageRows]

    usersFindMany
      .mockResolvedValueOnce([]) // 虚拟 id 列表
      .mockResolvedValueOnce([
        { id: 'u1', name: '甲' }, { id: 'u2', name: '乙' }, { id: 'u3', name: '丙' },
      ])
    tracesGroupBy
      .mockResolvedValueOnce([
        { userId: 'u1', _count: { _all: 1 } },
        { userId: 'u2', _count: { _all: 1 } },
        { userId: 'u3', _count: { _all: 2 } },
      ])
      .mockResolvedValueOnce([])   // due 计数
      .mockResolvedValueOnce([])   // 未挂靠散键
    // limit=2：页内（u1,u2）先取一次，补页外（u3）再取一次
    tracesFindMany
      .mockResolvedValueOnce(pageRows)
      .mockResolvedValueOnce(offPageRows)

    const paged = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq, query: { limit: '2' } })
    const pagedRatio = paged.body.data.totals.fragmentation.duplicateLabelRatio
    // 3 行中 2 行同族 → 0.67；旧实现（只算页内）会得 0
    expect(pagedRatio).toBe(0.67)

    // 同一份数据、limit 覆盖全部用户 → 单次取数，比率必须一致
    usersFindMany.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: 'u1', name: '甲' }, { id: 'u2', name: '乙' }, { id: 'u3', name: '丙' },
    ])
    tracesGroupBy.mockReset().mockResolvedValueOnce([
      { userId: 'u1', _count: { _all: 1 } },
      { userId: 'u2', _count: { _all: 1 } },
      { userId: 'u3', _count: { _all: 2 } },
    ]).mockResolvedValueOnce([]).mockResolvedValueOnce([])
    tracesFindMany.mockReset().mockResolvedValue(allRows)
    const full = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq, query: { limit: '50' } })
    expect(full.body.data.totals.fragmentation.duplicateLabelRatio).toBe(pagedRatio)
  })
  /* 2026-11-02 P1-5：审计投影是全库取的，虚拟学习者的也在里面；若人数照投影条数算，
     默认视图里一个真实用户都没被观察过时 usersWithAudit 仍 > 0，前端就把「需人工确认」
     印成 0（读作「看过、很干净」）而不是「—」（还没观察）。实测 dev-sim/dev-cap 正是这种形态：
     concept-consolidation 投影只挂在虚拟学习者上，真实用户只有痕迹。 */
  it('审计投影只属于虚拟学习者时：默认视图没人被观察过 → usersWithAudit 计 0', async () => {
    usersFindMany
      .mockResolvedValueOnce([
        { id: 'virtual-1', name: '虚拟甲', email: 'virtual_a@test.local', isVirtualLearner: true },
      ])
      .mockResolvedValueOnce([{ id: 'u1', name: '小明', email: 'a@b.c', isVirtualLearner: false }])
    tracesGroupBy
      .mockResolvedValueOnce([{ userId: 'u1', _count: { _all: 3 } }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
    projectionsFindMany.mockResolvedValue([
      { userId: 'virtual-1', payload: JSON.stringify(auditPayload), generatedAt: new Date('2026-09-15T10:00:00Z') },
    ])

    const res = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq })
    expect(res.body.data.totals).toMatchObject({ users: 1, traces: 3, usersWithAudit: 0, proposed: 0 })
    // 视图外的审计不挂到任何展示行上
    expect(res.body.data.users[0].audit).toBeNull()
  })
})

describe('总览排序（2026-10-18：跨用户 5 列缺排序）', () => {
  /** 每次重置默认桩再按调用顺序补 once：users.findMany 第 1 次是虚拟 id 列表，第 2 次才是展示行 */
  function queueBase() {
    usersFindMany.mockReset()
    tracesGroupBy.mockReset()
    tracesFindMany.mockReset()
    usersFindMany.mockResolvedValue([])
    tracesGroupBy.mockResolvedValue([])
    tracesFindMany.mockResolvedValue([])
  }

  it('traces 升序：切片前排序 + 回显 sort；非法键回落 due/desc', async () => {
    queueBase()
    usersFindMany
      .mockResolvedValueOnce([]) // 虚拟 id 列表
      .mockResolvedValueOnce([
        { id: 'u1', name: '小明' }, { id: 'u2', name: '小红' }, { id: 'u3', name: '小刚' },
      ])
    tracesGroupBy
      .mockResolvedValueOnce([
        { userId: 'u1', _count: { _all: 20 } },
        { userId: 'u2', _count: { _all: 5 } },
        { userId: 'u3', _count: { _all: 10 } },
      ])
      .mockResolvedValueOnce([{ userId: 'u1', _count: { _all: 9 } }])

    const res = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq, query: { sort: 'traces', order: 'asc' } })
    const body = res.body.data
    expect(body.users.map((row) => row.userId)).toEqual(['u2', 'u3', 'u1'])
    expect(body.sort).toEqual({ key: 'traces', order: 'asc' })

    const bad = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq, query: { sort: 'oops', order: 'sideways' } })
    expect(bad.body.data.sort).toEqual({ key: 'due', order: 'desc' })
  })

  it('name 升序：全量用户名先加载再切片（中文按 zh 排序）', async () => {
    queueBase()
    usersFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'u1', name: '张伟' }, { id: 'u2', name: '阿花' }, { id: 'u3', name: '小明' },
      ])
    tracesGroupBy.mockResolvedValueOnce([
      { userId: 'u1', _count: { _all: 1 } },
      { userId: 'u2', _count: { _all: 1 } },
      { userId: 'u3', _count: { _all: 1 } },
    ])

    const res = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq, query: { sort: 'name', order: 'asc' } })
    expect(res.body.data.users.map((row) => row.userId)).toEqual(['u2', 'u3', 'u1'])
    expect(res.body.data.sort).toEqual({ key: 'name', order: 'asc' })
    // 展示行复用排序阶段取到的用户（不重复查一遍用户表）：虚拟列表 + 全量排序各一次
    expect(usersFindMany).toHaveBeenCalledTimes(2)
  })

  it('归并候选 / 散键也可排序（2026-10-23 从 KPI 下沉到列）', async () => {
    queueBase()
    usersFindMany.mockResolvedValue([])
    tracesGroupBy.mockResolvedValueOnce([
      { userId: 'u1', _count: { _all: 5 } },
      { userId: 'u2', _count: { _all: 5 } },
    ])
    // u2 提案更多；u1 散键更多
    projectionsFindMany.mockResolvedValue([
      { userId: 'u1', payload: JSON.stringify(auditPayload), generatedAt: new Date() },
      {
        userId: 'u2',
        payload: JSON.stringify({ ...auditPayload, stats: { ...auditPayload.stats, proposed: 9 } }),
        generatedAt: new Date(),
      },
    ])
    const byProposed = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq, query: { sort: 'proposed', order: 'desc' } })
    expect(byProposed.body.data.users.map((r) => r.userId)).toEqual(['u2', 'u1'])
    expect(byProposed.body.data.sort).toEqual({ key: 'proposed', order: 'desc' })

    const byScatter = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq, query: { sort: 'scatter', order: 'desc' } })
    expect(byScatter.body.data.sort).toEqual({ key: 'scatter', order: 'desc' })
  })

  it('lastReviewed 降序：按最近复习时间排，从未复习的（null）恒在末尾', async () => {
    queueBase()
    usersFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: 'u1', name: 'A' }, { id: 'u2', name: 'B' }, { id: 'u3', name: 'C' },
    ])
    tracesGroupBy.mockResolvedValueOnce([
      { userId: 'u1', _count: { _all: 3 } },
      { userId: 'u2', _count: { _all: 3 } },
      { userId: 'u3', _count: { _all: 3 } },
    ])
    const trace = (userId: string, lastSeenAt: Date | null) => ({
      userId, conceptKey: 'k', label: 'k', conceptId: null, masteryScore: 0.6, extractionCount: 3,
      lastSeenAt, fsrsStability: null, fsrsDifficulty: null, fsrsLapses: null, fsrsReps: null,
    })
    tracesFindMany.mockResolvedValue([
      trace('u1', new Date('2026-10-01T00:00:00Z')),
      trace('u2', new Date('2026-10-05T00:00:00Z')),
      trace('u3', null),
    ])

    const res = await run(getRouteHandler(memoryReviewRouter, '/', 'get'), { ...adminReq, query: { sort: 'lastReviewed', order: 'desc' } })
    expect(res.body.data.users.map((row) => row.userId)).toEqual(['u2', 'u1', 'u3'])
  })
})

describe('单用户明细', () => {
  it('同族重复分组 + 到期预览按记忆强度升序 + 温故计划', async () => {
    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (
      args?.select?.isAdmin ? { isAdmin: true } : { id: 'u1', name: '小明', email: null, isVirtualLearner: false }
    ))
    buildReviewPlan.mockResolvedValue({
      items: [{ conceptKey: '离开前翻页立好', label: '离开前翻页立好', retention: 0.4, reason: 'below-threshold', load: 1, loadFactors: [], originPathTitle: null }],
      budget: 2,
      usedLoad: 1,
      backlogCount: 7,
      successRate: 0.6,
      relearnSuggestions: [{ conceptKey: '老卡点', label: '老卡点', consecutiveAgain: 3 }],
    })
    const now = new Date()
    tracesFindMany.mockResolvedValue([
      // 同族两条（归一化后同键）
      { conceptKey: '离开前翻页立好', label: 'A', source: 'derived', masteryScore: 0.6, extractionCount: 7, lastSeenAt: now, dueAt: new Date(now.getTime() - 1000), fsrsStability: null, fsrsDifficulty: null },
      { conceptKey: '离开前翻页立好：动作先于评价', label: 'B', source: 'derived', masteryScore: 0.5, extractionCount: 2, lastSeenAt: now, dueAt: null, fsrsStability: null, fsrsDifficulty: null },
      // 到期更弱的一条（应排在前面）
      { conceptKey: 'CAP 定理', label: 'CAP', source: 'derived', masteryScore: 0.3, extractionCount: 4, lastSeenAt: new Date(now.getTime() - 86400000 * 10), dueAt: new Date(now.getTime() - 5000), fsrsStability: null, fsrsDifficulty: null },
      // 从未提取 → 不进到期
      { conceptKey: '孤儿点', label: '孤儿', source: 'kt-estimate', masteryScore: 0.3, extractionCount: 0, lastSeenAt: null, dueAt: null, fsrsStability: null, fsrsDifficulty: null },
    ])
    getAudit.mockResolvedValue(auditPayload)

    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId', 'get'), { ...adminReq, params: { userId: 'u1' } })
    const body = res.body.data

    expect(body.summary).toMatchObject({ traces: 4, due: 2, duplicatedFamilies: 1, duplicatedTraces: 2, neverExtracted: 1, withFsrsState: 0 })
    expect(body.duePreview.map((row) => row.conceptKey)).toEqual(['CAP 定理', '离开前翻页立好'])
    expect(body.duePreview[0].retention).toBeLessThan(body.duePreview[1].retention)
    expect(body.duplicatedFamilies[0]).toMatchObject({ family: '离开前翻页立好', size: 2 })
    expect(body.reviewPlan.backlogCount).toBe(7)
    expect(body.reviewPlan.relearnSuggestions).toHaveLength(1)
    expect(body.audit!.mode).toBe('observe')
    // outlet(D)：碎片率（重复 label 比率 / 未挂靠散键 / 待审队列深度）
    // 夹具行都没有 conceptId → 4 行全部未挂靠；同形族（冒号变体）2 行 → 比率 0.5
    expect(body.fragmentation).toMatchObject({
      traceCount: 4,
      duplicatedTraces: 2,
      duplicateLabelRatio: 0.5,
      duplicateFamilyCount: 1,
      unattachedScatterKeys: 4,
      pendingReviewQueueDepth: 1,   // 0 proposals + 1 ambiguous + 0 drops
    })
  })

  it('到期预览按 dueSort/dueOrder 排序且**在截断前生效**（掌握降序能把默认被切掉的那条排到第一）；未知值回落默认并回显', async () => {
    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (
      args?.select?.isAdmin ? { isAdmin: true } : { id: 'u1', name: '小明', email: null, isVirtualLearner: false }
    ))
    buildReviewPlan.mockResolvedValue(null)
    getAudit.mockResolvedValue(null)
    const now = Date.now()
    /* 21 条到期痕迹（预览只发前 20）：i 越大 → 记忆强度越高、掌握越高、提取越少、越不逾期。
       默认（记忆强度升序）= c0..c19，c20 被切掉；按掌握降序则 c20 必须排第一——
       这就是「排序在截断之前」与「只排这 20 条」的分界。 */
    tracesFindMany.mockResolvedValue(
      Array.from({ length: 21 }, (_, i) => ({
        conceptKey: `c${i}`,
        label: `概念 ${i}`,
        source: 'derived',
        masteryScore: (i + 1) / 100,
        extractionCount: 21 - i,
        lastSeenAt: new Date(now - 86400000),
        dueAt: new Date(now - (21 - i) * 86400000),
        fsrsStability: null,
        fsrsDifficulty: null,
      }))
    )

    const handler = getRouteHandler(memoryReviewRouter, '/:userId', 'get')
    const bodyOf = async (query: Record<string, string>) => {
      const res = await run(handler, { ...adminReq, params: { userId: 'u1' }, query })
      return res.body.data
    }

    const base = await bodyOf({})
    expect(base.duePreview).toHaveLength(20)
    expect(base.duePreview[0].conceptKey).toBe('c0')
    expect(base.duePreview.map((r) => r.conceptKey)).not.toContain('c20')
    expect(base.dueSort).toEqual({ key: 'retention', order: 'asc' })

    const byMastery = await bodyOf({ dueSort: 'mastery', dueOrder: 'desc' })
    expect(byMastery.duePreview[0].conceptKey).toBe('c20')
    expect(byMastery.duePreview.map((r) => r.conceptKey)).not.toContain('c0')
    expect(byMastery.dueSort).toEqual({ key: 'mastery', order: 'desc' })

    const byExtractions = await bodyOf({ dueSort: 'extractions', dueOrder: 'asc' })
    expect(byExtractions.duePreview[0].conceptKey).toBe('c20')      // 提取最少 = 21-i 最小
    const byDue = await bodyOf({ dueSort: 'due', dueOrder: 'desc' })
    expect(byDue.duePreview[0].conceptKey).toBe('c20')              // 最近到期在前

    /* 参数非法只回落默认，不让整页读不出来（深链里带个旧键是常态） */
    const bogus = await bodyOf({ dueSort: 'nope', dueOrder: 'sideways' })
    expect(bogus.dueSort).toEqual({ key: 'retention', order: 'asc' })
    expect(bogus.duePreview[0].conceptKey).toBe('c0')
  })

  it('归并凭据按次留档展示：窗口外的旧归并也看得见、已回滚的单独列出', async () => {
    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (
      args?.select?.isAdmin ? { isAdmin: true } : { id: 'u1', name: '小明', email: null, isVirtualLearner: false }
    ))
    buildReviewPlan.mockResolvedValue(null)
    tracesFindMany.mockResolvedValue([])
    // 审计窗口里只剩一条"无凭据的旧归并"（本改动之前执行的）
    getAudit.mockResolvedValue({
      schemaVersion: 'concept-merge-audits-v1', generatedAt: '2026-09-15T00:00:00Z', mode: 'apply',
      projectionFingerprint: 'fp', candidateCount: 0, proposals: [], ambiguous: [], dropCandidates: [],
      appliedMerges: [mergeRecord({ mergeId: undefined, canonical: '窗口内的旧归并' })],
      stats: { candidates: 0, proposed: 0, autoApplicable: 0, applied: 1, deleted: 1 },
    })
    // 按次留档：一条仍可回滚（已滚出审计窗口）+ 一条已回滚
    listAppliedMerges.mockResolvedValue([
      mergeRecord({ mergeId: 'mrg_live', canonical: '已滚出窗口但仍可回滚' }),
      mergeRecord({ mergeId: 'mrg_done', canonical: '已经回滚过的', rolledBackAt: '2026-09-16T00:00:00Z' }),
    ])
    // alias 式归并（S3 非破坏）：凭据独立留档，视图与破坏性归并分开暴露
    listAppliedAliasMerges.mockResolvedValue([
      { aliasMergeId: 'alg_1', canonical: '走之前把书翻开', aliases: ['离开前翻页立好'], appliedAt: '2026-09-17T00:00:00Z', touchedRows: [{ table: 'memory_traces', id: 'r1', previousConceptId: null }] },
    ])

    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId', 'get'), { ...adminReq, params: { userId: 'u1' } })
    const view = res.body.data.appliedMerges

    expect(listAppliedMerges).toHaveBeenCalledWith('u1', { includeRolledBack: true })
    expect(view.rollbackable.map((m) => m.canonical)).toEqual(['已滚出窗口但仍可回滚'])
    expect(view.rollbackable[0].deletedRows).toBe(1)
    expect(view.rolledBack.map((m) => m.canonical)).toEqual(['已经回滚过的'])
    expect(view.legacyWindowOnly.map((m) => m.canonical)).toEqual(['窗口内的旧归并'])

    // alias 式归并（S3 非破坏）：凭据独立留档、独立视图暴露（UI 才能回滚），不混进破坏性归并视图
    const aliasView = res.body.data.appliedAliasMerges
    expect(listAppliedAliasMerges).toHaveBeenCalledWith('u1', { includeRolledBack: true })
    expect(aliasView.rollbackable.map((m) => m.canonical)).toEqual(['走之前把书翻开'])
    expect(aliasView.rollbackable[0].repointedRows).toBe(1)
    expect(view.rollbackable.map((m) => m.canonical)).not.toContain('走之前把书翻开')
  })

  it('用户不存在 → 404', async () => {
    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (args?.select?.isAdmin ? { isAdmin: true } : null))
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId', 'get'), { ...adminReq, params: { userId: 'nope' } })
    expect(res.statusCode).toBe(404)
  })
})

describe('执行 / 回滚归并', () => {
  beforeEach(() => {
    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (args?.select?.isAdmin ? { isAdmin: true } : { id: 'u1' }))
  })

  it('apply：校验必填，批量执行确认名单（canonicals + ambiguous + drops → apply 引擎）', async () => {
    const missing = await run(getRouteHandler(memoryReviewRouter, '/:userId/apply', 'post'), { ...adminReq, params: { userId: 'u1' }, body: {} })
    expect(missing.statusCode).toBe(400)

    applyConfirmed.mockResolvedValue({
      applied: 2, skipped: ['不在名单'],
      merges: [{ fromKey: '旧键', toKey: '新键', status: 'applied', applied: true }],
      drops: [{ conceptKey: '散键', status: 'applied', applied: true }],
      audit: { mode: 'apply' },
    })
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/apply', 'post'), {
      ...adminReq,
      params: { userId: 'u1' },
      body: {
        canonicals: ['新键', ''],
        ambiguous: [{ a: '甲键', b: '乙键' }],
        drops: ['散键'],
        includeNeedsReview: true, // 旧契约参数：兼容保留，R7 后需人工项必须显式进 ambiguous 名单
      },
    })
    expect(applyConfirmed).toHaveBeenCalledWith('u1', {
      canonicals: ['新键'],
      ambiguous: [{ a: '甲键', b: '乙键' }],
      drops: ['散键'],
    })
    expect(res.body.data.applied).toBe(2)
    expect(res.body.data.skipped).toEqual(['不在名单'])
  })

  it('apply：空数组同样 400；用户不存在 404', async () => {
    const empty = await run(getRouteHandler(memoryReviewRouter, '/:userId/apply', 'post'), {
      ...adminReq, params: { userId: 'u1' }, body: { canonicals: [], ambiguous: [], drops: [] },
    })
    expect(empty.statusCode).toBe(400)

    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (args?.select?.isAdmin ? { isAdmin: true } : null))
    const missingUser = await run(getRouteHandler(memoryReviewRouter, '/:userId/apply', 'post'), {
      ...adminReq, params: { userId: 'nope' }, body: { canonicals: ['a'] },
    })
    expect(missingUser.statusCode).toBe(404)
  })

  it('reject：驳回建议（canonicals/ambiguous/drops 可选携带，至少一项）', async () => {
    const missing = await run(getRouteHandler(memoryReviewRouter, '/:userId/reject', 'post'), { ...adminReq, params: { userId: 'u1' }, body: {} })
    expect(missing.statusCode).toBe(400)

    rejectProposals.mockResolvedValue({ rejected: 2, skipped: [], audit: { rejected: [{ kind: 'drop' }] } })
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/reject', 'post'), {
      ...adminReq,
      params: { userId: 'u1' },
      body: { canonicals: ['A'], ambiguous: [{ a: '甲', b: '乙' }], drops: ['散键'] },
    })
    expect(rejectProposals).toHaveBeenCalledWith('u1', {
      canonicals: ['A'],
      ambiguous: [{ a: '甲', b: '乙' }],
      drops: ['散键'],
    })
    expect(res.body.data.rejected).toBe(2)
  })

  it('rollback：按 canonicals 回滚，缺参 400', async () => {
    const missing = await run(getRouteHandler(memoryReviewRouter, '/:userId/rollback', 'post'), { ...adminReq, params: { userId: 'u1' }, body: { canonicals: [] } })
    expect(missing.statusCode).toBe(400)

    rollbackMerge.mockResolvedValue({ audit: null, rolledBack: 1, skipped: [] })
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/rollback', 'post'), {
      ...adminReq,
      params: { userId: 'u1' },
      body: { canonicals: ['离开前翻页立好'] },
    })
    expect(rollbackMerge).toHaveBeenCalledWith('u1', ['离开前翻页立好'])
    expect(res.body.data.rolledBack).toBe(1)
  })

  it('执行 / 回滚 / 驳回都要求管理员', async () => {
    usersFindUnique.mockResolvedValue({ isAdmin: false })
    const apply = await run(getRouteHandler(memoryReviewRouter, '/:userId/apply', 'post'), { ...adminReq, params: { userId: 'u1' }, body: { canonicals: ['a'] } })
    const reject = await run(getRouteHandler(memoryReviewRouter, '/:userId/reject', 'post'), { ...adminReq, params: { userId: 'u1' }, body: { canonicals: ['a'] } })
    const rollback = await run(getRouteHandler(memoryReviewRouter, '/:userId/rollback', 'post'), { ...adminReq, params: { userId: 'u1' }, body: { canonicals: ['a'] } })
    expect(apply.statusCode).toBe(403)
    expect(reject.statusCode).toBe(403)
    expect(rollback.statusCode).toBe(403)
  })
})

describe('outlet：候选读取（GET /:userId/candidates）', () => {
  beforeEach(() => {
    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (args?.select?.isAdmin ? { isAdmin: true } : { id: 'u1' }))
  })

  it('双档分类 + 碎片率指标随候选返回（数据与 detail().audit 同源）', async () => {
    listCandidates.mockResolvedValue({
      generatedAt: '2026-09-15T10:00:00Z',
      mode: 'observe',
      proposals: [
        { canonical: '概念甲(变体)', aliases: ['概念甲（变体）'], confidence: 0.9, rationale: 'x', lexicalSimilarity: 1, autoApplicable: true, track: 'auto' },
        { canonical: '近形键', aliases: ['近形键书'], confidence: 0.9, rationale: 'x', lexicalSimilarity: 0.8, autoApplicable: true, track: 'review' },
      ],
      ambiguous: [{ a: '甲', b: '乙', reason: '语义近' }],
      dropCandidates: [{ conceptKey: '散键', reason: '命名残缺' }],
      rejected: [{ kind: 'merge-proposal', canonical: '已驳回', rejectedAt: '2026-09-14T00:00:00Z' }],
      stats: { candidates: 4, proposed: 2, autoApplicable: 2, applied: 0, deleted: 0, rejected: 1 },
    })
    tracesFindMany.mockResolvedValue([
      { conceptKey: '概念甲(变体)', label: '概念甲(变体)', conceptId: 'cpt_1', masteryScore: 0.5, extractionCount: 2, lastSeenAt: new Date(), dueAt: null, fsrsStability: null, fsrsDifficulty: null, fsrsLapses: null, fsrsReps: null },
      { conceptKey: '概念甲（变体）', label: null, conceptId: null, masteryScore: 0.5, extractionCount: 1, lastSeenAt: new Date(), dueAt: null, fsrsStability: null, fsrsDifficulty: null, fsrsLapses: null, fsrsReps: null },
    ])

    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/candidates', 'get'), { ...adminReq, params: { userId: 'u1' } })
    const body = res.body.data

    expect(body.proposals).toHaveLength(2)
    expect(body.proposals[0]).toMatchObject({ canonical: '概念甲(变体)', track: 'auto' })
    expect(body.proposals[1]).toMatchObject({ canonical: '近形键', track: 'review' })
    expect(body.rejected).toHaveLength(1)
    // 碎片率：两行同族（全半角括号变体）→ 比率 1；散键 1 行（conceptId 空）；
    // 队列深度 = 2 review + 1 ambiguous + 1 drop（测试替身的分类器把全部建议标为 review）
    expect(body.fragmentation).toMatchObject({
      traceCount: 2,
      duplicatedTraces: 2,
      duplicateLabelRatio: 1,
      unattachedScatterKeys: 1,
      pendingReviewQueueDepth: 4,
    })
  })

  it('无审计（从未观察过）→ 空候选 + 仍给碎片率', async () => {
    listCandidates.mockResolvedValue(null)
    tracesFindMany.mockResolvedValue([])
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/candidates', 'get'), { ...adminReq, params: { userId: 'u1' } })
    expect(res.body.data.proposals).toEqual([])
    expect(res.body.data.fragmentation).toMatchObject({ traceCount: 0, duplicateLabelRatio: 0, pendingReviewQueueDepth: 0 })
  })

  it('候选读取要求管理员；用户不存在 404', async () => {
    usersFindUnique.mockResolvedValue({ isAdmin: false })
    const denied = await run(getRouteHandler(memoryReviewRouter, '/:userId/candidates', 'get'), { ...adminReq, params: { userId: 'u1' } })
    expect(denied.statusCode).toBe(403)

    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (args?.select?.isAdmin ? { isAdmin: true } : null))
    const missing = await run(getRouteHandler(memoryReviewRouter, '/:userId/candidates', 'get'), { ...adminReq, params: { userId: 'nope' } })
    expect(missing.statusCode).toBe(404)
  })
})

describe('重新观察', () => {
  it('只走 observe + force，不暴露执行', async () => {
    usersFindUnique.mockImplementation(async (args: { select?: { isAdmin?: boolean } }) => (args?.select?.isAdmin ? { isAdmin: true } : { id: 'u1' }))
    consolidate.mockResolvedValue(auditPayload)

    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/recompute', 'post'), { ...adminReq, params: { userId: 'u1' } })

    expect(consolidate).toHaveBeenCalledWith('u1', { mode: 'observe', force: true })
    expect(res.body.data.audit).toMatchObject({ mode: 'observe' })
  })
})

describe('概念图视图（S5 前端画布的数据源）', () => {
  it('GET /:userId/concept-graph 返回节点/边/元信息，且支持 pathId 过滤', async () => {
    const res = await run(getRouteHandler(memoryReviewRouter, '/:userId/concept-graph', 'get'), {
      ...adminReq, params: { userId: 'u1' }, query: { pathId: 'p1' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.body.data.nodes[0]).toMatchObject({ id: 'cpt_1', label: '分组键唯一性', stability: 'fragile' })
    expect(res.body.data.meta.nodeCount).toBe(1)
    expect(conceptGraphService.buildGraphView).toHaveBeenCalledWith('u1', { pathId: 'p1' })
  })
})
