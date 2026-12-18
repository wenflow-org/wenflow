/* eslint-disable @typescript-eslint/no-explicit-any -- H-01 回归：mock Prisma/state 桩需要松散类型 */
/**
 * H-01 详情投影回归：GET /learning/paths/:pathId 必须下发与 /generation-status 同源的 generationLifecycle。
 *
 * 此前详情只返回 generationStatus（_generation）与 generationRun，前端 normalizeGenerationLifecycle
 * 依据 generationRun.failed 推导出 stage_design_failed → 红条「课程准备失败」常驻；
 * 而 /generation-status 对同一路径已按渐进式门禁判 ready（H-01 修复后）。
 * 前端 normalizeGenerationLifecycle 优先消费嵌套 generationLifecycle，因此详情必须携带它。
 */
const mockPrisma: any = {
  learning_paths: { findUnique: jest.fn() },
  path_generation_runs: { findFirst: jest.fn() },
  teaching_sessions: { findMany: jest.fn() },
};
const mockTelemetryPrisma: any = {
  agent_call_logs: { findMany: jest.fn() },
};

jest.mock('../../../../config/database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../../../../config/telemetry-database', () => ({ __esModule: true, default: mockTelemetryPrisma }));
jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));

import { getLearningPath } from '../path-views.queries';

function h01Template(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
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
      ...overrides,
    },
  });
}

const run = {
  id: 'run-h01',
  learningPathId: 'lp-h01',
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
  heartbeatAt: new Date('2026-12-18T05:05:01.773Z'),
  finishedAt: new Date('2026-12-18T05:05:01.773Z'),
};

function makePath(overrides: Record<string, unknown> = {}) {
  return {
    id: 'lp-h01',
    userId: 'user-1',
    title: 'H-01 渐进路径',
    name: 'H-01 渐进路径',
    description: 'H-01 渐进路径',
    subject: 'AI',
    status: 'active',
    difficulty: 'beginner',
    aiGenerated: true,
    totalMilestones: 4,
    completedMilestones: 0,
    estimatedHours: null,
    aiPromptTemplate: h01Template(),
    createdAt: new Date('2026-12-17T12:42:00.000Z'),
    updatedAt: new Date('2026-12-18T05:05:01.789Z'),
    deadline: null,
    deadlineText: null,
    replanMode: null,
    replanReason: null,
    replanTriggerSource: null,
    sourcePathId: null,
    activeGenerationRunId: 'run-h01',
    milestones: [
      { id: 'ms-1', learningPathId: 'lp-h01', stageNumber: 1, title: '阶段一', status: 'active', order: 0, subtasks: [
        { id: 't1', milestoneId: 'ms-1', userId: 'user-1', title: '任务1', status: 'completed', order: 0, taskType: 'practice', estimatedMinutes: 20 },
        { id: 't2', milestoneId: 'ms-1', userId: 'user-1', title: '任务2', status: 'in_progress', order: 1, taskType: 'practice', estimatedMinutes: 20 },
        { id: 't3', milestoneId: 'ms-1', userId: 'user-1', title: '任务3', status: 'todo', order: 2, taskType: 'practice', estimatedMinutes: 20 },
      ] },
      { id: 'ms-2', learningPathId: 'lp-h01', stageNumber: 2, title: '阶段二', status: 'locked', order: 1, subtasks: [
        { id: 't4', milestoneId: 'ms-2', userId: 'user-1', title: '任务4', status: 'todo', order: 0, taskType: 'practice', estimatedMinutes: 20 },
        { id: 't5', milestoneId: 'ms-2', userId: 'user-1', title: '任务5', status: 'todo', order: 1, taskType: 'practice', estimatedMinutes: 20 },
        { id: 't6', milestoneId: 'ms-2', userId: 'user-1', title: '任务6', status: 'todo', order: 2, taskType: 'practice', estimatedMinutes: 20 },
      ] },
      { id: 'ms-3', learningPathId: 'lp-h01', stageNumber: 3, title: '阶段三', status: 'locked', order: 2, subtasks: [] },
      { id: 'ms-4', learningPathId: 'lp-h01', stageNumber: 4, title: '阶段四', status: 'locked', order: 3, subtasks: [] },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.teaching_sessions.findMany.mockResolvedValue([]);
  mockTelemetryPrisma.agent_call_logs.findMany.mockResolvedValue([]);
  mockPrisma.path_generation_runs.findFirst.mockResolvedValue({ ...run });
  mockPrisma.learning_paths.findUnique.mockResolvedValue(makePath());
});

describe('H-01：详情下发权威 generationLifecycle', () => {
  it('精确 H-01 状态：generationLifecycle=ready、无 errorMessage；raw generationRun 仍为历史 failed', async () => {
    const detail = await getLearningPath('lp-h01');
    expect(detail.generationLifecycle).toMatchObject({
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
    // 原始字段不改写（审计保留），但前端 normalize 优先读 generationLifecycle → 不再弹红条。
    expect(detail.generationStatus?.stageDesign).toBe('failed');
    expect(detail.generationRun?.status).toBe('failed');
  });

  it('真缺口（stage1 完成、stage2 为空）仍下发 stage_design_failed + 可重试', async () => {
    const path = makePath();
    path.milestones[0] = {
      ...path.milestones[0],
      status: 'completed',
      subtasks: path.milestones[0].subtasks.map((t: any) => ({ ...t, status: 'completed' })),
    };
    path.milestones[1] = { ...path.milestones[1], status: 'active', subtasks: [] };
    mockPrisma.learning_paths.findUnique.mockResolvedValue(path);

    const detail = await getLearningPath('lp-h01');
    expect(detail.generationLifecycle).toMatchObject({
      lifecycle: 'stage_design_failed',
      phase: 'stage_design',
      status: 'failed',
      retryAllowed: true,
      retryType: 'stage_design',
      canStartLearning: true,
    });
    expect(detail.generationLifecycle?.errorMessage).toBeTruthy();
  });

  it('对账后的状态（指针已释放、模板 succeeded）：generationLifecycle=ready 且 retryAllowed=false', async () => {
    mockPrisma.learning_paths.findUnique.mockResolvedValue(makePath({
      activeGenerationRunId: null,
      aiPromptTemplate: h01Template({ stageDesign: 'succeeded', lastError: null }),
    }));
    // 指针已释放 → getActiveGenerationRun 不再查询/返回失败 run。
    mockPrisma.path_generation_runs.findFirst.mockResolvedValue(null);

    const detail = await getLearningPath('lp-h01');
    expect(detail.generationLifecycle).toMatchObject({
      lifecycle: 'ready',
      phase: 'ready',
      status: 'ready',
      errorMessage: null,
      retryAllowed: false,
      retryType: null,
    });
  });
});
