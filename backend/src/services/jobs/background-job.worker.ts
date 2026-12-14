import { randomUUID } from 'node:crypto';
import { logger } from '../../utils/logger';
import {
  BACKGROUND_JOB_DEFAULT_LEASE_MS,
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
 * 不在此处做业务编排——各 jobType 由调用方 `register()` 注册，未注册的 jobType 直接落 failed
 * （部署漏注册时宁可显式失败，也不要静默重试 5 次）。
 *
 * 启动/停止由 `bootstrap/schedulers.ts` 接管；无注册 handler 时 `start()` 不启定时器。
 */

export interface BackgroundJobContext {
  jobId: string;
  jobType: string;
  attempts: number;
  workerId: string;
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
}

const DEFAULT_TICK_MS = 5_000;
const DEFAULT_BATCH_SIZE = 5;

export class BackgroundJobWorker {
  private readonly handlers = new Map<string, BackgroundJobHandler>();
  private readonly workerId: string;
  private readonly tickMs: number;
  private readonly leaseMs: number;
  private readonly batchSize: number;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private ticking = false;
  private stopped = true;

  constructor(options: BackgroundJobWorkerOptions = {}) {
    this.workerId = options.workerId ?? `jobs-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS;
    this.leaseMs = options.leaseMs ?? BACKGROUND_JOB_DEFAULT_LEASE_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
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

  start(): void {
    if (!this.stopped || !this.hasHandlers()) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.kick();
    }, this.tickMs);
    // 后台队列不应阻止进程正常退出（HTTP server 关闭后由 stop() 负责收尾）
    this.timer.unref?.();
    this.kick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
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
    try {
      await recoverExpiredBackgroundJobLeases();
      for (let i = 0; i < this.batchSize; i += 1) {
        const job = await claimNextBackgroundJob({
          workerId: this.workerId,
          leaseMs: this.leaseMs,
        });
        if (!job) break;
        await this.runJob(job.id, job.jobType, job.attempts, job.payloadJson);
      }
    } catch (error) {
      logger.error('[background-jobs] tick 失败:', error);
    } finally {
      this.ticking = false;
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
    payloadJson: string
  ): Promise<void> {
    const handler = this.handlers.get(jobType);
    if (!handler) {
      await failBackgroundJobPermanently(id, this.workerId, `NO_HANDLER:${jobType}`);
      logger.error(`[background-jobs] 未注册 handler：${jobType}（任务 ${id} 已落 failed）`);
      return;
    }

    const heartbeat = setInterval(() => {
      void heartbeatBackgroundJob(id, this.workerId, { leaseMs: this.leaseMs }).then((ok) => {
        if (!ok) logger.warn(`[background-jobs] 任务 ${id} 租约丢失，handler 结果将被丢弃`);
      });
    }, Math.max(1_000, Math.floor(this.leaseMs / 3)));
    heartbeat.unref?.();

    try {
      const payload = parseBackgroundJobPayload(payloadJson);
      await handler(payload, { jobId: id, jobType, attempts, workerId: this.workerId });
      await completeBackgroundJob(id, this.workerId);
    } catch (error) {
      const status = await failBackgroundJob(id, this.workerId, error);
      if (status === null) {
        logger.warn(`[background-jobs] 任务 ${id} 失败但租约已丢失，跳过状态写入`);
      } else if (status === 'pending') {
        logger.warn(`[background-jobs] 任务 ${id}（${jobType}）失败，已安排重试：`, error);
      } else {
        logger.error(`[background-jobs] 任务 ${id}（${jobType}）失败且已达上限：`, error);
      }
    } finally {
      clearInterval(heartbeat);
    }
  }
}

/** 进程级单例：由 schedulers 启动，各业务模块通过 registerBackgroundJobHandler 注册。 */
export const backgroundJobWorker = new BackgroundJobWorker();

export function registerBackgroundJobHandler<T = unknown>(
  jobType: string,
  handler: BackgroundJobHandler<T>
): void {
  backgroundJobWorker.register(jobType, handler);
}
