import { randomUUID } from 'node:crypto';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { notifyBackgroundJobActivity } from './background-job-wake';

/**
 * 重型后台任务队列（Phase 2.4）。
 *
 * 背景：此前 23 处 `runBackgroundTask()` + 158 处裸 `.catch()` 全部跑在进程内存里，
 * 重启即丢。这些「生成/采集/课后跟进」类任务现在按语义分流：
 * 短任务进主泳道（路径阶段设计/材料/教学补充），LLM 长任务进 followup 泳道（见 worker）。
 *
 * 注意：`TeachingOperationLeaseGuard` / `FinalizationLeaseGuard` 保护的是**同步教学回合 /
 * 收束请求**的会话租约（fencing `teaching_sessions.operationId`），与本队列行级租约无关，
 * 不要因为本队列已承接后台任务就删它们。
 *
 * 语义（单进程 SQLite，无外部 MQ）：
 * - 入队：`enqueue()` 写一行 pending；`dedupeKey` 相同则复用已有行（幂等）。
 * - 抢占：`claimNext()` 用 `UPDATE ... WHERE id=? AND status='pending'` 乐观锁抢占，
 *   命中 0 行说明被其它 worker 抢走，继续取下一行。
 * - 租约：running 行带 `lockedUntil`；worker 定期 `heartbeat()` 续租。
 * - 崩溃恢复：`recoverExpiredLeases()` 把租约过期的 running 行放回 pending。
 * - 重试：`fail()` 按 attempts 指数退避（5s → 10s → … 上限 5min），超过 maxAttempts 落 failed。
 */

export type BackgroundJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

/**
 * handler 判定「这次失败重试也不会好」时抛出：worker 直接落 failed，不再按 attempts 退避。
 * 典型场景：路径生成遇到非瞬态错误（闸门拒绝 / 参数非法），重试只会重复同一失败。
 */
export class NonRetryableBackgroundJobError extends Error {
  readonly failure: unknown;

  constructor(failure: unknown) {
    super(failure instanceof Error ? failure.message : String(failure));
    this.name = 'NonRetryableBackgroundJobError';
    this.failure = failure;
  }
}

export interface EnqueueBackgroundJobInput {
  jobType: string;
  payload?: unknown;
  /** 同一业务动作的幂等键；相同键重复入队返回已有行，不重复执行 */
  dedupeKey?: string | null;
  /** 最早执行时间（延迟任务） */
  nextRunAt?: Date;
  maxAttempts?: number;
}

export interface ClaimBackgroundJobOptions {
  workerId: string;
  /** 租约时长；worker 必须在到期前 heartbeat 或完成 */
  leaseMs?: number;
  /** 只抢这些 jobType（缺省 = 全部；空数组 = 不抢任何） */
  jobTypes?: readonly string[];
  /** 排除这些 jobType（用于让主泳道跳过课后跟进类任务） */
  excludeJobTypes?: readonly string[];
  now?: Date;
}

export const BACKGROUND_JOB_DEFAULT_LEASE_MS = 60_000;
/**
 * 长耗时（LLM/followup）泳道的租约时长：5 分钟（D4-05）。
 * 主泳道短任务 60s 足够；followup 里单次 LLM/资料采集可能持续数分钟，租约过短会在
 * 事件循环抖动/DB busy 时被误回收导致重复执行。心跳间隔仍为租约的 1/3，
 * 且 worker 在心跳确认租约丢失时会 abort handler。
 */
export const BACKGROUND_JOB_LONG_RUNNING_LEASE_MS = 5 * 60_000;
export const BACKGROUND_JOB_DEFAULT_MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

export function backgroundJobRetryDelayMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** exponent);
}

