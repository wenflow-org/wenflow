import { inferMaxWeeksFromTimeHorizon, derivePlanningHints, derivePlannedOutline, buildFramedNormalizedInput, orderStageTasksByTopology, remapStageTaskReferences } from '../path-planning-hints';
import { paceSignalRangeConfig } from '../../../config/pedagogy.config';

/**
 * 2026-11-24 契约收窄：key_stages 只是方向切口，预览不再承诺阶段数；
 * 实际阶段数由 Path 按认知盲区收敛。预览仍给内容边界（scope → milestoneRange）。
 */
describe('derivePlannedOutline（方向切口，不再承诺阶段数）', () => {
  it('4 条方向 + scope_size=small → 不建议精确阶段数，方向原样保留', () => {
    const result = derivePlannedOutline({
      key_stages: ['环境搭建与基础认知', 'Python 操作 Excel 核心技能', '周报自动化脚本开发与调试', '流程优化与异常处理'],
      scope_size: 'small',
    });
    expect(result.plannedMilestones).toBeNull();
    expect(result.stages).toHaveLength(4);
    // small 下界 1（2026-12-05）：方向数 4 ≥3 仍按方向数给内部建议值，区间为 [min(1,4), max(3,4)]
    expect(result.milestoneRange).toEqual([1, 4]);
  });

  it('scope 与方向自洽时不缩水（medium + 4 条方向 → 方向保留 4 条）', () => {
    const result = derivePlannedOutline({
      key_stages: ['一', '二', '三', '四'],
      scope_size: 'medium',
    });
    expect(result.plannedMilestones).toBeNull();
    expect(result.stages).toHaveLength(4);
    expect(result.milestoneRange).toEqual([3, 5]);
  });

  it('缺 scope_size 时仍不承诺精确数，给自然范围', () => {
    expect(derivePlannedOutline({ key_stages: ['一'] }).plannedMilestones).toBeNull();
    // 单条方向不被下界顶成 3 站（2026-12-05）：区间下界取 min(3, 方向数)
    expect(derivePlannedOutline({ key_stages: ['一'] }).milestoneRange).toEqual([1, 6]);
    expect(derivePlannedOutline({ key_stages: [] }).plannedMilestones).toBeNull();
    expect(derivePlannedOutline({ key_stages: [] }).milestoneRange).toBeNull();
  });

  it('单点概念的一站方案：各体量档的区间下界都放到 1（允许 1 阶段）', () => {
    expect(derivePlannedOutline({ key_stages: ['只攻 p-π 共轭判别'], scope_size: 'micro' }).milestoneRange).toEqual([1, 2]);
    expect(derivePlannedOutline({ key_stages: ['只攻 p-π 共轭判别'], scope_size: 'small' }).milestoneRange).toEqual([1, 3]);
    expect(derivePlannedOutline({ key_stages: ['只攻 p-π 共轭判别'], scope_size: 'medium' }).milestoneRange).toEqual([1, 5]);
    expect(derivePlannedOutline({ key_stages: ['只攻 p-π 共轭判别'], scope_size: 'large' }).milestoneRange).toEqual([1, 8]);
  });

  it('不再正则剔除「操作性阶段」：原样保留（方案乙——交给 LLM 判断）', () => {
    const result = derivePlannedOutline({
      key_stages: ['环境搭建', '4. 梳理本周任务清单', '脚本开发'],
      scope_size: 'medium',
    });
    // 旧行为按动词前缀黑名单删掉"梳理…"，还会误删"学习/设计/分析…"开头的真阶段（实测删过"设计…固定动作"）
    expect(result.stages).toEqual(['环境搭建', '4. 梳理本周任务清单', '脚本开发']);
    expect(result.plannedMilestones).toBeNull();
    expect(result.milestoneRange).toEqual([3, 5]);
  });

  it('兼容 camelCase 键（handoff 形态）', () => {
    const result = derivePlannedOutline({ keyStages: ['一', '二', '三'], scopeSize: 'small' });
    expect(result.plannedMilestones).toBeNull();
    expect(result.stages).toHaveLength(3);
  });

  it('非对象输入安全返回', () => {
    expect(derivePlannedOutline(null)).toEqual({ plannedMilestones: null, milestoneRange: null, stages: [] });
  });
});

describe('体量与节奏分轴（A′）：scope 只给内容边界，方向数不承诺阶段数', () => {
  it('small + 5 条方向 → 不建议精确阶段数', () => {
    expect(derivePlannedOutline({ key_stages: ['一', '二', '三', '四', '五'], scope_size: 'small' }).plannedMilestones).toBeNull();
  });

  it('紧节奏（compact）不再砍已确认阶段：small + 4 段 → 4（2026-11-23 契约优先）', () => {
    const hints = derivePlanningHints('1天', null, null, null, ['一', '二', '三', '四'], null, 'small');
    expect(hints.paceSignal).toBe('compact');
    // key_stages 是用户确认过的契约，节奏只影响单课/任务密度，不静默删站
    expect(hints.targetMilestones).toBe(4);
  });

  it('宽松节奏（extended）允许铺开：small + 6 段 → 6', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['一', '二', '三', '四', '五', '六'], null, 'small');
    expect(hints.paceSignal).toBe('extended');
    expect(hints.targetMilestones).toBe(6); // cap = min(8, max(scope 3, pace 8)) = 8
  });

  it('micro：floor 来自 scope（1），不会被无条件抬到 2', () => {
    expect(derivePlanningHints(null, null, null, null, ['一'], null, 'micro').targetMilestones).toBe(1);
  });

  it('无 scope 时按内容区间下界给内部建议值', () => {
    expect(derivePlanningHints(null, null, null, null, ['一', '二', '三'], null, null).targetMilestones).toBe(3);
    expect(derivePlanningHints(null, null, null, null, [], null, null).targetMilestones).toBe(3);
  });

  it('方向数 <3 时建议值 = 方向数，不再被档位下界顶高（2026-12-05 松绑）', () => {
    const one = derivePlanningHints(null, null, null, null, ['一'], null, 'small');
    expect(one.targetMilestones).toBe(1);
    expect(one.milestoneRange).toEqual([1, 3]);
    const two = derivePlanningHints(null, null, null, null, ['一', '二'], null, 'medium');
    expect(two.targetMilestones).toBe(2);
    expect(two.milestoneRange).toEqual([2, 5]);
  });
});

