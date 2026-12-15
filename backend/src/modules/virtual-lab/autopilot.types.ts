/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from '../../config/database'
import { logger } from '../../utils/logger'
import { withTransaction } from '../../utils/with-transaction'
import { runWithContext } from '../../gateway/api-gateway/context'
import { asErrorLike } from './vlab-types'
import simulationCoordinator from '../../coordinators/simulation.coordinator'
import blackboxVirtualLearnerRunner from './blackbox-runner'
import { safeJsonParse } from '../../utils/safe-json'
import { resolveSessionBudget, computeLearnProgressSignature } from './session-budget'
import { getRuntimeVirtualLabSettings, DEFAULT_AUTOPILOT_CONCURRENCY_LIMIT } from '../../services/virtual-lab/virtual-lab-settings.service'
import { resolveSessionSimulatedNow } from '../../services/virtual-lab/simulation-clock-resolver'
import { runWithSimulatedClock } from '../../services/virtual-lab/simulation-clock-context'
import type { VirtualSessionWithProfile } from './vlab-types'

export const AUTOPILOT_GOAL_MAX_ROUNDS = 20
/** Goal 阶段反复不收敛的自动重试上限 */
export const AUTOPILOT_GOAL_RETRIES = 3
/** 每课可恢复失败的自动恢复上限（restart-learning 续跑） */
export const AUTOPILOT_LESSON_RECOVERY_LIMIT = 3
/** 黑盒 step 可恢复失败的同 key 重试上限 */
export const AUTOPILOT_BLACKBOX_STEP_RETRIES = 3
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
export const AUTOPILOT_PATH_WAIT_LIMIT_MS = (() => {
  const configured = Number(process.env.AUTOPILOT_PATH_WAIT_LIMIT_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : 45 * 60 * 1000
})()
/** 等待态主动刷新观察的最小间隔（太密会产生大量 observe 命令与轨迹快照；15s 足够及时） */
export const AUTOPILOT_OBSERVE_REFRESH_INTERVAL_MS = 15 * 1000
/** 迭代间最小间隔（防止热循环打满数据库） */
export const AUTOPILOT_LOOP_PAUSE_MS = 1500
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
export const AUTOPILOT_CONCURRENCY_LIMIT_FALLBACK = DEFAULT_AUTOPILOT_CONCURRENCY_LIMIT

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

export const TERMINAL_STATUSES = new Set(['completed', 'failed', 'abandoned'])

/** 周期对账间隔：把「进程重启/异常退出」留下的状态错位在 1 个周期内收敛 */
export const AUTOPILOT_RECONCILE_INTERVAL_MS = 5 * 60 * 1000

/**
 * 非终态会话「持有循环已死」的新鲜度阈值（全量测试报告 #58）：running/queued 的心跳落后
 * 超过该阈值才允许跨进程收敛/就地收口。阈值取 10 分钟——远大于单回合最长静默（含模型重试
 * 的长教学回合、路径生成的等待观察期，期间循环按 15s~分钟级心跳写状态），确保不会把另一
 * 进程正在跑的循环掀翻（翻转会让随后 stop 返回 accepted:false 而循环继续推进）。
 */
export const AUTOPILOT_STALE_RUN_FRESHNESS_MS = 10 * 60 * 1000

/** 非终态会话的 autopilot 状态是否已陈旧到可判定「持有循环已死」（心跳缺失按陈旧处理）。 */
export function isStaleAutopilotRun(heartbeatAt: string | Date | null | undefined, now = Date.now()): boolean {
  const ts = heartbeatAt ? new Date(heartbeatAt).getTime() : NaN
  if (!Number.isFinite(ts)) return true
  return now - ts > AUTOPILOT_STALE_RUN_FRESHNESS_MS
}

/** 会话终态 → 自动驾驶应收敛到的终态（避免「终态会话仍显示运行中」） */
export function autopilotStatusForTerminalSession(sessionStatus: string): AutopilotState['status'] {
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
export function parseStageResults(value: string | null | undefined): StageResults {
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

