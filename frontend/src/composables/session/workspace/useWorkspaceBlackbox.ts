/**
 * 会话工作区 · 黑盒运行态读数（从 useSessionWorkspace 拆出）：
 * 当前步骤 / 已运行时长 / 心跳 / 失败原因 / 终态结论 / 停滞判定 / 状态词。
 * 全部读数来自既有字段（autopilot 状态 + 会话行 + 公开轨迹条数），不新增后端契约。
 * 自动驾驶实例由调方注入（本域不创建、不轮询）；阶段完成判定以 getter 惰性读取。
 */
import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue'
import { firstText, formatTime, normalized, stageLabel } from '@/views/admin/cockpitFormat'
import { AUTOPILOT_STALE_MS } from '@/views/admin/cockpitAutopilot'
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
    session, stageResults, isTerminal, isInterruptedTerminal, isPaused, terminalStatus,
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

  /** 是否可「开始运行」：未终态且自动驾驶不在跑/不排队 */
  const blackboxCanStart = computed(() =>
    !!session.value && !isTerminal.value && !autopilotRunning.value && !autopilotQueued.value && !busy.value
  )
  const blackboxStartLabel = computed(() => {
    if (autopilot.value.status === 'stopped') return '继续运行'
    if (blackboxTraceCount.value > 0) return '继续运行'
    return '开始运行'
  })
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

  /** 当前步骤：排队 / 运行中阶段 / 已停止 / 终态 */
  const blackboxStepText = computed(() => {
    if (!session.value) return '会话加载中…'
    if (autopilotQueued.value) return `排队中（第 ${autopilot.value.queuePosition || 1} 位），出现空位自动开始`
    if (autopilotStopping.value) return '正在暂停：等当前回合返回后停住'
    if (autopilotRunning.value) {
      const stage = stageLabel((bbState.value.stage || 'goal') as never)
      const steps = Number(autopilot.value.steps || 0)
      return `${stage}阶段 · 已推进 ${steps} 步`
    }
    if (isTerminal.value) return blackboxFailureText.value ? '已中断' : '已完成'
    if (autopilot.value.status === 'stopped') return '已暂停（可继续运行）'
    if (blackboxTraceCount.value > 0) return '已暂停（可继续运行）'
    return '尚未运行：点「开始运行」启动后台推进'
  })

  /** 已运行时长：startedAt →（运行中取当前时间 / 结束取 completedAt） */
  const blackboxElapsedText = computed(() => {
    const started = parseClock(autopilot.value.startedAt)
    if (started == null) return '—'
    const ended = parseClock(autopilot.value.completedAt)
    const end = autopilotRunning.value || autopilotQueued.value ? cockpitNow.value : (ended ?? cockpitNow.value)
    return durationText(end - started)
  })

  /** 心跳：autopilot.heartbeatAt 与会话 updatedAt 取较新者（长步骤只在回合边界刷心跳） */
  const blackboxHeartbeatText = computed(() => {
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
    if (autopilotRunning.value || autopilotQueued.value) return ''
    if (isTerminal.value) return ''
    if (blackboxTraceCount.value > 0) return '已暂停：点「继续运行」从断点续跑，已完成部分不会重跑。'
    return '会话已创建但还没有开始推进：点「开始运行」让后台从目标阶段开跑。'
  })

  const blackboxRunTone = computed(() => {
    if (isInterruptedTerminal.value) return 'bad'
    if (blackboxStalled.value) return 'warn'
    if (autopilotRunning.value) return 'ok'
    return 'idle'
  })

  const blackboxRunStageText = computed(() => {
    if (autopilotRunning.value) return '运行中'
    if (autopilotQueued.value) return '排队中'
    if (autopilotStopping.value) return '正在暂停'
    if (isInterruptedTerminal.value) return '已中断'
    if (isTerminal.value) return '已完成'
    if (blackboxTraceCount.value > 0 || autopilot.value.status === 'stopped') return '已暂停'
    return '启动中'
  })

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

  /** 黑盒状态词单源（2026-12-04）：标题 / 01 目标格 / 右栏状态卡共用同一串，避免
      「已创建 + 进行中」「已放弃 + 中断」同屏两套词。口径：启动中 → 运行中 → 已暂停 → 已中断/已完成。 */
  const blackboxStatusWord = computed(() => {
    if (autopilotRunning.value) return '运行中'
    if (autopilotQueued.value) return '启动中 · 排队中'
    if (autopilotStopping.value) return '正在暂停'
    if (isInterruptedTerminal.value) return '已中断'
    if (terminalStatus.value === 'completed') return '已完成'
    if (isPaused.value) return '已暂停'
    if (blackboxTraceCount.value > 0 || autopilot.value.status === 'stopped') return '已暂停'
    return '启动中'
  })

  return {
    cockpitNow, blackboxCanStart, blackboxStartLabel, blackboxStartTitle, blackboxFailureText,
    blackboxStepText, blackboxElapsedText, blackboxHeartbeatText, blackboxEndedText,
    blackboxOutcomeText, blackboxStalled, blackboxIdleHint, blackboxRunTone, blackboxRunStageText,
    blackboxRerunTitle, blackboxStatusWord
  }
}

export type WorkspaceBlackbox = ReturnType<typeof useWorkspaceBlackbox>