describe('inferMaxWeeksFromTimeHorizon（自由文本周数兜底）', () => {
  const cases: Array<{ input: string | null; expected: number | null; label: string }> = [
    { input: null, expected: null, label: 'null' },
    { input: '   ', expected: null, label: '空白' },
    { input: 'null', expected: null, label: '字面null字符串→null' },
    { input: 'undefined', expected: null, label: '字面undefined字符串→null' },
    { input: '三个月', expected: 12.9, label: '三个月→12.9周' },
    { input: '半年', expected: 26, label: '半年→26周' },
    { input: '一年', expected: 52, label: '一年→52周' },
    { input: '3个月', expected: 12.9, label: '3个月→12.9周' },
    { input: '两周', expected: 2, label: '两周→2周' },
    { input: '三个星期', expected: 3, label: '三个星期→3周' },
    { input: '四天', expected: 4 / 7, label: '四天→0.57周' },
    { input: '两三天', expected: 3 / 7, label: '两三天→0.43周（按3天）' },
    { input: '下周复诊前，剩四天', expected: 4 / 7, label: '下周复诊剩四天→0.57周' },
    { input: '明天早上就要交', expected: 1, label: '明天早上就要交→1周' },
    { input: '下周五上午', expected: 1, label: '下周五上午→1周（截止信号）' },
    { input: '周五见', expected: null, label: '周五是weekday不是5周→null' },
    { input: '上半年（1月到6月）', expected: 4.3, label: '上半年1到6月→4.3周（按1月）' },
    { input: '有空就剪，灵感来了能到半夜', expected: null, label: '无时间信号→null' },
    { input: '周末', expected: 1, label: '仅"周末"→1周（短周期信号）' },
  ];


  // #87：日历日期不能被读成「N 个月」（"12月15日" 曾 = 12 个月 = 51.6 周）
  const dateCases: Array<{ input: string; now: string; expected: number; label: string }> = [
    { input: '12月15日', now: '2026-10-17T00:00:00', expected: 8.6, label: '"12月15日"→约 8.6 周（不是 12 个月）' },
    { input: '2027年1月10日', now: '2026-10-17T00:00:00', expected: 12.3, label: '"2027年1月10日"→约 12.3 周（不是 1 个月）' },
    { input: '明年1月10号前', now: '2026-10-17T00:00:00', expected: 12.3, label: '"明年1月10号前"→按下一次 1/10' },
  ];

  it.each(dateCases)('$label', ({ input, now, expected }) => {
    const actual = inferMaxWeeksFromTimeHorizon(input, new Date(now));
    expect(actual).not.toBeNull();
    expect(actual).toBeCloseTo(expected, 1);
  });

  it('显式年份已过 → 没有可用跨度', () => {
    expect(inferMaxWeeksFromTimeHorizon('2020年1月10日', new Date('2026-10-17T00:00:00'))).toBeNull();
  });

  it.each(cases)('$label', ({ input, expected }) => {
    const actual = inferMaxWeeksFromTimeHorizon(input);
    if (expected === null) {
      expect(actual).toBeNull();
    } else {
      expect(actual).not.toBeNull();
      expect(actual).toBeCloseTo(expected, 1);
    }
  });
});

describe('derivePlanningHints maxWeeks 兜底链路', () => {
  it('timeDimensions 缺失时用自由文本钳制紧迫场景', () => {
    const hints = derivePlanningHints('下周复诊前，剩四天', '晚上量一次', '每晚10分钟', 'per_day', []);
    // 0.57 周 × 1.2 → ceil = 1，不再回退 extended 的 24
    expect(hints.maxWeeks).toBe(1);
  });

  it('自由文本无时间信号时兜底 standard（不再默认 extended）', () => {
    const hints = derivePlanningHints('有空就剪，灵感来了能到半夜', null, null, null, []);
    expect(hints.maxWeeks).toBe(8);
  });

  it('timeDimensions.totalWeeks 优先于自由文本', () => {
    const hints = derivePlanningHints(
      '三个月', '每周两次', '每周两次', 'per_week',
      [],
      { totalWeeks: 12, estimatedHours: null, sessionsPerWeek: null, sessionsLengthMin: null }
    );
    expect(hints.maxWeeks).toBe(Math.min(52, Math.max(1, Math.ceil(12 * 1.2)))); // 15
  });
});

describe('inferPaceSignal（节奏档兜底：未命中映射表时按周数分档，不再一律 extended）', () => {
  it('两周 / 一个月 → standard（不再 extended）', () => {
    expect(derivePlanningHints('两周', null, null, null, []).paceSignal).toBe('standard');
    expect(derivePlanningHints('一个月', null, null, null, []).paceSignal).toBe('standard');
  });
  it('三个月 / 半年 → extended', () => {
    expect(derivePlanningHints('三个月', null, null, null, []).paceSignal).toBe('extended');
    expect(derivePlanningHints('半年', null, null, null, []).paceSignal).toBe('extended');
  });
  it('null / 未明确 → standard（不再 extended）', () => {
    expect(derivePlanningHints(null, null, null, null, []).paceSignal).toBe('standard');
    expect(derivePlanningHints('未明确', null, null, null, []).paceSignal).toBe('standard');
  });
  it('半天 / 1天 → compact（映射表优先，不变）', () => {
    expect(derivePlanningHints('半天', null, null, null, []).paceSignal).toBe('compact');
    expect(derivePlanningHints('1天', null, null, null, []).paceSignal).toBe('compact');
  });
  it('下周复诊前，剩四天 → compact（短周期）', () => {
    expect(derivePlanningHints('下周复诊前，剩四天', null, null, null, []).paceSignal).toBe('compact');
  });
});

