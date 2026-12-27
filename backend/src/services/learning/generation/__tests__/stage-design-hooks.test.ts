jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../skills/degradation-telemetry', () => ({
  recordDegradation: jest.fn(),
}));

import {
  getLifecycleHookStatsSnapshot,
  resetLifecycleHookStatsForTests,
} from '../../../../core/lifecycle-hooks';
import {
  PATH_STAGE_DESIGN_HOOKS,
  runPathStageDesignHooks,
  type PathStageDesignHookContext,
} from '../stage-design-hooks';
import type { StageDesignerSubtask } from '../../../../skills/path-task-design';

function buildContext(overrides: Partial<PathStageDesignHookContext> = {}): PathStageDesignHookContext {
  return {
    pathId: 'path-1',
    stageNumber: 1,
    globalStageIndex: 0,
    priorTasks: [],
    artifactCraftText: '学习经济学供需关系与价格弹性',
    ...overrides,
  };
}

describe('Path 阶段设计统一 afterModel Hook 管线', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetLifecycleHookStatsForTests();
  });

  it('注册表 ID 唯一且观察组全部排在改写组之前', () => {
    const ids = PATH_STAGE_DESIGN_HOOKS.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
    const maxObservePriority = Math.max(
      ...PATH_STAGE_DESIGN_HOOKS.filter((h) => h.role === 'observe').map((h) => h.priority),
    );
    const minRewritePriority = Math.min(
      ...PATH_STAGE_DESIGN_HOOKS.filter((h) => h.role === 'rewrite').map((h) => h.priority),
    );
    expect(maxObservePriority).toBeLessThan(minRewritePriority);
  });

  it('顺序倒挂时由 topology-order Hook 确定性重排并产出 topologyOverride', () => {
    const tasks = [
      { title: '用所学模型复盘并收束结论', type: 'consolidate', description: '整理前面结论', estimatedMinutes: 20 },
      { title: '建立核心供需模型', type: 'acquire', description: '建立概念', estimatedMinutes: 20 },
    ] as unknown as StageDesignerSubtask[];

    const result = runPathStageDesignHooks(buildContext(), tasks);
    expect(result.topologyOverride).toBeDefined();
    expect(result.topologyOverride?.moved).toBe(2);
    expect(result.tasks.map((t) => t.type)).toEqual(['acquire', 'consolidate']);

    const stats = getLifecycleHookStatsSnapshot();
    expect(stats.byStage.path.byRole.rewrite.hits).toBeGreaterThanOrEqual(1);
    expect(stats.byStage.path.byRole.observe.errors).toBe(0);
  });

  it('单条自定义 Hook 抛错时 failMode=open 隔离异常，不中断其余 Hook', () => {
    const tasks = [
      { title: '建立核心概念', type: 'acquire', description: '建立', estimatedMinutes: 20 },
    ] as unknown as StageDesignerSubtask[];

    const hooks = [
      {
        id: 'path.stage.broken',
        stage: 'path' as const,
        phase: 'afterModel' as const,
        role: 'observe' as const,
        priority: 1,
        failMode: 'open' as const,
        run: () => {
          throw new Error('simulated boom');
        },
      },
      ...PATH_STAGE_DESIGN_HOOKS,
    ];

    const result = runPathStageDesignHooks(buildContext(), tasks, hooks);
    expect(result.tasks).toHaveLength(1);
    expect(result.traces[0]).toMatchObject({ id: 'path.stage.broken', action: 'error' });
  });
});
