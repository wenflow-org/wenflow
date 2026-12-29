/**
 * #168 回归：重排（replan）重建任务时必须与生成链同口径补齐任务级数据：
 *   ① subtasks.conceptId（canonical 概念身份，图谱/掌握度 join 的键）；
 *   ② aiPromptTemplate.materialRefs.byTask / misconceptionHints.byTask（按新 subtaskId，
 *      并清掉被删任务的旧键）；
 *   ③ aiPromptTemplate.kcAnnotation（taskKcLinks 绑新 subtaskId、conceptKcs/kcGraph 同包）
 *      + 概念图重物化。
 *
 * 病灶：重建只写 linkedConceptId/Name，teaching 侧 `resolveTaskKcsFromPath` 对新任务恒为空，
 * 资料引用/迷思预判丢失，模板里堆积无主 sidecar 键（旧 subtaskId）。
 */
const mockTx = {
  learning_paths: { findUnique: jest.fn(), update: jest.fn(async () => ({})) },
  subtasks: { deleteMany: jest.fn(async () => ({})), create: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
  milestones: { update: jest.fn(async () => ({})), findMany: jest.fn(async () => []), findUnique: jest.fn() },
  path_generation_runs: { update: jest.fn(async () => ({})) },
};
const mockPrisma = { learning_paths: { findUnique: jest.fn() } };
const mockExecuteSkill = jest.fn();
const mockExecuteSkillWithResult = jest.fn();
const mockResolveMany = jest.fn();
const mockMaterializePathGraph = jest.fn(async (..._args: unknown[]) => ({}));
const mockListLearnerAcceptedCandidatesForReplan = jest.fn();

jest.mock('../../../../config/database', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));
jest.mock('../../../../utils/with-transaction', () => ({
  __esModule: true,
  withTransaction: (cb: (tx: unknown) => Promise<unknown>) => cb(mockTx),
}));
jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../skills', () => ({
  __esModule: true,
  executeSkill: (...args: unknown[]) => mockExecuteSkill(...args),
  executeSkillWithResult: (...args: unknown[]) => mockExecuteSkillWithResult(...args),
}));
jest.mock('../../../../skills/path-task-design', () => ({
  __esModule: true, stageDesignerDefinition: { name: 'path-task-design' },
}));
jest.mock('../../../../skills/path-kc-mapping', () => ({
  __esModule: true, kcMapperDefinition: { name: 'path-kc-mapping' },
}));
jest.mock('../../../learner/LearnerSnapshotRefreshService', () => ({
  __esModule: true,
  learnerSnapshotRefreshService: { refresh: jest.fn(async () => ({})) },
  listLearnerAcceptedCandidatesForReplan: (...args: unknown[]) => mockListLearnerAcceptedCandidatesForReplan(...args),
}));
jest.mock('../../../learner/LearnerProjectionService', () => ({
  __esModule: true,
  learnerProjectionService: {
    toReplanProjection: jest.fn(() => ({
      path: { currentPosition: { milestoneTitle: '阶段一' } },
      mastery: { stableConcepts: [], fragileConcepts: [], strugglingConcepts: [] },
      risk: { prerequisiteGaps: [] },
    })),
  },
}));
jest.mock('../../../learner/concept-registry.service', () => ({
  __esModule: true,
  conceptRegistryService: { resolveMany: (...args: unknown[]) => mockResolveMany(...args) },
}));
jest.mock('../../../learner/concept-graph.service', () => ({
  __esModule: true,
  conceptGraphService: {
    materializePathGraph: (...args: unknown[]) => mockMaterializePathGraph(...args),
    RELATION_PREREQUISITE: 'prerequisite',
    RELATION_PART_OF: 'part_of',
  },
}));
jest.mock('../../../learning/generation/run-lifecycle', () => ({
  __esModule: true,
  createAndClaimGenerationRun: jest.fn(async () => ({ id: 'run-1' })),
  startGenerationHeartbeat: jest.fn(() => () => {}),
  updatePathGenerationStatus: jest.fn(async () => {}),
  failGenerationRun: jest.fn(async () => {}),
  assertGenerationRunFence: jest.fn(async () => {}),
  restorePathStatusAfterRunSettled: jest.fn(async () => {}),
  restorePathAfterMutationConflict: jest.fn(async () => {}),
  heartbeatGenerationRun: jest.fn(async () => {}),
}));
jest.mock('../../../../events/outbox.repository', () => ({
  __esModule: true,
  enqueueDomainEvent: jest.fn(async () => {}),
}));
jest.mock('../../path-mutation-safety', () => {
  const actual = jest.requireActual('../../path-mutation-safety');
  return {
    ...actual,
    claimPathReplanSnapshot: jest.fn(async () => {}),
    assertPathMutationSafe: jest.fn(async () => {}),
  };
});
jest.mock('../../path-generation-status', () => {
  const actual = jest.requireActual('../../path-generation-status');
  return { ...actual, assertGenerationRunFence: jest.fn(async () => {}) };
});