function serializePayload(payload: unknown): string {
  if (payload === undefined || payload === null) return '{}';
  return JSON.stringify(payload);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/** 入队（幂等）：dedupeKey 冲突时返回已有行。 */
export async function enqueueBackgroundJob(input: EnqueueBackgroundJobInput) {
  const dedupeKey = input.dedupeKey?.trim() || null;
  const data = {
    id: randomUUID(),
    jobType: input.jobType,
    dedupeKey,
    payloadJson: serializePayload(input.payload),
    status: 'pending' as const,
    maxAttempts: input.maxAttempts ?? BACKGROUND_JOB_DEFAULT_MAX_ATTEMPTS,
    nextRunAt: input.nextRunAt ?? new Date(),
  };

  try {
    const created = await prisma.background_jobs.create({ data });
    notifyBackgroundJobActivity();
    return created;
  } catch (error) {
    if (!dedupeKey || !isUniqueViolation(error)) throw error;
    const existing = await prisma.background_jobs.findUnique({ where: { dedupeKey } });
    if (!existing) throw error;
    // pending/running/completed 复用已有行（真正幂等）；failed 行若继续复用，
    // 同一幂等键的后续重试会被永久挡在门外（stage-design-next 曾因此锁死里程碑）。
    // 这里把 failed 行原位复活而不是另建新行：保持「一个业务动作一行」，
    // 同时重置 attempts，让重试从全新的退避预算开始。
    if (existing.status !== 'failed') return existing;
    await prisma.background_jobs.updateMany({
      where: { id: existing.id, status: 'failed' },
      data: {
        status: 'pending',
        payloadJson: data.payloadJson,
        maxAttempts: data.maxAttempts,
        nextRunAt: data.nextRunAt,
        attempts: 0,
        startedAt: null,
        finishedAt: null,
        lockedUntil: null,
        lockOwner: null,
        heartbeatAt: null,
        lastError: null,
      },
    });
    notifyBackgroundJobActivity();
    return (await prisma.background_jobs.findUnique({ where: { id: existing.id } })) ?? existing;
  }
}

/**
 * 抢占一条到期任务。返回 null 表示当前没有可执行任务。
 * `now` 可注入，便于测试退避与租约。
 */
export async function claimNextBackgroundJob(options: ClaimBackgroundJobOptions) {
  const now = options.now ?? new Date();
  const leaseMs = options.leaseMs ?? BACKGROUND_JOB_DEFAULT_LEASE_MS;
  const lockedUntil = new Date(now.getTime() + leaseMs);

  // 单进程内串行执行，最多重试几次以跳过被其它 worker 抢走的行
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = await prisma.background_jobs.findFirst({
      where: {
        status: 'pending',
        nextRunAt: { lte: now },
        // 空数组必须表达“不抢任何类型”，不能退化成“不过滤”（后者会把主泳道任务领进空泳道）。
        ...(options.jobTypes ? { jobType: { in: [...options.jobTypes] } } : {}),
        ...(options.excludeJobTypes?.length ? { jobType: { notIn: [...options.excludeJobTypes] } } : {}),
      },
      orderBy: [{ nextRunAt: 'asc' }, { createdAt: 'asc' }],
    });
    if (!candidate) return null;

    const claimed = await prisma.background_jobs.updateMany({
      where: { id: candidate.id, status: 'pending' },
      data: {
        status: 'running',
        attempts: { increment: 1 },
        lockedUntil,
        heartbeatAt: now,
        lockOwner: options.workerId,
        startedAt: candidate.startedAt ?? now,
      },
    });
    if (claimed.count === 1) {
      return prisma.background_jobs.findUnique({ where: { id: candidate.id } });
    }
  }
  return null;
}

/** 续租；返回 false 表示租约已丢失（行被回收或已完成），worker 应停止后续写入。 */
export async function heartbeatBackgroundJob(
  id: string,
  workerId: string,
  options: { leaseMs?: number; now?: Date } = {}
): Promise<boolean> {
  const now = options.now ?? new Date();
  const leaseMs = options.leaseMs ?? BACKGROUND_JOB_DEFAULT_LEASE_MS;
  const result = await prisma.background_jobs.updateMany({
    where: { id, status: 'running', lockOwner: workerId },
    data: { heartbeatAt: now, lockedUntil: new Date(now.getTime() + leaseMs) },
  });
  return result.count === 1;
}

export async function completeBackgroundJob(
  id: string,
  workerId: string,
  now = new Date()
): Promise<boolean> {
  const result = await prisma.background_jobs.updateMany({
    where: { id, status: 'running', lockOwner: workerId },
    data: {
      status: 'completed',
      finishedAt: now,
      lockedUntil: null,
      heartbeatAt: now,
      lastError: null,
    },
  });
  return result.count === 1;
}

