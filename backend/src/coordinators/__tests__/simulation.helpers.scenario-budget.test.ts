import { resolveScenarioBudget, buildTimeDimensionsFromBudget, mergeScenarioBudgetIntoTimeDimensions, buildLearnerBudgetLine, parseScenarioDeadline, resolveExpectPlan } from '../../modules/virtual-lab/coordinators/simulation.helpers';

/**
 * 场景卡预算锚（XIAOCHEN-REVIEW-20261002 P0-2）：
 * budget 只躺在 profile JSON ⇒ 锚链塌光，60h 预算排出 101h 且无声明。
 * 修法 = 解析 budget → 映射成 goal 层 time_dimensions 形状注入 path 生成链。
 */
describe('resolveScenarioBudget（场景卡预算解析，层级容错）', () => {
  it('从 personaSeed.scenarioCard.budget 读取（研一学生小陈的存储形状）', () => {
    const profile = {
      personaSeed: {
        scenarioCard: {
          budget: { dailyMinutes: 60, horizonDays: 60, expectedHours: 60 },
        },
      },
    };
    expect(resolveScenarioBudget(profile)).toEqual({ dailyMinutes: 60, horizonDays: 60, expectedHours: 60, deadline: null });
  });

  it('顶层 scenarioCard.budget 兜底', () => {
    const profile = { scenarioCard: { budget: { dailyMinutes: 45, horizonDays: 30, expectedHours: 22 } } };
    expect(resolveScenarioBudget(profile)).toEqual({ dailyMinutes: 45, horizonDays: 30, expectedHours: 22, deadline: null });
  });

  it('无 budget / 字段全非法时返回 null', () => {
    expect(resolveScenarioBudget({})).toBeNull();
    expect(resolveScenarioBudget({ personaSeed: { scenarioCard: {} } })).toBeNull();
    expect(resolveScenarioBudget({
      personaSeed: { scenarioCard: { budget: { dailyMinutes: 'abc', horizonDays: -5, expectedHours: null } } },
    })).toBeNull();
  });

  it('部分字段非法时保留可用的字段', () => {
    const result = resolveScenarioBudget({
      personaSeed: { scenarioCard: { budget: { dailyMinutes: 60, horizonDays: 'x', expectedHours: 60 } } },
    });
    expect(result).toEqual({ dailyMinutes: 60, horizonDays: null, expectedHours: 60, deadline: null });
  });
});

describe('buildTimeDimensionsFromBudget（预算 → time_dimensions 映射）', () => {
  it('小陈预算：60min × 60h → 60 课 × 60min，9 周', () => {
    const result = buildTimeDimensionsFromBudget({ dailyMinutes: 60, horizonDays: 60, expectedHours: 60 });
    expect(result).toEqual({
      totalSessions: 60,
      sessionsLengthMin: 60,
      sessionsLengthSource: 'explicit',
      totalWeeks: 9, // ceil(60/7)
      estimatedHours: 60,
    });
  });

  it('缺 dailyMinutes 或无法推课数时返回 null', () => {
    expect(buildTimeDimensionsFromBudget({ dailyMinutes: null, horizonDays: 30, expectedHours: 20 })).toBeNull();
  });

  it('缺 horizonDays 时 totalWeeks 为 null 但仍有课次锚', () => {
    const result = buildTimeDimensionsFromBudget({ dailyMinutes: 30, horizonDays: null, expectedHours: 10 });
    expect(result).toEqual({ totalSessions: 20, sessionsLengthMin: 30, sessionsLengthSource: 'explicit', totalWeeks: null, estimatedHours: 10 });
  });
});

describe('mergeScenarioBudgetIntoTimeDimensions（R4 体量漂移修复）', () => {
  it('objective 被 LLM 放大到 32h 时，按场景卡 3.5h 收回', () => {
    const merged = mergeScenarioBudgetIntoTimeDimensions(
      { objectiveScopeHours: 32, sessionsLengthMin: 90, deadlineDate: null },
      { dailyMinutes: 30, horizonDays: 7, expectedHours: 3.5 },
    );
    expect(merged?.objectiveScopeHours).toBe(3.5);
    expect(merged?.sessionsLengthMin).toBe(30);
    expect(merged?.totalSessions).toBe(7);
    expect(merged?.estimatedHours).toBe(3.5);
    expect(merged?.deadlineDate).toBeNull();
  });

  it('objective 被 LLM 压塌到 1.5h 时，按场景卡 9.5h 拉回', () => {
    const merged = mergeScenarioBudgetIntoTimeDimensions(
      { objectiveScopeHours: 1.5, sessionsLengthMin: 45 },
      { dailyMinutes: 45, horizonDays: 14, expectedHours: 9.5 },
    );
    expect(merged?.objectiveScopeHours).toBe(9.5);
    expect(merged?.totalSessions).toBe(13);
  });

  it('无 expectedHours 时用 dailyMinutes×horizonDays 推算', () => {
    const merged = mergeScenarioBudgetIntoTimeDimensions(
      { objectiveScopeHours: 20 },
      { dailyMinutes: 30, horizonDays: 7, expectedHours: null },
    );
    expect(merged?.objectiveScopeHours).toBe(3.5);
  });
});

/**
 * 时间模型（2026-12-10 用户口径）：硬截止是事实，投入与节奏是估摸。
 * 这些用例钉住「卡上的 deadline 被正确读进来」与「开场自述的语气分层」——
 * 前者决定排期用哪个窗口，后者决定 Goal 把哪些数字当确定约束。
 */
