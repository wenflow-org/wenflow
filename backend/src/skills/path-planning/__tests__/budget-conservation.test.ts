/**
 * 学时对账（reportBudgetConservation，只读）单元测试。
 *
 * 锁住的契约：**不改写模型的阶段学时**——无论相对参考预算是欠填、超填还是装不下，
 * 落库的都是模型原样；报告只回答「旧守恒规则若仍在，本会触发哪个分支」。
 *
 * 背景：旧的守恒硬执行按 [0.6, 1.8]×目标学时等比放大 / 压缩，再按结构容量钳制，
 * 全库实测 23% 的路径学时被改过、最狠压到 0.17×——内容原样、标签被硬压，
 * 与课数 / 分钟两张皮。学时降维（2026-12-05）后退役。
 */
import { reportBudgetConservation } from '../index';

type Stage = { stageNumber: number; title: string; estimatedHours: number | null };

function milestones(hours: (number | null)[]): Stage[] {
  return hours.map((h, i) => ({ stageNumber: i + 1, title: `M${i + 1}`, estimatedHours: h }));
}

const hoursOf = (stages: Stage[]) => stages.map((stage) => stage.estimatedHours);

describe('reportBudgetConservation：不改写模型的阶段学时', () => {
  it('欠填形态（90h 参考 / 模型 37h）：不放大，学时原样；报告记 floor', () => {
    const ms = milestones([4, 3, 4, 4, 7, 4, 4, 7]);
    const result = reportBudgetConservation(ms, {
      targetTotalHours: 90,
      targetHoursPerMilestone: 7,
      subtasksPerStageRange: [8, 14],
      subtaskMinutesRange: [15, 30],
    });
    expect(result.totalAfter).toBe(37);
    expect(hoursOf(ms)).toEqual([4, 3, 4, 4, 7, 4, 4, 7]);
    expect(result.report).toMatchObject({ target: 90, before: 37, after: 37, capacitySum: 56, wouldClamp: 'floor' });
  });

  it('超填形态（10h 参考 / 模型 25h）：不压缩，学时原样', () => {
    const ms = milestones([5, 5, 5, 5, 5]);
    const result = reportBudgetConservation(ms, {
      targetTotalHours: 10,
      targetHoursPerMilestone: 2,
      subtasksPerStageRange: [3, 6],
      subtaskMinutesRange: [15, 30],
    });
    expect(result.totalAfter).toBe(25);
    expect(hoursOf(ms)).toEqual([5, 5, 5, 5, 5]);
    // 容量 5 阶段 × 3h = 15h < 1.8×10 ⇒ 旧规则会记 capacity
    expect(result.report!.wouldClamp).toBe('capacity');
  });

  it('超填且容量够（非容量所致）→ 旧规则口径记 ceiling', () => {
    const ms = milestones([5, 5, 5, 5, 5]);
    const result = reportBudgetConservation(ms, {
      targetTotalHours: 10,
      targetHoursPerMilestone: 2,
      subtasksPerStageRange: [3, 8], // 容量 8×30min/60 = 4h/阶段 → 5 阶段共 20h > 1.8×10
      subtaskMinutesRange: [15, 30],
    });
    expect(result.report!.wouldClamp).toBe('ceiling');
    expect(result.totalAfter).toBe(25);
  });

  it('带内未动 → none；单阶段超旧容量上界 → perStageCap', () => {
    const inBand = reportBudgetConservation(milestones([2, 2, 2]), {
      targetTotalHours: 10,
      targetHoursPerMilestone: 3,
      subtasksPerStageRange: [4, 8],
      subtaskMinutesRange: [30, 60],
    });
    expect(inBand.report!.wouldClamp).toBe('none');

    const stageOver = reportBudgetConservation(milestones([5, 3]), {
      targetTotalHours: 10,
      targetHoursPerMilestone: 5,
      subtasksPerStageRange: [3, 4],
      subtaskMinutesRange: [30, 60], // 每阶段旧容量 4h；总量 8h 落在 [6, 18] 带内
    });
    expect(stageOver.report!.wouldClamp).toBe('perStageCap');
    expect(stageOver.totalAfter).toBe(8);
  });

  it('容量远低于下限（540h 参考 / 模型 56h）：学时原样，报告记 capacity', () => {
    const ms = milestones([7, 7, 7, 7, 7, 7, 7, 7]);
    const result = reportBudgetConservation(ms, {
      targetTotalHours: 540,
      targetHoursPerMilestone: 7,
      subtasksPerStageRange: [8, 14],
      subtaskMinutesRange: [15, 30],
    });
    expect(result.totalAfter).toBe(56);
    expect(hoursOf(ms)).toEqual([7, 7, 7, 7, 7, 7, 7, 7]);
    expect(result.report).toMatchObject({ target: 540, capacitySum: 56, wouldClamp: 'capacity', perStageCapHours: 7 });
    expect(result.report!.perStage).toHaveLength(8);
    // 逐阶段 before 与 after 恒等：留痕不是另算一套
    result.report!.perStage.forEach((stage, index) => expect(stage.after).toBe(ms[index].estimatedHours));
  });

  it('缺失学时的阶段不补锚：按 0 计入总量，模型给的原值（null）不被改写', () => {
    const ms = milestones([null, null, 4, 6]);
    const result = reportBudgetConservation(ms, {
      targetTotalHours: 40,
      targetHoursPerMilestone: 10,
      subtasksPerStageRange: [4, 8],
      subtaskMinutesRange: [30, 60],
    });
    expect(result.totalAfter).toBe(10);
    expect(hoursOf(ms)).toEqual([null, null, 4, 6]);
  });

  it('无参考预算（hints 空 / targetTotalHours 缺失）→ 只汇总，报告为 null', () => {
    const ms = milestones([3, 4, 5]);
    const result = reportBudgetConservation(ms, null);
    expect(result.totalAfter).toBe(12);
    expect(result.report).toBeNull();
    expect(hoursOf(ms)).toEqual([3, 4, 5]);
  });

  it('垃圾参考（≥3 阶段却 <2h）→ 视为无参考，模型 70h 原样（exam-12 型）', () => {
    const ms = milestones([14, 14, 14, 14, 14]);
    const result = reportBudgetConservation(ms, {
      targetTotalHours: 1,
      targetHoursPerMilestone: 0.2,
      subtasksPerStageRange: [3, 14],
      subtaskMinutesRange: [15, 90],
    });
    expect(result.totalAfter).toBe(70);
    expect(result.report).toBeNull();
    expect(hoursOf(ms)).toEqual([14, 14, 14, 14, 14]);
  });

  it('一节课量级的 <2h 参考仍可对账（1-2 阶段不算垃圾锚），同样不改写', () => {
    const ms = milestones([3, 4]);
    const result = reportBudgetConservation(ms, {
      targetTotalHours: 1,
      subtasksPerStageRange: [1, 2],
      subtaskMinutesRange: [10, 15],
    });
    expect(result.totalAfter).toBe(7);
    expect(hoursOf(ms)).toEqual([3, 4]);
    // 容量 2 阶段 × 0.5h = 1h < 0.6×... 这里 floor=0.6，capacitySum=1 ≥ floor；before 7 > eff(1) 且 capacity 1 < ceiling 1.8 → capacity
    expect(result.report!.wouldClamp).toBe('capacity');
  });

  it('空里程碑 → 零产出', () => {
    expect(reportBudgetConservation([], { targetTotalHours: 10 })).toEqual({ totalAfter: 0, report: null });
  });
});