describe('scope_size（问题规模钳制里程碑数）', () => {
  it('micro 是定义类（1-2 段）：建议值夹到 2，区间 [1,2]', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['S1', 'S2', 'S3', 'S4', 'S5'], null, 'micro');
    expect(hints.targetMilestones).toBe(2);
    expect(hints.milestoneRange).toEqual([1, 2]);
    expect(hints.scopeSize).toBe('micro');
  });
  it('small 允许被 pace 放宽（extended）：keyStages 5 → 5（不再被 scopeCap=3 砍到 3）', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['S1', 'S2', 'S3', 'S4', 'S5'], null, 'small');
    expect(hints.targetMilestones).toBe(5); // cap = min(8, max(scope 3, pace extended 8)) = 8
  });
  it('medium 允许到 5：keyStages 给 5 个保留 5', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['S1', 'S2', 'S3', 'S4', 'S5'], null, 'medium');
    expect(hints.targetMilestones).toBe(5);
  });
  it('large 允许到 8：keyStages 给 8 个保留 8', () => {
    const hints = derivePlanningHints('三个月', null, null, null, Array.from({ length: 8 }, (_, i) => `S${i}`), null, 'large');
    expect(hints.targetMilestones).toBe(8);
  });
  it('无 scope_size 时回退旧行为（keyStages 直接 clamp 2-8）', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['S1', 'S2', 'S3', 'S4', 'S5'], null, null);
    expect(hints.targetMilestones).toBe(5);
    expect(hints.scopeSize).toBeNull();
  });
  it('scope_size 改变 subtasksPerStageRange：micro 的每阶段任务数下界为 1（2026-12-05 起 1 阶段 1–2 节合法）', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['S1', 'S2'], null, 'micro');
    // 无学时信号：取体量档下界 1（不再硬抬到 2）；该值不进提示词、不裁课数
    expect(hints.targetSubtasksPerStage).toBe(1);
    expect(hints.subtasksPerStageRange).toEqual([1, 3]);
  });
  it('small 的每阶段任务数下界同样为 1', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['S1', 'S2'], null, 'small');
    expect(hints.targetSubtasksPerStage).toBe(1);
    expect(hints.subtasksPerStageRange).toEqual([1, 6]); // 上界取 max(scope small 3, pace extended 6)
  });
});

describe('targetMilestones 降级为建议值 + milestoneRange 为权威区间（方案乙）', () => {
  it('keyStages 数作为内部建议值；内容边界给区间', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['S1', 'S2', 'S3']);
    expect(hints.targetMilestones).toBe(3);
    expect(hints.milestoneRange).toEqual([3, 6]); // 无 scope：自然范围 3-6
  });

  it('keyStages 缺失时内部建议值取内容区间下界，区间仍给边界', () => {
    const hints = derivePlanningHints('三个月', null, null, null, [], null);
    expect(hints.targetMilestones).toBe(3);
    expect(hints.milestoneRange).toEqual([3, 6]);
  });

  it('单条方向不再抬成三点建议值；≥3 条只受硬顶 8 兜底', () => {
    const low = derivePlanningHints(null, null, null, null, ['S1']);
    expect(low.targetMilestones).toBe(1);
    expect(low.milestoneRange).toEqual([1, 6]); // 下界 = min(自然范围 3, 方向数 1)
    const mid = derivePlanningHints(null, null, null, null, Array.from({ length: 12 }, (_, i) => `S${i}`));
    expect(mid.targetMilestones).toBe(8);
    const wide = derivePlanningHints('三个月', null, null, null, Array.from({ length: 12 }, (_, i) => `S${i}`));
    expect(wide.targetMilestones).toBe(8);
  });
});

describe('targetSubtasksPerStage（每阶段任务数，总学时/里程碑数推导 + 兜底）', () => {
  it('有 estimatedHours 与 keyStages 时推导每阶段任务数，range 同步精确化', () => {
    // 12h 总学时 / 3 里程碑 / 每任务 1h → 4 个/阶段
    const hints = derivePlanningHints(
      '三个月', null, null, null, ['S1', 'S2', 'S3'],
      { totalWeeks: 12, estimatedHours: 12, sessionsPerWeek: null, sessionsLengthMin: null }
    );
    expect(hints.targetSubtasksPerStage).toBe(4);
    // 2026-09-28 去等分：单点 [4,4] 改为锚 ±3 带（各阶段按自身学时占比在带内定数；下限 1）
    expect(hints.subtasksPerStageRange).toEqual([1, 6]);
  });

  it('estimatedHours 缺失但频率信息完整时由 totalWeeks×sessionsPerWeek×分钟/60 推算总学时', () => {
    // 4周 × 2次/周 × 60分钟 = 8h 总学时 / 4里程碑 = 2 个/阶段
    const hints = derivePlanningHints(
      null, null, null, null, ['S1', 'S2', 'S3', 'S4'],
      { totalWeeks: 4, estimatedHours: null, sessionsPerWeek: 2, sessionsLengthMin: 60 }
    );
    expect(hints.targetSubtasksPerStage).toBe(2);
    // 去等分带（锚 2 → [1,5]，下限 1）
    expect(hints.subtasksPerStageRange).toEqual([1, 5]);
  });

  it('estimatedHours 与频率都缺失时用 pace 档位下限兜底（不再 null）', () => {
    const hints = derivePlanningHints('三个月', null, null, null, ['S1', 'S2', 'S3'], null);
    // extended subtasksPerStageRange=[4,6]，兜底目标取下限 4；区间保留 [4,6] 不再塌成单点
    expect(hints.targetSubtasksPerStage).toBe(4);
    expect(hints.subtasksPerStageRange).toEqual([4, 6]);
  });

  it('每阶段任务数超范围时触发大预算扩容（2026-09-27）：30h 预算不再被 5 任务×1h 压成 15h', () => {
    // 旧口径：30h/3 里程碑/1h → 10，被 standard 上限 5 夹住 ⇒ 全路径只承载 15h（收缩 50%）。
    // 2026-09-27 口径：扩容同时抬任务数（→7）与分钟上界（→128）。
    // 2026-09-28 粒度修正：分钟上界不再膨胀（单课 ≤ 会话/默认档 90min——50×82min 教训：
    // 单课超用户单次可用时间 = 一节课一天上不完）；预算缺口由课数吸收（上界 10→14）。
    // 30h/3 段：needed=ceil(600/90)=7 → range [3,7]，结构容量 3×7×90min=31.5h ≥ 30h，守恒由课数达成。
    const high = derivePlanningHints(
      null, null, null, null, ['S1', 'S2', 'S3'],
      { totalWeeks: null, estimatedHours: 30, sessionsPerWeek: null, sessionsLengthMin: null }
    );
    expect(high.targetSubtasksPerStage).toBe(7);
    expect(high.subtasksPerStageRange).toEqual([4, 7]);
    expect(high.subtaskMinutesRange[1]).toBeLessThanOrEqual(90);
    expect(high.targetTotalHours).toBe(30);
    // 1.4h / 4 里程碑 → 0.35 → 取下限 1（2026-12-05 起不再硬抬到 2：一节课量级就是 1 节）
    const low = derivePlanningHints(
      null, null, null, null, ['S1', 'S2', 'S3', 'S4'],
      { totalWeeks: null, estimatedHours: 1.4, sessionsPerWeek: null, sessionsLengthMin: null }
    );
    expect(low.targetSubtasksPerStage).toBe(1);
  });

  it('perStageFromHours 上界被 pace 夹住（small + extended）：16h/3≈5 → 5', () => {
    const hints = derivePlanningHints(
      '三个月', null, null, null, ['S1', 'S2', 'S3'],
      { totalWeeks: 2, estimatedHours: 16, sessionsPerWeek: 6, sessionsLengthMin: 60 },
      'small'
    );
    // A″：上界取 max(scope small 3, pace extended 6) = 6，故 16h/3≈5 不再被 scope 的 3 砍到 3；仍受 6 夹住
    expect(hints.targetSubtasksPerStage).toBe(5);
    // 去等分带（锚 5 → [2,8] 被 cap 6 夹住）
    expect(hints.subtasksPerStageRange).toEqual([2, 6]);
  });

  it('keyStages 缺失时内部目标取内容下界，targetSubtasksPerStage 仍按结构推导', () => {
    const hints = derivePlanningHints('三个月', null, null, null, [], null);
    expect(hints.targetSubtasksPerStage).toBe(4);
    expect(hints.subtasksPerStageRange).toEqual(paceSignalRangeConfig.extended.subtasksPerStageRange);
  });
});

