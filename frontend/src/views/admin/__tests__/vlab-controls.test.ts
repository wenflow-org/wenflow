// @vitest-environment node
/**
 * 虚拟学习者生命周期模型（vlab-controls）单测：
 * 三层控制台（列表/画像/座舱）共用同一操作模型——
 * 状态推导、操作守卫、确认文案集中在此，防止入口层自行改词/放宽守卫导致语义漂移。
 */
import { describe, expect, it } from 'vitest'
import {
  VS_CONTROL_DEFS,
  VS_STATE_META,
  deriveVsLifecycleState,
  deriveVsLifecycleStateFromRuns,
  isAutopilotInterrupted,
  isRunPausedByAutopilot,
  vlabControlsFor
} from '../vlab-controls'

describe('deriveVsLifecycleState（状态推导）', () => {
  it('running + teachingPaused → paused（暂停是派生态）', () => {
    expect(deriveVsLifecycleState({ status: 'running', teachingPaused: true })).toBe('paused')
    expect(deriveVsLifecycleState({ status: 'running', teachingPaused: false })).toBe('running')
  })
  it('终态分别映射 failed / abandoned / completed', () => {
    expect(deriveVsLifecycleState({ status: 'failed' })).toBe('failed')
    expect(deriveVsLifecycleState({ status: 'abandoned' })).toBe('abandoned')
    expect(deriveVsLifecycleState({ status: 'completed' })).toBe('completed')
  })
  it('空态 → idle', () => {
    expect(deriveVsLifecycleState({})).toBe('idle')
    expect(deriveVsLifecycleState({ status: null })).toBe('idle')
  })

  /* 2026-10-19 运营走查：这两个分支原先只有座舱的状态徽章算得出来，顶栏按钮簇那份派生漏了，
     同一个会话会同时显示「已暂停」与「暂停」按钮。现在派生单源，分支优先级在此锁定。 */
  it('紧急停止 manualStopped → abandoned（会话可能仍记 failed，但对运营是被终止）', () => {
    expect(deriveVsLifecycleState({ status: 'running', manualStopped: true })).toBe('abandoned')
    expect(deriveVsLifecycleState({ status: 'failed', manualStopped: true })).toBe('failed')
  })
  it('自动驾驶 stopped → paused（驱动停了、会话没结束）', () => {
    expect(deriveVsLifecycleState({ status: 'running', autopilotStatus: 'stopped' })).toBe('paused')
    // 终态优先于驱动状态：跑完的会话即使留了 stopped 也不该被读成「已暂停」
    expect(deriveVsLifecycleState({ status: 'completed', autopilotStatus: 'stopped' })).toBe('completed')
  })
  /* VLAB-01：重启对账后非终态收敛为 stopped + 进程重启已中断…；旧对账/历史数据是 idle + 进程重启…。
     两种形态在座舱/列表/画像运行记录都必须是「已暂停（可继续）」，不能读成 running / 未运行。 */
  it('进程重启中断 → paused（含旧对账的 idle 形态）；普通 idle 仍是 running', () => {
    expect(deriveVsLifecycleState({ status: 'running', autopilotStatus: 'stopped', autopilotInterrupted: true })).toBe('paused')
    expect(deriveVsLifecycleState({ status: 'running', autopilotStatus: 'idle', autopilotInterrupted: true })).toBe('paused')
    // 没有中断标记的 idle + running：保持原语义（不把刚建会话/其它 idle 误判为暂停）
    expect(deriveVsLifecycleState({ status: 'running', autopilotStatus: 'idle' })).toBe('running')
    // 终态优先：已结束的会话不能被中断标记说成可继续
    expect(deriveVsLifecycleState({ status: 'failed', autopilotStatus: 'idle', autopilotInterrupted: true })).toBe('failed')
    expect(isAutopilotInterrupted('stopped', '进程重启已中断，可继续运行')).toBe(true)
    expect(isAutopilotInterrupted('idle', '进程重启，自动运行已中断（可重新启动）')).toBe(true)
    expect(isAutopilotInterrupted('idle', null)).toBe(false)
    expect(isAutopilotInterrupted('running', '进程重启')).toBe(false)
    expect(isAutopilotInterrupted('failed', '进程重启')).toBe(false)
  })
  it('优先级：终态 > 紧急停止 > 管理员暂停 > 自动驾驶停止', () => {
    expect(deriveVsLifecycleState({
      status: 'abandoned', manualStopped: true, teachingPaused: true, autopilotStatus: 'stopped'
    })).toBe('abandoned')
    expect(deriveVsLifecycleState({
      status: 'running', manualStopped: true, teachingPaused: true, autopilotStatus: 'stopped'
    })).toBe('abandoned')
    expect(deriveVsLifecycleState({
      status: 'running', teachingPaused: true, autopilotStatus: 'stopped'
    })).toBe('paused')
  })
})

