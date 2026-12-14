/**
 * 课堂会话工作区（从 SessionCockpit.vue 拆出，职责边界）：
 * 会话身份 / 双模式载荷加载 / 轮询 / 路径与单课详情 / 阶段与课表状态机 / 自动驾驶 / 生命周期动作 /
 * 排障抽屉与弹层的**状态与动作**（DOM 与开合四件套留在对应子组件）。
 * 单一实例：由主 SFC 调用一次，子组件经 props 消费，不各自重建。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  subPage, closeSubPage, openSession, openSubPage, setSubPageLabel, setSubPageFrom, asSubPageStage, intent
} from '@/views/admin/store'
import { errMsg, liveApiConfig, liveRefreshSeq } from '@/views/admin/live'
import { askConfirm } from '@/views/admin/useConfirm'
import {
  deriveVsLifecycleState, vlabControlsFor,
  type VsControlDef, type VsControlKey, type VsLifecycleState
} from '@/views/admin/vlab-controls'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { statusText } from '@/views/admin/statusText'
import { AUTOPILOT_STALE_MS } from '@/views/admin/cockpitAutopilot'
import { parseLogEntry, virtualLogPhaseZh } from '@/views/admin/sessionLog'
import { useSafePolling } from '@/composables/useSafePolling'
import {
  asRecord, normalized, firstText, boolValue, numberValue,
  conversationMessages, transcriptMessages, formatTime, formatLogTime, stageLabel, pathDeadlineView
} from '@/views/admin/cockpitFormat'
import { useCockpitTraces, timelineKindLabel } from '@/views/admin/cockpitTraces'
import { useCockpitLogs, LOG_WINDOW } from '@/views/admin/useCockpitLogs'
import { buildLessonWrapup, useCockpitWrapup } from '@/views/admin/cockpitWrapup'
import {
  collectPathMilestones, buildPathMilestonesView, buildPathDetailTitle,
  pathReviewDecisionLabelOf, pathReviewStatusLabelOf
} from '@/views/admin/cockpitPathViews'
import {
  buildLearnLessons, buildLessonTree, lessonNumberOf, countDoneLessons,
  type LearnLesson, type TeachHistoryItem
} from '@/views/admin/cockpitLessons'
import { useCockpitStages, stageFlow, type StageKey } from '@/views/admin/cockpitStages'
import { useCockpitAutopilot, autopilotDriverLine } from '@/views/admin/cockpitAutopilot'

export const CLASSROOM_EMPTY_TEXT = '该课堂暂未记录可展示消息。'
export const PATH_NOT_READY_TITLE = '路径尚未准备好启动教学'
export const BLACKBOX_CONTROL_BLOCK = '黑盒模式不提供手动操作'
/** 终态下「推进」类动作的禁用原因（单步 / 自动两处共用，同文件复读由 R6 治理） */
export const TERMINAL_STEP_BLOCK = '课堂已结束，不能继续推进'
export const FRICTION_LABEL: Record<string, string> = { none: '无', low: '低', normal: '正常', high: '高', stress_test: '压力测试' }