/**
 * 每阶段任务数的内部建议值（2026-12-05 口径）：下限为 1。
 * 历史：这里曾把「落到 1」当缺陷修成硬下限 2——那正是小目标被凑成 2 节的来源之一。
 * 现在「1 阶段 1–2 节」是合法形态：micro/小体量取体量档下界 1，无信号时才用 pace 档下界。
 * 该值不进提示词、不裁课数，只剩 exam 路径的补课判据一个行为出口（对 <2 的锚本就不触发）。
 */
describe('每阶段任务数下限：micro 允许 1，无信号时仍取 pace 档下界', () => {
  it('scope=micro 且 estimatedHours 缺失 → targetSubtasksPerStage = 1 且落在返回区间内', () => {
    const micro = derivePlanningHints('三个月', null, null, null, ['S1', 'S2'], null, 'micro');
    expect(micro.targetSubtasksPerStage).toBe(1);
    expect(micro.subtasksPerStageRange[0]).toBeLessThanOrEqual(micro.targetSubtasksPerStage as number);
    expect(micro.subtasksPerStageRange[1]).toBeGreaterThanOrEqual(micro.targetSubtasksPerStage as number);
    expect(micro.subtasksPerStageRange).toEqual([1, 3]);
  });

  it('无 scope 且学时/频率都缺失 → 目标取 pace 档下界（standard 3），区间不塌成单点', () => {
    const hints = derivePlanningHints(null, null, null, null, ['S1', 'S2', 'S3'], null);
    expect(hints.targetSubtasksPerStage).toBe(3);
    expect(hints.subtasksPerStageRange[0]).toBeLessThanOrEqual(hints.targetSubtasksPerStage as number);
    expect(hints.subtasksPerStageRange[1]).toBeGreaterThanOrEqual(hints.targetSubtasksPerStage as number);
    expect(hints.subtasksPerStageRange).toEqual([3, 5]);
  });

  it('estimatedHours 存在时每阶段任务数仍精确化；里程碑区间按方案乙给边界', () => {
    const hints = derivePlanningHints(
      '三个月', null, null, null, ['S1', 'S2', 'S3'],
      { totalWeeks: 12, estimatedHours: 12, sessionsPerWeek: null, sessionsLengthMin: null }
    );
    expect(hints.targetSubtasksPerStage).toBe(4);
    // 去等分带（锚 4 → [1,7] 被 cap 6 夹住）
    expect(hints.subtasksPerStageRange).toEqual([1, 6]);
    expect(hints.milestoneRange).toEqual([3, 6]);
    expect(hints.maxWeeks).toBe(15);
  });
});

