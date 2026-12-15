import { createHash, randomUUID } from 'crypto';
import prisma from '../../config/database';
import { withTransaction } from '../../utils/with-transaction';
import { now as clockNow } from '../../core/clock';
import {
  commitTeachingMessages,
  hydrateTeachingSessionMessages,
  appendTeachingMessages,
  TeachingMessageBaseStaleError,
  type TeachingMessageStoreClient
} from './teaching-session-message-store';
import type { DurableDomainEvent } from '../../events/contracts';
import { enqueueDomainEvent } from '../../events/outbox.repository';
import {
  type FinalizeAction,
  getSessionFinalizationState,
  updateSessionFinalizationState
} from './SessionFinalizationPolicy';
import {
  FINALIZATION_LEASE_MS,
  FINALIZATION_LEASE_RENEW_MS,
  TEACHING_OPERATION_LEASE_MS,
  TEACHING_OPERATION_RENEW_MS,
} from '../../modules/virtual-lab/lease-protocol';
import { completeTeachingOperation } from './TeachingMessageIdempotencyService';
import { recordSessionEvent } from './session-events.service';
import type { AdvisoryResponseAction } from './ReplanAdvisoryService';

/**
 * 课堂操作租约（P2）：原为 30 分钟且无心跳——进程重启/请求挂起会把这个会话锁死很久
 * （实测 BUSY 卡住 10+ 分钟）。改为「短租期 + 心跳续租」：在途回合由
 * TeachingOperationLeaseGuard 每 30s 续一次，最长孤儿窗口从 30 分钟降到 2 分钟。
 *
 * #106：TTL/续租值的权威在 virtual-lab/lease-protocol.ts（本模块只转出，不再自定义字面量）。
 */
export {
  TEACHING_OPERATION_LEASE_MS,
  TEACHING_OPERATION_RENEW_MS,
  FINALIZATION_LEASE_MS,
  FINALIZATION_LEASE_RENEW_MS,
};
const RECOVERABLE_SESSION_STATUSES = ['active', 'paused', 'timeout'] as const;

import {
  TeachingSessionConflictError,
  FinalizationOperationError,
  isTeachingSessionConflictError,
  type TeachingSessionMessage,
  type TeachingImage,
  type TeachingDiagram,
  type TeachingFigure,
  type TeachingKnowledgePointState,
  type TeachingSessionRecord,
  type TeachingSessionOperationClaim,
  type TeachingLearningStateCommit,
  type TeachingFinalizationClaim,
  type CreateTeachingSessionInput,
  parseJsonSafe,
  mergeSupplementMaterialId,
  mapRecord,
  buildOpenKey,
  mapRecordHydrated,
  isUniqueConstraintError,
} from './teaching-session-repository.types';

interface FinalizationImplThis {
  getById(sessionId: string): Promise<TeachingSessionRecord | null>;
  claimFinalization(
    sessionId: string,
    action: FinalizeAction,
    idempotencyKey: string,
    requestHash: string,
    requestJson: string,
    expectedRevision?: number
  ): Promise<TeachingFinalizationClaim>;
  completeFinalizationStep(
    sessionId: string,
    idempotencyKey: string,
    leaseOwner: string,
    action: Exclude<FinalizeAction, 'end_only'>,
    result: Record<string, unknown>
  ): Promise<TeachingSessionRecord>;
}

