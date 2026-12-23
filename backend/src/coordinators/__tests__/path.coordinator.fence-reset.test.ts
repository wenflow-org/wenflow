import { resetGenerationRunFenceForRetry } from '../../services/learning/generation/run-lifecycle';
import prisma from '../../config/database';

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops.map((op: unknown) => op))),
    learning_paths: { updateMany: jest.fn(async (args: unknown) => ({ count: 1 })) },
    path_generation_runs: { updateMany: jest.fn(async (args: unknown) => ({ count: 1 })) },
  },
}));
jest.mock('../../config/telemetry-database', () => ({ __esModule: true, default: {} }));
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

/**
 * 瞬态重试的围栏解除（修复批 35-①，u19 reeval29 快败实证）：首次瞬态失败把
 * path_generation_runs 行写成 failed 终态后，重试在 normalize 处被自家围栏
 * 拦死（GENERATION_RUN_FENCED）——批 11-① 的重试对该失败族结构性失效。
 * Phase 2.4 起该复位由 durable 队列 handler 调用（重试 attempts>1），实现下沉到
 * run-lifecycle：重试前复位行状态（processing + active 指针回挂）。
 */
describe('resetGenerationRunFenceForRetry（瞬态重试围栏解除）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('失败终态行复位：status→processing + 清错误字段 + active 指针回挂', async () => {
    await resetGenerationRunFenceForRetry('lp_1', 'run_1');

    const runsOp = (prisma.path_generation_runs.updateMany as jest.Mock).mock.calls[0][0];
    expect(runsOp.where).toEqual({ id: 'run_1', learningPathId: 'lp_1', status: 'failed' });
    expect(runsOp.data).toEqual(expect.objectContaining({ status: 'processing', finishedAt: null, errorCode: null, errorMessage: null }));
    const pathsOp = (prisma.learning_paths.updateMany as jest.Mock).mock.calls[0][0];
    expect(pathsOp.where).toEqual({ id: 'lp_1', activeGenerationRunId: null });
    expect(pathsOp.data).toEqual({ activeGenerationRunId: 'run_1' });
  });

  it('复位失败（DB 错误）→ 返回 false（由调用方决定是否退避重试）', async () => {
    (prisma.$transaction as jest.Mock).mockRejectedValueOnce(new Error('db busy'));
    await expect(resetGenerationRunFenceForRetry('lp_1', 'run_1')).resolves.toBe(false);
  });
});