describe('可选负荷画像 learnerLoadProfile（加性参数，不传零差异）', () => {
  it('极低耐受 → 只收紧**资源**（单任务分钟/任务密度）；里程碑数与周期不受认知负荷影响', () => {
    const tightened = derivePlanningHints(
      '三个月', null, null, null, ['S1', 'S2', 'S3'], null, 'medium',
      { availableTime: null, loadTolerance: '信息一多就容易乱，三步以上就放弃' }
    );
    // 2026-09-21：认知负荷退出里程碑数（结构归 LLM 与学习证据）——边界只由 scope 给。
    expect(tightened.targetMilestones).toBe(3);
    expect(tightened.milestoneRange).toEqual([3, 5]); // scope=medium 内容边界
    expect(tightened.milestoneRange[0]).not.toBe(tightened.milestoneRange[1]);
    expect(tightened.subtaskMinutesRange).toEqual([30, 45]);
    // 2026-12-09：maxWeeks 的「≤2 周」收紧已撤（该键不进入提示词、全仓无读取方）
    expect(tightened.maxWeeks).toBe(derivePlanningHints(
      '三个月', null, null, null, ['S1', 'S2', 'S3'], null, 'medium', null
    ).maxWeeks);
    // medium 下界本就是 3；低耐受把上界从 5 收到 3（任务密度属"强度"，仍由负荷管）
    expect(tightened.subtasksPerStageRange).toEqual([3, 3]);
    expect(tightened.targetSubtasksPerStage).toBe(3);
  });

  it('minimal 时间 × 大体量：只收紧单课分钟，不把 8 小时/4 阶段压成一节课', () => {
    const stages = ['精神分析', '行为主义', '认知', '人本'];
    const hints = derivePlanningHints(
      '自由学习', '15分钟', null, null, stages,
      { objectiveScopeHours: 8, sessionsLengthMin: 15, timeModelVersion: 2 },
      '[技能模块] 四个流派各需独立机制学习，合计约 8 小时',
      { availableTime: 'minimal' },
    );
    expect(hints.milestoneRange[1]).toBeGreaterThanOrEqual(4);
    expect(hints.targetMilestones).toBeGreaterThanOrEqual(4);
    expect(hints.targetTotalHours).toBeGreaterThanOrEqual(7.5);
    expect(hints.subtaskMinutesRange[1]).toBeLessThanOrEqual(25);
  });

  it('availableTime=minimal 但没有客观体量证据：只收紧单次分钟，不砍阶段数（2026-12-09 修正）', () => {
    const stages = ['S1', 'S2', 'S3', 'S4', 'S5'];
    const base = derivePlanningHints('三个月', null, null, null, stages, null, null, null);
    const minimal = derivePlanningHints('三个月', null, null, null, stages, null, null, { availableTime: 'minimal' });
    // 未知体量 ≠ 一节课：结构保持中性，阶段数仍按内容/方向走
    expect(minimal.milestoneRange).toEqual(base.milestoneRange);
    expect(minimal.targetMilestones).toBe(base.targetMilestones);
    // 时间紧只收紧单次分钟（≤25）；周期不再单独收紧（2026-12-09 撤掉 maxWeeks≤2）
    expect(minimal.subtaskMinutesRange[1]).toBeLessThanOrEqual(25);
    expect(minimal.maxWeeks).toBe(base.maxWeeks);
    // 认知负荷（低耐受）单独：里程碑数保持中性，结构归 LLM 与学习证据
    const toleranceOnly = derivePlanningHints('三个月', null, null, null, stages, null, null, { availableTime: null, loadTolerance: '信息一多就容易乱' });
    expect(toleranceOnly.milestoneRange).toEqual(base.milestoneRange);
    expect(toleranceOnly.targetMilestones).toBe(base.targetMilestones);
  });

  it('minimal + 客观体量 ≤1h：仍收到一节课量级 [1,2]（正向证据驱动）', () => {
    const hints = derivePlanningHints(
      '自由学习', '15分钟', null, null, ['S1', 'S2', 'S3'],
      { objectiveScopeHours: 0.8, sessionsLengthMin: 15, timeModelVersion: 2 },
      '[技能模块] 一次坐下能收口的小任务',
      { availableTime: 'minimal' },
    );
    expect(hints.milestoneRange).toEqual([1, 2]);
    expect(hints.subtaskMinutesRange[1]).toBeLessThanOrEqual(15);
  });

  it('minimal + [技能模块] + 4 个 keyStages（objectiveScopeHours 未知）：不塌成一节课', () => {
    // 复现 2026-12-09 的 6 次 PATH_PLANNING_MILESTONE_COUNT_OUT_OF_RANGE：
    // 虚拟学习者 availableTime=minimal、goal 标 [技能模块]、4 个 keyStages、无客观体量。
    const hints = derivePlanningHints(
      null, null, null, null,
      ['看懂查询骨架', '三表连接', '分组与聚合', '真实列名改写'],
      null,
      '[技能模块] 聚焦 SQL 查询的读懂与改写',
      { availableTime: 'minimal' },
    );
    expect(hints.milestoneRange[1]).toBeGreaterThanOrEqual(4);
    expect(hints.targetMilestones).toBe(4);

    // 3 个 keyStages 走 [技能模块] 的硬上界 [2,3]（竞业/英语口语两例）
    const three = derivePlanningHints(
      null, null, null, null, ['条款边界', '违约金情形', '联动识别'], null,
      '[技能模块] 聚焦离职环节的竞业限制与违约金', { availableTime: 'minimal' },
    );
    expect(three.milestoneRange).toEqual([2, 3]);
    expect(three.targetMilestones).toBe(3);
  });

  it('碎片化节奏（per_day）在传入负荷画像时也收紧任务密度（周期不再收紧）', () => {
    const withoutCadence = derivePlanningHints(
      '三个月', null, null, null, ['S1', 'S2', 'S3'], null, 'medium',
      { availableTime: 'moderate' }
    );
    const withCadence = derivePlanningHints(
      '三个月', null, null, 'per_day', ['S1', 'S2', 'S3'], null, 'medium',
      { availableTime: 'moderate' }
    );
    expect(withoutCadence.maxWeeks).toBe(16); // moderate + 无 cadence：仅按三个月推断（12.9×1.2→16）
    // 2026-12-09：maxWeeks≤2 已撤（该键不进提示词、无读取方），收紧只体现在资源侧
    expect(withCadence.maxWeeks).toBe(16);
    expect(withCadence.subtaskMinutesRange[1]).toBeLessThanOrEqual(45);
  });

  it('不传 learnerLoadProfile 与传入非紧画像逐字段一致（加性参数零差异）', () => {
    const without = derivePlanningHints('三个月', null, null, null, ['S1', 'S2', 'S3'], null, 'medium');
    const nonTight = derivePlanningHints(
      '三个月', null, null, null, ['S1', 'S2', 'S3'], null, 'medium',
      { availableTime: 'abundant', loadTolerance: '较高，能长时间专注' }
    );
    expect(nonTight).toEqual(without);
    // 非紧画像也不改变 defect-1 修复后的兜底结果
    expect(without.targetSubtasksPerStage).toBe(3);
    expect(without.subtasksPerStageRange).toEqual([3, 6]); // A″：上界取 max(scope medium 5, pace extended 6)
  });
});

describe('buildFramedNormalizedInput：currentBaseline.level 归一为契约枚举（修 2）', () => {
  const levelOf = (input: Parameters<typeof buildFramedNormalizedInput>[0]) =>
    buildFramedNormalizedInput(input).learnerProfile.currentBaseline.level;

  it('明确水平词 → 对应枚举', () => {
    expect(levelOf({ learnerProfile: { currentBaseline: { level: '零基础' } } })).toBe('beginner');
    expect(levelOf({ learnerProfile: { currentBaseline: { level: '新手' } } })).toBe('beginner');
    expect(levelOf({ learnerProfile: { currentBaseline: { level: '中级' } } })).toBe('intermediate');
    expect(levelOf({ learnerProfile: { currentBaseline: { level: '熟练' } } })).toBe('advanced');
    expect(levelOf({ learnerProfile: { currentBaseline: { level: 'BEGINNER' } } })).toBe('beginner');
  });

  it('缺失 / 长句自述 → unknown（不再把「缺失」等同 beginner）', () => {
    expect(levelOf({ learnerProfile: {} })).toBe('unknown');
    expect(levelOf({ learnerProfile: { currentBaseline: {} } })).toBe('unknown');
    expect(
      levelOf({
        learnerProfile: {
          currentBaseline: { level: '非零基础：护理本科、ICU 临床十几年，具备医药卫生专业背景' },
        },
      })
    ).toBe('unknown');
  });
});

