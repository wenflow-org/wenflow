/**
 * Autopilot 全自动模式：一次启动，以「整个 Goal 的 Path 全部完成」为唯一终点。
 *
 * 与「一键全流程」(run-full) 的区别：
 *  - 脱离 HTTP 请求上下文执行（runWithContext 无 abortSignal），浏览器切走/超时不会取消 LLM；
 *  - 内部循环持续推进，不再依赖前端反复点击；
 *  - Goal 未收敛、Path 生成中、单课超预算等可恢复情形自动重试/续跑；
 *  - 显式 stopRequested 停止（可随时手动接管）。
 *
 * 状态持久化在 stageResults.autopilot（前端驾驶舱直接读取展示）。
 */
import prisma from '../config/database'
import { logger } from '../utils/logger'
import { withTransaction } from '../utils/with-transaction'
import { runWithContext } from '../gateway/api-gateway/context'
import { asErrorLike } from './vlab-types'
import simulationCoordinator from '../coordinators/simulation.coordinator'
import blackboxVirtualLearnerRunner from './blackbox-runner'
import { safeJsonParse } from '../utils/safe-json'
import { resolveSessionBudget, computeLearnProgressSignature } from './session-budget'
import { getRuntimeVirtualLabSettings, DEFAULT_AUTOPILOT_CONCURRENCY_LIMIT } from '../services/virtual-lab-settings.service'
import { resolveSessionSimulatedNow } from '../services/virtual-lab/simulation-clock-resolver'
import { runWithSimulatedClock } from '../services/virtual-lab/simulation-clock-context'
import type { VirtualSessionWithProfile } from './vlab-types'

const AUTOPILOT_GOAL_MAX_ROUNDS = 20
/** Goal 阶段反复不收敛的自动重试上限 */
const AUTOPILOT_GOAL_RETRIES = 3
/** 每课可恢复失败的自动恢复上限（restart-learning 续跑） */
const AUTOPILOT_LESSON_RECOVERY_LIMIT = 3
/** 黑盒 step 可恢复失败的同 key 重试上限 */
const AUTOPILOT_BLACKBOX_STEP_RETRIES = 3
/**
 * Path 生成等待上限（2026-11-13 黑盒 mini-batch 实证）。
 *
 * 旧值 10 分钟是「观察无变化」口径，但 Path 生成期间平台观察本来就不变：
 * core → 逐阶段 design（并发度 1，单阶段 70-170s）→ KC 映射 → 落库，
 * 实测 4 阶段约 20-25 分钟。黑盒 autopilot 因此在 10 分钟处误判「无进展」自杀，
 * 会话停在 path，既学不到课也出不了裁判报告。
 *
 * 这里把 Path 等待与普通观察等待拆开：默认 45 分钟（可用环境变量覆盖），
 * 仍保留「主动刷新观察」，真死等最终会收口。assisted 链路有自己的 waitForPathReady，
 * 不受此常量影响。
 */