describe('parseScenarioDeadline（硬截止解析）', () => {
  it('kind=none 或没有信息量 → null（等于没声明硬截止）', () => {
    expect(parseScenarioDeadline({ kind: 'none', text: '随便' })).toBeNull();
    expect(parseScenarioDeadline({})).toBeNull();
    expect(parseScenarioDeadline(null)).toBeNull();
    expect(parseScenarioDeadline('exam')).toBeNull();
  });

  it('完整声明：kind / text / date / daysLeft 归一', () => {
    expect(parseScenarioDeadline({ kind: 'exam', text: '期末全校统考', date: '2027-01-15', daysLeft: 36 }))
      .toEqual({ kind: 'exam', text: '期末全校统考', date: '2027-01-15', daysLeft: 36 });
  });

  it('kind 不认识按 deadline 处理；非法日期/天数丢弃但不丢整条', () => {
    expect(parseScenarioDeadline({ kind: '考试', text: '周五交稿', date: '1/15', daysLeft: -3 }))
      .toEqual({ kind: 'deadline', text: '周五交稿', date: null, daysLeft: null });
  });
});

describe('buildTimeDimensionsFromBudget：窗口优先用硬截止', () => {
  it('deadline.daysLeft 存在时压过 horizonDays（窗口可以宽，死线不能挪）', () => {
    const result = buildTimeDimensionsFromBudget({
      dailyMinutes: 45, horizonDays: 105, expectedHours: 6,
      deadline: { kind: 'exam', text: '期末', date: null, daysLeft: 14 },
    });
    expect(result?.totalWeeks).toBe(2);
  });

  it('没声明 deadline 时沿用 horizonDays', () => {
    const result = buildTimeDimensionsFromBudget({
      dailyMinutes: 45, horizonDays: 105, expectedHours: 6, deadline: null,
    });
    expect(result?.totalWeeks).toBe(15);
  });
});

describe('buildLearnerBudgetLine（Goal 开场的时间口气）', () => {
  it('有硬截止：当事实说（时间是死的），带日期与剩余天数', () => {
    const line = buildLearnerBudgetLine({
      dailyMinutes: 45, horizonDays: 105, expectedHours: 6,
      deadline: { kind: 'exam', text: '期末全校统考', date: '2027-01-15', daysLeft: 36 },
    });
    expect(line).toContain('时间是死的：期末全校统考定在 2027-01-15（只剩 36 天）');
    expect(line).toContain('平时大概能挤出 45 分钟');
    expect(line).toContain('内容量我估摸着 6 小时左右');
    // 估摸必须带不确定声明，不能把自报数字说成承诺
    expect(line).toContain('都只是我自己的估摸');
  });

  it('没硬截止：只说参考量，且明说估不准（不再写「总投入约 X 小时」这种断言）', () => {
    const line = buildLearnerBudgetLine({ dailyMinutes: 45, horizonDays: 105, expectedHours: 6, deadline: null });
    expect(line).not.toContain('时间是死的');
    // 窗口不能丢：旧版开场靠「105 天内」给 goal 推节奏
    expect(line).toContain('前后大概还有 105 天可以安排');
    // 只锁「估摸必须带不确定声明」的语义，不锁给学员看的整句原文
    expect(line).toContain('估摸');
    expect(line).toContain('不一定');
    expect(line).not.toContain('总投入约');
  });

  it('有死线日期时不再叠窗口句（避免「36 天后」与「105 天」同屏）', () => {
    const line = buildLearnerBudgetLine({
      dailyMinutes: 45, horizonDays: 105, expectedHours: 6,
      deadline: { kind: 'exam', text: '期末', date: '2027-01-15', daysLeft: 36 },
    });
    expect(line).not.toContain('105 天');
  });

  it('只有硬截止没有参考量：只交代死线；全空返回空串（不追加空行）', () => {
    const onlyDeadline = buildLearnerBudgetLine({
      dailyMinutes: null, horizonDays: null, expectedHours: null,
      deadline: { kind: 'usage', text: '下个月上线要用', date: null, daysLeft: 30 },
    });
    expect(onlyDeadline).toContain('下个月上线要用就在 30 天后');
    expect(onlyDeadline).not.toContain('估摸');
    expect(buildLearnerBudgetLine(null)).toBe('');
  });
});

/**
 * 是否期待学习计划（2026-12-10 跑课暴露）：F100（裁员危机）开场被追加了
 * 「每天 20 分钟、内容量 1.5 小时」——危机里的人不会这么说话，也会把 goal 往
 * 制定计划上带。分诊负样本声明 expectPlan=false 后不再注入。
 */
describe('resolveExpectPlan（分诊负样本不注入时间自述）', () => {
  it('未声明 → true（默认按学习计划处理，存量卡不受影响）', () => {
    expect(resolveExpectPlan({})).toBe(true);
    expect(resolveExpectPlan({ personaSeed: { scenarioCard: { budget: { dailyMinutes: 45 } } } })).toBe(true);
  });

  it('expectPlan=false → false（顶层与 personaSeed 两处都认）', () => {
    expect(resolveExpectPlan({ scenarioCard: { expectPlan: false } })).toBe(false);
    expect(resolveExpectPlan({ personaSeed: { scenarioCard: { expectPlan: false } } })).toBe(false);
  });

  it('只认严格 false：字符串 "false" / 0 不生效（避免脏数据意外关掉注入）', () => {
    expect(resolveExpectPlan({ scenarioCard: { expectPlan: 'false' } })).toBe(true);
    expect(resolveExpectPlan({ scenarioCard: { expectPlan: 0 } })).toBe(true);
  });
});
