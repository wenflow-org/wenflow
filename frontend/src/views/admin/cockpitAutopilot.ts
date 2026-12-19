/**
 * 全自动/自动运行域（SessionCockpit.vue 拆分）：
 * stageResults.autopilot 状态族 + 启动可用性 + 结果文案 + 「运行状态」卡健康档
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import { asRecord, firstText } from './cockpitFormat'
import { runHealthTone } from './statusText'
import { isAutopilotInterrupted } from './vlab-controls'

export function useCockpitAutopilot(
  stageResults: ComputedRef<Record<string, unknown>>,
  session: Ref<Record<string, unknown> | null>,
  busy: Ref<boolean>,
  isTerminal: ComputedRef<boolean>,
  isPaused: ComputedRef<boolean>,
  runLifecycleState: ComputedRef<string>,
  /** 会话是否已有关联学习路径（2026-12-05）：没有路径时自动运行不可能「跑完全部任务」，
     同一屏再配「路径尚未生成」就是自相矛盾的两句话。 */
  hasLearningPath?: ComputedRef<boolean>
) {
  /* ===== 全自动模式：以最终目标（Path 全部完成）为终点的无人值守运行 ===== */
  const autopilot = computed(() => asRecord(stageResults.value.autopilot) as {
    status?: string
    mode?: string
    steps?: number
    lastStage?: string | null
    lastError?: string | null
    startedAt?: string
    completedAt?: string
    stopRequested?: boolean
    queuePosition?: number | null
    /** 主循环最近一次写状态的时间（后端 writeState 每次都盖）：判「在跑但不动」的唯一证据 */
    heartbeatAt?: string | null
  })
  // stopRequested=true 表示已请求停止（可能主循环已死未消费）：视为未运行，
  // 否则会出现「已停止却仍显示停止自动运行按钮」的悬挂态（按钮点了没反应）
  const autopilotRunning = computed(() => autopilot.value.status === 'running' && autopilot.value.stopRequested !== true)
  const autopilotStopping = computed(() => autopilot.value.status === 'running' && autopilot.value.stopRequested === true)
  const autopilotQueued = computed(() => autopilot.value.status === 'queued')
  const autopilotStartDisabled = computed(() => {
    if (!session.value) return true
    if (busy.value) return true
    if (isTerminal.value) return true
    return autopilotRunning.value || autopilotQueued.value || autopilotStopping.value
  })
  const autopilotStartTitle = computed(() => {
    if (!session.value) return '会话仍在加载'
    if (isTerminal.value) return '会话已结束，无需启动全自动'
    if (autopilotRunning.value) return '全自动正在进行中'
    if (autopilotStopping.value) return '正在暂停：等当前回合返回后停住，稍后可继续运行'
    if (isAutopilotInterrupted(autopilot.value.status, autopilot.value.lastError)) return '进程重启已中断：从当前断点继续推进（已完成的目标 / 路径 / 课程不会重跑）'
    if (autopilot.value.status === 'stopped') return '从当前断点继续推进（已完成的目标 / 路径 / 课程不会重跑）'
    return '持续跑到全部任务完成，可随时暂停，进度保留'
  })
  /* 状态前缀已撤（2026-10-14 与教学会话/虚拟画像/Prompt 评估同批）：原先每条前缀一个 emoji
     （完成/失败/未完成/已停止/已排队各一个），而句子本身就写着状态、行级 tone
     （--ok/--bad/--muted）也由 autopilotStatus 单独着色——前缀是第三遍同义。
     管理端不用 emoji（判例 AchIcon）。 */
  const autopilotResultText = computed(() => {
    const st = autopilot.value.status
    /* 「全部完成」只在确实有路径时成立（2026-12-05 走查）：会话没有关联路径时，
       同一屏右栏还写着「路径尚未生成」，两句话直接打架。此时改写为「目标澄清已结束」，
       并说明下一步——不是隐藏状态，而是把状态说准确。 */
    const pathMissing = hasLearningPath ? hasLearningPath.value === false : false
    if (st === 'completed') {
      return pathMissing
        ? '目标澄清已结束：未生成学习路径，可回到目标页继续推进或手动生成'
        : '全部完成：所有任务已跑完'
    }
    if (st === 'failed') return `运行失败：${firstText(autopilot.value.lastError) || '未知原因'}`
    if (st === 'incomplete') return `未完成：${firstText(autopilot.value.lastError) || '无进展'}`
    /* VLAB-01：进程重启中断（新对账 stopped；旧对账 idle）——明示原因与可继续，不冒充运行中/未运行。 */
    if (isAutopilotInterrupted(st, autopilot.value.lastError)) {
      return isTerminal.value
        ? '会话已结束'
        : '进程重启已中断，可继续运行：进度与对话保留，点「继续运行」从断点续跑'
    }
    /* 2026-12-10 启停走查：辅助模式与黑盒同口径——「停止」容易被读成终态，
       而这里会话还在、进度保留，写「已暂停」并给出续跑入口；会话真结束时不冒充暂停。 */
    if (st === 'stopped') {
      return isTerminal.value
        ? '会话已结束'
        : '已暂停：进度与对话保留，点「继续运行」从断点续跑'
    }
    if (st === 'queued') return `已排队（第 ${autopilot.value.queuePosition || 1} 位），有空位自动启动`
    // 暂停请求中的唯一说明由 driver 行（「正在暂停 · 等待当前回合收口」）承担，这里不再复读旧词。
    if (st === 'running' && autopilot.value.stopRequested === true) return ''
    return ''
  })

  /**
   * 「运行状态」卡状态点：自动运行终态优先，无自动运行状态时回到会话生命周期。
   * 失败 / 未完成（疑似卡死）/ 收尾失败 必须落到 bad —— 与同一张卡里
   * .cp-run__autopilot-result--bad 的判定保持一致，不再显示灰点。
   */
  const autopilotHealthState = computed<string | null>(() => {
    if (autopilotRunning.value) return 'running'
    if (autopilotStopping.value) return 'paused'
    if (isPaused.value) return 'paused'
    const st = String(autopilot.value.status || '').toLowerCase()
    if (st === 'stopped') return 'paused'
    if (isAutopilotInterrupted(st, autopilot.value.lastError)) return 'paused'
    if (st === 'incomplete' || st === 'failed' || st === 'finalization_failed') return 'failed'
    if (st) return st
    return session.value ? runLifecycleState.value : null
  })
  const autopilotHealth = computed(() => runHealthTone(autopilotHealthState.value))

  return {
    autopilot, autopilotRunning, autopilotStopping, autopilotQueued,
    autopilotStartDisabled, autopilotStartTitle, autopilotResultText,
    autopilotHealthState, autopilotHealth
  }
}

