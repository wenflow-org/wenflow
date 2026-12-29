/**
 * D4-05：background_jobs 租约丢失时的中止与上报。
 * - 心跳 CAS 失败（或连续异常超过租约窗）→ abort BackgroundJobContext.signal，handler 可停止后续写入；
 * - complete / fail 写回被拒绝（返回 false / null）→ error 级别上报，不再静默丢弃；
 * - 单次心跳抖动不误杀仍在续租的任务。
 */
const mockClaimNextBackgroundJob = jest.fn();
const mockCompleteBackgroundJob = jest.fn();
const mockFailBackgroundJob = jest.fn();
const mockFailBackgroundJobPermanently = jest.fn();
const mockHeartbeatBackgroundJob = jest.fn();
const mockRecoverExpiredBackgroundJobLeases = jest.fn();
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.mock('../../../utils/logger', () => ({ logger: mockLogger }));
jest.mock('../background-job.service', () => {
  class MockNonRetryableBackgroundJobError extends Error {
    failure: unknown;
    constructor(failure: unknown) {
      super(failure instanceof Error ? failure.message : String(failure));
      this.name = 'NonRetryableBackgroundJobError';
      this.failure = failure;
    }
  }
  return {
    BACKGROUND_JOB_DEFAULT_LEASE_MS: 60_000,
    BACKGROUND_JOB_LONG_RUNNING_LEASE_MS: 5 * 60_000,
    NonRetryableBackgroundJobError: MockNonRetryableBackgroundJobError,
    claimNextBackgroundJob: (...args: unknown[]) => mockClaimNextBackgroundJob(...args),
    completeBackgroundJob: (...args: unknown[]) => mockCompleteBackgroundJob(...args),
    failBackgroundJob: (...args: unknown[]) => mockFailBackgroundJob(...args),
    failBackgroundJobPermanently: (...args: unknown[]) => mockFailBackgroundJobPermanently(...args),
    heartbeatBackgroundJob: (...args: unknown[]) => mockHeartbeatBackgroundJob(...args),
    parseBackgroundJobPayload: (raw: string) => JSON.parse(raw),
    recoverExpiredBackgroundJobLeases: (...args: unknown[]) => mockRecoverExpiredBackgroundJobLeases(...args),
  };
});

import { BackgroundJobWorker } from '../background-job.worker';
import { NonRetryableBackgroundJobError } from '../background-job.service';

const LEASE_MS = 3_000;

type LeaseContext = { signal?: AbortSignal };

function claimOnce(jobType: string): void {
  mockClaimNextBackgroundJob.mockResolvedValueOnce({
    id: 'job-1',
    jobType,
    attempts: 1,
    maxAttempts: 3,
    payloadJson: '{}',
  });
  mockClaimNextBackgroundJob.mockResolvedValue(null);
}

function makeWorker(jobType: string, handler: (payload: unknown, context: LeaseContext) => Promise<void>): BackgroundJobWorker {
  return new BackgroundJobWorker({ workerId: 'worker-1', leaseMs: LEASE_MS, tickMs: 60_000, batchSize: 1 })
    .register(jobType, handler);
}

