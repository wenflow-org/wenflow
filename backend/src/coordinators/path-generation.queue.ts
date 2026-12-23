import { enqueueBackgroundJob } from '../services/jobs/background-job.service';
import type { BackgroundJobTraceContext } from '../services/jobs/background-job.context';
import type { GoalPathRequest, PathGenerationInput } from './path.coordinator.types';

/**
 * 路径主结构/阶段生成的后台任务契约（Phase 2.4）。
 *
 * 迁移前 `runGoalAsync` / `runRebuildFromGoalAsync` / `runAsync` 走进程内
 * `runBackgroundTask`，失败兜底靠调用方传入的 `onError` 闭包（不可序列化），
 * 进程重启即丢、也无法入 durable 队列。这里把兜底动作收敛成**可序列化的
 * failureAction**：handler 在最终一次尝试失败时按载荷执行，语义与迁移前
 * `onError → markActiveGenerationFailed` 一致。
 */

export const PATH_GOAL_GENERATION_JOB_TYPE = 'learning.path.goal-generation';
export const PATH_ASYNC_GENERATION_JOB_TYPE = 'learning.path.async-generation';

export type PathGenerationJobType =
  | typeof PATH_GOAL_GENERATION_JOB_TYPE
  | typeof PATH_ASYNC_GENERATION_JOB_TYPE;

/** goal = 从 Goal 归一化后生成；rebuild = goal 归一化 + replan 合入；async = 直投 PathGenerationInput。 */
export type QueuedPathGenerationKind = 'goal' | 'rebuild' | 'async';

export type QueuedPathGenerationRequest = GoalPathRequest | PathGenerationInput;

export type QueuedPathReplan = NonNullable<PathGenerationInput['userProfile']>['replan'];

/**
 * 最终失败时的业务收敛动作。当前只有一种：把仍指向本 run 的路径/生成运行落 failed。
 * 只放标量（pathId/runId），不携带函数，保证 payload 可 JSON 落库。
 */
export interface PathGenerationFailureAction {
  type: 'markActiveGenerationFailed';
  pathId: string;
  runId: string;
}

/** 各异步入口的统一选项：替换迁移前的进程内 hooks（onError 闭包不可序列化）。 */
export interface PathGenerationDispatchOptions {
  failureAction?: PathGenerationFailureAction | null;
}

export interface QueuedPathGenerationPayload {
  kind: QueuedPathGenerationKind;
  /** 生成请求本体（GoalPathRequest 或已归一化的 PathGenerationInput）。 */
  request: QueuedPathGenerationRequest;
  /** rebuild 专用：goal 归一化之后合入 userProfile.replan。 */
  replan?: QueuedPathReplan;
  generationRunId?: string | null;
  failureAction?: PathGenerationFailureAction | null;
  /**
   * 只有上游瞬态错误才允许重试（迁移前 runGoalAsync 只对瞬态延迟重试一次；
   * async/rebuild 失败即终态）。非瞬态错误由 handler 直接落 failed，不空转重试。
   */
  retryTransientOnly: boolean;
  /** 入队时刻捕获的可序列化追踪上下文，handler 执行前还原。 */
  context?: BackgroundJobTraceContext;
}

export interface EnqueuePathGenerationJobInput {
  jobType: PathGenerationJobType;
  payload: QueuedPathGenerationPayload;
  maxAttempts?: number;
}

/** 同一次生成 run 只入队一次；无 runId 时不设幂等键（保持旧的每次调用都执行）。 */
export function pathGenerationDedupeKey(payload: QueuedPathGenerationPayload): string | null {
  const runId = payload.failureAction?.runId ?? payload.generationRunId ?? null;
  if (!runId) return null;
  const jobType = payload.kind === 'async'
    ? PATH_ASYNC_GENERATION_JOB_TYPE
    : PATH_GOAL_GENERATION_JOB_TYPE;
  return `${jobType}:${runId}`;
}

export function enqueuePathGenerationJob(input: EnqueuePathGenerationJobInput) {
  return enqueueBackgroundJob({
    jobType: input.jobType,
    payload: input.payload,
    dedupeKey: pathGenerationDedupeKey(input.payload),
    maxAttempts: input.maxAttempts,
  });
}
