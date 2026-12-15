/**
 * 里程碑阶段解锁与路径结业状态机性质测试（fast-check）
 *
 * 覆盖 `task-completion.service.ts` 的 `assertTaskReadyForLearning` 与 `completeTask`：
 *  1. 锁阶段门禁（Locked-Stage Gate）：milestone.status === 'locked' 时拒绝开课；
 *     requireTaskIncomplete=true 时拒绝已完成任务；
 *  2. 幂等结算（Idempotent Completion）：重复 completeTask 对已完成任务零额外 XP、零额外 task:completed 事件；
 *  3. 顺序解锁（Sequential Unlock）：阶段 k 全部任务完成才标 completed 并解锁下一个 stageNumber > k 的 locked 阶段为 active；
 *  4. 渐进式路径防误结业（Progressive Path Completion Guard）：只要仍有未完成里程碑，即使 remainingTasks === 0
 *     也绝不把 learning_paths.status 置为 completed；仅当任务与里程碑全部完成时才结业且 path:completed 仅发一次。
 */
import fc from 'fast-check';

interface SimPath {
  id: string;
  userId: string;
  status: string;
  aiPromptTemplate: string | null;
  activeGenerationRunId: string | null;
  completedMilestones: number;
  updatedAt: Date;
}

interface SimMilestone {
  id: string;
  learningPathId: string;
  stageNumber: number;
  status: 'locked' | 'active' | 'completed';
  unlockedAt: Date | null;
  completedAt: Date | null;
  updatedAt: Date;
}

interface SimSubtask {
  id: string;
  userId: string;
  milestoneId: string;
  title: string;
  status: 'todo' | 'in_progress' | 'completed';
  estimatedMinutes: number;
  completedAt: Date | null;
  rating: number | null;
  updatedAt: Date;
}

const paths = new Map<string, SimPath>();
const milestones = new Map<string, SimMilestone>();
const subtasks = new Map<string, SimSubtask>();

const mockAddXp = jest.fn(async () => undefined);
const mockEnqueueDomainEvent = jest.fn(async (_tx: unknown, event: { type: string; aggregateId: string }) => event);
const mockTriggerNextStageDesign = jest.fn();

function attachRelations(task: SimSubtask) {
  const ms = milestones.get(task.milestoneId) ?? null;
  const path = ms ? paths.get(ms.learningPathId) ?? null : null;
  return {
    ...task,
    milestones: ms
      ? {
          ...ms,
          learning_paths: path ? { ...path } : null,
        }
      : null,
  };
}

