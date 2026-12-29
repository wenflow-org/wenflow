/**
 * D2-03 回归：stageDesign 落盘以「事务内重读的最新模板」为基底，只覆盖本轮拥有的键。
 *
 * 病灶：persistStageEnrichmentTx 用 LLM 调用前的 parsedTemplate 整包写回；与回退/replan 并发时，
 * 回退删除的 replanSnapshots、恢复的 stageDesigns、清掉的旧 byTask sidecar 都会被旧快照整包覆盖。
 * 修复后：事务内重读最新 aiPromptTemplate 为基底，只覆盖 stageDesigns[本轮阶段] / kcAnnotation /
 * byTask 增量 / _generation；回退写入的其它键保持不变。
 */
const mockTx = {
  learning_paths: { findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
  subtasks: { deleteMany: jest.fn(), create: jest.fn() },
  milestones: { update: jest.fn() },
  path_generation_runs: { update: jest.fn() },
};

jest.mock('../../../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../utils/with-transaction', () => ({
  __esModule: true,
  withTransaction: (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx),
}));
jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../path-generation-status', () => ({
  __esModule: true,
  assertGenerationRunFence: jest.fn(async () => undefined),
}));
jest.mock('../../path-mutation-safety', () => ({
  __esModule: true,
  assertPathMutationSafe: jest.fn(async () => undefined),
}));
jest.mock('../stage-enrichment', () => ({
  __esModule: true,
  buildStageMutationScope: jest.fn(() => ({})),
}));
jest.mock('../path-structure-integration', () => ({
  __esModule: true,
  auditGeneratedPath: jest.fn(() => ({ issues: [], stats: {} })),
}));
jest.mock('../run-lifecycle', () => ({
  __esModule: true,
  restorePathStatusAfterRunSettled: jest.fn(async () => undefined),
}));
jest.mock('../../../../events/outbox.repository', () => ({
  __esModule: true,
  enqueueDomainEvent: jest.fn(async () => undefined),
}));
jest.mock('../../../../events/contracts', () => ({
  __esModule: true,
  createDomainEvent: jest.fn((input: unknown) => input),
}));

import {
  buildConceptMap,
  parsePathCognitiveDesign,
  parsePathPromptTemplate,
} from '../../learning.helpers';
import { persistStageEnrichmentTx } from '../stage-enrichment.persist';

const PARSED_TEMPLATE = {
  pathVersion: 'stale-parsed',
  staleByOldSnapshot: true,
  replanSnapshots: [{ snapshot: 'stale-should-not-resurrect' }],
  stageDesigns: { 'stage-1': { from: 'parsed-old' }, 'stage-2': { from: 'parsed-old' } },
  kcAnnotation: {
    conceptKcs: [{ kcId: 'kc_stale', name: '旧 KC' }],
    taskKcLinks: [{ taskId: 'staleTask', linkedKCs: ['kc_stale'] }],
    kcGraph: { nodes: [{ kcId: 'kc_stale' }], edges: [] },
  },
  materialRefs: { byTask: { staleTask: [{ materialId: 'm-stale' }] } },
  misconceptionHints: { byTask: { staleTask: [{ conceptKey: 'c1', label: '旧迷思' }] } },
  taskMaterials: { byTask: { staleTask: '旧材料' } },
  kcCriteria: { byTask: { staleTask: [{ id: 'c1.c1', text: '旧判据' }] } },
  taskAdjustability: { byTask: { staleTask: 'core' } },
  budgetConservation: { before: 10, after: 8 },
  _generation: { pathReview: { status: 'pending' }, stageDesign: 'processing', replanMarker: 'stale' },
};

const LATEST_TEMPLATE = {
  pathVersion: 'latest-after-rollback',
  unrelatedLatestKey: 'keep-me',
  replanSnapshots: [],
  stageDesigns: {
    'stage-1': { from: 'latest-restored' },
    'stage-2': { from: 'latest-restored' },
    'stage-3': { from: 'latest-restored' },
  },
  kcAnnotation: null,
  materialRefs: { byTask: { keptTask: [{ materialId: 'm-keep' }] } },
  misconceptionHints: { byTask: { keptTask: [{ conceptKey: 'c1', label: '保留迷思' }] } },
  taskMaterials: { byTask: { keptTask: '保留材料' } },
  kcCriteria: { byTask: { keptTask: [{ id: 'c1.c2', text: '保留判据' }] } },
  taskAdjustability: { byTask: { keptTask: 'flexible' } },
  budgetConservation: { before: 10, after: 7 },
  _generation: { pathReview: { status: 'passed', score: 0.98 }, stageDesign: 'processing' },
};

