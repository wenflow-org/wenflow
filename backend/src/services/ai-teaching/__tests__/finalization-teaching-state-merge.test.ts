/**
 * D3-01：收束落库（completeWithEvent）在事务内重读当前 teachingState 并合并，
 * 保留收束窗口（wrapup LLM 数十秒~数分钟）内异步写入的
 * sessionArtifacts.board / supplement.materialId / boardHistory。
 *
 * 旧实现直接写回 endSession 在 claim 时拿到的快照 → 异步板书/补充材料回写被整包覆盖丢失。
 */
const mockTx = {
  teaching_sessions: { findUnique: jest.fn(), updateMany: jest.fn() },
  session_finalization_operations: { findFirst: jest.fn(), updateMany: jest.fn() },
};
const mockTransaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockTx));

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { $transaction: mockTransaction },
}));
jest.mock('../../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../events/outbox.repository', () => ({
  enqueueDomainEvent: jest.fn(async () => undefined),
}));
jest.mock('../session-events.service', () => ({
  recordSessionEvent: jest.fn(async () => undefined),
}));
jest.mock('../../../core/clock', () => ({
  now: () => new Date('2026-12-29T00:00:00.000Z'),
  simulatedNowOr: () => new Date('2026-12-29T00:00:00.000Z'),
}));

import { teachingSessionRepository } from '../TeachingSessionRepository';
import { mergeFinalizationTeachingState } from '../teaching-session-repository.types';

const REQUESTED_AT = '2026-12-29T00:00:00.000Z';

function claimSnapshotState() {
  return {
    classroomContext: { stage: 'wrapup' },
    pendingCheckpoint: { id: 'cp-old', question: '旧检查点' },
    lastCheckpointTurn: 3,
    finalization: {
      sessionClosure: 'processing',
      taskCompletion: 'not_started',
      reviewCompletion: 'not_started',
      lastAction: 'end_only',
      lastOperationId: 'end-op-1',
      lastRequestedAt: REQUESTED_AT,
    },
    sessionArtifacts: {
      endReason: 'completion-candidate',
      lessonReport: { met: true },
      board: { taskId: 't1', revision: 1, figure: { kind: 'old-board' } },
      boardHistory: [{ revision: 1, kind: 'old-board' }],
      supplement: { status: 'requested', requestedAt: REQUESTED_AT, topic: 'TIA', query: 'q' },
      pendingCheckpoint: { id: 'cp-art' },
    },
  };
}

/** 收束窗口内异步写方（patchSessionBoard / patchSessionSupplementMaterial）已落库的当前行 */
function currentRowAfterAsyncWrites() {
  const base = claimSnapshotState();
  return {
    ...base,
    sessionArtifacts: {
      ...base.sessionArtifacts,
      board: { taskId: 't1', revision: 3, figure: { kind: 'async-board' } },
      boardHistory: [{ revision: 1 }, { revision: 3 }],
      supplement: {
        status: 'requested',
        requestedAt: REQUESTED_AT,
        topic: 'TIA',
        query: 'q',
        materialId: 'mat-async',
        sourceUrl: 'https://supplement.example.com/x',
      },
    },
  };
}

/** endSession 在 claim 快照上 mergeFinalTeachingState 后的外发 payload（已清 pendingCheckpoint） */
function outgoingFinalState() {
  const base = claimSnapshotState();
  const { pendingCheckpoint: _p, lastCheckpointTurn: _l, ...rest } = base;
  const artifacts = { ...base.sessionArtifacts, endReason: 'manual-end' };
  delete (artifacts as Record<string, unknown>).pendingCheckpoint;
  return { ...rest, lss: 7, ktl: 6, sessionArtifacts: artifacts };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockTx.teaching_sessions.updateMany.mockResolvedValue({ count: 1 });
  mockTx.session_finalization_operations.findFirst.mockResolvedValue({ id: 'op-row-1' });
  mockTx.session_finalization_operations.updateMany.mockResolvedValue({ count: 1 });
  mockTx.teaching_sessions.findUnique.mockResolvedValue({
    teachingState: JSON.stringify(currentRowAfterAsyncWrites()),
  });
});

describe('mergeFinalizationTeachingState（纯函数）', () => {
  it('以当前行为底合并：保留异步 board / boardHistory / supplement.materialId，本次 endReason 生效', () => {
    const merged = mergeFinalizationTeachingState(outgoingFinalState(), currentRowAfterAsyncWrites());
    const artifacts = merged.sessionArtifacts as Record<string, unknown>;
    expect(artifacts.endReason).toBe('manual-end');
    expect((artifacts.board as { revision: number }).revision).toBe(3);
    expect((artifacts.board as { figure: { kind: string } }).figure.kind).toBe('async-board');
    expect(artifacts.boardHistory).toHaveLength(2);
    expect((artifacts.supplement as { materialId?: string }).materialId).toBe('mat-async');
    expect((artifacts.supplement as { status?: string }).status).toBe('requested');
    // 结束态清理仍然生效（当前行的旧 pending 不得被带回）
    expect(merged.pendingCheckpoint).toBeUndefined();
    expect(merged.lastCheckpointTurn).toBeUndefined();
    expect(artifacts.pendingCheckpoint).toBeUndefined();
  });

  it('当前行没有异步写入 → 保持外发快照的 board（不把旧值/空值盖回去）', () => {
    const current = claimSnapshotState();
    const merged = mergeFinalizationTeachingState(outgoingFinalState(), current);
    const artifacts = merged.sessionArtifacts as Record<string, unknown>;
    expect((artifacts.board as { revision: number }).revision).toBe(1);
    expect((artifacts.supplement as { materialId?: string }).materialId).toBeUndefined();
    expect(merged.pendingCheckpoint).toBeUndefined();
  });
});

describe('completeWithEvent：事务内重读当前 teachingState 再落库（D3-01）', () => {
  it('写入结果包含收束窗口内异步回写的板书/补充材料，且 finalization 标 completed', async () => {
    await teachingSessionRepository.completeWithEvent(
      'sess-1',
      'end-op-1',
      'lease-1',
      {
        messages: [],
        knowledgeState: [],
        teachingState: outgoingFinalState(),
        wrapup: { summarySource: 'model' },
        advisory: null,
        duration: 12,
      },
      { id: 'evt-1', type: 'lesson:completed' } as never,
      null,
    );

    // 事务内确实重读了当前行（而不是只写 claim 快照）
    expect(mockTx.teaching_sessions.findUnique).toHaveBeenCalledWith({
      where: { id: 'sess-1' },
      select: { teachingState: true },
    });
    const data = mockTx.teaching_sessions.updateMany.mock.calls[0][0].data;
    const written = JSON.parse(String(data.teachingState));
    expect(written.sessionArtifacts.endReason).toBe('manual-end');
    expect(written.sessionArtifacts.board).toMatchObject({ taskId: 't1', revision: 3 });
    expect(written.sessionArtifacts.boardHistory).toHaveLength(2);
    expect(written.sessionArtifacts.supplement.materialId).toBe('mat-async');
    expect(written.finalization.sessionClosure).toBe('completed');
    expect(written.pendingCheckpoint).toBeUndefined();
    expect(written.lss).toBe(7);
    // 落库仍受租约/状态 CAS 约束
    expect(mockTx.teaching_sessions.updateMany.mock.calls[0][0].where).toMatchObject({
      id: 'sess-1',
      status: 'finalizing',
      operationId: 'lease-1',
    });
  });
});
