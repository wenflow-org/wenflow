/**
 * 重排规模信号（2026-10-15 双向化；2026-12-05 学时降维）
 *
 * 审计 §七 的结论：重排此前不向 path-task-design 传规模意图 → designer 掉到「全缺默认 3-6」，
 * 源阶段只有 2 个任务时**只能膨胀**。双向化时补的修法是「目标阶段学时 × 系数 → 任务数」，
 * 注入 `planningHints.targetSubtasksForStage` 再当硬上界从尾部裁课。
 *
 * 学时降维后这套反推退役：学时只是展示用粗估，不该反过来决定课数（同一个数字一边叫模型
 * 「不得按它凑数或压缩」、一边拿它截断，自相矛盾）。现在规模意图只经 `repairHints.replanRatio`
 * 交给模型，课数由模型的认知闭环决定，代码只钳单课分钟上界——与生成链同口径。
 */
import { readFileSync } from 'fs';
import {
  REPLAN_TASK_RATIO,
  resolveAdvisoryAction,
  resolveReplanTaskRatio,
} from '../path-replan.service';
import { clampStageTasksToHints } from '../../path-planning-hints';
import { taskMinutesToDisplayHours } from '../../learning.helpers';

describe('resolveReplanTaskRatio（两套词汇都要认）', () => {
  it('建议动作（evidence.advisoryAction）优先于 mode', () => {
    // 发送端历史上硬写 mode=overwrite，只有 advisoryAction 携带真实意图
    expect(resolveReplanTaskRatio('overwrite', 'accelerate')).toBe(REPLAN_TASK_RATIO.accelerate);
    expect(resolveReplanTaskRatio('overwrite', 'reinforce')).toBe(REPLAN_TASK_RATIO.reinforce);
  });

  it('accelerate（界面文案=「压缩下一阶段」）与 compress 同系数，且 <1', () => {
    expect(REPLAN_TASK_RATIO.accelerate).toBeLessThan(1);
    expect(REPLAN_TASK_RATIO.accelerate).toBe(REPLAN_TASK_RATIO.compress);
  });

  it('补强/降速方向系数 >1，等量重排 =1', () => {
    expect(REPLAN_TASK_RATIO.reinforce).toBeGreaterThan(1);
    expect(REPLAN_TASK_RATIO.slow_down).toBeGreaterThan(1);
    expect(REPLAN_TASK_RATIO.resequence).toBe(1);
    expect(REPLAN_TASK_RATIO.keep).toBe(1);
  });

  it('认不出/缺省 → 1（等量重排，不误伤）', () => {
    expect(resolveReplanTaskRatio('overwrite', null)).toBe(1);
    expect(resolveReplanTaskRatio(null, '未知动作')).toBe(1);
    expect(resolveReplanTaskRatio(null, null)).toBe(1);
  });
});

describe('resolveAdvisoryAction（老客户端兼容）', () => {
  it('显式 advisoryAction 优先', () => {
    expect(resolveAdvisoryAction({ advisoryAction: 'reinforce', advisory: { recommendation: 'accelerate' } }))
      .toBe('reinforce');
  });

  it('只传 advisory.recommendation 时派生动作（accelerate 不再被当等量重排）', () => {
    expect(resolveAdvisoryAction({ advisory: { recommendation: 'accelerate' } })).toBe('accelerate');
    expect(resolveReplanTaskRatio('overwrite', resolveAdvisoryAction({ advisory: { recommendation: 'accelerate' } })))
      .toBe(REPLAN_TASK_RATIO.accelerate);
  });

  it('两者都缺失 → undefined（等量重排）', () => {
    expect(resolveAdvisoryAction({})).toBeUndefined();
    expect(resolveAdvisoryAction(null)).toBeUndefined();
  });
});

