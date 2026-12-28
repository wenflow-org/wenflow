import { clampHintsToOneSitting, derivePlanningHints, deriveTriageHint, type TriageHint, clampStageTasksToHints } from '../path-planning-hints';

/**
 * 体量边界（2026-09-21）：
 *   A. 出口不变量 A：里程碑区间**永不为单点**（防塌缩）
 *   B. 出口不变量 B：**一节课**量级边界（防通胀）——两个触发源
 *      · Goal 层 triage（transferable=false × recurrence=once）
 *      · 用户承受力锚（availableTime=minimal；2026-09-22 起删去"无信号"这一支）
 *
 * 依据（本地重放复现生产）：学时 = 段数 × 每段任务数(4–6) × 单任务分钟(37–45)，
 * 与"这件事需要多久"无关 —— availableTime=minimal 的学习者被排了 7.4 小时。
 */
const RICH_TIME_BUDGET = '每周 300 分钟';
const RICH_TIME_DIMENSIONS = { totalWeeks: 12, sessionsPerWeek: 3, sessionsLengthMin: 60 } as const;

/** 基线：**有充裕时长信号**（否则会被"无信号 ⇒ 一节课"的锚钳住，断言就失去意义） */
function hintsWith(triage?: TriageHint | null, loadProfile?: { availableTime?: string | null } | null) {
  return derivePlanningHints(
    null, null, RICH_TIME_BUDGET, 'per_week', [],
    { ...RICH_TIME_DIMENSIONS }, null,
    loadProfile ? { availableTime: loadProfile.availableTime ?? null } : null,
    triage,
  );
}

/** 无任何时长信号（未知 = 按最小兜底） */
function hintsNoTimeSignal(triage?: TriageHint | null) {
  return derivePlanningHints(null, null, null, null, [], null, null, null, triage);
}

const width = (r: [number, number]) => r[1] - r[0];
const worstMinutes = (h: ReturnType<typeof hintsWith>) =>
  h.milestoneRange[1] * h.subtasksPerStageRange[1] * h.subtaskMinutesRange[1];

describe('分流钳制（出口不变量 B）· Goal 层 triage 触发', () => {
  it('低可迁移 × 一次性 → 压到一节量级，且区间不塌成单点', () => {
    const h = hintsWith({ transferable: false, recurrence: 'oneoff' });
    expect(h.milestoneRange[1]).toBeLessThanOrEqual(2);
    expect(h.milestoneRange[0]).toBeLessThan(h.milestoneRange[1]);
    expect(h.subtasksPerStageRange[1]).toBeLessThanOrEqual(2);
    expect(h.subtaskMinutesRange[1]).toBeLessThanOrEqual(15);
    expect(h.maxWeeks).toBeLessThanOrEqual(1);
    expect(worstMinutes(h)).toBeLessThanOrEqual(60);
    expect(h.targetMilestones ?? 0).toBeLessThanOrEqual(2);
  });

  it('低可迁移 × oneoff（Goal 实际词表）→ 同样压到一节量级', () => {
    const h = hintsWith({ transferable: false, recurrence: 'oneoff' });
    expect(h.milestoneRange[1]).toBeLessThanOrEqual(2);
    expect(h.subtasksPerStageRange[1]).toBeLessThanOrEqual(2);
    expect(h.subtaskMinutesRange[1]).toBeLessThanOrEqual(15);
    expect(h.maxWeeks).toBeLessThanOrEqual(1);
    expect(worstMinutes(h)).toBeLessThanOrEqual(60);
  });

  it('低可迁移 × once（历史同义词表）→ 同样压到一节量级', () => {
    const h = hintsWith({ transferable: false, recurrence: 'once' });
    expect(h.milestoneRange[1]).toBeLessThanOrEqual(2);
    expect(h.subtasksPerStageRange[1]).toBeLessThanOrEqual(2);
    expect(h.subtaskMinutesRange[1]).toBeLessThanOrEqual(15);
    expect(h.maxWeeks).toBeLessThanOrEqual(1);
    expect(worstMinutes(h)).toBeLessThanOrEqual(60);
  });

  it('可迁移 → 不钳制（capability 类必须保持原样）', () => {
    const base = hintsWith(null);
    const h = hintsWith({ transferable: true, recurrence: 'once' });
    expect(h.milestoneRange).toEqual(base.milestoneRange);
    expect(h.subtaskMinutesRange).toEqual(base.subtaskMinutesRange);
    expect(h.maxWeeks).toEqual(base.maxWeeks);
  });

  it('反复发生 → 不钳制（environment_tooling × recurring 会误杀）', () => {
    const base = hintsWith(null);
    const h = hintsWith({ transferable: false, recurrence: 'recurring' });
    expect(h.milestoneRange).toEqual(base.milestoneRange);
    expect(h.subtasksPerStageRange).toEqual(base.subtasksPerStageRange);
  });

  it('缺省 triage / 字段缺失 → 行为与今天一致', () => {
    const base = hintsWith(null);
    expect(hintsWith(undefined).milestoneRange).toEqual(base.milestoneRange);
    expect(hintsWith({} as TriageHint).milestoneRange).toEqual(base.milestoneRange);
  });
});