export async function claimFinalizationImpl(
    sessionId: string,
    action: FinalizeAction,
    idempotencyKey: string,
    requestHash: string,
    requestJson: string,
    expectedRevision?: number
  ): Promise<TeachingFinalizationClaim> {
    const now = new Date();
    const leaseOwner = randomUUID();
    const leaseExpiresAt = new Date(now.getTime() + FINALIZATION_LEASE_MS);

    return withTransaction(async (tx) => {
      const currentRecord = await tx.teaching_sessions.findUnique({ where: { id: sessionId } });
      if (!currentRecord) throw new Error('会话不存在或已结束');
      const current = await mapRecordHydrated(currentRecord, { lazy: true, db: tx as unknown as TeachingMessageStoreClient });
      const existingOperation = await tx.session_finalization_operations.findUnique({
        where: { sessionId_idempotencyKey: { sessionId, idempotencyKey } }
      });
      if (
        existingOperation
        && (
          existingOperation.action !== action
          || existingOperation.requestHash !== requestHash
          || existingOperation.requestJson !== requestJson
        )
      ) {
        throw new FinalizationOperationError(
          'Idempotency-Key 已用于不同的课堂结束请求',
          'FINALIZATION_IDEMPOTENCY_KEY_REUSED',
          409,
          false,
          'conflict'
        );
      }
      if (existingOperation?.status === 'completed') {
        return {
          status: 'completed' as const,
          operationId: idempotencyKey,
          session: current,
          result: parseJsonSafe(existingOperation.resultJson, null)
        };
      }
      if (
        existingOperation?.status === 'processing'
        && existingOperation.leaseOwner
        && existingOperation.leaseExpiresAt
        && existingOperation.leaseExpiresAt > now
      ) {
        return { status: 'processing' as const, operationId: idempotencyKey, session: current };
      }
      if (existingOperation?.status === 'failed' && existingOperation.retryable === false) {
        throw new FinalizationOperationError(
          '相同课堂结束请求此前发生不可重试错误',
          existingOperation.errorCode || 'FINALIZATION_PREVIOUSLY_FAILED',
          409,
          false,
          'conflict'
        );
      }
      const currentFinalization = getSessionFinalizationState(current.teachingState);
      const step = action === 'complete_task'
        ? 'taskCompletion'
        : action === 'complete_review' ? 'reviewCompletion' : 'sessionClosure';
      // 收束完成的判据是状态机闭合（status==='completed'），不是 wrapup 是否落库：
      // 幽灵课按设计把 wrapup 留 NULL（teaching-session-lifecycle.ts 的非正常终态分支），
      // 若以 wrapup 为准，completed 的幽灵课会一直判成「没结束」→ 幂等重放落到
      // allowedStatuses 不含 completed 的 409 STATE_CHANGED（#239 的「此后无路」）。
      const stepCompleted = action === 'end_only'
        ? current.status === 'completed'
        : currentFinalization?.[step] === 'completed';
      if (stepCompleted) {
        if (!existingOperation) {
          await tx.session_finalization_operations.create({
            data: {
              sessionId,
              idempotencyKey,
              action,
              requestHash,
              requestJson,
              status: 'completed',
              attemptCount: 1,
              completedAt: current.endTime || now,
              updatedAt: now
            }
          });
        }
        return { status: 'completed' as const, operationId: idempotencyKey, session: current, result: null };
      }
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new TeachingSessionConflictError('课堂已在其他页面更新，请刷新后继续', 'TEACHING_SESSION_STALE');
      }

      const leaseActive = current.operationId
        && current.operationLeaseExpiresAt
        && current.operationLeaseExpiresAt > now;
      if (leaseActive) {
        if (!current.operationKind?.startsWith('finalize:')) {
          throw new TeachingSessionConflictError('课堂正在处理另一项操作，请稍后重试', 'TEACHING_SESSION_BUSY');
        }
        const activeOperation = await tx.session_finalization_operations.findFirst({
          where: { sessionId, leaseOwner: current.operationId, status: 'processing' }
        });
        return {
          status: 'processing' as const,
          operationId: activeOperation?.idempotencyKey || idempotencyKey,
          session: current
        };
      }
      const allowedStatuses = action === 'end_only'
        ? ['active', 'paused', 'timeout', 'finalizing', 'finalization_failed']
        : ['completed'];
      if (!allowedStatuses.includes(current.status)) {
        throw new TeachingSessionConflictError('当前课堂状态无法结束', 'TEACHING_SESSION_STATE_CHANGED');
      }

      // 与 stepCompleted 同口径：completed 即状态机闭合，wrapup 可为 NULL（幽灵课，#239）
      const baseTeachingState = !currentFinalization && current.status === 'completed'
        ? {
            ...(current.teachingState || {}),
            finalization: {
              sessionClosure: 'completed',
              taskCompletion: 'not_started',
              reviewCompletion: 'not_started',
              lastAction: 'end_only',
              lastOperationId: '',
              lastRequestedAt: current.updatedAt.toISOString(),
              lastCompletedAt: (current.endTime || current.updatedAt).toISOString()
            }
          }
        : current.teachingState;
      const nextTeachingState = updateSessionFinalizationState(
        baseTeachingState,
        action,
        idempotencyKey,
        step,
        'processing',
        { requestedAt: now.toISOString() }
      );

      if (existingOperation) {
        const reclaimed = await tx.session_finalization_operations.updateMany({
          where: {
            id: existingOperation.id,
            requestHash,
            OR: [
              { status: 'failed', retryable: { not: false } },
              { status: 'processing', leaseExpiresAt: { lte: now } },
              { status: 'processing', leaseExpiresAt: null }
            ]
          },
          data: {
            status: 'processing',
            leaseOwner,
            leaseExpiresAt,
            attemptCount: { increment: 1 },
            errorCode: null,
            retryable: null,
            resultJson: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now
          }
        });
        if (reclaimed.count !== 1) {
          throw new TeachingSessionConflictError('课堂结束操作已被其他请求接管', 'FINALIZATION_LEASE_LOST');
        }
      } else {
        await tx.session_finalization_operations.create({
          data: {
            sessionId,
            idempotencyKey,
            action,
            requestHash,
            requestJson,
            status: 'processing',
            leaseOwner,
            leaseExpiresAt,
            attemptCount: 1,
            startedAt: now,
            updatedAt: now
          }
        });
      }
      const claimed = await tx.teaching_sessions.updateMany({
        where: {
          id: sessionId,
          revision: current.revision,
          status: current.status,
          OR: [
            { operationId: null },
            { operationLeaseExpiresAt: { lte: now } }
          ]
        },
        data: {
          status: action === 'end_only' ? 'finalizing' : current.status,
          teachingState: JSON.stringify(nextTeachingState),
          operationId: leaseOwner,
          operationKind: `finalize:${action}`,
          operationLeaseExpiresAt: leaseExpiresAt,
          updatedAt: now
        }
      });
      if (claimed.count !== 1) {
        throw new TeachingSessionConflictError('课堂状态已变化，请重试', 'TEACHING_SESSION_STATE_CHANGED');
      }

      const claimedRecord = await tx.teaching_sessions.findUnique({ where: { id: sessionId } });
      if (!claimedRecord) throw new Error('会话不存在或已结束');
      return {
        status: 'claimed' as const,
        operationId: idempotencyKey,
        leaseOwner,
        session: await mapRecordHydrated(claimedRecord, { lazy: true, db: tx as unknown as TeachingMessageStoreClient })
      };
    });
  }