import { requestPathReplan } from '../path-replan.service';
import { normalizeConceptKey } from '../../../../core/concept-key';
import { resolveTaskKcsFromPath } from '../../../ai-teaching/teaching-context-knowledge';

const OLD_TEMPLATE = {
  cognitiveDesign: {
    cognitiveDomain: 'bio',
    coreConcepts: [{ id: 'c1', name: '光合作用', role: 'hub' }],
  },
  // 被删任务的旧 sidecar：重排后必须清掉，否则模板里堆积无主键
  materialRefs: { byTask: { old_task: [{ materialId: 'm-old' }] } },
  misconceptionHints: { byTask: { old_task: [{ conceptKey: 'c1', label: '旧迷思' }] } },
  taskAdjustability: { byTask: { old_task: 'core' } },
  kcAnnotation: {
    conceptKcs: [{ kcId: 'kc_old', name: '旧概念' }],
    taskKcLinks: [{ taskId: 'old_task', taskTitle: '旧任务', linkedKCs: ['kc_old'] }],
    kcGraph: { nodes: [{ kcId: 'kc_old', name: '旧概念', taxonomy: 'conceptual' }], edges: [] },
  },
  // 其他阶段的 sidecar：不得被本阶段重排抹掉
  stageDesigns: { 'stage-2': { normalizedOutput: { subtasks: [] } } },
};

function makePath() {
  return {
    id: 'lp1',
    userId: 'u1',
    activeGenerationRunId: null,
    estimatedHours: 10,
    aiPromptTemplate: JSON.stringify(OLD_TEMPLATE),
    milestones: [
      {
        id: 'm1',
        stageNumber: 1,
        title: '阶段一',
        status: 'active',
        coreConceptId: 'c1',
        coreConceptName: '光合作用',
        description: null,
        goal: null,
        estimatedHours: 4,
        subtasks: [{ id: 'old_task', title: '旧任务', status: 'todo', estimatedMinutes: 60, order: 0 }],
      },
    ],
  };
}

interface WrittenTemplate {
  materialRefs: { byTask: Record<string, unknown> };
  misconceptionHints: { byTask: Record<string, unknown> };
  taskAdjustability: { byTask: Record<string, unknown> };
  stageDesigns: Record<string, unknown>;
  kcAnnotation: {
    conceptKcs: Array<{ kcId: string; name?: string; [key: string]: unknown }>;
    taskKcLinks: Array<{
      taskId?: string;
      taskKey?: string;
      taskTitle?: string;
      linkedKCs: string[];
      [key: string]: unknown;
    }>;
    kcGraph?: Record<string, unknown>;
  };
  [key: string]: unknown;
}

interface WrittenSubtaskData {
  id: string;
  title?: string;
  conceptId?: string;
  [key: string]: unknown;
}

