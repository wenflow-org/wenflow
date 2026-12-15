/**
 * 阶段运行脉搏聚合（2026-12-05）。
 *
 * 存在的理由：`gate-telemetry` 的 `byStage.calls` 是**进程内 Map 计数**——
 * 重启清零、没有时间窗口。把它当「近 7 天调用量」展示，服务一重启数字就归零，
 * 读者会以为该阶段停摆。这里读 `agent_call_logs`（真实落库记录）按天窗聚合。
 *
 * 这组测试钉三件事：
 * 1. 按阶段归属正确累加（一个阶段多个 agentId 求和，不重复计）；
 * 2. 失败数按 success=false 统计，不把 null 当失败；
 * 3. 阶段名册由调用方传入（不在服务内硬编码），编排变更不会静默失准。
 */
import { loadStagePulse } from '../ai-teaching/stage-pulse'

/** 构造 prisma 桩：groupBy 与 findMany 各返回一批行 */
function stubPrisma(groupRows: Array<{ agentId: string; n: number }>, rawRows: Array<{ agentId: string; success: boolean | null; calledAt: Date }>) {
  return {
    agent_call_logs: {
      groupBy: jest.fn(async () => groupRows.map((r) => ({ agentId: r.agentId, _count: { _all: r.n } }))),
      findMany: jest.fn(async () => rawRows),
    },
  }
}

jest.mock('../../config/telemetry-database', () => {
  const stub = {} as unknown
  return { __esModule: true, default: stub, telemetryPrisma: stub }
})
import telemetryPrisma from '../../config/telemetry-database'

const NOW = Date.now()

describe('loadStagePulse', () => {
  beforeEach(() => {
    jest.resetModules()
  })

  function install(stub: ReturnType<typeof stubPrisma>) {
    Object.assign(telemetryPrisma as object, stub)
  }

  it('同一阶段的多个 agentId 求和，不重复计入别的阶段', async () => {
    install(stubPrisma(
      [
        { agentId: 'goal-agent', n: 3 },
        { agentId: 'skill:goal-conversation', n: 10 },
        { agentId: 'skill:teaching-turn', n: 7 },
      ],
      [
        { agentId: 'goal-agent', success: true, calledAt: new Date(NOW - 1000) },
        { agentId: 'skill:goal-conversation', success: true, calledAt: new Date(NOW - 2000) },
        { agentId: 'skill:teaching-turn', success: false, calledAt: new Date(NOW - 500) },
      ],
    ))

    const out = await loadStagePulse({
      goal: ['goal-agent', 'skill:goal-conversation'],
      teaching: ['skill:teaching-turn'],
      path: ['path-agent'],
    })

    expect(out.goal.calls).toBe(13)
    expect(out.teaching.calls).toBe(7)
    // 名册里没有数据 → 0，而不是 undefined（前端不用再兜一层判空）
    expect(out.path.calls).toBe(0)
    expect(out.path.failed).toBe(0)
    expect(out.path.lastAt).toBeNull()
  })

  it('失败只算 success === false；null 不计为失败', async () => {
    install(stubPrisma(
      [{ agentId: 'skill:goal-conversation', n: 3 }],
      [
        { agentId: 'skill:goal-conversation', success: false, calledAt: new Date(NOW - 1000) },
        { agentId: 'skill:goal-conversation', success: true, calledAt: new Date(NOW - 2000) },
        { agentId: 'skill:goal-conversation', success: null as unknown as boolean, calledAt: new Date(NOW - 3000) },
      ],
    ))

    const out = await loadStagePulse({ goal: ['skill:goal-conversation'] })
    expect(out.goal.calls).toBe(3)
    expect(out.goal.failed).toBe(1)
  })

  it('lastAt 取窗口内最近一次调用（ISO 字符串）', async () => {
    const latest = NOW - 5000
    install(stubPrisma(
      [{ agentId: 'goal-agent', n: 2 }],
      [
        { agentId: 'goal-agent', success: true, calledAt: new Date(NOW - 60000) },
        { agentId: 'goal-agent', success: true, calledAt: new Date(latest) },
      ],
    ))

    const out = await loadStagePulse({ goal: ['goal-agent'] })
    expect(out.goal.lastAt).toBe(new Date(latest).toISOString())
  })

  it('名册为空时直接返回空对象，不发查询', async () => {
    const stub = stubPrisma([], [])
    install(stub)

    const out = await loadStagePulse({})
    expect(out).toEqual({})
    expect(stub.agent_call_logs.groupBy).not.toHaveBeenCalled()
    expect(stub.agent_call_logs.findMany).not.toHaveBeenCalled()
  })

  it('阶段归属完全由调用方传入（服务内不硬编码名册）', async () => {
    install(stubPrisma(
      [{ agentId: 'skill:whatever-new-skill', n: 5 }],
      [{ agentId: 'skill:whatever-new-skill', success: true, calledAt: new Date(NOW - 1000) }],
    ))

    // 编排里新加了一个 skill，调用方传进来就该被统计到——服务本身不需要改
    const out = await loadStagePulse({ teaching: ['skill:whatever-new-skill'] })
    expect(out.teaching.calls).toBe(5)
  })
})