/**
 * 记录失败：未到 maxAttempts 时回到 pending 并按指数退避排期，否则落 failed。
 * 返回任务最终状态（'pending' | 'failed'）；租约已丢失时返回 null。
 */
export async function failBackgroundJob(
  id: string,
  workerId: string,
  error: unknown,
  now = new Date()
): Promise<'pending' | 'failed' | null> {
  const row = await prisma.background_jobs.findUnique({ where: { id } });
  if (!row || row.status !== 'running' || row.lockOwner !== workerId) return null;

  const message = error instanceof Error ? error.message : String(error);
  const willRetry = row.attempts < row.maxAttempts;
  const result = await prisma.background_jobs.updateMany({
    where: { id, status: 'running', lockOwner: workerId },
    data: willRetry
      ? {
          status: 'pending',
          nextRunAt: new Date(now.getTime() + backgroundJobRetryDelayMs(row.attempts)),
          lockedUntil: null,
          lockOwner: null,
          lastError: message.slice(0, 2_000),
        }
      : {
          status: 'failed',
          finishedAt: now,
          lockedUntil: null,
          lockOwner: null,
          lastError: message.slice(0, 2_000),
        },
  });
  if (result.count !== 1) return null;
  return willRetry ? 'pending' : 'failed';
}

/** 不可重试失败（如未注册 handler）：直接落 failed，避免无意义重试。 */
export async function failBackgroundJobPermanently(
  id: string,
  workerId: string,
  message: string,
  now = new Date()
): Promise<boolean> {
  const result = await prisma.background_jobs.updateMany({
    where: { id, status: 'running', lockOwner: workerId },
    data: {
      status: 'failed',
      finishedAt: now,
      lockedUntil: null,
      lockOwner: null,
      lastError: message.slice(0, 2_000),
    },
  });
  return result.count === 1;
}

/**
 * 崩溃恢复：把租约过期仍处于 running 的行放回 pending（计入已有 attempts）。
 *
 * 关键：不能无条件回 pending——worker 在 handler 执行期间崩溃/卡死会让 attempts 停在本轮
 * 已抢占的值；若 attempts 已达 maxAttempts，再回收就是「毒丸任务无限重跑」，
 * failureAction 永远不会执行。这类行直接落 failed，由运营/重试入口重新建 run。
 */
export async function recoverExpiredBackgroundJobLeases(now = new Date()): Promise<number> {
  const expired = await prisma.background_jobs.findMany({
    where: { status: 'running', lockedUntil: { lt: now } },
    select: { id: true, attempts: true, maxAttempts: true },
  });
  if (expired.length === 0) return 0;

  let recovered = 0;
  let exhausted = 0;
  for (const row of expired) {
    if (row.attempts >= row.maxAttempts) {
      const result = await prisma.background_jobs.updateMany({
        // 重新校验租约仍过期：findMany 之后 heartbeat 可能刚续租，不能把活着的任务判死。
        where: { id: row.id, status: 'running', lockedUntil: { lt: now } },
        data: {
          status: 'failed',
          finishedAt: now,
          lockedUntil: null,
          lockOwner: null,
          lastError: 'LEASE_EXPIRED_MAX_ATTEMPTS',
        },
      });
      if (result.count === 1) exhausted += 1;
      continue;
    }
    const result = await prisma.background_jobs.updateMany({
      where: { id: row.id, status: 'running', lockedUntil: { lt: now } },
      data: {
        status: 'pending',
        lockedUntil: null,
        lockOwner: null,
        lastError: 'LEASE_EXPIRED',
      },
    });
    if (result.count === 1) recovered += 1;
  }

  if (recovered > 0) logger.warn(`[background-jobs] 回收 ${recovered} 条租约过期的任务`);
  if (exhausted > 0) logger.error(`[background-jobs] ${exhausted} 条租约过期任务已耗尽重试，落 failed`);
  return recovered;
}