function writtenTemplate(): WrittenTemplate {
  const calls = mockTx.learning_paths.update.mock.calls as unknown as Array<[{ data: { aiPromptTemplate: string } }]>;
  return JSON.parse(calls[calls.length - 1]![0].data.aiPromptTemplate);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.learning_paths.findUnique.mockResolvedValue(makePath());
  mockTx.learning_paths.findUnique.mockResolvedValue({ aiPromptTemplate: JSON.stringify(OLD_TEMPLATE) });
  mockTx.subtasks.create.mockResolvedValue({});
  mockTx.subtasks.findMany.mockResolvedValue([]);
  mockTx.milestones.findMany.mockResolvedValue([]);
  mockTx.milestones.findUnique.mockResolvedValue(makePath().milestones[0]);
  mockResolveMany.mockResolvedValue(new Map([[normalizeConceptKey('光合作用'), 'kc_photo']]));
  mockMaterializePathGraph.mockResolvedValue({});
  mockListLearnerAcceptedCandidatesForReplan.mockResolvedValue([]);
  mockExecuteSkill.mockResolvedValue({
    subtasks: [
      {
        title: '新任务一',
        description: '用光合作用解释实验现象',
        type: 'execute',
        estimatedMinutes: 40,
        acceptanceHint: '能写出光合作用方程',
        linkedConcept: 'c1',
        knowledgeType: 'concept',
        cognitiveLevel: 'understand',
        adjustability: 'core',
        materialRefs: [{ materialId: 'm-1', sectionRef: '1.1' }],
        anticipatedMisconceptions: [{ conceptKey: 'c1', label: '把呼吸作用当光合作用', why: '混淆原料' }],
      },
    ],
  });
  mockExecuteSkillWithResult.mockResolvedValue({
    success: true,
    output: {
      conceptKcs: [{ kcId: 'kc_photo', name: '光合作用' }],
      taskKcLinks: [{ taskKey: 'replan-1-1', taskTitle: '新任务一', linkedKCs: ['kc_photo'] }],
      kcGraph: { nodes: [{ kcId: 'kc_photo' }], edges: [{ from: 'kc_photo', to: 'kc_photo', type: 'part_of' }] },
    },
  });
});

