/**
 * D2-02 回归（service 层）：rollbackPathReplan 回退时不仅恢复任务与任务级 sidecar，
 * 还要还原 kcAnnotation.byStage / stageDesigns['stage-N'] / _generation.stageDesign，
 * 按剩余 byStage 重算顶层 conceptKcs / kcGraph，并在事务后重物化概念图。
 */
const mockTx = {
  learning_paths: { findUnique: jest.fn(), update: jest.fn(async () => ({})) },
  subtasks: {
    deleteMany: jest.fn(async () => ({ count: 1 })),
    findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id })),
    update: jest.fn(async () => ({})),
    create: jest.fn(async () => ({})),
  },
  milestones: { update: jest.fn(async () => ({})) },
};
const mockPrisma = { learning_paths: { findUnique: jest.fn() } };
const mockMaterializeReplanConceptGraph = jest.fn(async (..._args: unknown[]) => undefined);
const mockAssertPathMutationSafe = jest.fn(async (..._args: unknown[]) => undefined);
const mockRefreshInBackground = jest.fn();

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
  executeSkill: jest.fn(),
  executeSkillWithResult: jest.fn(),
}));
jest.mock('../../../../skills/path-task-design', () => ({ __esModule: true, stageDesignerDefinition: {} }));
jest.mock('../../../../skills/path-kc-mapping', () => ({ __esModule: true, kcMapperDefinition: {} }));
jest.mock('../../../learner/LearnerSnapshotRefreshService', () => ({
  __esModule: true,
  learnerSnapshotRefreshService: { refresh: jest.fn(async () => ({})) },
}));
jest.mock('../../../learner/DashboardGuidanceSnapshotService', () => ({
  __esModule: true,
  dashboardGuidanceSnapshotService: { refreshInBackground: (...args: unknown[]) => mockRefreshInBackground(...args) },
}));
jest.mock('../../../learner/LearnerProjectionService', () => ({
  __esModule: true,
  learnerProjectionService: { toReplanProjection: jest.fn(() => ({})) },
}));
jest.mock('../../../learner/concept-registry.service', () => ({
  __esModule: true,
  conceptRegistryService: { resolveMany: jest.fn(async () => new Map()) },
}));
jest.mock('../../../learner/concept-graph.service', () => ({
  __esModule: true,
  conceptGraphService: { materializePathGraph: jest.fn(async () => ({})), RELATION_PREREQUISITE: 'prerequisite', RELATION_PART_OF: 'part_of' },
}));
jest.mock('../../../learning/generation/run-lifecycle', () => ({
  __esModule: true,
  createAndClaimGenerationRun: jest.fn(),
  startGenerationHeartbeat: jest.fn(() => () => {}),
  updatePathGenerationStatus: jest.fn(),
  failGenerationRun: jest.fn(),
  assertGenerationRunFence: jest.fn(),
  restorePathStatusAfterRunSettled: jest.fn(),
  restorePathAfterMutationConflict: jest.fn(),
  heartbeatGenerationRun: jest.fn(),
}));
jest.mock('../../../../events/contracts', () => ({
  __esModule: true,
  createDomainEvent: jest.fn((input: unknown) => input),
}));
jest.mock('../../../../events/outbox.repository', () => ({
  __esModule: true,
  enqueueDomainEvent: jest.fn(async () => {}),
}));
jest.mock('../../../jobs/background-job.service', () => ({ __esModule: true, enqueueBackgroundJob: jest.fn() }));
jest.mock('../../../jobs/background-job.context', () => ({
  __esModule: true,
  captureBackgroundJobContext: jest.fn(() => ({})),
  runWithBackgroundJobContext: jest.fn(),
}));
jest.mock('../../../jobs/background-job.worker', () => ({
  __esModule: true,
  registerBackgroundJobHandler: jest.fn(),
}));
jest.mock('../../../jobs/background-job.constants', () => ({
  __esModule: true,
  LEARNING_PATH_DOWNSTREAM_REPLAN_JOB_TYPE: 'downstream-replan',
}));
jest.mock('../path-replan.redesign', () => ({
  __esModule: true,
  PathReplanNoTargetStageError: class PathReplanNoTargetStageError extends Error {},
  resolveStageReplanTarget: jest.fn(),
  redesignMilestoneTasks: jest.fn(),
}));
jest.mock('../path-replan.kc-sync', () => ({
  __esModule: true,
  materializeReplanConceptGraph: (...args: unknown[]) => mockMaterializeReplanConceptGraph(...args),
}));
jest.mock('../../path-mutation-safety', () => {
  const actual = jest.requireActual('../../path-mutation-safety');
  return {
    ...actual,
    assertPathMutationSafe: (...args: unknown[]) => mockAssertPathMutationSafe(...args),
  };
});