/* VLAB-01：画像「运行记录」行的 paused 判据（与座舱/列表同源）。sessions 里本会话是
   running + autopilot idle/stopped；不认中断标记就会一直显示「进行中」。 */
describe('isRunPausedByAutopilot（画像运行记录 paused）', () => {
  it('stopped / 进程重启中断（含旧对账 idle 形态）/ teaching.paused → true', () => {
    expect(isRunPausedByAutopilot({ autopilot: { status: 'stopped' } })).toBe(true)
    expect(isRunPausedByAutopilot({ autopilot: { status: 'stopped', lastError: '进程重启已中断，可继续运行' } })).toBe(true)
    expect(isRunPausedByAutopilot({ autopilot: { status: 'idle', lastError: '进程重启，自动运行已中断（可重新启动）' } })).toBe(true)
    expect(isRunPausedByAutopilot({ autopilot: { status: 'running' }, teaching: { paused: true } })).toBe(true)
  })
  it('普通 idle / running / 空值 → false（不误伤进行中与已结束）', () => {
    expect(isRunPausedByAutopilot({ autopilot: { status: 'idle' } })).toBe(false)
    expect(isRunPausedByAutopilot({ autopilot: { status: 'running' } })).toBe(false)
    expect(isRunPausedByAutopilot({ autopilot: { status: 'failed', lastError: '进程重启' } })).toBe(false)
    expect(isRunPausedByAutopilot(null)).toBe(false)
  })
})

describe('deriveVsLifecycleStateFromRuns（画像级聚合）', () => {
  const run = (o: Partial<{ result: string; tone: string; paused: boolean }>) => ({
    result: '', tone: '', paused: false, ...o
  })
  it('无记录 → idle', () => {
    expect(deriveVsLifecycleStateFromRuns([])).toBe('idle')
  })
  it('有会话在推进 → running（取最活跃的一条，与列表页同源）', () => {
    /* 2026-11-08 审计：此前断言 paused 优先于其它活跃会话，与列表页 runPhaseOf（running 优先）、
       后端 classifySessionRunPhase 的分类、以及本函数注释「多会话取最活跃的一条」三处都反向——
       同一个学习者「1 条在推进 + 1 条被冻结」在列表读「进行中」、点进详情读「已暂停」。 */
    expect(deriveVsLifecycleStateFromRuns([
      run({ result: 'running', tone: 'warn' }),
      run({ result: 'running', tone: 'warn', paused: true })
    ])).toBe('running')
  })
  it('在跑的会话全被冻结 → paused（单会话语义不变）', () => {
    expect(deriveVsLifecycleStateFromRuns([
      run({ result: 'running', tone: 'warn', paused: true })
    ])).toBe('paused')
    expect(deriveVsLifecycleStateFromRuns([
      run({ result: 'running', tone: 'warn', paused: true }),
      run({ result: 'created', tone: 'warn', paused: true })
    ])).toBe('paused')
  })
  it('活跃会话优先于历史终态（最近在跑就是 running，不看旧失败）', () => {
    expect(deriveVsLifecycleStateFromRuns([
      run({ result: 'failed', tone: 'bad' }),
      run({ result: 'running', tone: 'warn' })
    ])).toBe('running')
  })
  it('无活跃会话时：失败优先于完成', () => {
    expect(deriveVsLifecycleStateFromRuns([
      run({ result: 'completed', tone: 'ok' }),
      run({ result: 'failed', tone: 'bad' })
    ])).toBe('failed')
    expect(deriveVsLifecycleStateFromRuns([run({ result: 'completed', tone: 'ok' })])).toBe('completed')
  })
})