export async function renewFinalizationLeaseImpl(
    sessionId: string,
    idempotencyKey: string,
    leaseOwner: string
  ): Promise<Date> {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + FINALIZATION_LEASE_MS);
    await withTransaction(async (tx) => {
      const operation = await tx.session_finalization_operations.updateMany({
        where: {
          sessionId,
          idempotencyKey,
          leaseOwner,
          status: 'processing',
          leaseExpiresAt: { gt: now }
        },
        data: { leaseExpiresAt, updatedAt: now }
      });
      const session = await tx.teaching_sessions.updateMany({
        where: {
          id: sessionId,
          operationId: leaseOwner,
          operationKind: { startsWith: 'finalize:' },
          operationLeaseExpiresAt: { gt: now }
        },
        data: { operationLeaseExpiresAt: leaseExpiresAt, updatedAt: now }
      });
      if (operation.count !== 1 || session.count !== 1) {
        throw new FinalizationOperationError(
          '课堂结束执行租约已失效',
          'FINALIZATION_LEASE_LOST',
          409,
          true,
          'lease'
        );
      }
    });
    return leaseExpiresAt;
  }

export async function failFinalizationImpl(
    sessionId: string,
    idempotencyKey: string,
    leaseOwner: string,
    action: FinalizeAction,
    errorCode: string,
    retryable = true
  ): Promise<void> {
    await withTransaction(async (tx) => {
      const currentRecord = await tx.teaching_sessions.findUnique({ where: { id: sessionId } });
      if (!currentRecord || currentRecord.operationId !== leaseOwner) return;
      const current = await mapRecordHydrated(currentRecord, { lazy: true, db: tx as unknown as TeachingMessageStoreClient });
      const step = action === 'complete_task'
        ? 'taskCompletion'
        : action === 'complete_review' ? 'reviewCompletion' : 'sessionClosure';
      const teachingState = updateSessionFinalizationState(
        current.teachingState,
        action,
        idempotencyKey,
        step,
        'failed',
        { errorCode }
      );
      const operation = await tx.session_finalization_operations.updateMany({
        where: { sessionId, idempotencyKey, leaseOwner, status: 'processing' },
        data: {
          status: 'failed',
          leaseOwner: null,
          leaseExpiresAt: null,
          errorCode,
          retryable,
          completedAt: new Date(),
          updatedAt: new Date()
        }
      });
      const session = await tx.teaching_sessions.updateMany({
        where: { id: sessionId, operationId: leaseOwner },
        data: {
          status: action === 'end_only' ? 'finalization_failed' : current.status,
          teachingState: JSON.stringify(teachingState),
          operationId: null,
          operationKind: null,
          operationLeaseExpiresAt: null,
          revision: { increment: 1 },
          updatedAt: new Date()
        }
      });
      if (operation.count !== 1 || session.count !== 1) {
        throw new FinalizationOperationError(
          '课堂结束失败状态未能通过租约校验',
          'FINALIZATION_LEASE_LOST',
          409,
          true,
          'lease'
        );
      }
    });
  }

  /**
   * 复习课收束标记：complete_review 走 end_only 收束（wrapup 已落库）后，
   * 幂等补记 reviewCompletion=completed，供前端 finalizationStepCompleted 判定收束完成。
   */
