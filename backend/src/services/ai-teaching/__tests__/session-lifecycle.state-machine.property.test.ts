/**
 * 教学会话生命周期与收尾策略状态机性质测试（fast-check）
 *
 * 会话生命周期是「开课并发防重（openKey 唯一）、租约过期安全接管、初始化原子性」的核心协议。
 * 关键不变量：
 *  1. OpenKey 唯一性：同一 (userId, taskId) 任意时刻至多 1 行拥有非空 openKey；
 *  2. 租约保护与接管：initializing 在租期内重复 reserve 必须复用（created=false），
 *     租期届满或 failed 后才允许 supersede 旧行（openKey=null, status='superseded'）并新建；
 *  3. 初始化原子性与 Fencing：completeInitialization 仅当 status==='initializing' 且 operationId
 *     匹配时成功，递增 revision、清空 operationId 并同事务调用 appendTeachingMessages；否则抛冲突且不写消息；
 *  4. 失败回收：failInitialization 将 initializing 转为 failed 并保留 openKey，供下次 reserve 接管；
 *  5. SessionFinalizationPolicy：mergeFinalTeachingState 必清 pendingCheckpoint/lastCheckpointTurn 且不改入参；
 *     updateSessionFinalizationState 仅更新目标步骤并保留其余两步。
 */
import fc from 'fast-check';

interface SessionRow {
  id: string;
  userId: string;
  taskId: string;
  learningPathId: string | null;
  milestoneId: string | null;
  subject: string;
  topic: string;
  taskType: string;
  mode: string;
  status: string;
  messages: string | null;
  knowledgeState: string;
  teachingState: string | null;
  wrapup: string | null;
  advisory: string | null;
  startTime: Date;
  endTime: Date | null;
  duration: number | null;
  openKey: string | null;
  operationId: string | null;
  operationKind: string | null;
  operationLeaseExpiresAt: Date | null;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

const sessions = new Map<string, SessionRow>();
const events: Array<Record<string, unknown>> = [];
const mockAppendTeachingMessages = jest.fn();
let virtualNowMs = Date.UTC(2026, 11, 6, 0, 0, 0);

function matchesWhere(row: SessionRow, where: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR' && Array.isArray(v)) {
      if (!v.some((branch) => matchesWhere(row, branch as Record<string, unknown>))) return false;
      continue;
    }
    const actual = row[k as keyof SessionRow];
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const cond = v as { lte?: Date };
      if (cond.lte instanceof Date) {
        if (!(actual instanceof Date) || actual.getTime() > cond.lte.getTime()) return false;
        continue;
      }
    }
    if (v instanceof Date && actual instanceof Date) {
      if (v.getTime() !== actual.getTime()) return false;
    } else if (actual !== v) {
      return false;
    }
  }
  return true;
}

function applyUpdateData(row: SessionRow, data: Record<string, unknown>): SessionRow {
  const next: SessionRow = { ...row };
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && !(v instanceof Date) && 'increment' in v) {
      const inc = (v as { increment: number }).increment;
      (next as unknown as Record<string, unknown>)[k] = ((next as unknown as Record<string, number>)[k] ?? 0) + inc;
    } else {
      (next as unknown as Record<string, unknown>)[k] = v;
    }
  }
  return next;
}