describe('#168 replan 重建任务同步 conceptId / sidecar / KC 标注', () => {
  it('新任务写入 conceptId、资料与迷思 sidecar、绑定 subtaskId 的 kcAnnotation，并清掉被删任务旧键', async () => {
    await requestPathReplan({
      pathId: 'lp1',
      userId: 'u1',
      mode: 'overwrite',
      requireConfirmation: false,
      reason: '学不进去',
      triggerSource: 'api',
    } as never);

    // ① canonical conceptId（事务外预解析后写入）
    const createCalls = mockTx.subtasks.create.mock.calls as unknown as Array<[{ data: WrittenSubtaskData }]>;
    expect(createCalls).toHaveLength(1);
    const created = createCalls[0]![0].data;
    expect(created.title).toBe('新任务一');
    expect(created.conceptId).toBe('kc_photo');
    const newId = created.id;

    const template = writtenTemplate();

    // ①b 调整后快照：replan 事务写入 append-only replanAfterSnapshots（独立于回退快照）
    expect(Array.isArray(template.replanAfterSnapshots)).toBe(true);
    expect(template.replanAfterSnapshots).toHaveLength(1);
    expect(template.replanAfterSnapshots[0].stageNumber).toBe(1);
    // D2-02：回退快照在事务内基于同一份模板构建，阶段级 sidecar 一并收齐（旧模板无 byStage/_generation）
    const rollbackSnapshot = template.replanSnapshots[0] as {
      sidecars?: {
        kcByStage?: Record<string, unknown>;
        kcHadByStage?: boolean;
        stageDesigns?: Record<string, unknown>;
        generationStageDesign?: string | null;
      };
    };
    expect(rollbackSnapshot.sidecars?.kcByStage).toEqual({ '1': null });
    expect(rollbackSnapshot.sidecars?.kcHadByStage).toBe(false);
    expect(rollbackSnapshot.sidecars?.stageDesigns).toEqual({ 'stage-1': null });
    expect(rollbackSnapshot.sidecars?.generationStageDesign).toBeNull();

    // ② 任务级 sidecar：按新 subtaskId 落库，旧键清掉，其他键保留
    expect(template.materialRefs.byTask[newId]).toEqual([{ materialId: 'm-1', sectionRef: '1.1' }]);
    expect(template.materialRefs.byTask.old_task).toBeUndefined();
    expect(template.misconceptionHints.byTask[newId]).toEqual([
      { conceptKey: 'c1', label: '把呼吸作用当光合作用', why: '混淆原料' },
    ]);
    expect(template.misconceptionHints.byTask.old_task).toBeUndefined();
    expect(template.taskAdjustability.byTask.old_task).toBeUndefined();
    expect(template.taskAdjustability.byTask[newId]).toBe('core');
    expect(template.stageDesigns['stage-2']).toBeDefined();

    // ③ KC 标注：taskKcLinks 绑真实 subtasks.id，旧任务死链清掉，conceptKcs/kcGraph 同包
    expect(template.kcAnnotation.taskKcLinks).toEqual([
      { taskKey: 'replan-1-1', taskTitle: '新任务一', linkedKCs: ['kc_photo'], taskId: newId },
    ]);
    expect(template.kcAnnotation.conceptKcs.some((kc) => kc.kcId === 'kc_photo')).toBe(true);
    expect(template.kcAnnotation.taskKcLinks.some((link) => link.taskId === 'old_task')).toBe(false);

    // ③b 跨阶段复用：前序阶段既有 KC 随 path-kc-mapping 输入下发（2026-12-11）
    expect(mockExecuteSkillWithResult.mock.calls[0][1].existingKcs).toEqual([
      { kcId: 'kc_old', name: '旧概念', taxonomy: 'conceptual' },
    ]);

    // 消费侧：教学链按新任务读 KC 不再为空
    const kcs = resolveTaskKcsFromPath({ id: newId, title: '新任务一' }, { aiPromptTemplate: JSON.stringify(template) });
    expect(kcs.map((kc) => kc.kcId)).toEqual(['kc_photo']);

    // 概念图重物化
    expect(mockMaterializePathGraph).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u1',
      pathId: 'lp1',
      kcAnnotation: expect.objectContaining({ taskKcLinks: expect.any(Array) }),
    }));
  });

  it('path-kc-mapping 失败时不阻断重排，但仍写 sidecar 与 conceptId', async () => {
    mockExecuteSkillWithResult.mockRejectedValue(new Error('path-kc-mapping down'));

    await requestPathReplan({
      pathId: 'lp1',
      userId: 'u1',
      mode: 'overwrite',
      requireConfirmation: false,
      reason: '调整',
    } as never);

    const createCalls = mockTx.subtasks.create.mock.calls as unknown as Array<[{ data: WrittenSubtaskData }]>;
    const created = createCalls[0]![0].data;
    const template = writtenTemplate();
    expect(created.conceptId).toBe('kc_photo');
    expect(template.materialRefs.byTask[created.id]).toBeDefined();
    // 无 KC 输出 → 保留原标注（不回滚成 null），但被删任务的死链仍要清掉
    expect(template.kcAnnotation.conceptKcs.some((kc) => kc.kcId === 'kc_old')).toBe(true);
    expect(template.kcAnnotation.taskKcLinks.some((link) => link.taskId === 'old_task')).toBe(false);
    expect(mockMaterializePathGraph).not.toHaveBeenCalled();
  });


  it('A10 学习者已采纳候选：进入 stage designer acceptedEmergentCandidates + kcMapper candidateKcs，落库保留 sourceCandidateId（多 case 之一）', async () => {
    mockListLearnerAcceptedCandidatesForReplan.mockResolvedValue([{
      candidateId: 'cand-1', label: '候选知识', claim: '候选主张', kind: 'new_knowledge_point', quote: '这是学习者原话里的候选主张',
      messageId: 9, sessionId: 's1', taskId: 'old_task', actor: 'learner', source: 'learner_summary',
      verifiedBy: 'u1', verifiedAt: new Date().toISOString(), reviewNote: 'learner-accepted', reviewId: 'rvw_1', echoSourceCandidateId: 'cand-1',
    }]);
    mockExecuteSkill.mockResolvedValue({
      subtasks: [{ title: '新任务一', type: 'execute', estimatedMinutes: 40, acceptanceHint: '能说出候选主张', linkedConcept: 'c1', knowledgeType: 'concept', cognitiveLevel: 'understand', adjustability: 'core' }],
    });
    mockExecuteSkillWithResult.mockResolvedValue({
      success: true,
      output: {
        conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc_cand', name: '候选知识', shortLabel: '候选', taxonomy: 'conceptual', sourceCandidateId: 'cand-1', prerequisiteKCs: [] }] }],
        taskKcLinks: [{ taskKey: 'replan-1-1', taskTitle: '新任务一', linkedKCs: ['kc_cand'] }],
        kcGraph: { nodes: [{ kcId: 'kc_cand', name: '候选知识', taxonomy: 'conceptual' }], edges: [] },
      },
    });
    await requestPathReplan({ pathId: 'lp1', userId: 'u1', mode: 'overwrite', requireConfirmation: false, reason: '把补充发现纳入' } as never);
    const stageInput = mockExecuteSkill.mock.calls[0][1] as { repairHints?: { acceptedEmergentCandidates?: unknown } };
    expect(stageInput.repairHints?.acceptedEmergentCandidates).toEqual([
      { candidateId: 'cand-1', label: '候选知识', claim: '候选主张', quote: '这是学习者原话里的候选主张' },
    ]);
    const kcInput = mockExecuteSkillWithResult.mock.calls[0][1] as { candidateKcs?: unknown };
    expect(kcInput.candidateKcs).toEqual([expect.objectContaining({ candidateId: 'cand-1', echoSourceCandidateId: 'cand-1' })]);
    const template = writtenTemplate();
    const candKcs = template.kcAnnotation.conceptKcs.flatMap((group) => {
      const nested = (group as { kcs?: unknown }).kcs;
      return Array.isArray(nested) ? (nested as Array<Record<string, unknown>>) : [group as Record<string, unknown>];
    });
    const candKc = candKcs.find((kc) => kc.kcId === 'kc_cand');
    expect(candKc).toMatchObject({ kcId: 'kc_cand', sourceCandidateId: 'cand-1' });
    expect(mockListLearnerAcceptedCandidatesForReplan).toHaveBeenCalledWith('u1', 'lp1');
  });
});

