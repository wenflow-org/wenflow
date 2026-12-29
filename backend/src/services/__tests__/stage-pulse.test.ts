/**
 * 阶段运行脉搏聚合（R18 2026-12-22 重写）。
 *
 * 钉住与总览/Skill 目录的同口径：
 * 1. 窗口 = recentDaysStart(7)（本地 7 个自然日桶），不是 now-7*24h 滚动窗；
 * 2. 账号 = 非虚拟账号（userId 为空的孤儿行也不计）；
 * 3. 业务层 = 排除 executionLayer='api-gateway'；
 * 4. 失败分类 = classifyFailureCategory；raw = 有效 + 中止 + 上游；
 * 5. 阶段名册来自 agent-manifest（与拓扑同源），包含全部已挂载 Skill，不再用 contracts。
 */
import { loadStagePulse, buildStagePulseAgentIds } from '../ai-teaching/stage-pulse'
import { recentDaysStart } from '../time/day-boundary'
import { findNonVirtualUserIds } from '../../utils/test-account'
import telemetryPrisma from '../../config/telemetry-database'

jest.mock('../../config/telemetry-database', () => {
  const stub = {} as unknown
  return { __esModule: true, default: stub, telemetryPrisma: stub }
})
jest.mock('../../utils/test-account', () => ({
  findNonVirtualUserIds: jest.fn(async () => ['u-real']),
  buildNonVirtualUserWhere: jest.fn(async () => ({ isVirtualLearner: false })),
}))

const NOW = Date.now()
type Row = {
  agentId: string
  userId: string | null
  success: boolean | null
  calledAt: Date
  errorCategory?: string | null
  errorCode?: string | null
  error?: string | null
  triageCategory?: string | null
}
function row(agentId: string, over: Partial<Row> = {}): Row {
  return { agentId, userId: 'u-real', success: true, calledAt: new Date(NOW - 1000), errorCategory: null, errorCode: null, error: null, triageCategory: null, ...over }
}
type StagePulseFindManyArgs = { where: { calledAt: { gte: Date }; OR: unknown[] } }
function stubPrisma(rows: Row[]) {
  return { agent_call_logs: { findMany: jest.fn(async (_args: StagePulseFindManyArgs) => rows) } }
}
function install(stub: ReturnType<typeof stubPrisma>) {
  Object.assign(telemetryPrisma as object, stub)
}