const dbClient = {
  subtasks: {
    findFirst: async (args: { where: { id: string; userId: string } }) =>
      args.where.id === 'task-1' && args.where.userId === 'user-1' ? { id: 'task-1' } : null,
    updateMany: async (args: { where: { id: string; userId: string } }) =>
      ({ count: args.where.id === 'task-1' && args.where.userId === 'user-1' ? 1 : 0 }),
  },
  teaching_sessions: {
    findUnique: async (args: { where: { id?: string; openKey?: string }; select?: Record<string, boolean> }) => {
      let found: SessionRow | undefined;
      if (args.where.id) {
        found = sessions.get(args.where.id);
      } else if (args.where.openKey) {
        for (const row of sessions.values()) {
          if (row.openKey === args.where.openKey) {
            found = row;
            break;
          }
        }
      }
      if (!found) return null;
      return { ...found };
    },
    create: async (args: { data: Partial<SessionRow> & { id: string } }) => {
      if (args.data.openKey) {
        for (const row of sessions.values()) {
          if (row.openKey === args.data.openKey) {
            throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
          }
        }
      }
      const now = new Date(virtualNowMs);
      const created: SessionRow = {
        id: args.data.id,
        userId: args.data.userId ?? 'user-1',
        taskId: args.data.taskId ?? 'task-1',
        learningPathId: args.data.learningPathId ?? null,
        milestoneId: args.data.milestoneId ?? null,
        subject: args.data.subject ?? 'math',
        topic: args.data.topic ?? 'topic',
        taskType: args.data.taskType ?? 'practice',
        mode: args.data.mode ?? 'tutor',
        status: args.data.status ?? 'initializing',
        messages: args.data.messages ?? null,
        knowledgeState: args.data.knowledgeState ?? '[]',
        teachingState: args.data.teachingState ?? null,
        wrapup: null,
        advisory: null,
        startTime: args.data.startTime ?? now,
        endTime: args.data.endTime ?? null,
        duration: null,
        openKey: args.data.openKey ?? null,
        operationId: args.data.operationId ?? null,
        operationKind: args.data.operationKind ?? null,
        operationLeaseExpiresAt: args.data.operationLeaseExpiresAt ?? null,
        revision: 1,
        createdAt: now,
        updatedAt: args.data.updatedAt ?? now,
      };
      sessions.set(created.id, created);
      return { ...created };
    },
    updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      let count = 0;
      for (const [id, row] of sessions.entries()) {
        if (matchesWhere(row, args.where)) {
          sessions.set(id, applyUpdateData(row, args.data));
          count += 1;
        }
      }
      return { count };
    },
  },
  session_events: {
    create: async (args: { data: Record<string, unknown> }) => {
      events.push(args.data);
      return args.data;
    },
  },
};

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: dbClient,
}));

jest.mock('../../../utils/with-transaction', () => ({
  withTransaction: async <T>(fn: (tx: typeof dbClient) => Promise<T>) => fn(dbClient),
}));

jest.mock('../teaching-session-message-store', () => ({
  appendTeachingMessages: (...args: unknown[]) => mockAppendTeachingMessages(...args),
  commitTeachingMessages: jest.fn(),
  hydrateTeachingSessionMessages: async (records: SessionRow[]) => records,
  TeachingMessageBaseStaleError: class TeachingMessageBaseStaleError extends Error {},
}));

jest.mock('../../../events/outbox.repository', () => ({
  enqueueDomainEvent: jest.fn(),
}));

jest.mock('../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('../../../modules/virtual-lab/services/simulation-clock-context', () => ({
  simulatedNowOr: () => new Date(virtualNowMs),
}));

import {
  hasReliableSessionEvaluation,
  mergeFinalTeachingState,
  updateSessionFinalizationState,
  type FinalizeAction,
  type FinalizationStepStatus,
  type SessionEvaluationSource,
} from '../SessionFinalizationPolicy';
import {
  TEACHING_OPERATION_LEASE_MS,
  TeachingSessionConflictError,
  TeachingSessionRepository,
} from '../TeachingSessionRepository';