describe('BackgroundJobWorker 租约丢失中止与上报（D4-05）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    mockRecoverExpiredBackgroundJobLeases.mockResolvedValue(0);
    mockHeartbeatBackgroundJob.mockResolvedValue(true);
    mockCompleteBackgroundJob.mockResolvedValue(true);
    mockFailBackgroundJob.mockResolvedValue('pending');
    mockFailBackgroundJobPermanently.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('心跳返回 false → abort handler 的 signal，handler 返回后不再写 completed 并记 error', async () => {
    claimOnce('demo.long');
    mockHeartbeatBackgroundJob.mockResolvedValue(false);
    let observed: AbortSignal | undefined;
    let abortEvents = 0;
    const worker = makeWorker('demo.long', async (_payload, context) => {
      const signal = context.signal;
      observed = signal;
      if (!signal) throw new Error('signal missing');
      await new Promise<void>((resolve) => {
        if (signal.aborted) { abortEvents += 1; resolve(); return; }
        signal.addEventListener('abort', () => { abortEvents += 1; resolve(); }, { once: true });
      });
    });

    const tick = worker.tick();
    await jest.advanceTimersByTimeAsync(0);
    expect(observed).toBeInstanceOf(AbortSignal);
    expect(observed!.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1_000);
    await tick;

    expect(abortEvents).toBe(1);
    expect(observed!.aborted).toBe(true);
    expect(mockCompleteBackgroundJob).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('租约丢失，中止 handler'),
      expect.objectContaining({ jobId: 'job-1', jobType: 'demo.long', reason: 'HEARTBEAT_REJECTED' }),
    );
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('完成结果被丢弃'),
      expect.objectContaining({ jobId: 'job-1', reason: 'HEARTBEAT_REJECTED' }),
    );
  });

  it('心跳正常续租 → signal 不中止，handler 正常完成后写 completed', async () => {
    claimOnce('demo.ok');
    let release!: () => void;
    let observed: AbortSignal | undefined;
    const worker = makeWorker('demo.ok', async (_payload, context) => {
      observed = context.signal;
      await new Promise<void>((resolve) => { release = resolve; });
    });

    const tick = worker.tick();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(observed!.aborted).toBe(false);
    expect(mockHeartbeatBackgroundJob).toHaveBeenCalledWith('job-1', 'worker-1', { leaseMs: LEASE_MS });
    expect(mockCompleteBackgroundJob).not.toHaveBeenCalled();

    release();
    await jest.advanceTimersByTimeAsync(0);
    await tick;

    expect(mockCompleteBackgroundJob).toHaveBeenCalledWith('job-1', 'worker-1');
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('completeBackgroundJob 返回 false → 记 error 上报（不静默）', async () => {
    claimOnce('demo.complete-lost');
    mockCompleteBackgroundJob.mockResolvedValue(false);
    const worker = makeWorker('demo.complete-lost', async () => undefined);

    await worker.tick();

    expect(mockCompleteBackgroundJob).toHaveBeenCalledWith('job-1', 'worker-1');
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('完成写回被拒绝'),
      expect.objectContaining({ jobId: 'job-1', jobType: 'demo.complete-lost' }),
    );
  });

  it('failBackgroundJob 返回 null（租约已丢失）→ 记 error 上报', async () => {
    claimOnce('demo.fail-lost');
    mockFailBackgroundJob.mockResolvedValue(null);
    const worker = makeWorker('demo.fail-lost', async () => {
      throw new Error('handler boom');
    });

    await worker.tick();

    expect(mockFailBackgroundJob).toHaveBeenCalledWith('job-1', 'worker-1', expect.any(Error));
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('失败写回被拒绝'),
      expect.objectContaining({ jobId: 'job-1', jobType: 'demo.fail-lost', error: 'handler boom' }),
    );
  });

  it('NonRetryable 但永久失败写回被拒 → 记 error 上报', async () => {
    claimOnce('demo.permanent-lost');
    mockFailBackgroundJobPermanently.mockResolvedValue(false);
    const worker = makeWorker('demo.permanent-lost', async () => {
      throw new NonRetryableBackgroundJobError(new Error('business terminal'));
    });

    await worker.tick();

    expect(mockFailBackgroundJobPermanently).toHaveBeenCalledWith('job-1', 'worker-1', 'business terminal');
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('不可重试但租约已丢失'),
      expect.objectContaining({ jobId: 'job-1', jobType: 'demo.permanent-lost' }),
    );
  });

  it('心跳连续抛错超过整个租约窗 → abort handler（单次抖动不误杀）', async () => {
    claimOnce('demo.jitter');
    mockHeartbeatBackgroundJob.mockRejectedValue(new Error('SQLITE_BUSY'));
    let observed: AbortSignal | undefined;
    const worker = makeWorker('demo.jitter', async (_payload, context) => {
      const signal = context.signal;
      observed = signal;
      if (!signal) throw new Error('signal missing');
      await new Promise<void>((resolve) => {
        if (signal.aborted) { resolve(); return; }
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    });

    const tick = worker.tick();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(observed!.aborted).toBe(false);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('心跳失败'),
      expect.objectContaining({ error: 'SQLITE_BUSY' }),
    );
    await jest.advanceTimersByTimeAsync(1_000);
    expect(observed!.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1_000);
    await tick;

    expect(observed!.aborted).toBe(true);
    expect(mockCompleteBackgroundJob).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('租约丢失，中止 handler'),
      expect.objectContaining({ jobId: 'job-1', reason: 'HEARTBEAT_TIMEOUT' }),
    );
  });
});