/** 后端僵尸阈值同值（autopilot.service.ts `isStaleAutopilotRun`）：心跳超过它，后台对账会把这轮收口。
    前端不另立阈值——两把尺子会让「看着还在跑」与「后台已判死」打架。 */
export const AUTOPILOT_STALE_MS = 10 * 60 * 1000

export interface AutopilotDriverLine {
  text: string
  tone: 'ok' | 'warn' | 'muted'
  title: string
}

/**
 * 「运行状态」卡的驱动器行（2026-10-19 运营走查「从人工运营角度看」）：
 * 排队与运行中都补一句读数。此前运行中只有四行阶段点阵，没有任何「还在动」的证据 ——
 * 运营分不出「在跑」与「在跑但卡住」，也不知道自己在队列第几位（那位信息只在顶栏的
 * 「取消排队（第 N 位）」按钮上，一点就取消了）。
 *
 * 判据全部来自已有字段（status / queuePosition / heartbeatAt / lastActivityAt），不新增后端契约；
 * `now` 由宿主按轮询节拍传入（纯函数，便于单测）。
 *
 * lastActivityAt（会话行 updatedAt）用于长步骤：learn 阶段一个推进步骤可跑十几分钟，心跳只在
 * 步骤边界刷新，但教学回合的每次写入都会推进会话 updatedAt —— 只看心跳会把正常上课显示成
 * 「可能卡住」（2026-12-01 虚拟学习者实证）。两者取较新者作为「还在动」的证据。
 */
export function autopilotDriverLine(
  ap: {
    status?: string
    queuePosition?: number | null
    heartbeatAt?: string | null
    lastActivityAt?: string | null
    stopRequested?: boolean
  },
  now: number
): AutopilotDriverLine | null {
  const st = String(ap.status || '')
  if (st === 'queued') {
    return {
      text: `排队中 · 第 ${ap.queuePosition || 1} 位`,
      tone: 'warn',
      title: '自动运行并发名额已满，出现空位后自动启动。排队期间不占用模型调用'
    }
  }
  if (st !== 'running') return null
  if (ap.stopRequested === true) {
    return { text: '正在暂停 · 等待当前回合收口', tone: 'warn', title: '已请求暂停：后台会在当前回合结束后停止推进，进度与对话保留' }
  }
  const activityMs = parseTime(ap.lastActivityAt)
  const heartbeatMs = parseTime(ap.heartbeatAt)
  const useActivity = activityMs != null && (heartbeatMs == null || activityMs > heartbeatMs)
  const reference = useActivity ? activityMs : heartbeatMs
  if (reference == null) {
    return { text: '自动推进中', tone: 'ok', title: '会话正在被自动运行推进。这一轮还没有写回心跳时间' }
  }
  const ageMs = Math.max(0, now - reference)
  const label = useActivity ? '最近活动' : '最后心跳'
  const text = `自动推进中 · ${label} ${ageText(ageMs)}前`
  if (ageMs > AUTOPILOT_STALE_MS) {
    return {
      text,
      tone: 'warn',
      title: `${label}已超过 ${Math.round(AUTOPILOT_STALE_MS / 60000)} 分钟（与后端僵尸阈值同值）：可能卡住，或进程重启后内存里的运行记录已丢，后台一致性核查会把这轮收口`
    }
  }
  return {
    text,
    tone: 'ok',
    title: '心跳随每个推进步骤刷新：数字在读秒说明主循环仍在动，停住不动才是异常'
  }
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null
  const t = new Date(value).getTime()
  return Number.isFinite(t) ? t : null
}

function ageText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} 分钟`
  return `${Math.round(m / 60)} 小时`
}