export async function markReviewCompletedImpl(this: FinalizationImplThis, sessionId: string): Promise<void> {
    const session = await this.getById(sessionId);
    if (!session) return;
    const teachingState = updateSessionFinalizationState(
      session.teachingState,
      'complete_review',
      `review-${sessionId}`,
      'reviewCompletion',
      'completed',
      { completedAt: new Date().toISOString() }
    );
    await prisma.teaching_sessions.updateMany({
      where: { id: sessionId },
      data: { teachingState: JSON.stringify(teachingState) }
    });
  }

export async function completeFinalizationStepImpl(
    sessionId: string,
    idempotencyKey: string,
    leaseOwner: string,
    action: Exclude<FinalizeAction, 'end_only'>,
    result: Record<string, unknown>
  ): Promise<TeachingSessionRecord> {
    return withTransaction(async (tx) => {
      const now = new Date();
      const currentRecord = await tx.teaching_sessions.findUnique({ where: { id: sessionId } });
      if (
        !currentRecord
        || currentRecord.operationId !== leaseOwner
        || !currentRecord.operationLeaseExpiresAt
        || currentRecord.operationLeaseExpiresAt <= now
      ) {
        throw new FinalizationOperationError('课堂完成执行租约已失效', 'FINALIZATION_LEASE_LOST', 409, true, 'lease');
      }
      const current = await mapRecordHydrated(currentRecord, { lazy: true, db: tx as unknown as TeachingMessageStoreClient });
      const step = action === 'complete_task' ? 'taskCompletion' : 'reviewCompletion';
      const teachingState = updateSessionFinalizationState(
        current.teachingState,
        action,
        idempotencyKey,
        step,
        'completed',
        { completedAt: now.toISOString() }
      );
      const updated = await tx.teaching_sessions.updateMany({
        where: {
          id: sessionId,
          operationId: leaseOwner,
          operationLeaseExpiresAt: { gt: now }
        },
        data: {
          teachingState: JSON.stringify(teachingState),
          operationId: null,
          operationKind: null,
          operationLeaseExpiresAt: null,
          revision: { increment: 1 },
          updatedAt: new Date()
        }
      });
      if (updated.count !== 1) {
        throw new FinalizationOperationError('课堂完成执行租约已失效', 'FINALIZATION_LEASE_LOST', 409, true, 'lease');
      }
      const operation = await tx.session_finalization_operations.updateMany({
        where: {
          sessionId,
          idempotencyKey,
          leaseOwner,
          status: 'processing',
          leaseExpiresAt: { gt: now }
        },
        data: {
          status: 'completed',
          resultJson: JSON.stringify(result),
          leaseOwner: null,
          leaseExpiresAt: null,
          errorCode: null,
          retryable: null,
          completedAt: now,
          updatedAt: now
        }
      });
      if (operation.count !== 1) {
        throw new FinalizationOperationError('课堂完成执行租约已失效', 'FINALIZATION_LEASE_LOST', 409, true, 'lease');
      }
      const updatedSession = await tx.teaching_sessions.findUnique({ where: { id: sessionId } });
      if (!updatedSession) throw new Error('会话不存在');
      return mapRecordHydrated(updatedSession, { lazy: true, db: tx as unknown as TeachingMessageStoreClient });
    });
  }

  /**
   * 直调 completeTask 后的台账补记（VL assisted/blackbox 共用）。
   *
   * 背景（2026-10-22 审计 P1-3）：VL 链先/后直接调 learningService.completeTask，
   * 不经过 SessionFinalizationService 的 complete_task 分支，导致任务已 completed
   * 但课堂台账 taskCompletion 永久停在 not_started（DB 593/597）。
   *
   * 这里复用正式台账的 claim/lease/completeFinalizationStep：
   * - 不重复执行 completeTask（任务已完成）；
   * - 写一条 action=complete_task 的 completed operation，台账与课堂终态一致；
   * - 幂等键按来源固定，重复调用只会命中 completed。
   */