const AUTOPILOT_PATH_WAIT_LIMIT_MS = (() => {
  const configured = Number(process.env.AUTOPILOT_PATH_WAIT_LIMIT_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : 45 * 60 * 1000
})()
/** 等待态主动刷新观察的最小间隔（太密会产生大量 observe 命令与轨迹快照；15s 足够及时） */
const AUTOPILOT_OBSERVE_REFRESH_INTERVAL_MS = 15 * 1000
/** 迭代间最小间隔（防止热循环打满数据库） */
const AUTOPILOT_LOOP_PAUSE_MS = 1500
/**
 * 自动驾驶全局并发上限。既可由运营在「模型与接入 → 虚拟学习者」页签配置（存 platform_settings.virtualLab），
 * 未配置时回落 env AUTOPILOT_CONCURRENCY_LIMIT（默认 10）。
 * 同时进行的自动驾驶会话数（内存 runningSessions）超过该值即排队（FIFO），防止大量会话并发打爆 LLM 上游。
 * 前端通过列表接口 autopilotConcurrency 展示配额条。
 *
 * 实例内缓存当前生效值：getConcurrencyStats 是同步只读展示，用缓存；
 * 闸门在 start/drainQueue 前 await refreshConcurrencyLimit() 拉最新设置（30s 缓存），
 * 设置保存后路由再调 setConcurrencyLimit() 立即回填，保证「改完即时生效」。
 */
const AUTOPILOT_CONCURRENCY_LIMIT_FALLBACK = DEFAULT_AUTOPILOT_CONCURRENCY_LIMIT

export type AutopilotMode = 'assisted' | 'blackbox'

/** 自动运行目标：stage=推进完当前阶段即停；final=直达最终目标（Path 全部完成） */
export type AutopilotTarget = 'stage' | 'final'

export type AutopilotState = {
  status: 'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'incomplete' | 'stopped'
  mode?: AutopilotMode
  /** 本次运行目标：stage（阶段级） / final（全局级） */
  target?: AutopilotTarget
  /** 每课回合上限（自动推进单课预算；前端驾驶舱「回合上限」透传，默认 50） */
  maxTurns?: number
  /** 排队位次（仅 status='queued' 时有意义，1 为队首） */
  queuePosition?: number | null
  /** 无进展看门狗：连续无净进展的分片数（达 noProgressChunkLimit 判定卡死） */
  noProgressChunks?: number
  /** 上次学习进度指纹（用于分片间比较是否产生净进展） */
  lastProgressSignature?: string | null
  /** 阶段级目标达成时记录已达成的阶段（goal / path / teaching） */
  completedStage?: string | null
  startedAt?: string
  completedAt?: string
  steps?: number
  lastStage?: string | null
  lastError?: string | null
  stopRequested?: boolean
  lessonRecoveries?: number
  waitingSince?: string | null
  /**
   * 自动驾驶自己的心跳（全量测试报告 #58）：每次 writeState 落一次。跨进程对账/stop 判定
   * 「持有循环是否还活着」只看它——行 updatedAt 会被无关写者（手动 teaching-step、状态机）
   * 推动，不能作为存活证据。
   */
  heartbeatAt?: string
}

export class AutopilotConflictError extends Error {
  readonly code = 'AUTOPILOT_ALREADY_RUNNING'
  readonly statusCode = 409

  constructor(sessionId: string) {
    super(`该虚拟会话已有全自动运行在进行中：${sessionId}`)
    this.name = 'AutopilotConflictError'
  }
}

export class AutopilotTerminalError extends Error {
  readonly code = 'AUTOPILOT_TERMINAL'
  readonly statusCode = 409

  constructor() {
    super('会话已处于终态，无需启动全自动')
    this.name = 'AutopilotTerminalError'
  }
}

/** 自动驾驶并发上限已满：拒绝新启动（前端展示「并发已满，请先暂停/等待」） */
export class AutopilotQueueFullError extends Error {
  readonly code = 'AUTOPILOT_QUEUE_FULL'
  readonly statusCode = 409

  constructor(used: number, limit: number) {
    super(`自动驾驶并发已达上限（${used}/${limit}），请先暂停部分会话或稍后重试`)
    this.name = 'AutopilotQueueFullError'
  }
}

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'abandoned'])

/** 周期对账间隔：把「进程重启/异常退出」留下的状态错位在 1 个周期内收敛 */
const AUTOPILOT_RECONCILE_INTERVAL_MS = 5 * 60 * 1000

/**
 * 非终态会话「持有循环已死」的新鲜度阈值（全量测试报告 #58）：running/queued 的心跳落后
 * 超过该阈值才允许跨进程收敛/就地收口。阈值取 10 分钟——远大于单回合最长静默（含模型重试
 * 的长教学回合、路径生成的等待观察期，期间循环按 15s~分钟级心跳写状态），确保不会把另一
 * 进程正在跑的循环掀翻（翻转会让随后 stop 返回 accepted:false 而循环继续推进）。
 */
const AUTOPILOT_STALE_RUN_FRESHNESS_MS = 10 * 60 * 1000