describe('derivePlanningHints：紧预算同时收紧建议值与区间上界（修 3 + 方案乙）', () => {
  it('medium + 紧预算（per_day 20 分钟）→ 上界被收紧', () => {
    const tight = derivePlanningHints(null, null, '每天20分钟', 'per_day', ['一', '二', '三', '四', '五'], null, 'medium');
    expect(tight.targetMilestones).toBe(4);
    expect(tight.milestoneRange).toEqual([2, 4]);
  });

  it('紧预算不再把小目标顶成 ≥2 阶段 × ≥2 节（2026-12-05：下限随档位降到 1）', () => {
    const micro = derivePlanningHints(null, null, '每天15分钟', 'per_day', ['只攻共轭判别'], null, 'micro');
    expect(micro.targetMilestones).toBe(1);
    expect(micro.milestoneRange).toEqual([1, 2]);
    expect(micro.subtasksPerStageRange).toEqual([1, 2]);
    const small = derivePlanningHints(null, null, '每天15分钟', 'per_day', ['只攻共轭判别'], null, 'small');
    expect(small.targetMilestones).toBe(1);
    expect(small.milestoneRange[0]).toBe(1);
    // 下界 1；上界仍按「max(scope, pace) 再减 1」收紧（standard 档 5 → 4）
    expect(small.subtasksPerStageRange[0]).toBe(1);
    expect(small.subtasksPerStageRange[1]).toBe(4);
  });

  it('非紧预算不受影响（medium 5 段 → 5）', () => {
    const normal = derivePlanningHints(null, null, '每天60分钟', 'per_day', ['一', '二', '三', '四', '五'], null, 'medium');
    expect(normal.targetMilestones).toBe(5);
    expect(normal.milestoneRange).toEqual([3, 5]);
  });
});

describe('keyStages 缺失时不再用学时反推里程碑数（2026-11-24 时间降维）', () => {
  it('keyStages 空但 estimatedHours=490 → 建议值只取内容区间下界，不受学时影响', () => {
    const hints = derivePlanningHints(null, null, null, null, [], {
      totalWeeks: 10, estimatedHours: 490, sessionsPerWeek: 7, sessionsLengthMin: 420, totalSessions: 70,
    });
    // 总学时是用户自估/伪精度，不再用来反推阶段数；阶段数由内容边界与自然盲区决定。
    expect(hints.targetMilestones).toBe(3);
    expect(hints.milestoneRange).toEqual([3, 6]);
  });

  it('keyStages 空且无学时信号 → 建议值同样取内容区间下界', () => {
    const hints = derivePlanningHints(null, null, null, null, [], null);
    expect(hints.targetMilestones).toBe(3);
    expect(hints.targetHoursPerMilestone).toBeNull();
  });

  it('keyStages 存在时兜底不生效（21h + 3 个 keyStages → 仍以 keyStages 为准）', () => {
    const hints = derivePlanningHints(null, null, null, null, ['一', '二', '三'], {
      totalWeeks: 6, estimatedHours: 21, sessionsPerWeek: 7, sessionsLengthMin: 30, totalSessions: 42,
    });
    expect(hints.targetMilestones).toBe(3);
  });
});

/**
 * 「承诺为顶」（2026-10-25 方向改造 / issue #138 决策 A）：goal 层与用户谈定的节奏总量
 * （sessionsPerWeek × 单次分钟 × 总周数）是对用户的契约，不允许被「每日分钟 × 7」的
 * 兜底假设放大。实证：uqcit3l（w05）承诺「4 周每周半小时」= 2h，goal 层结构化推断
 * 正确（estimatedHours=2），但 inferredBudgetCap 按每日 30min 算出 14h，R1-d 的
 * 25% 带下限（3.5h）反把承诺抬到 3.5h → 守恒 floor 把模型合规的 2h 拉到 3.4h。
 */
describe('derivePlanningHints：承诺为顶（cadence 总量不被「按每日」假设放大）', () => {
  it('w05 场景回归：每周一次 30 分钟 × 4 周 → targetTotalHours = 2（不是 3.5）', () => {
    const hints = derivePlanningHints(
      '未明确（按「接下来4周走完一轮」假设推进）',
      '每周下班后半小时',
      '30分钟（每周一次，按原话推断）',
      null,
      ['搭最小数据口径', '算第一版周预测', '每周对照校准'],
      { totalSessions: 4, sessionsLengthMin: 30, totalWeeks: 4, sessionsPerWeek: 1, estimatedHours: 2 },
    );
    expect(hints.targetTotalHours).toBe(2);
  });

  it('每日学习者不受影响：7 次/周 × 30min × 4 周 = 14h 维持原值', () => {
    const hints = derivePlanningHints(
      '一个月', '每天半小时', '每天30分钟', 'per_day',
      ['一', '二', '三'],
      { totalSessions: 28, sessionsLengthMin: 30, totalWeeks: 4, sessionsPerWeek: 7, estimatedHours: 14 },
    );
    expect(hints.targetTotalHours).toBe(14);
  });

  it('承诺口径字段缺失时不启用钳制（模型自报总量原样透传）', () => {
    const hints = derivePlanningHints('六周', null, null, null, ['一', '二', '三'], {
      totalWeeks: 6, estimatedHours: 9, sessionsPerWeek: null, sessionsLengthMin: null,
    });
    // cadence 三元组不全 → promisedCadenceHours=null → 钳制不介入，estimatedHours 原样生效
    expect(hints.targetTotalHours).toBe(9);
  });

  it('模型自报总量偏离承诺节奏 >1.25× 时不压回（总量估计优先于 cadence 推导）', () => {
    const hints = derivePlanningHints(
      '三个月', null, null, null, ['S1', 'S2', 'S3'],
      { totalWeeks: 2, estimatedHours: 16, sessionsPerWeek: 6, sessionsLengthMin: 60 },
      'small',
    );
    // cadence 推出 12h 但模型自报 16h（>12×1.25）→ 不钳制，16h 生效（既有语义保持）
    expect(hints.targetTotalHours).toBe(16);
  });
});

