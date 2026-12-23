/**
 * 进程重启后的教学在途操作回收（2026-12-14）。
 *
 * 现象：开发态热重启/崩溃会直接杀死正在跑的回合，但 Redis 之外的持久账本
 * （`teaching_message_operations`）里那一行仍是 `processing`：
 * - 同 key 重试按 15 分钟 inflight TTL 被拒（409 TEACHING_MESSAGE_IN_FLIGHT）；
 * - 会话行上的 operation 租约还要再占 2 分钟（TEACHING_SESSION_BUSY）。
 * 用户看到的就是「这次回复失败了」，点重试也一直失败。
 *
 * 单实例锁（按主库路径）保证重启后库里不存在另一个进程仍在执行的操作，
 * 因此启动时可以把旧行一次性标 failed / 清租约，让同 key 重试立即接管，
 * 而不是干等 TTL。
 *
 * 只回收 `updatedAt < bootAt` 的行：端口已绑定后才执行本回收，启动期间新到的
 * 请求（updatedAt >= bootAt）不会被误伤。finalization 账本同样处理，避免结课
 * 请求在重启后卡在「处理中」直到 3 分钟租约过期。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { withTransaction } from '../../utils/with-transaction';

/** 进程启动时刻（模块在 index.ts 最早期加载，早于任何 HTTP 请求） */
const PROCESS_BOOT_AT = new Date();

export interface OrphanedTeachingReclaimResult {
  operations: number;
  finalizations: number;
  sessions: number;
}

export async function reclaimOrphanedTeachingOperations(
  bootAt: Date = PROCESS_BOOT_AT,
): Promise<OrphanedTeachingReclaimResult> {
  const now = new Date();
  const result = await withTransaction(async (tx) => {
    // 回合账本：旧进程的 processing 行 → failed（同 key 重试走 takeover 分支）
    const operations = await tx.teaching_message_operations.updateMany({
      where: { status: 'processing', updatedAt: { lt: bootAt } },
      data: { status: 'failed', errorCode: 'PROCESS_RESTARTED', updatedAt: now },
    });
    // 结课账本：processing → failed（retryable，保留 requestHash 供同 key 重试）
    const finalizations = await tx.session_finalization_operations.updateMany({
      where: { status: 'processing', updatedAt: { lt: bootAt } },
      data: {
        status: 'failed',
        retryable: true,
        errorCode: 'PROCESS_RESTARTED',
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      },
    });
    // 会话行上的操作租约：只清旧进程留下的（updatedAt < bootAt），不动启动后的新 claim
    const sessions = await tx.teaching_sessions.updateMany({
      where: { operationId: { not: null }, updatedAt: { lt: bootAt } },
      data: { operationId: null, operationKind: null, operationLeaseExpiresAt: null },
    });
    return {
      operations: operations.count,
      finalizations: finalizations.count,
      sessions: sessions.count,
    };
  }, { label: 'teaching.reclaimOrphanedOperations' });

  if (result.operations || result.finalizations || result.sessions) {
    logger.warn('[teaching-reclaim] 已回收重启前的在途操作', {
      operations: result.operations,
      finalizations: result.finalizations,
      sessions: result.sessions,
    });
  }
  return result;
}

export default reclaimOrphanedTeachingOperations;