export function useSessionWorkspace() {
  const sessionId = computed(() => subPage.value?.id || '')
  const shortId = computed(() => (sessionId.value.length > 20 ? `…${sessionId.value.slice(-16)}` : sessionId.value))

  /* 双模式：session=虚拟会话控制台（原行为 100% 保留）；session-real=真实教学/目标会话只读控制台 */
  const isRealMode = computed(() => subPage.value?.view === 'session-real')
  /** 会话所属画像 id（从会话 API 的 virtual_learner_profiles 取；无 from 时用于回二级画像） */
  const sessionProfileId = computed(() => {
    const p = (session.value?.virtual_learner_profiles || {}) as Record<string, unknown>
    return String(p.id || '')
  })
  const route = useRoute()
  const router = useRouter()
  /** 返回：有来源 → 回来源页；否则回该会话所属画像（二级）；都没有 → 回一级 */
  function goBack() {
    const from = subPage.value?.from
    if (from) {
      closeSubPage()
      return
    }
    const pid = sessionProfileId.value
    if (pid) {
      // from 记座舱自身（view/id/label）：画像页的返回键才能回到本座舱，否则断环掉回一级列表
      const cur = subPage.value
      openSubPage('virtual', pid, cur ? { from: { view: cur.view, id: cur.id, label: cur.label } } : undefined)
      return
    }
    closeSubPage()
  }
  const realKind = ref<'teaching' | 'goal'>('teaching')
  /* 真实模式时间线（后端合成）与虚拟模式日志原文（统一时间线三流合并用） */
  const timelineEntries = ref<Array<{ time: string; kind: string; title: string; detail: string; raw?: string }>>([])
  const rawLogs = ref<Record<string, unknown>[]>([])

  const session = ref<Record<string, unknown> | null>(null)
  /** 首次加载失败标记：refresh 失败原本只 toast，session 恒 null 时页面会永远「加载中…」 */
  const sessionLoadFailed = ref(false)
  const {
    logsFailed, logBox, logFollowsBottom, logPhaseFilter,
    logPhases, filteredLogs, onLogScroll, scrollToBottom, appendLogs, resetLogs
  } = useCockpitLogs()

  const pathStatus = ref<Record<string, unknown> | null>(null)
  const pathStatusFailed = ref(false)
  const teachingDetail = ref<Record<string, unknown> | null>(null)
  /* 真实单课载荷缓存（键 = 课堂会话 id；随本座舱实例存亡）：课程树来回切换不重复打接口 */
  const realLessonCache = new Map<string, Record<string, unknown>>()
  const teachingDetailFailed = ref(false)
  const teachingDetailLoading = ref(false)
  /** 当前查看课时的 wrapup 总结数据 */
  const lessonWrapup = computed(() => buildLessonWrapup(teachingDetail.value))

  /** 单课 wrapup 的 LSS/KTL 读数：后端可能是 0–10 或 0–100，页面统一按 0–100 整数展示。 */
  function scoreText(v: number | null): string {
    if (v == null) return '—'
    const n = Number(v)
    return String(Math.round(Math.abs(n) <= 10 ? n * 10 : n))
  }

  /** P1#7 课时健康读数：真实模式且有总结时上提首屏（理解/参与/LSS/KTL/困惑点）。
      口径=当前查看课时单课读数（前端唯一可得），会话级聚合需后端，title 如实说明。 */
  const selectedTeachingSessionId = ref('')

  const busy = ref(false)

  const stageResults = computed(() => (session.value?.stageResults || {}) as Record<string, unknown>)
  const runtime = computed(() => (session.value?.runtime || {}) as Record<string, unknown>)
  const stageStatus = computed(() => (runtime.value.stageStatus || {}) as Record<string, Record<string, unknown>>)
  const {
    refereeTrace, refereeTraceCount,
    privateStateTrace, privateStateTraceCount, parseBlackbox, refereeTraceViews,
    hasTraceFlows, unifiedTimeline, resetTraces
  } = useCockpitTraces(stageResults, isRealMode, rawLogs)

  /* ---- 预算消耗（三级页顶栏预警条）：runtimeStats.aiCalls / 后端解析的成本上限 ---- */
  const budgetUsage = computed(() => {
    const rs = (stageResults.value.runtimeStats || {}) as Record<string, unknown>
    const used = Number(rs.aiCalls) || 0
    // 唯一事实来源：后端下发的 budget（故事级 > 画像级 > 不限）。前端不再自行猜测默认值。
    const serverBudget = (session.value?.budget || {}) as Record<string, unknown>
    const costCeiling = serverBudget.costCeiling
    if (serverBudget.unlimited === true || costCeiling === null || costCeiling === undefined) {
      return { used, limit: null, unlimited: true }
    }
    const limit = Number(costCeiling)
    if (!Number.isFinite(limit) || limit <= 0) {
      return { used, limit: null, unlimited: true }
    }
    return { used, limit: Math.max(1, limit), unlimited: false }
  })
  const budgetPct = computed(() => {
    if (budgetUsage.value.unlimited || !budgetUsage.value.limit) return 0
    return Math.min(100, Math.round((budgetUsage.value.used / budgetUsage.value.limit) * 100))
  })
  const budgetTone = computed(() => {
    if (budgetUsage.value.unlimited) return 'ok'
    const pct = budgetPct.value
    if (pct >= 90) return 'full'
    if (pct >= 70) return 'warn'
    return 'ok'
  })
  const budgetBadgeCls = computed(() => (budgetTone.value === 'full'
    ? 'mk-badge--bad'
    : budgetTone.value === 'warn' ? 'mk-badge--warn' : 'mk-badge--muted'))

  const isBlackbox = computed(() => !!(stageResults.value.blackbox || stageResults.value.experiment))
  const blackboxTraceCount = computed(() => {
    const bb = (stageResults.value.blackbox || {}) as Record<string, unknown>
    const trace = bb.publicTrace
    return Array.isArray(trace) ? trace.length : 0
  })
  /** 模式声明单源（2026-10-04 全站评审 P3#13）：真实会话 chip 吸收控制台「只读监控」条的语义，
      同屏只此一处；黑盒/辅助口径不变（黑盒控制台内另有专项声明条） */
  const modeText = computed(() => (isRealMode.value
    ? (realKind.value === 'goal' ? '真实目标对话' : '真实课堂')
    : isBlackbox.value ? '黑盒模式' : '辅助模式'))
  /** 终态全集（#135）：与教学会话列表页同口径——timeout/finalization_failed/discarded/superseded
   *  也是终态，不能再按「进行中」轮询/给操作按钮。 */
  const TERMINAL_STATUSES = ['completed', 'failed', 'abandoned', 'timeout', 'finalization_failed', 'discarded', 'superseded']
  /** 中断类终态：阶段条当前阶段不能算完成（#135）；completed 不在此列 */
  const INTERRUPTED_TERMINAL_STATUSES = ['failed', 'abandoned', 'timeout', 'finalization_failed', 'discarded', 'superseded']
  const isTerminal = computed(() => {
    const st = normalized(session.value?.status || runtime.value.status)
    return TERMINAL_STATUSES.includes(st)
  })
  const terminalStatus = computed(() => normalized(session.value?.status || runtime.value.status))
  const isFailedTerminal = computed(() => ['failed', 'abandoned'].includes(terminalStatus.value))
  const isInterruptedTerminal = computed(() => INTERRUPTED_TERMINAL_STATUSES.includes(terminalStatus.value))
  /* ===== 黑盒运行态读数（2026-12-04 座舱盲盒修复） =====
     黑盒会话在主区没有阶段正文，此前整片空白；这组读数把「后台到底在不在跑」变成可读事实：
     当前步骤、已运行时长、最近心跳、失败原因。全部来自已有字段（autopilot 状态 + 会话行 +
     logs 条数），不新增后端契约。 */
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
    const done = stageFlow.filter((st) => stageDone(st)).map((st) => stageLabel(st))
    const rest = stageFlow.filter((st) => !stageDone(st)).map((st) => stageLabel(st))
    /* 用「停在」而不是「已完成」：stageDone 在终态按生命周期推进判定（走到 goal 即算 done），
       并不等于目标真的确认了；这条会话正是 goal 未确认、在目标阶段结束。 */
    if (done.length && rest.length) return `停在${done[done.length - 1]}阶段；${rest.join('、')}未进入。`
    if (done.length === stageFlow.length) return '四个阶段都已完成。'
    return '实验已结束，没有阶段产出。'
  })

  /** 超时判定：运行中且最近活动超过与后端同值的僵尸阈值 */
  const blackboxStalled = computed(() =>
    autopilotRunning.value && blackboxAgeMs.value > AUTOPILOT_STALE_MS
  )
  const blackboxAgeMs = computed(() => {
    const beat = Math.max(parseClock(autopilot.value.heartbeatAt) ?? 0, parseClock(String(session.value?.updatedAt || '')) ?? 0)
    return beat ? Math.max(0, cockpitNow.value - beat) : 0
  })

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
  /* 手动停止（emergencyStop）后后端写 status=failed + stageResults.teaching.manualStop */
  const manualStopped = computed(() =>
    learningResult.value.manualStop === true
    || stageStatus.value.learning?.manualStop === true
  )
  /* F27：授课超时标记在 stageResults.learning.taskRuntime（teaching-session-ops 把 teaching 态
     整包搬进 learning 分支再落 failed；teaching 分支仍是 active 态，不能读那边） */
  const teachingTimedOut = computed(() =>
    normalized(asRecord(asRecord(stageResults.value.learning).taskRuntime).status) === 'timeout')
  /* 暂停标志（2026-11-29 修正）：历史 pause API 写 stageResults.teaching.paused=true，
     真实会话控制台则把暂停落在 runtime.status / stageStatus.learning.status = 'paused'。
     此前只认前两处布尔字段，列表状态「已暂停」进详情后仍读成「进行中」。
     paused:true 与 status:'paused' 两种写法都收，避免不同入口载荷不一致。 */
  const isPaused = computed(() =>
    learningResult.value.paused === true
    || stageStatus.value.learning?.paused === true
    || normalized(stageStatus.value.learning?.status) === 'paused'
    || normalized(runtime.value.status) === 'paused'
    || normalized(asRecord(stageResults.value.learning).status) === 'paused'
  )

  /* 双轴状态（与一/二级页同源）：生命周期合成态 + 阶段条输入。
     派生本体在 vlab-controls（单一实现，画像页与这里共用同一套优先级）；本计算只把字段喂进去。 */
  const runLifecycleState = computed(() =>
    deriveVsLifecycleState({
      status: normalized(session.value?.status),
      teachingPaused: isPaused.value,
      manualStopped: manualStopped.value,
      autopilotStatus: autopilot.value.status
    })
  )
  /* 阶段条输入（runStageForBar/runStageTaskProgress 已随 RunStageBar 移除；阶段展示收敛进「阶段推进」stepper） */

  /**
   * 状态点健康档（R2，与 RunStateBadge 同源：runHealthTone → runStateTone）。
   * 页头：会话未加载 → muted（「暂无数据」），不猜成「需关注」。
   */

  /**
   * 「运行状态」卡状态点：自动驾驶终态优先，无自动驾驶状态时回到会话生命周期。
   * 失败 / 未完成（疑似卡死）/ 收尾失败 必须落到 bad —— 与同一张卡里
   * .cp-run__autopilot-result--bad 的判定保持一致，不再显示灰点。
   */
  const {
    autopilot, autopilotRunning, autopilotStopping, autopilotQueued,
    autopilotStartDisabled, autopilotStartTitle, autopilotResultText, autopilotHealth
  } = useCockpitAutopilot(
    stageResults, session, busy, isTerminal, isPaused, runLifecycleState,
    // 惰性读取：hasPath 在本文件后半段才定义（computed 求值发生在渲染时，不会踩 TDZ）
    computed(() => hasPath.value)
  )

  /** 辅助模式启动/恢复按钮（2026-12-10 启停走查）：暂停后同一颗按钮写「继续运行」。
      此前写死「自动驾驶」，读者得自己把「刚停过一次」和「可以续跑」拼起来；
      黑盒档已有同义标签，两档在这里对齐。 */
  const assistedAutopilotLabel = computed(() =>
    !isTerminal.value && autopilot.value.status === 'stopped' ? '继续运行' : '自动驾驶'
  )

  /** 驱动器行（2026-10-19 运营走查）：排队位置与心跳年龄——「在跑」与「在跑但不动」的唯一区分证据。
      心跳年龄要读秒，所以随轮询节拍走一个时钟：refresh 成功时打点；终态不再轮询即不再打点，
      而此时驱动器行本身也不再渲染。 */
  const clockTick = ref(Date.now())
  const autopilotDriver = computed(() => autopilotDriverLine(
    {
      ...autopilot.value,
      // 长步骤（一整节课十几分钟）心跳只在步骤边界刷新；会话行 updatedAt 随每次教学写入前进，
      // 用它作为「还在动」的补充证据，避免把正常上课显示成「可能卡住」。
      lastActivityAt: typeof session.value?.updatedAt === 'string' ? session.value.updatedAt : null
    },
    clockTick.value
  ))

  /* 阶段分页：阶段条即 tab，默认跟随 currentStage；控制面板与日志常驻 */
  const activeTab = ref<StageKey>('goal')

  /* ===== 会话所属学习者（2026-10-18 用户走查「三处都没有跳学习者详情的按钮」） =====
     真实会话载荷的 learner 块由后端从会话行 users 关系投影（缺用户为 null，不拿会话 id 冒充）。
     页头因此能回答「这是谁的会话」，并给出唯一入口「查看学习者」；返回时靠 subPage.from
     回到本座舱的同一页签（from 带 stage，2026-10-18 起）。 */
  const learner = computed(() => {
    const l = (session.value as { learner?: { id?: unknown; name?: unknown; email?: unknown } } | null)?.learner
    const id = String(l?.id || '')
    if (!id) return null
    return { id, name: String(l?.name || ''), email: String(l?.email || '') }
  })

  /* 刷新/深链兜底（2026-11-11）：URL 没带 from（或旧的分享链接根本没有 from）时，
     用真实课堂载荷里的 learner 块反查来源，补回「用户账号 / cs」这一层。
     只补真实课堂（kind=teaching）：虚拟会话沿用 profile/画像返回链，目标对话的返回
     目标是列表，都不在这里改；载荷没有 learner（如全局教学会话列表里没有归属用户的
     旧数据）就保持无来源，返回键回退「教学会话」列表，绝不硬编人名。
     这里直接在 refresh 成功后补，不用 watch：避免组件卸载后残留 watcher 把旧实体写进下一实例。 */
  function reconstructFromLearner(kind: string, sessionId: string) {
    if (kind !== 'teaching') return
    const sp = subPage.value
    if (!sp || sp.id !== sessionId) return
    const l = (session.value as { learner?: { id?: unknown; name?: unknown } } | null)?.learner
    const id = String(l?.id || '')
    if (!id) return
    /* 已有不同来源（如从画像/学习状态进来）不动；同来源只补缺字段。 */
    if (sp.from && (sp.from.view !== 'user' || sp.from.id !== id)) return
    setSubPageFrom({
      view: 'user',
      id,
      label: String(l?.name || '') || `…${id.slice(-8)}`,
      /* 返回落回「教学会话」页签（学习者详情里点进来的原上下文） */
      tab: 'sessions'
    })
  }

  /** 执行日志（按 sessionId 归组）：真实会话在列表里只有只读座舱，异常排查面放在座舱里 */
  function goExecLogs() {
    if (!sessionId.value) return
    /* 按会话查时时间档取「全部」：会话可能跨月（这条路径 10-01 创建），而执行日志页
       默认「近 7 天」——深链过去必然一页空，看着像日志丢了。会话 ID 已把范围收窄，
       不需要再叠时间窗；同时也清掉上一次排查遗留的 today/近 7 天。 */
    intent.timeRange = 'all'
    openSession(sessionId.value)
  }

  /** 会话评审报告（2026-11-22 审计）：黑盒终态会话直达双评估报告页，自动生成。
   *  2026-12-10：把操控台的来源画像带成 fromProfile——否则从「画像 → 座舱 → 评审报告」
   *  进来后报告页没有「返回画像」入口；报告深链本身由 AdminConsole 按场景级目标处理，
   *  不再被 subPage.from 的「返回来源页」逻辑带回画像。 */
  function goSessionAudit() {
    if (!sessionId.value) return
    const from = subPage.value?.from
    const fromProfile = from?.view === 'virtual' ? from.id : ''
    void router.push({
      path: '/admin/session-audit',
      query: fromProfile
        ? { session: sessionId.value, fromProfile }
        : { session: sessionId.value }
    })
  }

  /* 排障抽屉（2026-11-30）：日志与诊断轨迹不再常驻右栏，默认收起。 */
  const sidebarOpen = reactive({ run: true, review: false })
  const logsDrawerOpen = ref(false)
  const logsDrawerTab = ref<'logs' | 'trace'>('logs')
  function openLogsDrawer(tab: 'logs' | 'trace' = 'logs'): void {
    logsDrawerTab.value = tab === 'trace' && hasTraceFlows.value ? 'trace' : 'logs'
    logsDrawerOpen.value = true
  }
  function closeLogsDrawer(): void {
    logsDrawerOpen.value = false
  }
  /** 抽屉两个视图的 roving tabindex：左右方向键切换并移动焦点。 */
  function onDrawerTabKeydown(e: KeyboardEvent): void {
    if (!hasTraceFlows.value) return
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    logsDrawerTab.value = logsDrawerTab.value === 'logs' ? 'trace' : 'logs'
    void nextTick(() => {
      const host = e.currentTarget as HTMLElement | null
      const target = host?.querySelector<HTMLButtonElement>(`[role="tab"][aria-selected="true"]`)
      target?.focus()
    })
  }
  /** 右栏只剩虚拟/黑盒的阶段卡；真实会话的日志与诊断已进抽屉，不再保留 340px 空栏。 */
  const showSidebar = computed(() => !isRealMode.value)

  /** 阶段落点写进 URL（?stage=goal|path|learning|wrapup）。
   *  为什么不在 selectStageTab 里只改 activeTab：AdminConsole 只在 view/id/from 变化时 push，
   *  单改 stage 不会触发 URL 同步；刷新/分享「直接看总结」就会丢落点。这里直接 replace 当前历史项，
   *  与学习者详情的页签路由化（?tab=）同一口径；浏览器后退仍回上一页，前进/刷新保留当前阶段。 */
  function syncStageQuery(st: StageKey) {
    const cur = typeof route?.query?.stage === 'string' ? route.query.stage : ''
    if (cur === st) return
    if (router?.replace) {
      void router.replace({ query: { ...(route?.query || {}), stage: st } })
    }
  }
  function selectStageTab(st: StageKey) {
    /* 黑盒运行中锁页签：阶段正文不渲染，切了只会看到同一张盲盒卡；
       终态放开，读者要复盘目标对话 / 路径 / 课程时不再被锁死（2026-12-10）。 */
    if (isBlackbox.value && !isTerminal.value) return
    activeTab.value = st
    /* 同步内存落点：从座舱进学习者详情再返回时（subPage.from.stage）仍落同一阶段 */
    if (subPage.value && subPage.value.stage !== st) {
      subPage.value = { ...subPage.value, stage: st }
    }
    syncStageQuery(st)
  }

  /** 路径任务行 → 学习页签：有课堂会话就选中该课（当前/历史走同一套），再切页签。 */
  function openPathLesson(taskId: string) {
    const lesson = learnLessons.value.find((l) => l.taskId === taskId)
    const teachingId = lesson?.teachingSessionId || ''
    if (teachingId) {
      if (teachingId === firstText(bindings.value.teachingSessionId)) showCurrentTeaching()
      else showArchivedTeaching(teachingId)
    }
    selectStageTab('learning')
  }

  /* URL 阶段 ↔ 页签（刷新/深链/前进后退）：stage 合法就落该阶段；显式传了非法值（?stage=xxx）
     回落到目标阶段，不让一个拼错的分享链接停在任意页。阶段缺席时保留初始化/自动跟随结果。 */
  watch(
    () => (typeof route?.query?.stage === 'string' ? route.query.stage : undefined),
    (raw) => {
      if (isBlackbox.value) return
      const st = asSubPageStage(raw)
      if (st) {
        if (activeTab.value !== st) activeTab.value = st
        return
      }
      if (raw) activeTab.value = 'goal'
    }
  )

  /** stepper 键盘契约（2026-10-06 审核 #74）：role=tablist/tab 需 ←/→（+Home/End）切换
      与 roving tabindex（未选中项 tabindex=-1 已由模板承担），键盘用户不必 Tab 走过四页签。
      焦点随后移到新选中页签（tab 元素本身）。 */
  function onStepKeydown(e: KeyboardEvent) {
    if (isBlackbox.value) return
    const idx = stageFlow.indexOf(activeTab.value)
    if (idx < 0) return
    let next = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % stageFlow.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + stageFlow.length) % stageFlow.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = stageFlow.length - 1
    if (next < 0) return
    e.preventDefault()
    const target = stageFlow[next]
    selectStageTab(target)
    void nextTick(() => document.getElementById(`cp-tab-${target}`)?.focus())
  }

  const bindings = computed(() => {
    const fromRuntime = (runtime.value.bindings || {}) as Record<string, unknown>
    const fromSession = (session.value?.bindings || {}) as Record<string, unknown>
    return {
      goalConversationId:
        fromRuntime.goalConversationId ||
        fromSession.goalConversationId ||
        session.value?.goalConversationId ||
        stageStatus.value.goal?.conversationId ||
        null,
      learningPathId:
        fromRuntime.learningPathId ||
        fromSession.learningPathId ||
        session.value?.learningPathId ||
        null,
      teachingSessionId:
        fromRuntime.teachingSessionId ||
        fromSession.teachingSessionId ||
        session.value?.teachingSessionId ||
        stageStatus.value.learning?.teachingSessionId ||
        null,
      currentTaskId:
        fromRuntime.currentTaskId ||
        fromSession.currentTaskId ||
        session.value?.currentTaskId ||
        stageStatus.value.learning?.currentTaskId ||
        null
    }
  })

  const goalResult = computed(() => asRecord(stageResults.value.goal))
  const pathReview = computed(() => asRecord(stageResults.value.path_review || stageResults.value.pathReview))
  /* 后端 stageResults 只写 teaching 键；learningResult 统一读 teaching 分支 */
  const learningResult = computed(() => asRecord(stageResults.value.teaching))
  const conversations = computed(() => asRecord(session.value?.conversations))
  const goalConversationMessages = computed(() => conversationMessages(asRecord(conversations.value.goal).messages))
  const fallbackLearnConversationMessages = computed(() => transcriptMessages(asRecord(conversations.value.learning).messages))
  const teachingSessionHistory = computed(() => {
    const history = learningResult.value.teachingSessionHistory
    if (!Array.isArray(history)) return [] as TeachHistoryItem[]
    const seen = new Set<string>()
    return history.map(asRecord).map((item) => ({
      id: firstText(item.teachingSessionId),
      taskId: firstText(item.taskId),
      taskTitle: firstText(item.taskTitle),
      // 终态随行（completed/discarded/...）：同课多会话时 buildLearnLessons 挑有总结的那条
      status: normalized(item.status),
      // 是否真有 wrapup 以库为准（2026-12-12）：completed 也可能是 0 消息的空会话
      hasWrapup: typeof item.hasWrapup === 'boolean' ? item.hasWrapup : undefined,
      // 总结出处行：该课次什么时候上的
      startTime: firstText(item.startTime),
      /* 建议归位（2026-12-05）：后端 teachingSessionHistoryOf 已按课次下发
         hasAdvisory / advisoryAt / advisoryStatus（建议本体按 sessionId 存，从不覆盖），
         这里原样透传给课表树做逐课标记。 */
      hasAdvisory: item.hasAdvisory === true,
      advisoryAt: firstText(item.advisoryAt),
      advisoryStatus: (['pending', 'adopted', 'adopt_pending', 'dismissed'] as const)
        .includes(item.advisoryStatus as never)
        ? (item.advisoryStatus as TeachHistoryItem['advisoryStatus'])
        : undefined,
    })).filter((item) => item.id && !seen.has(item.id) && !!seen.add(item.id))
  })
  const teachingDetailMessages = computed(() => transcriptMessages(teachingDetail.value?.messages))
  const learnConversationMessages = computed(() =>
    teachingDetailMessages.value.length ? teachingDetailMessages.value : fallbackLearnConversationMessages.value
  )

  const displayedTeachingSessionId = computed(() => firstText(
    teachingDetail.value?.id,
    selectedTeachingSessionId.value,
    bindings.value.teachingSessionId
  ))
  /* Path : Learn = 1 : N。课程列表以 Path 任务树为数据源，
     每节课的课堂 id 从 teachingSessionHistory / 当前绑定推导，点击切换 transcript。 */
  const learnLessons = computed<LearnLesson[]>(() => buildLearnLessons(pathMilestonesView.value, teachingSessionHistory.value, {
    currentTaskId: firstText(bindings.value.currentTaskId, learningResult.value.currentTaskId),
    currentTeachingId: firstText(bindings.value.teachingSessionId),
    runtimeStatus: normalized(learningTaskRuntime.value.status)
  }))
  const lessonTree = computed(() => buildLessonTree(pathMilestonesView.value, learnLessons.value))
  function lessonNumber(taskId: string) {
    return lessonNumberOf(learnLessons.value, taskId)
  }

  const activeLesson = computed(() =>
    learnLessons.value.find((l) => l.state === 'active' || l.state === 'failed') || null
  )
  const viewedLesson = computed(() => {
    const displayedId = displayedTeachingSessionId.value
    return learnLessons.value.find((l) => l.teachingSessionId && l.teachingSessionId === displayedId)
      || activeLesson.value
      || null
  })
  function openLesson(lesson: LearnLesson) {
    if (!lesson.teachingSessionId) return
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    if (lesson.teachingSessionId === currentTeachingId) {
      showCurrentTeaching()
    } else {
      showArchivedTeaching(lesson.teachingSessionId)
    }
  }

  /* 课程按钮点击：已有课堂 → 查看对话；未开始（pending）→ 手动选择从该课开始学习。
     用途：当前课卡住（如回合预算耗尽）时，可跳过直接学习后续课程，不再被 disabled 锁死。 */
  /** 真实会话行是只读的：可看（已完成的课能翻对话），但「从该课开始学习」是虚拟会话专属能力
      （后端 /virtual-learners/sessions/:id/start-learning 只认 virtual_sessions）—— 实测点未开始的课
      确认后必然「启动失败：模拟会话不存在」。按仓库既有先例（学习总结页对真实会话即渲染只读行、
      不给假入口）收口，不提供这个动作。 */
  function isLessonReadonly(l: LearnLesson): boolean {
    return isRealMode.value && !l.teachingSessionId
  }
  function lessonActionTitle(l: LearnLesson): string {
    if (l.teachingSessionId) return '查看课堂对话'
    if (l.state === 'done') return isRealMode.value ? '该课时未关联可查看的课堂会话' : '已完成'
    if (isRealMode.value) return '真实会话不可从后台启动学习。仅在虚拟学习者会话下可从该课开始'
    return '尚未开始（跳过当前卡住的课）'
  }
  async function onLessonClick(l: LearnLesson) {
    if (l.teachingSessionId) {
      openLesson(l)
      return
    }
    if (isRealMode.value) return
    const id = sessionId.value
    if (!id || busy.value) return
    const ok = await askConfirm({
      title: '从该课开始学习',
      message: `将从「第 ${lessonNumber(l.taskId)} 课 · ${l.title}」开始学习（跳过当前卡住的课）。\n已完成课程进度保留，未开始课程不会受影响。`,
      confirmText: '开始学习',
      danger: false
    })
    if (!ok) return
    busy.value = true
    try {
      await adminVirtualLearnersApi.startVirtualLearning(id, { taskId: l.taskId })
      toast.success(`已从「第 ${lessonNumber(l.taskId)} 课」开始学习`)
      if (!pollingActive.value && !isTerminal.value) startPolling()
      void refresh()
    } catch (e) {
      toast.error(`启动失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }

  /* Learn 空态只反映 Learn 自身状态，不写跨阶段操作引导（解耦：引导在各页操作区与按钮 tooltip） */
  const learnEmptyHint = computed(() => {
    if (isRealMode.value) {
      if (!hasPath.value) return '该真实会话尚未开始学习（无关联教学记录）。'
      if (!bindings.value.teachingSessionId) return '该真实会话尚无课堂记录。'
      return CLASSROOM_EMPTY_TEXT
    }
    if (teachingDetailFailed.value) return '教学记录获取失败，请重试。'
    if (teachingSessionHistory.value.length) return CLASSROOM_EMPTY_TEXT
    if (!hasPath.value) return '尚未启动教学。'
    if (learningBlockedReason.value) return `尚未启动教学：${learningBlockedReason.value}`
    return '尚未启动教学。'
  })
  const pathStatusPath = computed(() => asRecord(pathStatus.value?.path))
  const pathGenerationStatus = computed(() => {
    const value = pathStatusPath.value.generationStatus ?? pathStatus.value?.generationStatus
    return asRecord(value)
  })
  const pathId = computed(() => firstText(
    bindings.value.learningPathId,
    pathStatus.value?.learningPathId,
    pathStatusPath.value.id,
    stageStatus.value.path?.learningPathId
  ))
  const pathStateValues = computed(() => [
    normalized(pathStatus.value?.status),
    normalized(pathStatusPath.value.status),
    normalized(pathStatusPath.value.generationStatus),
    normalized(pathStatus.value?.generationStatus),
    normalized(pathGenerationStatus.value.status),
    normalized(pathGenerationStatus.value.core),
    normalized(pathGenerationStatus.value.stageDesign),
    normalized(pathGenerationStatus.value.phase)
  ].filter(Boolean))
  const pathGenerationInProgress = computed(() =>
    pathStateValues.value.some((state) => ['generating', 'pending', 'queued', 'processing', 'in_progress', 'running'].includes(state))
  )
  const pathGenerationFailed = computed(() =>
    pathStateValues.value.some((state) => ['failed', 'error', 'cancelled'].includes(state))
  )
  const hasPath = computed(() =>
    !!(pathId.value || stageStatus.value.path?.generated)
  )
  const pathGeneratedOrReady = computed(() =>
    hasPath.value
    && !pathGenerationInProgress.value
    && !pathGenerationFailed.value
    && !['not_started', 'not_found'].includes(normalized(pathStatus.value?.status))
  )
  const pathStartable = computed(() => {
    const value = boolValue(pathStatusPath.value.canStartLearning)
      ?? boolValue(pathStatus.value?.canStartLearning)
    return value === true
  })
  const learningBlockedReason = computed(() => firstText(
    pathStatusPath.value.learningBlockedReason,
    pathStatus.value?.learningBlockedReason
  ))
  const pathMilestones = computed(() => collectPathMilestones(pathStatusPath.value, pathStatus.value, stageResults.value.path))

  /* Path 内容展示：标题/元信息/里程碑/任务（读 path-status 的完整结构；真实模式读 stageResults.path）。
     2026-10-12 拍板：路径不再有独立详情页，Path 页签即路径内容本体（PathJourneyPanel 自取
     getPathDetail 全量行）；路径难度/体量/里程碑数不再在页签头复读，截止原文收敛到「目标」页。 */
  const pathDetailTitle = computed(() => buildPathDetailTitle(pathStatusPath.value, stageResults.value.path))
  /* 路径截止日（2026-10-28 数据审计）：session-console 的 path 视图带出 deadline/deadlineText。
     2026-12-01 起不再挂在路径页签头，只在「目标」页作为时间维度的补充（结构化截止日优先）。
     2026-12-05 右栏改复用 C 端确认面板后，面板本身不含截止原文，这里保留一行轻量补充。 */
  const pathDeadline = computed(() => pathDeadlineView(asRecord(session.value?.path).deadline, asRecord(session.value?.path).deadlineText))
  const pathMilestonesView = computed(() => buildPathMilestonesView(pathMilestones.value, firstText(bindings.value.currentTaskId)))
  /* 路径自身生命周期状态（active/completed/…）：真实控制台由 session-console 的 resolvePathView
     带在 stageResults.path（顶层 path 同源），虚拟控制台走 path-status 接口。
     H1 换成路径名后 hero 状态 pill 要用它，不能再拿目标对话/课堂会话的 status 顶替
     （2026-11-02 P0-3：目标对话已完成、它生成的路径仍在学，同一枚绿「已完成」被读成路径学完了）。 */
  const pathLifecycleStatus = computed(() => normalized(firstText(
    pathStatusPath.value.status,
    pathStatus.value?.status,
    asRecord(stageResults.value.path).status,
    asRecord(session.value?.path).status
  )))

  /* Path 评审展示：stageResults.path_review */
  const pathReviewStatus = computed(() => normalized(pathReview.value.status))
  const pathReviewDecision = computed(() => normalized(pathReview.value.decision) || 'pending')
  const pathReviewDecisionLabel = computed(() => pathReviewDecisionLabelOf(pathReviewDecision.value))
  const pathReviewStatusLabel = computed(() => pathReviewStatusLabelOf(pathReviewStatus.value))
  const pathReviewReaction = computed(() => firstText(pathReview.value.reaction))
  const pathReviewConcern = computed(() => firstText(pathReview.value.biggestConcern))
  const pathReviewChanges = computed(() => {
    const list = pathReview.value.visibleRequestedChanges
    return Array.isArray(list) ? list.map((item) => String(item || '').trim()).filter(Boolean) : []
  })
  const pathReviewTime = computed(() => {
    const raw = firstText(pathReview.value.reviewedAt)
    return raw ? formatTime(raw) : ''
  })
  const pathReviewReplan = computed(() => {
    const replan = asRecord(pathReview.value.replan)
    if (!Object.keys(replan).length) return ''
    if (pathReviewStatus.value === 'replanning') return '正在根据评审意见重新规划路径…'
    if (pathReviewStatus.value === 'replanned') return '已根据评审意见生成新版路径，请再次评审。'
    return ''
  })
  /* Path 空态同样只反映状态，不写跨阶段操作引导；真实模式明示数据边界 */
  const pathEmptyHint = computed(() => {
    if (isRealMode.value) return '该真实会话尚未生成路径（无关联学习路径）。'
    /* 终态黑盒：运行已经在目标阶段结束，再说「目标未确认」会和阶段条 ✓ / 右栏
       「目标澄清已结束」打架——只陈述事实：这次没有生成路径。 */
    if (isBlackbox.value && isTerminal.value) return '本次黑盒运行在目标阶段结束，未生成路径。'
    return goalConverged.value ? '尚无路径。' : '尚无路径：目标未确认。'
  })

  /** 后端原始阶段（teaching/goal/path/summary）：生命周期控件按它收窄能力，
   *  不能用下面归一后的 currentStage（那里 teaching→learning） */

  const currentStage = computed(() => {
    const raw = String(runtime.value.currentStage || session.value?.currentStage || 'goal').toLowerCase()
    // 后端枚举是 teaching，前端统一用 learning；兼容旧日志里的 learn/teach 别名
    if (raw === 'teaching' || raw === 'learn' || raw === 'teach') return 'learning'
    if (raw === 'summary') return 'wrapup'
    return raw
  })

  const goalConverged = computed(() => {
    const goalStage = normalized(goalResult.value.finalStage || goalResult.value.stage || stageStatus.value.goal?.stage)
    return stageStatus.value.goal?.ready === true
      || ['ready', 'completed'].includes(goalStage)
      || effectiveStageIndex.value >= 1
      || hasPath.value
  })

  const pathReviewAccepted = computed(() => {
    const reviewStatus = normalized(pathReview.value.status)
    const runtimeReview = asRecord(stageStatus.value.path?.review)
    const decision = normalized(pathReview.value.decision || runtimeReview.decision)
    const reviewedPathId = firstText(pathReview.value.reviewedPathId)
    return reviewStatus === 'accepted'
      && decision === 'accept'
      && !!pathId.value
      && reviewedPathId === pathId.value
  })

  const learningConversation = computed(() => {
    const history = learningResult.value.conversationHistory
    return Array.isArray(history) ? history : []
  })
  const learningTaskRuntime = computed(() => asRecord(learningResult.value.taskRuntime))
  /** 任务 → 最近一次课堂会话状态（2026-11-30）：Path 页签的任务行要与 Learn 页同一口径。
      只用于把「有课堂会话但任务仍未完成」的课标成中断，不改写任务自身 completed 状态。 */
  const taskSessionStates = computed<Record<string, string>>(() => {
    const map: Record<string, string> = {}
    for (const item of teachingSessionHistory.value) {
      if (item.taskId && item.status) map[item.taskId] = item.status
    }
    const currentTaskId = firstText(bindings.value.currentTaskId, learningResult.value.currentTaskId)
    const currentStatus = normalized(learningTaskRuntime.value.status)
    if (currentTaskId && currentStatus) map[currentTaskId] = currentStatus
    return map
  })
  /* 已完成课数：真实控制台载荷顶层无 completedTasks，计数由 path.completedTasks 提供
     （session-console.ts resolvePathView 返回）；虚拟会话回落 path-status / stageResults.path。
     D5：原先只读 session.completedTasks → 真实会话结构性恒 0（与同卡 done 课时行自相矛盾）。 */
  const completedTaskCount = computed(() => {
    const direct = numberValue(session.value?.completedTasks)
    if (direct !== null) return direct
    const payloadPath = asRecord(session.value?.path)
    const fromPayload = numberValue(payloadPath.completedTasks)
    if (fromPayload !== null) return fromPayload
    const fromStatus = numberValue(pathStatusPath.value.completedTasks)
    if (fromStatus !== null) return fromStatus
    const fromStage = numberValue(asRecord(stageResults.value.path).completedTasks)
    return fromStage ?? 0
  })
  const hasCompletedTask = computed(() =>
    completedTaskCount.value > 0 || normalized(learningTaskRuntime.value.status) === 'completed'
  )
  /* F27 超时读数（2026-10-15）：授课超时把整条会话终局化为 failed，但徽章与 completedTasks
     都说不清「本课发生过什么」——0/14 会被读成「什么都没学」。三个读数全是现成字段、不新增后端：
     节数 = 行上 completedTasks/totalTasks（超时不改写它们，与路径实际已完成子任务逐条一致）；
     本任务回合 = stageResults.learning.taskRuntime.turns（teaching.taskRuntime 会被逐课推进
     removeStageResults:['teaching'] 重置，单用它约 1/7 读出假 0）。 */
  const timeoutReadout = computed(() => {
    if (!teachingTimedOut.value) return null
    const parts = ['本课未完整结束']
    const turns = numberValue(asRecord(asRecord(stageResults.value.learning).taskRuntime).turns)
    if (turns !== null && turns > 0) parts.push(`本任务已上 ${turns} 回合`)
    const total = numberValue(session.value?.totalTasks)
    parts.push(total !== null ? `已完成 ${completedTaskCount.value} / ${total} 节` : `已完成 ${completedTaskCount.value} 节`)
    parts.push('已完成课程与路径进度保留；「重试」将重开本课，本课课堂记录不迁移')
    return parts.join(' · ')
  })
  /* 课数读数单源（F2-1）：stepper「课程 x/y」/ Learn 卡头 / 学习总结卡头与卡内课时行
     一律取 learnLessons（Path 任务树 × 教学历史）里的同一份 done 判定，
     不再让 summary 顶层 completedTasks 与它并排成为第二个口径。
     summary 的 completedTasks 保留在 hasCompletedTask/hasRunnablePathTask 里做存在性判据。 */
  const doneLessonCount = computed(() => countDoneLessons(learnLessons.value))
  /** 全部课程学完才允许把「学习 / 总结」两格打绿：课堂收尾或提前出总结都不等于路径学完。 */
  const allLessonsDone = computed(() => {
    const total = learnLessons.value.length
    return total > 0 && doneLessonCount.value >= total
  })
  const lessonContentPending = computed(() => learnLessons.value.length > 0 && !allLessonsDone.value)
  const hasRunnablePathTask = computed(() => pathMilestones.value.some((milestone) => {
    const tasks = milestone.subtasks || milestone.tasks
    return Array.isArray(tasks) && tasks.some((task) => normalized(asRecord(task).status) !== 'completed')
  }) || (!!bindings.value.currentTaskId && !hasCompletedTask.value))
  const hasLearningProgress = computed(() =>
    !!bindings.value.teachingSessionId
    || !!bindings.value.currentTaskId
    || learningConversation.value.length > 0
    || Object.keys(learningTaskRuntime.value).length > 0
    || learningResult.value.currentMilestone !== undefined
    || learningResult.value.currentTaskId !== undefined
    || hasCompletedTask.value
  )
  const hasLearnHistoryOrProgress = computed(() => hasLearningProgress.value)
  const learningActive = computed(() =>
    !isTerminal.value
    && currentStage.value === 'learning'
    && stageStatus.value.learning?.manualStop !== true
    && learningResult.value.manualStop !== true
  )
  const terminalPathCompleted = computed(() => {
    const completedMilestones = numberValue(pathStatusPath.value.completedMilestones)
    const totalMilestones = numberValue(pathStatusPath.value.totalMilestones)
    const allMilestonesCompleted = completedMilestones !== null
      && totalMilestones !== null
      && totalMilestones > 0
      && completedMilestones >= totalMilestones
    return !isFailedTerminal.value
      && isTerminal.value
      && (allMilestonesCompleted || currentStage.value === 'learning' || hasLearnHistoryOrProgress.value)
  })
  const wrapupTaskSettled = computed(() => {
    // 与后端 generateWrapupForSession 闸门一致：任务结算或整路径完成才可生成总结
    if (terminalStatus.value === 'completed' || terminalPathCompleted.value) return true
    const runtimeStatus = String(
      (learningResult.value.taskRuntime as Record<string, unknown> | undefined)?.status || ''
    )
    return runtimeStatus === 'completed' || runtimeStatus === 'task_completion_pending'
  })
  const wrapupAvailable = computed(() =>
    !hasWrapup.value && (hasLearningProgress.value || terminalPathCompleted.value) && wrapupTaskSettled.value
  )

  const showPathReadiness = computed(() =>
    !isBlackbox.value && !isRealMode.value && (pathStatusFailed.value || goalConverged.value || hasPath.value || ['path', 'learning', 'wrapup'].includes(currentStage.value))
  )
  const pathReadinessTone = computed(() => {
    if (pathStatusFailed.value) return 'bad'
    if (pathGenerationFailed.value) return 'bad'
    if (pathGenerationInProgress.value) return 'warn'
    if (pathStartable.value) return 'ok'
    return 'muted'
  })
  const pathReadinessText = computed(() => {
    if (pathStatusFailed.value) return '路径状态获取失败，请重试。'
    if (!hasPath.value) return goalConverged.value ? '目标已确认，等待生成路径。' : '等待目标对话确认后生成路径。'
    if (pathGenerationFailed.value) return learningBlockedReason.value || '路径生成失败，请重新生成。'
    if (pathGenerationInProgress.value) return learningBlockedReason.value || '路径正在生成或补全课程，请稍候。'
    /* 2026-10-31 四轮评审 R2：教学已启动就不再说「可启动或重启教学」（与主位「进入课堂」一致） */
    if (hasLearningProgress.value) return '教学已启动，课堂在「学习」页签推进中。'
    if (pathStartable.value) return pathReviewAccepted.value
      ? '路径已就绪，可启动教学。'
      : '路径已就绪，可直接启动教学，无需等待评审。'
    return learningBlockedReason.value || '路径已生成，正在确认教学启动条件。'
  })

  /* 总结页按课查看：课程切换条在顶部，选中课决定评估/总结的数据源。
     当前课直接用 stageResults.wrapup；归档课用已加载的 teachingDetail.wrapup。 */
  const currentWrapupObject = computed(() => {
    const learning = asRecord(stageResults.value.teaching)
    return asRecord(learning.wrapup || stageStatus.value.learning?.wrapup)
  })
  /** 该课是否有可查看的总结：课历史终态给出 hasSummary；当前已完成课即便历史未回填，
      只要本会话已有 wrapup，也允许点开（不能因为映射滞后把刚生成的总结藏掉）。 */
  function lessonHasSummary(l: LearnLesson) {
    if (l.hasSummary) return true
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    return !!l.teachingSessionId
      && l.teachingSessionId === currentTeachingId
      && Object.keys(currentWrapupObject.value).length > 0
  }
  const wrapupLessonRows = computed(() => learnLessons.value.filter(lessonHasSummary))
  /** 共用课次目录（CockpitLessonTree）的业务口径：两页只差「可点条件 + title」。 */
  function learnLessonDisabled(l: LearnLesson) {
    return busy.value || isLessonReadonly(l)
  }
  function onLessonSelect(taskId: string) {
    const lesson = learnLessons.value.find((l) => l.taskId === taskId)
    if (lesson) onLessonClick(lesson)
  }
  function wrapupLessonDisabled(l: LearnLesson) {
    return !lessonHasSummary(l)
  }
  function wrapupLessonTitle(l: LearnLesson) {
    return lessonHasSummary(l) ? '查看该课总结' : '该课尚未生成总结'
  }
  function onWrapupSelect(taskId: string) {
    const lesson = learnLessons.value.find((l) => l.taskId === taskId)
    if (lesson) selectWrapupLesson(lesson)
  }
  const selectedWrapupTaskId = ref<string | null>(null)
  /** 用户是否亲手切过课：没切过时，默认选中跟随「本次查看的课堂」所对应的那节课；
      一旦手动切换就尊重用户选择，数据刷新不再改选。 */
  const wrapupSelectionTouched = ref(false)
  const selectedWrapupLesson = computed(() => {
    const rows = wrapupLessonRows.value
    if (!rows.length) return null
    return rows.find((l) => l.taskId === selectedWrapupTaskId.value) || rows[rows.length - 1]
  })
  /** 总结所在的课堂会话：优先 summarySessionId（真正落了 wrapup 的那节），
      没有时才退回转录映射。当前课堂可能是后来重开、立即收尾的空会话。 */
  function lessonSummarySessionId(l: LearnLesson) {
    return l.summarySessionId || l.teachingSessionId
  }
  const selectedWrapupObject = computed(() => {
    const lesson = selectedWrapupLesson.value
    if (!lesson) return currentWrapupObject.value
    const summaryId = lessonSummarySessionId(lesson)
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    if (summaryId && summaryId === currentTeachingId) return currentWrapupObject.value
    if (displayedTeachingSessionId.value === summaryId) return asRecord(teachingDetail.value?.wrapup)
    return {}
  })
  /** 总结不是本次查看的那节课产出的：在正文上方标出来源课堂，
      免得「在 A 课堂页面里读到 B 课堂的总结」被当成同一次课。 */
  const wrapupSourceLine = computed(() => {
    const lesson = selectedWrapupLesson.value
    if (!lesson) return ''
    const summaryId = lessonSummarySessionId(lesson)
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    if (!summaryId || summaryId === currentTeachingId) return ''
    const at = lesson.summaryAt ? formatTime(lesson.summaryAt) : ''
    return at ? `总结来自 ${at} 的课堂` : '总结来自该课此前的课堂'
  })
  /* 课堂真实终态（2026-11-02 P1-3）：目标对话入口的 runtime.status 是 goal_conversations.status，
     同一节课在教学会话入口读的是 teaching_sessions.status——同一节课两个入口两个答案
     （教学入口「超时」、目标入口「已完成」）。课堂终态由 session-console 单独下发：
     runtime.stageStatus.learning.status / stageResults.teaching.taskRuntime.status（真实控制台），
     stageResults.learning.status（其它生产者）。hero 的「课堂…」徽章改读它，与路径名作 H1 时的
     路径状态互不抢占：路径优先（P0-3），没有路径状态时才轮到课堂。
     步骤条的「中断」也必须读课堂终态：目标对话入口页面 status 可能仍是 completed。 */
  const lessonLifecycleStatus = computed(() => normalized(firstText(
    asRecord(stageResults.value.learning).status,
    asRecord(stageStatus.value.learning).status,
    asRecord(learningResult.value.taskRuntime).status,
    asRecord(session.value?.teaching).status
  )))
  const lessonInterrupted = computed(() => INTERRUPTED_TERMINAL_STATUSES.includes(lessonLifecycleStatus.value))

  const {
    hasWrapup, wrapupObject, wrapupSourceBadge, wrapupEmptyHint
  } = useCockpitWrapup(stageResults, stageStatus, isRealMode, selectedWrapupObject)

  const {
    effectiveStageIndex, stageDone, stageActive,
    stageProgress, stageProgressParts, stageMiniStatus, goalRoundText, pathProgressText, wrapupLessonStat
  } = useCockpitStages({
    currentStage, bindings, stageStatus, stageResults,
    isTerminal, isFailedTerminal, isInterruptedTerminal, hasWrapup, lessonInterrupted, isPaused,
    goalConversationMessages, pathStatusPath, pathMilestonesView, learnLessons
  })

  /** 总结步点的内容轴：0 份=未进入、1..N-1=进行中、N/N=已完成。
      2026-11-30 用户走查：格内已写「已出总结 3/7 课」，右上角却还挂「待进入」。 */
  const wrapupProgressState = computed<'none' | 'partial' | 'done'>(() => {
    const { done, total } = wrapupLessonStat.value
    if (!total) return 'none'
    if (done >= total) return 'done'
    return done > 0 ? 'partial' : 'none'
  })

  /** 会话状态简短标签（顶栏点 / hero pill / 卡 meta 同源；2026-10-06 审核 #48：
   *  暂停时三处都必须读到「已暂停」，不得只让顶栏点转琥珀而文字仍写「进行中」） */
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

  const sessionStatusLabel = computed(() => {
    if (isRealMode.value) return '只读'
    if (isBlackbox.value) return blackboxStatusWord.value
    /* 与 hero 徽章、右栏状态卡同源（2026-12-10 启停走查）：暂停/终止后不再回读原始 status；
       否则「已暂停」的运行状态卡旁边还写「进行中」。 */
    if (runLifecycleState.value === 'paused') return '已暂停'
    if (autopilotRunning.value) return '自动驾驶'
    // 状态词一律走全局字典（单源）：running → 进行中，不再在页内另写一套同义词
    return statusText(String(session.value?.status ?? ''))
  })

  /* 数据加载 */
  /** 日期模拟时钟（只读）：虚拟会话顶部显示"第 N 天"推进进度 */
  const simClock = ref<{
    enabled: boolean
    baseDate: string
    dayIndex: number
    maxSimulatedDays: number
    autoAdvance: boolean
    courseWeekdays: number[]
    lessonsPerDay: number
  } | null>(null)

  async function loadSimClock(id: string) {
    try {
      const res = await adminVirtualLearnersApi.getVirtualSessionSimulationClock(id)
      if (sessionId.value !== id) return
      simClock.value = res.data?.data ?? res.data ?? null
    } catch {
      if (sessionId.value === id) simClock.value = null
    }
  }

  const frictionBudget = ref<'none' | 'low' | 'normal' | 'high' | 'stress_test'>('normal')
  const frictionSaving = ref(false)
  // 会话级模型覆盖（#12）：空 = 用 api-config 默认路由；可选值来自 liveApiConfig.availableModels
  const simModel = ref('')
  const simModelSaving = ref(false)
  /* 实验/采样开关（2026-10-21）：与 frictionBudget/model 同属 simulationConfig，合并成一次保存 */
  const experimentArm = ref<'' | 'A' | 'B'>('')
  const extensionProbe = ref(false)
  const advisoryResponse = ref<'' | 'keep' | 'later' | 'preview'>('')
  const simFlagsSaving = ref(false)
  // 自动学习回合上限（前端可配，默认 40，不同课收束节奏不同；画像预算可设默认值）
  const learnAutoTurnCap = ref(40)

  async function refresh() {
    const id = sessionId.value
    if (!id) return
    try {
      if (isRealMode.value) {
        const res = await adminVirtualLearnersApi.getRealSessionConsole(id)
        if (sessionId.value !== id) return
        session.value = res.data?.data ?? res.data ?? {}
        sessionLoadFailed.value = false
        clockTick.value = Date.now()
        const kind = String((session.value as Record<string, unknown>)?.kind || '')
        realKind.value = kind === 'goal' ? 'goal' : 'teaching'
        /* 刷新/深链：用载荷 learner 反查来源（有显式 from 时不动） */
        reconstructFromLearner(kind, id)
        /* 面包屑对象名（2026-10-24）：深链进来此前只有裸会话 id，看不出是课堂还是目标对话。
           2026-10-31 外部评审复检：这个泛型名抢在 pathDetailTitle / PathJourneyPanel 之前占位后，
           真标题（路径详情名）被 `!sp.label` 挡住再也写不进来，学习路径页深链座舱的面包屑
           停留在「学习路径 / 目标对话」。改为：泛型名只在真标题写入后仍缺位时兜底——
           立即写入会压制后续回写（两个回写点都只认「空名或泛型名」），故真标题写入点
           （pathDetailTitle watch / writeBreadcrumbLabel）同步放行这两个泛型名。 */
        if (!subPage.value?.label) setSubPageLabel(kind === 'goal' ? '目标对话' : '真实课堂')
        timelineEntries.value = Array.isArray((session.value as Record<string, unknown>)?.timeline)
          ? (session.value as { timeline: Array<{ time: string; kind: string; title: string; detail: string }> }).timeline
          : []
        pathStatus.value = null
        teachingDetail.value = null
        await loadLogs()
        return
      }
      const res = await adminVirtualLearnersApi.getVirtualSession(id)
      if (sessionId.value !== id) return
      session.value = res.data?.data ?? res.data ?? {}
      sessionLoadFailed.value = false
      clockTick.value = Date.now()
      const sr = (session.value?.stageResults || {}) as Record<string, unknown>
      const simCfg = (sr.simulationConfig || {}) as Record<string, unknown>
      const fb = String(simCfg.frictionBudget || '')
      if (['none', 'low', 'normal', 'high', 'stress_test'].includes(fb)) {
        frictionBudget.value = fb as typeof frictionBudget.value
      }
      // 实验/采样开关（2026-10-21）：与驱动脚本写的是同一组 simulationConfig 字段
      const arm = String(simCfg.experimentArm || '').toUpperCase()
      experimentArm.value = arm === 'A' || arm === 'B' ? arm : ''
      extensionProbe.value = simCfg.extensionProbe === true
      const adv = String(simCfg.advisoryResponse || '')
      advisoryResponse.value = ['keep', 'later', 'preview'].includes(adv) ? adv as typeof advisoryResponse.value : ''
      // 每课回合上限初始值：画像运行偏好（会话创建时写入 simulationConfig），驾驶舱可临时调
      const turnCap = Number(simCfg.turnCapPerLesson)
      if (Number.isFinite(turnCap) && turnCap >= 1 && turnCap <= 100) {
        learnAutoTurnCap.value = Math.round(turnCap)
      }
      const m = String(simCfg.model || '')
      simModel.value = m
      parseBlackbox()
      await Promise.all([
        loadLogs(),
        loadSimClock(id),
        isBlackbox.value ? Promise.resolve() : loadPathStatus(),
        isBlackbox.value ? Promise.resolve() : loadTeachingDetail()
      ])
    } catch (e) {
      if (sessionId.value !== id) return
      // 首载失败由主区整块错误态接管；已有旧数据时只 toast，避免同一次失败两套呈现
      if (!session.value) sessionLoadFailed.value = true
      else toast.error(`加载失败：${errMsg(e)}`)
    }
  }

  /** 证据类型词表（后端 learner_evidence.evidenceType 原文 → 中文；2026-10-06 审核 #51）。
   *  未命中映射的回落原文（不猜词），原枚举始终可在该行「原文」JSON 里查。 */
  const EVIDENCE_TITLE_ZH: Record<string, string> = {
    'checkpoint:result': '检查点结果',
    'lesson:completed': '课时完成',
    'task:completed': '任务完成',
    'goal:understanding:updated': '目标理解更新',
    'review:completed': '复习完成',
    'review:warmup': '课内温故',
    'concept:merge:applied': '概念归并已执行',
    'learner:confusion:detected': '检测到困惑',
    /* 路径家族（2026-10-18）：此前缺这四条，日志主视觉位直接露 path:created 这种事件码。
       措辞按日志行（事件句）调，与后端人读 detail 配对读作「学习路径已创建 · 路径「X」」 */
    'path:created': '学习路径已创建',
    'path:generated': '路径生成完成',
    'path:adjusted': '路径已调整',
    'path:completed': '路径已完成',
    /* 其余生产真值（2026-10-18 按 learner_evidence 实际 evidenceType 计数补全）：
       不补这六条，日志主视觉位会继续露 session:outcome / checkpoint:attempt 这种事件码 */
    'session:outcome': '学习结果',
    'checkpoint:attempt': '检查点作答',
    'task:difficulty:adjustment': '难度调整',
    'session-knowledge-distilled': '知识点提炼',
    'dialogue-concepts-extracted': '对话概念抽取',
    'anchor:result': '锚点结果',
    'churn:risk': '流失风险'
  }

  async function loadLogs() {
    const id = sessionId.value
    if (!id) return
    try {
      if (isRealMode.value) {
        /* 2026-10-22 用户「日志和左侧会不会重复」：目标对话/课堂的逐条消息在左侧页签有全文，
           日志逐条再截断复读一遍没有增量信息。这里把「聊天消息」折叠成每阶段一条读数行，
           点按跳到对应页签；路径/证据与课堂里程碑类事件（总结已生成、课堂开始等）仍逐条列。
           判据用标题前缀而不是 kind：teaching 里既有聊天行也有「会话总结已生成」这种事件。 */
        const isChatMessage = (t: { kind?: string; title?: string }) =>
          (t.kind === 'goal' || t.kind === 'teaching') && /^(学习者|教师|目标助手|平台目标|Goal)/.test(String(t.title || ''))
        const chatTabOf = (kind?: string): 'goal' | 'learning' => (kind === 'goal' ? 'goal' : 'learning')
        const collapsed = new Set<'goal' | 'learning'>()
        // 稳定 id：下标 id 在时间线窗口滑动后错位（appendLogs 按 id 去重，旧 id 抢占新内容 → 丢行/串行），
        // 改用 时间+类型+标题/详情前缀 组合，内容不变则 id 稳定
        const items: Array<Record<string, unknown>> = []
        for (const t of timelineEntries.value) {
          if (isChatMessage(t)) {
            const tab = chatTabOf(t.kind)
            if (collapsed.has(tab)) continue
            collapsed.add(tab)
            /* 不给条数：日志数的是时间线里的消息片段，左侧页签数的是会话消息（且课堂只显示选中课），
               两个数字同屏会互相打架——这里只留「去哪看全文」。 */
            items.push({
              id: `chat-group|${tab}|${t.time || ''}`,
              createdAt: t.time || '',
              timestamp: t.time || '',
              phase: t.kind,
              /* 「查看全文」与同行右侧的「原文」是两件事（跳页签 / 展开 JSON），
                 两个词在紧邻位置各说一半，读起来像同一个入口的两种叫法。
                 跳转项写明跳的是什么全文（2026-11-02 评审 R65）。 */
              message: '在页签查看对话全文',
              jumpTab: tab
            })
            continue
          }
          /* 证据条目标题是后端 evidenceType 原文（如 checkpoint:result）：先过中文词表再展示，
             原枚举留在「原文」JSON 里（R5：主视觉位不直出内部标识；2026-10-06 审核 #51）。
             detail（后端正文摘要）此前只塞进 details.text 而 summaryText 优先吃顶层 message，
             合成行只剩标题——这里显式拼回正文，日志行才可读。 */
          const title = EVIDENCE_TITLE_ZH[String(t.title || '')] || String(t.title || '')
          const detail = String(t.detail || '').trim()
          /* 证据事件整包 payload（2026-10-18）：主行只读人读 detail，payload 放进「原文」，
             排查时展开仍能看到真实字段；无 payload 就不挂空的 details */
          let payload: unknown = null
          if (typeof t.raw === 'string' && t.raw) {
            try { payload = JSON.parse(t.raw) } catch { payload = t.raw }
          }
          items.push({
            id: `${t.time || ''}|${t.kind || ''}|${String(t.title || '').slice(0, 60)}|${String(t.detail || '').slice(0, 40)}`,
            createdAt: t.time || '',
            timestamp: t.time || '',
            phase: t.kind,
            message: detail ? `${title} · ${detail}` : title,
            details: detail || payload ? { ...(detail ? { text: detail } : {}), ...(payload ? { payload } : {}) } : undefined
          })
        }
        /* 真实模式的日志由 timeline 整体推导，不是增量流：先清空再落位，
           否则折叠行的条数变化（11 → 12 条）会和新 id 一起被追加成两行。 */
        resetLogs()
        appendLogs(items.slice(-LOG_WINDOW).map((l: Record<string, unknown>) => {
          const view = parseLogEntry(l)
          // 虚拟会话日志字段是 timestamp（非 createdAt）；兼容两者
          const stamp = String(l.timestamp || l.createdAt || '')
          return {
            id: String(l.id ?? ''),
            at: stamp,
            time: formatLogTime(stamp),
            text: view.text || view.phase,
            // 折叠行没有可排查的载荷：别挂一个只有合成字段的「原文」
            view: { ...view, phase: timelineKindLabel(String(l.phase)), ...(l.jumpTab ? { rawJson: '' } : {}) },
            jumpTab: l.jumpTab as 'goal' | 'learning' | undefined
          }
        }))
        logsFailed.value = false
        return
      }
      const res = await adminVirtualLearnersApi.getVirtualSessionLogs(id)
      if (sessionId.value !== id) return
      const body = res.data?.data ?? res.data ?? []
      let items = Array.isArray(body) ? body : body.logs || body.items || []
      // 回退：会话对象自带的 logs 字段
      if (!items.length && Array.isArray(session.value?.logs)) {
        items = session.value.logs as Record<string, unknown>[]
      }
      rawLogs.value = items
      appendLogs(items.slice(-LOG_WINDOW).map((l: Record<string, unknown>) => {
        const view = parseLogEntry(l)
        /* 阶段徽章中文化（2026-10-18）：虚拟日志 phase 是后端枚举（virtual-reply / goal-response…），
           此前主视觉位直接露英文；筛选项同源取自这里，所以筛选也一并变中文 */
        const phase = virtualLogPhaseZh(view.phase)
        const stamp = String(l.timestamp || l.createdAt || '')
        return {
          id: String(l.id ?? l.messageId ?? ''),
          at: stamp,
          time: formatLogTime(stamp),
          text: view.text || phase,
          view: { ...view, phase }
        }
      }))
      logsFailed.value = false
    } catch {
      // 失败保留旧日志，标记降级并给出重试入口（不把「无日志」误读为空）
      if (sessionId.value !== id) return
      logsFailed.value = true
    }
  }

  async function loadPathStatus() {
    const id = sessionId.value
    if (!id || isBlackbox.value || isRealMode.value) {
      pathStatus.value = null
      return
    }
    try {
      const res = await adminVirtualLearnersApi.getVirtualSessionPathStatus(id)
      if (sessionId.value !== id) return
      pathStatus.value = asRecord(res.data?.data ?? res.data)
      pathStatusFailed.value = false
    } catch {
      // 失败保留旧快照，标记降级（避免把「获取失败」误读成「Goal 未收敛 / 尚无 Path」）
      if (sessionId.value !== id) return
      pathStatusFailed.value = true
    }
  }

  async function loadTeachingDetail(teachingSessionId = selectedTeachingSessionId.value, options: { silent?: boolean } = {}) {
    const id = sessionId.value
    if (!id || isBlackbox.value) {
      teachingDetail.value = null
      return
    }

    const currentTeachingSessionId = firstText(bindings.value.teachingSessionId)
    const target = teachingSessionId || currentTeachingSessionId
    if (!target) {
      teachingDetail.value = null
      return
    }

    // 轮询走静默刷新：不闪「正在读取」占位，避免页面高度变化导致滚动跳动。
    if (!options.silent) teachingDetailLoading.value = true
    try {
      if (isRealMode.value) {
        /* 真实单课数据走会话控制台端点（教学控制台本体就是它，天然按课堂会话服务），
           归一成 teachingDetail 形状（id / messages / wrapup）供同一套消费方渲染。
           旧判例「teaching-detail 端点仅服务虚拟会话，真实单课总结结构性不可达」（FN4）
           自真实控制台端点上线后已过时——真实课堂的就地切换与单课总结由此解锁（2026-10-12 走查）。
           缓存只喂归档课：当前课的转录还在长（轮询每拍静默刷新），缓存会把它冻住。 */
        const isCurrentLesson = target === firstText(bindings.value.teachingSessionId)
        const cached = isCurrentLesson ? undefined : realLessonCache.get(target)
        if (cached) {
          teachingDetail.value = cached
          teachingDetailFailed.value = false
          return
        }
        const res = await adminVirtualLearnersApi.getRealSessionConsole(target)
        if (sessionId.value !== id) return
        const payload = asRecord(res.data?.data ?? res.data)
        const teaching = asRecord(payload.teaching)
        const normalizedDetail: Record<string, unknown> = {
          id: firstText(payload.sessionId, teaching.teachingSessionId, target),
          messages: teaching.messages ?? asRecord(payload.conversations).learning,
          wrapup: teaching.wrapup ?? null,
          // 课堂类型（2026-10-21）：复习/延伸课与正课在座舱里此前只差上下文，类型必须显式可见
          mode: teaching.mode ?? null,
          advisory: teaching.advisory ?? payload.advisory ?? null,
          // 单课知识状态（2026-11-30）：左侧课表切到历史课时，底部「知识状态更新」必须跟着这节课，
          // 不能永远读当前进行中的第 N 课。会话控制台的 teaching.knowledgeState 已按单课投影。
          knowledgeState: Array.isArray(teaching.knowledgeState) ? teaching.knowledgeState : [],
          // 来源点名要写「哪一节课」：历史课用本课的 topic/status，不能借用当前课堂。
          topic: teaching.topic ?? null,
          status: teaching.status ?? null,
          checkpoints: Array.isArray(teaching.checkpoints) ? teaching.checkpoints : []
        }
        if (!isCurrentLesson) realLessonCache.set(target, normalizedDetail)
        teachingDetail.value = normalizedDetail
      } else {
        const res = await adminVirtualLearnersApi.getVirtualSessionTeachingDetail(id, teachingSessionId || undefined)
        if (sessionId.value !== id) return
        teachingDetail.value = asRecord(res.data?.data ?? res.data)
      }
      teachingDetailFailed.value = false
    } catch {
      // 失败保留旧记录，标记降级（避免把「获取失败」误读成「该课堂暂未记录」）
      if (sessionId.value !== id) return
      teachingDetailFailed.value = true
    } finally {
      if (!options.silent && sessionId.value === id) teachingDetailLoading.value = false
    }
  }

  function showCurrentTeaching() {
    selectedTeachingSessionId.value = ''
    void loadTeachingDetail()
  }

  function showArchivedTeaching(teachingSessionId: string) {
    selectedTeachingSessionId.value = teachingSessionId
    void loadTeachingDetail(teachingSessionId)
  }

  /** 总结页的「打开这节课」：打开的是总结所属的那条课堂，而不是当前转录。
      两者在「完成后再重开一次」的数据里会分叉（前者有 wrapup，后者可能是空会话）。 */
  function openWrapupLesson(lesson: LearnLesson) {
    const targetId = lessonSummarySessionId(lesson)
    if (!targetId) return
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    if (targetId === currentTeachingId) {
      showCurrentTeaching()
    } else {
      showArchivedTeaching(targetId)
    }
  }
  /** 总结页课程切换：选中哪节就取哪节的评估与总结（不复用 Learn 的手风琴）。 */
  function selectWrapupLesson(lesson: LearnLesson) {
    wrapupSelectionTouched.value = true
    selectedWrapupTaskId.value = lesson.taskId
    openWrapupLesson(lesson)
  }
  /** 右栏「查看本课总结」：把当前课带到总结页签，并预选为该课。 */
  function openViewedLessonWrapup() {
    const lesson = viewedLesson.value
    if (!lesson || !lesson.hasSummary) return
    selectWrapupLesson(lesson)
    selectStageTab('wrapup')
  }
  /* 首次进入总结页 / 课程列表到位：默认选本次查看的课堂对应的那节课；该课没有总结
     （例如正在上、或历史未回填）时，退回最新一节有总结的课。之前一律取列表末条——
     从「教学会话」某一行点「查看课后总结」会跳到路径最后一节课，看着像串课。 */
  watch(
    [activeTab, wrapupLessonRows, () => firstText(bindings.value.currentTaskId)],
    ([tab, rows]) => {
      if (tab !== 'wrapup' || !rows.length) return
      const currentTaskId = firstText(bindings.value.currentTaskId)
      const selected = wrapupSelectionTouched.value
        ? rows.find((l) => l.taskId === selectedWrapupTaskId.value)
        : rows.find((l) => l.taskId === currentTaskId)
      if (selected) {
        selectedWrapupTaskId.value = selected.taskId
        // 刷新会清空 teachingDetail；重新进入总结页时要把选中归档课的总结再取回来。
        if (displayedTeachingSessionId.value !== lessonSummarySessionId(selected)) {
          openWrapupLesson(selected)
        }
        return
      }
      const target = rows[rows.length - 1]
      selectedWrapupTaskId.value = target.taskId
      openWrapupLesson(target)
    },
    { immediate: true }
  )

  /* 会话状态控制：暂停/恢复/停止/重启（独立于 act()，走专用 API） */
  async function pauseSession() {
    if (busy.value || !sessionId.value) return
    busy.value = true
    try {
      await adminVirtualLearnersApi.pauseVirtualSession(sessionId.value)
      toast.success('已请求暂停：当前回合结束后生效')
      void refresh()
    } catch (e) {
      toast.error(`暂停失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }
  async function resumeSession() {
    if (busy.value || !sessionId.value) return
    busy.value = true
    try {
      await adminVirtualLearnersApi.resumeVirtualSession(sessionId.value)
      toast.success('已恢复自动学习')
      void refresh()
    } catch (e) {
      toast.error(`恢复失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }
  async function terminateSession() {
    if (busy.value || !sessionId.value) return
    /* 会话级终止（2026-12-10 启停走查）：此前调 stop-learning，那是「教学阶段紧急停止」，
       在 goal/path 阶段只写 manualStop、会话仍是 running；顶栏于是同时出现
       「重试/终止/删除」与「自动驾驶」。改用批量终止同一端点（dryRun=false 落地），
       标记 abandoned 并撤销租约，与确认文案「终止后不可恢复」一致。 */
    busy.value = true
    try {
      await adminVirtualLearnersApi.terminateVirtualSessions({
        sessionIds: [sessionId.value],
        dryRun: false
      })
      toast.success('已终止会话')
      void refresh()
    } catch (e) {
      toast.error(`终止失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }
  async function restartLearning() {
    if (busy.value) return
    // 语义与文案由统一模型提供（vlab-controls retry：保留进度续传），此处只执行动作
    busy.value = true
    try {
      await adminVirtualLearnersApi.restartVirtualLearning(sessionId.value)
      toast.success('已重启学习阶段')
      // 失败会话的轮询定时器此前已自毁，sessionId 未变、watch 不触发，必须显式拉起
      if (!pollingActive.value && !isTerminal.value) startPolling()
      void refresh()
    } catch (e) {
      toast.error(`重启失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }

  /* ===== 生命周期控制（统一模型 vlab-controls）：顶栏操作按钮由状态机派生 =====
     2026-10-19 运营走查：本计算原先自己写了一份（只看 status + isPaused），比下面
     runLifecycleState 少两个分支——紧急停止的会话顶栏仍给「暂停」，自动驾驶已停的会话顶栏
     仍给「停止自动驾驶」，与同屏状态徽章/运行状态卡打架。改为消费同一派生（vlab-controls 单源）。
     未加载时不给动作（原行为）：不猜状态。 */
  const lifeStateCockpit = computed<VsLifecycleState>(() => {
    if (!session.value) return 'idle'
    return runLifecycleState.value
  })
  const lifeHandlersCockpit: Partial<Record<VsControlKey, () => void>> = {
    pause: pauseSession,
    resume: resumeSession,
    stop: terminateSession,
    retry: restartLearning,
    delete: () => { void removeSession() }
  }
  const lifeControlsCockpit = computed(() =>
    vlabControlsFor(lifeStateCockpit.value, {
      stage: typeof session.value?.currentStage === 'string' ? session.value.currentStage : undefined
    }).filter((c) => lifeHandlersCockpit[c.key])
      /* 2026-12-04：黑盒会话的「终止」收口到操作栏（与暂停/继续同排），hero 不再重复给一颗
         红钮——此前同一屏两颗「终止」，且实验早已终态时两颗都还亮着。 */
      .filter((c) => !(isBlackbox.value && (c.key === 'stop' || c.key === 'pause' || c.key === 'resume')))
      /* 2026-10-31 五轮评审 P7：自动驾驶停机（会话未冻结）时，hero「继续」与操作栏主钮
         「自动驾驶」是同一件事的两个入口——只留操作栏那个；teaching 冻结暂停不受影响 */
      .filter((c) => !(c.key === 'resume' && (autopilot.value.status || '') === 'stopped' && !isPaused.value))
  )
  /** hero 动作分区：危险动作（删除/终止）单独成组，和只读出口之间加一条分隔线 */
  const lifeControlsNormal = computed(() => lifeControlsCockpit.value.filter((c) => c.tone !== 'danger'))
  const lifeControlsDanger = computed(() => lifeControlsCockpit.value.filter((c) => c.tone === 'danger'))

  /** 统一操作入口：需确认的操作（stop/retry）先过模型文案确认，再执行 */
  function runCockpitAction(c: VsControlDef) {
    const fn = lifeHandlersCockpit[c.key]
    if (!fn) return
    if (c.confirm) {
      void askConfirm({ title: c.confirm.title, message: c.confirm.message, confirmText: c.confirm.confirmText }).then((ok) => {
        if (ok) fn()
      })
      return
    }
    fn()
  }

  async function removeSession() {
    if (isRealMode.value) return
    // 确认由统一模型执行（vlab-controls delete.confirm；删除仅终态可触发），此处只执行动作
    try {
      await adminVirtualLearnersApi.deleteVirtualSession(sessionId.value)
      goBack()
    } catch (e) {
      toast.error(`删除失败：${errMsg(e)}`)
    }
  }

  /* 会话、日志与 Path 就绪状态共用同一轮询（非终态 5s；终态即停止，act 期间跳过；
     setTimeout 链 + 并发守卫 + 指数退避，后端不可用时不会堆积请求） */
  const { start: startPolling, stop: stopPolling, isActive: pollingActive } = useSafePolling(
    async () => {
      if (isTerminal.value) {
        stopPolling()
        return
      }
      const id = sessionId.value
      if (!id) return
      await loadLogs()
      if (isRealMode.value) {
        try {
          const res = await adminVirtualLearnersApi.getRealSessionConsole(id)
          if (sessionId.value !== id) return
          session.value = res.data?.data ?? res.data ?? {}
          timelineEntries.value = Array.isArray((session.value as Record<string, unknown>)?.timeline)
            ? (session.value as { timeline: Array<{ time: string; kind: string; title: string; detail: string }> }).timeline
            : []
        } catch { /* 静默忽略 */ }
        return
      }
      try {
        const res = await adminVirtualLearnersApi.getVirtualSession(id)
        if (sessionId.value !== id) return
        session.value = res.data?.data ?? res.data ?? {}
        parseBlackbox()
        if (isBlackbox.value) {
          pathStatus.value = null
          teachingDetail.value = null
        } else {
          void loadPathStatus()
          void loadTeachingDetail(selectedTeachingSessionId.value, { silent: true })
        }
      } catch { /* 静默忽略 */ }
    },
    {
      interval: 5000,
      maxBackoff: 30000,
      circuitBreakerThreshold: 8,
      skipWhenHidden: true,
      // 首拍不立即执行:三个 startPolling 调用点(watch/resumeLearning/restartLearning)
      // 前后都已有 refresh() 立即拉数据,轮询立即再拍 = 首帧秒内双打 ~9 请求
      immediate: false,
    }
  )

  /* 顶栏「刷新真实数据」的广播接住点：loadLiveData(true) 只重拉 live 域，本页会话载荷取自
     独立的 console / virtual-session 接口，不在其中；不接这一手，撤掉 hero 刷新钮后终端会话
     （轮询已停）就没有任何重新读取的入口了。Orchestrator 的页头刷新按钮同样由这条广播接住。 */
  watch(liveRefreshSeq, () => { void refresh() })

  watch(
    sessionId,
    async (id) => {
      if (!id) return
      stopPolling()
      session.value = null
      sessionLoadFailed.value = false
      resetLogs()
      pathStatus.value = null
      pathStatusFailed.value = false
      teachingDetail.value = null
      teachingDetailFailed.value = false
      selectedTeachingSessionId.value = ''
      resetTraces()
      frictionBudget.value = 'normal'
      timelineEntries.value = []
      rawLogs.value = []
      await refresh()
      if (sessionId.value !== id) return
      // 页签默认落点：① 显式 stage 提示优先（2026-10-12 拍板：从学习路径列表进来 = 落 Path 页签，
      //   深链 ?stage=path 同样生效）；② 目标对话控制台落 goal——本页对象是那条 Goal 对话（2026-10-11
      //   走查）；③ 其余跟随 currentStage。后端 currentStage 报的是**学习路径流水线**位置（session-console.ts
      //   buildGoalConsole），课堂会话页面对象就是那一课，课结束落总结合理。
      //   显式传了非法 stage（?stage=xxx）时回落 goal，而不是悄悄改用 currentStage。
      const rawHint = typeof route?.query?.stage === 'string' ? route.query.stage : subPage.value?.stage
      const hint = asSubPageStage(rawHint)
      const fallback = isRealMode.value && realKind.value === 'goal' ? 'goal' : currentStage.value
      const stage = hint || (rawHint ? 'goal' : fallback)
      activeTab.value = (stageFlow as readonly string[]).includes(stage) ? stage as StageKey : 'goal'
      startPolling()
    },
    { immediate: true }
  )

  /* ===== 会话数据包（2026-10-18 用户走查：原「原始会话数据」整包 JSON 直排偏源码开发） =====
     主列只回答「这包数据里有什么」：类型 + 消息数 + 路径规模 + 时间线/日志条数。整包 JSON 收进弹层。
     rawJsonFull 仍是惰性计算（session 每 5s 轮询全量更新，常驻 stringify 会每拍序列化一次大载荷），
     仅弹层打开时序列化；复制按需现取。 */
  const rawOpen = ref(false)
  function closeRaw() { rawOpen.value = false }
  const rawJsonFull = computed(() => (rawOpen.value ? JSON.stringify(session.value, null, 2) : '') || '')
  const rawJsonLength = computed(() => rawJsonFull.value.length)

  async function copyRawJson() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(session.value, null, 2))
      toast.success('完整会话数据已复制')
    } catch {
      // 非安全上下文或浏览器未授予剪贴板权限：不假装成功
      toast.error('复制失败，浏览器未授予剪贴板权限')
    }
  }

  /* ===== 资料全文弹层（2026-10-12 走查「只能看到简介吗」）：控制台列表载荷刻意不含正文
     （单份可达 10 万字），全文点开才取。last-wins 守卫：点开另一份后旧响应不回填。 ===== */
  const materialView = ref<{
    id: string
    name: string
    sizeText: string
    sectionTitle: string
    drawer: boolean
    loading: boolean
    error: string
    markdown: string
    truncated: boolean
  } | null>(null)
  function closeMaterialView() {
    materialView.value = null
  }
  async function openMaterialView(
    m: { id: string; name: string; sizeText?: string },
    opts: { drawer?: boolean; sectionTitle?: string | null } = {}
  ) {
    const sid = sessionId.value
    if (!sid) return
    materialView.value = {
      id: m.id,
      name: m.name,
      sizeText: m.sizeText || '',
      sectionTitle: opts.sectionTitle || '',
      drawer: opts.drawer === true,
      loading: true,
      error: '',
      markdown: '',
      truncated: false
    }
    try {
      const res = await adminVirtualLearnersApi.getRealSessionMaterial(sid, m.id)
      if (materialView.value?.id !== m.id) return
      const payload = asRecord((res.data as Record<string, unknown>)?.data)
      materialView.value.markdown = typeof payload.markdown === 'string' ? payload.markdown : ''
      materialView.value.truncated = payload.truncated === true
      materialView.value.loading = false
    } catch {
      if (materialView.value?.id !== m.id) return
      materialView.value.loading = false
      materialView.value.error = '资料全文读取失败'
    }
  }
  function retryMaterialView() {
    const view = materialView.value
    if (!view) return
    void openMaterialView(
      { id: view.id, name: view.name, sizeText: view.sizeText },
      { drawer: view.drawer, sectionTitle: view.sectionTitle }
    )
  }
  /** 路径页资料/引用 → 右侧抽屉预览；资料 id 交给既有全文接口，不再单独维护一份取数。 */
  function openPathMaterial(payload: { id: string; name: string; sectionTitle?: string | null }) {
    if (!payload.id) return
    void openMaterialView(
      { id: payload.id, name: payload.name, sizeText: '' },
      { drawer: true, sectionTitle: payload.sectionTitle || '' }
    )
  }

  /* 实验/采样开关一次保存（2026-10-21）：臂标签只做对照、探针每会话一次、处置只留痕，都不改默认行为 */
  async function saveSimFlags() {
    if (!sessionId.value || isBlackbox.value || busy.value || simFlagsSaving.value) return
    simFlagsSaving.value = true
    const previous = {
      arm: experimentArm.value,
      probe: extensionProbe.value,
      advisory: advisoryResponse.value,
    }
    try {
      await adminVirtualLearnersApi.updateSessionSimulationConfig(sessionId.value, {
        experimentArm: experimentArm.value || null,
        extensionProbe: extensionProbe.value,
        advisoryResponse: advisoryResponse.value || null,
      })
      toast.success(`实验设置已保存：臂 ${experimentArm.value || '默认'} · 延伸探针 ${extensionProbe.value ? '开' : '关'} · 建议处置 ${advisoryResponse.value || '不记录'}`)
    } catch (e) {
      experimentArm.value = previous.arm
      extensionProbe.value = previous.probe
      advisoryResponse.value = previous.advisory
      toast.error(`更新失败：${errMsg(e)}`)
    } finally {
      simFlagsSaving.value = false
    }
  }

  return {
    // identity
    sessionId, shortId, isRealMode, realKind, sessionProfileId, learner, goBack,
    subPage, TERMINAL_STATUSES, INTERRUPTED_TERMINAL_STATUSES, stageLabel,
    // data
    session, sessionLoadFailed, pathStatus, pathStatusFailed, teachingDetail,
    teachingDetailFailed, teachingDetailLoading, selectedTeachingSessionId, busy,
    stageResults, runtime, stageStatus, bindings, timelineEntries, rawLogs, simClock,
    lessonWrapup, scoreText,
    // traces / logs
    logsFailed, logBox, logFollowsBottom, logPhaseFilter, logPhases, filteredLogs,
    onLogScroll, scrollToBottom, loadLogs,
    refereeTrace, refereeTraceCount, privateStateTrace, privateStateTraceCount,
    refereeTraceViews, hasTraceFlows, unifiedTimeline, parseBlackbox,
    // budget / mode / terminal
    budgetUsage, budgetPct, budgetTone, budgetBadgeCls,
    isBlackbox, blackboxTraceCount, modeText, blackboxStatusWord, sessionStatusLabel,
    isTerminal, terminalStatus, isFailedTerminal, isInterruptedTerminal,
    // blackbox readouts
    cockpitNow, blackboxCanStart, blackboxStartLabel, blackboxStartTitle, blackboxFailureText,
    blackboxStepText, blackboxElapsedText, blackboxHeartbeatText, blackboxEndedText,
    blackboxOutcomeText, blackboxStalled, blackboxIdleHint, blackboxRunTone, blackboxRunStageText,
    blackboxRerunTitle,
    // lifecycle / pause / autopilot
    manualStopped, teachingTimedOut, isPaused, runLifecycleState,
    autopilot, autopilotRunning, autopilotStopping, autopilotQueued,
    autopilotStartDisabled, autopilotStartTitle, autopilotResultText, autopilotHealth,
    assistedAutopilotLabel, clockTick, autopilotDriver,
    lifeStateCockpit, lifeControlsNormal, lifeControlsDanger, runCockpitAction,
    pauseSession, resumeSession, terminateSession, restartLearning, removeSession,
    // tabs / navigation
    activeTab, selectStageTab, openPathLesson, syncStageQuery, onStepKeydown,
    showSidebar, sidebarOpen,
    // drawer / raw / material
    logsDrawerOpen, logsDrawerTab, openLogsDrawer, closeLogsDrawer, onDrawerTabKeydown,
    rawOpen, closeRaw, rawJsonFull, rawJsonLength, copyRawJson,
    materialView, closeMaterialView, openMaterialView, retryMaterialView, openPathMaterial,
    goExecLogs, goSessionAudit, reconstructFromLearner,
    // path
    pathStatusPath, pathGenerationInProgress, pathGenerationFailed, hasPath, pathGeneratedOrReady,
    pathStartable, learningBlockedReason, pathMilestones, pathDetailTitle, pathDeadline,
    pathMilestonesView, pathLifecycleStatus, pathId,
    pathReviewStatus, pathReviewDecision, pathReviewDecisionLabel, pathReviewStatusLabel,
    pathReviewReaction, pathReviewConcern, pathReviewChanges, pathReviewTime, pathReviewReplan,
    pathReviewAccepted, pathEmptyHint, taskSessionStates,
    // stage / lessons
    currentStage, goalConverged, learningConversation, learningTaskRuntime,
    completedTaskCount, hasCompletedTask, timeoutReadout,
    doneLessonCount, allLessonsDone, lessonContentPending,
    hasRunnablePathTask, hasLearningProgress, hasLearnHistoryOrProgress, learningActive,
    terminalPathCompleted, wrapupTaskSettled, wrapupAvailable,
    showPathReadiness, pathReadinessTone, pathReadinessText,
    goalResult, pathReview, learningResult, conversations, goalConversationMessages,
    teachingSessionHistory, teachingDetailMessages, learnConversationMessages,
    displayedTeachingSessionId, learnLessons, lessonTree, lessonNumber, activeLesson, viewedLesson,
    isLessonReadonly, lessonActionTitle, onLessonClick, learnEmptyHint, learnLessonDisabled,
    onLessonSelect,
    // wrapup selection
    currentWrapupObject, lessonHasSummary, wrapupLessonRows, wrapupLessonDisabled,
    wrapupLessonTitle, onWrapupSelect, selectedWrapupTaskId, wrapupSelectionTouched,
    selectedWrapupLesson, lessonSummarySessionId, selectedWrapupObject, wrapupSourceLine,
    lessonLifecycleStatus, lessonInterrupted,
    openWrapupLesson, selectWrapupLesson, openViewedLessonWrapup,
    hasWrapup, wrapupObject, wrapupSourceBadge, wrapupEmptyHint,
    // stages
    effectiveStageIndex, stageDone, stageActive, stageProgress, stageProgressParts,
    stageMiniStatus, goalRoundText, pathProgressText, wrapupLessonStat, wrapupProgressState,
    // simulated clock + sim config
    loadSimClock, frictionBudget, frictionSaving, simModel, simModelSaving,
    experimentArm, extensionProbe, advisoryResponse, simFlagsSaving, learnAutoTurnCap,
    saveSimFlags,
    // loaders
    refresh, loadPathStatus, loadTeachingDetail, showCurrentTeaching, showArchivedTeaching,
    startPolling, stopPolling, pollingActive,
    liveApiConfig
  }
}

export type SessionWorkspace = ReturnType<typeof useSessionWorkspace>
