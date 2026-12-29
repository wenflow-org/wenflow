import { randomUUID } from 'node:crypto';
import { logger } from '../../utils/logger';
import { BACKGROUND_JOB_FOLLOWUP_TYPES } from './background-job.constants';
import { resolveFollowupJobTypes } from './background-job.lanes';
import { addBackgroundJobWakeListener, removeBackgroundJobWakeListener } from './background-job-wake';
import {
  BACKGROUND_JOB_DEFAULT_LEASE_MS,
  BACKGROUND_JOB_LONG_RUNNING_LEASE_MS,
  NonRetryableBackgroundJobError,
  claimNextBackgroundJob,
  completeBackgroundJob,
  failBackgroundJob,
  failBackgroundJobPermanently,
  heartbeatBackgroundJob,
  parseBackgroundJobPayload,
  recoverExpiredBackgroundJobLeases,
} from './background-job.service';

/**
 * background_jobs Worker（Phase 2.4）。
 *
 * 单实例、串行执行：每个 tick 最多领取 `batchSize` 条任务，逐条执行并在执行期间续租。
 * 不在此处做业务编排——各 jobType 由调用方 `register()` 注册。主泳道未注册的 jobType 直接落 failed
 * （部署漏注册时宁可显式失败，也不要静默重试 5 次）；followup 泳道显式设置
 * filterJobTypesByRegisteredHandlers=true，未注册类型不会被领取、保持 pending。
 *
 * 启动/停止由 `bootstrap/schedulers.ts` 接管；无注册 handler 时 `start()` 不启定时器。
 */

export interface BackgroundJobContext {
  jobId: string;
  jobType: string;
  attempts: number;
  /** 本行登记的最大尝试次数；handler 据此判断「这是最后一次」以便落业务终态。 */
  maxAttempts: number;
  workerId: string;
  /**
   * 租约丢失时 abort 的取消信号（D4-05）。可选：worker 始终传入；既有 handler/测试 mock
   * 构造 context 时可省略，handler 使用处做 `context.signal?.aborted` 空值保护。
   * 心跳 CAS 失败（或心跳连续失败超过整个租约窗）说明该行已被回收/重新领取或租约不再可信，
   * worker 会 abort 本信号；长耗时 handler 应在继续副作用/LLM 调用/业务写入前检查
   * `signal.aborted`（或把 signal 透传给 fetch/executor），避免与二次领取的执行双写。
   */
  signal?: AbortSignal;
}

export type BackgroundJobHandler<T = unknown> = (
  payload: T,
  context: BackgroundJobContext
) => Promise<void>;

export interface BackgroundJobWorkerOptions {
  workerId?: string;
  /** 轮询间隔（ms） */
  tickMs?: number;
  /** 单条任务租约（ms），续租间隔为该值的 1/3 */
  leaseMs?: number;
  /** 每个 tick 最多处理多少条 */
  batchSize?: number;
  /** 只消费这些 jobType（缺省 = 全部）；用于拆主泳道 / 课后跟进泳道 */
  includeJobTypes?: readonly string[] | (() => readonly string[]);
  /**
   * 动态 includeJobTypes 解析后，再与当前已注册 handler 求交集（未注册的类型不领取、保留 pending）。
   * P1-9：运行期开关变化导致某些类型尚未注册 handler 时，避免被领成 NO_HANDLER 永久失败。
   */
  filterJobTypesByRegisteredHandlers?: boolean;
  /** 排除这些 jobType；主泳道跳过课后跟进类任务，避免队头阻塞 */
  excludeJobTypes?: readonly string[];
}

const DEFAULT_TICK_MS = 5_000;
const DEFAULT_BATCH_SIZE = 5;

export class BackgroundJobWorker {
  private readonly handlers = new Map<string, BackgroundJobHandler>();
  private readonly workerId: string;
  private readonly tickMs: number;
  private readonly leaseMs: number;
  private readonly batchSize: number;
  private readonly includeJobTypes?: readonly string[] | (() => readonly string[]);
  private readonly filterJobTypesByRegisteredHandlers: boolean;
  private readonly excludeJobTypes?: readonly string[];
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private ticking = false;
  private stopped = true;
  private shuttingDown = false;
  private readonly wakeHandler = () => {
    this.kick();
  };