const dbClient = {
  users: {
    findUnique: async () => null,
    update: async () => ({}),
  },
  learning_goals: {
    findFirst: async () => null,
  },
  learning_paths: {
    updateMany: async (args: { where: { id: string; userId?: string; status?: { not?: string } }; data: Partial<SimPath> }) => {
      const p = paths.get(args.where.id);
      if (!p) return { count: 0 };
      if (args.where.userId && p.userId !== args.where.userId) return { count: 0 };
      if (args.where.status?.not && p.status === args.where.status.not) return { count: 0 };
      paths.set(p.id, { ...p, ...args.data });
      return { count: 1 };
    },
    update: async (args: { where: { id: string }; data: Partial<SimPath> }) => {
      const p = paths.get(args.where.id)!;
      const next = { ...p, ...args.data };
      paths.set(p.id, next);
      return next;
    },
  },
  milestones: {
    updateMany: async (args: { where: { id: string; learningPathId?: string; status?: { not?: string } }; data: Partial<SimMilestone> }) => {
      const m = milestones.get(args.where.id);
      if (!m) return { count: 0 };
      if (args.where.learningPathId && m.learningPathId !== args.where.learningPathId) return { count: 0 };
      if (args.where.status?.not && m.status === args.where.status.not) return { count: 0 };
      milestones.set(m.id, { ...m, ...args.data });
      return { count: 1 };
    },
    findFirst: async (args: { where: { learningPathId: string; stageNumber: { gt: number }; status: string } }) => {
      const list = [...milestones.values()]
        .filter(
          (m) =>
            m.learningPathId === args.where.learningPathId
            && m.stageNumber > args.where.stageNumber.gt
            && m.status === args.where.status,
        )
        .sort((a, b) => a.stageNumber - b.stageNumber);
      return list[0] ? { ...list[0] } : null;
    },
    update: async (args: { where: { id: string }; data: Partial<SimMilestone> }) => {
      const m = milestones.get(args.where.id)!;
      const next = { ...m, ...args.data };
      milestones.set(m.id, next);
      return next;
    },
    count: async (args: { where: { learningPathId: string; status: string | { not: string } } }) => {
      return [...milestones.values()].filter((m) => {
        if (m.learningPathId !== args.where.learningPathId) return false;
        if (typeof args.where.status === 'string') return m.status === args.where.status;
        return m.status !== args.where.status.not;
      }).length;
    },
  },
  subtasks: {
    findUnique: async (args: { where: { id: string } }) => {
      const t = subtasks.get(args.where.id);
      return t ? attachRelations(t) : null;
    },
    updateMany: async (args: { where: { id: string; userId?: string; status?: { not: string } }; data: Partial<SimSubtask> }) => {
      const t = subtasks.get(args.where.id);
      if (!t) return { count: 0 };
      if (args.where.userId && t.userId !== args.where.userId) return { count: 0 };
      if (args.where.status?.not && t.status === args.where.status.not) return { count: 0 };
      subtasks.set(t.id, { ...t, ...args.data });
      return { count: 1 };
    },
    count: async (args: {
      where: {
        milestoneId?: string;
        milestones?: { learningPathId: string };
        status: { not: string };
      };
    }) => {
      return [...subtasks.values()].filter((t) => {
        if (args.where.milestoneId && t.milestoneId !== args.where.milestoneId) return false;
        if (args.where.milestones?.learningPathId) {
          const ms = milestones.get(t.milestoneId);
          if (!ms || ms.learningPathId !== args.where.milestones.learningPathId) return false;
        }
        return t.status !== args.where.status.not;
      }).length;
    },
  },
};

jest.mock('../../../../config/database', () => ({
  __esModule: true,
  default: dbClient,
}));

jest.mock('../../../../utils/with-transaction', () => ({
  withTransaction: async <T>(fn: (tx: typeof dbClient) => Promise<T>) => fn(dbClient),
}));

jest.mock('../../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('../../../achievements/achievement.service', () => ({
  __esModule: true,
  default: {
    addXp: (...args: unknown[]) => (mockAddXp as (...a: unknown[]) => Promise<void>)(...args),
    triggerAchievementCheck: jest.fn(async () => undefined),
  },
}));

jest.mock('../../../../events/outbox.repository', () => ({
  enqueueDomainEvent: (...args: unknown[]) =>
    (mockEnqueueDomainEvent as (...a: unknown[]) => Promise<unknown>)(...args),
}));

jest.mock('../../../learner/DashboardGuidanceSnapshotService', () => ({
  dashboardGuidanceSnapshotService: { refreshInBackground: jest.fn() },
}));

jest.mock('../../../learner/LearnerStateReviewService', () => ({
  learnerStateReviewService: { refreshInBackground: jest.fn() },
}));

jest.mock('../../../learner/ConceptConsolidatorService', () => ({
  conceptConsolidatorService: { refreshInBackground: jest.fn() },
}));

jest.mock('../../../jobs/background-task-tracker.service', () => ({
  runBackgroundTask: jest.fn(),
}));

jest.mock('../../../learner/LearnerSnapshotRefreshService', () => ({
  learnerSnapshotRefreshService: { refresh: jest.fn(async () => undefined) },
}));

jest.mock('../../../learner/LearnerProgressService', () => ({
  learnerProgressService: {
    evaluateTaskCompletion: jest.fn(async () => ({
      reasoning: null,
      suggestion: null,
      recommendations: ['继续下一节'],
    })),
  },
}));

jest.mock('../../path-mutation-safety', () => ({
  assertPathMutationSafe: jest.fn(),
  PathMutationConflictError: class PathMutationConflictError extends Error {
    code: string;
    constructor(msg: string, code: string) {
      super(msg);
      this.code = code;
    }
  },
}));

