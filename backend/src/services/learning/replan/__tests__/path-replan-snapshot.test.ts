/**
 * 重排快照与回退单测（R8 选项 B：快照 + 一键回退）：
 * buildReplanContentSnapshot 原文保真 / appendReplanSnapshot LIFO 截断 /
 * buildRollbackPlan 三类语义（删除新增、按 id 还原、进度保护不倒退）。
 * 触发背景：重排此前只有 overwrite，旧安排永久消失（2026-09-29 审核实证）。
 */
import {
  buildReplanContentSnapshot,
  appendReplanSnapshot,
  readReplanSnapshots,
  latestReplanSnapshot,
  buildRollbackPlan,
  KEEP_LATEST_SNAPSHOTS,
  restoreSidecarsOnTemplate,
} from '../path-replan-snapshot';

function fakeTasks(stage: number, defs: Array<[string, string, number]>) {
  return defs.map(([id, title, minutes], i) => ({
    id, title, description: `${title}-desc`, taskType: 'practice', estimatedMinutes: minutes,
    acceptanceCriteria: 'ok', order: i, status: 'todo', completedAt: null as string | null, rating: null,
    feedback: null, cognitiveLoad: 'medium', cognitiveLevel: 'understand',
    coreConcept: 'c1', linkedConceptId: 'concept-1', linkedConceptName: 'c1', conceptId: null,
    knowledgeType: 'concept', displayLabel: null, transferable: false, learningObjectives: null,
    annotationConfidence: null,
    milestoneStage: stage,
  }));
}

function fakeMilestone(stageNumber: number, tasks: Record<string, unknown>[]) {
  return {
    id: `ms-${stageNumber}`, stageNumber, title: `M${stageNumber} 原标题`, description: '原描述',
    goal: '原目标', estimatedHours: 5, status: 'unlocked', order: stageNumber - 1,
    coreConceptId: 'concept-1', coreConceptName: '原概念', conceptId: null, subtasks: tasks,
  };
}

const snapshotInput = () => ({
  pathId: 'lp_x',
  milestones: [
    fakeMilestone(1, fakeTasks(1, [['st_1_a', '旧任务A', 30], ['st_1_b', '旧任务B', 60]])),
    fakeMilestone(2, fakeTasks(2, [['st_2_a', '旧任务C', 45]])),
  ],
  reason: '前置缺口',
  triggerSource: 'ai-teaching',
  mode: 'overwrite',
  fromStageNumber: 1,
  pathEstimatedHours: 10,
});

describe('buildReplanContentSnapshot', () => {
  it('任务/阶段原文全量保真（分钟/顺序/概念绑定/完成态）', () => {
    const s = buildReplanContentSnapshot(snapshotInput());
    expect(s.id).toMatch(/^rps_/);
    expect(s.stageNumbers).toEqual([1, 2]);
    expect(s.priorTaskIds).toEqual(['st_1_a', 'st_1_b', 'st_2_a']);
    const t = s.milestones[0].subtasks[1];
    expect(t).toMatchObject({ id: 'st_1_b', title: '旧任务B', estimatedMinutes: 60, order: 1, status: 'todo' });
    expect(s.milestones[0].title).toBe('M1 原标题');
    expect(s.pathEstimatedHours).toBe(10);
  });

  it('已完成任务的 completedAt 被序列化为 ISO', () => {
    const m = fakeMilestone(1, fakeTasks(1, [['st_1_a', '旧任务A', 30]]));
    m.subtasks[0].status = 'completed';
    m.subtasks[0].completedAt = '2026-09-29T08:00:00.000Z';
    const s = buildReplanContentSnapshot({ pathId: 'lp_x', milestones: [m] });
    expect(s.milestones[0].subtasks[0].completedAt).toBe('2026-09-29T08:00:00.000Z');
  });
});

