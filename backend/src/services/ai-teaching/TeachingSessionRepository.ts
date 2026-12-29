import {
  claimFinalizationImpl,
  renewFinalizationLeaseImpl,
  failFinalizationImpl,
  markReviewCompletedImpl,
  completeFinalizationStepImpl,
  recordDirectTaskCompletionImpl,
  completeWithEventImpl,
  recoverExpiredFinalizationsImpl,
  timeoutIfIdleImpl,
  timeoutIfPausedImpl,
} from './teaching-session-repository.finalization';
import { randomUUID } from 'crypto';
import prisma from '../../config/database';
import { withTransaction } from '../../utils/with-transaction';
import { logger } from '../../utils/logger';
import { simulatedNowOr } from '../../core/clock';
import {
  commitTeachingMessages,
  loadTeachingMessagesForIds,
  appendTeachingMessages,
  TeachingMessageBaseStaleError,
} from './teaching-session-message-store';
import {
  getSessionFinalizationState,
} from './SessionFinalizationPolicy';
import {
  FINALIZATION_LEASE_MS,
  FINALIZATION_LEASE_RENEW_MS,
  TEACHING_OPERATION_LEASE_MS,
  TEACHING_OPERATION_RENEW_MS,
} from '../../core/lease-protocol';
import { completeTeachingOperation } from './TeachingMessageIdempotencyService';
import { recordSessionEvent } from './session-events.service';
import type { AdvisoryResponseAction } from './ReplanAdvisoryService';

/**
 * 课堂操作租约（P2）：原为 30 分钟且无心跳——进程重启/请求挂起会把这个会话锁死很久
 * （实测 BUSY 卡住 10+ 分钟）。改为「短租期 + 心跳续租」：在途回合由
 * TeachingOperationLeaseGuard 每 30s 续一次，最长孤儿窗口从 30 分钟降到 2 分钟。
 *
 * #106：TTL/续租值的权威在 core/lease-protocol.ts（本模块只转出，不再自定义字面量）。
 */
export {
  TEACHING_OPERATION_LEASE_MS,
  TEACHING_OPERATION_RENEW_MS,
  FINALIZATION_LEASE_MS,
  FINALIZATION_LEASE_RENEW_MS,
};
const RECOVERABLE_SESSION_STATUSES = ['active', 'paused', 'timeout'] as const;

/** 异步板书允许写回的状态：除仍在学状态外，还包含收束进行中的 finalizing（D3-01 会在
 *  completeWithEvent 事务内合并当前板书，二者配套；终态 completed/abandoned 等仍禁止）。 */
const BOARD_WRITE_SESSION_STATUSES = new Set<string>(['active', 'paused', 'timeout', 'finalizing']);

function isRecoverableSessionStatus(status: string): boolean {
  return (RECOVERABLE_SESSION_STATUSES as readonly string[]).includes(status);
}

interface TeachingSessionArtifactsSupplement {
  status?: string | null;
  requestedAt?: string | null;
  materialId?: string | null;
  sourceUrl?: string | null;
  [key: string]: unknown;
}

interface TeachingSessionArtifactsPatch {
  endReason?: unknown;
  supplement?: TeachingSessionArtifactsSupplement | null;
  [key: string]: unknown;
}

interface TeachingSessionStatePatch {
  sessionArtifacts?: TeachingSessionArtifactsPatch | null;
  [key: string]: unknown;
}

function readTeachingStatePatch(value: unknown): TeachingSessionStatePatch | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as TeachingSessionStatePatch
    : null;
}

import {
  TeachingSessionConflictError,
  type TeachingSessionMessage,
  type TeachingFigure,
  type TeachingKnowledgePointState,
  type TeachingSessionRecord,
  type TeachingSessionOperationClaim,
  type CreateTeachingSessionInput,
  parseJsonSafe,
  mergeSupplementMaterialId,
  mapRecord,
  buildOpenKey,
  mapRecordHydrated,
  isUniqueConstraintError,
} from './teaching-session-repository.types';
export * from './teaching-session-repository.types';

