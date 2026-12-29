import fs from 'fs';
import path from 'path';

/**
 * `teaching.material-supplement` 由进程内 runBackgroundTask 迁入 durable 队列（Phase 2.4）。
 *
 * 语义约束：采集/回写失败必须 fail-open（只 warn、正常返回），不得让队列重试或落 failed 告警；
 * 同一回合请求用 sessionId + requestedAt 去重，只采集一次。
 */

const mockFetchSupplementMaterial = jest.fn();
const mockPatchSessionSupplementMaterial = jest.fn();
const mockEnqueueBackgroundJob = jest.fn();
const mockCaptureBackgroundJobContext = jest.fn(() => ({
  userId: 'user-1',
  sessionId: 'session-1',
}));
const mockRegisterBackgroundJobHandler = jest.fn();
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

jest.mock('../../../../utils/logger', () => ({ logger: mockLogger }));
jest.mock('../../background-job.service', () => ({
  enqueueBackgroundJob: (...args: unknown[]) => mockEnqueueBackgroundJob(...args),
}));
jest.mock('../../background-job.context', () => ({
  captureBackgroundJobContext: () => mockCaptureBackgroundJobContext(),
  runWithBackgroundJobContext: (_context: unknown, fn: () => Promise<unknown>) => fn(),
}));
jest.mock('../../background-job.worker', () => ({
  registerBackgroundJobHandler: (...args: unknown[]) => mockRegisterBackgroundJobHandler(...args),
}));
jest.mock('../../../ai-teaching/teaching-supplement.service', () => ({
  fetchSupplementMaterial: (...args: unknown[]) => mockFetchSupplementMaterial(...args),
}));
jest.mock('../../../ai-teaching/TeachingSessionRepository', () => ({
  teachingSessionRepository: {
    patchSessionSupplementMaterial: (...args: unknown[]) =>
      mockPatchSessionSupplementMaterial(...args),
  },
}));

import {
  TEACHING_MATERIAL_SUPPLEMENT_JOB_TYPE,
  enqueueTeachingMaterialSupplementJob,
  handleTeachingMaterialSupplement,
  registerTeachingMaterialBackgroundJobHandlers,
  type TeachingMaterialSupplementJobPayload,
} from '../teaching-material.jobs';

const PAYLOAD: TeachingMaterialSupplementJobPayload = {
  sessionId: 'session-1',
  userId: 'user-1',
  topic: 'TIA',
  query: 'TIA 分值',
  requestedAt: '2026-12-14T08:00:00.000Z',
  context: { userId: 'user-1', sessionId: 'session-1' },
};

const CONTEXT = {
  jobId: 'job-1',
  jobType: TEACHING_MATERIAL_SUPPLEMENT_JOB_TYPE,
  attempts: 1,
  maxAttempts: 1,
  workerId: 'worker-1',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockCaptureBackgroundJobContext.mockReturnValue({ userId: 'user-1', sessionId: 'session-1' });
});