describe('appendReplanSnapshot / read / latest', () => {
  it('LIFO：最新在前；超过上限截断最旧', () => {
    let tpl: Record<string, unknown> | null = null;
    for (let i = 0; i < KEEP_LATEST_SNAPSHOTS + 2; i++) {
      tpl = appendReplanSnapshot(tpl, buildReplanContentSnapshot({
        ...snapshotInput(), snapshotId: `rps_${i}`,
      }));
    }
    const all = readReplanSnapshots(tpl);
    expect(all.length).toBe(KEEP_LATEST_SNAPSHOTS);
    expect(all[0].id).toBe(`rps_${KEEP_LATEST_SNAPSHOTS + 1}`);
    expect(latestReplanSnapshot(tpl)!.id).toBe(`rps_${KEEP_LATEST_SNAPSHOTS + 1}`);
    // 最旧的 KEEP_LATEST_SNAPSHOTS+1 条已被截断，只剩 1..N
    expect(latestReplanSnapshot(tpl, 'rps_1')).toBeNull();
    expect(latestReplanSnapshot(tpl, `rps_${KEEP_LATEST_SNAPSHOTS - 1}`)!.id).toBe(`rps_${KEEP_LATEST_SNAPSHOTS - 1}`);
  });

  it('坏模板/坏条目宽容', () => {
    expect(readReplanSnapshots(null)).toEqual([]);
    expect(readReplanSnapshots({ replanSnapshots: 'oops' })).toEqual([]);
    expect(readReplanSnapshots({ replanSnapshots: [null, {}, { id: 'x' }] })).toEqual([]);
  });
});

describe('buildRollbackPlan', () => {
  const snapshot = () => buildReplanContentSnapshot(snapshotInput());

  it('删除重排新增、按 id 还原旧任务', () => {
    const current = [
      fakeMilestone(1, [
        ...fakeTasks(1, [['st_1_new1', '重排新增1', 30], ['st_1_new2', '重排新增2', 45]]),
        // 旧任务A 保留（同 id）
        { ...fakeTasks(1, [['st_1_a', '旧任务A（被改写）', 90]])[0] },
      ]),
      fakeMilestone(2, []),
    ];
    const plan = buildRollbackPlan(snapshot(), current);
    expect(plan.taskIdsToDelete.sort()).toEqual(['st_1_new1', 'st_1_new2']);
    const restoredA = plan.tasksToRestore.find((t) => t.id === 'st_1_a')!;
    expect(restoredA.title).toBe('旧任务A');
    expect(restoredA.estimatedMinutes).toBe(30);
    expect(plan.pathEstimatedHoursAfter).toBe(2.3); // 30+60+45=135min → 2.25h，如实取 1 位小数（旧口径 ceil 成 3h）
    expect(plan.warnings).toEqual([]);
  });

  it('进度保护：现任务 completed 而快照是 todo → 回退保留 completed', () => {
    const current = [
      fakeMilestone(1, (() => {
        const t = fakeTasks(1, [['st_1_a', '旧任务A', 30]])[0];
        t.status = 'completed';
        t.completedAt = '2026-09-29T09:00:00.000Z';
        return [t];
      })()),
      fakeMilestone(2, []),
    ];
    const plan = buildRollbackPlan(snapshot(), current);
    const restoredA = plan.tasksToRestore.find((t) => t.id === 'st_1_a')!;
    expect(restoredA.status).toBe('completed');
    expect(restoredA.completedAt).toBe('2026-09-29T09:00:00.000Z');
    expect(plan.warnings.join(' ')).toMatch(/完成进度/);
  });

  it('阶段缺失宽容：告警并跳过该阶段的任务清理', () => {
    const plan = buildRollbackPlan(snapshot(), [fakeMilestone(1, [])]);
    expect(plan.warnings.join(' ')).toMatch(/阶段 2/);
    expect(plan.taskIdsToDelete).toEqual([]);
  });
});

/** D2-02：回退对称性——快照补齐 kcAnnotation.byStage / stageDesigns / _generation.stageDesign，
 * 回退时还原并按剩余 byStage 重算顶层 conceptKcs / kcGraph。 */
