/**
 * P1-3② / P0-2 回归：
 * - getPathGenerationRetry 渐进式复用 earliest-incomplete needsDesign 口径，不再对健康路径回 allowed:true；
 * - 自动/手动 append 自愈入队 options 带 previousStageOutcome（上一阶段学习者信号）。
 */
const mockPrisma = {
  learning_paths: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  path_generation_runs: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  milestones: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  users: { findUnique: jest.fn() },
  background_jobs: { create: jest.fn() },
  $transaction: jest.fn(),
};
const mockBuildPreviousStageOutcome = jest.fn();

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));
jest.mock('../learning-state.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../achievements/achievement.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../learner/LearnerSnapshotRefreshService', () => ({ learnerSnapshotRefreshService: {} }));
jest.mock('../../learner/DashboardGuidanceSnapshotService', () => ({
  dashboardGuidanceSnapshotService: { refreshInBackground: jest.fn() }
}));
jest.mock('../../learner/LearnerProjectionService', () => ({ learnerProjectionService: {} }));
jest.mock('../../learner/LearnerProgressService', () => ({ learnerProgressService: {} }));
jest.mock('../../jobs/background-task-tracker.service', () => ({ runBackgroundTask: jest.fn() }));
jest.mock('../../../skills', () => ({ executeSkill: jest.fn(), executeSkillWithResult: jest.fn() }));
jest.mock('../../../skills/path-task-design', () => ({ stageDesignerDefinition: {} }));
jest.mock('../../../skills/path-planning', () => ({ pathAgentDefinition: {} }));
jest.mock('../generation/progressive-design', () => {
  const actual = jest.requireActual('../generation/progressive-design');
  return {
    ...actual,
    buildPreviousStageOutcome: (...args: unknown[]) => mockBuildPreviousStageOutcome(...args),
  };
});

import learningService from '../learning.service';
import { buildPathGenerationLifecycleView } from '../queries/path-views.queries';

const ORIGINAL_PROGRESSIVE_FLAG = process.env.PROGRESSIVE_STAGE_DESIGN;
process.env.PROGRESSIVE_STAGE_DESIGN = '1';
afterAll(() => {
  if (ORIGINAL_PROGRESSIVE_FLAG === undefined) delete process.env.PROGRESSIVE_STAGE_DESIGN;
  else process.env.PROGRESSIVE_STAGE_DESIGN = ORIGINAL_PROGRESSIVE_FLAG;
});

const PATH = (overrides: Record<string, unknown> = {}) => ({
  id: 'lp-prog',
  userId: 'user-1',
  status: 'active',
  title: '渐进路径',
  name: '渐进路径',
  description: '渐进路径',
  subject: '数学',
  aiPromptTemplate: JSON.stringify({ _generation: { core: 'succeeded', stageDesign: 'succeeded', progressive: true } }),
  activeGenerationRunId: 'run-stage',
  updatedAt: new Date('2026-11-05T07:11:25.000Z'),
  ...overrides,
});

const STAGE_RUN = (overrides: Record<string, unknown> = {}) => ({
  id: 'run-stage',
  phase: 'stageDesign',
  status: 'succeeded',
  retryAllowed: false,
  ...overrides,
});