describe('分流钳制（出口不变量 B）· 用户承受力锚触发', () => {
  it('availableTime=minimal 但没有客观体量证据 → 只收紧单次分钟，不压阶段数（2026-12-09 修正）', () => {
    const h = hintsWith(null, { availableTime: 'minimal' });
    // 未知体量 ≠ 一节课：结构保持中性；只有 oneoff / 客观体量 ≤1h 才收 [1,2]
    expect(h.milestoneRange[1]).toBeGreaterThan(2);
    expect(h.subtaskMinutesRange[1]).toBeLessThanOrEqual(25);
    const oneoff = hintsWith({ transferable: false, recurrence: 'oneoff' });
    expect(oneoff.milestoneRange[1]).toBeLessThanOrEqual(2);
    expect(oneoff.subtaskMinutesRange[1]).toBeLessThanOrEqual(15);
  });

  it('完全没有时长信号（未知）→ **不再**塌成一节课（未知≠最小；收紧只能由证据驱动）', () => {
    const h = hintsNoTimeSignal(null);
    expect(h.milestoneRange[1]).toBeGreaterThan(2);
    expect(h.subtaskMinutesRange[1]).toBeGreaterThan(15);
  });

  it('availableTime=moderate / abundant 且时长信号充裕 → **不钳制**（局限要说清）', () => {
    for (const level of ['moderate', 'abundant']) {
      const h = hintsWith(null, { availableTime: level });
      expect(h.milestoneRange[1]).toBeGreaterThan(2);
      expect(h.subtaskMinutesRange[1]).toBeGreaterThan(15);
    }
  });
});