/** 非终态会话的 autopilot 状态是否已陈旧到可判定「持有循环已死」（心跳缺失按陈旧处理）。 */
function isStaleAutopilotRun(heartbeatAt: string | Date | null | undefined, now = Date.now()): boolean {
  const ts = heartbeatAt ? new Date(heartbeatAt).getTime() : NaN
  if (!Number.isFinite(ts)) return true
  return now - ts > AUTOPILOT_STALE_RUN_FRESHNESS_MS
}

/** 会话终态 → 自动驾驶应收敛到的终态（避免「终态会话仍显示运行中」） */
function autopilotStatusForTerminalSession(sessionStatus: string): AutopilotState['status'] {
  if (sessionStatus === 'completed') return 'completed'
  if (sessionStatus === 'failed') return 'failed'
  // abandoned（含僵尸回收）：既非用户暂停也非完成，用 incomplete 表达「未跑完」
  return 'incomplete'
}

/**
 * 单课失败是否属于「上游/模型瞬时问题」，可 restart-learning 续跑。
 *
 * 口径与 blackbox runner 的瞬态判定对齐（2026-12-01 虚拟学习者实证）：assisted 侧此前漏了
 * `missing reply / missing learnerstate`——模拟学习者这一轮没吐出 reply 字段就把整场会话判
 * `failed`，而同一类失败在黑盒路径是可恢复续跑的。
 */
export function isRecoverableLearnError(message: string): boolean {
  return /provider|timeout|timed out|fetch failed|network|rate.?limit|503|502|budget|invalid json|does not contain valid json|retry|learn_classroom_unbound|missing reply|missing learnerstate/i.test(
    String(message || '')
  )
}

/** stageResults JSON 解析（带类型参数的 safeJsonParse，fallback 缺省空对象） */
function parseStageResults(value: string | null | undefined): StageResults {
  return safeJsonParse<StageResults>(value, {})
}