jest.mock('../../generation/run-lifecycle', () => ({
  getActiveGenerationRun: jest.fn(async () => null),
}));

jest.mock('../../queries/path-views.queries', () => ({
  getPathLearningAccessState: jest.fn(() => ({
    canStartLearning: true,
    learningBlockedReason: null,
  })),
}));

jest.mock('../../generation/progressive-design', () => ({
  isProgressiveStageDesignEnabled: () => true,
  triggerNextStageDesign: (...args: unknown[]) => mockTriggerNextStageDesign(...args),
}));

import { assertTaskReadyForLearning, completeTask } from '../task-completion.service';

describe('stage-unlock & task-completion · 状态机性质', () => {
  beforeEach(() => {
    paths.clear();
    milestones.clear();
    subtasks.clear();
    jest.clearAllMocks();
  });

  it('渐进式与多阶段路径下严格满足锁阶段门禁、幂等结算、顺序解锁与防误结业', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 4 }),
        fc.array(fc.integer({ min: 1, max: 3 }), { minLength: 4, maxLength: 4 }),
        fc.boolean(),
        fc.array(
          fc.oneof(
            fc.record({ type: fc.constant('complete' as const), idx: fc.integer({ min: 0, max: 15 }) }),
            fc.record({ type: fc.constant('checkReady' as const), idx: fc.integer({ min: 0, max: 15 }), requireIncomplete: fc.boolean() }),
            fc.record({ type: fc.constant('populate' as const), stage: fc.integer({ min: 2, max: 4 }) }),
          ),
          { minLength: 1, maxLength: 24 },
        ),
        async (stageCount, taskCountsPerStage, progressiveMode, ops) => {
          paths.clear();
          milestones.clear();
          subtasks.clear();
          mockAddXp.mockClear();
          mockEnqueueDomainEvent.mockClear();
          mockTriggerNextStageDesign.mockClear();

          const now = new Date(Date.UTC(2026, 11, 6, 0, 0, 0));
          paths.set('path-1', {
            id: 'path-1',
            userId: 'user-1',
            status: 'active',
            aiPromptTemplate: null,
            activeGenerationRunId: null,
            completedMilestones: 0,
            updatedAt: now,
          });

          let taskSeq = 1;
          for (let s = 1; s <= stageCount; s += 1) {
            const msId = `ms-${s}`;
            milestones.set(msId, {
              id: msId,
              learningPathId: 'path-1',
              stageNumber: s,
              status: s === 1 ? 'active' : 'locked',
              unlockedAt: s === 1 ? now : null,
              completedAt: null,
              updatedAt: now,
            });
            // 渐进式模式下，s > 1 初始无 subtasks，解锁后由 populate 注入
            const initialCount = progressiveMode && s > 1 ? 0 : taskCountsPerStage[s - 1];
            for (let k = 0; k < initialCount; k += 1) {
              const id = `task-${taskSeq++}`;
              subtasks.set(id, {
                id,
                userId: 'user-1',
                milestoneId: msId,
                title: `任务 ${id}`,
                status: 'todo',
                estimatedMinutes: 20,
                completedAt: null,
                rating: null,
                updatedAt: now,
              });
            }
          }

          const assertPathInvariants = () => {
            const allMs = [...milestones.values()].sort((a, b) => a.stageNumber - b.stageNumber);
            const allCompleted = allMs.every((m) => m.status === 'completed');
            const path = paths.get('path-1')!;
            if (!allCompleted) {
              expect(path.status).not.toBe('completed');
            }
            const pathCompletedEvents = mockEnqueueDomainEvent.mock.calls.filter(
              (c) => (c[1] as { type: string }).type === 'path:completed',
            );
            expect(pathCompletedEvents.length).toBeLessThanOrEqual(1);
            if (path.status === 'completed') {
              expect(pathCompletedEvents.length).toBe(1);
            }
          };

          interface Model {
            completedTaskIds: Set<string>;
          }
          const model: Model = { completedTaskIds: new Set() };

          type Cmd = fc.AsyncCommand<Model, unknown>;
          const commands: Cmd[] = ops.map((op) => {
            if (op.type === 'populate') {
              return {
                check: () => true,
                run: async () => {
                  const stageNum = ((op.stage - 2) % (stageCount - 1)) + 2;
                  const ms = milestones.get(`ms-${stageNum}`);
                  if (!ms || ms.status !== 'active') return;
                  const existing = [...subtasks.values()].filter((t) => t.milestoneId === ms.id);
                  if (existing.length > 0) return;
                  const count = taskCountsPerStage[stageNum - 1];
                  for (let k = 0; k < count; k += 1) {
                    const id = `task-${taskSeq++}`;
                    subtasks.set(id, {
                      id,
                      userId: 'user-1',
                      milestoneId: ms.id,
                      title: `渐进任务 ${id}`,
                      status: 'todo',
                      estimatedMinutes: 20,
                      completedAt: null,
                      rating: null,
                      updatedAt: now,
                    });
                  }
                  assertPathInvariants();
                },
                toString: () => `populate(${op.stage})`,
              };
            }

            if (op.type === 'checkReady') {
              return {
                check: () => subtasks.size > 0,
                run: async () => {
                  const list = [...subtasks.values()];
                  const target = list[op.idx % list.length];
                  const ms = milestones.get(target.milestoneId)!;
                  if (ms.status === 'locked' || (op.requireIncomplete && target.status === 'completed')) {
                    await expect(
                      assertTaskReadyForLearning(target.id, 'user-1', {
                        requireTaskIncomplete: op.requireIncomplete,
                      }),
                    ).rejects.toThrow();
                  } else {
                    await expect(
                      assertTaskReadyForLearning(target.id, 'user-1', {
                        requireTaskIncomplete: op.requireIncomplete,
                      }),
                    ).resolves.toBeUndefined();
                  }
                },
                toString: () => `checkReady(${op.idx})`,
              };
            }

            return {
              check: () => subtasks.size > 0,
              run: async (m) => {
                const list = [...subtasks.values()];
                const target = list[op.idx % list.length];
                const xpBefore = mockAddXp.mock.calls.length;
                const taskEventsBefore = mockEnqueueDomainEvent.mock.calls.filter(
                  (c) => (c[1] as { type: string }).type === 'task:completed',
                ).length;

                const alreadyDone = m.completedTaskIds.has(target.id);
                const result = await completeTask({ taskId: target.id, userId: 'user-1' });

                const taskEventsAfter = mockEnqueueDomainEvent.mock.calls.filter(
                  (c) => (c[1] as { type: string }).type === 'task:completed',
                ).length;

                if (alreadyDone) {
                  expect(result.alreadyCompleted).toBe(true);
                  expect(mockAddXp.mock.calls.length).toBe(xpBefore);
                  expect(taskEventsAfter).toBe(taskEventsBefore);
                } else {
                  m.completedTaskIds.add(target.id);
                  expect(mockAddXp.mock.calls.length).toBe(xpBefore + 1);
                  expect(taskEventsAfter).toBe(taskEventsBefore + 1);

                  const ms = milestones.get(target.milestoneId)!;
                  const msRemaining = [...subtasks.values()].filter(
                    (t) => t.milestoneId === ms.id && t.status !== 'completed',
                  ).length;
                  if (msRemaining === 0) {
                    expect(ms.status).toBe('completed');
                    const nextMs = [...milestones.values()]
                      .filter((x) => x.stageNumber > ms.stageNumber)
                      .sort((a, b) => a.stageNumber - b.stageNumber)[0];
                    if (nextMs && nextMs.stageNumber === ms.stageNumber + 1) {
                      expect(nextMs.status).not.toBe('locked');
                    }
                  } else {
                    expect(ms.status).not.toBe('completed');
                  }
                }
                assertPathInvariants();
              },
              toString: () => `complete(${op.idx})`,
            };
          });

          await fc.asyncModelRun(() => ({ model, real: {} }), commands);
        },
      ),
      { numRuns: 60 },
    );
  });
});
