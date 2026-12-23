/**
 * 会话工作区 · 黑盒运行态读数（从 useSessionWorkspace 拆出）：
 * 当前步骤 / 已运行时长 / 心跳 / 失败原因 / 终态结论 / 停滞判定 / 状态词。
 * 全部读数来自既有字段（autopilot 状态 + 会话行 + 公开轨迹条数），不新增后端契约。
 * 自动驾驶实例由调方注入（本域不创建、不轮询）；阶段完成判定以 getter 惰性读取。
 */
import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue'
import { firstText, formatTime, normalized, stageLabel } from '@/views/admin/cockpitFormat'
import { AUTOPILOT_STALE_MS } from '@/views/admin/cockpitAutopilot'
import { isAutopilotInterrupted } from '@/views/admin/vlab-controls'
import { stageFlow, type StageKey } from '@/views/admin/cockpitStages'

/** 本域需要的自动驾驶字段子集（结构上兼容 useCockpitAutopilot 的 computed 状态） */
export interface AutopilotState {
  status?: string
  steps?: number
  lastError?: string | null
  startedAt?: string
  completedAt?: string
  queuePosition?: number | null
  heartbeatAt?: string | null
}

/** 黑盒运行相位（2026-12-18 生命周期统一）：页面所有状态词 / 控制按钮 / 提示只读这一份。 */
export type BlackboxRunPhase = 'idle' | 'queued' | 'running' | 'stopping' | 'paused' | 'completed' | 'interrupted'

const BLACKBOX_PHASE_TEXT: Record<BlackboxRunPhase, string> = {
  idle: '尚未运行', queued: '排队中', running: '运行中', stopping: '正在暂停',
  paused: '已暂停', completed: '已完成', interrupted: '已中断'
}