import { rollbackPathReplan } from '../path-replan.service';
import { buildReplanContentSnapshot, appendReplanSnapshot } from '../path-replan-snapshot';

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
  _generation: { stageDesign: 'succeeded', lastError: 'old-error', triggerSource: 'old-source' },
  materialRefs: { byTask: { st_1_a: [{ materialId: 'm-old' }] } },
};

function fakeTasks(defs: Array<[string, string, number]>) {
  return defs.map(([id, title, minutes], i) => ({
    id, title, description: `${title}-desc`, taskType: 'practice', estimatedMinutes: minutes,
    acceptanceCriteria: 'ok', order: i, status: 'todo', completedAt: null, rating: null, feedback: null,
    cognitiveLoad: 'medium', cognitiveLevel: 'understand', coreConcept: 'c1', linkedConceptId: 'concept-1',
    linkedConceptName: 'c1', conceptId: null, knowledgeType: 'concept', displayLabel: null,
    transferable: false, learningObjectives: null, annotationConfidence: null,
  }));
}
function fakeMilestone(stageNumber: number, subtasks: Array<Record<string, unknown>>) {
  return {
    id: `ms-${stageNumber}`, stageNumber, title: `M${stageNumber} 原标题`, description: '原描述',
    goal: '原目标', estimatedHours: 5, status: 'unlocked', order: stageNumber - 1,
    coreConceptId: 'concept-1', coreConceptName: '原概念', conceptId: null, subtasks,
  };
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function buildFixture() {
  // 1) 重排前快照（含阶段 1 的 byStage / stageDesigns / _generation.stageDesign）
  const snapshot = buildReplanContentSnapshot({
    pathId: 'lp1',
    milestones: [fakeMilestone(1, fakeTasks([['st_1_a', '旧任务A', 30]]))],
    template: ORIGINAL_TEMPLATE,
  });
  // 2) 重排后的当前模板：阶段 1 被替换、顶层 KC 并集含新 KC、设计被替换、_generation 被改写
  const current = clone(ORIGINAL_TEMPLATE) as Record<string, unknown>;
  const currentKc = current.kcAnnotation as { byStage: Record<string, unknown>; conceptKcs: unknown[]; kcGraph: unknown; taskKcLinks: unknown[] };
  currentKc.byStage['1'] = {
    conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc1', name: '旧 KC1' }, { kcId: 'kc_new', name: '新 KC' }] }],
    kcGraph: { nodes: [{ kcId: 'kc1' }, { kcId: 'kc_new' }], edges: [{ from: 'kc1', to: 'kc_new', type: 'prerequisite' }] },
    taskKcLinks: [{ taskId: 'st_1_new', linkedKCs: ['kc_new'] }],
  };
  currentKc.conceptKcs = [
    { conceptId: 'c1', kcs: [{ kcId: 'kc1' }, { kcId: 'kc_new' }] },
    { conceptId: 'c2', kcs: [{ kcId: 'kc2' }] },
  ];
  currentKc.kcGraph = { nodes: [{ kcId: 'kc1' }, { kcId: 'kc_new' }, { kcId: 'kc2' }], edges: [{ from: 'kc1', to: 'kc_new', type: 'prerequisite' }] };
  currentKc.taskKcLinks = [
    { taskId: 'st_1_new', linkedKCs: ['kc_new'] },
    { taskId: 'st_2_a', linkedKCs: ['kc2'] },
  ];
  (current.stageDesigns as Record<string, unknown>)['stage-1'] = { normalizedOutput: { subtasks: [{ id: 'st_1_new' }] }, redesignedAt: 'new' };
  current._generation = { ...(current._generation as Record<string, unknown>), stageDesign: 'succeeded', lastError: null, triggerSource: 'api' };
  current.materialRefs = { byTask: { st_1_new: [{ materialId: 'm-new' }] } };
  const templateWithSnapshot = appendReplanSnapshot(current, snapshot);

  const path = {
    id: 'lp1',
    userId: 'u1',
    estimatedHours: 10,
    aiPromptTemplate: JSON.stringify(templateWithSnapshot),
    milestones: [
      { ...fakeMilestone(1, fakeTasks([['st_1_a', '旧任务A（被改写）', 90], ['st_1_new', '重排新增', 20]])), status: 'active' },
      fakeMilestone(2, fakeTasks([['st_2_a', '阶段2任务', 45]])),
    ],
  };
  return { snapshot, current, path };
}

beforeEach(() => {
  jest.clearAllMocks();
  const { snapshot, current, path } = buildFixture();
  mockPrisma.learning_paths.findUnique.mockResolvedValue(path);
  mockTx.learning_paths.findUnique.mockResolvedValue({
    aiPromptTemplate: JSON.stringify(appendReplanSnapshot(current, snapshot)),
  });
  mockTx.learning_paths.update.mockResolvedValue({});
  mockTx.subtasks.deleteMany.mockResolvedValue({ count: 1 });
  mockTx.subtasks.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }));
  mockAssertPathMutationSafe.mockResolvedValue(undefined);
});

