import prisma from '../../config/database'
import { logger } from '../../utils/logger'
import { withTransaction } from '../../utils/with-transaction'
import { runWithContext } from '../../gateway/api-gateway/context'
import { asErrorLike } from './vlab-types'
import simulationCoordinator from './coordinators/simulation.coordinator'
import blackboxVirtualLearnerRunner from './blackbox-runner'
import { safeJsonParse } from '../../utils/safe-json'
import { resolveSessionBudget, computeLearnProgressSignature } from './session-budget'
import { getRuntimeVirtualLabSettings, DEFAULT_AUTOPILOT_CONCURRENCY_LIMIT } from './services/virtual-lab-settings.service'
import { resolveSessionSimulatedNow } from './services/simulation-clock-resolver'
import { runWithSimulatedClock } from './services/simulation-clock-context'
import type { VirtualSessionWithProfile } from './vlab-types'
import { AutopilotService } from './autopilot.service'
import {
  AUTOPILOT_GOAL_MAX_ROUNDS,
  AUTOPILOT_GOAL_RETRIES,
  AUTOPILOT_LESSON_RECOVERY_LIMIT,
  AUTOPILOT_BLACKBOX_STEP_RETRIES,
  AUTOPILOT_PATH_WAIT_LIMIT_MS,
  AUTOPILOT_OBSERVE_REFRESH_INTERVAL_MS,
  AUTOPILOT_LOOP_PAUSE_MS,
  AUTOPILOT_CONCURRENCY_LIMIT_FALLBACK,
  AutopilotMode,
  AutopilotTarget,
  AutopilotState,
  AutopilotConflictError,
  AutopilotTerminalError,
  AutopilotQueueFullError,
  TERMINAL_STATUSES,
  AUTOPILOT_RECONCILE_INTERVAL_MS,
  AUTOPILOT_STALE_RUN_FRESHNESS_MS,
  isStaleAutopilotRun,
  autopilotStatusForTerminalSession,
  isRecoverableLearnError,
  parseStageResults,
  StageResults,
} from './autopilot.types';

type BlackboxControlSnapshot = {
  teachingRevision: unknown
  taskId: unknown
  completedTasks: unknown
  traceCount: number
}

type BlackboxObservation = {
  session: unknown
  stage: string
  availableActions: string[]
  taskId: string | null
  runCompleted: boolean
  status: string
}

type AutopilotLoopHost = {
  writeState: (sessionId: string, patch: Partial<AutopilotState>) => Promise<void>
  readBlackboxControlSnapshot: (sessionId: string) => Promise<BlackboxControlSnapshot>
  blackboxAdvance: (sessionId: string, stepIndex: number) => Promise<{ stage?: string } | null>
  readBlackboxObservation: (sessionId: string) => Promise<BlackboxObservation | null>
  refreshBlackboxObservation: (sessionId: string) => Promise<void>
  settleBlackboxTerminal: (sessionId: string, runId: string, completedStage?: string | null) => Promise<void>
  markStageReached: (sessionId: string, stage: string) => Promise<void>
  isStopRequested: (sessionId: string) => Promise<boolean>
  markStopped: (sessionId: string, reason: string) => Promise<void>
  pause: () => Promise<void>
  countStep: (sessionId: string) => Promise<void>
  notifyGoalReached: (sessionId: string, mode: AutopilotMode) => Promise<void>
  advanceGoalRoundByRound: (sessionId: string, userId: string) => Promise<{ converged: boolean; stopped: boolean; lastError?: string }>
}

export async function readBlackboxControlSnapshotImpl(this: unknown, sessionId: string) {
  const host = this as AutopilotLoopHost
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    const state = parseStageResults(session?.stageResults)
    const control = (state.blackbox?.control || {}) as Record<string, unknown>
    const trace = Array.isArray(state.blackbox?.publicTrace) ? state.blackbox.publicTrace : []
    return {
      teachingRevision: control.teachingRevision ?? null,
      taskId: control.taskId ?? null,
      completedTasks: control.completedTasks ?? null,
      traceCount: trace.length,
    }
  }

