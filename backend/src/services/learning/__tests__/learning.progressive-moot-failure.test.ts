/* eslint-disable @typescript-eslint/no-explicit-any -- H-01 回归：mock Prisma/state 桩需要松散类型 */
/**
 * H-01 回归（2026-12-18 全站验收遗留）：
 * 渐进式 4 阶段路径 lp_1797511331780_d6209a5 的真实状态：
 *   - 模板 _generation { core:'succeeded', stageDesign:'failed', lastError:'GENERATION_LEASE_EXPIRED',
 *     progressive:true, stageDesignRetryCount:0 }
 *   - active run pgr_... phase=stageDesign status=failed attempt=2 progress=50/4 E_GENERATION_LEASE_EXPIRED
 *   - stage1 active（3 任务：completed/in_progress/todo）、stage2 locked（3 任务）、stage3/4 locked（0 任务）
 * 修复前：POST /retry-stage-design → 400「阶段任务已经准备完成，无需重试」；详情红条常驻。
 *
 * 语义：渐进式「最早未完成阶段已有任务」→ 无待设计缺口 → 上一轮 stageDesign 失败只是历史失败：
 *  - lifecycle 按 ready 收口（不再显示「课程准备失败」）；
 *  - 两个重试入口同口径：getPathGenerationRetry 允许 -> retryPathEnrichment 做「对账」
 *    （stageDesign→succeeded / 清 lastError / 释放 failed run 指针），不新建 run、不设计未来阶段；
 *  - 真缺口（最早未完成阶段 0 任务）仍必须失败可重试，且只追加最早那个空阶段；
 *  - 在途 / eager 路径行为不变（防修过头）。
 */
const mockPrisma: any = {
  learning_paths: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  path_generation_runs: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn(), findUnique: jest.fn(), count: jest.fn(), create: jest.fn() },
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
import {
  isMootProgressiveStageDesignFailure,
  isProgressivePathTemplate,
} from '../path-generation-status';
import { reconcileMootProgressiveStageDesignFailure } from '../generation/run-lifecycle';
import { parsePathGenerationStatus, parsePathPromptTemplate } from '../learning.helpers';

const ORIGINAL_PROGRESSIVE_FLAG = process.env.PROGRESSIVE_STAGE_DESIGN;
process.env.PROGRESSIVE_STAGE_DESIGN = '1';
afterAll(() => {
  if (ORIGINAL_PROGRESSIVE_FLAG === undefined) delete process.env.PROGRESSIVE_STAGE_DESIGN;
  else process.env.PROGRESSIVE_STAGE_DESIGN = ORIGINAL_PROGRESSIVE_FLAG;
});

interface FakeState {
  path: Record<string, any>;
  run: Record<string, any> | null;
  milestones: Array<Record<string, any>>;
}

function makeH01State(): FakeState {
  const template = {
    stageDesigns: { 'stage-1': {}, 'stage-2': {} },
    _generation: {
      core: 'succeeded',
      coreStep: 'completed',
      stageDesign: 'failed',
      lastError: 'GENERATION_LEASE_EXPIRED',
      progressive: true,
      stageDesignRetryCount: 0,
      stageDesignAppendCount: 0,
      updatedAt: '2026-12-18T05:05:01.789Z',
    },
  };
  return {
    path: {
      id: 'lp-h01',
      userId: 'user-1',
      status: 'active',
      title: 'H-01 渐进路径',
      name: 'H-01 渐进路径',
      description: 'H-01 渐进路径',
      subject: 'AI',
      aiGenerated: true,
      totalMilestones: 4,
      aiPromptTemplate: JSON.stringify(template),
      activeGenerationRunId: 'run-h01',
      updatedAt: new Date('2026-12-18T05:05:01.789Z'),
    },
    run: {
      id: 'run-h01',
      phase: 'stageDesign',
      status: 'failed',
      retryAllowed: true,
      retryType: 'stageDesign',
      attempt: 2,
      progress: 50,
      completedItems: 2,
      totalItems: 4,
      errorCode: 'GENERATION_LEASE_EXPIRED',
      errorMessage: 'GENERATION_LEASE_EXPIRED',
      leaseExpiresAt: new Date('2026-12-18T05:05:01.773Z'),
    },
    milestones: [
      { id: 'ms-1', stageNumber: 1, status: 'active', subtasks: [
        { id: 't1', status: 'completed' }, { id: 't2', status: 'in_progress' }, { id: 't3', status: 'todo' },
      ] },
      { id: 'ms-2', stageNumber: 2, status: 'locked', subtasks: [
        { id: 't4', status: 'todo' }, { id: 't5', status: 'todo' }, { id: 't6', status: 'todo' },
      ] },
      { id: 'ms-3', stageNumber: 3, status: 'locked', subtasks: [] },
      { id: 'ms-4', stageNumber: 4, status: 'locked', subtasks: [] },
    ],
  };
}