describe('loadStagePulse（R18 与总览同口径）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(findNonVirtualUserIds as jest.Mock).mockResolvedValue(['u-real'])
  })

  it('同一阶段多个 agentId 求和；raw = 有效 + 中止 + 上游；虚拟/孤儿账号不计', async () => {
    const stub = stubPrisma([
      row('goal-agent'),
      row('goal-agent', { success: false, errorCategory: 'caller_abort' }),
      row('skill:goal-conversation', { success: false, errorCategory: 'provider_timeout' }),
      row('skill:goal-conversation', { success: false, errorCategory: 'internal' }),
      row('skill:goal-conversation', { userId: 'virtual-1' }),
      row('skill:goal-conversation', { userId: null }),
      row('skill:teaching-turn'),
    ])
    install(stub)
    const out = await loadStagePulse({
      goal: ['goal-agent', 'skill:goal-conversation'],
      teaching: ['skill:teaching-turn'],
      path: ['path-agent'],
    })
    expect(out.goal).toMatchObject({ rawCalls: 4, calls: 2, failed: 1, aborted: 1, upstreamFailed: 1 })
    expect(out.teaching).toMatchObject({ rawCalls: 1, calls: 1, failed: 0 })
    // 名册里没有数据 → 0，而不是 undefined（前端不用再兜一层判空）
    expect(out.path).toMatchObject({ rawCalls: 0, calls: 0, failed: 0, aborted: 0, upstreamFailed: 0, lastAt: null })
  })

  it('窗口用 recentDaysStart(7)（本地日桶）并带业务层过滤，不是滚动 168h', async () => {
    const stub = stubPrisma([])
    install(stub)
    await loadStagePulse({ goal: ['goal-agent'] }, 7)
    const where = stub.agent_call_logs.findMany.mock.calls[0]![0].where
    expect(where.calledAt.gte.getTime()).toBe(recentDaysStart(7).getTime())
    expect(where.OR).toEqual([{ executionLayer: null }, { executionLayer: { not: 'api-gateway' } }])
  })

  it('失败分类走 classifyFailureCategory：空 errorCategory 的 CALLER_ABORTED 也归中止', async () => {
    install(stubPrisma([
      row('skill:goal-conversation', { success: false, errorCategory: null, errorCode: 'CALLER_ABORTED' }),
      row('skill:goal-conversation', { success: false, errorCategory: null, errorCode: null, error: 'request timeout' }),
      row('skill:goal-conversation', { success: false, errorCategory: null, errorCode: null, error: 'boom', triageCategory: 'protocol' }),
      row('skill:goal-conversation', { success: null }),
    ]))
    const out = await loadStagePulse({ goal: ['skill:goal-conversation'] })
    expect(out.goal).toMatchObject({ rawCalls: 4, calls: 2, failed: 2, aborted: 1, upstreamFailed: 1 })
  })

  it('lastAt 取窗口内最近一次非虚拟调用（ISO 字符串）', async () => {
    const latest = NOW - 5000
    install(stubPrisma([
      row('goal-agent', { calledAt: new Date(NOW - 60000) }),
      row('goal-agent', { calledAt: new Date(latest) }),
      row('goal-agent', { calledAt: new Date(NOW - 100), userId: 'virtual-1' }),
    ]))
    const out = await loadStagePulse({ goal: ['goal-agent'] })
    expect(out.goal.lastAt).toBe(new Date(latest).toISOString())
  })

  it('名册为空时直接返回空对象，不发查询', async () => {
    const stub = stubPrisma([])
    install(stub)
    const out = await loadStagePulse({})
    expect(out).toEqual({})
    expect(stub.agent_call_logs.findMany).not.toHaveBeenCalled()
    expect(findNonVirtualUserIds).not.toHaveBeenCalled()
  })

  it('重复 agentId 不重复计', async () => {
    install(stubPrisma([row('skill:goal-conversation')]))
    const out = await loadStagePulse({ goal: ['skill:goal-conversation', 'skill:goal-conversation'] })
    expect(out.goal.calls).toBe(1)
  })
})

describe('buildStagePulseAgentIds（与拓扑同源名册）', () => {
  it('5 个阶段齐全，teaching 包含全部已挂载 Skill（含 contracts 漏掉的 opening/observer/retention/replan）', () => {
    const roster = buildStagePulseAgentIds()
    expect(Object.keys(roster).sort()).toEqual(['goal', 'path', 'profile', 'simulation', 'teaching'])
    expect(roster.teaching).toEqual(expect.arrayContaining([
      'teaching-agent',
      'skill:teaching-turn',
      'skill:teaching-opening',
      'skill:teaching-observer',
      'skill:teaching-retention-probe',
      'skill:teaching-replan-attribution',
    ]))
    expect(roster.profile).toEqual(expect.arrayContaining(['profile-agent', 'skill:profile-state-review', 'skill:profile-concept-consolidate']))
    // 每个阶段以 <stage>-agent 起头，且成员带 skill: 前缀（与 agent_call_logs 的 agentId 同形）
    for (const [stage, ids] of Object.entries(roster)) {
      expect(ids[0]).toBe(`${stage}-agent`)
      expect(ids.slice(1).every((id) => id.startsWith('skill:'))).toBe(true)
    }
    // 与拓扑当前 30 个挂载 Skill 对齐（去重后；simulation-path-evaluate 已随 21503a771 退役）；工具类 Skill 未挂载，不在名册里
    const mounted = new Set(Object.values(roster).flat().filter((id) => id.startsWith('skill:')))
    expect(mounted.size).toBe(30)
    expect(mounted.has('skill:mcp-tool')).toBe(false)
    expect(mounted.has('skill:decision-gate')).toBe(false)
  })
})
