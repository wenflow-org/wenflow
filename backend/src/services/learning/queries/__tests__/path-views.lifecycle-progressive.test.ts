/**
 * P1-3① 回归：渐进式生命周期在「最早未完成阶段已解锁但 0 任务且无在途 run」时
 * 不能再报 ready（会隐藏重试按钮）；正常后续阶段留空仍应 ready。
 */
import { buildPathGenerationLifecycleView, type PathLifecycleSource } from '../path-views.queries';
import { needsProgressiveStageDesign } from '../../path-generation-status';

const progressiveTemplate = JSON.stringify({
  _generation: { core: 'succeeded', stageDesign: 'succeeded', progressive: true },
  stageDesigns: { 'stage-1': {} },
});

const succeededStageRun: PathLifecycleSource['activeGenerationRun'] = {
  id: 'run-stage',
  phase: 'stageDesign',
  status: 'succeeded',
  retryAllowed: false,
};

function source(overrides: Partial<PathLifecycleSource> = {}): PathLifecycleSource {
  return {
    status: 'active',
    aiGenerated: true,
    aiPromptTemplate: progressiveTemplate,
    activeGenerationRunId: 'run-stage',
    totalMilestones: 2,
    updatedAt: new Date('2026-12-15T00:00:00.000Z'),
    activeGenerationRun: succeededStageRun,
    milestones: [
      { stageNumber: 1, subtasks: [{ id: 't1', status: 'completed' }, { id: 't2', status: 'completed' }] },
      { stageNumber: 2, subtasks: [] },
    ],
    ...overrides,
  };
}

describe('P1-3①：渐进式 lifecycle 空阶段不再误报 ready', () => {
  it('stage1 完成、stage2 已解锁但 0 任务、run 仍指向上轮 succeeded → 可重试的 stage_design_stale', () => {
    const view = buildPathGenerationLifecycleView(source());
    expect(view.phase).toBe('stage_design');
    expect(view.status).toBe('stale');
    expect(view.lifecycle).toBe('stage_design_stale');
    expect(view.retryAllowed).toBe(true);
    expect(view.retryType).toBe('stage_design');
  });

  it('stage1 仍在学习中（有任务未完成）、stage2 未来阶段暂空 → 保持 ready，不误报可重试', () => {
    const view = buildPathGenerationLifecycleView(source({
      milestones: [
        { stageNumber: 1, subtasks: [{ id: 't1', status: 'completed' }, { id: 't2', status: 'in_progress' }] },
        { stageNumber: 2, subtasks: [] },
      ],
    }));
    expect(view.phase).toBe('ready');
    expect(view.status).toBe('ready');
    expect(view.retryAllowed).toBe(false);
  });

  it('stage2 已有任务 → ready；全部完成 → ready', () => {
    const designed = buildPathGenerationLifecycleView(source({
      milestones: [
        { stageNumber: 1, subtasks: [{ id: 't1', status: 'completed' }] },
        { stageNumber: 2, subtasks: [{ id: 't3', status: 'in_progress' }] },
      ],
    }));
    expect(designed.phase).toBe('ready');
    expect(designed.retryAllowed).toBe(false);

    const allDone = buildPathGenerationLifecycleView(source({
      milestones: [
        { stageNumber: 1, subtasks: [{ id: 't1', status: 'completed' }] },
        { stageNumber: 2, subtasks: [{ id: 't3', status: 'completed' }] },
      ],
    }));
    expect(allDone.phase).toBe('ready');
    expect(allDone.retryAllowed).toBe(false);
  });

  it('eager 非渐进：run 成功但仍有空阶段 → 仍可重试（#241 语义不回退）', () => {
    const view = buildPathGenerationLifecycleView(source({
      aiPromptTemplate: JSON.stringify({ _generation: { core: 'succeeded', stageDesign: 'succeeded' } }),
      milestones: [
        { stageNumber: 1, subtasks: [{ id: 't1', status: 'completed' }] },
        { stageNumber: 2, subtasks: [] },
      ],
    }));
    expect(view.retryAllowed).toBe(true);
    expect(view.retryType).toBe('stage_design');
  });
});

describe('needsProgressiveStageDesign 纯判定', () => {
  it('已完成阶段跳过；最早未完成阶段为空才 true', () => {
    expect(needsProgressiveStageDesign([
      { stageNumber: 1, subtasks: [{ status: 'completed' }] },
      { stageNumber: 2, subtasks: [] },
    ])).toBe(true);
    expect(needsProgressiveStageDesign([
      { stageNumber: 1, subtasks: [{ status: 'in_progress' }] },
      { stageNumber: 2, subtasks: [] },
    ])).toBe(false);
    expect(needsProgressiveStageDesign([
      { stageNumber: 1, subtasks: [{ status: 'completed' }] },
      { stageNumber: 2, subtasks: [{ status: 'in_progress' }] },
    ])).toBe(false);
    expect(needsProgressiveStageDesign([{ stageNumber: 1, subtasks: [] }])).toBe(true);
    expect(needsProgressiveStageDesign([])).toBe(false);
  });
});
