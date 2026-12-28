/**
 * Autopilot 全自动模式：一次启动，默认以「整个 Goal 的 Path 全部完成」为终点（target=final）；也可指定 target=stage 只推进当前阶段。
 *
 * 与「一键全流程」(run-full) 的区别：
 *  - 脱离 HTTP 请求上下文执行（runWithContext 无 abortSignal），浏览器切走/超时不会取消 LLM；
 *  - 内部循环持续推进，不再依赖前端反复点击；
 *  - Goal 未收敛、Path 生成中、单课超预算等可恢复情形自动重试/续跑；
 *  - 显式 stopRequested 停止（可随时手动接管）。
 *
 * 状态持久化在 stageResults.autopilot（前端驾驶舱直接读取展示）。
 */
import prisma from '../../config/database'
import { appendSessionLogs } from '../../services/platform/virtual-session-log-store'
import { logger } from '../../utils/logger'
import { withTransaction } from '../../utils/with-transaction'
import { runWithContext } from '../../gateway/api-gateway/context'
import { asErrorLike } from './vlab-types'
import simulationCoordinator from './coordinators/simulation.coordinator'
import blackboxVirtualLearnerRunner from './blackbox-runner'
import { safeJsonParse } from '../../utils/safe-json'
import { resolveSessionBudget, computeLearnProgressSignature } from './session-budget'
import { getRuntimeVirtualLabSettings } from './services/virtual-lab-settings.service'
import { resolveSessionSimulatedNow } from './services/simulation-clock-resolver'
import { runWithSimulatedClock } from './services/simulation-clock-context'
import type { VirtualSessionWithProfile } from './vlab-types'

import {
  AUTOPILOT_GOAL_MAX_ROUNDS,
  AUTOPILOT_GOAL_RETRIES,
  AUTOPILOT_LESSON_RECOVERY_LIMIT,
  AUTOPILOT_LOOP_PAUSE_MS,
  AUTOPILOT_CONCURRENCY_LIMIT_FALLBACK,
  AutopilotMode,
  AutopilotTarget,
  AutopilotState,
  AutopilotConflictError,
  AutopilotTerminalError,
  TERMINAL_STATUSES,
  AUTOPILOT_RECONCILE_INTERVAL_MS,
  isStaleAutopilotRun,
  autopilotStatusForTerminalSession,
  isRecoverableLearnError,
  parseStageResults,
} from './autopilot.types';
export * from './autopilot.types';
import {
  readBlackboxControlSnapshotImpl,
  blackboxAdvanceImpl,
  readBlackboxObservationImpl,
  refreshBlackboxObservationImpl,
  settleBlackboxTerminalImpl,
  executeBlackboxLoopImpl,
  markStageReachedImpl,
  executeAssistedStageLoopImpl,
  executeBlackboxStageLoopImpl,
} from './autopilot.loops';

export class AutopilotService {
  /** 进程内并发锁：同一会话只允许一个全自动运行 */
  private readonly runningSessions = new Set<string>()

  /** 并发闸门排队：超出上限的启动请求按 FIFO 排队（不再直接拒绝），有槽位腾出自动拉起 */
  private readonly pendingQueue: Array<{ sessionId: string; options: { target: AutopilotTarget; maxTurns?: number } }> = []

  /** drainQueue 防重入 */
  private draining = false

  /** 当前生效的并发上限（同步只读展示用；由 refreshConcurrencyLimit / setConcurrencyLimit 维护） */
  private concurrencyLimit = AUTOPILOT_CONCURRENCY_LIMIT_FALLBACK

  /** 周期对账定时器（启动自愈 + 运行期状态错位收敛） */
  private reconcileTimer: NodeJS.Timeout | null = null

  /** 从虚拟实验设置拉取最新上限（30s 缓存）；失败保留上次值。返回生效值。 */
  async refreshConcurrencyLimit(): Promise<number> {
    try {
      const settings = await getRuntimeVirtualLabSettings()
      this.setConcurrencyLimit(settings.autopilotConcurrencyLimit)
    } catch {
      /* 读取失败保留上次值（不因设置读取故障改变并发闸门） */
    }
    return this.concurrencyLimit
  }

  /** 直接设定生效上限（设置保存后由路由调用，立即回填，免等 30s 缓存） */
  setConcurrencyLimit(limit: unknown): void {
    const n = Number(limit)
    this.concurrencyLimit = Number.isFinite(n)
      ? Math.min(200, Math.max(1, Math.round(n)))
      : AUTOPILOT_CONCURRENCY_LIMIT_FALLBACK
  }

  /** 读取会话的 autopilot 状态（stageResults.autopilot） */
  static readState(session: { stageResults: string | null }): AutopilotState {
    const stageResults = parseStageResults(session.stageResults)
    const state = (stageResults.autopilot || {}) as AutopilotState
    // 默认值在前、已有状态在后（同名键以 state 为准）。写成 Object.assign 而不是对象字面量，
    // 是因为字面量里前置的 status 会被类型检查报成「一定被覆盖」（TS2783）。
    return Object.assign({ status: 'idle' }, state)
  }