describe('handleTeachingMaterialSupplement', () => {
  it('采集成功 → 按 requestedAt 回写槽位', async () => {
    mockFetchSupplementMaterial.mockResolvedValue({
      ok: true,
      materialId: 'material-1',
      sourceUrl: 'https://example.com/a',
    });
    mockPatchSessionSupplementMaterial.mockResolvedValue(true);

    await expect(handleTeachingMaterialSupplement(PAYLOAD, CONTEXT)).resolves.toBeUndefined();

    expect(mockFetchSupplementMaterial).toHaveBeenCalledWith('user-1', 'TIA', 'TIA 分值');
    expect(mockPatchSessionSupplementMaterial).toHaveBeenCalledWith(
      'session-1',
      { requestedAt: PAYLOAD.requestedAt },
      { materialId: 'material-1', sourceUrl: 'https://example.com/a' }
    );
    expect(mockLogger.info).toHaveBeenCalledWith(
      '[AITeaching] 补充材料已入库并回写槽位',
      expect.objectContaining({ sessionId: 'session-1', materialId: 'material-1', written: true })
    );
  });

  it('采集失败 → fail-open：不抛错、不回写、只告警', async () => {
    mockFetchSupplementMaterial.mockResolvedValue({ ok: false, error: 'no-search-results' });

    await expect(handleTeachingMaterialSupplement(PAYLOAD, CONTEXT)).resolves.toBeUndefined();

    expect(mockPatchSessionSupplementMaterial).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[AITeaching] 教师补充资料采集失败（fail-open，槽位靠轮次超时过期）',
      expect.objectContaining({ sessionId: 'session-1', error: 'no-search-results' })
    );
  });

  it('回写失败 → fail-open：只告警并正常返回', async () => {
    mockFetchSupplementMaterial.mockResolvedValue({ ok: true, materialId: 'material-1' });
    mockPatchSessionSupplementMaterial.mockRejectedValue(new Error('db busy'));

    await expect(handleTeachingMaterialSupplement(PAYLOAD, CONTEXT)).resolves.toBeUndefined();

    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[AITeaching] 补充材料槽位回写失败（fail-open，晋升退回标题匹配）',
      expect.objectContaining({ sessionId: 'session-1', error: 'db busy' })
    );
    expect(mockLogger.info).toHaveBeenCalledWith(
      '[AITeaching] 补充材料已入库并回写槽位',
      expect.objectContaining({ written: false })
    );
  });

  it('采集链意外抛错 → fail-open：只告警并正常返回', async () => {
    mockFetchSupplementMaterial.mockRejectedValue(new Error('unexpected'));

    await expect(handleTeachingMaterialSupplement(PAYLOAD, CONTEXT)).resolves.toBeUndefined();

    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[AITeaching] 补充材料后台任务异常（fail-open，不重试）',
      expect.objectContaining({ sessionId: 'session-1', error: 'unexpected' })
    );
  });

  it('D4-05：signal 已 aborted → 不采集、不回写槽位，抛 AbortError', async () => {
    const controller = new AbortController();
    controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));

    await expect(
      handleTeachingMaterialSupplement(PAYLOAD, { ...CONTEXT, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockFetchSupplementMaterial).not.toHaveBeenCalled();
    expect(mockPatchSessionSupplementMaterial).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('D4-05：采集期间租约丢失 → 采集返回后写槽位前中止，不回写且抛 AbortError', async () => {
    const controller = new AbortController();
    mockFetchSupplementMaterial.mockImplementation(async () => {
      controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));
      return { ok: true, materialId: 'material-1', sourceUrl: 'https://example.com/a' };
    });

    await expect(
      handleTeachingMaterialSupplement(PAYLOAD, { ...CONTEXT, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockFetchSupplementMaterial).toHaveBeenCalledTimes(1);
    expect(mockPatchSessionSupplementMaterial).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });
});

describe('enqueueTeachingMaterialSupplementJob', () => {
  it('入队 durable 任务：maxAttempts=1，dedupeKey=sessionId+requestedAt，payload 带追踪上下文', async () => {
    mockEnqueueBackgroundJob.mockResolvedValue({ id: 'job-1' });

    await enqueueTeachingMaterialSupplementJob({
      sessionId: 'session-1',
      userId: 'user-1',
      topic: 'TIA',
      query: 'TIA 分值',
      requestedAt: PAYLOAD.requestedAt,
    });

    expect(mockEnqueueBackgroundJob).toHaveBeenCalledWith({
      jobType: TEACHING_MATERIAL_SUPPLEMENT_JOB_TYPE,
      payload: {
        sessionId: 'session-1',
        userId: 'user-1',
        topic: 'TIA',
        query: 'TIA 分值',
        requestedAt: PAYLOAD.requestedAt,
        context: { userId: 'user-1', sessionId: 'session-1' },
      },
      dedupeKey: 'session-1:2026-12-14T08:00:00.000Z',
      maxAttempts: 1,
    });
  });
});

describe('注册与触发点接线', () => {
  it('注册 handler', () => {
    registerTeachingMaterialBackgroundJobHandlers();
    expect(mockRegisterBackgroundJobHandler).toHaveBeenCalledWith(
      TEACHING_MATERIAL_SUPPLEMENT_JOB_TYPE,
      handleTeachingMaterialSupplement
    );
  });

  it('schedulers 在 worker.start 之前完成注册', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', '..', 'bootstrap', 'schedulers.ts'),
      'utf-8'
    );
    const registerAt = source.indexOf('registerTeachingMaterialBackgroundJobHandlers()');
    const startAt = source.indexOf('backgroundJobWorker.start()');
    expect(registerAt).toBeGreaterThan(-1);
    expect(startAt).toBeGreaterThan(-1);
    expect(registerAt).toBeLessThan(startAt);
  });

  it('回合提交改用 enqueue，不再走进程内 runBackgroundTask', () => {
    // Phase 3.2.2：补充槽/turnState 装配拆到 teaching-turn-engine.commit-state.ts；
    // 源码守卫合并读取入口与阶段模块，守卫目标（持久队列而非进程内后台任务）不变。
    const source = [
      fs.readFileSync(
        path.join(
          __dirname,
          '..',
          '..',
          '..',
          'ai-teaching',
          'teaching-turn-engine.commit.ts'
        ),
        'utf-8'
      ),
      fs.readFileSync(
        path.join(
          __dirname,
          '..',
          '..',
          '..',
          'ai-teaching',
          'teaching-turn-engine.commit-state.ts'
        ),
        'utf-8'
      ),
    ].join('\n');
    expect(source).toContain('enqueueTeachingMaterialSupplementJob({');
    expect(source).not.toContain("runBackgroundTask('teaching.material-supplement'");
  });
});