export function useWorkspaceBlackbox(deps: {
  session: Ref<Record<string, unknown> | null>
  stageResults: ComputedRef<Record<string, unknown>>
  isTerminal: ComputedRef<boolean>
  isInterruptedTerminal: ComputedRef<boolean>
  isPaused: ComputedRef<boolean>
  terminalStatus: ComputedRef<string>
  blackboxTraceCount: ComputedRef<number>
  autopilot: ComputedRef<AutopilotState>
  autopilotRunning: ComputedRef<boolean>
  autopilotStopping: ComputedRef<boolean>
  autopilotQueued: ComputedRef<boolean>
  busy: Ref<boolean>
  /** 惰性读取阶段完成判定（useCockpitStages 在装配后段创建） */
  getStageDone: () => (st: StageKey) => boolean
}) {
  const {
    session, stageResults, isTerminal, isInterruptedTerminal, isPaused,
    blackboxTraceCount, autopilot, autopilotRunning, autopilotStopping, autopilotQueued, busy,
    getStageDone
  } = deps

  /** 现在（轮询节拍驱动）：timer 由宿主每 5 秒推进，供计时器与心跳相对时间复用 */
  const cockpitNow = ref(Date.now())
  let cockpitClock: ReturnType<typeof setInterval> | null = null
  onMounted(() => {
    cockpitClock = setInterval(() => { cockpitNow.value = Date.now() }, 5000)
  })
  onBeforeUnmount(() => {
    if (cockpitClock) clearInterval(cockpitClock)
    cockpitClock = null
  })

  const bbState = computed(() => {
    const bb = (stageResults.value.blackbox || {}) as Record<string, unknown>
    const control = (bb.control || {}) as Record<string, unknown>
    return {
      stage: normalized(control.platformStage || session.value?.currentStage) || 'goal',
      terminalReason: normalized(control.terminalReason),
      publicTrace: Array.isArray(bb.publicTrace) ? bb.publicTrace : [],
    }
  })

  /** 相位单源：终态 > 正在暂停 > 运行中 > 排队中 > 已暂停 > 尚未运行。
      stopping（已点暂停、等当前回合返回）必须先于 running/paused，否则同一屏会同时出现
      「正在暂停」与「继续运行 / 已暂停」两套词（2026-12-18 用户走查）。 */
  const blackboxRunPhase = computed<BlackboxRunPhase>(() => {
    if (isTerminal.value) return isInterruptedTerminal.value ? 'interrupted' : 'completed'
    if (autopilotStopping.value) return 'stopping'
    if (autopilotRunning.value) return 'running'
    if (autopilotQueued.value) return 'queued'
    // 进程重启中断（stopped 或旧对账 idle + 进程重启…）同样落「已暂停（可继续运行）」
    if (isPaused.value || autopilot.value.status === 'stopped' || blackboxTraceCount.value > 0
      || isAutopilotInterrupted(autopilot.value.status, autopilot.value.lastError)) return 'paused'
    return 'idle'
  })
  /** 只有「尚未运行 / 已暂停」可开始或继续；正在暂停、排队、运行、终态一律不给启动钮。 */
  const blackboxCanStart = computed(() =>
    !!session.value && !busy.value && (blackboxRunPhase.value === 'idle' || blackboxRunPhase.value === 'paused')
  )
  const blackboxStartLabel = computed(() => (blackboxRunPhase.value === 'paused' ? '继续运行' : '开始运行'))
  const blackboxStartTitle = computed(() => (blackboxStartLabel.value === '继续运行'
    ? '从当前断点继续推进（已完成的目标 / 路径 / 课程不会重跑）'
    : '后台自动推进：目标 → 路径 → 课堂，直到全部课程完成'))

  /** 失败/中断原因：优先 autopilot.lastError，其次黑盒终止原因，最后会话级 error */
  const blackboxFailureText = computed(() => {
    if (!isInterruptedTerminal.value) return ''
    const ap = firstText(autopilot.value.lastError)
    const bb = bbState.value
    if (ap) return ap
    if (bb.terminalReason === 'abandoned') return '实验被人工终止（公开轨迹与评估保留）'
    if (bb.terminalReason) return `实验以 ${bb.terminalReason} 结束`
    return '实验未跑完就结束了，原因未记录（可查看执行日志）'
  })

  /** 当前步骤（相位单源）：排队 / 正在暂停 / 运行中阶段 / 已暂停 / 尚未运行 / 终态 */
  const blackboxStepText = computed(() => {
    if (!session.value) return '会话加载中…'
    switch (blackboxRunPhase.value) {
      case 'queued': return `排队中（第 ${autopilot.value.queuePosition || 1} 位），出现空位自动开始`
      case 'stopping': return '正在暂停：等当前回合返回后停住'
      case 'running': {
        const stage = stageLabel((bbState.value.stage || 'goal') as never)
        return `${stage}阶段 · 已推进 ${Number(autopilot.value.steps || 0)} 步`
      }
      case 'interrupted': return '已中断'
      case 'completed': return '已完成'
      case 'paused': return '已暂停（可继续运行）'
      default: return '尚未运行：点「开始运行」启动后台推进'
    }
  })

  /** 已运行时长：运行/排队/等待暂停时读秒；暂停或终态后冻结在最后活动时间，不再继续涨。 */
  const blackboxElapsedText = computed(() => {
    const started = parseClock(autopilot.value.startedAt)
    if (started == null) return '—'
    const ticking = ['running', 'queued', 'stopping'].includes(blackboxRunPhase.value)
    const ended = parseClock(autopilot.value.completedAt) ?? parseClock(autopilot.value.heartbeatAt)
      ?? parseClock(String(session.value?.updatedAt || ''))
    const end = ticking ? cockpitNow.value : Math.max(started, ended ?? started)
    return durationText(Math.max(0, end - started))
  })

  /** 心跳：autopilot.heartbeatAt 与会话 updatedAt 取较新者（长步骤只在回合边界刷心跳） */
  const blackboxHeartbeatText = computed(() => {
    if (blackboxRunPhase.value === 'idle' && !parseClock(autopilot.value.heartbeatAt)) return '还没有心跳记录'
    const beat = Math.max(parseClock(autopilot.value.heartbeatAt) ?? 0, parseClock(String(session.value?.updatedAt || '')) ?? 0)
    if (!beat) return '还没有心跳记录'
    const age = Math.max(0, cockpitNow.value - beat)
    return `${durationText(age)}前`
  })

  /** 终态「结束于」：心跳在结束后没有意义，改用完成时间（缺失时回退会话更新时间） */
  const blackboxEndedText = computed(() => {
    const raw = firstText(
      autopilot.value.completedAt,
      session.value?.completedAt,
      session.value?.updatedAt
    )
    return raw ? formatTime(raw) : '时间未记录'
  })

  /** 终态结论：已完成哪些阶段、哪些没进入。失败原因由卡内告警条单独承载，不在这里复读。 */
  const blackboxOutcomeText = computed(() => {
    if (!isTerminal.value || blackboxFailureText.value) return ''
    const stageDone = getStageDone()
    const done = stageFlow.filter((st) => stageDone(st)).map((st) => stageLabel(st))
    const rest = stageFlow.filter((st) => !stageDone(st)).map((st) => stageLabel(st))
    /* 用「停在」而不是「已完成」：stageDone 在终态按生命周期推进判定（走到 goal 即算 done），
       并不等于目标真的确认了；这条会话正是 goal 未确认、在目标阶段结束。 */
    if (done.length && rest.length) return `停在${done[done.length - 1]}阶段；${rest.join('、')}未进入。`
    if (done.length === stageFlow.length) return '四个阶段都已完成。'
    return '实验已结束，没有阶段产出。'
  })

  /** 超时判定：运行中且最近活动超过与后端同值的僵尸阈值 */
  const blackboxAgeMs = computed(() => {
    const beat = Math.max(parseClock(autopilot.value.heartbeatAt) ?? 0, parseClock(String(session.value?.updatedAt || '')) ?? 0)
    return beat ? Math.max(0, cockpitNow.value - beat) : 0
  })
  const blackboxStalled = computed(() =>
    autopilotRunning.value && blackboxAgeMs.value > AUTOPILOT_STALE_MS
  )

  const blackboxIdleHint = computed(() => {
    if (blackboxRunPhase.value === 'stopping') return '正在等待当前回合收尾；停住后可以继续运行，进度与对话保留。'
    if (blackboxRunPhase.value === 'paused') {
      return isAutopilotInterrupted(autopilot.value.status, autopilot.value.lastError)
        ? '进程重启已中断，可继续运行：点「继续运行」从断点续跑，已完成部分不会重跑。'
        : '已暂停：点「继续运行」从断点续跑，已完成部分不会重跑。'
    }
    if (blackboxRunPhase.value === 'idle') return '尚未开始推进：点「开始运行」让后台从目标阶段开跑。'
    return ''
  })

  const blackboxRunTone = computed(() => {
    if (blackboxRunPhase.value === 'interrupted') return 'bad'
    if (blackboxStalled.value) return 'warn'
    if (blackboxRunPhase.value === 'running') return 'ok'
    if (['queued', 'stopping', 'paused'].includes(blackboxRunPhase.value)) return 'warn'
    return 'idle'
  })

  /** 顶部控制台的相位说明：与按钮同一套状态机，不再写死「可暂停 / 继续 / 终止」。 */
  const blackboxControlNote = computed(() => {
    switch (blackboxRunPhase.value) {
      case 'queued': return '黑盒模式：不代写回复；正在排队等待运行名额，出现空位会自动开始，也可取消排队。'
      case 'stopping': return '黑盒模式：不代写回复；正在等待当前回合收尾，停住后可继续或终止，进度与对话保留。'
      case 'running': return '黑盒模式：不代写回复；暂停会在当前回合结束后生效。'
      case 'paused': return isAutopilotInterrupted(autopilot.value.status, autopilot.value.lastError)
        ? '黑盒模式：不代写回复；进程重启已中断，可继续运行，进度与对话保留，点「继续运行」从断点续跑。'
        : '黑盒模式：不代写回复；已暂停，进度与对话保留，点「继续运行」从断点续跑。'
      case 'idle': return '黑盒模式：不代写回复；开始后自动推进目标 → 路径 → 课堂，可暂停或终止。'
      default: return ''
    }
  })

  /** 侧栏状态词与 hero pill 同源（排队中 / 运行中 / 正在暂停 / 已暂停 / 尚未运行 / 终态）。 */
  const blackboxRunStageText = computed(() => blackboxStatusWord.value)

  function parseClock(value: unknown): number | null {
    if (!value || typeof value !== 'string') return null
    const t = new Date(value).getTime()
    return Number.isFinite(t) ? t : null
  }
  function durationText(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000))
    if (s < 60) return `${s} 秒`
    const m = Math.floor(s / 60)
    if (m < 60) return `${m} 分 ${s % 60} 秒`
    const h = Math.floor(m / 60)
    return `${h} 小时 ${m % 60} 分`
  }

  const blackboxRerunTitle = computed(() => isTerminal.value
    ? '按原输入重跑本实验：生成一个新会话，运行配置保持不变'
    : '实验结束后（完成、失败或已终止）才能按原输入重跑')

  /** 黑盒状态词单源（2026-12-18 相位表）：hero pill / 当前阶段格 / 侧栏状态卡共用。 */
  const blackboxStatusWord = computed(() => BLACKBOX_PHASE_TEXT[blackboxRunPhase.value])

  return {
    cockpitNow, blackboxCanStart, blackboxStartLabel, blackboxStartTitle, blackboxFailureText,
    blackboxStepText, blackboxElapsedText, blackboxHeartbeatText, blackboxEndedText,
    blackboxOutcomeText, blackboxStalled, blackboxIdleHint, blackboxRunTone, blackboxRunStageText,
    blackboxRerunTitle, blackboxStatusWord, blackboxRunPhase, blackboxControlNote
  }
}

export type WorkspaceBlackbox = ReturnType<typeof useWorkspaceBlackbox>