export class TeachingSessionRepository {
  async reserve(
    input: CreateTeachingSessionInput,
    recoveryWindowMs?: number
  ): Promise<{ session: TeachingSessionRecord; created: boolean; operationId: string | null }> {
    const now = simulatedNowOr();
    const operationId = randomUUID();
    const openKey = buildOpenKey(input.userId, input.taskId);

    try {
      // 事务内只返回原始行，消息水合放到提交之后：mapRecordHydrated 在 messages 为空时
      // 会走全局 prisma 查侧表，而 SQLite 连接池是 connection_limit=1——事务占着唯一连接，
      // 这次全局查询会排到事务 10s 超时（P2028: commit on an expired transaction），开课必失败。
      const outcome = await withTransaction(async (tx) => {
        const task = await tx.subtasks.findFirst({
          where: { id: input.taskId, userId: input.userId },
          select: { id: true }
        });
        if (!task) throw new Error('任务不存在');
        const lockedTask = await tx.subtasks.updateMany({
          where: { id: input.taskId, userId: input.userId },
          data: { updatedAt: now }
        });
        if (lockedTask.count !== 1) throw new Error('任务不存在');

        let existing = await tx.teaching_sessions.findUnique({
          where: { openKey }
        });
        if (existing) {
          const finalizationLeaseExpired = existing.status === 'finalizing'
            && (!existing.operationLeaseExpiresAt || existing.operationLeaseExpiresAt <= now);
          if (finalizationLeaseExpired) {
            const recovered = await tx.teaching_sessions.updateMany({
              where: {
                id: existing.id,
                revision: existing.revision,
                status: 'finalizing',
                OR: [
                  { operationId: null },
                  { operationLeaseExpiresAt: { lte: now } }
                ]
              },
              data: {
                status: 'finalization_failed',
                operationId: null,
                operationKind: null,
                operationLeaseExpiresAt: null,
                updatedAt: now
              }
            });
            if (recovered.count !== 1) {
              throw new TeachingSessionConflictError('课堂状态已变化，请重试', 'TEACHING_SESSION_STATE_CHANGED');
            }
            existing = await tx.teaching_sessions.findUnique({ where: { id: existing.id } });
            if (!existing) throw new Error('会话不存在');
          }

          const recoveryExpired = recoveryWindowMs !== undefined
            && isRecoverableSessionStatus(existing.status)
            && existing.updatedAt < new Date(now.getTime() - recoveryWindowMs);
          const initializingLeaseExpired = existing.status === 'initializing'
            && (!existing.operationLeaseExpiresAt || existing.operationLeaseExpiresAt <= now);
          // finalization_failed：最终化失败且无活跃 lease 时允许回收重开，避免 openKey 被永久锁死
          const finalizationFailedRecoverable = existing.status === 'finalization_failed'
            && (!existing.operationLeaseExpiresAt || existing.operationLeaseExpiresAt <= now);
          // failed：开课失败的行保留 openKey，允许直接回收重开（复用行而非累积脏数据）
          const failedRecoverable = existing.status === 'failed'
            && (!existing.operationLeaseExpiresAt || existing.operationLeaseExpiresAt <= now);
          const canSupersede = existing.status !== 'finalizing'
            && (recoveryExpired || initializingLeaseExpired || finalizationFailedRecoverable || failedRecoverable);

          if (!canSupersede) {
            return { record: existing, created: false, operationId: null };
          }

          const superseded = await tx.teaching_sessions.updateMany({
            where: {
              id: existing.id,
              revision: existing.revision,
              openKey
            },
            data: {
              status: 'superseded',
              openKey: null,
              operationId: null,
              operationKind: null,
              operationLeaseExpiresAt: null,
              endTime: existing.endTime || now,
              revision: { increment: 1 },
              updatedAt: now
            }
          });
          if (superseded.count !== 1) {
            throw new TeachingSessionConflictError('课堂状态已变化，请重试', 'TEACHING_SESSION_STATE_CHANGED');
          }
        }

        const record = await tx.teaching_sessions.create({
          data: {
            id: input.id,
            userId: input.userId,
            taskId: input.taskId,
            learningPathId: input.learningPathId || null,
            milestoneId: input.milestoneId || null,
            subject: input.subject,
            topic: input.topic,
            taskType: input.taskType,
            mode: input.mode || 'tutor',
            status: 'initializing',
            // 业务时间戳：模拟时钟上下文内 = 模拟日（默认 new Date()，现网不变）
            startTime: now,
            // 老列零写入不变式（EPOCH2 发现 #3 收尾）：无开场消息不再写 '[]' 初始化——
            // 列可空、读路径 parseJsonSafe(null)→[]，侧表才权威（ensureTeachingMessagesSeeded 同款置 null）
            messages: input.messages && input.messages.length > 0 ? JSON.stringify(input.messages) : null,
            knowledgeState: JSON.stringify(input.knowledgeState || []),
            teachingState: input.teachingState ? JSON.stringify(input.teachingState) : null,
            openKey,
            operationId,
            operationKind: 'start',
            operationLeaseExpiresAt: new Date(now.getTime() + TEACHING_OPERATION_LEASE_MS),
            updatedAt: now,
          }
        });

        return { record, created: true, operationId };
      });
      return {
        session: await mapRecordHydrated(outcome.record, { lazy: true }),
        created: outcome.created,
        operationId: outcome.operationId,
      };
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const existing = await prisma.teaching_sessions.findUnique({ where: { openKey } });
      if (!existing) throw error;
      return { session: await mapRecordHydrated(existing, { lazy: true }), created: false, operationId: null };
    }
  }

  async completeInitialization(
    sessionId: string,
    operationId: string,
    payload: {
      messages: TeachingSessionMessage[];
      knowledgeState: TeachingKnowledgePointState[];
      teachingState: Record<string, unknown>;
    }
  ): Promise<TeachingSessionRecord> {
    // 原子化（2026-10-20）：状态转 active 与开场消息落侧表必须同事务——此前先更新行、
    // 再 append 消息，后一步失败会留下「已开课但没有开场白」的半成品会话。
    await withTransaction(async (tx) => {
      const updated = await tx.teaching_sessions.updateMany({
        where: {
          id: sessionId,
          status: 'initializing',
          operationId,
          operationKind: 'start'
        },
        data: {
          status: 'active',
          // 数据还债 B1（2026-10-08）：开场基线不再经 messages 大列中转（原先写列、
          // 首回合惰性播种搬侧表）——直接落侧表，列保持 reserve 时的空数组不动。
          knowledgeState: JSON.stringify(payload.knowledgeState),
          teachingState: JSON.stringify(payload.teachingState),
          operationId: null,
          operationKind: null,
          operationLeaseExpiresAt: null,
          revision: { increment: 1 },
          updatedAt: new Date()
        }
      });
      if (updated.count !== 1) {
        throw new TeachingSessionConflictError('课堂启动状态已变化，请重试', 'TEACHING_SESSION_STATE_CHANGED');
      }
      if (payload.messages.length > 0) {
        await appendTeachingMessages(
          sessionId,
          payload.messages,
          tx
        );
      }

      await recordSessionEvent({
        sessionId,
        kind: 'session.initialized',
        actor: 'system',
        status: 'ok',
        revision: (await tx.teaching_sessions.findUnique({
          where: { id: sessionId },
          select: { revision: true },
        }))?.revision ?? null,
        payload: {
          operationId,
          openingMessages: payload.messages.length,
          knowledgePoints: payload.knowledgeState.length,
        },
      }, tx);
    }, { label: 'teaching.completeInitialization' });

    const session = await this.getById(sessionId);
    if (!session) throw new Error('会话不存在');
    return session;
  }

