/**
 * 路径重排快照与回退状态机性质测试（fast-check）
 *
 * 路径重排（path-replan-snapshot）负责在阶段重规划前保存快照并支持安全回退。
 * 关键不变量：
 *  1. 进度单调保护：已学完（status === 'completed'）的任务在回退后永不倒退回 todo；
 *  2. 计划互斥：taskIdsToDelete 与 tasksToRestore 的任务 id 交集恒为空；
 *  3. 范围隔离：taskIdsToDelete 只包含快照覆盖阶段内的新增任务，绝不误删快照外阶段或快照固有任务；
 *  4. LIFO 上限与不可变性：readReplanSnapshots(template).length <= KEEP_LATEST_SNAPSHOTS，
 *     最新快照位于下标 0，appendReplanSnapshot 不修改入参模板对象；
 *  5. 工时守恒：当恢复任务分钟数之和 > 0 时，pathEstimatedHoursAfter === taskMinutesToDisplayHours(sum)。
 */
import fc from 'fast-check';
import {
  appendReplanSnapshot,
  buildReplanContentSnapshot,
  buildRollbackPlan,
  KEEP_LATEST_SNAPSHOTS,
  latestReplanSnapshot,
  readReplanSnapshots,
} from '../path-replan-snapshot';
import { taskMinutesToDisplayHours } from '../../learning.helpers';

interface SimTask {
  id: string;
  title: string;
  estimatedMinutes: number;
  order: number;
  status: 'todo' | 'completed';
  completedAt: string | null;
}

interface SimMilestone {
  id: string;
  stageNumber: number;
  title: string;
  description: string | null;
  goal: string | null;
  estimatedHours: number | null;
  status: string;
  order: number;
  coreConceptId: string | null;
  coreConceptName: string | null;
  conceptId: string | null;
  subtasks: SimTask[];
}

interface SimEnv {
  milestones: SimMilestone[];
  template: Record<string, unknown>;
  nextTaskSeq: number;
  nextSnapSeq: number;
}

function createInitialEnv(): SimEnv {
  const milestones: SimMilestone[] = [1, 2, 3].map((stage) => ({
    id: `ms-${stage}`,
    stageNumber: stage,
    title: `阶段 ${stage}`,
    description: `描述 ${stage}`,
    goal: `目标 ${stage}`,
    estimatedHours: 2,
    status: stage === 1 ? 'active' : 'locked',
    order: stage,
    coreConceptId: `c-${stage}`,
    coreConceptName: `概念 ${stage}`,
    conceptId: `c-${stage}`,
    subtasks: [1, 2].map((idx) => ({
      id: `task-s${stage}-${idx}`,
      title: `任务 ${stage}-${idx}`,
      estimatedMinutes: 30,
      order: idx,
      status: 'todo',
      completedAt: null,
    })),
  }));
  return {
    milestones,
    template: {},
    nextTaskSeq: 100,
    nextSnapSeq: 1,
  };
}

