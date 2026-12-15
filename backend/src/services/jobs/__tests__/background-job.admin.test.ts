/**
 * 管理端后台任务队列运维的 service 语义（审计 B-07）：
 * - list：筛选/limit 夹取/状态计数缺省归零/不返回 payloadJson；
 * - requeue：只允许 failed/cancelled；重置 attempts 与租约/错误字段；CAS 落败或非可重排状态返回 not_requeueable。
 */
export {};

const mockFindMany = jest.fn();
const mockGroupBy = jest.fn();
const mockFindUnique = jest.fn();
const mockUpdateMany = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    background_jobs: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
      groupBy: (...args: unknown[]) => mockGroupBy(...args),
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
  },
}));

const { listBackgroundJobs, requeueBackgroundJob } = require('../background-job.service') as typeof import('../background-job.service');

beforeEach(() => {
  mockFindMany.mockReset();
  mockGroupBy.mockReset();
  mockFindUnique.mockReset();
  mockUpdateMany.mockReset();
});

describe('listBackgroundJobs', () => {
  it('按状态/类型筛选，limit 夹取到 200，计数缺省归零', async () => {
    mockFindMany.mockResolvedValue([{ id: 'j1', status: 'failed', jobType: 'path.stage-design', lastError: 'boom' }]);
    mockGroupBy.mockResolvedValue([
      { status: 'failed', _count: { _all: 2 } },
      { status: 'pending', _count: { _all: 1 } },
    ]);
    const result = await listBackgroundJobs({ status: 'failed', jobType: 'path.stage-design', limit: 500 });
    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'failed', jobType: 'path.stage-design' },
      take: 200,
    }));
    expect(result.limit).toBe(200);
    expect(result.counts).toEqual({ pending: 1, running: 0, completed: 0, failed: 2, cancelled: 0 });
    expect(result.items).toHaveLength(1);
  });

  it('无筛选时默认 limit=50、where 为空对象', async () => {
    mockFindMany.mockResolvedValue([]);
    mockGroupBy.mockResolvedValue([]);
    const result = await listBackgroundJobs();
    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: {}, take: 50 }));
    expect(result.counts).toEqual({ pending: 0, running: 0, completed: 0, failed: 0, cancelled: 0 });
    expect(result.items).toEqual([]);
  });
});

describe('requeueBackgroundJob', () => {
  it('failed 行重排：attempts 归零、清 lastError/租约/完成时间、nextRunAt=now', async () => {
    const now = new Date('2026-12-16T00:00:00.000Z');
    mockFindUnique
      .mockResolvedValueOnce({ id: 'j1', status: 'failed' })
      .mockResolvedValueOnce({ id: 'j1', status: 'pending', attempts: 0 });
    mockUpdateMany.mockResolvedValue({ count: 1 });
    const result = await requeueBackgroundJob('j1', now);
    expect(result).toMatchObject({ ok: true, job: { id: 'j1', status: 'pending', attempts: 0 } });
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: 'j1', status: 'failed' },
      data: expect.objectContaining({
        status: 'pending',
        attempts: 0,
        nextRunAt: now,
        lockedUntil: null,
        lockOwner: null,
        heartbeatAt: null,
        lastError: null,
        startedAt: null,
        finishedAt: null,
      }),
    });
  });

  it('cancelled 行也允许重排', async () => {
    mockFindUnique
      .mockResolvedValueOnce({ id: 'j2', status: 'cancelled' })
      .mockResolvedValueOnce({ id: 'j2', status: 'pending' });
    mockUpdateMany.mockResolvedValue({ count: 1 });
    await expect(requeueBackgroundJob('j2')).resolves.toMatchObject({ ok: true });
    expect(mockUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'j2', status: 'cancelled' } }));
  });

  it('running / pending / completed 拒绝重排，不做任何写入', async () => {
    for (const status of ['running', 'pending', 'completed']) {
      mockFindUnique.mockReset();
      mockFindUnique.mockResolvedValueOnce({ id: 'j3', status });
      await expect(requeueBackgroundJob('j3')).resolves.toEqual({ ok: false, reason: 'not_requeueable', status });
      expect(mockUpdateMany).not.toHaveBeenCalled();
    }
  });

  it('任务不存在 → not_found（不写入）', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    await expect(requeueBackgroundJob('missing')).resolves.toEqual({ ok: false, reason: 'not_found' });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it('CAS 落败（并发被 worker/他处改状态）→ not_requeueable', async () => {
    mockFindUnique
      .mockResolvedValueOnce({ id: 'j4', status: 'failed' })
      .mockResolvedValueOnce(null);
    mockUpdateMany.mockResolvedValue({ count: 0 });
    await expect(requeueBackgroundJob('j4')).resolves.toMatchObject({ ok: false, reason: 'not_requeueable' });
  });
});