export async function recordDirectTaskCompletionImpl(this: FinalizationImplThis, 
    sessionId: string,
    userId: string,
    source: string,
    expectedRevision?: number
  ): Promise<'completed' | 'processing'> {
    const session = await prisma.teaching_sessions.findUnique({
      where: { id: sessionId },
      select: { id: true, userId: true, revision: true, status: true, wrapup: true },
    });
    if (!session) throw new Error('会话不存在');
    if (session.userId !== userId) {
      throw new TeachingSessionConflictError('无权操作该课堂', 'TEACHING_SESSION_FORBIDDEN');
    }
    if (session.status !== 'completed') {
      throw new TeachingSessionConflictError('课堂尚未完成收束，无法补记任务结算', 'FINALIZATION_SESSION_NOT_CLOSED');
    }

    const operationKey = `direct-task-completion:${source}`;
    const requestJson = JSON.stringify({ action: 'complete_task', source, mode: 'direct-task-completion' });
    const requestHash = createHash('sha256').update(requestJson).digest('hex');
    const claim = await this.claimFinalization(
      sessionId,
      'complete_task',
      operationKey,
      requestHash,
      requestJson,
      expectedRevision ?? session.revision
    );
    if (claim.status === 'claimed') {
      await this.completeFinalizationStep(sessionId, operationKey, claim.leaseOwner, 'complete_task', {
        taskCompletion: { status: 'completed', alreadyCompleted: true, source },
      });
      return 'completed';
    }
    return claim.status;
  }