describe('path-replan-snapshot · 状态机性质', () => {
  it('任意重排 / 完成任务 / 回退命令序列均保持进度保护、互斥性、范围隔离与 LIFO 上限', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.record({
              type: fc.constant('replan' as const),
              stageMask: fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()),
              addCount: fc.integer({ min: 1, max: 3 }),
              minutes: fc.integer({ min: 10, max: 90 }),
            }),
            fc.record({
              type: fc.constant('complete' as const),
              stageIdx: fc.integer({ min: 0, max: 2 }),
              taskIdx: fc.integer({ min: 0, max: 4 }),
            }),
            fc.record({
              type: fc.constant('rollback' as const),
            }),
          ),
          { minLength: 1, maxLength: 20 },
        ),
        (ops) => {
          const env = createInitialEnv();
          const model = { completedIds: new Set<string>() };

          type Cmd = fc.Command<typeof model, SimEnv>;
          const commands: Cmd[] = ops.map((op) => {
            if (op.type === 'complete') {
              return {
                check: () => true,
                run: (m, r) => {
                  const ms = r.milestones[op.stageIdx % r.milestones.length];
                  if (!ms || ms.subtasks.length === 0) return;
                  const task = ms.subtasks[op.taskIdx % ms.subtasks.length];
                  task.status = 'completed';
                  task.completedAt = '2026-12-06T00:00:00.000Z';
                  m.completedIds.add(task.id);
                },
                toString: () => `complete(${op.stageIdx},${op.taskIdx})`,
              };
            }

            if (op.type === 'replan') {
              return {
                check: () => true,
                run: (_m, r) => {
                  const targetMilestones = r.milestones.filter((_, idx) => op.stageMask[idx]);
                  const scope = targetMilestones.length > 0 ? targetMilestones : [r.milestones[0]];

                  const snapId = `snap-${r.nextSnapSeq++}`;
                  const snap = buildReplanContentSnapshot({
                    pathId: 'path-1',
                    milestones: scope as unknown as Record<string, unknown>[],
                    snapshotId: snapId,
                    now: new Date(Date.UTC(2026, 11, 6, 0, 0, r.nextSnapSeq)),
                  });

                  const prevTemplateSnapshot = JSON.stringify(r.template);
                  const nextTemplate = appendReplanSnapshot(r.template, snap);
                  // 不可变性：不修改原模板对象
                  expect(JSON.stringify(r.template)).toBe(prevTemplateSnapshot);
                  r.template = nextTemplate;

                  const list = readReplanSnapshots(r.template);
                  expect(list.length).toBeLessThanOrEqual(KEEP_LATEST_SNAPSHOTS);
                  expect(list[0]?.id).toBe(snapId);
                  expect(latestReplanSnapshot(r.template)?.id).toBe(snapId);

                  // 模拟重排：保留已完成任务（真实重排语义）并新增/替换待办任务
                  for (const ms of scope) {
                    const keptCompleted = ms.subtasks.filter((t) => t.status === 'completed');
                    const added: SimTask[] = [];
                    for (let i = 0; i < op.addCount; i += 1) {
                      added.push({
                        id: `task-new-${r.nextTaskSeq++}`,
                        title: `新任务-${r.nextTaskSeq}`,
                        estimatedMinutes: op.minutes,
                        order: keptCompleted.length + i + 1,
                        status: 'todo',
                        completedAt: null,
                      });
                    }
                    ms.subtasks = [...keptCompleted, ...added];
                  }
                },
                toString: () => `replan(${op.addCount})`,
              };
            }

            return {
              check: () => true,
              run: (m, r) => {
                const snap = latestReplanSnapshot(r.template);
                if (!snap) return;

                const plan = buildRollbackPlan(
                  snap,
                  r.milestones as unknown as Record<string, unknown>[],
                );

                // 1) 互斥：待删 id 与待恢复 id 交集为空
                const restoreIds = new Set(plan.tasksToRestore.map((t) => t.id));
                for (const delId of plan.taskIdsToDelete) {
                  expect(restoreIds.has(delId)).toBe(false);
                }

                // 2) 范围隔离：待删 id 绝不属于快照 priorTaskIds，且只来自快照覆盖阶段
                const priorSet = new Set(snap.priorTaskIds);
                const scopeStages = new Set(snap.stageNumbers);
                const outOfScopeTaskIds = new Set(
                  r.milestones
                    .filter((ms) => !scopeStages.has(ms.stageNumber))
                    .flatMap((ms) => ms.subtasks.map((t) => t.id)),
                );
                for (const delId of plan.taskIdsToDelete) {
                  expect(priorSet.has(delId)).toBe(false);
                  expect(outOfScopeTaskIds.has(delId)).toBe(false);
                }

                // 3) 进度单调保护：当前已完成的任务，回退恢复后必须仍为 completed
                for (const t of plan.tasksToRestore) {
                  if (m.completedIds.has(t.id)) {
                    expect(t.status).toBe('completed');
                  }
                }

                // 4) 工时守恒
                const totalMinutes = plan.tasksToRestore.reduce(
                  (sum, t) => sum + (Number(t.estimatedMinutes) || 0),
                  0,
                );
                if (totalMinutes > 0) {
                  // 学时降维（2026-12-05）：展示口径为 1 位小数，不再向上取整
                  expect(plan.pathEstimatedHoursAfter).toBe(taskMinutesToDisplayHours(totalMinutes));
                }

                // 将回退计划应用到模拟状态
                const delSet = new Set(plan.taskIdsToDelete);
                const snapStageSet = new Set(snap.stageNumbers);
                for (const ms of r.milestones) {
                  if (!snapStageSet.has(ms.stageNumber)) continue;
                  const snapMs = snap.milestones.find((s) => s.stageNumber === ms.stageNumber);
                  if (!snapMs) continue;
                  const snapMsTaskIds = new Set(snapMs.subtasks.map((t) => t.id));
                  const restoredForMs = plan.tasksToRestore
                    .filter((t) => snapMsTaskIds.has(t.id))
                    .map((t) => ({
                      id: t.id,
                      title: t.title,
                      estimatedMinutes: t.estimatedMinutes,
                      order: t.order,
                      status: (t.status === 'completed' ? 'completed' : 'todo') as 'todo' | 'completed',
                      completedAt: t.completedAt,
                    }));
                  const untouched = ms.subtasks.filter((t) => !delSet.has(t.id) && !snapMsTaskIds.has(t.id));
                  ms.subtasks = [...restoredForMs, ...untouched];
                }
              },
              toString: () => 'rollback()',
            };
          });

          fc.modelRun(() => ({ model, real: env }), commands);
        },
      ),
      { numRuns: 100 },
    );
  });
});