function makeCtx(overrides: Record<string, unknown> = {}) {
  const parsedTemplate = parsePathPromptTemplate(JSON.stringify(PARSED_TEMPLATE));
  const pathCognitiveDesign = parsePathCognitiveDesign(JSON.stringify(PARSED_TEMPLATE));
  const subtasks = [{
    title: '新任务一',
    description: '理解新阶段内容',
    type: 'execute',
    estimatedMinutes: 30,
    acceptanceHint: '能复述要点',
    linkedConcept: 'c1',
    knowledgeType: 'concept',
    cognitiveLevel: 'understand',
    adjustability: 'flexible',
    materialRefs: [{ materialId: 'm-new' }],
    anticipatedMisconceptions: [{ conceptKey: 'c1', label: '新迷思', why: '新阶段易混' }],
    kcCriteria: [{ id: 'c1.c3', text: '新判据' }],
  }];
  return {
    pathId: 'lp1',
    runId: 'run-1',
    data: { userId: 'u1', description: '掌握阶段二', sourceConversationId: 'conv-1' },
    options: {},
    progressive: true,
    appendOnly: false,
    appendMilestoneIds: ['m2'],
    restrictMilestoneIds: null,
    learningPath: {
      id: 'lp1',
      description: '旧描述',
      estimatedHours: 10,
      milestones: [{
        id: 'm2',
        stageNumber: 2,
        title: '阶段二',
        goal: '掌握阶段二',
        coreConceptId: 'c1',
        estimatedHours: 2,
      }],
    },
    allMilestones: [{ estimatedHours: 2 }],
    parsedTemplate,
    normalizedInput: { timeDimensions: {} },
    pathCognitiveDesign,
    pathSchoolAnchor: null,
    stageDesignRawOutputs: { 'stage-2': { stageNumber: 2, subtasks } },
    stageMaterialAudit: [],
    zeroRefSupplementGate: { used: false },
    stageDesignOutputs: [{ milestoneId: 'm2', stageNumber: 2, subtasks }],
    triggerSource: 'goal-conversation',
    ctxState: { designedTaskCount: 0, anchorGoalNotes: 0, kcAnnotation: null },
    preservedKcAnnotation: parsedTemplate.kcAnnotation,
    subtaskIdByTaskKey: new Map<string, string>(),
    kcMappingDegraded: false,
    kcMappingError: null,
    materialRefsByTask: {},
    misconceptionHintsByTask: {},
    adjustabilityByTask: {},
    materialPayloadByTask: {},
    kcCriteriaByTask: {},
    canonicalConceptIdsByName: new Map<string, string>(),
    taskConceptMap: buildConceptMap(pathCognitiveDesign),
    analysis: { estimatedTotalHours: 10 },
    ...overrides,
  };
}

// 测试里直接断言多层动态 JSON 形状，沿用 any 读取嵌套字段（仅测试文件）。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let writtenTemplate: Record<string, any>;

beforeEach(() => {
  jest.clearAllMocks();
  writtenTemplate = {};
  mockTx.learning_paths.findUnique.mockResolvedValue({ aiPromptTemplate: JSON.stringify(LATEST_TEMPLATE) });
  mockTx.learning_paths.updateMany.mockResolvedValue({ count: 1 });
  mockTx.learning_paths.update.mockImplementation(async ({ data }: { data: { aiPromptTemplate: string } }) => {
    writtenTemplate = JSON.parse(data.aiPromptTemplate);
    return {};
  });
  mockTx.subtasks.deleteMany.mockResolvedValue({});
  mockTx.subtasks.create.mockResolvedValue({});
  mockTx.milestones.update.mockResolvedValue({});
  mockTx.path_generation_runs.update.mockResolvedValue({});
});