describe('vlabControlsFor（状态 × 操作守卫）', () => {
  const keys = (state: Parameters<typeof vlabControlsFor>[0]) => vlabControlsFor(state).map((c) => c.key)

  it('running：只给 暂停/自动/推进/停止，不给重试（终态专属）', () => {
    const ks = keys('running')
    expect(ks).toContain('pause')
    expect(ks).toContain('auto')
    expect(ks).toContain('step')
    expect(ks).toContain('stop')
    expect(ks).not.toContain('retry')
    expect(ks).not.toContain('resume')
  })
  it('paused：只给 继续/停止，不给重复暂停', () => {
    const ks = keys('paused')
    expect(ks).toEqual(expect.arrayContaining(['resume', 'stop']))
    expect(ks).not.toContain('pause')
    expect(ks).not.toContain('retry')
  })
  it('failed/abandoned：给 重试/停止/删除/座舱（重试=续传，保进度）', () => {
    for (const st of ['failed', 'abandoned'] as const) {
      const ks = keys(st)
      expect(ks).toContain('retry')
      expect(ks).toContain('delete')
      expect(ks).not.toContain('auto')
      expect(ks).not.toContain('step')
    }
  })
  it('completed：只给 删除/座舱', () => {
    expect(keys('completed')).toEqual(expect.arrayContaining(['delete', 'cockpit']))
    expect(keys('completed')).not.toContain('retry')
  })

  /* #130：pause 只有 teaching 自动循环消费，goal/path 给了也是 409 */
  it('传 stage 时：goal/path 无暂停；teaching/learn/teach 有暂停', () => {
    for (const stage of ['goal', 'path']) {
      expect(vlabControlsFor('running', { stage }).map((c) => c.key)).not.toContain('pause')
    }
    for (const stage of ['teaching', 'learn', 'teach']) {
      expect(vlabControlsFor('running', { stage }).map((c) => c.key)).toContain('pause')
    }
  })
  it('不传 stage：保持旧行为（running 全集含暂停，兼容旧调用点）', () => {
    expect(vlabControlsFor('running').map((c) => c.key)).toContain('pause')
  })
})

describe('vlabControlsFor（阶段能力收窄）', () => {
  const keys = (state: Parameters<typeof vlabControlsFor>[0], stage: string | null) =>
    vlabControlsFor(state, { stage }).map((c) => c.key)

  /* 回归（2026-10-22 走查）：goal/path 阶段顶栏仍给「暂停」，点下去后端 409
     「仅教学（teaching）阶段支持暂停」——控制项按阶段能力收窄，别让用户点一次才知道。 */
  it('running + goal/path：不给暂停，其余运行期操作照旧', () => {
    for (const stage of ['goal', 'path']) {
      const ks = keys('running', stage)
      expect(ks).not.toContain('pause')
      expect(ks).toEqual(expect.arrayContaining(['auto', 'step', 'stop', 'cockpit']))
    }
  })

  it('running + teaching / learn / teach：恢复给暂停', () => {
    for (const stage of ['teaching', 'learn', 'teach']) {
      expect(keys('running', stage)).toContain('pause')
    }
  })

  it('不传阶段（无阶段信息的调用点）：保持旧的按状态全集', () => {
    expect(vlabControlsFor('running').map((c) => c.key)).toContain('pause')
  })
})

describe('危险操作必须带确认（统一文案）', () => {
  it('stop / retry / delete 均带 confirm', () => {
    for (const key of ['stop', 'retry', 'delete'] as const) {
      expect(VS_CONTROL_DEFS[key].confirm).toBeTruthy()
    }
  })
  it('stop 的确认文案明确「不可恢复」；retry 明确「进度保留」', () => {
    expect(VS_CONTROL_DEFS.stop.confirm!.message).toContain('不可恢复')
    expect(VS_CONTROL_DEFS.retry.confirm!.message).toContain('保留')
    expect(VS_CONTROL_DEFS.retry.confirm!.message).toContain('续传')
  })
  it('状态元数据 7 态齐全', () => {
    expect(Object.keys(VS_STATE_META).sort()).toEqual(
      ['abandoned', 'completed', 'created', 'failed', 'idle', 'paused', 'running']
    )
  })
})
