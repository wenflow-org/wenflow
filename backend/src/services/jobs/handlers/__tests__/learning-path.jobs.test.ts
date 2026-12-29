/**
 * P0-2 回归：学习路径阶段设计 job handler 不再把 enrich 失败当成功；
 * 重试（attempts>1）时复位同一 run 的围栏（仅在路径仍指向/空指针时），
 * 已被新 run 接管则不复位；stage-design-next 每次重试新建 run。
 */
const mockHandlers = new Map<string, (payload: unknown, job: unknown) => Promise<void>>();
const mockEnrich = jest.fn();
const mockBuildPrevious = jest.fn(async (..._args: unknown[]) => null);
const mockResetFence = jest.fn(async (..._args: unknown[]) => true);
const mockCreateRun = jest.fn(async (..._args: unknown[]) => ({ id: 'run-new' }));
const mockUpdateStatus = jest.fn(async (..._args: unknown[]) => undefined);
const mockPathFindUnique = jest.fn();
const mockReviewRefreshInBackground = jest.fn();

jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../config/database', () => ({
  __esModule: true,
  default: { learning_paths: { findUnique: (...args: unknown[]) => mockPathFindUnique(...args) } },
}));
jest.mock('../../background-job.worker', () => ({
  __esModule: true,
  registerBackgroundJobHandler: (jobType: string, handler: (payload: unknown, job: unknown) => Promise<void>) => {
    mockHandlers.set(jobType, handler);
  },
}));
jest.mock('../../background-job.context', () => ({
  __esModule: true,
  runWithBackgroundJobContext: (_context: unknown, fn: () => Promise<void>) => fn(),
}));
jest.mock('../../../learning/generation/stage-enrichment', () => ({
  __esModule: true,
  enrichLearningPathWithAnderson: (...args: unknown[]) => mockEnrich(...args),
}));
jest.mock('../../../learning/generation/progressive-design', () => ({
  __esModule: true,
  buildPreviousStageOutcome: (...args: unknown[]) => mockBuildPrevious(...args),
}));
jest.mock('../../../learning/generation/run-lifecycle', () => ({
  __esModule: true,
  resetGenerationRunFenceForRetry: (...args: unknown[]) => mockResetFence(...args),
  createAndClaimGenerationRun: (...args: unknown[]) => mockCreateRun(...args),
  updatePathGenerationStatus: (...args: unknown[]) => mockUpdateStatus(...args),
}));
jest.mock('../../../learner/LearnerStateReviewService', () => ({
  __esModule: true,
  learnerStateReviewService: { refreshInBackground: (...args: unknown[]) => mockReviewRefreshInBackground(...args) },
}));

import {
  registerLearningPathBackgroundJobHandlers,
  STAGE_DESIGN_NEXT_JOB_TYPE,
} from '../learning-path.jobs';
import { NonRetryableBackgroundJobError } from '../../background-job.service';
import { installLearningPathJobDependencies } from '../../../../bootstrap/learning-path-job-dependencies';

function job(jobType: string, attempts = 1, maxAttempts = 5) {
  return { jobId: 'job-1', jobType, attempts, maxAttempts, workerId: 'worker-1' };
}

function enrichmentPayload() {
  return { pathId: 'lp-1', runId: 'run-1', data: { userId: 'user-1', description: '目标' } };
}