export type StageResults = {
  autopilot?: Partial<AutopilotState>
  experiment?: { mode?: string }
  story?: unknown
  simulationConfig?: { frictionBudget?: string }
  blackbox?: {
    control?: Record<string, unknown>
    publicTrace?: Array<{ observation?: { stage?: string; availableActions?: string[] } }>
  }
  teaching?: Record<string, unknown>
  [key: string]: unknown
}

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
    return { status: 'idle', ...state }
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
   * 现改为与同族一致的**事务内读改写**（范式见 `routes/admin/virtual-learners.assisted-shared.ts`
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
  ): Promise<{ runId: string; mode: AutopilotMode; target: AutopilotTarget; queued?: boolean; position?: number }> {
    const target = options.target === 'stage' ? 'stage' : 'final'
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      include: { virtual_learner_profiles: true }
    })
    if (!session) throw new Error('模拟会话不存在')
    if (TERMINAL_STATUSES.has(session.status)) throw new AutopilotTerminalError()

    const mode = this.resolveMode(session)
    const current = AutopilotService.readState(session)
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
    const current = AutopilotService.readState(session)

    // 每课回合上限：驾驶舱「回合上限」透传（1-100）；未传时沿用上次状态或默认 50
    const lessonTurnCap = Number.isInteger(options.maxTurns)
      ? Math.min(100, Math.max(1, options.maxTurns as number))
      : (typeof current.maxTurns === 'number' ? current.maxTurns : 50)

    const runId = `autopilot_${sessionId.slice(0, 8)}_${Date.now()}`
    this.runningSessions.add(sessionId)
    await this.writeState(sessionId, {
      status: 'running',
      mode,
      target,
      maxTurns: lessonTurnCap,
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
   */
  async reconcileStaleRuns(): Promise<number> {
    const sessions = await prisma.virtual_sessions.findMany({
      select: { id: true, status: true, stageResults: true }
    })
    let reconciled = 0
    const now = Date.now()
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
      if (!terminal && !isStaleAutopilotRun(ap.heartbeatAt, now)) continue
      stageResults.autopilot = {
        ...ap,
        status: terminal ? autopilotStatusForTerminalSession(sessionStatus) : 'idle',
        stopRequested: false,
        queuePosition: null,
        completedAt: terminal ? (ap.completedAt || new Date().toISOString()) : ap.completedAt,
        lastError: terminal
          ? `会话已 ${sessionStatus}，自动驾驶不可能仍在运行（对账收敛）`
          : '进程重启，自动驾驶已中断（可重新启动）'
      }
      await prisma.virtual_sessions.update({
        where: { id: s.id },
        data: { stageResults: JSON.stringify(stageResults) }
      })
      reconciled += 1
    }
    if (reconciled > 0) {
      logger.info('[autopilot] 对账：收敛僵尸自动驾驶状态', { reconciled })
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
      const profileData = safeJsonParse<Record<string, any>>(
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
  private async readBlackboxControlSnapshot(sessionId: string) {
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

  private async blackboxAdvance(sessionId: string, stepIndex: number): Promise<{ stage?: string } | null> {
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
    const controlBefore = await this.readBlackboxControlSnapshot(sessionId)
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
          await this.refreshBlackboxObservation(sessionId)
          const controlAfter = await this.readBlackboxControlSnapshot(sessionId)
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
        await this.pause()
      }
    }
    if (!result) return null
    await this.countStep(sessionId)
    if (result.stage === 'completed' || result.stage === 'error') {
      logger.info('[autopilot] 黑盒步进到达终态观察', { sessionId, stage: result.stage })
    }
    return result
  }

  /** 读取黑盒会话当前观察（stage / availableActions / control.taskId） */
  private async readBlackboxObservation(sessionId: string) {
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
  private async refreshBlackboxObservation(sessionId: string): Promise<void> {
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
  private async settleBlackboxTerminal(sessionId: string, runId: string, completedStage?: string | null) {
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) return
    const stageResults = parseStageResults(session.stageResults)
    const control = (stageResults.blackbox?.control || {}) as Record<string, unknown>
    const completed = session.status === 'completed' || control.runCompleted === true
    if (completed && control.terminalCode !== 'GOAL_ENDED_WITHOUT_PATH') {
      await this.notifyGoalReached(sessionId, 'blackbox')
    }
    await this.writeState(sessionId, {
      status: completed ? 'completed' : 'failed',
      completedStage: completed ? completedStage ?? null : null,
      completedAt: new Date().toISOString(),
      lastStage: session.currentStage,
      lastError: completed ? null : `黑盒实验进入终态：${session.status}`
    })
    logger.info('[autopilot] 黑盒自动运行结束', { sessionId, runId, status: session.status })
  }

  private async executeBlackboxLoop(sessionId: string, runId: string): Promise<void> {
    let stepIndex = 0
    let waitingSince: number | null = null
    /** 上次主动刷新观察的时刻（节流，避免等待期高频 observe） */
    let lastObserveRefreshAt = 0

    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (await this.isStopRequested(sessionId)) {
        await this.markStopped(sessionId, 'stopRequested / 已暂停 / 手动停止')
        return
      }
      const obs = await this.readBlackboxObservation(sessionId)
      if (!obs) return

      if (TERMINAL_STATUSES.has(obs.status)) {
        await this.settleBlackboxTerminal(sessionId, runId)
        return
      }

      const stage = obs.stage
      await this.writeState(sessionId, { lastStage: stage, waitingSince: null })

      // Path 生成等待态：自动等待（替代人工反复点击空转）
      const isWaiting = stage === 'path' && !obs.availableActions.includes('start_learning')
      if (isWaiting) {
        waitingSince = waitingSince ?? Date.now()
        if (Date.now() - waitingSince > AUTOPILOT_PATH_WAIT_LIMIT_MS) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: `Path 生成等待超时（${Math.round(AUTOPILOT_PATH_WAIT_LIMIT_MS / 60000)} 分钟无进展）`
          })
          return
        }
        // 主动刷新观察：快照不刷新 → start_learning 永不出现（否则死等到超时）
        if (Date.now() - lastObserveRefreshAt >= AUTOPILOT_OBSERVE_REFRESH_INTERVAL_MS) {
          lastObserveRefreshAt = Date.now()
          await this.refreshBlackboxObservation(sessionId)
        }
        await this.pause()
        continue
      }
      waitingSince = null
      lastObserveRefreshAt = 0

      stepIndex += 1
      const result = await this.blackboxAdvance(sessionId, stepIndex)
      if (!result) {
        await this.writeState(sessionId, {
          status: 'failed',
          completedAt: new Date().toISOString(),
          lastError: `黑盒 step 连续失败（${AUTOPILOT_BLACKBOX_STEP_RETRIES} 次）`
        })
        return
      }
      await this.pause()
    }
  }

  // ---------------------------------------------------------------------------
  // 阶段级（target='stage'）：推进完当前阶段即停，不越过阶段边界
  // ---------------------------------------------------------------------------

  /** 阶段级目标达成：写 completed + completedStage */
  private async markStageReached(sessionId: string, stage: string) {
    await this.writeState(sessionId, {
      status: 'completed',
      completedStage: stage,
      completedAt: new Date().toISOString(),
      lastError: null
    })
    logger.info('[autopilot] 阶段级目标达成', { sessionId, stage })
  }

  private async executeAssistedStageLoop(sessionId: string, runId: string): Promise<void> {
    let goalRetries = 0
    let lessonRecoveries = 0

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
          completedStage: completed ? 'teaching' : null,
          completedAt: new Date().toISOString(),
          lastStage: session.currentStage,
          lastError: completed ? null : `会话进入终态：${session.status}`
        })
        logger.info('[autopilot] 阶段级结束（终态）', { sessionId, runId, status: session.status })
        return
      }

      const stage = session.currentStage
      await this.writeState(sessionId, { lastStage: stage })

      // ---- Goal：逐单步推进到收敛（轮间可停止）即停 ----
      if (stage === 'goal') {
        const result = await this.advanceGoalRoundByRound(sessionId, session.userId)
        if (result.stopped) return
        if (result.converged) {
          await this.markStageReached(sessionId, 'goal')
          return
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
        await this.pause()
        continue
      }

      // ---- Path：等待生成就绪即停（不自动进入 Learn） ----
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
        await this.markStageReached(sessionId, 'path')
        return
      }

      // ---- Teaching：完成本课即停（executeAutoLearning 以课界为终点；回合上限跟随状态 maxTurns） ----
      const learnResult = await simulationCoordinator.runLeasedExclusive(sessionId, () =>
        simulationCoordinator.executeAutoLearning(sessionId, { maxMilestones: 20, maxTurns: AutopilotService.readState(session).maxTurns ?? 50 })
      )
      const after = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
      if (after) {
        if (after.status === 'completed') {
          await this.notifyGoalReached(sessionId, 'assisted')
          await this.writeState(sessionId, {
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
          await this.writeState(sessionId, {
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
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: learnResult.error || `自动学习失败（恢复上限 ${lessonRecoveries}/${AUTOPILOT_LESSON_RECOVERY_LIMIT}）`
          })
          return
        }
        lessonRecoveries += 1
        logger.warn('[autopilot] 阶段级单课失败，restart-learning 续跑', { sessionId, lessonRecoveries, error: learnResult.error })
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

      // 一课完成（或已收束）→ 阶段级目标达成
      await this.markStageReached(sessionId, 'teaching')
      return
    }
  }

  private async executeBlackboxStageLoop(sessionId: string, runId: string): Promise<void> {
    let stepIndex = 0
    let waitingSince: number | null = null
    /** 上次主动刷新观察的时刻（节流，避免等待期高频 observe） */
    let lastObserveRefreshAt = 0
    let baselineTaskId: string | null = null

    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (await this.isStopRequested(sessionId)) {
        await this.markStopped(sessionId, 'stopRequested / 已暂停 / 手动停止')
        return
      }
      const obs = await this.readBlackboxObservation(sessionId)
      if (!obs) return

      if (TERMINAL_STATUSES.has(obs.status)) {
        await this.settleBlackboxTerminal(sessionId, runId, 'teaching')
        return
      }
      if (obs.runCompleted) {
        await this.settleBlackboxTerminal(sessionId, runId, 'teaching')
        return
      }

      const base = baselineTaskId ?? obs.taskId
      const stage = obs.stage
      await this.writeState(sessionId, { lastStage: stage, waitingSince: null })

      // ---- Teaching 阶段级：本课完成（taskId 推进）即停 ----
      if (stage === 'teaching') {
        baselineTaskId = base
        stepIndex += 1
        const result = await this.blackboxAdvance(sessionId, stepIndex)
        if (!result) {
          await this.writeState(sessionId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            lastError: `黑盒 step 连续失败（${AUTOPILOT_BLACKBOX_STEP_RETRIES} 次）`
          })
          return
        }
        const after = await this.readBlackboxObservation(sessionId)
        if (!after) return
        if (after.runCompleted || TERMINAL_STATUSES.has(after.status)) {
          await this.settleBlackboxTerminal(sessionId, runId, 'teaching')
          return
        }
        if (after.taskId !== null && after.taskId !== baselineTaskId) {
          await this.markStageReached(sessionId, 'teaching')
          return
        }
        await this.pause()
        continue
      }

      // ---- Path：等生成就绪或推进到可学习即停 ----
      if (stage === 'path') {
        const isWaiting = !obs.availableActions.includes('start_learning')
        if (isWaiting) {
          waitingSince = waitingSince ?? Date.now()
          if (Date.now() - waitingSince > AUTOPILOT_PATH_WAIT_LIMIT_MS) {
            await this.writeState(sessionId, {
              status: 'failed',
              completedAt: new Date().toISOString(),
              lastError: `Path 生成等待超时（${Math.round(AUTOPILOT_PATH_WAIT_LIMIT_MS / 60000)} 分钟无进展）`
            })
            return
          }
          // 主动刷新观察：快照不刷新 → start_learning 永不出现（否则死等到超时）
          if (Date.now() - lastObserveRefreshAt >= AUTOPILOT_OBSERVE_REFRESH_INTERVAL_MS) {
            lastObserveRefreshAt = Date.now()
            await this.refreshBlackboxObservation(sessionId)
          }
          await this.pause()
          continue
        }
        await this.markStageReached(sessionId, 'path')
        return
      }

      // ---- Goal 或其他阶段：推进到阶段边界变化即停 ----
      stepIndex += 1
      const result = await this.blackboxAdvance(sessionId, stepIndex)
      if (!result) {
        await this.writeState(sessionId, {
          status: 'failed',
          completedAt: new Date().toISOString(),
          lastError: `黑盒 step 连续失败（${AUTOPILOT_BLACKBOX_STEP_RETRIES} 次）`
        })
        return
      }
      const after = await this.readBlackboxObservation(sessionId)
      if (!after) return
      if (after.runCompleted || TERMINAL_STATUSES.has(after.status)) {
        await this.settleBlackboxTerminal(sessionId, runId, stage === 'goal' ? 'goal' : null)
        return
      }
      if (after.stage !== stage) {
        // goal → path 即阶段级达成
        await this.markStageReached(sessionId, stage)
        return
      }
      await this.pause()
    }
  }

  private async countStep(sessionId: string) {
    const session = await prisma.virtual_sessions.findUnique({ where: { id: sessionId } })
    if (!session) return
    const state = AutopilotService.readState(session)
    await this.writeState(sessionId, { steps: (state.steps || 0) + 1 }, state)
  }

  /** 到达最终目标的落点日志（供驾驶舱/审计可见） */
  private async notifyGoalReached(sessionId: string, mode: AutopilotMode) {
    logger.info('[autopilot] 目标达成（最终目标 = Path 全部完成）', { sessionId, mode })
  }
}

export const autopilotService = new AutopilotService()