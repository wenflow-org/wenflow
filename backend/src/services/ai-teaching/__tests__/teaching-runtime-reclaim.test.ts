/**
 * 重启在途操作回收（2026-12-14）：验证只回收「启动前」的 processing 行，
 * 不误伤启动后新到的回合（updatedAt >= bootAt），且三张表用同一事务清理。
 */
jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../utils/with-transaction', () => ({ withTransaction: jest.fn() }));

import { withTransaction } from '../../../utils/with-transaction';
import { reclaimOrphanedTeachingOperations } from '../teaching-runtime-reclaim.service';

describe('reclaimOrphanedTeachingOperations', () => {
  const bootAt = new Date('2026-12-14T06:10:00.000Z');
  const tx = {
    teaching_message_operations: { updateMany: jest.fn() },
    session_finalization_operations: { updateMany: jest.fn() },
    teaching_sessions: { updateMany: jest.fn() },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (withTransaction as jest.Mock).mockImplementation(async (fn: (txArg: typeof tx) => unknown) => fn(tx));
    tx.teaching_message_operations.updateMany.mockResolvedValue({ count: 2 });
    tx.session_finalization_operations.updateMany.mockResolvedValue({ count: 1 });
    tx.teaching_sessions.updateMany.mockResolvedValue({ count: 3 });
  });

  it('只回收 updatedAt < bootAt 的 processing 行，并清掉旧会话租约', async () => {
    const result = await reclaimOrphanedTeachingOperations(bootAt);

    expect(tx.teaching_message_operations.updateMany).toHaveBeenCalledWith({
      where: { status: 'processing', updatedAt: { lt: bootAt } },
      data: expect.objectContaining({ status: 'failed', errorCode: 'PROCESS_RESTARTED' }),
    });
    expect(tx.session_finalization_operations.updateMany).toHaveBeenCalledWith({
      where: { status: 'processing', updatedAt: { lt: bootAt } },
      data: expect.objectContaining({ status: 'failed', errorCode: 'PROCESS_RESTARTED', retryable: true }),
    });
    expect(tx.teaching_sessions.updateMany).toHaveBeenCalledWith({
      where: { operationId: { not: null }, updatedAt: { lt: bootAt } },
      data: { operationId: null, operationKind: null, operationLeaseExpiresAt: null },
    });
    expect(result).toEqual({ operations: 2, finalizations: 1, sessions: 3 });
  });

  it('启动后新到的操作（updatedAt >= bootAt）不进入回收条件', async () => {
    await reclaimOrphanedTeachingOperations(bootAt);
    const now = new Date();
    expect(bootAt.getTime()).toBeLessThan(now.getTime());
    // 三个 updateMany 都以 bootAt 为硬上限，没有「无条件清 processing」的路径
    for (const call of [
      tx.teaching_message_operations.updateMany.mock.calls[0][0],
      tx.session_finalization_operations.updateMany.mock.calls[0][0],
      tx.teaching_sessions.updateMany.mock.calls[0][0],
    ]) {
      expect(call.where.updatedAt).toEqual({ lt: bootAt });
    }
  });
});
