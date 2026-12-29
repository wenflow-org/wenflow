/**
 * 虚拟会话独占租约服务（单轨 blackbox-api 共享设施）
 *
 * 从原 `modules/virtual-lab/coordinators/simulation.lease.ts` + `simulation.errors.ts`
 * 抽离：仅依赖 `prisma.virtual_experiment_leases`、`core/lease-protocol` 与内存队列，
 * 供 `simulation-config`、`simulation-clock/reset`、`advance-day` 提交、`DELETE /sessions/:id`
 * 与 `simulated-day-scheduler` 等非 `blackbox-runner.runCommand` 路径复用。
 *
 * 注意：绝不要在持有本租约的回调里调用 `blackboxVirtualLearnerRunner.runCommand(...)`——
 * 后者自己也会抢占同一张 `virtual_experiment_leases` 表，会自死锁（409 VIRTUAL_SESSION_BUSY）。
 */
import { randomUUID } from 'node:crypto';
import prisma from '../../../config/database';
import {
  VIRTUAL_SESSION_LEASE_TTL_MS,
  VIRTUAL_SESSION_LEASE_RENEW_MS,
  LEASE_RETRY_DELAYS_MS,
  isPrismaErrorCode,
  isLeaseDatabaseBusyError,
} from '../../../core/lease-protocol';
import type { LeaseClientLike } from '../vlab-types';

export class VirtualSessionLeaseBusyError extends Error {
  readonly code = 'VIRTUAL_SESSION_BUSY';
  readonly statusCode = 409;
  readonly retryable = true;

  constructor() {
    super('当前模拟会话正在执行其他写操作，请稍后重试');
    this.name = 'VirtualSessionLeaseBusyError';
  }
}

export class VirtualSessionLeaseLostError extends Error {
  readonly code = 'VIRTUAL_SESSION_LEASE_LOST';
  readonly statusCode = 409;
  readonly retryable = true;

  constructor() {
    super('模拟会话执行租约已丢失，请重试');
    this.name = 'VirtualSessionLeaseLostError';
  }
}

export class VirtualSessionDatabaseBusyError extends Error {
  readonly code = 'DB_BUSY';
  readonly statusCode = 503;
  readonly retryable = true;

  constructor(readonly originalError?: unknown) {
    super('租约数据库暂时繁忙，请稍后重试');
    this.name = 'VirtualSessionDatabaseBusyError';
  }
}

const sessionQueues = new Map<string, Promise<void>>();

export async function acquireSessionLease(sessionId: string, ownerId: string): Promise<Date> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + VIRTUAL_SESSION_LEASE_TTL_MS);
  try {
    const updated = await prisma.virtual_experiment_leases.updateMany({
      where: { sessionId, expiresAt: { lt: now } },
      data: { ownerId, expiresAt },
    });
    if (updated.count === 1) return expiresAt;
  } catch (error) {
    if (isLeaseDatabaseBusyError(error)) throw new VirtualSessionDatabaseBusyError(error);
    throw error;
  }

  try {
    await prisma.virtual_experiment_leases.create({
      data: { sessionId, ownerId, expiresAt },
    });
    return expiresAt;
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2002')) throw new VirtualSessionLeaseBusyError();
    if (isLeaseDatabaseBusyError(error)) throw new VirtualSessionDatabaseBusyError(error);
    throw error;
  }
}

export async function releaseSessionLease(sessionId: string, ownerId: string): Promise<void> {
  try {
    await prisma.virtual_experiment_leases.deleteMany({ where: { sessionId, ownerId } });
  } catch (error) {
    if (isLeaseDatabaseBusyError(error)) throw new VirtualSessionDatabaseBusyError(error);
    throw error;
  }
}

export async function renewSessionLease(
  sessionId: string,
  ownerId: string,
  knownExpiresAt = Date.now() + VIRTUAL_SESSION_LEASE_TTL_MS,
  leaseClient: LeaseClientLike = prisma,
): Promise<Date> {
  for (let attempt = 0; ; attempt += 1) {
    const now = new Date();
    if (now.getTime() >= knownExpiresAt) throw new VirtualSessionLeaseLostError();
    const expiresAt = new Date(now.getTime() + VIRTUAL_SESSION_LEASE_TTL_MS);
    try {
      const updated = await leaseClient.virtual_experiment_leases.updateMany({
        where: { sessionId, ownerId, expiresAt: { gt: now } },
        data: { expiresAt },
      });
      if (updated.count !== 1) throw new VirtualSessionLeaseLostError();
      return expiresAt;
    } catch (error) {
      if (!isLeaseDatabaseBusyError(error)) throw error;
      const delayMs = LEASE_RETRY_DELAYS_MS[attempt];
      const remainingMs = knownExpiresAt - Date.now();
      if (delayMs === undefined || remainingMs <= delayMs) {
        throw new VirtualSessionDatabaseBusyError(error);
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * 进程内串行化 + 数据库租约（抢占 → 定时续租 → 回调内 assertLeaseOwned → 释放）。
 */
export async function runWithSessionLease<T>(
  sessionId: string,
  work: (assertLeaseOwned: (leaseClient?: LeaseClientLike) => Promise<void>) => Promise<T>,
): Promise<T> {
  const previous = sessionQueues.get(sessionId) || Promise.resolve();
  let releaseQueue!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });
  const queued = previous.then(() => current);
  sessionQueues.set(sessionId, queued);
  await previous;

  const ownerId = `lease_${randomUUID()}`;
  let knownExpiresAt = 0;
  let leaseLostError: unknown = null;
  let renewTimer: ReturnType<typeof setInterval> | null = null;
  let renewInFlight: Promise<void> | null = null;
  let stopped = false;

  try {
    const expiresAt = await acquireSessionLease(sessionId, ownerId);
    knownExpiresAt = expiresAt.getTime();

    const assertLeaseOwned = async (leaseClient: LeaseClientLike = prisma): Promise<void> => {
      if (leaseLostError) throw leaseLostError;
      if (renewInFlight) await renewInFlight;
      if (leaseLostError) throw leaseLostError;
      const next = await renewSessionLease(sessionId, ownerId, knownExpiresAt, leaseClient);
      knownExpiresAt = next.getTime();
    };

    renewTimer = setInterval(() => {
      if (stopped || renewInFlight) return;
      renewInFlight = renewSessionLease(sessionId, ownerId, knownExpiresAt)
        .then((next) => {
          knownExpiresAt = next.getTime();
        })
        .catch((err) => {
          if (!leaseLostError) leaseLostError = err;
        })
        .finally(() => {
          renewInFlight = null;
        });
    }, VIRTUAL_SESSION_LEASE_RENEW_MS);

    return await work(assertLeaseOwned);
  } finally {
    stopped = true;
    if (renewTimer) clearInterval(renewTimer);
    if (renewInFlight) {
      await renewInFlight.catch(() => undefined);
    }
    await releaseSessionLease(sessionId, ownerId).catch(() => undefined);
    releaseQueue();
    if (sessionQueues.get(sessionId) === queued) {
      sessionQueues.delete(sessionId);
    }
  }
}