  constructor(options: BackgroundJobWorkerOptions = {}) {
    this.workerId = options.workerId ?? `jobs-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS;
    this.leaseMs = options.leaseMs ?? BACKGROUND_JOB_DEFAULT_LEASE_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.includeJobTypes = options.includeJobTypes;
    this.filterJobTypesByRegisteredHandlers = options.filterJobTypesByRegisteredHandlers === true;
    this.excludeJobTypes = options.excludeJobTypes;
  }

  register<T = unknown>(jobType: string, handler: BackgroundJobHandler<T>): this {
    this.handlers.set(jobType, handler as BackgroundJobHandler);
    return this;
  }

  hasHandlers(): boolean {
    return this.handlers.size > 0;
  }

  /** 已注册的 jobType（健康检查/文档用） */
  registeredJobTypes(): string[] {
    return [...this.handlers.keys()].sort();
  }

  /** 解析本轮可领取的 includeJobTypes（支持按环境/开关动态计算，如 virtual-lab 隔离）。 */
  private resolveIncludeJobTypes(): readonly string[] | undefined {
    const configured = this.includeJobTypes;
    const resolved = typeof configured === 'function' ? configured() : configured;
    if (!resolved || !this.filterJobTypesByRegisteredHandlers) return resolved;
    // P1-9：只领当前确有 handler 的类型；运行期开关开启但 handler 未注册时保持 pending，
    // 避免 runJob 落 NO_HANDLER 永久 failed（重启并完成注册后仍可消费）。
    return resolved.filter((jobType) => this.handlers.has(jobType));
  }

  start(): void {
    if (!this.stopped || !this.hasHandlers()) return;
    this.stopped = false;
    this.shuttingDown = false;
    this.timer = setInterval(() => {
      void this.kick();
    }, this.tickMs);
    // 后台队列不应阻止进程正常退出（HTTP server 关闭后由 stop() 负责收尾）
    this.timer.unref?.();
    addBackgroundJobWakeListener(this.wakeHandler);
    this.kick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.shuttingDown = true;
    removeBackgroundJobWakeListener(this.wakeHandler);
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.inFlight;
  }

  /** 立即触发一轮（测试与 shutdown 前 drain 用） */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    let processed = 0;
    try {
      await recoverExpiredBackgroundJobLeases();
      for (let i = 0; i < this.batchSize; i += 1) {
        if (this.shuttingDown) break;
        const job = await claimNextBackgroundJob({
          workerId: this.workerId,
          leaseMs: this.leaseMs,
          jobTypes: this.resolveIncludeJobTypes(),
          excludeJobTypes: this.excludeJobTypes,
        });
        if (!job) break;
        await this.runJob(job.id, job.jobType, job.attempts, job.maxAttempts, job.payloadJson);
        processed += 1;
      }
    } catch (error) {
      logger.error('[background-jobs] tick 失败:', error);
    } finally {
      this.ticking = false;
    }
    if (processed === this.batchSize && !this.shuttingDown && !this.stopped) {
      const immediate = setImmediate(() => {
        this.kick();
      });
      immediate.unref?.();
    }
  }

  private kick(): void {
    if (this.stopped || this.inFlight) return;
    this.inFlight = this.tick().finally(() => {
      this.inFlight = null;
    });
  }

  private async runJob(
    id: string,
    jobType: string,
    attempts: number,
    maxAttempts: number,
    payloadJson: string
  ): Promise<void> {
    const handler = this.handlers.get(jobType);
    if (!handler) {
      await failBackgroundJobPermanently(id, this.workerId, `NO_HANDLER:${jobType}`);
      logger.error(`[background-jobs] 未注册 handler：${jobType}（任务 ${id} 已落 failed）`);
      return;
    }

    // D4-05：租约丢失时中止 handler，而不是只打 warn 让它继续跑完并静默丢失结果。
    // 仅在心跳确认失租（CAS 返回 false）或心跳异常持续超过整个租约窗时 abort：
    // 单次 SQLite busy/连接抖动不误杀仍在续租的任务。
    const controller = new AbortController();
    let leaseLostReason: string | null = null;
    let jobFinished = false;
    let lastLeaseConfirmedAt = Date.now();
    const markLeaseLost = (reason: string): void => {
      // 已结算（completed/failed 已写回）后迟到的在途心跳失败不代表租约丢失，不误报/误 abort。
      if (jobFinished || leaseLostReason) return;
      leaseLostReason = reason;
      logger.error(`[background-jobs] 任务 ${id}（${jobType}）租约丢失，中止 handler`, {
        jobId: id,
        jobType,
        workerId: this.workerId,
        reason,
      });
      controller.abort(new Error(`BACKGROUND_JOB_LEASE_LOST:${reason}`));
    };

    const heartbeat = setInterval(() => {
      void heartbeatBackgroundJob(id, this.workerId, { leaseMs: this.leaseMs })
        .then((ok) => {
          if (jobFinished) return;
          if (ok) {
            lastLeaseConfirmedAt = Date.now();
            return;
          }
          markLeaseLost('HEARTBEAT_REJECTED');
        })
        // SQLite busy/连接抖动不能变成 unhandledRejection：全局兜底会直接退出进程。
        .catch((error: unknown) => {
          if (jobFinished) return;
          if (Date.now() - lastLeaseConfirmedAt >= this.leaseMs) {
            markLeaseLost('HEARTBEAT_TIMEOUT');
            return;
          }
          logger.warn(`[background-jobs] 任务 ${id} 心跳失败（下个周期重试）`, {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }, Math.max(1_000, Math.floor(this.leaseMs / 3)));
    heartbeat.unref?.();

    try {
      const payload = parseBackgroundJobPayload(payloadJson);
      await handler(payload, {
        jobId: id,
        jobType,
        attempts,
        maxAttempts,
        workerId: this.workerId,
        signal: controller.signal,
      });
      // 租约已丢：该行可能已被回收并重新领取（新的 lockOwner 在跑），不再尝试写 complete；
      // 即使写也会因 lockOwner CAS 失败。把「结果被丢弃」显式上报为 error，不再静默。
      if (leaseLostReason) {
        logger.error(`[background-jobs] 任务 ${id}（${jobType}）handler 已返回，但租约已丢失，完成结果被丢弃`, {
          jobId: id,
          jobType,
          workerId: this.workerId,
          reason: leaseLostReason,
        });
        return;
      }
      const completed = await completeBackgroundJob(id, this.workerId);
      if (!completed) {
        logger.error(`[background-jobs] 任务 ${id}（${jobType}）完成写回被拒绝（租约已丢失或行已被回收/终结）`, {
          jobId: id,
          jobType,
          workerId: this.workerId,
        });
      }
    } catch (error) {
      if (leaseLostReason) {
        logger.error(`[background-jobs] 任务 ${id}（${jobType}）租约丢失后 handler 中止/失败，跳过状态写入`, {
          jobId: id,
          jobType,
          workerId: this.workerId,
          reason: leaseLostReason,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      // handler 明确判定不可重试（业务终态已自行落库）：直接 failed，跳过退避重试。
      if (error instanceof NonRetryableBackgroundJobError) {
        const permanent = await failBackgroundJobPermanently(id, this.workerId, error.message);
        if (permanent) {
          logger.error(`[background-jobs] 任务 ${id}（${jobType}）不可重试，已落 failed：`, error.failure);
        } else {
          logger.error(`[background-jobs] 任务 ${id}（${jobType}）不可重试但租约已丢失，状态写入被拒绝`, {
            jobId: id,
            jobType,
            workerId: this.workerId,
          });
        }
        return;
      }
      const status = await failBackgroundJob(id, this.workerId, error);
      if (status === null) {
        // complete/fail 的 CAS 落空 = 租约已不在本 worker 手里（完成写回同理），必须 error 上报。
        logger.error(`[background-jobs] 任务 ${id}（${jobType}）失败写回被拒绝（租约已丢失或行已被回收/终结）`, {
          jobId: id,
          jobType,
          workerId: this.workerId,
          error: error instanceof Error ? error.message : String(error),
        });
      } else if (status === 'pending') {
        logger.warn(`[background-jobs] 任务 ${id}（${jobType}）失败，已安排重试：`, error);
      } else {
        logger.error(`[background-jobs] 任务 ${id}（${jobType}）失败且已达上限：`, error);
      }
    } finally {
      jobFinished = true;
      clearInterval(heartbeat);
    }
  }
}

/** 进程级单例：由 schedulers 启动，各业务模块通过 registerBackgroundJobHandler 注册。 */
export const backgroundJobWorker = new BackgroundJobWorker({
  excludeJobTypes: BACKGROUND_JOB_FOLLOWUP_TYPES,
});

/** 课后跟进独立泳道：只消费 BACKGROUND_JOB_FOLLOWUP_TYPES，避免 LLM 长任务阻塞路径任务。 */
export const backgroundJobFollowupWorker = new BackgroundJobWorker({
  // P1-9：动态解析——ENABLE_VIRTUAL_LAB=false 时排除 virtual-lab.* 存量行，避免 NO_HANDLER 永久失败。
  includeJobTypes: () => resolveFollowupJobTypes(),
  // P1-9：再与已注册 handler 求交集——运行期开启但未注册 VL handler 时保留 pending，不领取成 NO_HANDLER。
  filterJobTypesByRegisteredHandlers: true,
  // D4-05：followup 泳道承载 LLM/资料采集等长任务，租约放宽到 5 分钟（心跳仍为 1/3≈100s）
  leaseMs: BACKGROUND_JOB_LONG_RUNNING_LEASE_MS,
  batchSize: 5,
});

export function registerBackgroundJobHandler<T = unknown>(
  jobType: string,
  handler: BackgroundJobHandler<T>
): void {
  backgroundJobWorker.register(jobType, handler);
}

export function registerFollowupBackgroundJobHandler<T = unknown>(
  jobType: string,
  handler: BackgroundJobHandler<T>
): void {
  backgroundJobFollowupWorker.register(jobType, handler);
}