describe('D2-03 stageDesign 落盘事务内重读最新模板为基底', () => {
  it('保留回退/并发写入的最新模板键，只覆盖本轮 stageDesigns[本阶段]、byTask 增量与 _generation', async () => {
    await persistStageEnrichmentTx(makeCtx());

    const createdId = (mockTx.subtasks.create.mock.calls[0] as unknown as [{ data: { id: string } }])[0].data.id;

    // 基底是最新模板：回退后的 pathVersion / replanSnapshots / 其它阶段 stageDesigns 不得被旧快照覆盖
    expect(writtenTemplate.pathVersion).toBe('latest-after-rollback');
    expect(writtenTemplate.unrelatedLatestKey).toBe('keep-me');
    expect(writtenTemplate.replanSnapshots).toEqual([]);
    expect(writtenTemplate.staleByOldSnapshot).toBeUndefined();
    expect(writtenTemplate.stageDesigns['stage-1']).toEqual({ from: 'latest-restored' });
    expect(writtenTemplate.stageDesigns['stage-3']).toEqual({ from: 'latest-restored' });
    // 本轮拥有的阶段被新设计覆盖
    expect(writtenTemplate.stageDesigns['stage-2']).toEqual({ stageNumber: 2, subtasks: expect.any(Array) });

    // 最新模板已回退掉 kcAnnotation；本轮映射失败/空输出时不得把 parsedTemplate 的旧标注复活
    expect(writtenTemplate.kcAnnotation).toBeNull();

    // byTask 增量：保留最新模板的 keptTask，写入本轮新任务；旧快照的 staleTask 不得复活
    expect(writtenTemplate.materialRefs.byTask.keptTask).toEqual([{ materialId: 'm-keep' }]);
    expect(writtenTemplate.materialRefs.byTask[createdId]).toEqual([{ materialId: 'm-new' }]);
    expect(writtenTemplate.materialRefs.byTask.staleTask).toBeUndefined();
    expect(writtenTemplate.misconceptionHints.byTask.keptTask).toBeDefined();
    expect(writtenTemplate.misconceptionHints.byTask[createdId]).toBeDefined();
    expect(writtenTemplate.misconceptionHints.byTask.staleTask).toBeUndefined();
    expect(writtenTemplate.taskMaterials.byTask.keptTask).toBe('保留材料');
    expect(writtenTemplate.kcCriteria.byTask.keptTask).toBeDefined();
    expect(writtenTemplate.kcCriteria.byTask[createdId]).toBeDefined();
    expect(writtenTemplate.kcCriteria.byTask.staleTask).toBeUndefined();
    expect(writtenTemplate.taskAdjustability.byTask.keptTask).toBe('flexible');
    expect(writtenTemplate.taskAdjustability.byTask[createdId]).toBe('flexible');
    expect(writtenTemplate.taskAdjustability.byTask.staleTask).toBeUndefined();

    // _generation 以最新为基底：保留评审回写，不复活旧快照里的 replanMarker
    expect(writtenTemplate._generation.pathReview).toEqual({ status: 'passed', score: 0.98 });
    expect(writtenTemplate._generation.replanMarker).toBeUndefined();
    expect(writtenTemplate._generation.stageDesign).toBe('succeeded');
  });

  it('最新模板仍有 kcAnnotation 且本轮映射落空时，保留最新标注而不是旧 preservedKcAnnotation', async () => {
    const latestWithKc = {
      ...LATEST_TEMPLATE,
      kcAnnotation: {
        version: 2,
        byStage: {
          '1': { conceptKcs: [{ kcId: 'kc_latest', name: '最新 KC' }] },
          '2': { conceptKcs: [{ kcId: 'kc_latest', name: '最新 KC' }] },
        },
        conceptKcs: [{ kcId: 'kc_latest', name: '最新 KC' }],
        taskKcLinks: [],
        kcGraph: { nodes: [{ kcId: 'kc_latest' }], edges: [] },
      },
    };
    mockTx.learning_paths.findUnique.mockResolvedValue({ aiPromptTemplate: JSON.stringify(latestWithKc) });

    await persistStageEnrichmentTx(makeCtx());

    expect(writtenTemplate.kcAnnotation).toEqual(latestWithKc.kcAnnotation);
    expect(writtenTemplate.kcAnnotation.conceptKcs.some((kc: { kcId: string }) => kc.kcId === 'kc_stale')).toBe(false);
  });
});