export async function completeWithEventImpl(
    sessionId: string,
    idempotencyKey: string,
    leaseOwner: string,
    payload: {
      messages: TeachingSessionMessage[];
      knowledgeState: TeachingKnowledgePointState[];
      teachingState?: Record<string, unknown> | null;
      wrapup?: Record<string, unknown> | null;
      advisory?: Record<string, unknown> | null;
      duration?: number | null;
    },
    event: DurableDomainEvent,
    metricCommit?: TeachingLearningStateCommit | null
  ): Promise<void> {
    await withTransaction(async (tx) => {
      const now = new Date();
      const operation = await tx.session_finalization_operations.findFirst({
        where: {
          sessionId,
          idempotencyKey,
          leaseOwner,
          action: 'end_only',
          status: 'processing',
          leaseExpiresAt: { gt: now }
        }
      });
      if (!operation) {
        throw new FinalizationOperationError('课堂结束执行租约已失效', 'FINALIZATION_LEASE_LOST', 409, true, 'lease');
      }
      if (metricCommit) {
        const claimedState = await tx.users.updateMany({
          where: {
            id: metricCommit.userId,
            learningStateRevision: metricCommit.expectedRevision,
          },
          data: {
            learningStateRevision: { increment: 1 },
          }
        });
        if (claimedState.count !== 1) {
          throw new TeachingSessionConflictError(
            '学习状态已被其他课堂更新，正在重新计算',
            'TEACHING_LEARNING_STATE_STALE'
          );
        }
        await tx.learning_metrics.deleteMany({ where: { sourceKey: metricCommit.sourceKey } });
        await tx.learning_metrics.create({ data: metricCommit.data as unknown as Parameters<typeof tx.learning_metrics.create>[0]['data'] });
      }

      const completed = await tx.teaching_sessions.updateMany({
        where: {
          id: sessionId,
          status: 'finalizing',
          operationId: leaseOwner,
          operationLeaseExpiresAt: { gt: now }
        },
        data: {
          status: 'completed',
          endTime: clockNow(),
          duration: payload.duration ?? null,
          // 数据还债 B1（2026-10-08）：不再完结时全量回写 messages 大列——
          // 实测 722 个完结会话与侧表逐字节双存 1.67GB（侧表为准，读路径双读已就绪）；
          // 老会话回退仍读列（teaching-storage-reclaim.ts 只清「有侧表行」的完结会话）。
          knowledgeState: JSON.stringify(payload.knowledgeState),
          teachingState: JSON.stringify(updateSessionFinalizationState(
            payload.teachingState,
            'end_only',
            idempotencyKey,
            'sessionClosure',
            'completed',
            { completedAt: new Date().toISOString() }
          )),
          wrapup: payload.wrapup ? JSON.stringify(payload.wrapup) : null,
          // M2：仅落库「建议生效」的 advisory（shouldSuggest=true）；无建议时写 null，
          // 避免 NO_ADVISORY 空对象占据 advisory 列（admin onlyWithAdvisory 过滤也依赖此语义）。
          advisory: payload.advisory?.shouldSuggest ? JSON.stringify(payload.advisory) : null,
          openKey: null,
          operationId: null,
          operationKind: null,
          operationLeaseExpiresAt: null,
          revision: { increment: 1 },
          updatedAt: new Date()
        }
      });
      if (completed.count !== 1) {
        throw new FinalizationOperationError('课堂结束执行租约已失效', 'FINALIZATION_LEASE_LOST', 409, true, 'lease');
      }
      await enqueueDomainEvent(tx, event);
      const completedOperation = await tx.session_finalization_operations.updateMany({
        where: {
          id: operation.id,
          leaseOwner,
          status: 'processing',
          leaseExpiresAt: { gt: now }
        },
        data: {
          status: 'completed',
          resultJson: JSON.stringify({ sessionClosure: 'completed' }),
          leaseOwner: null,
          leaseExpiresAt: null,
          errorCode: null,
          retryable: null,
          completedAt: now,
          updatedAt: now
        }
      });
      if (completedOperation.count !== 1) {
        throw new FinalizationOperationError('课堂结束执行租约已失效', 'FINALIZATION_LEASE_LOST', 409, true, 'lease');
      }

      await recordSessionEvent({
        sessionId,
        kind: 'session.completed',
        actor: 'user',
        status: 'ok',
        payload: {
          idempotencyKey,
          wrapupSource: payload.wrapup ? payload.wrapup.summarySource ?? null : null,
          duration: payload.duration ?? null,
          domainEvent: { type: event.type, id: event.id },
        },
      }, tx as unknown as Parameters<typeof recordSessionEvent>[1]);
    });
  }