describe('D2-02 回退对称性：阶段级 sidecar 与 KC 顶层', () => {
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const STAGE1_KC = {
    conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc1', name: '旧 KC1' }] }],
    kcGraph: { nodes: [{ kcId: 'kc1', name: '旧 KC1' }], edges: [] },
    taskKcLinks: [{ taskId: 'st_1_a', linkedKCs: ['kc1'] }],
  };
  const STAGE2_KC = {
    conceptKcs: [{ conceptId: 'c2', kcs: [{ kcId: 'kc2', name: '阶段2 KC' }] }],
    kcGraph: { nodes: [{ kcId: 'kc2', name: '阶段2 KC' }], edges: [] },
    taskKcLinks: [{ taskId: 'st_2_a', linkedKCs: ['kc2'] }],
  };
  const ORIGINAL_TEMPLATE = {
    kcAnnotation: {
      version: 2,
      byStage: { '1': STAGE1_KC, '2': STAGE2_KC },
      conceptKcs: [
        { conceptId: 'c1', kcs: [{ kcId: 'kc1', name: '旧 KC1' }] },
        { conceptId: 'c2', kcs: [{ kcId: 'kc2', name: '阶段2 KC' }] },
      ],
      kcGraph: { nodes: [{ kcId: 'kc1' }, { kcId: 'kc2' }], edges: [] },
      taskKcLinks: [
        { taskId: 'st_1_a', linkedKCs: ['kc1'] },
        { taskId: 'st_2_a', linkedKCs: ['kc2'] },
      ],
    },
    stageDesigns: {
      'stage-1': { normalizedOutput: { subtasks: [{ id: 'st_1_a' }] }, redesignedAt: 'old' },
      'stage-2': { normalizedOutput: { subtasks: [{ id: 'st_2_a' }] } },
    },
    _generation: { stageDesign: 'succeeded', lastError: 'old-error', triggerSource: 'old-source', updatedAt: 'old' },
    materialRefs: { byTask: { st_1_a: [{ materialId: 'm-old' }] } },
  };

  it('快照收齐 byStage / stageDesigns / _generation.stageDesign；回退还原并重算顶层 KC', () => {
    const snapshot = buildReplanContentSnapshot({
      pathId: 'lp_x',
      milestones: [fakeMilestone(1, fakeTasks(1, [['st_1_a', '旧任务A', 30]]))],
      template: ORIGINAL_TEMPLATE,
    });

    // 快照侧：阶段 1 的三类阶段级 sidecar 都在
    expect(snapshot.sidecars?.kcByStage).toEqual({ '1': STAGE1_KC });
    expect(snapshot.sidecars?.kcHadByStage).toBe(true);
    expect(snapshot.sidecars?.stageDesigns).toEqual({ 'stage-1': ORIGINAL_TEMPLATE.stageDesigns['stage-1'] });
    expect(snapshot.sidecars?.generationStageDesign).toBe('succeeded');

    // 模拟重排后的模板：阶段 1 的 byStage 被替换、顶层并集含新 KC、设计被替换、_generation 被改写
    const fresh = clone(ORIGINAL_TEMPLATE) as Record<string, unknown>;
    const freshKc = fresh.kcAnnotation as { byStage: Record<string, unknown>; conceptKcs: unknown[]; kcGraph: unknown; taskKcLinks: unknown[] };
    freshKc.byStage['1'] = {
      conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc1', name: '旧 KC1' }, { kcId: 'kc_new', name: '新 KC' }] }],
      kcGraph: { nodes: [{ kcId: 'kc1' }, { kcId: 'kc_new' }], edges: [{ from: 'kc1', to: 'kc_new', type: 'prerequisite' }] },
      taskKcLinks: [{ taskId: 'st_1_new', linkedKCs: ['kc_new'] }],
    };
    freshKc.conceptKcs = [
      { conceptId: 'c1', kcs: [{ kcId: 'kc1' }, { kcId: 'kc_new' }] },
      { conceptId: 'c2', kcs: [{ kcId: 'kc2' }] },
    ];
    freshKc.kcGraph = { nodes: [{ kcId: 'kc1' }, { kcId: 'kc_new' }, { kcId: 'kc2' }], edges: [{ from: 'kc1', to: 'kc_new', type: 'prerequisite' }] };
    freshKc.taskKcLinks = [
      { taskId: 'st_1_new', linkedKCs: ['kc_new'] },
      { taskId: 'st_2_a', linkedKCs: ['kc2'] },
    ];
    (fresh.stageDesigns as Record<string, unknown>)['stage-1'] = {
      normalizedOutput: { subtasks: [{ id: 'st_1_new' }] },
      redesignedAt: 'new',
    };
    fresh._generation = { ...(fresh._generation as Record<string, unknown>), stageDesign: 'processing', lastError: null, triggerSource: 'api', updatedAt: 'new' };
    fresh.materialRefs = { byTask: { st_1_new: [{ materialId: 'm-new' }] } };

    const restored = restoreSidecarsOnTemplate(fresh, snapshot, ['st_1_new']);
    const kc = restored.kcAnnotation as {
      byStage: Record<string, unknown>; conceptKcs: unknown[]; kcGraph: { nodes: Array<{ kcId: string }>; edges: unknown[] }; taskKcLinks: Array<{ taskId: string }>;
    };

    // 阶段 1 的 KC 快照回到重排前；阶段 2 不受影响
    expect(kc.byStage['1']).toEqual(STAGE1_KC);
    expect(kc.byStage['2']).toEqual(STAGE2_KC);
    // 顶层并集重算：只属于被回退设计的新 KC / 节点 / 边被清掉
    expect(kc.conceptKcs).toEqual(ORIGINAL_TEMPLATE.kcAnnotation.conceptKcs);
    expect(kc.kcGraph.nodes.map((node) => node.kcId)).toEqual(['kc1', 'kc2']);
    expect(kc.kcGraph.edges).toEqual([]);
    // 任务级 sidecar 同步还原
    expect((kc.taskKcLinks as Array<{ taskId: string }>).map((link) => link.taskId).sort()).toEqual(['st_1_a', 'st_2_a']);
    expect((restored.materialRefs as { byTask: Record<string, unknown> }).byTask.st_1_a).toEqual([{ materialId: 'm-old' }]);
    expect((restored.materialRefs as { byTask: Record<string, unknown> }).byTask.st_1_new).toBeUndefined();
    // 阶段设计还原；_generation.stageDesign 还原，其余诊断键保留重排写入值
    expect((restored.stageDesigns as Record<string, unknown>)['stage-1']).toEqual(ORIGINAL_TEMPLATE.stageDesigns['stage-1']);
    expect((restored.stageDesigns as Record<string, unknown>)['stage-2']).toEqual(ORIGINAL_TEMPLATE.stageDesigns['stage-2']);
    expect((restored._generation as Record<string, unknown>).stageDesign).toBe('succeeded');
    expect((restored._generation as Record<string, unknown>).lastError).toBeNull();
  });

  it('重排前没有的阶段设计 / 阶段 KC / _generation.stageDesign：回退删除对应键，不残留', () => {
    const original = {
      kcAnnotation: {
        version: 2,
        byStage: { '2': STAGE2_KC },
        conceptKcs: STAGE2_KC.conceptKcs,
        kcGraph: STAGE2_KC.kcGraph,
        taskKcLinks: STAGE2_KC.taskKcLinks,
      },
      stageDesigns: { 'stage-2': { normalizedOutput: { subtasks: [] } } },
    };
    const snapshot = buildReplanContentSnapshot({
      pathId: 'lp_x',
      milestones: [fakeMilestone(1, fakeTasks(1, [['st_1_a', '旧任务A', 30]]))],
      template: original,
    });
    expect(snapshot.sidecars?.kcByStage).toEqual({ '1': null });
    expect(snapshot.sidecars?.stageDesigns).toEqual({ 'stage-1': null });
    expect(snapshot.sidecars?.generationStageDesign).toBeNull();

    const fresh = clone(original) as Record<string, unknown>;
    const freshKc = fresh.kcAnnotation as { byStage: Record<string, unknown>; conceptKcs: unknown[]; kcGraph: unknown };
    freshKc.byStage['1'] = {
      conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc_new' }] }],
      kcGraph: { nodes: [{ kcId: 'kc_new' }], edges: [] },
      taskKcLinks: [],
    };
    freshKc.conceptKcs = [...(freshKc.conceptKcs as unknown[]), { conceptId: 'c1', kcs: [{ kcId: 'kc_new' }] }];
    freshKc.kcGraph = { nodes: [{ kcId: 'kc2' }, { kcId: 'kc_new' }], edges: [] };
    (fresh.stageDesigns as Record<string, unknown>)['stage-1'] = { normalizedOutput: { subtasks: [] } };
    fresh._generation = { stageDesign: 'succeeded', triggerSource: 'api' };

    const restored = restoreSidecarsOnTemplate(fresh, snapshot, []);
    const kc = restored.kcAnnotation as { byStage: Record<string, unknown>; conceptKcs: unknown[]; kcGraph: { nodes: Array<{ kcId: string }> } };

    expect(kc.byStage['1']).toBeUndefined();
    expect(kc.byStage['2']).toEqual(STAGE2_KC);
    expect(kc.conceptKcs).toEqual(STAGE2_KC.conceptKcs);
    expect(kc.kcGraph.nodes.map((node) => node.kcId)).toEqual(['kc2']);
    expect((restored.stageDesigns as Record<string, unknown>)['stage-1']).toBeUndefined();
    expect((restored.stageDesigns as Record<string, unknown>)['stage-2']).toBeDefined();
    expect((restored._generation as Record<string, unknown>).stageDesign).toBeUndefined();
    expect((restored._generation as Record<string, unknown>).triggerSource).toBe('api');
  });

  it('v1 标注（无 byStage）：重排合并出 legacy/version 后回退，恢复 v1 形状与顶层 KC', () => {
    const v1Annotation = {
      conceptKcs: [{ kcId: 'kc_old', name: '旧概念' }],
      kcGraph: { nodes: [{ kcId: 'kc_old', name: '旧概念' }], edges: [] },
      taskKcLinks: [{ taskId: 'st_1_a', taskTitle: '旧任务', linkedKCs: ['kc_old'] }],
    };
    const original = { kcAnnotation: v1Annotation, _generation: { stageDesign: 'failed' } };
    const snapshot = buildReplanContentSnapshot({
      pathId: 'lp_x',
      milestones: [fakeMilestone(1, fakeTasks(1, [['st_1_a', '旧任务A', 30]]))],
      template: original,
    });
    expect(snapshot.sidecars?.kcHadByStage).toBe(false);
    expect(snapshot.sidecars?.kcByStage).toEqual({ '1': null });

    // mergeKcStageAnnotation 的结果：v1 整包进 byStage.legacy，顶层并集含新 KC
    const fresh = clone(original) as Record<string, unknown>;
    fresh.kcAnnotation = {
      version: 2,
      byStage: {
        legacy: clone(v1Annotation),
        '1': {
          conceptKcs: [{ kcId: 'kc_new', name: '新概念' }],
          kcGraph: { nodes: [{ kcId: 'kc_new', name: '新概念' }], edges: [] },
          taskKcLinks: [{ taskId: 'st_1_new', linkedKCs: ['kc_new'] }],
        },
      },
      conceptKcs: [{ kcId: 'kc_old', name: '旧概念' }, { kcId: 'kc_new', name: '新概念' }],
      kcGraph: { nodes: [{ kcId: 'kc_old' }, { kcId: 'kc_new' }], edges: [] },
      taskKcLinks: [
        { taskId: 'st_1_a', taskTitle: '旧任务', linkedKCs: ['kc_old'] },
        { taskId: 'st_1_new', linkedKCs: ['kc_new'] },
      ],
    };
    fresh.stageDesigns = { 'stage-1': { normalizedOutput: { subtasks: [{ id: 'st_1_new' }] } } };
    fresh._generation = { stageDesign: 'succeeded', triggerSource: 'api' };

    const restored = restoreSidecarsOnTemplate(fresh, snapshot, ['st_1_new']);
    const kc = restored.kcAnnotation as { byStage?: unknown; version?: unknown; conceptKcs: unknown[]; kcGraph: { nodes: Array<{ kcId: string }> }; taskKcLinks: Array<{ taskId: string }> };

    // 回到 v1：没有 byStage / version，顶层 KC 只剩旧概念
    expect(kc.byStage).toBeUndefined();
    expect(kc.version).toBeUndefined();
    expect(kc.conceptKcs).toEqual(v1Annotation.conceptKcs);
    expect(kc.kcGraph.nodes.map((node) => node.kcId)).toEqual(['kc_old']);
    expect(kc.taskKcLinks.map((link) => link.taskId)).toEqual(['st_1_a']);
    expect(restored.stageDesigns).toBeUndefined();
    expect((restored._generation as Record<string, unknown>).stageDesign).toBe('failed');
  });
});