  async failInitialization(sessionId: string, operationId: string): Promise<void> {
    // 保留 openKey：failed 行可被下次 reserve 回收复用（supersede），避免每次失败累积新行
    await prisma.teaching_sessions.updateMany({
      where: { id: sessionId, status: 'initializing', operationId },
      data: {
        status: 'failed',
        operationId: null,
        operationKind: null,
        operationLeaseExpiresAt: null,
        endTime: simulatedNowOr(),
        revision: { increment: 1 },
        updatedAt: new Date()
      }
    });
  }

  async getById(sessionId: string): Promise<TeachingSessionRecord | null> {
    const record = await prisma.teaching_sessions.findUnique({
      where: { id: sessionId }
    });

    // 始终水合：claim 的消息快照基线必须取自权威侧表
    return record ? mapRecordHydrated(record) : null;
  }

  /**
   * 本会话已落库的图（按图型计数）。
   *
   * 图型上限的判据必须取自**库**：2026-10-21 真课实测，会话上限 4 的一节课出了 6 张，
   * 上限与「同骨架」两道闸门一次都没触发——回合内存里的消息快照不可靠，侧表才是权威。
   */
  async countFiguresByKind(sessionId: string): Promise<Record<string, number>> {
    const rows = await prisma.teaching_session_messages.findMany({
      where: { sessionId },
      select: { payload: true },
    });
    const counts: Record<string, number> = {};
    for (const row of rows) {
      const message = parseJsonSafe<TeachingSessionMessage | null>(row.payload, null);
      const figures = Array.isArray(message?.figures) ? message.figures : [];
      for (const figure of figures) {
        const kind = String((figure as { kind?: string })?.kind || 'position-line');
        counts[kind] = (counts[kind] || 0) + 1;
      }
    }
    return counts;
  }

  /**
   * 本会话已落库的图（原样返回 spec）。
   *
   * 会话上限与会话级去重也必须读这里，理由同上：回合内存里的消息快照在真课里与库不一致，
   * 2026-10-22 复核 744 张图发现会话上限 4 一次未触发（单课最多 12 张）。
   */
  async listFigures(sessionId: string): Promise<TeachingFigure[]> {
    const rows = await prisma.teaching_session_messages.findMany({
      where: { sessionId },
      select: { payload: true },
      orderBy: { createdAt: 'asc' },
    });
    const figures: TeachingFigure[] = [];
    for (const row of rows) {
      const message = parseJsonSafe<TeachingSessionMessage | null>(row.payload, null);
      if (Array.isArray(message?.figures)) figures.push(...message.figures);
    }
    return figures;
  }

  async assertOwnership(
    sessionId: string,
    userId: string,
    options: { light?: boolean } = {}
  ): Promise<TeachingSessionRecord> {
    const session = options.light ? await this.getByIdLight(sessionId) : await this.getById(sessionId);
    if (!session) {
      throw new Error('会话不存在');
    }
    if (session.userId !== userId) {
      throw new Error('无权访问此会话');
    }
    return session;
  }

  /**
   * 管理端虚拟会话运行时投影所需的轻量授课摘要：知识状态 + 课堂状态 + 最近一条带
   * knowledgePoint 的消息。不水合整条消息历史（原先 getById 每次读全量 messages + 子表）。
   */
  async getRuntimeSummaryById(sessionId: string): Promise<Pick<TeachingSessionRecord, 'knowledgeState' | 'teachingState' | 'messages'> | null> {
    const row = await prisma.teaching_sessions.findUnique({
      where: { id: sessionId },
      select: { messages: true, knowledgeState: true, teachingState: true },
    });
    if (!row) return null;
    const knowledgeState = parseJsonSafe<TeachingKnowledgePointState[]>(row.knowledgeState, []);
    const teachingState = parseJsonSafe<Record<string, unknown> | null>(row.teachingState, null);
    const legacyMessages = parseJsonSafe<TeachingSessionMessage[]>(row.messages, []);
    let messages: TeachingSessionMessage[] = legacyMessages;
    if (!messages.some((message) => message?.knowledgePoint)) {
      const recentRows = await prisma.teaching_session_messages.findMany({
        where: { sessionId },
        orderBy: { id: 'desc' },
        take: 5,
        select: { payload: true },
      });
      const recent = recentRows
        .map((r) => parseJsonSafe<TeachingSessionMessage | null>(r.payload, null))
        .filter((m): m is TeachingSessionMessage => !!m);
      messages = [...messages, ...recent];
    }
    return { knowledgeState, teachingState, messages };
  }