/** 取消尚未执行的任务；已 running 的交给租约过期回收，避免与执行中的 worker 抢写。 */
export async function cancelBackgroundJob(id: string): Promise<boolean> {
  const result = await prisma.background_jobs.updateMany({
    where: { id, status: 'pending' },
    data: { status: 'cancelled', finishedAt: new Date(), lockedUntil: null },
  });
  return result.count === 1;
}

/** 按用户删除时取消后台任务所需的最小数据库面（可传入 Prisma 事务 client） */
export interface BackgroundJobCancelDelegate {
  background_jobs: {
    findMany: (args: unknown) => Promise<Array<{ id: string; payloadJson?: string | null }>>;
    updateMany: (args: unknown) => Promise<{ count: number }>;
  };
}

export interface CancelUserBackgroundJobsInput {
  userId: string;
  /** 该用户（即将被删）的教学会话 id：匹配 payload.sessionId / teachingSessionId / context.sessionId */
  sessionIds?: readonly string[];
  /** 该用户（即将被删）的学习路径 id：匹配 payload.pathId / learningPathId / context.pathId */
  pathIds?: readonly string[];
  /** 默认只取消 pending / running；终态行不动 */
  statuses?: readonly BackgroundJobStatus[];
  now?: Date;
}

function payloadString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * 用户删除（虚拟学习者级联 / 硬清理）时取消该用户尚未完成的后台任务。
 *
 * `background_jobs` 没有 userId 列（用户归属只落在 payloadJson），FK 级联不会触及，
 * 因此必须在删除事务内显式扫描并取消：
 *   - payload.userId / payload.context.userId === 目标用户；
 *   - payload.sessionId / payload.teachingSessionId / payload.context.sessionId 命中该用户会话；
 *   - payload.pathId / payload.learningPathId / payload.context.pathId 命中该用户路径。
 * 命中行统一置 `cancelled`（含 running：同时清掉 lockOwner/lockedUntil，使执行中的 worker
 * 心跳/complete/fail 的 CAS 落空，且租约回收不会再把它放回 pending）。
 * 不改 schema、不新增列。
 */
export async function cancelBackgroundJobsForUser(
  delegate: BackgroundJobCancelDelegate,
  input: CancelUserBackgroundJobsInput,
): Promise<{ matched: number; cancelled: number }> {
  const statuses = input.statuses?.length ? [...input.statuses] : (['pending', 'running'] as BackgroundJobStatus[]);
  const sessionIds = new Set(input.sessionIds ?? []);
  const pathIds = new Set(input.pathIds ?? []);
  const rows = await delegate.background_jobs.findMany({
    where: { status: { in: statuses } },
    select: { id: true, payloadJson: true },
  });
  const matchedIds: string[] = [];
  for (const row of rows) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(row.payloadJson ?? '{}');
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const payload = parsed as Record<string, unknown>;
    const context = payload.context && typeof payload.context === 'object' && !Array.isArray(payload.context)
      ? payload.context as Record<string, unknown>
      : {};
    const userIds = [payloadString(payload.userId), payloadString(context.userId)].filter(Boolean);
    if (userIds.includes(input.userId)) {
      matchedIds.push(row.id);
      continue;
    }
    const payloadSessionIds = [
      payloadString(payload.sessionId),
      payloadString(payload.teachingSessionId),
      payloadString(context.sessionId),
    ].filter(Boolean);
    if (payloadSessionIds.some((id) => sessionIds.has(id))) {
      matchedIds.push(row.id);
      continue;
    }
    const payloadPathIds = [
      payloadString(payload.pathId),
      payloadString(payload.learningPathId),
      payloadString(context.pathId),
    ].filter(Boolean);
    if (payloadPathIds.some((id) => pathIds.has(id))) {
      matchedIds.push(row.id);
    }
  }
  if (matchedIds.length === 0) return { matched: 0, cancelled: 0 };
  const result = await delegate.background_jobs.updateMany({
    where: { id: { in: matchedIds }, status: { in: statuses } },
    data: {
      status: 'cancelled',
      finishedAt: input.now ?? new Date(),
      lockedUntil: null,
      lockOwner: null,
      lastError: 'USER_DELETED',
    },
  });
  return { matched: matchedIds.length, cancelled: result.count };
}