let state: FakeState;

function wireMockPrisma(): void {
  mockPrisma.learning_paths.findUnique.mockImplementation(async (args: any) => (
    args?.where?.id === state.path.id ? { ...state.path } : null
  ));
  mockPrisma.learning_paths.updateMany.mockImplementation(async (args: any) => {
    if (args?.where?.id !== state.path.id) return { count: 0 };
    if ('activeGenerationRunId' in (args.where || {})
      && args.where.activeGenerationRunId !== state.path.activeGenerationRunId) {
      return { count: 0 };
    }
    Object.assign(state.path, args.data);
    return { count: 1 };
  });
  mockPrisma.path_generation_runs.findFirst.mockImplementation(async (args: any) => {
    if (!state.run) return null;
    const where = args?.where || {};
    if (where.id !== undefined && where.id !== state.run.id) return null;
    if (where.learningPathId !== undefined && where.learningPathId !== state.path.id) return null;
    return { ...state.run };
  });
  mockPrisma.milestones.findMany.mockImplementation(async (args: any) => {
    let list = state.milestones.filter((m) => (
      args?.where?.status?.not ? m.status !== args.where.status.not : true
    ));
    if (args?.where?.subtasks?.none) list = list.filter((m) => m.subtasks.length === 0);
    return list
      .slice()
      .sort((a, b) => a.stageNumber - b.stageNumber)
      .map((m) => ({ ...m, subtasks: m.subtasks.map((s: any) => ({ ...s })) }));
  });
  mockPrisma.milestones.findUnique.mockImplementation(async (args: any) => {
    const found = state.milestones.find((m) => m.id === args?.where?.id);
    return found ? { stageNumber: found.stageNumber } : null;
  });
  mockPrisma.milestones.findFirst.mockImplementation(async (args: any) => {
    const ids: string[] = args?.where?.id?.in || [];
    const found = state.milestones
      .filter((m) => ids.includes(m.id))
      .sort((a, b) => a.stageNumber - b.stageNumber)[0];
    return found ? { id: found.id, stageNumber: found.stageNumber } : null;
  });
  mockPrisma.$transaction.mockImplementation(async (arg: any) => (
    typeof arg === 'function' ? arg(mockPrisma) : Promise.all(arg)
  ));
  mockPrisma.users.findUnique.mockResolvedValue(null);
  mockPrisma.background_jobs.create.mockResolvedValue({ id: 'job-1' });
}

function lifecycleFromState(now = Date.now()) {
  return buildPathGenerationLifecycleView({
    status: state.path.status,
    aiGenerated: state.path.aiGenerated,
    aiPromptTemplate: state.path.aiPromptTemplate,
    activeGenerationRunId: state.path.activeGenerationRunId,
    totalMilestones: state.path.totalMilestones,
    updatedAt: state.path.updatedAt,
    // 真实查询的 activeGenerationRun 关系由指针决定：对账释放指针后即为 null。
    activeGenerationRun: (state.path.activeGenerationRunId ? state.run : null) as any,
    milestones: state.milestones.map((m) => ({
      stageNumber: m.stageNumber,
      status: m.status,
      subtasks: m.subtasks.map((s: any) => ({ id: s.id, status: s.status })),
    })),
  }, now);
}

interface LearningServiceTestInternals {
  createAndClaimGenerationRun: (...args: unknown[]) => Promise<unknown>;
  updatePathGenerationStatus: (...args: unknown[]) => Promise<void>;
}