describe('clampHintsToOneSitting（Path 层自检 → path-task-design 的 hints）', () => {
  it('把任意 hints 收到一节课量级（只收上界，区间不塌成单点）', () => {
    const clamped = clampHintsToOneSitting(hintsWith(null));
    expect(clamped.milestoneRange[1]).toBeLessThanOrEqual(2);
    expect(clamped.milestoneRange[0]).toBeLessThan(clamped.milestoneRange[1]);
    expect(clamped.subtasksPerStageRange[1]).toBeLessThanOrEqual(2);
    expect(clamped.subtaskMinutesRange[1]).toBeLessThanOrEqual(15);
    expect(clamped.maxWeeks).toBeLessThanOrEqual(1);
    expect(worstMinutes(clamped)).toBeLessThanOrEqual(60);
    expect(clamped.targetMilestones ?? 0).toBeLessThanOrEqual(2);
    expect(clamped.targetSubtasksPerStage ?? 0).toBeLessThanOrEqual(2);
  });

  it('clampHintsToOneSitting 与 triage / 正向体量走同一份边界（可用时间单独不触发）', () => {
    const byTriage = hintsWith({ transferable: false, recurrence: 'oneoff' });
    const bySelfCheck = clampHintsToOneSitting(hintsWith(null));
    expect(bySelfCheck.milestoneRange).toEqual(byTriage.milestoneRange);
    expect(bySelfCheck.subtaskMinutesRange).toEqual(byTriage.subtaskMinutesRange);
    // 两个入口都落在同一物理边界内；triage 路径会再经有效区间收束，允许下沿不同
    expect(bySelfCheck.subtasksPerStageRange[1]).toBe(byTriage.subtasksPerStageRange[1]);
    // 2026-12-09：availableTime=minimal 不是一节课的充分条件，不再与 clamp 同界
    const byAvailability = hintsWith(null, { availableTime: 'minimal' });
    expect(byAvailability.milestoneRange[1]).toBeGreaterThan(2);
  });

  it('钳制仍只给边界：区间有宽度，数字由 LLM 在区间内定', () => {
    const h = clampHintsToOneSitting(hintsWith(null));
    expect(width(h.milestoneRange)).toBeGreaterThanOrEqual(1);
    expect(width(h.subtasksPerStageRange)).toBeGreaterThanOrEqual(1);
  });
});

/**
 * 课次锚（2026-09-21）：体量 = 课次 × 一次时长。
 * 为什么换锚：让 LLM 估"总学时"产出率仅 10%（本地 60 条 run 里 estimatedHours 只有 6 条有值），
 * 于是 hints 掉进兜底模具（[3,5] 任务 × 30–90 分钟）⇒ 中位 7.2h、与需求无关。
 */
describe('课次锚（体量 = 课次 × 一次时长）', () => {
  it('课次 < 1 ⇒ 一节课（这是一次操作，不该排课）', () => {
    const h = derivePlanningHints(null, null, '每天睡前半小时', 'per_day', [], { totalSessions: 0.2, sessionsLengthMin: 30 }, null, null, null);
    expect(h.milestoneRange[1]).toBeLessThanOrEqual(2);
    expect(h.subtaskMinutesRange[1]).toBeLessThanOrEqual(15);
    expect(h.milestoneRange[1] * h.subtasksPerStageRange[1] * h.subtaskMinutesRange[1]).toBeLessThanOrEqual(60);
  });

  it('课次 × 一次时长 驱动任务数（不再用模具兜底）', () => {
    const small = derivePlanningHints(null, null, null, null, ['a', 'b', 'c'], { totalSessions: 1, sessionsLengthMin: 30 }, null, null, null);
    const big = derivePlanningHints(null, null, null, null, ['a', 'b', 'c'], { totalSessions: 20, sessionsLengthMin: 60 }, null, null, null);
    expect(big.targetSubtasksPerStage ?? 0).toBeGreaterThan(small.targetSubtasksPerStage ?? 0);
  });

  it('课次 ≥ 1 且时长充裕 ⇒ 不被一节课锚钳制（capability 保持长路径）', () => {
    const h = derivePlanningHints(null, null, null, null, [], { totalSessions: 20, sessionsLengthMin: 60 }, null, null, null);
    expect(h.milestoneRange[1]).toBeGreaterThan(2);
  });
});

describe('一次时长默认值（课次锚的必要配件）', () => {
  it('课次存在但一次时长缺失 ⇒ 用默认 40 分钟，锚仍生效（不退化成模具）', () => {
    const withDefault = derivePlanningHints(null, null, null, null, ['a', 'b', 'c', 'd'], { totalSessions: 6 }, null, null, null);
    const explicit = derivePlanningHints(null, null, null, null, ['a', 'b', 'c', 'd'], { totalSessions: 6, sessionsLengthMin: 40 }, null, null, null);
    expect(withDefault.targetSubtasksPerStage).toEqual(explicit.targetSubtasksPerStage);
    expect(withDefault.targetSubtasksPerStage ?? 0).toBeGreaterThan(0);
  });
  it('无课次时不受默认值影响（保持现状）', () => {
    const h = derivePlanningHints(null, null, RICH_TIME_BUDGET, 'per_week', [], { ...RICH_TIME_DIMENSIONS }, null, null, null);
    expect(h.milestoneRange[1]).toBeGreaterThan(2);
  });
});


