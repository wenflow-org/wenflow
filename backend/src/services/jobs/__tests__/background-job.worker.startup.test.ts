/**
 * P1-8：后台任务队列 worker 的启动顺序守卫。
 * - 不得在 startMaintenanceSchedulers 里提前启动（此时 Prompt/网关尚未初始化）；
 * - 由 startOutboxWorker（startup-sequence 在 initializeGateway 之后调用）统一启动。
 * 同时验证 BackgroundJobWorker 的 includeJobTypes 支持按环境动态解析（P1-9 的 worker 侧接线）。
 */
import * as fs from 'fs';
import * as path from 'path';

const mockClaimNextBackgroundJob = jest.fn();
const mockRecoverExpiredLeases = jest.fn();

jest.mock('../background-job.service', () => ({
  BACKGROUND_JOB_DEFAULT_LEASE_MS: 60_000,
  BACKGROUND_JOB_LONG_RUNNING_LEASE_MS: 5 * 60_000,
  NonRetryableBackgroundJobError: class NonRetryableBackgroundJobError extends Error {},
  claimNextBackgroundJob: (...args: unknown[]) => mockClaimNextBackgroundJob(...args),
  completeBackgroundJob: jest.fn(),
  failBackgroundJob: jest.fn(),
  failBackgroundJobPermanently: jest.fn(),
  heartbeatBackgroundJob: jest.fn().mockResolvedValue(true),
  parseBackgroundJobPayload: (raw: string) => JSON.parse(raw),
  recoverExpiredBackgroundJobLeases: (...args: unknown[]) => mockRecoverExpiredLeases(...args),
}));

import { BackgroundJobWorker } from '../background-job.worker';
import { resolveFollowupJobTypes } from '../background-job.lanes';

const SCHEDULERS = path.resolve(__dirname, '../../../bootstrap/schedulers.ts');
const WORKER_SOURCE = path.resolve(__dirname, '../background-job.worker.ts');

function functionSource(name: string): string {
  const source = fs.readFileSync(SCHEDULERS, 'utf8');
  const start = source.indexOf(`export function ${name}(`);
  if (start < 0) throw new Error(`schedulers.ts 找不到 export function ${name}(`);
  const nextExport = source.indexOf('\nexport ', start + 1);
  return source.slice(start, nextExport < 0 ? source.length : nextExport);
}

describe('后台任务队列 worker 启动顺序（P1-8）', () => {
  it('startMaintenanceSchedulers 不再启动队列 worker；startOutboxWorker 负责在网关初始化后启动', () => {
    const maintenance = functionSource('startMaintenanceSchedulers');
    expect(maintenance).not.toContain('backgroundJobWorker.start()');
    expect(maintenance).not.toContain('backgroundJobFollowupWorker.start()');

    const outbox = functionSource('startOutboxWorker');
    expect(outbox).toContain('startBackgroundJobWorkers()');

    const workers = functionSource('startBackgroundJobWorkers');
    expect(workers).toContain('backgroundJobWorker.start()');
    expect(workers).toContain('backgroundJobFollowupWorker.start()');
  });
});

describe('BackgroundJobWorker includeJobTypes 动态解析（P1-9 接线）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClaimNextBackgroundJob.mockResolvedValue(null);
    mockRecoverExpiredLeases.mockResolvedValue(0);
  });

  it('每个 tick 现算可领取 jobType（开关状态变化后下一轮即生效）', async () => {
    let allowed: string[] = ['retention-probe.schedule'];
    const worker = new BackgroundJobWorker({ includeJobTypes: () => allowed });

    await worker.tick();
    expect(mockClaimNextBackgroundJob).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobTypes: ['retention-probe.schedule'] }),
    );

    allowed = ['retention-probe.schedule', 'virtual-lab.story-chapter'];
    await worker.tick();
    expect(mockClaimNextBackgroundJob).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobTypes: ['retention-probe.schedule', 'virtual-lab.story-chapter'] }),
    );
  });
});

describe('P1-9 运行期开关与 handler 注册一致性', () => {
  const originalVirtualLab = process.env.ENABLE_VIRTUAL_LAB;
  beforeEach(() => {
    jest.clearAllMocks();
    mockClaimNextBackgroundJob.mockResolvedValue(null);
    mockRecoverExpiredLeases.mockResolvedValue(0);
    delete process.env.ENABLE_VIRTUAL_LAB;
  });
  afterEach(() => {
    if (originalVirtualLab === undefined) delete process.env.ENABLE_VIRTUAL_LAB;
    else process.env.ENABLE_VIRTUAL_LAB = originalVirtualLab;
  });

  it('只领取已注册 handler 的类型：运行期开/关都不会把未注册的 virtual-lab.* 领成 NO_HANDLER', async () => {
    const worker = new BackgroundJobWorker({
      includeJobTypes: () => resolveFollowupJobTypes(),
      filterJobTypesByRegisteredHandlers: true,
    });
    worker.register('retention-probe.schedule', async () => undefined);

    // 关闭态：开关过滤掉 VL；已注册的非 VL 类型正常领取
    process.env.ENABLE_VIRTUAL_LAB = 'false';
    await worker.tick();
    expect(mockClaimNextBackgroundJob).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobTypes: ['retention-probe.schedule'] }),
    );

    // 运行期开启但 VL handler 未注册（启动于关闭态）：交集后仍不领取，保留 pending
    process.env.ENABLE_VIRTUAL_LAB = 'true';
    await worker.tick();
    expect(mockClaimNextBackgroundJob).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobTypes: ['retention-probe.schedule'] }),
    );

    // 注册后才进入可领取范围；仍未注册的 admin-generate-story 继续排除
    worker.register('virtual-lab.story-chapter', async () => undefined);
    await worker.tick();
    const jobTypes = (mockClaimNextBackgroundJob.mock.calls.at(-1)?.[0] as { jobTypes: string[] }).jobTypes;
    expect(jobTypes).toEqual(expect.arrayContaining([
      'retention-probe.schedule',
      'virtual-lab.story-chapter',
    ]));
    expect(jobTypes).not.toContain('virtual-lab.admin-generate-story');
  });

  it('过滤后为空时显式传 []（配合 claimNextBackgroundJob 空数组=不领取任何类型，不能退化成全量）', async () => {
    process.env.ENABLE_VIRTUAL_LAB = 'false';
    const worker = new BackgroundJobWorker({
      includeJobTypes: () => resolveFollowupJobTypes(),
      filterJobTypesByRegisteredHandlers: true,
    });
    await worker.tick();
    expect(mockClaimNextBackgroundJob).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobTypes: [] }),
    );
  });

  it('followup worker 接线启用了 handler 交集过滤', () => {
    const source = fs.readFileSync(WORKER_SOURCE, 'utf8');
    expect(source).toContain('includeJobTypes: () => resolveFollowupJobTypes()');
    expect(source).toContain('filterJobTypesByRegisteredHandlers: true');
  });

  it('D4-05：followup 长任务泳道使用 5 分钟租约（心跳仍为 1/3）', () => {
    const source = fs.readFileSync(WORKER_SOURCE, 'utf8');
    expect(source).toContain('leaseMs: BACKGROUND_JOB_LONG_RUNNING_LEASE_MS');
  });
});