/**
 * D2-05 回归：重排删除任务后，顶层 conceptKcs / kcGraph 并集必须按剩余 byStage 裁剪，
 * 不能继续累积只属于被删任务的 KC 节点与边（否则下一阶段 existingKcs 会复用废弃 KC、
 * 概念图物化出孤儿节点/边）。
 */
describe('D2-05 replan 按剩余 byStage 裁剪顶层 conceptKcs / kcGraph', () => {
  const V2_TEMPLATE = {
    ...OLD_TEMPLATE,
    kcAnnotation: {
      version: 2,
      byStage: {
        '1': {
          conceptKcs: [{ kcId: 'kc_old', name: '旧概念' }],
          taskKcLinks: [{ taskId: 'old_task', taskTitle: '旧任务', linkedKCs: ['kc_old'] }],
          kcGraph: {
            nodes: [{ kcId: 'kc_old', name: '旧概念' }],
            edges: [{ from: 'kc_old', to: 'kc_old', type: 'prerequisite' }],
          },
        },
        '2': {
          conceptKcs: [{ kcId: 'kc_keep', name: '保留概念' }],
          taskKcLinks: [],
          kcGraph: {
            nodes: [{ kcId: 'kc_keep', name: '保留概念' }],
            edges: [{ from: 'kc_keep', to: 'kc_old', type: 'prerequisite' }],
          },
        },
      },
      conceptKcs: [
        { kcId: 'kc_old', name: '旧概念' },
        { kcId: 'kc_keep', name: '保留概念' },
      ],
      taskKcLinks: [
        { taskId: 'old_task', taskTitle: '旧任务', linkedKCs: ['kc_old'] },
      ],
      kcGraph: {
        nodes: [
          { kcId: 'kc_old', name: '旧概念' },
          { kcId: 'kc_keep', name: '保留概念' },
        ],
        edges: [
          { from: 'kc_old', to: 'kc_old', type: 'prerequisite' },
          { from: 'kc_keep', to: 'kc_old', type: 'prerequisite' },
          { from: 'kc_keep', to: 'kc_keep', type: 'part_of' },
        ],
      },
    },
  };

  it('被删任务独占的 KC 定义/节点/边从顶层并集移除，保留其他阶段 KC 并重物化裁剪后的图', async () => {
    const path = makePath();
    path.aiPromptTemplate = JSON.stringify(V2_TEMPLATE);
    mockPrisma.learning_paths.findUnique.mockResolvedValue(path);
    mockTx.learning_paths.findUnique.mockResolvedValue({ aiPromptTemplate: JSON.stringify(V2_TEMPLATE) });

    await requestPathReplan({
      pathId: 'lp1',
      userId: 'u1',
      mode: 'overwrite',
      requireConfirmation: false,
      reason: '学不进去',
      triggerSource: 'api',
    } as never);

    const template = writtenTemplate();
    const kcAnnotation = template.kcAnnotation as unknown as {
      conceptKcs: Array<{ kcId?: string; kcs?: Array<{ kcId?: string }> }>;
      kcGraph?: {
        nodes: Array<{ kcId?: string }>;
        edges: Array<{ from?: string; to?: string }>;
      };
    };
    const topKcIds = kcAnnotation.conceptKcs.flatMap((item) =>
      Array.isArray(item.kcs) ? item.kcs.map((kc) => kc.kcId) : [item.kcId]
    );
    // 被删任务唯一的 kc_old 被裁剪；本阶段新 KC 与其他阶段保留的 KC 都在
    expect(topKcIds).not.toContain('kc_old');
    expect(topKcIds).toContain('kc_keep');
    expect(topKcIds).toContain('kc_photo');

    const nodeIds = (kcAnnotation.kcGraph?.nodes || []).map((node) => node.kcId);
    expect(nodeIds).not.toContain('kc_old');
    expect(nodeIds).toContain('kc_keep');
    expect(nodeIds).toContain('kc_photo');

    const edges = kcAnnotation.kcGraph?.edges || [];
    expect(edges.some((edge) => edge.from === 'kc_old' || edge.to === 'kc_old')).toBe(false);
    expect(edges.some((edge) => edge.from === 'kc_keep' && edge.to === 'kc_keep')).toBe(true);

    // 重物化交给概念图的是裁剪后的标注，不应再把 kc_old 写进 concept_edges
    const materializeInput = mockMaterializePathGraph.mock.calls[0]?.[0] as {
      kcAnnotation: { conceptKcs: Array<{ kcId?: string; kcs?: Array<{ kcId?: string }> }>; kcGraph?: { nodes?: Array<{ kcId?: string }> } };
    };
    const materializedKcIds = materializeInput.kcAnnotation.conceptKcs.flatMap((item) =>
      Array.isArray(item.kcs) ? item.kcs.map((kc) => kc.kcId) : [item.kcId]
    );
    expect(materializedKcIds).not.toContain('kc_old');
    expect(materializedKcIds).toContain('kc_keep');
    expect((materializeInput.kcAnnotation.kcGraph?.nodes || []).map((node) => node.kcId)).not.toContain('kc_old');
  });
});