describe('hints 硬执行（stage 产出按上界裁剪）', () => {
  it('任务数超上界 ⇒ 裁到上界（实测 hints=[2,2] 时模型给 5 任务/段）', () => {
    const tasks = [1, 2, 3, 4, 5].map((i) => ({ title: `t${i}`, estimatedMinutes: 45 }));
    const out = clampStageTasksToHints(tasks, { subtasksPerStageRange: [2, 2], subtaskMinutesRange: [30, 90] });
    expect(out.length).toBe(2);
  });
  it('单任务分钟超上界 ⇒ 钳到上界', () => {
    const out = clampStageTasksToHints([{ estimatedMinutes: 300 }], { subtaskMinutesRange: [1, 15] });
    expect(out[0].estimatedMinutes).toBe(15);
  });
  it('未超界不动（不抬升下限——给少是可逆的）', () => {
    const tasks = [{ estimatedMinutes: 10 }];
    expect(clampStageTasksToHints(tasks, { subtasksPerStageRange: [2, 5], subtaskMinutesRange: [30, 90] })).toBe(tasks);
  });
  it('subject 教材路径 skipCountCap：不按时间上界裁任务（覆盖优先），分钟上界照旧', () => {
    const tasks = [1, 2, 3, 4, 5, 6].map((i) => ({ title: `t${i}`, estimatedMinutes: 45 }));
    const out = clampStageTasksToHints(
      tasks,
      { subtasksPerStageRange: [2, 4], subtaskMinutesRange: [30, 40] },
      { skipCountCap: true },
    );
    expect(out.length).toBe(6);
    expect(out[0].estimatedMinutes).toBe(40);
  });
  it('无 hints 时不动', () => {
    const tasks = [{ estimatedMinutes: 999 }];
    expect(clampStageTasksToHints(tasks, null)).toBe(tasks);
  });
});

describe('Goal understanding → triage hint（生产接线）', () => {
  it('oneoff_operation × once → 不可迁移 + 一次性', () => {
    expect(deriveTriageHint({
      primary_block_type: 'oneoff_operation',
      recurrence: 'once',
      block_type_evidence: '只想学会把表格另存为 PDF',
    })).toEqual({
      transferable: false,
      recurrence: 'once',
      evidence: '只想学会把表格另存为 PDF',
    });
  });

  it('capability → 可迁移；recurring 保留', () => {
    expect(deriveTriageHint({ primary_block_type: 'capability', recurrence: 'recurring' }))
      .toEqual({ transferable: true, recurrence: 'recurring' });
  });

  it('Goal 实际用 oneoff 词表也能识别', () => {
    expect(deriveTriageHint({ primary_block_type: 'oneoff_operation', recurrence: 'oneoff' }))
      .toEqual({ transferable: false, recurrence: 'oneoff' });
  });

  it('缺字段/非法值 → null（不猜、不改变下游行为）', () => {
    expect(deriveTriageHint(null)).toBeNull();
    expect(deriveTriageHint({})).toBeNull();
    expect(deriveTriageHint({ primary_block_type: 'unknown', recurrence: 'sometimes' })).toBeNull();
  });

  it('派生的 hint 喂给 derivePlanningHints 会真正压到一节课量级', () => {
    const triage = deriveTriageHint({ primary_block_type: 'oneoff_operation', recurrence: 'oneoff' });
    const h = hintsWith(triage);
    expect(h.targetMilestones ?? 0).toBeLessThanOrEqual(2);
    expect(worstMinutes(h)).toBeLessThanOrEqual(60);
  });
});