export async function recoverExpiredFinalizationsImpl(
    limit = 100,
    sessionId?: string,
    leaseOwner?: string
  ): Promise<number> {
    const now = new Date();
    const operations = await prisma.session_finalization_operations.findMany({
      where: {
        sessionId,
        leaseOwner,
        status: 'processing',
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }]
      },
      orderBy: { updatedAt: 'asc' },
      take: limit
    });
    let recovered = 0;
    for (const operation of operations) {
      const result = await withTransaction(async (tx) => {
        const claimed = await tx.session_finalization_operations.updateMany({
          where: {
            id: operation.id,
            status: 'processing',
            leaseOwner: operation.leaseOwner,
            leaseExpiresAt: operation.leaseExpiresAt
          },
          data: {
            status: 'failed',
            leaseOwner: null,
            leaseExpiresAt: null,
            errorCode: 'FINALIZATION_LEASE_EXPIRED',
            retryable: true,
            completedAt: now,
            updatedAt: now
          }
        });
        if (claimed.count !== 1) return false;
        const sessionRecord = await tx.teaching_sessions.findUnique({ where: { id: operation.sessionId } });
        if (!sessionRecord || sessionRecord.operationId !== operation.leaseOwner) return true;
        const session = await mapRecordHydrated(sessionRecord, { lazy: true, db: tx as unknown as TeachingMessageStoreClient });
        const step = operation.action === 'complete_task'
          ? 'taskCompletion'
          : operation.action === 'complete_review' ? 'reviewCompletion' : 'sessionClosure';
        const teachingState = updateSessionFinalizationState(
          session.teachingState,
          operation.action as FinalizeAction,
          operation.idempotencyKey,
          step,
          'failed',
          { errorCode: 'FINALIZATION_LEASE_EXPIRED' }
        );
        await tx.teaching_sessions.updateMany({
          where: {
            id: operation.sessionId,
            operationId: operation.leaseOwner,
            operationLeaseExpiresAt: operation.leaseExpiresAt
          },
          data: {
            status: operation.action === 'end_only' ? 'finalization_failed' : session.status,
            teachingState: JSON.stringify(teachingState),
            operationId: null,
            operationKind: null,
            operationLeaseExpiresAt: null,
            revision: { increment: 1 },
            updatedAt: now
          }
        });
        return true;
      });
      if (result) recovered += 1;
    }
    return recovered;
  }

export async function timeoutIfIdleImpl(sessionId: string, expectedRevision: number, cutoff: Date): Promise<boolean> {
    const result = await prisma.teaching_sessions.updateMany({
      where: {
        id: sessionId,
        revision: expectedRevision,
        status: 'active',
        updatedAt: { lte: cutoff },
        OR: [
          { operationId: null },
          { operationLeaseExpiresAt: { lte: new Date() } }
        ]
      },
      data: {
        status: 'timeout',
        endTime: clockNow(),
        operationId: null,
        operationKind: null,
        operationLeaseExpiresAt: null,
        updatedAt: new Date()
      }
    });
    return result.count === 1;
  }

  /**
   * M4：长时间未恢复的 paused 会话（pausedAt 超过阈值）降级为 timeout，
   * 复用与 active 超时相同的兜底路径；会话仍可通过下一轮教学回合恢复为 active。
   */
export async function timeoutIfPausedImpl(sessionId: string, expectedRevision: number, cutoff: Date): Promise<boolean> {
    const result = await prisma.teaching_sessions.updateMany({
      where: {
        id: sessionId,
        revision: expectedRevision,
        status: 'paused',
        updatedAt: { lte: cutoff },
        OR: [
          { operationId: null },
          { operationLeaseExpiresAt: { lte: new Date() } }
        ]
      },
      data: {
        status: 'timeout',
        endTime: clockNow(),
        operationId: null,
        operationKind: null,
        operationLeaseExpiresAt: null,
        updatedAt: new Date()
      }
    });
    return result.count === 1;
  }