describe('重排课数不再由学时反推（源码守卫）', () => {
  const redesign = readFileSync('src/services/learning/replan/path-replan.redesign.ts', 'utf8');
  const service = readFileSync('src/services/learning/replan/path-replan.service.ts', 'utf8');
  const chain = redesign + '\n' + service;

  it('规模意图只经 repairHints.replanRatio 交给模型', () => {
    expect(redesign).toContain('replanRatio,');
    expect(redesign).toContain('resolveReplanTaskRatio(data.mode, resolveAdvisoryAction(data.evidence))');
  });

  it('重排也注入上一阶段学习结果（否则提示词的信号驱动规则永不生效）', () => {
    // 只带 repairHints 时模型把 slow_down 当等量重排；previousStageOutcome 才让
    // 提示词拿到 strugglingConcepts / recommendation，安排针对性补强任务。
    expect(redesign).toContain('buildPreviousStageOutcome(path.id, path.userId, milestone.stageNumber - 1)');
    expect(redesign).toContain('...(previousStageOutcome ? { previousStageOutcome } : {})');
  });

  it('「学时×系数 → 目标课数」及其注入键已退役', () => {
    for (const gone of ['buildReplanTaskCount', 'REPLAN_TASK_COUNT_MIN', 'REPLAN_TASK_COUNT_CAP',
      'REPLAN_ANCHOR_MINUTES_FALLBACK', 'replanTargetTaskCount', 'targetSubtasksForStage']) {
      expect(chain).not.toContain(gone);
    }
  });

  it('提示词输入与生成链同一份去配额 hints；课数上界不裁', () => {
    expect(redesign).toContain('normalizedInput: withPlanningHintsForPrompt(normalizedInput)');
    expect(redesign).toContain('{ skipCountCap: true }');
  });

  it('学时回写用展示口径的同一换算，不再向上取整到整小时', () => {
    expect(redesign).toContain('taskMinutesToDisplayHours(redesignTotalMinutes + completedMinutes)');
    expect(redesign).toContain('taskMinutesToDisplayHours(pathTotalMinutes)');
    expect(redesign).not.toContain('Math.ceil(');
  });
});

describe('clampStageTasksToHints（重排口径）：课数不裁，单课分钟上界仍钳', () => {
  type Draft = { title: string; estimatedMinutes: number };

  const hints = { subtasksPerStageRange: [2, 4] as [number, number], subtaskMinutesRange: [15, 45] as [number, number] };

  it('skipCountCap：模型给 6 节就是 6 节（旧口径会裁成 4 节）', () => {
    const tasks: Draft[] = Array.from({ length: 6 }, (_, i) => ({ title: `T${i + 1}`, estimatedMinutes: 30 }));
    const out = clampStageTasksToHints(tasks, hints, { skipCountCap: true });
    expect(out).toHaveLength(6);
    expect(out.map((t) => t.title)).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', 'T6']);
  });

  it('单课分钟超过学习者自述的单次坐姿上限时仍钳到上界（只动分钟，不动课数）', () => {
    const tasks: Draft[] = [
      { title: 'A', estimatedMinutes: 90 },
      { title: 'B', estimatedMinutes: 30 },
    ];
    const out = clampStageTasksToHints(tasks, hints, { skipCountCap: true });
    expect(out.map((t) => t.estimatedMinutes)).toEqual([45, 30]);
    expect(tasks[0].estimatedMinutes).toBe(90); // 不改入参
  });

  it('对照：不跳过时课数上界仍生效（生成链的兜底语义未变）', () => {
    const tasks: Draft[] = Array.from({ length: 6 }, (_, i) => ({ title: `T${i + 1}`, estimatedMinutes: 30 }));
    expect(clampStageTasksToHints(tasks, hints)).toHaveLength(4);
  });
});

describe('taskMinutesToDisplayHours：学时 = 任务分钟如实累加', () => {
  it('1 位小数、四舍五入，不向上取整', () => {
    expect(taskMinutesToDisplayHours(25)).toBe(0.4); // 旧口径：1
    expect(taskMinutesToDisplayHours(135)).toBe(2.3); // 旧口径：3
    expect(taskMinutesToDisplayHours(375)).toBe(6.3); // 旧口径 2+2+3=7
    expect(taskMinutesToDisplayHours(120)).toBe(2);
  });

  it('下限 0.1：有任务就不会显示 0', () => {
    expect(taskMinutesToDisplayHours(0)).toBe(0.1);
    expect(taskMinutesToDisplayHours(3)).toBe(0.1);
  });
});