export async function blackboxAdvanceImpl(this: unknown, sessionId: string, stepIndex: number): Promise<{ stage?: string } | null> {
  const host = this as AutopilotLoopHost
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) return null
    const stageResults = parseStageResults(session.stageResults)
    const trace = Array.isArray(stageResults.blackbox?.publicTrace) ? stageResults.blackbox.publicTrace : []
    const commandId = `autopilot-${stepIndex}`
    const expectedTraceCount = trace.length
    // 2026-11-13 u04 critical 实证：step 的 HTTP 300s 超时 ≠ 平台副作用未发生——平台侧课堂
    // 可能已推进（teachingRevision 已变）。旧逻辑同 key 直接重试，把旧动作再打一遍，撞上
    // 「课堂已在其他页面更新」直接把整场实验打成 failed。超时类失败必须先对账：控制面指纹
    // 有变化 → 按已生效收口（不再重打）；无变化 → 副作用未发生，同 key 重试才安全。
    const controlBefore = await host.readBlackboxControlSnapshot(sessionId)
    let attempt = 0
    let result: { stage?: string } | null = null
    while (attempt < AUTOPILOT_BLACKBOX_STEP_RETRIES) {
      try {
        const command = await blackboxVirtualLearnerRunner.runCommand({
          sessionId,
          operatorId: 'autopilot',
          commandId,
          kind: 'step',
          request: {},
          expectedTraceCount
        }, () => blackboxVirtualLearnerRunner.autoStep(sessionId, 'autopilot'))
        result = command.result as { stage?: string }
        break
      } catch (error: unknown) {
        const message = String(asErrorLike(error).message || '')
        // 修复批 5a：平台 5xx 错误的 message 会被路由掩码成「处理消息失败」等泛化文案，
        // 瞬态信号只剩 PlatformAdapterError.retryable（按 error.code 判定）——正则之外必须认它。
        const transient = asErrorLike(error).retryable === true
          || /timeout|timed out|fetch failed|network|rate.?limit|5\d\d|canceled|missing reply|missing learnerstate|does not contain valid json|simulation failed|动作生成失败/i.test(message)
        if (!transient) throw error
        attempt += 1
        if (/timeout|timed out/i.test(message)) {
          await host.refreshBlackboxObservation(sessionId)
          const controlAfter = await host.readBlackboxControlSnapshot(sessionId)
          const applied = controlAfter.teachingRevision !== controlBefore.teachingRevision
            || controlAfter.taskId !== controlBefore.taskId
            || controlAfter.completedTasks !== controlBefore.completedTasks
          if (applied) {
            logger.warn('[autopilot] step 超时但对账发现副作用已生效，按已应用处理', {
              sessionId,
              commandId,
              before: controlBefore,
              after: controlAfter
            })
            result = {}
            break
          }
        }
        logger.warn('[autopilot] 黑盒 step 可恢复失败，同 key 续跑', {
          sessionId,
          commandId,
          attempt,
          error: asErrorLike(error).message
        })
        await host.pause()
      }
    }
    if (!result) return null
    await host.countStep(sessionId)
    if (result.stage === 'completed' || result.stage === 'error') {
      logger.info('[autopilot] 黑盒步进到达终态观察', { sessionId, stage: result.stage })
    }
    return result
  }

  /** 读取黑盒会话当前观察（stage / availableActions / control.taskId） */
export async function readBlackboxObservationImpl(this: unknown, sessionId: string) {
  const host = this as AutopilotLoopHost
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) return null
    const stageResults = parseStageResults(session.stageResults)
    const trace = Array.isArray(stageResults.blackbox?.publicTrace) ? stageResults.blackbox.publicTrace : []
    const latest = trace[trace.length - 1]?.observation as
      | { stage?: string; availableActions?: string[] } | undefined
    const control = (stageResults.blackbox?.control || {}) as Record<string, unknown>
    return {
      session,
      stage: latest?.stage || session.currentStage,
      availableActions: latest?.availableActions || [],
      taskId: typeof control.taskId === 'string' ? control.taskId : null,
      runCompleted: control.runCompleted === true,
      status: session.status
    }
  }

  /**
   * 主动刷新黑盒平台观察（向 `publicTrace` 追加一条最新快照）。
   *
   * 为什么等待分支必须调用：`readBlackboxObservation` 读的是**轨迹最后一条快照**，
   * 而快照只由 `observe` / `autoStep` 写入。path 阶段的解锁动作 `start_learning` 只有在
   * 平台侧路径生成完成后**再刷新一次观察**才会出现在 `availableActions` 里。
   * 若等待时只 `pause()`，后端永远不会自己产生新快照 → `start_learning` 永不出现 →
   * 死等到 10 分钟超时（真实链路实测：path 阶段空转 7.8 分钟后超时失败）。
   *
   * 观察类命令用时间戳做 commandId：它不参与"同 key 续跑"，否则会被幂等复用而刷不出新快照。
   */