  /** 只读状态/归属检查：不读 messages 大列、不水合消息子表（状态轮询等高频读点用）。 */
  async getByIdLight(sessionId: string): Promise<TeachingSessionRecord | null> {
    const row = await prisma.teaching_sessions.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        userId: true,
        taskId: true,
        learningPathId: true,
        milestoneId: true,
        subject: true,
        topic: true,
        taskType: true,
        mode: true,
        status: true,
        teachingState: true,
        wrapup: true,
        advisory: true,
        startTime: true,
        endTime: true,
        duration: true,
        revision: true,
        openKey: true,
        operationId: true,
        operationKind: true,
        operationLeaseExpiresAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!row) return null;
    return mapRecord({ ...row, messages: null, knowledgeState: null });
  }

  /**
   * 调整建议处置埋点：记录学习者对建议卡动作的处置。
   * 只追加 advisory.learnerResponse，不改任何执行语义（真调整动作走 replan 链）。
   * 动作集合由 ReplanAdvisoryService 的 ADVISORY_RESPONSE_ACTIONS 定义（#251）：
   * 必须是建议卡自己下发的选项键的子集 ∪ {adopt}，否则界面按钮点下去会被端点拒收。
   */
  async recordAdvisoryResponse(
    sessionId: string,
    userId: string,
    action: AdvisoryResponseAction
  ): Promise<{ status: 'ok' | 'not_found' | 'no_advisory'; advisory?: Record<string, unknown> }> {
    const session = await this.getById(sessionId);
    if (!session || session.userId !== userId) {
      return { status: 'not_found' };
    }
    const advisory = session.advisory;
    if (!advisory || advisory.shouldSuggest !== true) {
      return { status: 'no_advisory' };
    }
    const merged = {
      ...advisory,
      learnerResponse: { action, at: new Date().toISOString() },
    };
    await prisma.teaching_sessions.update({
      where: { id: sessionId },
      data: { advisory: JSON.stringify(merged) },
    });
    return { status: 'ok', advisory: merged };
  }

  async getActiveByTask(userId: string, taskId: string): Promise<TeachingSessionRecord | null> {
    const record = await prisma.teaching_sessions.findFirst({
      where: {
        userId,
        taskId,
        status: 'active'
      },
      orderBy: { startTime: 'desc' }
    });

    return record ? mapRecordHydrated(record, { lazy: true }) : null;
  }

  async getRecoverableByTask(
    userId: string,
    taskId: string,
    recoveryWindowMs: number,
  ): Promise<TeachingSessionRecord | null> {
    const record = await prisma.teaching_sessions.findFirst({
      where: {
        userId,
        taskId,
        status: { in: [...RECOVERABLE_SESSION_STATUSES] },
        updatedAt: {
          gte: new Date(Date.now() - recoveryWindowMs),
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    return record ? mapRecordHydrated(record, { lazy: true }) : null;
  }

  async claimOperation(
    sessionId: string,
    operationKind: string,
    allowedStatuses: string[] = ['active', 'timeout'],
    expectedRevision?: number
  ): Promise<TeachingSessionOperationClaim> {
    const now = new Date();
    const operationId = randomUUID();
    const claimed = await prisma.teaching_sessions.updateMany({
      where: {
        id: sessionId,
        status: { in: allowedStatuses },
        ...(expectedRevision === undefined ? {} : { revision: expectedRevision }),
        OR: [
          { operationId: null },
          { operationLeaseExpiresAt: { lte: now } }
        ]
      },
      data: {
        operationId,
        operationKind,
        operationLeaseExpiresAt: new Date(now.getTime() + TEACHING_OPERATION_LEASE_MS),
        updatedAt: now
      }
    });

    if (claimed.count !== 1) {
      const current = await this.getById(sessionId);
      if (!current) throw new Error('会话不存在或已结束');
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new TeachingSessionConflictError('课堂已在其他页面更新，请刷新后继续', 'TEACHING_SESSION_STALE');
      }
      if (current.operationId && current.operationLeaseExpiresAt && current.operationLeaseExpiresAt > now) {
        throw new TeachingSessionConflictError('课堂正在处理另一项操作，请稍后重试', 'TEACHING_SESSION_BUSY');
      }
      throw new TeachingSessionConflictError('当前课堂状态不允许此操作', 'TEACHING_SESSION_STATE_CHANGED');
    }

    const session = await this.getById(sessionId);
    if (!session) throw new Error('会话不存在或已结束');
    return { operationId, session, messagesBaseCount: session.messages.length };
  }

  async releaseOperation(sessionId: string, operationId: string): Promise<void> {
    await prisma.teaching_sessions.updateMany({
      where: { id: sessionId, operationId },
      data: {
        operationId: null,
        operationKind: null,
        operationLeaseExpiresAt: null,
        updatedAt: new Date()
      }
    });
  }

  /**
   * P2：在途回合心跳续租课堂操作租约。
   * 只在仍持有租约（operationId 匹配且未过期）时续，返回是否续成功；返回 false 表示
   * 租约已被并发请求接管/回收，调用方应停止续租。
   */
  async renewOperationLease(sessionId: string, operationId: string): Promise<boolean> {
    const now = new Date();
    const updated = await prisma.teaching_sessions.updateMany({
      where: {
        id: sessionId,
        operationId,
        operationLeaseExpiresAt: { gt: now }
      },
      data: {
        operationLeaseExpiresAt: new Date(now.getTime() + TEACHING_OPERATION_LEASE_MS),
        updatedAt: now
      }
    });
    return updated.count === 1;
  }

  /**
   * P3：查找同一任务下「因完成结算而自动关课、但 complete_task 未落地」的最近一次会话。
   *
   * 背景：complete_task 遇到未收束课堂时会先自动 end_only 关课，若随后的 complete_task
   * 失败/中断，会话就停在 completed + taskCompletion=not_started；重进页面时 reserve 因
   * openKey 已清空而新建课堂，任务永远卡在 in_progress。
   *
   * 只用明确标记区分：自动关课（为完成结算）会把 sessionArtifacts.endReason 记为
   * 'task-completed'；用户主动「结束学习（不计入完成）」是 'manual-end'，不会被误结算。
   */
  async findCompletionPendingSession(
    userId: string,
    taskId: string
  ): Promise<TeachingSessionRecord | null> {
    const records = await prisma.teaching_sessions.findMany({
      where: { userId, taskId, status: 'completed' },
      orderBy: { updatedAt: 'desc' },
      take: 5
    });
    for (const record of records) {
      const session = await mapRecordHydrated(record, { lazy: true });
      const artifacts = readTeachingStatePatch(session.teachingState)?.sessionArtifacts;
      const finalization = getSessionFinalizationState(session.teachingState);
      if (artifacts?.endReason === 'task-completed' && finalization?.taskCompletion !== 'completed') {
        return session;
      }
    }
    return null;
  }

  /**
   * 卡死在 finalizing 的会话（2026-10-02 完课死锁自愈）：finalization op 仍标 processing
   * 但租约已过期——持有者（首个 finalize 请求）已死且无人认领，重进课堂时由开课路由
   * 补跑结算（claimFinalization 对过期租约放行 supersede）。租约仍有效 = 持有者还在
   * 推进，不算死局，返回 null。
   */
  async findStuckFinalizingSession(
    userId: string,
    taskId: string
  ): Promise<TeachingSessionRecord | null> {
    const record = await prisma.teaching_sessions.findFirst({
      where: { userId, taskId, status: 'finalizing' },
      orderBy: { updatedAt: 'desc' }
    });
    if (!record) return null;
    const op = await prisma.session_finalization_operations.findFirst({
      where: { sessionId: record.id, status: 'processing' },
      orderBy: { createdAt: 'desc' }
    });
    if (!op?.leaseExpiresAt || op.leaseExpiresAt > new Date()) return null;
    return mapRecordHydrated(record, { lazy: true });
  }

  /** 最近一次指定状态的会话（默认不限状态）；用于已完成任务重定向到学习反馈。 */
  async findLatestSession(
    userId: string,
    taskId: string,
    status?: string
  ): Promise<TeachingSessionRecord | null> {
    const record = await prisma.teaching_sessions.findFirst({
      where: { userId, taskId, ...(status ? { status } : {}) },
      orderBy: { updatedAt: 'desc' }
    });
    return record ? mapRecordHydrated(record, { lazy: true }) : null;
  }

  /**
   * 任务下最近一节**常规教学**课堂（排除复习课/延伸课）。
   *
   * 用途（2026-11-19 完成权威收口）：`POST /api/learning/tasks/:taskId/complete` 没有显式
   * teachingSessionId 时，按本任务最近一节正课判断课堂契约是否达成——复习/延伸课不是
   * 任务完成课，不能拿它们的契约（或缺失契约）替任务结算做判断。
   */
  async findLatestTutorSession(
    userId: string,
    taskId: string
  ): Promise<TeachingSessionRecord | null> {
    const record = await prisma.teaching_sessions.findFirst({
      where: { userId, taskId, mode: 'tutor' },
      orderBy: { updatedAt: 'desc' }
    });
    return record ? mapRecordHydrated(record, { lazy: true }) : null;
  }

  /** 最近一次「常规教学」完结会话：排除延伸课（延伸课的 wrapup 是延伸段反馈，不能当本课的完结反馈）。 */
  async findLatestCompletedLessonSession(
    userId: string,
    taskId: string
  ): Promise<TeachingSessionRecord | null> {
    const record = await prisma.teaching_sessions.findFirst({
      where: { userId, taskId, status: 'completed', NOT: { mode: 'extension' } },
      orderBy: { updatedAt: 'desc' }
    });
    return record ? mapRecordHydrated(record, { lazy: true }) : null;
  }

  /** 任务下已完结的常规课堂数（延伸学准入：基于本课 → 至少完成过一节；复习课/延伸课不算）。 */
  /**
   * 异常闭课落库（修复批 20-①，F_001 状态脱同步）：learner-abandoned 的 end_only 不再走
   * complete_task 结算——39 秒中止课曾落 status='completed' 并污染完成课计数族
   * （countCompletedLessonSessions/EXTENSION 计数被垫高，实验回执 abandoned 与会话
   * completed 脱同步）。status='abandoned' 落库后，完成课口径自然归位；endReason 记入
   * teachingState（teaching_sessions 无独立 endReason 列，引擎/生命周期都从 state 读）。
   */
  async abandonSessionFinalization(sessionId: string, endReason: string): Promise<TeachingSessionRecord> {
    const current = await prisma.teaching_sessions.findUnique({ where: { id: sessionId } });
    if (!current) throw new Error(`异常闭课失败：会话不存在 ${sessionId}`);
    // P1-5：迟到的 end_only / beacon 不得把已 completed（或已 abandoned）的会话覆盖成 abandoned。
    // 幂等返回当前终态，不降级、不递增 revision。
    if (current.status === 'completed' || current.status === 'abandoned') {
      return mapRecordHydrated(current, { lazy: true });
    }
    // 另一条正常收束/回合仍持有有效操作租约时同样不得抢写（无租约的 finalizing 视为陈旧可收）。
    const nowDate = simulatedNowOr();
    const leaseActive = !!current.operationId
      && !!current.operationLeaseExpiresAt
      && new Date(current.operationLeaseExpiresAt).getTime() > nowDate.getTime();
    if (leaseActive) {
      return mapRecordHydrated(current, { lazy: true });
    }
    let teachingState: Record<string, unknown> = {};
    try { teachingState = JSON.parse(current.teachingState || '{}') as Record<string, unknown>; } catch { /* 坏 state 按空处理 */ }
    const artifacts = teachingState.sessionArtifacts && typeof teachingState.sessionArtifacts === 'object' && !Array.isArray(teachingState.sessionArtifacts)
      ? teachingState.sessionArtifacts as Record<string, unknown>
      : {};
    const mergedTeachingState = JSON.stringify({
      ...teachingState,
      endReason,
      // P1-5：读侧（AITeachingCoordinator / teaching-session-end / classroom-flow）统一读
      // sessionArtifacts.endReason；此前只写顶层 → 读侧永远拿不到弃课理由。
      sessionArtifacts: { ...artifacts, endReason },
    });
    const updated = await prisma.teaching_sessions.updateMany({
      where: {
        id: sessionId,
        status: current.status,
        revision: current.revision,
        ...(current.operationId ? { operationId: current.operationId } : { operationId: null }),
      },
      data: {
        status: 'abandoned',
        endTime: nowDate,
        teachingState: mergedTeachingState,
        operationId: null,
        operationKind: null,
        operationLeaseExpiresAt: null,
        revision: { increment: 1 },
        updatedAt: new Date(),
      },
    });
    if (updated.count !== 1) {
      const latest = await prisma.teaching_sessions.findUnique({ where: { id: sessionId } });
      if (!latest) throw new Error(`会话不存在 ${sessionId}`);
      // 并发中已被正常收束（completed/abandoned）或已有新租约：不覆盖，返回最新状态。
      if (latest.status === 'completed' || latest.status === 'abandoned') {
        return mapRecordHydrated(latest, { lazy: true });
      }
      if (latest.operationId && latest.operationLeaseExpiresAt
        && new Date(latest.operationLeaseExpiresAt).getTime() > nowDate.getTime()) {
        return mapRecordHydrated(latest, { lazy: true });
      }
      throw new Error(`异常闭课落库失败：更新 0 行 ${sessionId}`);
    }
    const session = await prisma.teaching_sessions.findUnique({ where: { id: sessionId } });
    if (!session) throw new Error(`会话不存在 ${sessionId}`);
    return mapRecordHydrated(session, { lazy: true });
  }
  async countCompletedLessonSessions(userId: string, taskId: string): Promise<number> {
    return prisma.teaching_sessions.count({
      where: { userId, taskId, status: 'completed', NOT: { mode: { in: ['review', 'extension'] } } },
    });
  }
  /**
   * 同路径完成课计数（修复批 17-②，EXTENSION_STATE_CONFLICT）：延伸意图常指向前序任务的
   * 案例（「顺便看看最近那个活动页的案例」）而请求由当前活动任务发起——按当前任务计数会
   * 漏掉同路径前序完成课，产生「任务1明明 completed 却说没完成过课堂」的矛盾报错。
   */
  async countCompletedLessonSessionsOnPath(userId: string, taskId: string): Promise<number> {
    const session = await prisma.teaching_sessions.findFirst({
      where: { userId, taskId },
      select: { learningPathId: true },
    });
    if (!session?.learningPathId) return 0;
    return prisma.teaching_sessions.count({
      where: { userId, learningPathId: session.learningPathId, status: 'completed', NOT: { mode: { in: ['review', 'extension'] } } },
    });
  }

  async listByUser(userId: string, limit: number = 50, statuses?: string[]): Promise<TeachingSessionRecord[]> {
    // 已知限制（L5）：固定 take 50，无分页；历史消息较多的用户只返回最近 50 条。
    // 完整历史需引入游标/offset 分页。
    const records = await prisma.teaching_sessions.findMany({
      where: {
        userId,
        ...(statuses && statuses.length ? { status: { in: statuses } } : {}),
      },
      orderBy: { startTime: 'desc' },
      take: limit,
    });
    const sessions = records.map(mapRecord);
    // 批量水合消息子表：原先逐会话 findMany = N+1（50 会话最多 51 次查询，单连接 SQLite 下排队明显）。
    const needHydration = sessions.filter((session) => session.messages.length === 0).map((session) => session.id);
    if (needHydration.length) {
      const hydrated = await loadTeachingMessagesForIds(needHydration);
      for (const session of sessions) {
        if (session.messages.length) continue;
        const rows = hydrated.get(session.id);
        if (rows && rows.length) session.messages = rows;
      }
    }
    return sessions;
  }

  /** 指定任务下最近一节已完成且带 wrapup 的会话：评估查询直接命中，避免拉取用户全部会话与消息。 */
  async findLatestCompletedWithWrapup(userId: string, taskId: string): Promise<TeachingSessionRecord | null> {
    const record = await prisma.teaching_sessions.findFirst({
      where: { userId, taskId, status: 'completed', wrapup: { not: null } },
      orderBy: [{ endTime: 'desc' }, { updatedAt: 'desc' }],
    });
    if (!record) return null;
    const session = mapRecord(record);
    if (session.messages.length === 0) {
      const hydrated = await loadTeachingMessagesForIds([session.id]);
      const rows = hydrated.get(session.id);
      if (rows && rows.length) session.messages = rows;
    }
    return session;
  }

  async commitTurnState(
    sessionId: string,
    operationId: string,
    payload: {
      messages: TeachingSessionMessage[];
      /** 消息快照基线（claim 时侧表行数）：校验一致后仅落 slice(baseCount) 的新增 */
      messagesBaseCount: number;
      knowledgeState: TeachingKnowledgePointState[];
      teachingState?: Record<string, unknown> | null;
      taskId?: string;
      userId?: string;
      markTaskInProgress?: boolean;
      allowedStatuses?: string[];
      /**
       * 幂等结算（2026-10-21）：与回合业务写入同事务把账本标 completed，
       * 消除「commitTurnState 已提交、completeTeachingOperation 未落」的崩溃窗口。
       * 由调用方提供对外的 result（重放时原样返回）。
       */
      settlement?: {
        idempotencyKey: string;
        /** reserve/takeover 返回的 fencing token：旧 attempt 的迟到结算写 0 行 */
        attemptToken?: string;
        result: Record<string, unknown>;
        revision?: number | null;
      } | null;
      /**
       * #216：复用开课走本方法持久化「恢复」快照时，它并不是一个回合提交。
       * 传 'session.resumed' 表示本次写入**不推进 revision**（除非确实带了新结算），
       * 事件按会话恢复记录。缺省 'turn.committed' 保持回合语义（revision+1）。
       */
      eventKind?: 'turn.committed' | 'session.resumed';
    }
  ): Promise<void> {
    // 复用开课不是回合：无新结算时不得空转 revision（#216）
    const resumesSession = payload.eventKind === 'session.resumed';
    const advanceRevision = !resumesSession || payload.settlement?.revision != null;
    await withTransaction(async (tx) => {
      // 补充槽 materialId 抢救合并（报告 #28）：仅在外发状态存在「待回写的 requested 槽位」时
      // 多读一次当前行走窄合并——等待窗口外零成本；把并发回写的 id 并入本次整包写入。
      const incomingSupplement = readTeachingStatePatch(payload.teachingState)?.sessionArtifacts?.supplement;
      if (
        payload.teachingState
        && incomingSupplement?.status === 'requested'
        && !incomingSupplement.materialId
      ) {
        const currentRow = await tx.teaching_sessions.findUnique({
          where: { id: sessionId },
          select: { teachingState: true },
        });
        mergeSupplementMaterialId(payload.teachingState, parseJsonSafe(currentRow?.teachingState ?? null, null));
      }
      const updated = await tx.teaching_sessions.updateMany({
        where: {
          id: sessionId,
          operationId,
          status: { in: payload.allowedStatuses || ['active', 'timeout'] }
        },
        data: {
          status: 'active',
          endTime: null,
          duration: null,
          knowledgeState: JSON.stringify(payload.knowledgeState),
          teachingState: payload.teachingState === undefined
            ? undefined
            : payload.teachingState === null ? null : JSON.stringify(payload.teachingState),
          operationId: null,
          operationKind: null,
          operationLeaseExpiresAt: null,
          ...(advanceRevision ? { revision: { increment: 1 } } : {}),
          updatedAt: new Date(),
        }
      });
      if (updated.count !== 1) {
        throw new TeachingSessionConflictError('课堂状态已变化，本次结果未覆盖新状态', 'TEACHING_SESSION_STATE_CHANGED');
      }

      // 消息增量落子表（大 JSON 增量化 #2）：基线一致才 INSERT slice(baseCount)，
      // 替代旧「整包覆写」的 last-write-wins；基线漂移按可重试冲突拒绝
      try {
        await commitTeachingMessages(
          sessionId,
          payload.messagesBaseCount,
          payload.messages,
          tx
        );
      } catch (error) {
        if (error instanceof TeachingMessageBaseStaleError) {
          throw new TeachingSessionConflictError('课堂消息已变化，请刷新后重试', 'TEACHING_MESSAGE_BASE_STALE');
        }
        throw error;
      }

      if (payload.markTaskInProgress && payload.taskId && payload.userId) {
        await tx.subtasks.updateMany({
          where: {
            id: payload.taskId,
            userId: payload.userId,
            status: 'todo'
          },
          data: {
            status: 'in_progress',
            updatedAt: new Date()
          }
        });
      }

      // 幂等结算与业务同一事务：commitTurnState 与账本 completed 要么都落、要么都不落。
      if (payload.settlement?.idempotencyKey) {
        await completeTeachingOperation({
          sessionId,
          idempotencyKey: payload.settlement.idempotencyKey,
          attemptToken: payload.settlement.attemptToken,
          result: payload.settlement.result,
          revision: payload.settlement.revision ?? null,
        }, tx);
      }

      // 事件行 revision：有结算用结算 revision（回合对外 revision）；复用开课无结算时取
      // 当前行 revision（未推进）——恢复事件不再出现「turn.committed + revision=null」的账实不符。
      const eventRevision = payload.settlement?.revision != null
        ? payload.settlement.revision
        : resumesSession
          ? ((await tx.teaching_sessions.findUnique({
              where: { id: sessionId },
              select: { revision: true },
            }))?.revision ?? null)
          : null;

      await recordSessionEvent({
        sessionId,
        kind: resumesSession ? 'session.resumed' : 'turn.committed',
        actor: 'system',
        status: 'ok',
        revision: eventRevision,
        payload: {
          messages: payload.messages.length,
          knowledgePoints: payload.knowledgeState.length,
          operationId,
          idempotencyKey: payload.settlement?.idempotencyKey ?? null,
        },
      }, tx);
    });
  }

  /**
   * 教师补充槽 materialId 回写（活的 path 批次 E / 全量测试报告 #28）：后台采集任务成功后调用。
   * 不持 operation 租约——事务内重读当前 teachingState，只合并 sessionArtifacts.supplement 的
   * materialId/sourceUrl（requestedAt 对得上、状态仍是 requested 才写）。与 commitTurnState 的
   * 抢救合并互为兜底：无论回写与回合提交谁先谁后，id 都不丢。
   */
  async patchSessionSupplementMaterial(
    sessionId: string,
    request: { requestedAt: string },
    patch: { materialId: string; sourceUrl?: string | null }
  ): Promise<boolean> {
    return withTransaction(async (tx) => {
      const row = await tx.teaching_sessions.findUnique({
        where: { id: sessionId },
        select: { teachingState: true },
      });
      const teachingState = parseJsonSafe<TeachingSessionStatePatch | null>(row?.teachingState ?? null, null);
      const slot = teachingState?.sessionArtifacts?.supplement;
      if (!teachingState || !slot || slot.status !== 'requested') return false;
      if (String(slot.requestedAt || '') !== String(request.requestedAt || '')) return false;
      if (slot.materialId === patch.materialId) return true;
      const next = {
        ...teachingState,
        sessionArtifacts: {
          ...teachingState.sessionArtifacts,
          supplement: {
            ...slot,
            materialId: patch.materialId,
            sourceUrl: patch.sourceUrl ?? slot.sourceUrl ?? null,
          },
        },
      };
      await tx.teaching_sessions.update({
        where: { id: sessionId },
        data: { teachingState: JSON.stringify(next), updatedAt: new Date() },
      });
      return true;
    }, { label: 'teaching.patchSupplementMaterial' });
  }

  /**
   * 异步白板回写（visual-canvas 与 final 解耦）：不递增 revision，不与下一回合的
   * commitTurnState 冲突；仅当会话仍处于同一 taskId 且现有板不存在或版本更旧时写入。
   *
   * D3-05（2026-12-29）：增加会话状态守卫——仅 active/paused/timeout/finalizing
   * 允许写入；completed/abandoned/finalization_failed 等终态（含被 supersede/discard 后）
   * 一律跳过并打日志，避免后台板书任务把 board 写回已结束会话（幽灵写回 / event:board 泄漏）。
   */
  async patchSessionBoard(
    sessionId: string,
    taskId: string,
    nextBoard: { taskId: string; revision: number; [key: string]: unknown }
  ): Promise<boolean> {
    return withTransaction(async (tx) => {
      const row = await tx.teaching_sessions.findUnique({
        where: { id: sessionId },
        select: { taskId: true, status: true, teachingState: true },
      });
      if (!row || String(row.taskId || '') !== String(taskId)) return false;
      // D3-05：终态守卫。finalizing 允许写（收束窗口内由 D3-01 completeWithEvent 合并保留）；
      // completed/abandoned 等终态一律跳过。
      if (!BOARD_WRITE_SESSION_STATUSES.has(row.status)) {
        logger.info('[AITeaching] 终态会话忽略异步板书回写（幽灵写回已拦截）', {
          sessionId,
          taskId,
          status: row.status,
          revision: nextBoard.revision,
        });
        return false;
      }
      const teachingState = parseJsonSafe<TeachingSessionStatePatch | null>(row.teachingState ?? null, null);
      if (!teachingState) return false;
      const existingBoard = (teachingState.sessionArtifacts as { board?: { taskId?: string; revision?: number } | null } | undefined)?.board;
      if (
        existingBoard
        && String(existingBoard.taskId || '') === String(taskId)
        && typeof existingBoard.revision === 'number'
        && existingBoard.revision >= nextBoard.revision
      ) {
        return false;
      }
      const next = {
        ...teachingState,
        sessionArtifacts: {
          ...(teachingState.sessionArtifacts || {}),
          board: nextBoard,
        },
      };
      await tx.teaching_sessions.update({
        where: { id: sessionId },
        data: { teachingState: JSON.stringify(next), updatedAt: new Date() },
      });
      return true;
    }, { label: 'teaching.patchSessionBoard' });
  }

  /**
   * 追加伴学对话消息（revision 乐观锁）：不参与教学回合的 knowledgeState/teachingState 变更，
   * 仅在 active/timeout 会话上生效，避免与 commitTurnState 并发覆盖。
   * 消息进子表（首写惰性播种旧列），行更新不再整包重写 messages 列。
   */
  async appendPeerMessages(sessionId: string, messages: TeachingSessionMessage[]): Promise<void> {
    const session = await prisma.teaching_sessions.findUnique({
      where: { id: sessionId },
      select: { revision: true, status: true, operationId: true }
    });
    if (!session) {
      throw new Error('会话不存在或已结束');
    }
    if (session.status !== 'active' && session.status !== 'timeout') {
      throw new TeachingSessionConflictError('课堂已结束，无法继续伴学对话', 'TEACHING_SESSION_STATE_CHANGED');
    }
    // 教学回合在途（operationId 非空）：commitTurnState 会带回合快照基线落增量，
    // 此时插入新行会破坏基线对账——拒绝并让客户端重试（回合提交后 revision 变更，重试自然通过）。
    if (session.operationId) {
      throw new TeachingSessionConflictError('教学回合进行中，伴学消息稍后重试', 'TEACHING_TURN_IN_PROGRESS');
    }
    await withTransaction(async (tx) => {
      await appendTeachingMessages(sessionId, messages, tx);
      const updated = await tx.teaching_sessions.updateMany({
        where: { id: sessionId, revision: session.revision, status: { in: ['active', 'timeout'] } },
        data: {
          updatedAt: new Date()
        }
      });
      if (updated.count !== 1) {
        throw new TeachingSessionConflictError('课堂状态已变化，伴学消息未保存', 'TEACHING_SESSION_STATE_CHANGED');
      }
    });
  }

  async commitLifecycleState(
    sessionId: string,
    operationId: string,
    payload: {
      status: string;
      teachingState?: Record<string, unknown> | null;
      endTime?: Date | null;
      duration?: number | null;
      clearOpenKey?: boolean;
    }
  ): Promise<void> {
    const updated = await prisma.teaching_sessions.updateMany({
      where: { id: sessionId, operationId },
      data: {
        status: payload.status,
        teachingState: payload.teachingState === undefined
          ? undefined
          : payload.teachingState === null ? null : JSON.stringify(payload.teachingState),
        endTime: payload.endTime === undefined ? undefined : payload.endTime,
        duration: payload.duration === undefined ? undefined : payload.duration,
        openKey: payload.clearOpenKey ? null : undefined,
        operationId: null,
        operationKind: null,
        operationLeaseExpiresAt: null,
        revision: { increment: 1 },
        updatedAt: new Date(),
      }
    });
    if (updated.count !== 1) {
      throw new TeachingSessionConflictError('课堂状态已变化，请刷新后重试', 'TEACHING_SESSION_STATE_CHANGED');
    }
    const lifecycleKind = payload.status === 'paused'
      ? 'session.paused'
      : payload.status === 'completed' ? 'session.completed' : null;
    if (lifecycleKind) {
      await recordSessionEvent({
        sessionId,
        kind: lifecycleKind,
        actor: 'user',
        status: 'ok',
        payload: { operationId, status: payload.status },
      });
    }
  }

  claimFinalization(...args: Parameters<OmitThisParameter<typeof claimFinalizationImpl>>) { return claimFinalizationImpl.apply(this, args); }
  renewFinalizationLease(...args: Parameters<OmitThisParameter<typeof renewFinalizationLeaseImpl>>) { return renewFinalizationLeaseImpl.apply(this, args); }
  failFinalization(...args: Parameters<OmitThisParameter<typeof failFinalizationImpl>>) { return failFinalizationImpl.apply(this, args); }
  markReviewCompleted(...args: Parameters<OmitThisParameter<typeof markReviewCompletedImpl>>) { return markReviewCompletedImpl.apply(this, args); }
  completeFinalizationStep(...args: Parameters<OmitThisParameter<typeof completeFinalizationStepImpl>>) { return completeFinalizationStepImpl.apply(this, args); }
  recordDirectTaskCompletion(...args: Parameters<OmitThisParameter<typeof recordDirectTaskCompletionImpl>>) { return recordDirectTaskCompletionImpl.apply(this, args); }
  completeWithEvent(...args: Parameters<OmitThisParameter<typeof completeWithEventImpl>>) { return completeWithEventImpl.apply(this, args); }
  recoverExpiredFinalizations(...args: Parameters<OmitThisParameter<typeof recoverExpiredFinalizationsImpl>>) { return recoverExpiredFinalizationsImpl.apply(this, args); }
  timeoutIfIdle(...args: Parameters<OmitThisParameter<typeof timeoutIfIdleImpl>>) { return timeoutIfIdleImpl.apply(this, args); }
  timeoutIfPaused(...args: Parameters<OmitThisParameter<typeof timeoutIfPausedImpl>>) { return timeoutIfPausedImpl.apply(this, args); }
}

export const teachingSessionRepository = new TeachingSessionRepository();
