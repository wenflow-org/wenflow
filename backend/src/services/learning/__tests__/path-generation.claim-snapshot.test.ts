/**
 * D2-04 回归：claimPathCoreGeneration 在认领 core run 时即落最小 inputSnapshot。
 * 此前快照只在后台 job 执行后才写；进程在「CAS 绑定成功 → job 启动」窗口崩溃时，
 * 租约恢复读到 inputSnapshot=null，canAutoReplace=false，不会自动重建。
 */
const mockCreateAndClaim = jest.fn();
const mockRunUpdateMany = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    path_generation_runs: { updateMany: (...args: unknown[]) => mockRunUpdateMany(...args) },
    learning_paths: { findUnique: jest.fn(), updateMany: jest.fn() },
  },
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../generation/run-lifecycle', () => ({
  __esModule: true,
  createAndClaimGenerationRun: (...args: unknown[]) => mockCreateAndClaim(...args),
  createGenerationId: jest.fn(() => 'run-generated'),
  failGenerationRun: jest.fn(),
  getActiveGenerationRun: jest.fn(),
  heartbeatGenerationRun: jest.fn(),
  recordPathGenerationStageLog: jest.fn(),
  restorePathAfterMutationConflict: jest.fn(),
  startGenerationHeartbeat: jest.fn(),
  updatePathGenerationStatus: jest.fn(),
}));

import { claimPathCoreGeneration } from '../generation/path-generation.core';

beforeEach(() => {
  jest.clearAllMocks();
  mockCreateAndClaim.mockResolvedValue({ id: 'run-1' });
  mockRunUpdateMany.mockResolvedValue({ count: 1 });
});

describe('D2-04 claimPathCoreGeneration 落最小 inputSnapshot', () => {
  it('认领 core run 后立即写入 sourceConversationId/userId/description/createdPlaceholder', async () => {
    const runId = await claimPathCoreGeneration('lp-1', null, {
      inputSnapshot: {
        sourceConversationId: 'conv-1',
        userId: 'user-1',
        description: '学会手冲咖啡',
        createdPlaceholder: true,
      },
    });

    expect(runId).toBe('run-1');
    expect(mockCreateAndClaim).toHaveBeenCalledWith('lp-1', 'core', 'core', 0, 'replace-path', null, {});
    expect(mockRunUpdateMany).toHaveBeenCalledWith({
      where: { id: 'run-1', learningPathId: 'lp-1', status: { in: ['queued', 'processing'] } },
      data: {
        inputSnapshot: JSON.stringify({
          sourceConversationId: 'conv-1',
          userId: 'user-1',
          description: '学会手冲咖啡',
          createdPlaceholder: true,
          deadline: null,
        }),
      },
    });
  });

  it('不传 inputSnapshot 时保持旧行为，不额外更新 run', async () => {
    await claimPathCoreGeneration('lp-1', 'prev-run', { allowCompleted: true });

    expect(mockRunUpdateMany).not.toHaveBeenCalled();
    expect(mockCreateAndClaim).toHaveBeenCalledWith('lp-1', 'core', 'core', 0, 'replace-path', 'prev-run', { allowCompleted: true });
  });
});