export async function getBackgroundJob(id: string) {
  return prisma.background_jobs.findUnique({ where: { id } });
}

/* ------------------------------------------------------------------ *
 * 管理端运维：失败/取消任务的可见与重排（审计 B-07）。
 * 队列此前只有写入与 worker 消费，没有任何管理端读/重排入口：failed 行再无
 * 出队机会，运营只能改库。这里补最小集合（列表 + 重排；取消复用 cancelBackgroundJob）。
 * ------------------------------------------------------------------ */

export interface BackgroundJobListFilter {
  status?: BackgroundJobStatus;
  jobType?: string;
  /** 1..200，默认 50 */
  limit?: number;
}

/** 管理端列表行：不返回 payloadJson（可能很大且含业务数据），只看排障必需列。 */
export interface BackgroundJobAdminRow {
  id: string;
  jobType: string;
  dedupeKey: string | null;
  status: BackgroundJobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  lockedUntil: Date | null;
  heartbeatAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const BACKGROUND_JOB_ADMIN_SELECT = {
  id: true,
  jobType: true,
  dedupeKey: true,
  status: true,
  attempts: true,
  maxAttempts: true,
  nextRunAt: true,
  startedAt: true,
  finishedAt: true,
  lockedUntil: true,
  heartbeatAt: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function listBackgroundJobs(filter: BackgroundJobListFilter = {}) {
  const limit = Math.min(200, Math.max(1, Math.floor(Number(filter.limit) || 50)));
  const where = {
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.jobType ? { jobType: filter.jobType } : {}),
  };
  const [items, grouped] = await Promise.all([
    prisma.background_jobs.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: BACKGROUND_JOB_ADMIN_SELECT,
    }),
    prisma.background_jobs.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);
  const counts: Record<BackgroundJobStatus, number> = {
    pending: 0, running: 0, completed: 0, failed: 0, cancelled: 0,
  };
  for (const row of grouped as Array<{ status?: string; _count?: { _all?: number } }>) {
    const status = row.status as BackgroundJobStatus | undefined;
    if (status && status in counts) counts[status] = Number(row._count?._all ?? 0);
  }
  return { items: items as unknown as BackgroundJobAdminRow[], counts, limit };
}

export type BackgroundJobRequeueResult =
  | { ok: true; job: BackgroundJobAdminRow }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'not_requeueable'; status: string };

/**
 * 重新排队：只允许 failed（耗尽重试/永久失败）与 cancelled（人工取消）行。
 * - 重置 attempts=0，给足新一轮重试预算；清空 lastError/finishedAt/租约字段；
 * - pending/running/completed 拒绝：pending 已在队列里；running 需等租约过期由
 *   recoverExpiredBackgroundJobLeases 回收（避免与执行中的 worker 抢写）；
 *   completed 重跑会产生重复副作用。
 * 用 status 作为 updateMany 的 CAS 条件，避免与其它管理端/worker 并发时双重重排。
 */
export async function requeueBackgroundJob(id: string, now = new Date()): Promise<BackgroundJobRequeueResult> {
  const row = await prisma.background_jobs.findUnique({ where: { id } });
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'failed' && row.status !== 'cancelled') {
    return { ok: false, reason: 'not_requeueable', status: String(row.status) };
  }
  const result = await prisma.background_jobs.updateMany({
    where: { id, status: row.status },
    data: {
      status: 'pending',
      attempts: 0,
      nextRunAt: now,
      lockedUntil: null,
      lockOwner: null,
      heartbeatAt: null,
      lastError: null,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
    },
  });
  if (result.count !== 1) return { ok: false, reason: 'not_requeueable', status: String(row.status) };
  const job = await prisma.background_jobs.findUnique({ where: { id }, select: BACKGROUND_JOB_ADMIN_SELECT });
  if (!job) return { ok: false, reason: 'not_found' };
  return { ok: true, job: job as unknown as BackgroundJobAdminRow };
}

export function parseBackgroundJobPayload<T = unknown>(payloadJson: string): T {
  try {
    return JSON.parse(payloadJson) as T;
  } catch (error) {
    throw new Error(`后台任务 payload 不是合法 JSON：${(error as Error).message}`);
  }
}
