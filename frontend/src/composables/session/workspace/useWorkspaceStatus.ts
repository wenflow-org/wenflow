/**
 * 会话工作区 · 状态与运行旗标域（从 useSessionWorkspace 拆出）：
 * 终态全集 / 双模式口径 / 预算消耗预警 / 暂停与手动停止 / 生命周期合成态。
 * 纯派生，不发起请求；自动驾驶运行状态由调方以 getter 注入（避免与 autopilot 域循环依赖）。
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import { asRecord, normalized } from '@/views/admin/cockpitFormat'
import { deriveVsLifecycleState, isAutopilotInterrupted } from '@/views/admin/vlab-controls'

export function useWorkspaceStatus(deps: {
  session: Ref<Record<string, unknown> | null>
  stageResults: ComputedRef<Record<string, unknown>>
  runtime: ComputedRef<Record<string, unknown>>
  stageStatus: ComputedRef<Record<string, Record<string, unknown>>>
  isRealMode: ComputedRef<boolean>
  realKind: Ref<'teaching' | 'goal'>
  /** 惰性读取自动驾驶状态：状态派生先于 useCockpitAutopilot 创建，求值发生在渲染期 */
  getAutopilotStatus: () => string
}) {
  const { session, stageResults, runtime, stageStatus, isRealMode, realKind, getAutopilotStatus } = deps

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

  /* 后端 stageResults 只写 teaching 键；learningResult 统一读 teaching 分支 */
  const learningResult = computed(() => asRecord(stageResults.value.teaching))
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
  /* 进程重启中断（含旧对账遗留的 idle + 进程重启…）：落「已暂停/可继续」，不是 running/未运行。
     与后端 classifySessionRunPhase / 画像 runs.paused 同一判据（VLAB-01）。 */
  const autopilotInterrupted = computed(() => {
    const ap = asRecord(stageResults.value.autopilot)
    return isAutopilotInterrupted(String(ap.status || ''), String(ap.lastError || ''))
  })
  const runLifecycleState = computed(() =>
    deriveVsLifecycleState({
      status: normalized(session.value?.status),
      teachingPaused: isPaused.value,
      manualStopped: manualStopped.value,
      autopilotStatus: getAutopilotStatus(),
      autopilotInterrupted: autopilotInterrupted.value
    })
  )

  return {
    TERMINAL_STATUSES, INTERRUPTED_TERMINAL_STATUSES,
    isBlackbox, blackboxTraceCount, modeText,
    isTerminal, terminalStatus, isFailedTerminal, isInterruptedTerminal,
    budgetUsage, budgetPct, budgetTone, budgetBadgeCls,
    manualStopped, teachingTimedOut, isPaused, runLifecycleState
  }
}

export type WorkspaceStatus = ReturnType<typeof useWorkspaceStatus>