export async function refreshBlackboxObservationImpl(this: unknown, sessionId: string): Promise<void> {
  const host = this as AutopilotLoopHost
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) return
    const stageResults = parseStageResults(session.stageResults)
    const trace = Array.isArray(stageResults.blackbox?.publicTrace) ? stageResults.blackbox.publicTrace : []
    try {
      await blackboxVirtualLearnerRunner.runCommand({
        sessionId,
        operatorId: 'autopilot',
        commandId: `autopilot-observe-${Date.now()}`,
        kind: 'observe',
        request: {},
        expectedTraceCount: trace.length
      }, () => blackboxVirtualLearnerRunner.observe(sessionId, 'autopilot'))
    } catch (error: unknown) {
      // 刷新失败不致命：等待循环会按间隔再试，超时上限仍然生效
      logger.warn('[autopilot] 刷新黑盒观察失败（等待中继续）', {
        sessionId,
        error: asErrorLike(error).message
      })
    }
  }

  /** 黑盒终态收口：completed（runCompleted/会话完成）或 failed，并落状态 */
export async function settleBlackboxTerminalImpl(this: unknown, sessionId: string, runId: string, completedStage?: string | null) {
  const host = this as AutopilotLoopHost
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) return
    const stageResults = parseStageResults(session.stageResults)
    const control = (stageResults.blackbox?.control || {}) as Record<string, unknown>
    const completed = session.status === 'completed' || control.runCompleted === true
    if (completed && control.terminalCode !== 'GOAL_ENDED_WITHOUT_PATH') {
      await host.notifyGoalReached(sessionId, 'blackbox')
    }
    await host.writeState(sessionId, {
      status: completed ? 'completed' : 'failed',
      completedStage: completed ? completedStage ?? null : null,
      completedAt: new Date().toISOString(),
      lastStage: session.currentStage,
      lastError: completed ? null : `黑盒实验进入终态：${session.status}`
    })
    logger.info('[autopilot] 黑盒自动运行结束', { sessionId, runId, status: session.status })
  }

export async function executeBlackboxLoopImpl(this: unknown, sessionId: string, runId: string): Promise<void> {
  const host = this as AutopilotLoopHost
    let stepIndex = 0
    let waitingSince: number | null = null
    /** 上次主动刷新观察的时刻（节流，避免等待期高频 observe） */
    let lastObserveRefreshAt = 0

    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (await host.isStopRequested(sessionId)) {
        await host.markStopped(sessionId, 'stopRequested / 已暂停 / 手动停止')
        return
      }
      const obs = await host.readBlackboxObservation(sessionId)
      if (!obs) return

      if (TERMINAL_STATUSES.has(obs.status)) {
        await host.settleBlackboxTerminal(sessionId, runId)
        return
      }

      const stage = obs.stage
      await host.writeState(sessionId, { lastStage: stage, waitingSince: null })

      // Path 生成等待态：自动等待（替代人工反复点击空转）
      const isWaiting = stage === 'path' && !obs.availableActions.includes('start_learning')
      if (isWaiting) {
        waitingSince = waitingSince ?? Date.now()
        if (Date.now() - waitingSince > AUTOPILOT_PATH_WAIT_LIMIT_MS) {
          await host.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: `Path 生成等待超时（${Math.round(AUTOPILOT_PATH_WAIT_LIMIT_MS / 60000)} 分钟无进展）`
          })
          return
        }
        // 主动刷新观察：快照不刷新 → start_learning 永不出现（否则死等到超时）
        if (Date.now() - lastObserveRefreshAt >= AUTOPILOT_OBSERVE_REFRESH_INTERVAL_MS) {
          lastObserveRefreshAt = Date.now()
          await host.refreshBlackboxObservation(sessionId)
        }
        await host.pause()
        continue
      }
      waitingSince = null
      lastObserveRefreshAt = 0

      stepIndex += 1
      const result = await host.blackboxAdvance(sessionId, stepIndex)
      if (!result) {
        await host.writeState(sessionId, {
          status: 'failed',
          completedAt: new Date().toISOString(),
          lastError: `黑盒 step 连续失败（${AUTOPILOT_BLACKBOX_STEP_RETRIES} 次）`
        })
        return
      }
      await host.pause()
    }
  }

  // ---------------------------------------------------------------------------
  // 阶段级（target='stage'）：推进完当前阶段即停，不越过阶段边界
  // ---------------------------------------------------------------------------

  /** 阶段级目标达成：写 completed + completedStage */
