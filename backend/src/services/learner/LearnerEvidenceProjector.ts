import prisma from '../../config/database';
import { withTransaction } from '../../utils/with-transaction';
import type { DurableDomainEvent } from '../../events/contracts';

const CONSUMER_ID = 'learner-evidence-projector-v1';

/** 事件载荷为 Record<string, unknown>：精确收窄到 string | null，保持空串/缺失回落 null 的既有语义 */
function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function projectionKey(event: DurableDomainEvent): string {
  return event.userId ? `learner:${event.userId}:events` : `aggregate:${event.aggregateType}:${event.aggregateId}`;
}

export class LearnerEvidenceProjector {
  async handle(event: DurableDomainEvent): Promise<void> {
    if (!event.userId) return;
    // 收窄后的 userId 落到局部常量：event.userId 的类型收窄进不了下方的事务回调
    const userId = event.userId;

    await withTransaction(async (tx) => {
      const consumed = await tx.domain_event_inbox.findUnique({
        where: { consumerId_eventId: { consumerId: CONSUMER_ID, eventId: event.id } }
      });
      if (consumed) return;

      const data = event.data || {};
      await tx.learner_evidence.create({
        data: {
          id: `lev_${event.id}`,
          eventId: event.id,
          evidenceKey: event.type,
          userId: userId,
          pathId: stringOrNull(data.pathId),
          milestoneId: stringOrNull(data.milestoneId),
          taskId: stringOrNull(data.taskId),
          sessionId: stringOrNull(data.sessionId),
          evidenceType: event.type,
          payload: JSON.stringify(data),
          confidence: typeof data.confidence === 'number' ? data.confidence : 1,
          occurredAt: event.occurredAt
        }
      });

      const key = projectionKey(event);
      const existing = await tx.learner_projections.findUnique({ where: { projectionKey: key } });
      const payload = existing ? JSON.parse(existing.payload || '{}') : { eventCounts: {}, latest: {} };
      payload.eventCounts[event.type] = (payload.eventCounts[event.type] || 0) + 1;
      payload.latest[event.type] = { eventId: event.id, occurredAt: event.occurredAt.toISOString(), data };

      await tx.learner_projections.upsert({
        where: { projectionKey: key },
        create: {
          id: `lpr_${userId}_events`,
          projectionKey: key,
          userId: userId,
          scope: 'events',
          pathId: stringOrNull(data.pathId),
          version: 1,
          payload: JSON.stringify(payload),
          lastEventId: event.id,
          lastEventAt: event.occurredAt,
          generatedAt: new Date()
        },
        update: {
          version: { increment: 1 },
          payload: JSON.stringify(payload),
          lastEventId: event.id,
          lastEventAt: event.occurredAt,
          generatedAt: new Date()
        }
      });

      await tx.domain_event_inbox.create({
        data: {
          id: `inbox_${CONSUMER_ID}_${event.id}`,
          consumerId: CONSUMER_ID,
          eventId: event.id
        }
      });
    }, { label: 'learner.learner-evidence-projector' });
  }
}

export const learnerEvidenceProjector = new LearnerEvidenceProjector();
