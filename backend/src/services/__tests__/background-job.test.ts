import prisma from '../../config/database';
import {
  BACKGROUND_JOB_LONG_RUNNING_LEASE_MS,
  NonRetryableBackgroundJobError,
  backgroundJobRetryDelayMs,
  claimNextBackgroundJob,
  completeBackgroundJob,
  enqueueBackgroundJob,
  failBackgroundJob,
  getBackgroundJob,
  heartbeatBackgroundJob,
  recoverExpiredBackgroundJobLeases,
} from '../jobs/background-job.service';
import { BackgroundJobWorker } from '../jobs/background-job.worker';
import { dashboardGuidanceSnapshotService } from '../learner/DashboardGuidanceSnapshotService';

const WORKER = 'test-worker';

beforeEach(async () => {
  await prisma.background_jobs.deleteMany();
});

afterAll(async () => {
  await prisma.background_jobs.deleteMany();
});

describe('background-job 队列', () => {
  test('入队 → 抢占 → 完成，attempts 在抢占时递增', async () => {
    const job = await enqueueBackgroundJob({ jobType: 'demo.echo', payload: { n: 1 } });
    expect(job.status).toBe('pending');
    expect(job.payloadJson).toBe('{"n":1}');

    const claimed = await claimNextBackgroundJob({ workerId: WORKER, leaseMs: 30_000 });
    expect(claimed?.id).toBe(job.id);
    expect(claimed?.status).toBe('running');
    expect(claimed?.attempts).toBe(1);
    expect(claimed?.lockOwner).toBe(WORKER);
    expect(claimed?.lockedUntil).toBeTruthy();

    expect(await completeBackgroundJob(job.id, WORKER)).toBe(true);
    const done = await getBackgroundJob(job.id);
    expect(done?.status).toBe('completed');
    expect(done?.lockedUntil).toBeNull();
  });

  test('dedupeKey 相同只保留一条，重复入队返回已有行', async () => {
    const first = await enqueueBackgroundJob({
      jobType: 'demo.dedupe',
      dedupeKey: 'user-1:path-9',
      payload: { v: 1 },
    });
    const second = await enqueueBackgroundJob({
      jobType: 'demo.dedupe',
      dedupeKey: 'user-1:path-9',
      payload: { v: 2 },
    });
    expect(second.id).toBe(first.id);
    expect(second.payloadJson).toBe('{"v":1}');
    expect(await prisma.background_jobs.count()).toBe(1);
  });

  test('dedupeKey 命中终态 failed 行时原位复活，不被永久锁死', async () => {
    const now = new Date();
    const first = await enqueueBackgroundJob({
      jobType: 'demo.dedupe-retry',
      dedupeKey: 'path-1:stage-2',
      maxAttempts: 1,
      nextRunAt: now,
    });
    await claimNextBackgroundJob({ workerId: WORKER, leaseMs: 30_000, now });
    await failBackgroundJob(first.id, WORKER, new Error('boom'), now);
    expect((await getBackgroundJob(first.id))?.status).toBe('failed');

    const retry = await enqueueBackgroundJob({
      jobType: 'demo.dedupe-retry',
      dedupeKey: 'path-1:stage-2',
      maxAttempts: 1,
      nextRunAt: now,
    });

    expect(retry.id).toBe(first.id);
    expect(retry.status).toBe('pending');
    expect(retry.dedupeKey).toBe('path-1:stage-2');
    expect(retry.attempts).toBe(0);
    expect(retry.lastError).toBeNull();
    expect(await prisma.background_jobs.count()).toBe(1);
  });

  test('未到 nextRunAt 的任务不会被抢占', async () => {
    const now = new Date();
    await enqueueBackgroundJob({
      jobType: 'demo.later',
      nextRunAt: new Date(now.getTime() + 60_000),
    });
    expect(await claimNextBackgroundJob({ workerId: WORKER, now })).toBeNull();
  });

  test('jobTypes 过滤只抢指定类型', async () => {
    await enqueueBackgroundJob({ jobType: 'demo.a' });
    await enqueueBackgroundJob({ jobType: 'demo.b' });
    const claimed = await claimNextBackgroundJob({ workerId: WORKER, jobTypes: ['demo.b'] });
    expect(claimed?.jobType).toBe('demo.b');
    expect(await claimNextBackgroundJob({ workerId: WORKER, jobTypes: ['demo.b'] })).toBeNull();
  });

  test('jobTypes 为空数组 = 不领取任何类型（不能退化成全量）', async () => {
    const job = await enqueueBackgroundJob({ jobType: 'demo.any' });
    expect(await claimNextBackgroundJob({ workerId: WORKER, jobTypes: [] })).toBeNull();
    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('pending');
    // 不传 jobTypes（undefined）仍按原有“全部”语义领取
    const claimed = await claimNextBackgroundJob({ workerId: WORKER });
    expect(claimed?.id).toBe(job.id);
  });

  test('P2-2：同一分钟桶内请求期与完成期 path-replanned 刷新分别入队，完成期不被去重吞掉', async () => {
    const fixedNow = new Date('2026-12-16T00:05:10.000Z').getTime();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(fixedNow);
    const userId = 'u-p2-2-dedupe';
    const countRows = () => prisma.background_jobs.count({
      where: { dedupeKey: { contains: userId } },
    });
    const waitForCount = async (expected: number) => {
      for (let i = 0; i < 100; i += 1) {
        const count = await countRows();
        if (count >= expected) return count;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return countRows();
    };
    try {
      // 请求期：分钟桶键（此前完成期复用同一键，被 background-job.service 去重吞掉）
      dashboardGuidanceSnapshotService.refreshInBackground(userId, 'path-replanned');
      expect(await waitForCount(1)).toBe(1);
      // 完成期：runId 派生的唯一 dedupeId；同一分钟桶内也必须新增一行
      dashboardGuidanceSnapshotService.refreshInBackground(userId, 'path-replanned', {
        dedupeId: 'replan-complete:run-1',
      });
      expect(await waitForCount(2)).toBe(2);
      // 同一 run 重复触发幂等：不再新增第三行
      dashboardGuidanceSnapshotService.refreshInBackground(userId, 'path-replanned', {
        dedupeId: 'replan-complete:run-1',
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      const rows = await prisma.background_jobs.findMany({
        where: { dedupeKey: { contains: userId } },
      });
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((row) => row.dedupeKey)).size).toBe(2);
      expect(rows.some((row) => row.dedupeKey?.endsWith('replan-complete:run-1'))).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('失败未达上限时回到 pending 并按指数退避排期', async () => {
    /* 不能写死 now：入队默认用真实当前时间，写死一个过去时刻会让 claim 永远抢不到，
       测试会随着执行时钟越过该时刻而变红（2026-12-14 实测）。入队与抢占共用同一 now。 */
    const now = new Date();
    const job = await enqueueBackgroundJob({ jobType: 'demo.fail', maxAttempts: 3, nextRunAt: now });
    await claimNextBackgroundJob({ workerId: WORKER, now });

    const status = await failBackgroundJob(job.id, WORKER, new Error('boom'), now);
    expect(status).toBe('pending');
    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('pending');
    expect(row?.lastError).toBe('boom');
    expect(row?.nextRunAt?.getTime()).toBe(now.getTime() + backgroundJobRetryDelayMs(1));
  });

  test('达到 maxAttempts 后落 failed，不再重试', async () => {
    let now = new Date();
    const maxAttempts = 2;
    // 入队与抢占共用同一 now（与上一用例同因：入队默认取真实时钟，先于它的 now 会抢不到）。
    const job = await enqueueBackgroundJob({ jobType: 'demo.fail', maxAttempts, nextRunAt: now });

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const claimed = await claimNextBackgroundJob({ workerId: WORKER, now });
      expect(claimed?.id).toBe(job.id);
      await failBackgroundJob(job.id, WORKER, new Error(`boom-${attempt}`), now);
      // 失败后按退避排期，下一次抢占必须落在 nextRunAt 之后
      now = new Date(now.getTime() + backgroundJobRetryDelayMs(attempt + 1));
    }

    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('failed');
    expect(row?.attempts).toBe(maxAttempts);
    expect(row?.finishedAt).toBeTruthy();
    expect(await claimNextBackgroundJob({ workerId: WORKER, now })).toBeNull();
  });

  test('租约过期的 running 行被回收为 pending', async () => {
    const now = new Date();
    const job = await enqueueBackgroundJob({ jobType: 'demo.stale', nextRunAt: now });
    await claimNextBackgroundJob({ workerId: WORKER, leaseMs: 1_000, now });

    const recovered = await recoverExpiredBackgroundJobLeases(
      new Date(now.getTime() + 2_000)
    );
    expect(recovered).toBe(1);
    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('pending');
    expect(row?.lockOwner).toBeNull();
    expect(row?.lastError).toBe('LEASE_EXPIRED');
  });

  test('租约过期且 attempts 已耗尽 → 直接落 failed，不无限回收', async () => {
    const now = new Date();
    const job = await enqueueBackgroundJob({ jobType: 'demo.stale', maxAttempts: 1, nextRunAt: now });
    await claimNextBackgroundJob({ workerId: WORKER, leaseMs: 1_000, now });

    const recovered = await recoverExpiredBackgroundJobLeases(
      new Date(now.getTime() + 2_000)
    );
    expect(recovered).toBe(0);
    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('failed');
    expect(row?.lockOwner).toBeNull();
    expect(row?.lastError).toBe('LEASE_EXPIRED_MAX_ATTEMPTS');
  });

  test('heartbeat 只对仍持有租约的 worker 生效', async () => {
    const job = await enqueueBackgroundJob({ jobType: 'demo.lease' });
    await claimNextBackgroundJob({ workerId: WORKER, leaseMs: 30_000 });
    expect(await heartbeatBackgroundJob(job.id, 'other-worker')).toBe(false);
    expect(await heartbeatBackgroundJob(job.id, WORKER)).toBe(true);
  });

  test('已被 heartbeat 续租的任务不被过期回收（防止重复执行）', async () => {
    const now = new Date();
    const job = await enqueueBackgroundJob({ jobType: 'demo.renewed', nextRunAt: now });
    await claimNextBackgroundJob({ workerId: WORKER, leaseMs: 1_000, now });
    // 旧租约到期前续租：lockedUntil 被推迟到 now+5000。
    expect(await heartbeatBackgroundJob(job.id, WORKER, { leaseMs: 5_000, now: new Date(now.getTime() + 500) })).toBe(true);

    // 原租约本应在 now+2000 过期，但续租后仍有效 → 回收不应命中。
    const recovered = await recoverExpiredBackgroundJobLeases(new Date(now.getTime() + 2_000));

    expect(recovered).toBe(0);
    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('running');
    expect(row?.lockOwner).toBe(WORKER);
  });
});

describe('background-job worker', () => {
  test('执行已注册 handler 并落 completed', async () => {
    const seen: unknown[] = [];
    const worker = new BackgroundJobWorker({ workerId: WORKER, tickMs: 60_000 }).register(
      'demo.ok',
      async (payload) => {
        seen.push(payload);
      }
    );
    const job = await enqueueBackgroundJob({ jobType: 'demo.ok', payload: { hello: 'world' } });

    await worker.tick();

    expect(seen).toEqual([{ hello: 'world' }]);
    expect((await getBackgroundJob(job.id))?.status).toBe('completed');
  });

  test('handler 抛错时按重试策略回到 pending', async () => {
    const worker = new BackgroundJobWorker({ workerId: WORKER, tickMs: 60_000 }).register(
      'demo.boom',
      async () => {
        throw new Error('handler failed');
      }
    );
    const job = await enqueueBackgroundJob({ jobType: 'demo.boom', maxAttempts: 3 });

    await worker.tick();

    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('pending');
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toBe('handler failed');
  });

  test('未注册 jobType 直接落 failed，不重试', async () => {
    const worker = new BackgroundJobWorker({ workerId: WORKER, tickMs: 60_000 }).register(
      'demo.registered',
      async () => undefined
    );
    const job = await enqueueBackgroundJob({ jobType: 'demo.unregistered' });

    await worker.tick();

    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('failed');
    expect(row?.lastError).toBe('NO_HANDLER:demo.unregistered');
    expect(row?.attempts).toBe(1);
  });

  test('handler 能读到 maxAttempts（据此判断最后一次尝试）', async () => {
    const seen: Array<{ attempts: number; maxAttempts: number }> = [];
    const worker = new BackgroundJobWorker({ workerId: WORKER, tickMs: 60_000 }).register(
      'demo.context',
      async (_payload, context) => {
        seen.push({ attempts: context.attempts, maxAttempts: context.maxAttempts });
      }
    );
    await enqueueBackgroundJob({ jobType: 'demo.context', maxAttempts: 4 });

    await worker.tick();

    expect(seen).toEqual([{ attempts: 1, maxAttempts: 4 }]);
  });

  test('D4-05：handler 收到未中止的 AbortSignal；长任务泳道租约 >= 5 分钟', async () => {
    let observed: AbortSignal | undefined;
    const worker = new BackgroundJobWorker({ workerId: WORKER, tickMs: 60_000 }).register(
      'demo.signal',
      async (_payload, context) => {
        observed = context.signal;
        expect(context.signal?.aborted).toBe(false);
      }
    );
    const job = await enqueueBackgroundJob({ jobType: 'demo.signal' });

    await worker.tick();

    expect(observed).toBeInstanceOf(AbortSignal);
    expect(observed?.aborted).toBe(false);
    expect((await getBackgroundJob(job.id))?.status).toBe('completed');
    expect(BACKGROUND_JOB_LONG_RUNNING_LEASE_MS).toBeGreaterThanOrEqual(5 * 60_000);
  });

  test('NonRetryableBackgroundJobError 直接落 failed，不消耗剩余尝试次数', async () => {
    const worker = new BackgroundJobWorker({ workerId: WORKER, tickMs: 60_000 }).register(
      'demo.permanent',
      async () => {
        throw new NonRetryableBackgroundJobError(new Error('business terminal'));
      }
    );
    const job = await enqueueBackgroundJob({ jobType: 'demo.permanent', maxAttempts: 5 });

    await worker.tick();

    const row = await getBackgroundJob(job.id);
    expect(row?.status).toBe('failed');
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toBe('business terminal');
  });

  test('无 handler 的 worker 不启动定时器', () => {
    const worker = new BackgroundJobWorker({ tickMs: 10 });
    expect(worker.hasHandlers()).toBe(false);
    worker.start();
    expect(worker.registeredJobTypes()).toEqual([]);
  });

  test('includeJobTypes 泳道只抢自己的 jobType', async () => {
    const seen: string[] = [];
    const followup = new BackgroundJobWorker({
      workerId: 'followup-worker',
      tickMs: 60_000,
      includeJobTypes: ['demo.followup'],
    }).register('demo.followup', async () => {
      seen.push('followup');
    });

    const mainJob = await enqueueBackgroundJob({ jobType: 'demo.main' });
    const followupJob = await enqueueBackgroundJob({ jobType: 'demo.followup' });

    await followup.tick();

    expect(seen).toEqual(['followup']);
    expect((await getBackgroundJob(mainJob.id))?.status).toBe('pending');
    expect((await getBackgroundJob(followupJob.id))?.status).toBe('completed');
  });

  test('excludeJobTypes 主泳道跳过课后跟进任务', async () => {
    const seen: string[] = [];
    const main = new BackgroundJobWorker({
      workerId: 'main-worker',
      tickMs: 60_000,
      excludeJobTypes: ['demo.followup'],
    }).register('demo.main', async () => {
      seen.push('main');
    }).register('demo.followup', async () => {
      seen.push('followup');
    });

    const followupJob = await enqueueBackgroundJob({ jobType: 'demo.followup' });
    const mainJob = await enqueueBackgroundJob({ jobType: 'demo.main' });

    await main.tick();

    expect(seen).toEqual(['main']);
    expect((await getBackgroundJob(followupJob.id))?.status).toBe('pending');
    expect((await getBackgroundJob(mainJob.id))?.status).toBe('completed');
  });
});