/**
 * 显式课次算术不被日历下限抬高（2026-10-25 phil-sci-03 iter3 回归）。
 *
 * 实证：goal 提取 totalSessions=8、sessionsLengthMin=60（对话原话「8 层、每层一小时」）
 * ⇒ 8h 正确；但 timeHorizon「未明确」让 inferredBudgetCap 按每日分钟×7 算出 60h，
 * R1-d 的 25% 带下限把 8h 抬到 15h，路径实排 11.8h ≈ 承诺的 3 倍，全程无告警。
 */
describe('derivePlanningHints：显式课次算术不被日历下限抬高', () => {
  it('phil-sci 场景：8 次 × 60 分钟、周期未明 → 8h（不是 15h）', () => {
    const hints = derivePlanningHints(
      '未明确（明确排除一两个月集中；担心十周拖太长）',
      '大块时间才学；单次一小时没问题',
      '一小时',
      null,
      ['光电效应与双缝', '培根到休谟', '波普尔', '库恩', '四家对照', '脱稿讲清', '追问应答', '整合'],
      { totalSessions: 8, sessionsLengthMin: 60, totalWeeks: null, sessionsPerWeek: null, estimatedHours: 8 },
    );
    expect(hints.targetTotalHours).toBe(8);
  });

  it('课次算术仍受日历上限约束（不因免下限而突破现实容量）', () => {
    // 单次 60 分钟 × 100 次 = 100h，但日历只支持每天 30 分钟 × 2 周 ≈ 7h → 取上限
    const hints = derivePlanningHints(
      '两周', '每天半小时', '30分钟', 'per_day',
      ['一', '二', '三'],
      { totalSessions: 100, sessionsLengthMin: 60, totalWeeks: 2, sessionsPerWeek: 7, estimatedHours: 100 },
    );
    expect(hints.targetTotalHours).toBeLessThanOrEqual(10);
  });

  it('无课次算术时仍保留下限保护（estimatedHours 极小值被日历下限抬起）', () => {
    // 没有 totalSessions ⇒ 不走课次分支；estimatedHours=1 属被污染的荒谬小值，
    // 应被 inferredBudgetCap 的 25% 下限抬起（R1-d 原语义不被本次修改影响）
    const hints = derivePlanningHints(
      '半年', '每天半小时', '每天30分钟', 'per_day',
      ['一', '二', '三'],
      { totalSessions: null, sessionsLengthMin: null, totalWeeks: 26, sessionsPerWeek: null, estimatedHours: 1 },
    );
    expect(hints.targetTotalHours).toBeGreaterThan(1);
  });
});

/**
 * 阶段内认知动作拓扑序（2026-10-25 外部评审实证）。
 * 三处真实倒挂：py-clean S5 / eng-syntax S4 / power-train S1。
 */
describe('orderStageTasksByTopology：阶段内认知动作拓扑序', () => {
  it('py-clean S5 倒挂：refine 抢跑到 model/execute 之前 → 被压到末尾', () => {
    const tasks = [
      { type: 'refine', title: '对照手工流程确认固化脚本' },
      { type: 'model', title: '把整段收敛成脚本' },
      { type: 'execute', title: '按业务粒度分组汇总' },
      { type: 'diagnose', title: '换一月数据跑一次' },
    ];
    const out = orderStageTasksByTopology(tasks);
    const ranks = out.map((t) => t.type);
    expect(ranks[ranks.length - 1]).toBe('refine');
  });

  it('eng-syntax S4 倒挂：consolidate 抢跑到 model 之前 → 被压到末尾', () => {
    const tasks = [
      { type: 'deconstruct', title: 'a' },
      { type: 'consolidate', title: 'b' },
      { type: 'model', title: 'c' },
      { type: 'diagnose', title: 'd' },
      { type: 'execute', title: 'e' },
    ];
    const out = orderStageTasksByTopology(tasks);
    expect(out[out.length - 1].type).toBe('consolidate');
  });

  it('不动建立档与应用档的相对次序（diagnose 可能先摸现状也可能做完再诊断）', () => {
    // sql-perf S1 实证：execute → diagnose 是「先动手再定位问题」，合法，不该被翻
    const tasks = [
      { type: 'execute', title: '在真实报表上定位证据列' },
      { type: 'diagnose', title: '把 EXPLAIN 读成慢因判断' },
    ];
    const out = orderStageTasksByTopology(tasks);
    expect(out.map((t) => t.type)).toEqual(['execute', 'diagnose']);
  });

  it('power-train S1 的 acquire→execute→deconstruct→diagnose→refine 保持前四不动、refine 留末位', () => {
    const tasks = [
      { type: 'acquire', title: '换算五档区间' },
      { type: 'execute', title: '逐档踩一遍功率' },
      { type: 'deconstruct', title: '给轻松日定上限' },
      { type: 'diagnose', title: '用腿不酸与心率标恢复判据' },
      { type: 'refine', title: '排下周强度表' },
    ];
    const out = orderStageTasksByTopology(tasks);
    expect(out.map((t) => t.type)).toEqual(['acquire', 'execute', 'deconstruct', 'diagnose', 'refine']);
  });

  it('同档内保持模型给的相对顺序', () => {
    const tasks = [
      { type: 'acquire', title: 'first' },
      { type: 'deconstruct', title: 'second' },
      { type: 'diagnose', title: 'third' },
    ];
    const out = orderStageTasksByTopology(tasks);
    expect(out.map((t) => t.title)).toEqual(['first', 'second', 'third']);
  });

  it('已是正序时原样返回（零行为变化）', () => {
    const tasks = [
      { type: 'acquire' }, { type: 'deconstruct' }, { type: 'model' },
      { type: 'execute' }, { type: 'diagnose' }, { type: 'refine' }, { type: 'consolidate' },
    ];
    const out = orderStageTasksByTopology(tasks);
    expect(out.map((t) => t.type)).toEqual(['acquire', 'deconstruct', 'model', 'execute', 'diagnose', 'refine', 'consolidate']);
  });

  it('未知 type 视为建立/应用档（不压到收束档之后）', () => {
    const tasks = [{ type: 'refine' }, { type: 'weird' }, { type: 'acquire' }];
    const out = orderStageTasksByTopology(tasks);
    expect(out.map((t) => t.type)).toEqual(['weird', 'acquire', 'refine']);
  });

  it('空数组 / 单任务 / 非数组 → 原样返回', () => {
    expect(orderStageTasksByTopology([])).toEqual([]);
    const one = [{ type: 'refine' }];
    expect(orderStageTasksByTopology(one)).toBe(one);
  });
});