describe('P1-3②：getPathGenerationRetry 渐进式复用 needsDesign', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.learning_paths.findUnique.mockResolvedValue(PATH());
    mockPrisma.path_generation_runs.findFirst.mockResolvedValue(STAGE_RUN());
    mockPrisma.users.findUnique.mockResolvedValue(null);
  });

  it('健康渐进路径（stage1 有任务、stage2 未来空阶段）不再回 allowed:true', async () => {
    mockPrisma.milestones.findMany.mockResolvedValue([
      { id: 'ms-stage-1', stageNumber: 1, status: 'active', subtasks: [{ status: 'in_progress' }] },
      { id: 'ms-stage-2', stageNumber: 2, status: 'locked', subtasks: [] },
    ]);

    await expect(learningService.getPathGenerationRetry('lp-prog', 'user-1')).resolves.toMatchObject({
      allowed: false,
      retryType: null,
      reason: 'completed',
    });
  });

  it('最早未完成阶段 0 任务且无活动 run → allowed:true（与 retryPathEnrichment 的 needsDesign 同口径）', async () => {
    mockPrisma.learning_paths.findUnique.mockResolvedValue(PATH({ activeGenerationRunId: null }));
    mockPrisma.path_generation_runs.findFirst.mockResolvedValue(null);
    mockPrisma.milestones.findMany.mockResolvedValue([
      { id: 'ms-stage-1', stageNumber: 1, status: 'completed', subtasks: [{ status: 'completed' }] },
      { id: 'ms-stage-2', stageNumber: 2, status: 'active', subtasks: [] },
    ]);

    await expect(learningService.getPathGenerationRetry('lp-prog', 'user-1')).resolves.toMatchObject({
      allowed: true,
      retryType: 'stageDesign',
      reason: 'incomplete',
    });
  });

  it('milestone 状态与任务完成不一致：stage1 status 仍 active 但任务全 completed → 视为完成，目标落到空 stage2', async () => {
    mockPrisma.milestones.findMany.mockResolvedValue([
      { id: 'ms-stage-1', stageNumber: 1, status: 'active', subtasks: [{ status: 'completed' }, { status: 'completed' }] },
      { id: 'ms-stage-2', stageNumber: 2, status: 'active', subtasks: [] },
    ]);

    // 旧实现只按 status != completed 选目标，会停在 stage1 并判 needsDesign=false（allowed:false）
    await expect(learningService.getPathGenerationRetry('lp-prog', 'user-1')).resolves.toMatchObject({
      allowed: true,
      retryType: 'stageDesign',
      reason: 'incomplete',
    });
  });

  it('旧 eager 路径 + 全局开关 ON + 空阶段 + stageDesign failed → lifecycle 与重试门禁同一结论（allowed:true）', async () => {
    const legacyEagerTemplate = JSON.stringify({
      _generation: { core: 'succeeded', stageDesign: 'failed' },
      stageDesigns: { 'stage-1': {} }, // 旧 eager 已有阶段设计产物，不得因全局开关 ON 被误判渐进
    });
    const updatedAt = new Date('2026-11-05T07:11:25.000Z');
    mockPrisma.learning_paths.findUnique.mockResolvedValue(PATH({
      aiPromptTemplate: legacyEagerTemplate,
      activeGenerationRunId: 'run-failed',
      updatedAt,
    }));
    mockPrisma.path_generation_runs.findFirst.mockResolvedValue(STAGE_RUN({ status: 'failed', retryAllowed: true }));
    mockPrisma.milestones.findMany.mockResolvedValue([{ id: 'ms-stage-2' }]); // listEmptyMilestoneIds（eager 分支）

    const gate = await learningService.getPathGenerationRetry('lp-prog', 'user-1');
    const view = buildPathGenerationLifecycleView({
      status: 'active',
      aiGenerated: true,
      aiPromptTemplate: legacyEagerTemplate,
      activeGenerationRunId: 'run-failed',
      totalMilestones: 2,
      updatedAt,
      activeGenerationRun: { id: 'run-failed', phase: 'stageDesign', status: 'failed', retryAllowed: true },
      milestones: [
        { stageNumber: 1, status: 'active', subtasks: [{ id: 't1', status: 'in_progress' }] },
        { stageNumber: 2, status: 'locked', subtasks: [] },
      ],
    });

    expect(gate.allowed).toBe(true);
    expect(gate.retryType).toBe('stageDesign');
    expect(view.retryAllowed).toBe(true);
    expect(view.retryType).toBe('stage_design');
    expect(gate.allowed).toBe(view.retryAllowed);
  });
});

interface LearningServiceTestInternals {
  createAndClaimGenerationRun: (...args: unknown[]) => Promise<unknown>;
  updatePathGenerationStatus: (...args: unknown[]) => Promise<void>;
}

describe('P0-2：append 自愈入队带 previousStageOutcome', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.learning_paths.findUnique.mockResolvedValue(PATH());
    mockPrisma.path_generation_runs.findFirst.mockResolvedValue(STAGE_RUN());
    mockPrisma.milestones.findUnique.mockResolvedValue({ stageNumber: 2 });
    // 同一 mock 服务两种查询：progressiveDesignTarget 读全部未完成里程碑；
    // listEmptyMilestoneIds 只返回「无子任务」的空阶段（真实 Prisma 由 where.subtasks 过滤）。
    mockPrisma.milestones.findMany.mockImplementation(async (args?: { where?: { subtasks?: unknown } }) => (
      args?.where?.subtasks
        ? [{ id: 'ms-stage-2' }]
        : [
            { id: 'ms-stage-1', stageNumber: 1, status: 'completed', subtasks: [{ status: 'completed' }] },
            { id: 'ms-stage-2', stageNumber: 2, status: 'active', subtasks: [] },
          ]
    ));
    mockPrisma.users.findUnique.mockResolvedValue(null);
    mockPrisma.background_jobs.create.mockResolvedValue({ id: 'job-append' });
    mockBuildPreviousStageOutcome.mockResolvedValue({ fragileConcepts: ['一次函数'], source: 'classroom' });
    jest.spyOn(learningService as unknown as LearningServiceTestInternals, 'createAndClaimGenerationRun')
      .mockResolvedValue({ id: 'run-append' });
    jest.spyOn(learningService as unknown as LearningServiceTestInternals, 'updatePathGenerationStatus')
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('渐进 append：按目标阶段 stageNumber-1 构造上一阶段信号并写入 job options', async () => {
    const result = await learningService.retryPathEnrichment('lp-prog', 'user-1');
    expect(result).toMatchObject({ accepted: true, retryType: 'stageDesign', mode: 'append' });
    expect(mockBuildPreviousStageOutcome).toHaveBeenCalledWith('lp-prog', 'user-1', 1);

    const createArgs = mockPrisma.background_jobs.create.mock.calls[0][0];
    const payload = JSON.parse(createArgs.data.payloadJson);
    expect(payload.options).toMatchObject({
      appendOnly: true,
      progressive: true,
      restrictMilestoneIds: ['ms-stage-2'],
      previousStageOutcome: { fragileConcepts: ['一次函数'], source: 'classroom' },
    });
  });
});