beforeEach(() => {
  jest.clearAllMocks();
  state = makeH01State();
  wireMockPrisma();
  mockBuildPreviousStageOutcome.mockResolvedValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('H-01 精确复现：stage1 active 有任务 + stage2 有任务 + stage3/4 空 + stageDesign failed', () => {
  it('getPathGenerationRetry 不再判死：allowed:true / stageDesign / stale（可对账）', async () => {
    await expect(learningService.getPathGenerationRetry('lp-h01', 'user-1')).resolves.toMatchObject({
      allowed: true,
      retryType: 'stageDesign',
      reason: 'stale',
      expectedActiveGenerationRunId: 'run-h01',
    });
  });

  it('lifecycle 不再报阶段设计失败：ready / 无 errorMessage / 可学 / 不再弹红条', () => {
    const view = lifecycleFromState();
    expect(view).toMatchObject({
      lifecycle: 'ready',
      phase: 'ready',
      status: 'ready',
      errorMessage: null,
      canStartLearning: true,
      retryAllowed: true,
      retryType: 'stage_design',
      completedStages: 2,
      totalStages: 4,
    });
    expect(view.design.active).toBe(false);
    // 只读判定：尚未对账前，失败 run 仍在库里（等用户重试对账或下次真实缺口时再处理）。
    expect(state.run?.status).toBe('failed');
    expect(parsePathGenerationStatus(state.path.aiPromptTemplate)?.stageDesign).toBe('failed');
  });

  it('retryPathEnrichment 接受并只做对账：accepted / reconciled；不建新 run、不入队、不设计未来阶段', async () => {
    const internals = learningService as unknown as LearningServiceTestInternals;
    const createRunSpy = jest.spyOn(internals, 'createAndClaimGenerationRun');
    const updateStatusSpy = jest.spyOn(internals, 'updatePathGenerationStatus');

    await expect(learningService.retryPathEnrichment('lp-h01', 'user-1')).resolves.toMatchObject({
      accepted: true,
      retryType: 'stageDesign',
      mode: 'reconciled',
      runId: 'run-h01',
      retryCount: 0,
    });

    // 没有新建 run、没有后台设计任务（渐进式：没有缺口就不设计未来阶段）、没有消耗 replace/append 预算。
    expect(createRunSpy).not.toHaveBeenCalled();
    expect(updateStatusSpy).not.toHaveBeenCalled();
    expect(mockPrisma.background_jobs.create).not.toHaveBeenCalled();
    expect(mockPrisma.learning_paths.updateMany).toHaveBeenCalledTimes(1);

    // 路径状态：释放失败 run 指针；模板 stageDesign→succeeded、lastError 清空；progressive 保留；预算计数不变。
    expect(state.path.activeGenerationRunId).toBeNull();
    const generation = parsePathGenerationStatus(state.path.aiPromptTemplate) as any;
    expect(generation).toMatchObject({
      core: 'succeeded',
      stageDesign: 'succeeded',
      lastError: null,
      stageDesignRetryCount: 0,
      stageDesignAppendCount: 0,
    });
    expect(isProgressivePathTemplate(state.path.aiPromptTemplate)).toBe(true);
    // 失败 run 行保留作审计，不改写成 succeeded。
    expect(state.run?.status).toBe('failed');
  });

  it('对账后收敛：lifecycle ready / 重试门禁关闭 / 再次重试不再 400 循环（回到「已完成，无需重试」）', async () => {
    await learningService.retryPathEnrichment('lp-h01', 'user-1');

    const reconciledView = lifecycleFromState();
    expect(reconciledView).toMatchObject({
      lifecycle: 'ready',
      phase: 'ready',
      status: 'ready',
      errorMessage: null,
      canStartLearning: true,
      retryAllowed: false,
      retryType: null,
    });

    await expect(learningService.getPathGenerationRetry('lp-h01', 'user-1')).resolves.toMatchObject({
      allowed: false,
      retryType: null,
      reason: 'not-failed',
    });

    // 第二次重试在真正就绪后仍按原语义拒绝（不是永久 400，而是一次对账即收敛）。
    await expect(learningService.retryPathEnrichment('lp-h01', 'user-1'))
      .rejects.toThrow('阶段任务已经准备完成，无需重试');
  });
});

describe('H-01 防修过头：真实缺口 / 在途 / eager 路径不得被「对账」吞掉', () => {
  it('真缺口（stage1 完成、stage2 为空）仍是 stage_design_failed 且可重试', async () => {
    state.milestones[0] = {
      id: 'ms-1', stageNumber: 1, status: 'completed',
      subtasks: [{ id: 't1', status: 'completed' }, { id: 't2', status: 'completed' }],
    };
    state.milestones[1] = { id: 'ms-2', stageNumber: 2, status: 'active', subtasks: [] };

    const view = lifecycleFromState();
    expect(view).toMatchObject({
      lifecycle: 'stage_design_failed',
      phase: 'stage_design',
      status: 'failed',
      retryAllowed: true,
      retryType: 'stage_design',
      canStartLearning: true,
    });
    expect(view.errorMessage).toBeTruthy();

    await expect(learningService.getPathGenerationRetry('lp-h01', 'user-1')).resolves.toMatchObject({
      allowed: true,
      retryType: 'stageDesign',
      reason: 'failed',
    });
  });

  it('真缺口重试仍走 append：只补最早空阶段 stage2（不设计 stage3/4），不做「对账」', async () => {
    state.milestones[0] = {
      id: 'ms-1', stageNumber: 1, status: 'completed',
      subtasks: [{ id: 't1', status: 'completed' }, { id: 't2', status: 'completed' }],
    };
    state.milestones[1] = { id: 'ms-2', stageNumber: 2, status: 'active', subtasks: [] };

    const internals = learningService as unknown as LearningServiceTestInternals;
    jest.spyOn(internals, 'createAndClaimGenerationRun').mockResolvedValue({ id: 'run-append' });
    jest.spyOn(internals, 'updatePathGenerationStatus').mockResolvedValue(undefined);

    const result = await learningService.retryPathEnrichment('lp-h01', 'user-1');
    expect(result).toMatchObject({
      accepted: true,
      retryType: 'stageDesign',
      mode: 'append',
      emptyMilestoneCount: 1,
      runId: 'run-append',
    });

    const job = mockPrisma.background_jobs.create.mock.calls[0][0];
    const payload = JSON.parse(job.data.payloadJson);
    expect(payload.options).toMatchObject({
      appendOnly: true,
      progressive: true,
      restrictMilestoneIds: ['ms-2'],
    });
    expect(mockBuildPreviousStageOutcome).toHaveBeenCalledWith('lp-h01', 'user-1', 1);
    // 没有走「对账」写：activeGenerationRunId 仍指失败 run（等 append run 认领时接管）。
    expect(state.path.activeGenerationRunId).toBe('run-h01');
    expect(parsePathGenerationStatus(state.path.aiPromptTemplate)?.stageDesign).toBe('failed');
  });

  it('设计在途（run processing 未过期）：不判 ready、不报可重试、不对账', async () => {
    const fresh = new Date();
    state.path.aiPromptTemplate = JSON.stringify({
      ...parsePathPromptTemplate(state.path.aiPromptTemplate),
      _generation: {
        ...(parsePathPromptTemplate(state.path.aiPromptTemplate)._generation as Record<string, unknown>),
        stageDesign: 'processing',
        updatedAt: fresh.toISOString(),
      },
    });
    state.run = {
      ...(state.run as Record<string, unknown>),
      status: 'processing',
      retryAllowed: false,
      leaseExpiresAt: new Date(fresh.getTime() + 60 * 60 * 1000),
    };
    mockPrisma.path_generation_runs.findFirst.mockImplementation(async () => ({ ...state.run }));

    const view = lifecycleFromState(fresh.getTime());
    expect(view).toMatchObject({
      lifecycle: 'stage_design_processing',
      phase: 'stage_design',
      status: 'processing',
      retryAllowed: false,
      retryType: null,
    });
    await expect(learningService.getPathGenerationRetry('lp-h01', 'user-1')).resolves.toMatchObject({
      allowed: false,
      retryType: null,
      reason: 'not-failed',
    });

    await expect(learningService.retryPathEnrichment('lp-h01', 'user-1'))
      .rejects.toThrow('阶段任务已经准备完成，无需重试');
    expect(mockPrisma.learning_paths.updateMany).not.toHaveBeenCalled();
    expect(state.path.activeGenerationRunId).toBe('run-h01');
  });

  it('租约过期的 processing run（无缺口）同样可对账收敛；有缺口时仍归 append 通道', async () => {
    const old = new Date(Date.now() - 30 * 60 * 1000);
    state.path.aiPromptTemplate = JSON.stringify({
      ...parsePathPromptTemplate(state.path.aiPromptTemplate),
      _generation: {
        ...(parsePathPromptTemplate(state.path.aiPromptTemplate)._generation as Record<string, unknown>),
        stageDesign: 'processing',
        updatedAt: old.toISOString(),
      },
    });
    state.run = {
      ...(state.run as Record<string, unknown>),
      status: 'processing',
      retryAllowed: false,
      leaseExpiresAt: old,
    };

    const view = lifecycleFromState();
    expect(view).toMatchObject({ lifecycle: 'ready', phase: 'ready', status: 'ready', errorMessage: null });
    await expect(learningService.getPathGenerationRetry('lp-h01', 'user-1')).resolves.toMatchObject({
      allowed: true,
      retryType: 'stageDesign',
      reason: 'stale',
    });
    await expect(learningService.retryPathEnrichment('lp-h01', 'user-1')).resolves.toMatchObject({
      accepted: true,
      mode: 'reconciled',
    });
    expect(state.path.activeGenerationRunId).toBeNull();
    expect(parsePathGenerationStatus(state.path.aiPromptTemplate)?.stageDesign).toBe('succeeded');
  });

  it('eager 路径（无 progressive）不变：stageDesign failed 仍报失败、重试仍放行', async () => {
    state.path.aiPromptTemplate = JSON.stringify({
      stageDesigns: { 'stage-1': {} },
      _generation: { core: 'succeeded', stageDesign: 'failed', lastError: 'GENERATION_LEASE_EXPIRED' },
    });
    mockPrisma.milestones.findMany.mockImplementation(async (args: any) => {
      let list = state.milestones.filter((m) => (
        args?.where?.status?.not ? m.status !== args.where.status.not : true
      ));
      if (args?.where?.subtasks?.none) list = list.filter((m) => m.subtasks.length === 0);
      return list.map((m) => ({ ...m, subtasks: m.subtasks.map((s: any) => ({ ...s })) }));
    });

    const view = lifecycleFromState();
    expect(view).toMatchObject({
      lifecycle: 'stage_design_failed',
      phase: 'stage_design',
      status: 'failed',
      retryAllowed: true,
      retryType: 'stage_design',
    });
    expect(view.errorMessage).toBeTruthy();
    await expect(learningService.getPathGenerationRetry('lp-h01', 'user-1')).resolves.toMatchObject({
      allowed: true,
      retryType: 'stageDesign',
    });
  });

  it('isMootProgressiveStageDesignFailure 纯判定：无缺口+可学+失败+不在途 才为 true', () => {
    const failedRun = state.run as any;
    const failedLegacy = parsePathGenerationStatus(state.path.aiPromptTemplate);
    const base = {
      progressive: true,
      needsDesign: false,
      canStartLearning: true,
      generationStatus: failedLegacy,
      activeRun: failedRun,
      pathUpdatedAt: state.path.updatedAt,
    };
    expect(isMootProgressiveStageDesignFailure(base)).toBe(true);
    expect(isMootProgressiveStageDesignFailure({ ...base, needsDesign: true })).toBe(false);
    expect(isMootProgressiveStageDesignFailure({ ...base, progressive: false })).toBe(false);
    expect(isMootProgressiveStageDesignFailure({ ...base, canStartLearning: false })).toBe(false);
    expect(isMootProgressiveStageDesignFailure({
      ...base,
      activeRun: { ...failedRun, status: 'succeeded' },
      generationStatus: { ...failedLegacy, stageDesign: 'succeeded' },
    })).toBe(false);
  });
});

describe('对账写入的 CAS 守卫（并发安全）', () => {
  it('active run 仍是 processing（未 stale）时 reconcile 返回 false 且不写', async () => {
    state.run = {
      ...(state.run as Record<string, unknown>),
      status: 'processing',
      leaseExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    };
    await expect(reconcileMootProgressiveStageDesignFailure('lp-h01', 'run-h01')).resolves.toBe(false);
    expect(mockPrisma.learning_paths.updateMany).not.toHaveBeenCalled();
    expect(state.path.activeGenerationRunId).toBe('run-h01');
    expect(parsePathGenerationStatus(state.path.aiPromptTemplate)?.stageDesign).toBe('failed');
  });

  it('路径已被新 run 接管（expectedActiveRunId 不匹配）时 reconcile 返回 false 且不写', async () => {
    await expect(reconcileMootProgressiveStageDesignFailure('lp-h01', 'run-other')).resolves.toBe(false);
    expect(mockPrisma.learning_paths.updateMany).not.toHaveBeenCalled();
    expect(state.path.activeGenerationRunId).toBe('run-h01');
  });

  it('对账后模板已是 succeeded 且无指针 → 再次 reconcile 为 false（幂等，不再写）', async () => {
    await expect(reconcileMootProgressiveStageDesignFailure('lp-h01', 'run-h01')).resolves.toBe(true);
    mockPrisma.learning_paths.updateMany.mockClear();
    await expect(reconcileMootProgressiveStageDesignFailure('lp-h01', null)).resolves.toBe(false);
    expect(mockPrisma.learning_paths.updateMany).not.toHaveBeenCalled();
  });
});