describe('remapStageTaskReferences：重排后同步改写「任务 N」引用', () => {
  it('sql-perf 场景：execute 提前后，原「任务 1」引用改指新位次', () => {
    const original = [
      { type: 'diagnose', description: '抄下 EXPLAIN 四列，形成慢因假设。' },
      { type: 'execute', description: '沿用任务 1 抄下的同一份 EXPLAIN，收紧判断。' },
    ];
    const ordered = orderStageTasksByTopology(original);
    // 拓扑序：diagnose(建立档) 先于 execute(应用档) → 本来就是正序，不该重排
    expect(ordered.map((t) => t.type)).toEqual(['diagnose', 'execute']);
    const remapped = remapStageTaskReferences(original, ordered);
    expect(remapped[1].description).toContain('任务 1');
  });

  it('真倒挂：refine 抢跑到 execute 前，引用改指新位次而非自指', () => {
    const original = [
      { type: 'refine', description: '复查任务 2 产出的脚本，补说明。' },
      { type: 'execute', description: '写出脚本。' },
    ];
    const ordered = orderStageTasksByTopology(original);
    expect(ordered.map((t) => t.type)).toEqual(['execute', 'refine']);
    const remapped = remapStageTaskReferences(original, ordered);
    // 原「任务 2」= execute，重排后 execute 排第 1 ⇒ refine 里的引用改成「任务 1」
    expect(remapped[1].description).toContain('任务 1');
  });

  it('引用被换到本任务位置时改写为「上一步的」，不产生新自指', () => {
    const original = [
      { type: 'refine', description: '复查任务 2 产出的脚本。' },
      { type: 'model', description: '写出脚本。' },
    ];
    const ordered = orderStageTasksByTopology(original);
    // model(应用档) 先于 refine(收束档) → 交换
    expect(ordered.map((t) => t.type)).toEqual(['model', 'refine']);
    const remapped = remapStageTaskReferences(original, ordered);
    // refine 现在第 2 位，原来引用的「任务 2」(model) 现在也是第 1 位 → 改指 1
    expect(remapped[1].description).toContain('任务 1');
  });

  it('越界编号与无编号文本原样保留', () => {
    const original = [
      { type: 'acquire', description: '看材料。' },
      { type: 'execute', description: '按任务 99 的做法执行；另见第 3 步。' },
    ];
    const ordered = orderStageTasksByTopology(original);
    const remapped = remapStageTaskReferences(original, ordered);
    expect(remapped[1].description).toContain('任务 99');
  });

  it('长度不一致时原样返回（防御）', () => {
    const a = [{ type: 'acquire', description: 'x' }];
    const b = [{ type: 'acquire', description: 'x' }, { type: 'execute', description: 'y' }];
    expect(remapStageTaskReferences(a, b)).toBe(b);
  });
});

describe('remapStageTaskReferences：相对指代随重排改写（2026-10-26 评审悖论3）', () => {
  it('被移动任务里的「上一步」改写为重排前紧邻任务的标题', () => {
    const original = [
      { type: 'execute', title: '在琴上把 Em 按到逐根发声', description: '逐根拨弦确认发声。' },
      { type: 'refine', title: '把按弦要点收拢成口令', description: '沿用上一步的按弦结果，把哪些手指最先就位写成一句口令。' },
    ];
    const ordered = orderStageTasksByTopology(original);
    // refine(收束档) 被推到 execute 之后——本例本来就是正序则不动；构造真倒挂：
    expect(ordered.map((t) => t.type)).toEqual(['execute', 'refine']);
    // 倒挂构造：refine 在前 execute 在后才会交换
    const inverted = [
      { type: 'refine', title: '把按弦要点收拢成口令', description: '沿用上一步的按弦结果，把要点写成一句口令。' },
      { type: 'execute', title: '在琴上把 Em 按到逐根发声', description: '对照上一任务的口令逐根拨弦确认发声。' },
    ];
    const orderedInverted = orderStageTasksByTopology(inverted);
    expect(orderedInverted.map((t) => t.type)).toEqual(['execute', 'refine']);
    const remapped = remapStageTaskReferences(inverted, orderedInverted);
    // refine 被移到第 2 位：重排前它在第 1 位、没有前任务 ⇒ 不改写（selfOldIndex=1 < 2）
    expect(remapped[1].description).toContain('上一步');
    // execute 被牵连位移到第 1 位：它原本在第 2 位，前任务是 refine ⇒「上一任务」改写为 refine 标题
    expect(remapped[0].description).toContain('把按弦要点收拢成口令');
    expect(remapped[0].description).not.toContain('上一任务');
  });

  it('「上一任务」同样被改写；无前任务（首位）不动', () => {
    const inverted = [
      { type: 'consolidate', title: '收拢判断卡', description: '合龙本阶段框架。' },
      { type: 'execute', title: '产出底表', description: '对照上一任务的定义填两列底表。' },
    ];
    const ordered = orderStageTasksByTopology(inverted);
    expect(ordered.map((t) => t.type)).toEqual(['execute', 'consolidate']);
    const remapped = remapStageTaskReferences(inverted, ordered);
    // execute 从第 2 位移到第 1 位？倒挂时 consolidate 在前 execute 在后，
    // 重排后 execute 第 1、consolidate 第 2。execute 原第 2 位、前任务是 consolidate。
    expect(remapped[0].description).toContain('收拢判断卡');
    expect(remapped[0].description).not.toContain('上一任务');
    // consolidate 原第 1 位（无前任务），它的文本不受相对指代改写
    expect(remapped[1].description).toBe('合龙本阶段框架。');
  });

  it('未移动的任务不做相对指代改写', () => {
    const original = [
      { type: 'acquire', title: '认谱', description: '认识六线谱。' },
      { type: 'execute', title: '爬格子', description: '沿用上一步的指位。' },
      { type: 'consolidate', title: '写卡', description: '写一张卡。' },
      { type: 'refine', title: '收口令', description: '收口令。' },
    ];
    const ordered = orderStageTasksByTopology(original);
    // 4 个任务里 consolidate(3) 在 refine(4) 前——本就正序？consolidate/refine 同收束档、相对次序不动
    const remapped = remapStageTaskReferences(original, ordered);
    expect(remapped[1].description).toBe('沿用上一步的指位。');
  });
});