function writtenTemplate(): Record<string, unknown> {
  const calls = mockTx.learning_paths.update.mock.calls as unknown as Array<[{ data: { aiPromptTemplate: string } }]>;
  return JSON.parse(calls[calls.length - 1]![0].data.aiPromptTemplate);
}

describe('D2-02 rollbackPathReplan：阶段级 sidecar 对称回退', () => {
  it('还原 byStage / stageDesigns / _generation.stageDesign，按剩余 byStage 重算顶层 KC，并重物化概念图', async () => {
    const result = await rollbackPathReplan({ pathId: 'lp1', userId: 'u1' });

    expect(result.status).toBe('rolled-back');
    expect(result.deletedTaskCount).toBe(1);

    const template = writtenTemplate();
    const kc = template.kcAnnotation as {
      byStage: Record<string, unknown>;
      conceptKcs: unknown[];
      kcGraph: { nodes: Array<{ kcId: string }>; edges: unknown[] };
      taskKcLinks: Array<{ taskId: string }>;
    };

    // 阶段 1 的 KC 快照回到重排前；阶段 2 保持不动
    expect(kc.byStage['1']).toEqual(STAGE1_KC);
    expect(kc.byStage['2']).toEqual(STAGE2_KC);
    // 顶层并集重算：只属于被回退设计的新 KC / 节点 / 边被清掉
    expect(kc.conceptKcs).toEqual(ORIGINAL_TEMPLATE.kcAnnotation.conceptKcs);
    expect(kc.kcGraph.nodes.map((node) => node.kcId)).toEqual(['kc1', 'kc2']);
    expect(kc.kcGraph.edges).toEqual([]);
    // 任务级 sidecar / KC 链接同步还原
    expect(kc.taskKcLinks.map((link) => link.taskId).sort()).toEqual(['st_1_a', 'st_2_a']);
    expect((template.materialRefs as { byTask: Record<string, unknown> }).byTask.st_1_a).toEqual([{ materialId: 'm-old' }]);
    expect((template.materialRefs as { byTask: Record<string, unknown> }).byTask.st_1_new).toBeUndefined();
    // 阶段设计还原
    expect((template.stageDesigns as Record<string, unknown>)['stage-1']).toEqual(ORIGINAL_TEMPLATE.stageDesigns['stage-1']);
    expect((template.stageDesigns as Record<string, unknown>)['stage-2']).toEqual(ORIGINAL_TEMPLATE.stageDesigns['stage-2']);
    // _generation.stageDesign 还原为回退前值
    expect((template._generation as Record<string, unknown>).stageDesign).toBe('succeeded');
    // 快照已出栈
    expect(template.replanSnapshots).toEqual([]);

    // 事务后重物化概念图，入参是回退后的 kcAnnotation（不含被回退设计的 KC）
    expect(mockMaterializeReplanConceptGraph).toHaveBeenCalledTimes(1);
    const [sync, materializeInput] = mockMaterializeReplanConceptGraph.mock.calls[0] as unknown as [
      { kcAnnotationForGraph: { conceptKcs: unknown[] } }, { userId: string; pathId: string; stageNumber: number }
    ];
    expect(sync.kcAnnotationForGraph.conceptKcs).toEqual(ORIGINAL_TEMPLATE.kcAnnotation.conceptKcs);
    expect(materializeInput).toMatchObject({ userId: 'u1', pathId: 'lp1', stageNumber: 1 });
    expect(mockRefreshInBackground).toHaveBeenCalledWith('u1', 'path-replanned');
  });
});
