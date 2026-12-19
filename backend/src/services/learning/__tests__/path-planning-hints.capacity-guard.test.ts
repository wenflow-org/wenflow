import { derivePlanningHints } from '../path-planning-hints';

describe('path capacity guard regressions (2026-12-19)', () => {
  const sixStages = ['一', '二', '三', '四', '五', '六'];

  it('把 [完整学科] 中文 scope 标签映射为 large，恢复 [4,8] 容量区间', () => {
    const hints = derivePlanningHints(
      null,
      '25分钟',
      '每次25分钟',
      'per_session',
      sixStages,
      null,
      '[完整学科] 覆盖六个独立方向，按完整学科系统规划',
    );
    expect(hints.scopeSize).toBe('large');
    expect(hints.milestoneRange).toEqual([4, 8]);
    expect(hints.targetMilestones).toBe(6);
    expect(hints.subtasksPerStageRange).toEqual([4, 6]);
    expect(hints.targetSubtasksPerStage).toBe(4);
    expect(hints.subtaskMinutesRange).toEqual([8, 25]);
  });

  it('每次 25 分钟不再触发 tightBudget 把 [3,6] 压成 [2,5]', () => {
    const hints = derivePlanningHints(
      null,
      '25分钟',
      '每次25分钟',
      'per_session',
      sixStages,
      null,
      null,
    );
    expect(hints.milestoneRange).toEqual([3, 6]);
  });
});
