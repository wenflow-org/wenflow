/**
 * 复习结果落库后的画像/快照可见性刷新。
 *
 * 与 `bootstrap/schedulers.ts` 的 `review:completed` 消费包装同源（#157）：
 * 清画像缓存 → 失效快照缓存/水位（并作废持久化快照投影）→ await 重算快照。
 *
 * 延迟保持探针的 intervention 分支直接调 `reviewCompletedConsumer.applyReview`，
 * 不经过 outbox worker 的注册包装，所以必须显式走同一套刷新——否则复习带来的
 * trace 变化要等 5min 内存 / 10min 持久化投影缓存窗口过去才在画像与首页可见。
 * 抽成独立模块是为了避免 retention-probe ↔ schedulers 的依赖方向，并让两边可共用同一口径。
 */
import { learnerProfileService } from './LearnerProfileService';
import { learnerSnapshotRefreshService } from './LearnerSnapshotRefreshService';

export interface ReviewResultRefreshInput {
  userId: string;
  /** 事件载荷里的路径（会话所属路径）；无路径 → 回落 global 作用域 */
  pathId?: string | null;
  /** 与复习事件同源的事件 id（用于快照投影事件去重） */
  eventId: string;
  occurredAt: Date;
}

export async function refreshLearnerViewsAfterReview(input: ReviewResultRefreshInput): Promise<void> {
  learnerProfileService.clear(input.userId);
  learnerSnapshotRefreshService.invalidate(input.userId);
  await learnerSnapshotRefreshService.refresh({
    userId: input.userId,
    pathId: input.pathId || undefined,
    scope: input.pathId ? 'path' : 'global',
    lastEventId: input.eventId,
    lastEventAt: input.occurredAt,
  });
}