export async function markStageReachedImpl(this: unknown, sessionId: string, stage: string) {
  const host = this as AutopilotLoopHost
    await host.writeState(sessionId, {
      status: 'completed',
      completedStage: stage,
      completedAt: new Date().toISOString(),
      lastError: null
    })
    logger.info('[autopilot] 阶段级目标达成', { sessionId, stage })
  }

export async function executeAssistedStageLoopImpl(this: unknown, sessionId: string, runId: string): Promise<void> {
  const host = this as AutopilotLoopHost
    let goalRetries = 0
    let lessonRecoveries = 0

    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (await host.isStopRequested(sessionId)) {
        await host.markStopped(sessionId, 'stopRequested / 已暂停 / 手动停止')
        return
      }
      const session = await prisma.virtual_sessions.findUnique({
        where: { id: sessionId },
        include: { virtual_learner_profiles: true }
      })
      if (!session) return

      if (TERMINAL_STATUSES.has(session.status)) {
        const completed = session.status === 'completed'
        if (completed) await host.notifyGoalReached(sessionId, 'assisted')
        await host.writeState(sessionId, {
          status: completed ? 'completed' : 'failed',
          completedStage: completed ? 'teaching' : null,
          completedAt: new Date().toISOString(),
          lastStage: session.currentStage,
          lastError: completed ? null : `会话进入终态：${session.status}`
        })
        logger.info('[autopilot] 阶段级结束（终态）', { sessionId, runId, status: session.status })
        return
      }

      const stage = session.currentStage
      await host.writeState(sessionId, { lastStage: stage })

      // ---- Goal：逐单步推进到收敛（轮间可停止）即停 ----
      if (stage === 'goal') {
        const result = await host.advanceGoalRoundByRound(sessionId, session.userId)
        if (result.stopped) return
        if (result.converged) {
          await host.markStageReached(sessionId, 'goal')
          return
        }
        goalRetries += 1
        if (goalRetries >= AUTOPILOT_GOAL_RETRIES) {
          await host.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: result.lastError || `Goal 阶段 ${AUTOPILOT_GOAL_RETRIES} 次尝试后仍未收敛`
          })
          return
        }
        await host.pause()
        continue
      }

      // ---- Path：等待生成就绪即停（不自动进入 Learn） ----
      if (stage === 'path') {
        const waitResult = await simulationCoordinator.waitForPathReady(sessionId, session.learningPathId)
        if (!waitResult.ready) {
          await host.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: waitResult.reason || 'Path 未就绪'
          })
          return
        }
        await host.markStageReached(sessionId, 'path')
        return
      }

      // ---- Teaching：完成本课即停（executeAutoLearning 以课界为终点；回合上限跟随状态 maxTurns） ----
      const learnResult = await simulationCoordinator.runLeasedExclusive(sessionId, () =>
        simulationCoordinator.executeAutoLearning(sessionId, { maxMilestones: 20, maxTurns: AutopilotService.readState(session).maxTurns ?? 50 })
      )
      const after = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
      if (after) {
        if (after.status === 'completed') {
          await host.notifyGoalReached(sessionId, 'assisted')
          await host.writeState(sessionId, {
            status: 'completed',
            completedStage: 'teaching',
            completedAt: new Date().toISOString(),
            lastStage: after.currentStage,
            lastError: null
          })
          logger.info('[autopilot] 阶段级完成（恰为本课即最后一课）', { sessionId, runId })
          return
        }
        if (TERMINAL_STATUSES.has(after.status)) {
          await host.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: learnResult.error || `会话进入终态：${after.status}`
          })
          return
        }
      }

      if (!learnResult.success) {
        const errMsg = String(learnResult.error || '').toLowerCase()
        const recoverable = isRecoverableLearnError(errMsg)
        if (!recoverable || lessonRecoveries >= AUTOPILOT_LESSON_RECOVERY_LIMIT) {
          await host.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: learnResult.error || `自动学习失败（恢复上限 ${lessonRecoveries}/${AUTOPILOT_LESSON_RECOVERY_LIMIT}）`
          })
          return
        }
        lessonRecoveries += 1
        logger.warn('[autopilot] 阶段级单课失败，restart-learning 续跑', { sessionId, lessonRecoveries, error: learnResult.error })
        await host.writeState(sessionId, { lessonRecoveries })
        try {
          await simulationCoordinator.runLeasedExclusive(sessionId, () =>
            simulationCoordinator.restartLearningPhase(sessionId)
          )
        } catch (error: unknown) {
          await host.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: `重启 Learn 失败：${asErrorLike(error).message || '未知'}`
          })
          return
        }
        await host.pause()
        continue
      }

      // 一课完成（或已收束）→ 阶段级目标达成
      await host.markStageReached(sessionId, 'teaching')
      return
    }
  }

