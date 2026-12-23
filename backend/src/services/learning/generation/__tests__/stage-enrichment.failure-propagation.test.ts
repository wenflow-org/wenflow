/**
 * P0-2 回归：enrich 失败落库后必须 rethrow，让 durable 队列把 job 判失败/重试，
 * 而不是吞掉异常让 handler 正常返回 → background_jobs 落 completed。
 * fenced 迟到失败仍保持 return（run 已被接管，不应误伤新 run）。
 */
const mockFailGenerationRun = jest.fn(async (..._args: unknown[]) => true);
const mockUpdatePathGenerationStatus = jest.fn(async (..._args: unknown[]) => undefined);
const mockGetActiveGenerationRun = jest.fn(async (..._args: unknown[]) => ({ id: 'run-1', phase: 'stageDesign', status: 'processing' }));
const mockAssertGenerationRunFence = jest.fn(async (..._args: unknown[]) => undefined);
const mockAssertPathMutationSafe = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../config/database', () => ({
  __esModule: true,
  default: {
    learning_paths: { findUnique: jest.fn(), findMany: jest.fn() },
    path_generation_runs: { findFirst: jest.fn(), findMany: jest.fn() },
    path_generation_stage_items: { deleteMany: jest.fn(), updateMany: jest.fn() },
    milestones: { findMany: jest.fn(), findUnique: jest.fn() },
  },
}));
jest.mock('../run-lifecycle', () => ({
  __esModule: true,
  getActiveGenerationRun: (...args: unknown[]) => mockGetActiveGenerationRun(...args),
  claimQueuedGenerationRun: jest.fn(async () => null),
  failGenerationRun: (...args: unknown[]) => mockFailGenerationRun(...args),
  heartbeatGenerationRun: jest.fn(async () => undefined),
  recordPathGenerationStageLog: jest.fn(async () => undefined),
  restorePathAfterMutationConflict: jest.fn(async () => undefined),
  restorePathStatusAfterRunSettled: jest.fn(async () => undefined),
  startGenerationHeartbeat: jest.fn(() => () => undefined),
  updatePathGenerationStatus: (...args: unknown[]) => mockUpdatePathGenerationStatus(...args),
  createGenerationId: jest.fn(() => 'pgr_test'),
}));
jest.mock('../../path-generation-status', () => {
  const actual = jest.requireActual('../../path-generation-status');
  return {
    ...actual,
    assertGenerationRunFence: (...args: unknown[]) => mockAssertGenerationRunFence(...args),
  };
});
jest.mock('../../path-mutation-safety', () => {
  const actual = jest.requireActual('../../path-mutation-safety');
  return {
    ...actual,
    assertPathMutationSafe: (...args: unknown[]) => mockAssertPathMutationSafe(...args),
  };
});
jest.mock('../generation-request-context', () => ({
  __esModule: true,
  runWithPathGenerationContext: (_context: unknown, fn: () => unknown) => fn(),
}));

import { enrichLearningPathWithAnderson } from '../stage-enrichment';

const DATA = { userId: 'user-1', description: '目标' } as never;

describe('P0-2：stage-enrichment 失败不再被吞', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetActiveGenerationRun.mockResolvedValue({ id: 'run-1', phase: 'stageDesign', status: 'processing' });
    mockAssertGenerationRunFence.mockResolvedValue(undefined);
    mockAssertPathMutationSafe.mockResolvedValue(undefined);
    mockUpdatePathGenerationStatus.mockResolvedValue(undefined);
    mockFailGenerationRun.mockResolvedValue(true);
  });

  it('业务失败先落 failed 终态，再 rethrow 原始错误（handler 不会把它当成功）', async () => {
    mockAssertPathMutationSafe.mockRejectedValueOnce(new Error('PATH_STAGE_DESIGN_BOOM'));

    await expect(
      enrichLearningPathWithAnderson('lp-1', 'run-1', DATA, null, { progressive: true })
    ).rejects.toThrow('PATH_STAGE_DESIGN_BOOM');

    expect(mockUpdatePathGenerationStatus).toHaveBeenCalledWith(
      'lp-1',
      expect.objectContaining({ stageDesign: 'failed' }),
      'run-1'
    );
    expect(mockFailGenerationRun).toHaveBeenCalledWith(
      'lp-1', 'run-1', expect.any(Error), 'PATH_ENRICHMENT_FAILED', 'stageDesign', 'active'
    );
  });

  it('GENERATION_RUN_FENCED（run 已被新 run 接管）仍 return，不误报失败', async () => {
    mockAssertGenerationRunFence.mockRejectedValueOnce(new Error('GENERATION_RUN_FENCED'));

    await expect(
      enrichLearningPathWithAnderson('lp-1', 'run-1', DATA, null, { progressive: true })
    ).resolves.toBeUndefined();
    expect(mockFailGenerationRun).not.toHaveBeenCalled();
  });
});