describe('P0-2：learning-path job handler 失败/重试语义', () => {
  beforeAll(() => {
    // jobs 已改为依赖反转：handler 从 bootstrap 注入槽取 learning/learner 实现。
    // 本文件的 jest.mock 对 bootstrap 组合根 import 的同一模块同样生效。
    installLearningPathJobDependencies();
    registerLearningPathBackgroundJobHandlers();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    mockPathFindUnique.mockResolvedValue({ activeGenerationRunId: 'run-1' });
    mockEnrich.mockResolvedValue(undefined);
    mockCreateRun.mockResolvedValue({ id: 'run-new' });
    mockBuildPrevious.mockResolvedValue(null);
  });

  it('enrich 失败 → handler reject（不会让 worker 把任务标 completed）', async () => {
    mockEnrich.mockRejectedValueOnce(new Error('PATH_ENRICHMENT_FAILED'));
    const handler = mockHandlers.get('learning.path.stage-enrichment')!;
    expect(handler).toBeDefined();

    await expect(handler(enrichmentPayload(), job('learning.path.stage-enrichment', 1))).rejects.toThrow('PATH_ENRICHMENT_FAILED');
    expect(mockResetFence).not.toHaveBeenCalled();
  });

  it('attempts>1 且路径仍指向本 run → 先复位围栏再重跑，重试才能真正执行', async () => {
    const handler = mockHandlers.get('learning.path.stage-enrichment')!;
    await handler(enrichmentPayload(), job('learning.path.stage-enrichment', 2));

    expect(mockResetFence).toHaveBeenCalledWith('lp-1', 'run-1');
    expect(mockEnrich).toHaveBeenCalledTimes(1);
  });

  it('attempts>1 但复位失败（如 SQLite busy）→ handler 抛错交回队列退避重试，且不得继续 enrich', async () => {
    mockResetFence.mockResolvedValueOnce(false);
    const handler = mockHandlers.get('learning.path.stage-enrichment')!;

    await expect(handler(enrichmentPayload(), job('learning.path.stage-enrichment', 2)))
      .rejects.toThrow('GENERATION_RUN_FENCE_RESET_FAILED');
    expect(mockResetFence).toHaveBeenCalledWith('lp-1', 'run-1');
    expect(mockEnrich).not.toHaveBeenCalled();
  });

  it('attempts>1 但路径已被新 run 接管 → 不复位旧 run，让本次按迟到失败退出', async () => {
    mockPathFindUnique.mockResolvedValue({ activeGenerationRunId: 'run-newer' });
    const handler = mockHandlers.get('learning.path.stage-enrichment')!;
    await handler(enrichmentPayload(), job('learning.path.stage-enrichment', 2));

    expect(mockResetFence).not.toHaveBeenCalled();
    expect(mockEnrich).toHaveBeenCalledTimes(1);
  });

  it('options.previousStageOutcome 经 payload JSON 序列化后原样透传给 enrich', async () => {
    const handler = mockHandlers.get('learning.path.stage-enrichment')!;
    const previousStageOutcome = {
      source: 'learner-snapshot',
      previousStageNumber: 1,
      fragileConcepts: ['一次函数'],
      strugglingConcepts: [],
      prerequisiteGaps: [],
      stillLearning: [],
    };
    // 模拟 durable 队列：入队 JSON.stringify → 领取 JSON.parse
    const payload = JSON.parse(JSON.stringify({
      ...enrichmentPayload(),
      options: {
        appendOnly: true,
        progressive: true,
        restrictMilestoneIds: ['ms-2'],
        previousStageOutcome,
      },
    }));

    await handler(payload, job('learning.path.stage-enrichment', 1));

    expect(mockEnrich).toHaveBeenCalledWith(
      'lp-1', 'run-1', expect.any(Object), null,
      expect.objectContaining({
        appendOnly: true,
        progressive: true,
        restrictMilestoneIds: ['ms-2'],
        previousStageOutcome,
      }),
    );
  });

  it('确定性终止错误（PATH_APPEND_NO_EMPTY_STAGE）→ NonRetryableBackgroundJobError，不再空转 5 次', async () => {
    mockEnrich.mockRejectedValueOnce(new Error('PATH_APPEND_NO_EMPTY_STAGE'));
    const handler = mockHandlers.get('learning.path.stage-enrichment')!;

    const error = await handler(enrichmentPayload(), job('learning.path.stage-enrichment', 1)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NonRetryableBackgroundJobError);
    expect((error as Error).message).toContain('PATH_APPEND_NO_EMPTY_STAGE');
  });

  it('stage-design-next 每次尝试新建 run；enrich 失败时 handler reject', async () => {
    mockPathFindUnique.mockResolvedValue({
      description: '目标',
      title: '目标',
      name: '目标',
      subject: '数学',
      userId: 'user-1',
      activeGenerationRunId: 'run-old',
    });
    mockEnrich.mockRejectedValueOnce(new Error('PATH_ENRICHMENT_FAILED'));
    const handler = mockHandlers.get(STAGE_DESIGN_NEXT_JOB_TYPE)!;
    expect(handler).toBeDefined();

    await expect(handler({
      pathId: 'lp-1',
      userId: 'user-1',
      nextMilestoneId: 'ms-2',
      nextStageNumber: 2,
      previousStageNumber: 1,
    }, job(STAGE_DESIGN_NEXT_JOB_TYPE, 1))).rejects.toThrow('PATH_ENRICHMENT_FAILED');

    expect(mockCreateRun).toHaveBeenCalledWith(
      'lp-1', 'stageDesign', 'stageDesign', 1, 'append-tasks', 'run-old', { milestoneIds: ['ms-2'] }
    );
    expect(mockEnrich).toHaveBeenCalledWith(
      'lp-1', 'run-new',
      expect.objectContaining({ userId: 'user-1', generationRunId: 'run-new' }),
      null,
      expect.objectContaining({ appendOnly: true, progressive: true, restrictMilestoneIds: ['ms-2'] }),
    );
    expect(mockReviewRefreshInBackground).not.toHaveBeenCalled();
  });

  it('stage-design-next 成功后入队状态评审刷新，补掉阶段切换时停在旧进度的 review', async () => {
    mockPathFindUnique.mockResolvedValue({
      description: '目标',
      title: '目标',
      name: '目标',
      subject: '数学',
      userId: 'user-1',
      activeGenerationRunId: 'run-old',
    });
    const handler = mockHandlers.get(STAGE_DESIGN_NEXT_JOB_TYPE)!;

    await handler({
      pathId: 'lp-1',
      userId: 'user-1',
      nextMilestoneId: 'ms-2',
      nextStageNumber: 2,
      previousStageNumber: 1,
    }, job(STAGE_DESIGN_NEXT_JOB_TYPE, 1));

    expect(mockReviewRefreshInBackground).toHaveBeenCalledWith('user-1', 'lp-1');
  });

  describe('D4-05：handler 消费 BackgroundJobContext.signal', () => {
    function abortedSignal(): AbortSignal {
      const controller = new AbortController();
      controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));
      return controller.signal;
    }

    it('signal 已 aborted → 阶段设计 handler 直接抛 AbortError，不复位围栏/不 enrich/不补刷 review', async () => {
      const handler = mockHandlers.get('learning.path.stage-enrichment')!;

      await expect(
        handler(enrichmentPayload(), { ...job('learning.path.stage-enrichment', 2), signal: abortedSignal() })
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(mockResetFence).not.toHaveBeenCalled();
      expect(mockEnrich).not.toHaveBeenCalled();
      expect(mockReviewRefreshInBackground).not.toHaveBeenCalled();
    });

    it('enrich 期间租约丢失（signal abort）→ 不补刷状态评审、AbortError 透传（不包成 NonRetryable）', async () => {
      const controller = new AbortController();
      mockEnrich.mockImplementationOnce(async () => {
        controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));
        throw Object.assign(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'), { name: 'AbortError' });
      });
      const handler = mockHandlers.get('learning.path.stage-enrichment')!;

      const error = await handler(
        enrichmentPayload(),
        { ...job('learning.path.stage-enrichment', 1), signal: controller.signal }
      ).catch((e: unknown) => e);
      expect(error).toMatchObject({ name: 'AbortError' });
      expect(error).not.toBeInstanceOf(NonRetryableBackgroundJobError);
      expect(mockReviewRefreshInBackground).not.toHaveBeenCalled();
    });

    it('signal 已 aborted → 下一阶段设计 handler 直接抛 AbortError，不创建 run/不写状态/不 enrich', async () => {
      mockPathFindUnique.mockResolvedValue({
        description: '目标',
        title: '目标',
        name: '目标',
        subject: '数学',
        userId: 'user-1',
        activeGenerationRunId: 'run-old',
      });
      const handler = mockHandlers.get(STAGE_DESIGN_NEXT_JOB_TYPE)!;

      await expect(handler({
        pathId: 'lp-1',
        userId: 'user-1',
        nextMilestoneId: 'ms-2',
        nextStageNumber: 2,
        previousStageNumber: 1,
      }, { ...job(STAGE_DESIGN_NEXT_JOB_TYPE, 1), signal: abortedSignal() })).rejects.toMatchObject({ name: 'AbortError' });

      expect(mockBuildPrevious).not.toHaveBeenCalled();
      expect(mockCreateRun).not.toHaveBeenCalled();
      expect(mockUpdateStatus).not.toHaveBeenCalled();
      expect(mockEnrich).not.toHaveBeenCalled();
      expect(mockReviewRefreshInBackground).not.toHaveBeenCalled();
    });
  });
});