export async function executeBlackboxStageLoopImpl(this: unknown, sessionId: string, runId: string): Promise<void> {
  const host = this as AutopilotLoopHost
    let stepIndex = 0
    let waitingSince: number | null = null
    /** 上次主动刷新观察的时刻（节流，避免等待期高频 observe） */
    let lastObserveRefreshAt = 0
    let baselineTaskId: string | null = null

    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (await host.isStopRequested(sessionId)) {
        await host.markStopped(sessionId, 'stopRequested / 已暂停 / 手动停止')
        return
      }
      const obs = await host.readBlackboxObservation(sessionId)
      if (!obs) return

      if (TERMINAL_STATUSES.has(obs.status)) {
        await host.settleBlackboxTerminal(sessionId, runId, 'teaching')
        return
      }
      if (obs.runCompleted) {
        await host.settleBlackboxTerminal(sessionId, runId, 'teaching')
        return
      }

      const base: string | null = baselineTaskId ?? obs.taskId
      const stage = obs.stage
      await host.writeState(sessionId, { lastStage: stage, waitingSince: null })

      // ---- Teaching 阶段级：本课完成（taskId 推进）即停 ----
      if (stage === 'teaching') {
        baselineTaskId = base
        stepIndex += 1
        const result = await host.blackboxAdvance(sessionId, stepIndex)
        if (!result) {
          await host.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: `黑盒 step 连续失败（${AUTOPILOT_BLACKBOX_STEP_RETRIES} 次）`
          })
          return
        }
        const after = await host.readBlackboxObservation(sessionId)
        if (!after) return
        if (after.runCompleted || TERMINAL_STATUSES.has(after.status)) {
          await host.settleBlackboxTerminal(sessionId, runId, 'teaching')
          return
        }
        if (after.taskId !== null && after.taskId !== baselineTaskId) {
          await host.markStageReached(sessionId, 'teaching')
          return
        }
        await host.pause()
        continue
      }

      // ---- Path：等生成就绪或推进到可学习即停 ----
      if (stage === 'path') {
        const isWaiting = !obs.availableActions.includes('start_learning')
        if (isWaiting) {
          waitingSince = waitingSince ?? Date.now()
          if (Date.now() - waitingSince > AUTOPILOT_PATH_WAIT_LIMIT_MS) {
            await host.writeState(sessionId, {
              status: 'failed',
              completedAt: new Date().toISOString(),
              lastError: `Path 生成等待超时（${Math.round(AUTOPILOT_PATH_WAIT_LIMIT_MS / 60000)} 分钟无进展）`
            })
            return
          }
          // 主动刷新观察：快照不刷新 → start_learning 永不出现（否则死等到超时）
          if (Date.now() - lastObserveRefreshAt >= AUTOPILOT_OBSERVE_REFRESH_INTERVAL_MS) {
            lastObserveRefreshAt = Date.now()
            await host.refreshBlackboxObservation(sessionId)
          }
          await host.pause()
          continue
        }
        await host.markStageReached(sessionId, 'path')
        return
      }

      // ---- Goal 或其他阶段：推进到阶段边界变化即停 ----
      stepIndex += 1
      const result = await host.blackboxAdvance(sessionId, stepIndex)
      if (!result) {
        await host.writeState(sessionId, {
          status: 'failed',
          completedAt: new Date().toISOString(),
          lastError: `黑盒 step 连续失败（${AUTOPILOT_BLACKBOX_STEP_RETRIES} 次）`
        })
        return
      }
      const after = await host.readBlackboxObservation(sessionId)
      if (!after) return
      if (after.runCompleted || TERMINAL_STATUSES.has(after.status)) {
        await host.settleBlackboxTerminal(sessionId, runId, stage === 'goal' ? 'goal' : null)
        return
      }
      if (after.stage !== stage) {
        // goal → path 即阶段级达成
        await host.markStageReached(sessionId, stage)
        return
      }
      await host.pause()
    }
  }