  /**
   * 往会话日志追加一条自动驾驶生命周期记录（2026-12-04 座舱盲盒修复）。
   *
   * 为什么由 autopilot 写：创建会话只写了「已创建」一条，真正的推进循环在后台，
   * 座舱看不到任何心跳就只能在黑屏里等。这里在「入队 / 启动 / 失败」三类状态切换点
   * 各落一条可读记录，运营打开会话日志能立刻看出卡在哪一步。写失败只告警，不影响运行。
   */
  private async logLifecycle(
    sessionId: string,
    action: string,
    extra: Record<string, unknown> = {}
  ): Promise<void> {
    await appendSessionLogs(sessionId, [{
      timestamp: new Date().toISOString(),
      phase: 'stage-transition',
      details: { output: { action, ...extra } }
    }]).catch((error: unknown) => {
      logger.warn('[autopilot] 生命周期日志写入失败（不阻断运行）', {
        sessionId,
        action,
        error: error instanceof Error ? error.message : String(error)
      })
    })
  }

  /**
   * 写入 `stageResults.autopilot`（#171 实例 2）。
   *
   * 此前是**租约外的整列读改写**：`findUnique` 拿整份 stageResults → 只改 autopilot 子键 →
   * 整列 `update` 写回。会话租约（`runLeasedExclusive`）只保证同一会话的 autopilot 循环互斥，
   * **不阻挡其它写者**——`assisted-shared` 的 `mergeSessionStageResults` / `clearSessionStageResultsKey`、
   * `simulation.coordinator` 的事务写、教学回合写 `teaching` 都可以在两步之间落地，
   * 于是这里用**旧快照**把它们的写入整列回滚掉：可复现的受害者是 `hold` / `path_review` /
   * `runtimeStats` 等其它子键被抹回旧快照，管理端表现为「刚保存的状态莫名消失」。
   * （复核注记：教学 revision 存于 `teaching_sessions` 而非 `stageResults`，本函数也不触碰 revision，
   * 故「revision 回滚触发 STALE 终局」是此前不实的描述，已在此更正。）
   *
   * 现改为与同族一致的**事务内读改写**（范式见 `modules/virtual-lab/routes/virtual-learners.assisted-shared.ts`
   * 的 `mergeSessionStageResults`）：读与写在同一事务里，别的写者要么在之前（本次读到新值）、
   * 要么在之后（覆盖本键之外的内容不受影响）。注意只替换 `autopilot` 这一个顶层键，
   * 其它键一律沿用事务内读到的最新值。
   */
  private async writeState(
    sessionId: string,
    patch: Partial<AutopilotState>,
    base?: AutopilotState
  ): Promise<void> {
    await withTransaction(async (tx) => {
      const session = await tx.virtual_sessions.findUnique({
        where: { id: sessionId },
        select: { stageResults: true }
      })
      if (!session) return
      const stageResults = parseStageResults(session.stageResults)
      stageResults.autopilot = {
        ...(base || (stageResults.autopilot as AutopilotState | undefined) || {}),
        ...patch,
        // 心跳（报告 #58）：每次状态写入都盖一次，跨进程对账据此判定持有循环存活
        heartbeatAt: new Date().toISOString()
      }
      await tx.virtual_sessions.update({
        where: { id: sessionId },
        data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() }
      })
    }, { label: 'virtual-lab.autopilot.writeState' })
  }

  private resolveMode(session: VirtualSessionWithProfile): AutopilotMode {
    const stageResults = parseStageResults(session.stageResults)
    return stageResults.experiment?.mode === 'blackbox-api' ? 'blackbox' : 'assisted'
  }

  /**
   * 启动全自动运行（异步后台执行，立即返回）。
   * target='stage'：推进完当前阶段即停（阶段级）；
   * target='final'：直达最终目标（Path 全部完成，全局级，默认）。
   * 并发已满时不拒绝，改为排队（FIFO），有槽位腾出自动拉起。
   */
  async start(
    sessionId: string,
    options: { target?: AutopilotTarget; maxTurns?: number } = {}
  ): Promise<{ runId: string; mode: AutopilotMode; target: AutopilotTarget; queued?: boolean; position?: number; resumed?: boolean }> {
    const target = options.target === 'stage' ? 'stage' : 'final'
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      include: { virtual_learner_profiles: true }
    })
    if (!session) throw new Error('模拟会话不存在')
    if (TERMINAL_STATUSES.has(session.status)) throw new AutopilotTerminalError()

    const mode = this.resolveMode(session)
    const current = AutopilotService.readState(session)
    /* 2026-12-10 走查：暂停后马上点「继续」不该报冲突。
       stop() 只是置 stopRequested，循环要到下一个安全点才 markStopped；这段窗口里
       runningSessions 仍持有会话，旧逻辑会抛 AUTOPILOT_ALREADY_RUNNING（409）——
       运营看到的是「暂停成功、继续失败」，只能等十几秒再点。
       此时正确的语义是**取消待停止标志**，让现有循环接着跑；不能另起一条循环
       （两条循环会同时推同一个会话）。只在循环确实归本进程持有时这么做，
       跨进程的 running 依旧按冲突处理（心跳由持有进程收口）。 */
    if (current.status === 'running' && current.stopRequested === true && this.runningSessions.has(sessionId)) {
      await this.writeState(sessionId, { stopRequested: false }, current)
      logger.info('[autopilot] 取消待停止标志，沿用当前运行继续', { sessionId, stage: session.currentStage })
      await this.logLifecycle(sessionId, 'autopilot-resume-cancelled-stop', { stage: session.currentStage })
      return {
        runId: `resume_${sessionId.slice(0, 8)}_${Date.now()}`,
        mode: current.mode || mode,
        target: current.target || target,
        resumed: true
      }
    }
    if (this.runningSessions.has(sessionId) || current.status === 'running' || this.isQueued(sessionId)) {
      throw new AutopilotConflictError(sessionId)
    }

    // 全局并发闸门：满则排队（不再直接拒绝）
    await this.refreshConcurrencyLimit()
    if (this.runningSessions.size >= this.concurrencyLimit) {
      this.pendingQueue.push({
        sessionId,
        options: { target, ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}) }
      })
      const position = this.pendingQueue.length
      await this.writeState(
        sessionId,
        {
          status: 'queued',
          mode,
          target,
          queuePosition: position,
          completedStage: null,
          lastError: null,
          stopRequested: false
        },
        current
      )
      logger.info('[autopilot] 并发已满，启动请求进入排队', {
        sessionId,
        position,
        used: this.runningSessions.size,
        limit: this.concurrencyLimit
      })
      await this.logLifecycle(sessionId, 'autopilot-queued', {
        position, target, mode, used: this.runningSessions.size, limit: this.concurrencyLimit
      })
      return { runId: `queued_${sessionId.slice(0, 8)}_${Date.now()}`, mode, target, queued: true, position }
    }

    return this.launch(sessionId, {
      target,
      ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {})
    })
  }

  /** 实际占用一个并发槽并启动（调用方需保证已有可用槽位或来自 drainQueue） */
  private async launch(
    sessionId: string,
    options: { target: AutopilotTarget; maxTurns?: number }
  ): Promise<{ runId: string; mode: AutopilotMode; target: AutopilotTarget }> {
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      include: { virtual_learner_profiles: true }
    })
    if (!session) throw new Error('模拟会话不存在')
    const target = options.target
    const mode = this.resolveMode(session)

    // 每课回合上限：驾驶舱显式传入（1-100）才落库；未传时按会话预算解析
    // （故事级 > 画像级 > 默认），不得用写死的 50 覆盖 turnChunkPerLesson（A3-05）。
    const explicitMaxTurns = Number.isInteger(options.maxTurns)
      ? Math.min(100, Math.max(1, options.maxTurns as number))
      : undefined
    const profileData = safeJsonParse<Record<string, unknown>>(
      (session as { virtual_learner_profiles?: { profile?: string } }).virtual_learner_profiles?.profile,
      {}
    )
    const sessionBudget = resolveSessionBudget({
      stageResults: parseStageResults(session.stageResults),
      profileData
    })
    const lessonTurnCap = explicitMaxTurns ?? sessionBudget.turnChunkPerLesson

    const runId = `autopilot_${sessionId.slice(0, 8)}_${Date.now()}`
    this.runningSessions.add(sessionId)
    await this.writeState(sessionId, {
      status: 'running',
      mode,
      target,
      // 未显式传入时清除旧值，避免上一轮持久化的 maxTurns 反过来覆盖本次预算解析
      maxTurns: explicitMaxTurns,
      queuePosition: null,
      completedStage: null,
      startedAt: new Date().toISOString(),
      completedAt: null as unknown as string,
      steps: 0,
      lastStage: session.currentStage,
      lastError: null,
      stopRequested: false,
      lessonRecoveries: 0,
      waitingSince: null
    })

    logger.info('[autopilot] 启动全自动运行', { sessionId, runId, mode, target, stage: session.currentStage, maxTurns: lessonTurnCap })
    await this.logLifecycle(sessionId, 'autopilot-started', {
      runId, mode, target, stage: session.currentStage, maxTurns: lessonTurnCap
    })

    setImmediate(() => {
      void this.execute(sessionId, mode, runId, target).catch(async (error) => {
        logger.error('[autopilot] 运行未捕获异常', {
          sessionId,
          runId,
          error: error instanceof Error ? error.message : String(error)
        })
                // 失败收口兜底（修复批 24-①，幽灵 active 会话）：未捕获异常终局化实验时，平台侧
        // 教学会话还开着——永不入完成课计数、也不可再入（reeval23 u17 实证：延伸 400 崩溃
        // 后会话永留 active）。趁虚拟会话仍可变先走 abandon 收口（批 20 语义：平台课落
        // status=abandoned + endReason），失败只留日志不阻断终局化。
        try {
          const failureSession = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
          const failureState = parseStageResults(failureSession?.stageResults)
          const controlSnapshot = (failureState.blackbox?.control || {}) as { teachingSessionId?: string | null }
          if (controlSnapshot?.teachingSessionId) {
            await blackboxVirtualLearnerRunner.act(sessionId, 'autopilot', { type: 'abandon', reason: '运行异常收口（失败兜底）' })
          }
        } catch (closeError) {
          logger.warn('[autopilot] 失败收口兜底未完成（不阻断终局化）', {
            sessionId,
            error: closeError instanceof Error ? closeError.message : String(closeError)
          })
        }
await this.writeState(sessionId, {
          status: 'failed',
          completedAt: new Date().toISOString(),
          lastError: String(error instanceof Error ? error.message : error).slice(0, 500)
        }).catch(() => undefined)
        await this.logLifecycle(sessionId, 'autopilot-failed', {
          runId, mode, target,
          error: String(error instanceof Error ? error.message : error).slice(0, 500)
        })
      }).finally(() => {
        this.runningSessions.delete(sessionId)
        void this.drainQueue()
      })
    })

    return { runId, mode, target }
  }

  private isQueued(sessionId: string): boolean {
    return this.pendingQueue.some((item) => item.sessionId === sessionId)
  }

  /**
   * 启动/周期对账：进程重启后内存 runningSessions/pendingQueue 已清空，
   * 但 DB 里可能残留 autopilot.status='running'/'queued'（僵尸态）。
   *
   * 两类都要收敛（否则前端看到自相矛盾的状态）：
   *  - 会话仍在进行（created/running）：复位为 idle，可重新拉起；
   *  - 会话**已终态**（completed/failed/abandoned）：自动驾驶不可能仍在运行，
   *    收敛为与之匹配的终态（completed/failed/incomplete）——旧实现排除了终态会话，
   *    导致「session=failed + autopilot=running」永久残留。
   *
   * 进程内正在跑的会话（runningSessions / pendingQueue）一律跳过——因此可安全周期执行。
   * 返回收敛数量。
    *
    * 2026-12-19 VLAB-01：`startup=true`（启动恢复调用，此时已持单实例锁、runningSessions 必为空）
    * 表示 DB 里的非终态 running/queued 只可能属于上一进程，立即收敛，不再等 10 分钟心跳阈值
    * ——旧实现按心跳新鲜度跳过，重启后整整 10 分钟仍显示「运行中」。多实例调试
    * （WENFLOW_ALLOW_MULTI_INSTANCE=1）仍走心跳陈旧判定，避免掀翻另一实例。
    *
    * 非终态收敛落 `stopped`（已暂停/可继续）而不是 `idle`：列表 classifySessionRunPhase、
    * 画像运行记录只看 `stopped` 才认「已暂停」，写 idle 会让座舱「已暂停」、列表「未运行」、
    * 画像「进行中」三处打架（VLAB-01）。`stopped` 可被 start()/继续运行直接拉起。
   */
  async reconcileStaleRuns(options: { startup?: boolean } = {}): Promise<number> {
    const sessions = await prisma.virtual_sessions.findMany({
      select: { id: true, status: true, stageResults: true }
    })
    let reconciled = 0
    const now = Date.now()
    // 启动恢复时已持实例锁（单实例）：上一进程的循环一定已死，心跳再新鲜也是孤儿。
    const trustSingleInstanceAtStartup = options.startup === true && process.env.WENFLOW_ALLOW_MULTI_INSTANCE !== '1'
    for (const s of sessions) {
      if (this.runningSessions.has(s.id) || this.isQueued(s.id)) continue
      const stageResults = parseStageResults(s.stageResults)
      const ap = stageResults.autopilot as AutopilotState | undefined
      if (!ap || (ap.status !== 'running' && ap.status !== 'queued')) continue
      const sessionStatus = String(s.status || '')
      const terminal = TERMINAL_STATUSES.has(sessionStatus)
      // 多进程护栏（报告 #58）：非终态的 running/queued 可能是**另一进程**正在跑的循环——
      // 本进程内存看不到它，但它的心跳在前进。只有心跳陈旧（持有者已死）才允许收敛，
      // 否则会掀翻活循环、并让随后 stop 因状态被写成 idle 而返回 accepted:false。
      if (!terminal && !trustSingleInstanceAtStartup && !isStaleAutopilotRun(ap.heartbeatAt, now)) continue
      stageResults.autopilot = {
        ...ap,
        status: terminal ? autopilotStatusForTerminalSession(sessionStatus) : 'stopped',
        stopRequested: false,
        queuePosition: null,
        completedAt: terminal ? (ap.completedAt || new Date().toISOString()) : ap.completedAt,
        lastError: terminal
          ? `会话已 ${sessionStatus}，自动运行不可能仍在运行（对账收敛）`
          : '进程重启已中断，可继续运行'
      }
      await prisma.virtual_sessions.update({
        where: { id: s.id },
        data: { stageResults: JSON.stringify(stageResults) }
      })
      reconciled += 1
    }
    if (reconciled > 0) {
      logger.info('[autopilot] 对账：收敛僵尸自动驾驶状态', { reconciled, startup: options.startup === true })
    }
    return reconciled
  }

  /**
   * 进程重启后清理残留的会话写租约（2026-12-01 虚拟学习者实证）。
   *
   * 崩溃/硬重启不会走 releaseSessionLease：租约行会带着最长 10 分钟的 expiresAt 留在库里，
   * 新进程拉起同一会话立刻被 409「正在执行其他写操作」挡住（实测重启后第一次 autopilot.start 失败）。
   *
   * 安全边界：
   *  - `WENFLOW_ALLOW_MULTI_INSTANCE=1`（调试放宽单实例断言）时直接跳过——别的实例可能合法持有；
   *  - 只删「本进程没有在跑」且（会话已终态 / autopilot 非 running / 心跳陈旧）的租约，
   *    仍在正常推进的循环（心跳新鲜）不会被误抢。单实例模式下本进程启动时 runningSessions 为空，
   *    上一进程的租约必然满足其中一条。
   */
  async clearOrphanedLeases(): Promise<number> {
    if (process.env.WENFLOW_ALLOW_MULTI_INSTANCE === '1') return 0
    const leases = await prisma.virtual_experiment_leases.findMany({ select: { sessionId: true } })
    if (!leases.length) return 0
    const sessionIds = leases.map((lease) => lease.sessionId)
    const sessions = await prisma.virtual_sessions.findMany({
      where: { id: { in: sessionIds } },
      select: { id: true, status: true, stageResults: true }
    })
    const byId = new Map(sessions.map((session) => [session.id, session]))
    const now = Date.now()
    const orphaned: string[] = []
    for (const sessionId of sessionIds) {
      if (this.runningSessions.has(sessionId) || this.isQueued(sessionId)) continue
      const session = byId.get(sessionId)
      if (!session) {
        orphaned.push(sessionId)
        continue
      }
      const state = AutopilotService.readState(session)
      const terminal = TERMINAL_STATUSES.has(String(session.status || ''))
      if (terminal || state.status !== 'running' || isStaleAutopilotRun(state.heartbeatAt, now)) {
        orphaned.push(sessionId)
      }
    }
    if (!orphaned.length) return 0
    await prisma.virtual_experiment_leases.deleteMany({ where: { sessionId: { in: orphaned } } })
    logger.info('[autopilot] 清理进程重启残留的会话租约', { cleared: orphaned.length })
    return orphaned.length
  }

  /** 周期对账（与启动对账同一实现；进程内活跃运行会被自动跳过）。 */
  startReconcileScheduler(): void {
    if (this.reconcileTimer) return
    this.reconcileTimer = setInterval(() => {
      void this.reconcileStaleRuns().catch((error) => {
        logger.warn('[autopilot] 周期对账失败', {
          error: error instanceof Error ? error.message : String(error)
        })
      })
    }, AUTOPILOT_RECONCILE_INTERVAL_MS)
    this.reconcileTimer.unref?.()
  }

  stopReconcileScheduler(): void {
    if (!this.reconcileTimer) return
    clearInterval(this.reconcileTimer)
    this.reconcileTimer = null
  }

  private removeFromQueue(sessionId: string): boolean {
    const idx = this.pendingQueue.findIndex((item) => item.sessionId === sessionId)
    if (idx === -1) return false
    this.pendingQueue.splice(idx, 1)
    void this.refreshQueuePositions()
    return true
  }

  /** 刷新排队中会话的位次（前端展示用），best-effort */
  private async refreshQueuePositions(): Promise<void> {
    for (let i = 0; i < this.pendingQueue.length; i += 1) {
      await this.writeState(this.pendingQueue[i].sessionId, { queuePosition: i + 1 }).catch(() => undefined)
    }
  }

  /** 有槽位腾出时，按 FIFO 拉起排队中的会话 */
  private async drainQueue(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      await this.refreshConcurrencyLimit()
      while (this.pendingQueue.length > 0 && this.runningSessions.size < this.concurrencyLimit) {
        const next = this.pendingQueue.shift() as { sessionId: string; options: { target: AutopilotTarget; maxTurns?: number } }
        await this.refreshQueuePositions()
        const session = await prisma.virtual_sessions.findUnique({ where: { id: next.sessionId } })
        if (!session || TERMINAL_STATUSES.has(session.status)) continue
        const state = AutopilotService.readState(session)
        if (this.runningSessions.has(next.sessionId) || state.status === 'running') continue
        try {
          await this.launch(next.sessionId, next.options)
          logger.info('[autopilot] 排队会话已拉起', { sessionId: next.sessionId, remaining: this.pendingQueue.length })
        } catch (error) {
          logger.warn('[autopilot] 排队会话拉起失败，跳过', {
            sessionId: next.sessionId,
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }
    } finally {
      this.draining = false
    }
  }

  /**
   * 请求停止：写入 stopRequested 标志，循环在下一个安全点退出。
   */
  async stop(sessionId: string): Promise<{ accepted: boolean; reason?: string }> {
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) throw new Error('模拟会话不存在')
    const state = AutopilotService.readState(session)
    // 排队中：直接出队并终态化 stopped（没有活跃循环需要发停止标志）
    if (state.status === 'queued') {
      this.removeFromQueue(sessionId)
      await this.markStopped(sessionId, '排队中被取消')
      logger.info('[autopilot] 取消排队中的全自动', { sessionId })
      return { accepted: true }
    }
    if (state.status !== 'running') {
      return { accepted: false, reason: `当前没有运行中的全自动（状态：${state.status}）` }
    }
    await this.writeState(sessionId, { stopRequested: true })
    // 兜底收口：若 stopRequested 已残留而主循环不在跑（进程重启 / 异常退出导致
    // runningSessions 已清空、状态机永远不会消费该标志），直接终态化为 stopped，
    // 避免「会话 running + stopRequested」悬挂态（前端会显示已停止却无按钮可点）。
    // 若主循环仍在运行，则标志由循环下一轮消费并 markStopped，这里不做重复写入。
    // 多进程护栏（报告 #58）：本进程内存没有 ≠ 循环已死——心跳新鲜说明有别的进程在跑，
    // 只写标志、由那个进程收口；只有心跳陈旧才就地收口。
    if (!this.runningSessions.has(sessionId) && isStaleAutopilotRun(state.heartbeatAt)) {
      await this.markStopped(sessionId, 'stopRequested / 后台循环已不在运行，直接收口')
    }
    logger.info('[autopilot] 请求停止全自动', { sessionId })
    return { accepted: true }
  }

  /** 全局自动驾驶并发统计（used=内存中正在运行的会话数；queued=排队数；limit=运营可配上限） */
  getConcurrencyStats(): { used: number; limit: number; queued: number } {
    return {
      used: this.runningSessions.size,
      limit: this.concurrencyLimit,
      queued: this.pendingQueue.length,
    }
  }

  // ---------------------------------------------------------------------------
  // 后台执行主体
  // ---------------------------------------------------------------------------

  private pause(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, AUTOPILOT_LOOP_PAUSE_MS))
  }

  private async execute(sessionId: string, mode: AutopilotMode, runId: string, target: AutopilotTarget): Promise<void> {
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      include: { virtual_learner_profiles: true }
    })
    if (!session) throw new Error('模拟会话不存在')
    try {
      await runWithContext(
        {
          userId: session.userId,
          sourceEntry: 'simulation',
          callerAgent: 'simulation-agent',
          sessionId,
          runId
        },
        async () => {
          const drive = () => {
            if (target === 'stage') {
              return mode === 'blackbox'
                ? this.executeBlackboxStageLoop(sessionId, runId)
                : this.executeAssistedStageLoop(sessionId, runId)
            }
            return mode === 'blackbox'
              ? this.executeBlackboxLoop(sessionId, runId)
              : this.executeAssistedLoop(sessionId, runId)
          }
          // M-15（夜间审计）：autopilot 后台链此前无模拟钟 ALS，链内学习步 finalize 的
          // simulatedNowOr()（memory_traces 回写、review:completed 事件 occurredAt 入队）
          // 全部落真实墙钟 → memory_traces 同表双钟。这里按当前会话/画像解析模拟时刻，
          // 与 assisted-shared / advance-day runTasks 同式叠绑上下文；未启用日期模拟的
          // 实例解析为 null → 不建上下文，行为零变化。
          const asOf = await resolveSessionSimulatedNow(session, session.virtual_learner_profiles)
          if (!asOf) return drive()
          logger.info('[autopilot] 已绑定实例模拟钟', { sessionId, runId, asOf: asOf.toISOString() })
          return runWithSimulatedClock(asOf, drive)
        }
      )
    } finally {
      this.runningSessions.delete(sessionId)
    }
  }

  private async isStopRequested(sessionId: string): Promise<boolean> {
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) return true
    const state = AutopilotService.readState(session)
    const stageResults = parseStageResults(session.stageResults)
    const teaching = (stageResults.teaching || {}) as Record<string, unknown>
    return state.stopRequested === true || teaching.paused === true || teaching.manualStop === true
  }

  private async markStopped(sessionId: string, reason: string) {
    await this.writeState(sessionId, {
      status: 'stopped',
      completedAt: new Date().toISOString(),
      lastError: reason
    })
    logger.info('[autopilot] 全自动已停止', { sessionId, reason })
    // 停止也要留痕：否则座舱看到「自动运行: stopped」却翻不到任何说明
    await this.logLifecycle(sessionId, 'autopilot-stopped', { reason })
  }

  // ---------------------------------------------------------------------------
  // assisted 循环：goal → path(等待生成) → 逐课推进，直至 session=completed
  // ---------------------------------------------------------------------------

  /** 逐单步推进 Goal 阶段（轮间检查停止，可随时安全退出）；返回是否收敛 */
  private async advanceGoalRoundByRound(sessionId: string, userId: string): Promise<{
    converged: boolean
    stopped: boolean
    lastError?: string
  }> {
    for (let round = 0; round < AUTOPILOT_GOAL_MAX_ROUNDS; round += 1) {
      if (await this.isStopRequested(sessionId)) {
        await this.markStopped(sessionId, 'stopRequested / 已暂停 / 手动停止')
        return { converged: false, stopped: true }
      }
      const step = await simulationCoordinator.runLeasedExclusive(sessionId, () =>
        simulationCoordinator.executeSingleStep({ sessionId, userId, mode: 'auto-loop' })
      )
      await this.countStep(sessionId)
      if (step.goalReady) return { converged: true, stopped: false }
      if (!step.success) return { converged: false, stopped: false, lastError: step.error }
      // 2026-11-11：学习者在 Goal 阶段离场（去忙/已得到答案）或平台按分诊不排课。
      // 两种都是**正常收尾**，不能再让自动驾驶把同一个告别回合重跑几十轮。
      if (step.noPath) {
        await this.writeState(sessionId, {
          status: 'completed',
          completedAt: new Date().toISOString(),
          lastError: null
        })
        logger.info('[autopilot] Goal 正常终局且不排课，自动驾驶收尾', { sessionId })
        return { converged: false, stopped: true }
      }
      if (step.learnerEnded) {
        await this.markStopped(
          sessionId,
          `学习者在 Goal 阶段离场（${step.learnerEndReason || 'learner-ended'}），自动驾驶停止追问`
        )
        return { converged: false, stopped: true }
      }
      await this.pause()
    }
    return { converged: false, stopped: false }
  }

  private async executeAssistedLoop(sessionId: string, runId: string): Promise<void> {
    let lessonRecoveries = 0
    let goalRetries = 0
    // 无进展看门狗：跨「分片」比较学习进度指纹
    let noProgressChunks = 0
    let lastProgressSignature: string | null = null

    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (await this.isStopRequested(sessionId)) {
        await this.markStopped(sessionId, 'stopRequested / 已暂停 / 手动停止')
        return
      }
      const session = await prisma.virtual_sessions.findUnique({
        where: { id: sessionId },
        include: { virtual_learner_profiles: true }
      })
      if (!session) return
      if (TERMINAL_STATUSES.has(session.status)) {
        const completed = session.status === 'completed'
        if (completed) await this.notifyGoalReached(sessionId, 'assisted')
        await this.writeState(sessionId, {
          status: completed ? 'completed' : 'failed',
          completedAt: new Date().toISOString(),
          lastStage: session.currentStage,
          lastError: completed ? null : `会话进入终态：${session.status}`
        })
        logger.info('[autopilot] 全自动结束', { sessionId, runId, status: session.status })
        return
      }

      const stage = session.currentStage
      logger.info('[autopilot] assisted 循环推进', { sessionId, runId, stage, steps: AutopilotService.readState(session).steps })
      await this.writeState(sessionId, { lastStage: stage })

      // ---- Goal 阶段：跑到收敛（自动转 Path）----
      if (stage === 'goal') {
        const result = await this.advanceGoalRoundByRound(sessionId, session.userId)
        if (result.stopped) return
        if (result.converged) {
          goalRetries = 0
          // 关键：Goal 收敛后必须触发 Path 生成并推进阶段（currentStage: goal → path），
          // 否则主循环下次迭代仍在 goal 阶段，永远不进入 Path/Learn（"Goal 跑完就不跑"根因）
          try {
            await simulationCoordinator.runLeasedExclusive(sessionId, async () => {
              await simulationCoordinator.advanceToPathGeneration(sessionId)
            })
          } catch (error: unknown) {
            logger.warn('[autopilot] Goal 收敛后触发 Path 生成失败', {
              sessionId,
              error: asErrorLike(error).message || String(error)
            })
          }
          continue
        }
        goalRetries += 1
        if (goalRetries >= AUTOPILOT_GOAL_RETRIES) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: result.lastError || `Goal 阶段 ${AUTOPILOT_GOAL_RETRIES} 次尝试后仍未收敛`
          })
          return
        }
        logger.warn('[autopilot] Goal 未收敛，自动重试', { sessionId, goalRetries })
        await this.pause()
        continue
      }

      // ---- Path 阶段：等待生成就绪并启动 Learn ----
      if (stage === 'path') {
        const waitResult = await simulationCoordinator.waitForPathReady(sessionId, session.learningPathId)
        if (!waitResult.ready) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: waitResult.reason || 'Path 未就绪'
          })
          return
        }
        try {
          const review = await simulationCoordinator.runLeasedExclusive(sessionId, async () =>
            simulationCoordinator.resolvePathReview(sessionId, { startLearning: true })
          )
          if (!review.success) {
            await this.writeState(sessionId, {
              status: 'failed',
              completedAt: new Date().toISOString(),
              lastError: review.error || '启动 Learn 失败'
            })
            return
          }
        } catch (error: unknown) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: `启动 Learn 失败：${asErrorLike(error).message || '未知'}`
          })
          return
        }
        await this.countStep(sessionId)
        continue
      }

      // ---- Teaching 阶段：逐课「分片」推进 ----
      // 每片 = turnChunkPerLesson 个回合。跑满一片不代表失败，只代表一片结束；
      // 未收敛则继续下一片，直到收敛 / 撞成本护栏 / 无进展看门狗判定卡死。
      const currentState = AutopilotService.readState(session)
      const profileData = safeJsonParse<Record<string, unknown>>(
        (session as { virtual_learner_profiles?: { profile?: string } }).virtual_learner_profiles?.profile,
        {}
      )
      const budget = resolveSessionBudget({
        stageResults: parseStageResults(session.stageResults),
        profileData
      })
      const learnResult = await simulationCoordinator.runLeasedExclusive(sessionId, () =>
        simulationCoordinator.executeAutoLearning(sessionId, {
          maxMilestones: 20,
          // 分片大小：本次运行显式回合上限优先，其次画像/故事预算，最后默认
          maxTurns: currentState.maxTurns ?? budget.turnChunkPerLesson
        })
      )
      await this.countStep(sessionId)

      const after = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
      if (after) {
        if (after.status === 'completed') {
          await this.notifyGoalReached(sessionId, 'assisted')
          await this.writeState(sessionId, {
            status: 'completed',
            completedAt: new Date().toISOString(),
            lastStage: after.currentStage,
            lastError: null
          })
          logger.info('[autopilot] 目标达成：Path 全部完成', { sessionId, runId })
          return
        }
        if (TERMINAL_STATUSES.has(after.status)) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: learnResult.error || `会话进入终态：${after.status}`
          })
          return
        }
      }

      // 分片边界（回合上限）：不是失败。用进度指纹判断这一片是否真的推进了东西，
      // 有进展 → 继续下一片；连续 N 片零净进展 → 判定卡死（疑似教学死循环）才停止。
      if (!learnResult.success && String(learnResult.error || '').includes('auto_turn_cap_exhausted')) {
        // 指纹不含 currentTaskId：任务间打转（A,B,A,B）时每片都换任务但零净进展，
        // 含「当前任务」会让看门狗被永久绕过（2026-10-24 修正，见 session-budget.ts）
        const signature = computeLearnProgressSignature(
          after ? parseStageResults(after.stageResults) : null,
          { completedTasks: after?.completedTasks }
        )
        if (signature !== lastProgressSignature) {
          lastProgressSignature = signature
          noProgressChunks = 0
        } else {
          noProgressChunks += 1
        }
        await this.writeState(sessionId, { noProgressChunks, lastProgressSignature })
        if (noProgressChunks >= budget.noProgressChunkLimit) {
          await this.writeState(sessionId, {
            status: 'incomplete',
            completedAt: new Date().toISOString(),
            lastError: `no_progress_watchdog：连续 ${noProgressChunks} 个回合分片（每片 ${budget.turnChunkPerLesson} 回合）无净进展，疑似教学卡死。可检查该课教学设计或手动单步推进`
          })
          logger.warn('[autopilot] 无进展看门狗触发，停止（标记 incomplete，非基础设施失败）', {
            sessionId,
            noProgressChunks,
            signature
          })
          return
        }
        logger.info('[autopilot] 分片边界：本片未收敛，继续下一片', {
          sessionId,
          noProgressChunks,
          chunkTurns: budget.turnChunkPerLesson
        })
        await this.pause()
        continue
      }

      // 单课失败：可恢复（provider 瞬时）→ restart-learning 续跑，有上限
      if (!learnResult.success) {
        const errMsg = String(learnResult.error || '').toLowerCase()
        // 成本护栏（retry/budget）是终止信号：restart 只会再次耗尽，不可恢复续跑。
        // 若本课已完成（taskCompleted）只是下一课启动失败：进度保留，直接终态化 failed，
        // 文案明确「调高预算后可续传」，避免误报为「学习失败」或空转恢复次数。
        if (learnResult.taskCompleted || errMsg.includes('budget_exhausted')) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: learnResult.error || '自动学习失败'
          })
          return
        }
        const recoverable = isRecoverableLearnError(errMsg)
        if (!recoverable) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: learnResult.error || '自动学习失败'
          })
          return
        }
        if (lessonRecoveries >= AUTOPILOT_LESSON_RECOVERY_LIMIT) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: `单课恢复上限（${AUTOPILOT_LESSON_RECOVERY_LIMIT} 次）已达：${learnResult.error || '未知'}`
          })
          return
        }
        lessonRecoveries += 1
        logger.warn('[autopilot] 单课失败，restart-learning 续跑', {
          sessionId,
          lessonRecoveries,
          error: learnResult.error
        })
        await this.writeState(sessionId, { lessonRecoveries })
        try {
          await simulationCoordinator.runLeasedExclusive(sessionId, () =>
            simulationCoordinator.restartLearningPhase(sessionId)
          )
        } catch (error: unknown) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: `重启 Learn 失败：${asErrorLike(error).message || '未知'}`
          })
          return
        }
        await this.pause()
        continue
      }

      await this.pause()
    }
  }

  // ---------------------------------------------------------------------------
  // blackbox 循环：逐 autoStep 推进（commandId 单调递增，可恢复失败同 key 续跑）
  // ---------------------------------------------------------------------------

  /** 黑盒推进一步（含可恢复失败同 key 续跑）；返回该步观察的 stage，失败时返回 null */
  /** step 超时对账用的控制面指纹：任一变化即「平台副作用已生效」 */
  private async readBlackboxControlSnapshot(sessionId: string) { return readBlackboxControlSnapshotImpl.call(this, sessionId); }
  private async blackboxAdvance(sessionId: string, stepIndex: number): Promise<{ stage?: string } | null> { return blackboxAdvanceImpl.call(this, sessionId, stepIndex); }
  private async readBlackboxObservation(sessionId: string) { return readBlackboxObservationImpl.call(this, sessionId); }
  private async refreshBlackboxObservation(sessionId: string): Promise<void> { return refreshBlackboxObservationImpl.call(this, sessionId); }
  private async settleBlackboxTerminal(sessionId: string, runId: string, completedStage?: string | null) { return settleBlackboxTerminalImpl.call(this, sessionId, runId, completedStage); }
  private async executeBlackboxLoop(sessionId: string, runId: string): Promise<void> { return executeBlackboxLoopImpl.call(this, sessionId, runId); }
  private async markStageReached(sessionId: string, stage: string) { return markStageReachedImpl.call(this, sessionId, stage); }
  private async executeAssistedStageLoop(sessionId: string, runId: string): Promise<void> { return executeAssistedStageLoopImpl.call(this, sessionId, runId); }
  private async executeBlackboxStageLoop(sessionId: string, runId: string): Promise<void> { return executeBlackboxStageLoopImpl.call(this, sessionId, runId); }
  private async countStep(sessionId: string) {
    // 事务内读最新 state 再 +1：不得带旧 base 回写，否则会覆盖并发写入的 stopRequested
    // 等字段（A3-P2-05），也可能丢失并发步骤计数。
    await withTransaction(async (tx) => {
      const session = await tx.virtual_sessions.findUnique({
        where: { id: sessionId },
        select: { stageResults: true }
      })
      if (!session) return
      const stageResults = parseStageResults(session.stageResults)
      const state = (stageResults.autopilot as AutopilotState | undefined) || { status: 'idle' }
      stageResults.autopilot = {
        ...state,
        steps: (state.steps || 0) + 1,
        heartbeatAt: new Date().toISOString()
      }
      await tx.virtual_sessions.update({
        where: { id: sessionId },
        data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() }
      })
    }, { label: 'virtual-lab.autopilot.countStep' })
  }

  /** 到达最终目标的落点日志（供驾驶舱/审计可见） */
  private async notifyGoalReached(sessionId: string, mode: AutopilotMode) {
    logger.info('[autopilot] 目标达成（最终目标 = Path 全部完成）', { sessionId, mode })
  }
}

export const autopilotService = new AutopilotService()
