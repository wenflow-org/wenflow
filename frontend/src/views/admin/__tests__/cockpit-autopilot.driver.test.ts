// @vitest-environment node
/**
 * 座舱「运行状态」卡的驱动器行（2026-10-19 运营走查）：
 * 运行中此前只有阶段点阵，没有任何「还在动」的证据——运营分不出「在跑」与「在跑但卡住」，
 * 也不知道自己在队列第几位（那份信息只在顶栏「取消排队（第 N 位）」按钮上，一点就取消了）。
 *
 * 判据全部来自已有字段（status / queuePosition / heartbeatAt），阈值与后端僵尸判定同值
 * （autopilot.service.ts `isStaleAutopilotRun` 10 分钟），这里把两者钉在一起防漂移。
 */
import { describe, expect, it } from 'vitest'
import { computed, ref } from 'vue'
import { AUTOPILOT_STALE_MS, autopilotDriverLine, useCockpitAutopilot } from '../cockpitAutopilot'

const NOW = Date.parse('2026-10-19T10:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

describe('autopilotDriverLine', () => {
  it('idle / 无状态 → 不渲染（终态另有结果行，不重复）', () => {
    expect(autopilotDriverLine({ status: '' }, NOW)).toBeNull()
    expect(autopilotDriverLine({ status: 'idle' }, NOW)).toBeNull()
    expect(autopilotDriverLine({ status: 'completed' }, NOW)).toBeNull()
    expect(autopilotDriverLine({ status: 'stopped' }, NOW)).toBeNull()
  })

  it('排队中：给出位次（运营此前只能靠顶栏那枚「取消排队」按钮知道排第几）', () => {
    const line = autopilotDriverLine({ status: 'queued', queuePosition: 3 }, NOW)!
    expect(line.text).toBe('排队中 · 第 3 位')
    expect(line.tone).toBe('warn')
    expect(line.title).toContain('并发名额已满')
  })

  it('排队但位次缺失 → 按第 1 位兜底（后端给的是「第 N 位」，不自造空值）', () => {
    expect(autopilotDriverLine({ status: 'queued', queuePosition: null }, NOW)!.text).toBe('排队中 · 第 1 位')
  })

  it('运行中 + 新鲜心跳 → ok，文案带「X 秒前」', () => {
    const line = autopilotDriverLine({ status: 'running', heartbeatAt: ago(12_000) }, NOW)!
    expect(line.text).toBe('自动推进中 · 最后心跳 12 秒前')
    expect(line.tone).toBe('ok')
  })

  it('运行中 + 心跳超过后端阈值 → warn（与 isStaleAutopilotRun 同一把尺子）', () => {
    const line = autopilotDriverLine({ status: 'running', heartbeatAt: ago(AUTOPILOT_STALE_MS + 60_000) }, NOW)!
    expect(line.tone).toBe('warn')
    expect(line.title).toContain('10 分钟')
    expect(line.text).toContain('自动推进中')
  })

  it('刚好等于阈值不算卡住（判据是「超过」）', () => {
    expect(autopilotDriverLine({ status: 'running', heartbeatAt: ago(AUTOPILOT_STALE_MS) }, NOW)!.tone).toBe('ok')
  })

  it('已请求暂停 → warn，且不再报心跳（2026-12-18 与「正在暂停」相位同词）', () => {
    const line = autopilotDriverLine({ status: 'running', stopRequested: true, heartbeatAt: ago(60_000) }, NOW)!
    expect(line.text).toBe('正在暂停 · 等待当前回合收口')
    expect(line.tone).toBe('warn')
  })

  it('心跳缺失或不可解析 → 退回「自动推进中」，不编造时间', () => {
    expect(autopilotDriverLine({ status: 'running' }, NOW)!.text).toBe('自动推进中')
    expect(autopilotDriverLine({ status: 'running', heartbeatAt: 'not-a-date' }, NOW)!.text).toBe('自动推进中')
  })

  it('小时级心跳按小时表述（长时间卡住的读法）', () => {
    expect(autopilotDriverLine({ status: 'running', heartbeatAt: ago(3 * 3600_000) }, NOW)!.text)
      .toBe('自动推进中 · 最后心跳 3 小时前')
  })

  it('时钟落后于心跳（客户端时钟偏差）不出现负数', () => {
    const line = autopilotDriverLine({ status: 'running', heartbeatAt: ago(-5_000) }, NOW)!
    expect(line.text).toBe('自动推进中 · 最后心跳 0 秒前')
  })

  it('长步骤：心跳停在步骤边界但会话仍在写 → 按最近活动判活着，不误报卡住', () => {
    const line = autopilotDriverLine({
      status: 'running',
      heartbeatAt: ago(AUTOPILOT_STALE_MS + 60_000),
      lastActivityAt: ago(20_000)
    }, NOW)!
    expect(line.tone).toBe('ok')
    expect(line.text).toBe('自动推进中 · 最近活动 20 秒前')
  })

  it('心跳与最近活动都超过阈值 → 仍然 warn', () => {
    const line = autopilotDriverLine({
      status: 'running',
      heartbeatAt: ago(AUTOPILOT_STALE_MS + 60_000),
      lastActivityAt: ago(AUTOPILOT_STALE_MS + 30_000)
    }, NOW)!
    expect(line.tone).toBe('warn')
    expect(line.text).toContain('最近活动')
  })

  it('最近活动比心跳旧 → 仍以心跳为准（不把旧写入当新鲜证据）', () => {
    const line = autopilotDriverLine({
      status: 'running',
      heartbeatAt: ago(10_000),
      lastActivityAt: ago(5 * 60_000)
    }, NOW)!
    expect(line.text).toBe('自动推进中 · 最后心跳 10 秒前')
  })
})

/**
 * 「运行状态」卡结论行的口径（2026-12-05 走查）：会话没有关联学习路径时，
 * completed 不能再写「全部完成：所有任务已跑完」——同一屏右栏正写着「路径尚未生成」，
 * 两句话直接打架。改成「目标澄清已结束」并给出下一步。
 */
function view(apStatus: string, hasPath: boolean | null) {
  const stageResults = ref<Record<string, unknown>>({ autopilot: { status: apStatus } })
  const session = ref<Record<string, unknown> | null>({ id: 's1' })
  return useCockpitAutopilot(
    computed(() => stageResults.value),
    session,
    ref(false),
    computed(() => false),
    computed(() => false),
    computed(() => 'running'),
    // null 表示宿主根本没传这个判据（undefined），而不是「明确无路径」
    hasPath === null ? undefined : computed(() => hasPath)
  )
}

describe('useCockpitAutopilot · 完成结论与路径口径', () => {
  it('有路径 + completed → 全部完成', () => {
    expect(view('completed', true).autopilotResultText.value).toBe('全部完成：所有任务已跑完')
  })

  it('无路径 + completed → 目标澄清已结束，不再声称任务跑完', () => {
    const text = view('completed', false).autopilotResultText.value
    expect(text).toContain('目标澄清已结束')
    expect(text).toContain('未生成学习路径')
    expect(text).not.toContain('所有任务已跑完')
  })

  it('未知路径（未传该判据）→ 保持原文案，不误改成「未生成」', () => {
    expect(view('completed', null).autopilotResultText.value).toBe('全部完成：所有任务已跑完')
  })
})

/**
 * 正在暂停（running + stopRequested）的相位一致性（2026-12-18 用户走查）：
 * 驱动还没停住 ≠ 已暂停；此时不可再启动/继续，结果行让位给 driver，健康点回到暂停档。
 */
describe('useCockpitAutopilot · 正在暂停相位', () => {
  it('stopRequested=true：不可开始/继续、健康档转 paused、结果行不复读', () => {
    const stageResults = ref<Record<string, unknown>>({
      autopilot: { status: 'running', stopRequested: true, steps: 3 }
    })
    const ap = useCockpitAutopilot(
      computed(() => stageResults.value),
      ref({ id: 's1' }),
      ref(false),
      computed(() => false),
      computed(() => false),
      computed(() => 'running')
    )
    expect(ap.autopilotStopping.value).toBe(true)
    expect(ap.autopilotRunning.value).toBe(false)
    expect(ap.autopilotStartDisabled.value).toBe(true)
    expect(ap.autopilotHealthState.value).toBe('paused')
    expect(ap.autopilotResultText.value).toBe('')
  })
})

/**
 * VLAB-01：进程重启中断的会话（新对账 stopped；旧对账/历史数据 idle + 进程重启…）必须在座舱
 * 「运行状态」卡明示「进程重启已中断，可继续运行」，不能再空文案/运行中；健康点回暂停档。
 */
describe('useCockpitAutopilot · 进程重启中断', () => {
  function interrupted(autopilot: Record<string, unknown>, isTerminal = false) {
    return useCockpitAutopilot(
      computed(() => ({ autopilot })),
      ref({ id: 's1' }),
      ref(false),
      computed(() => isTerminal),
      computed(() => false),
      computed(() => (isTerminal ? 'failed' : 'paused'))
    )
  }

  it('stopped + 进程重启已中断… → 明示原因与可继续，健康档 paused', () => {
    const ap = interrupted({ status: 'stopped', lastError: '进程重启已中断，可继续运行' })
    const text = ap.autopilotResultText.value
    expect(text).toContain('进程重启已中断，可继续运行')
    expect(text).toContain('继续运行')
    expect(ap.autopilotHealthState.value).toBe('paused')
    expect(ap.autopilotStartDisabled.value).toBe(false) // 可继续
    expect(ap.autopilotStartTitle.value).toContain('进程重启已中断')
  })

  it('旧对账遗留 idle + 进程重启… → 同样提示（不再落空文案）', () => {
    const ap = interrupted({ status: 'idle', lastError: '进程重启，自动运行已中断（可重新启动）' })
    expect(ap.autopilotResultText.value).toContain('进程重启已中断，可继续运行')
    expect(ap.autopilotHealthState.value).toBe('paused')
    expect(ap.autopilotRunning.value).toBe(false)
  })

  it('普通 stopped（运营暂停）文案保持原样：已暂停：…从断点续跑', () => {
    const ap = interrupted({ status: 'stopped', lastError: 'stopRequested / 已暂停 / 手动停止' })
    expect(ap.autopilotResultText.value).toBe('已暂停：进度与对话保留，点「继续运行」从断点续跑')
  })

  it('终态会话即使带重启 lastError 也不提示「可继续运行」', () => {
    const ap = interrupted({ status: 'idle', lastError: '进程重启已中断，可继续运行' }, true)
    expect(ap.autopilotResultText.value).toBe('会话已结束')
    expect(ap.autopilotStartDisabled.value).toBe(true)
  })
})