describe('SessionFinalizationPolicy · 性质', () => {
  it('mergeFinalTeachingState 必清待处理检查点且不修改入参 currentState', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.constantFrom('a', 'b', 'pendingCheckpoint', 'lastCheckpointTurn'), fc.string()),
        fc.dictionary(fc.constantFrom('score', 'pendingCheckpoint'), fc.integer()),
        (currentExtra, artifactsExtra) => {
          const currentState = {
            ...currentExtra,
            pendingCheckpoint: { id: 'cp-1' },
            lastCheckpointTurn: 3,
          };
          const snapshot = JSON.stringify(currentState);
          const merged = mergeFinalTeachingState(
            currentState,
            { lss: 5 },
            { ...artifactsExtra, pendingCheckpoint: { id: 'cp-2' } },
          );
          expect(JSON.stringify(currentState)).toBe(snapshot);
          expect(merged.pendingCheckpoint).toBeUndefined();
          expect(merged.lastCheckpointTurn).toBeUndefined();
          expect((merged.sessionArtifacts as Record<string, unknown>).pendingCheckpoint).toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('updateSessionFinalizationState 仅更新目标步骤并保留其余步骤，省略 errorCode 时清除旧错误码', () => {
    const stepArb = fc.constantFrom<'sessionClosure' | 'taskCompletion' | 'reviewCompletion'>(
      'sessionClosure',
      'taskCompletion',
      'reviewCompletion',
    );
    const statusArb = fc.constantFrom<FinalizationStepStatus>(
      'not_started',
      'processing',
      'completed',
      'failed',
      'skipped',
    );
    const actionArb = fc.constantFrom<FinalizeAction>('end_only', 'complete_task', 'complete_review');

    fc.assert(
      fc.property(
        stepArb,
        statusArb,
        actionArb,
        fc.option(fc.constant('ERR_CODE'), { nil: undefined }),
        (step, status, action, errorCode) => {
          const prev = {
            finalization: {
              sessionClosure: 'completed',
              taskCompletion: 'processing',
              reviewCompletion: 'not_started',
              lastAction: 'complete_task',
              lastOperationId: 'op-0',
              lastRequestedAt: '2026-12-06T00:00:00.000Z',
              lastErrorCode: 'OLD_ERR',
            },
          };
          const next = updateSessionFinalizationState(prev, action, 'op-1', step, status, { errorCode });
          const f = next.finalization as Record<string, unknown>;
          expect(f[step]).toBe(status);
          if (step !== 'sessionClosure') expect(f.sessionClosure).toBe('completed');
          if (step !== 'taskCompletion') expect(f.taskCompletion).toBe('processing');
          if (step !== 'reviewCompletion') expect(f.reviewCompletion).toBe('not_started');
          if (errorCode) expect(f.lastErrorCode).toBe(errorCode);
          else expect(f.lastErrorCode).toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('hasReliableSessionEvaluation 仅在 model/ai-fallback 且评估非空时为真', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<SessionEvaluationSource>('model', 'ai-fallback', 'failed', 'unavailable'),
        fc.option(fc.record({ lss: fc.integer() }), { nil: null }),
        (source, evaluation) => {
          const expected = (source === 'model' || source === 'ai-fallback') && evaluation !== null;
          expect(hasReliableSessionEvaluation(evaluation, source)).toBe(expected);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('TeachingSessionRepository · 生命周期状态机性质', () => {
  beforeEach(() => {
    sessions.clear();
    events.length = 0;
    jest.clearAllMocks();
    virtualNowMs = Date.UTC(2026, 11, 6, 0, 0, 0);
  });

  it('任意 reserve / completeInitialization / failInitialization / 时间推进序列均维持生命周期不变量', async () => {
    const repo = new TeachingSessionRepository();

    interface Model {
      activeRowId: string | null;
      status: 'absent' | 'initializing' | 'active' | 'failed';
      operationId: string | null;
      leaseExpiresAtMs: number | null;
      revision: number;
      seq: number;
    }

    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.record({ type: fc.constant('reserve' as const) }),
            fc.record({ type: fc.constant('completeInit' as const), useWrongOp: fc.boolean() }),
            fc.record({ type: fc.constant('failInit' as const), useWrongOp: fc.boolean() }),
            fc.record({
              type: fc.constant('advance' as const),
              deltaMs: fc.integer({ min: 1000, max: TEACHING_OPERATION_LEASE_MS + 30_000 }),
            }),
          ),
          { minLength: 1, maxLength: 20 },
        ),
        async (ops) => {
          sessions.clear();
          events.length = 0;
          mockAppendTeachingMessages.mockClear();
          virtualNowMs = Date.UTC(2026, 11, 6, 0, 0, 0);

          const model: Model = {
            activeRowId: null,
            status: 'absent',
            operationId: null,
            leaseExpiresAtMs: null,
            revision: 0,
            seq: 1,
          };

          const assertGlobalInvariants = () => {
            const openRows = [...sessions.values()].filter((r) => r.openKey !== null);
            expect(openRows.length).toBeLessThanOrEqual(1);
            if (model.activeRowId) {
              expect(openRows[0]?.id).toBe(model.activeRowId);
              expect(openRows[0]?.status).toBe(model.status);
            }
          };

          type Cmd = fc.AsyncCommand<Model, TeachingSessionRepository>;
          const commands: Cmd[] = ops.map((op) => {
            if (op.type === 'advance') {
              return {
                check: () => true,
                run: async () => {
                  virtualNowMs += op.deltaMs;
                  assertGlobalInvariants();
                },
                toString: () => `advance(${op.deltaMs})`,
              };
            }

            if (op.type === 'reserve') {
              return {
                check: () => true,
                run: async (m, r) => {
                  const newId = `sess-${m.seq++}`;
                  const res = await r.reserve({
                    id: newId,
                    userId: 'user-1',
                    taskId: 'task-1',
                    subject: 'math',
                    topic: '期望效用',
                    taskType: 'practice',
                  });

                  const leaseExpired = m.status === 'initializing'
                    && (m.leaseExpiresAtMs === null || m.leaseExpiresAtMs <= virtualNowMs);
                  const canSupersede = m.status === 'absent' || m.status === 'failed' || leaseExpired;

                  if (canSupersede) {
                    const prevId = m.activeRowId;
                    expect(res.created).toBe(true);
                    expect(res.session.id).toBe(newId);
                    expect(res.operationId).not.toBeNull();
                    if (prevId) {
                      const prevRow = sessions.get(prevId);
                      expect(prevRow?.status).toBe('superseded');
                      expect(prevRow?.openKey).toBeNull();
                    }
                    m.activeRowId = newId;
                    m.status = 'initializing';
                    m.operationId = res.operationId;
                    m.leaseExpiresAtMs = virtualNowMs + TEACHING_OPERATION_LEASE_MS;
                    m.revision = 1;
                  } else {
                    expect(res.created).toBe(false);
                    expect(res.session.id).toBe(m.activeRowId);
                    expect(res.operationId).toBeNull();
                  }
                  assertGlobalInvariants();
                },
                toString: () => 'reserve()',
              };
            }

            if (op.type === 'completeInit') {
              return {
                check: (m) => m.activeRowId !== null,
                run: async (m, r) => {
                  const targetId = m.activeRowId!;
                  const opId = op.useWrongOp ? 'wrong-op-id' : (m.operationId ?? 'missing-op');
                  const beforeAppendCalls = mockAppendTeachingMessages.mock.calls.length;
                  const payload = {
                    messages: [{ role: 'assistant' as const, content: '欢迎', timestamp: '2026-12-06T00:00:00.000Z' }],
                    knowledgeState: [],
                    teachingState: { sessionArtifacts: {} },
                  };

                  if (m.status === 'initializing' && opId === m.operationId) {
                    const updated = await r.completeInitialization(targetId, opId, payload);
                    expect(updated.status).toBe('active');
                    expect(mockAppendTeachingMessages.mock.calls.length).toBe(beforeAppendCalls + 1);
                    m.status = 'active';
                    m.operationId = null;
                    m.leaseExpiresAtMs = null;
                    m.revision += 1;
                    expect(sessions.get(targetId)?.revision).toBe(m.revision);
                  } else {
                    await expect(r.completeInitialization(targetId, opId, payload)).rejects.toBeInstanceOf(
                      TeachingSessionConflictError,
                    );
                    expect(mockAppendTeachingMessages.mock.calls.length).toBe(beforeAppendCalls);
                  }
                  assertGlobalInvariants();
                },
                toString: () => `completeInit(wrong=${op.useWrongOp})`,
              };
            }

            return {
              check: (m) => m.activeRowId !== null,
              run: async (m, r) => {
                const targetId = m.activeRowId!;
                const opId = op.useWrongOp ? 'wrong-op-id' : (m.operationId ?? 'missing-op');
                await r.failInitialization(targetId, opId);
                if (m.status === 'initializing' && opId === m.operationId) {
                  m.status = 'failed';
                  m.operationId = null;
                  m.leaseExpiresAtMs = null;
                  m.revision += 1;
                  expect(sessions.get(targetId)?.openKey).not.toBeNull();
                }
                assertGlobalInvariants();
              },
              toString: () => `failInit(wrong=${op.useWrongOp})`,
            };
          });

          await fc.asyncModelRun(() => ({ model, real: repo }), commands);
        },
      ),
      { numRuns: 80 },
    );
  });
});
