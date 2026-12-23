import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { randomUUID } from 'crypto';
import type { LearnerAction, LearnerObservation, PlatformInteractionResult } from './contracts';

export type PlatformUserCredential =
  | { kind: 'projection'; token: string }
  | { kind: 'bearer'; token: string }

export interface PlatformHttpTransport {
  request<T = unknown>(config: {
    method: 'GET' | 'POST' | 'PATCH'
    url: string
    data?: unknown
    headers: Record<string, string>
  }): Promise<{ data: T; headers?: Record<string, unknown> }>
}

/**
 * 路径生成状态（GET /learning/paths/:id/generation-status 的轻量投影）。
 * 真人页面在「生成中 / 失败可重试」时显示不同按钮；VL 要按同一口径决定等还是重试。
 */
export type PathGenerationStatus = {
  lifecycle: string | null
  phase: string | null
  status: string | null
  canStartLearning: boolean
  retryAllowed: boolean
  retryType: 'core' | 'stage_design' | string | null
}

/** 学习台里的一节课（全流程 VL 选下一节用；字段与 GET /learning/paths 同源） */
export type FlowTaskRef = {
  id: string
  title: string
  status: string
  pathId: string
  pathTitle: string
  milestoneTitle: string | null
  estimatedMinutes?: number
}

/** 学习台里的一条路径（只保留选课/判断可学所需字段） */
export type FlowPathRef = {
  id: string
  title: string
  status: string
  phase: string | null
  canStartLearning: boolean
  completed: boolean
  failed: boolean
  generating: boolean
  totalTasks: number
  completedTasks: number
  tasks: FlowTaskRef[]
}

/**
 * 「回学习台」快照（2026-11-30 全流程 VL）。
 *
 * 真实用户每学完一节课都会回到学习台：看今日进度、周节奏、学习状态、
 * 到期复习与下一节入口，再决定继续还是离开。黑盒 VL 现在也走同一组接口，
 * 并把结果压缩成这个结构写进轨迹（不落整页原始载荷，避免 stageResults 膨胀）。
 */
export type FlowHomeSnapshot = {
  capturedAt: string
  primaryPathId: string | null
  nextTask: FlowTaskRef | null
  stats: {
    totalMinutes: number | null
    activeLearningDays: number | null
    completedTasks: number | null
    totalTasks: number | null
    completedPaths: number | null
    inProgressTasks: number | null
  } | null
  paths: FlowPathRef[]
  recentSessions: Array<{
    id: string
    taskId: string | null
    taskTitle: string | null
    status: string
    durationMinutes: number | null
    startTime: string | null
  }>
  learningState: {
    lss: number | null
    ktl: number | null
    lf: number | null
    lsb: number | null
    verdict: string | null
  } | null
  review: {
    plannedItems: number
    backlogCount: number | null
    dueCount: number | null
    retentionDueCount: number | null
  } | null
  achievements: {
    total: number
    unlocked: number
  } | null
  guidance: {
    pathId: string | null
    primaryAction: string | null
    taskTitle: string | null
  } | null
  errors: Array<{ endpoint: string; message: string }>
}

/** finalize(complete_task) 被课堂契约/检查点门禁拒绝：这是真实用户会遇到的流程分支 */
export const FINALIZATION_GATE_CODES = new Set([
  'FINALIZATION_PENDING_CHECKPOINT',
  'FINALIZATION_OPEN_QUESTION',
  'FINALIZATION_LAST_CHECKPOINT_FAILED',
  'LESSON_CONTRACT_NOT_MET',
])

/**
 * 平台 5xx 错误里**唯一不被掩码的瞬态信号是 error.code**——路由侧
 * resolveTeachingError 对 status>=500 会把 message 换成泛化兜底文案（如「处理消息失败」），
 * 内部原因（teaching-turn 供应商超时）只留在 code 里。2026-11-13 u04 实证：ATTEMPT_TIMEOUT
 * 一路降级成裸「处理消息失败」，isTransientLlMFailure 认不出，整场实验被误终局化。
 * 这里按 code/状态把 retryable 标志挂回错误对象，黑盒分类器据此走可恢复路径。
 */
export const TRANSIENT_TRANSPORT_CODES = new Set([
  'ATTEMPT_TIMEOUT', 'NETWORK_TIMEOUT', 'RETRY_BUDGET_EXHAUSTED', 'RATE_LIMITED',
  'UPSTREAM_EMPTY', 'PARSE_FAILED', 'TRUNCATED_EMPTY_OUTPUT', 'PROVIDER_ERROR',
  // 修复批 11-①（u04 批 J critical）：中转网关 410 是渠道池路由抖动非永久消失，同幂等键重试安全
  'UPSTREAM_410',
])

export class PlatformAdapterError extends Error {
  /** 平台侧瞬态失败（5xx 或已知瞬态 code）：同幂等键重试安全（平台副作用未发生） */
  readonly retryable: boolean
  constructor(
    message: string,
    readonly status?: number,
    readonly payload?: unknown
  ) {
    super(message)
    this.name = 'PlatformAdapterError'
    const code = typeof (payload as { error?: { code?: unknown } })?.error?.code === 'string'
      ? (payload as { error?: { code?: string } }).error!.code!
      : ''
    this.retryable = Number(status) >= 500 || TRANSIENT_TRANSPORT_CODES.has(code)
  }
}

export function createAxiosTransport(baseURL: string, timeoutMs: number): PlatformHttpTransport {
  const client: AxiosInstance = axios.create({ baseURL: baseURL.replace(/\/$/, ''), timeout: timeoutMs })
  return {
    async request<T>(config: { method: 'GET' | 'POST' | 'PATCH'; url: string; data?: unknown; headers: Record<string, string> }) {
      try {
        const response = await client.request<T>(config as AxiosRequestConfig)
        return { data: response.data, headers: response.headers as unknown as Record<string, unknown> | undefined }
      } catch (error: unknown) {
        const errorLike = error as {
          response?: { status?: number; data?: unknown };
          message?: string;
        } | null | undefined;
        const payload = errorLike?.response?.data;
        const nested = payload !== null && typeof payload === 'object'
          ? (payload as { error?: unknown }).error
          : undefined;
        const nestedMessage = nested !== null && typeof nested === 'object'
          ? (nested as { message?: unknown }).message
          : undefined;
        const message = typeof nested === 'string'
          ? nested
          : nestedMessage
            ? String(nestedMessage)
            : errorLike?.message || '平台请求失败';
        throw new PlatformAdapterError(message, errorLike?.response?.status, payload)
      }
    }
  }
}

export function traceIdFrom(headers?: Record<string, unknown>) {
  const value = headers?.['x-trace-id'] || headers?.['X-Trace-Id']
  return typeof value === 'string' ? value : undefined
}

export function unwrap<T = unknown>(response: unknown): T {
  const outer = (response as { data?: { data?: T } | T } | null | undefined)?.data
  const inner = (outer as unknown as { data?: T } | null | undefined)?.data
  return (inner ?? outer) as T
}

export function requireTeachingRevision(value: unknown, operation: string): number {
  if (!Number.isInteger(value) || Number(value) < 0) {
    throw new PlatformAdapterError(`平台 ${operation} 响应缺少有效的课堂 revision`)
  }
  return Number(value)
}

