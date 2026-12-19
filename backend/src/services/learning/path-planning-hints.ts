/**
 * path 阶段确定性输入定帧层（原 skill:path-scene-framing 的纯函数部分）
 *
 * skill:path-scene-framing 已于 2026-08 移除：其 LLM 环节信息零增量
 * （prompt 禁止扩写、输出被 seed 覆盖），全部确定性逻辑平移到此处，
 * 由 coordinator / learning.service 直接调用。
 */

import { paceSignalRangeConfig, timeHorizonPaceMapping, tightBudgetConfig } from '../../config/pedagogy.config';
import { normalizePathDifficulty } from './path-difficulty';
import { normalizeDeadlineDate } from './deadline-date';
import { resolveCapacity, parseSessionMinutes } from './capacity-authority';
import { normalizeSkillNature, normalizePlatformJudgment } from './goal-path-visible-summary';
import { dayKeyOf, endOfDay, parseDayKeyStart } from '../time/day-boundary';

import {
  type PlanningPaceSignal,
  type TimeBudgetCadence,
  type SessionLengthSource,
  type LearnerLoadProfile,
  type ScopeSize,
  type TopicGranularity,
  type PlanningHints,
  type BudgetDerivation,
  type CapacityDeficitReport,
  type TriageHint,
  MAX_OBJECTIVE_SCOPE_HOURS,
  SCOPE_SIZE_RANGES,
  TOPIC_GRANULARITY_BOUNDS,
  ONE_SITTING_BOUNDS,
  ONE_SITTING_MAX_HOURS,
  normalizeString,
  normalizeStringArray,
  normalizeCadence,
  normalizeSessionLengthSource,
  inferSessionLengthSource,
  positiveFinite,
  hasR8TimeShape,
  inferWeeksUntilDeadline,
  isMinimalAvailabilitySignal,
  isLowLoadToleranceSignal,
  inferMaxWeeksFromTimeHorizon,
  parseBudgetMinutes,
  inferPaceSignal,
  normalizeScopeSize,
  parseTopicGranularity,
  deriveTriageHint,
  clampStageTasksToHints,
  clampHintsToOneSitting,
} from './path-planning-hints.types';
export * from './path-planning-hints.types';

export function derivePlanningHints(
  timeHorizon: string | null,
  timePerSession: string | null,
  timeBudget: string | null,
  timeBudgetCadence: TimeBudgetCadence | null,
  keyStages: string[],
  timeDimensions?: {
    totalWeeks?: number | null;
    estimatedHours?: number | null;
    sessionsPerWeek?: number | null;
    sessionsLengthMin?: number | null;
    /** 单次时长来源：explicit=用户硬约束；default=平台静默默认；estimated=模糊区间取中值 */
    sessionsLengthSource?: SessionLengthSource | null;
    /** R8：兼容单数拼写；归一化时 sessionsLengthMin 优先 */
    sessionLengthMin?: number | null;
    totalSessions?: number | null;
    /** 日历容量上限（2026-10-26 解耦）：只用于诊断「预算是否来自日历乘法」 */
    calendarCapacityHours?: number | null;
    /** legacy 内容体量锚（被 R8 objectiveScopeHours 取代，仅兼容/诊断） */
    scopeAnchorHours?: number | null;
    /** R8 权威：客观内容体量小时（只由内容颗粒度承诺换算） */
    objectiveScopeHours?: number | null;
    /** R8 权威：外部截止绝对日期（YYYY-MM-DD；无期限为 null） */
    deadlineDate?: string | null;
    /** R8 形状标记：2=新时间模型 */
    timeModelVersion?: number | null;
  } | null,
  scopeSize?: ScopeSize | string | null,
  learnerLoadProfile?: LearnerLoadProfile | null,
  triage?: TriageHint | null,
  /**
   * 窄目标措辞信号（2026-10-27 R7-4）：surfaceGoal/realProblem/keyStages 命中「只攻/只练/
   * 这一件事/单方向…」。只用于锚缺失时的体量兜底，不参与其它推导。
   */
  narrowScopeSignal?: boolean | null
): PlanningHints {
  // R8：deadlineDate 是唯一日历权威；有截止时按截止日定节奏档，无截止时不把相对周期当硬约束。
  const r8TimeShape = hasR8TimeShape(timeDimensions as Record<string, unknown> | null | undefined);
  const objectiveScopeHoursNum = positiveFinite(
    timeDimensions?.objectiveScopeHours,
    MAX_OBJECTIVE_SCOPE_HOURS,
  );
  const deadlineDate = normalizeDeadlineDate(timeDimensions?.deadlineDate);
  const deadlineWeeks = inferWeeksUntilDeadline(deadlineDate);
  // 注意：deadlineDate 已给但已过期时 deadlineWeeks 也是 null；此时应取最紧档，而不是回退宽松档。
  const paceSignal: PlanningPaceSignal = deadlineDate !== null
    ? (deadlineWeeks === null || deadlineWeeks <= 1
        ? 'compact'
        : deadlineWeeks <= 8 ? 'standard' : 'extended')
    : inferPaceSignal(timeHorizon);
  const keyStageCount = keyStages.length;
  const paceConfig = paceSignalRangeConfig[paceSignal];

  // 体量口径（方案丙，2026-09-20）：**goal 只给自由描述，代码只给边界，数字由 LLM 定**。
  //   演进：甲（枚举+精确匹配+正则清洗）→ 乙（枚举降为下界、区间授权、去正则）→ 丙（连枚举也不要）。
  //   丙的做法：goal 的 scope_size 是"规模判断 + 依据"的一句话；代码只用
  //   ①节奏（时间→pace）给**上界**（防膨胀）②软下界 2 给**下界**，区间交给 path LLM 自定。
  //   若历史数据仍传来合法枚举值，则沿用乙口径（向后兼容，不因数据形态切换而行为突变）。
  const rawScopeText = typeof scopeSize === 'string' ? scopeSize : null;
  const topicGranularity = parseTopicGranularity(rawScopeText);
  // goal 层以中文标签给出 scope_size，而 normalizeScopeSize 只认 micro/small/medium/large 枚举；
  // 这会让 [完整学科] 的 [4,8] 容量区间从未生效。这里显式把 full_subject 映射到 large；
  // 其他中文标签仍按既有 granularityBounds / 结构优先规则处理，不新增输出拦截。
  const scope = normalizeScopeSize(scopeSize) ?? (topicGranularity === 'full_subject' ? 'large' : null);
  // 标签与结构自洽校验（2026-11-11 心理学通识实证）：单点概念帽=2 段、技能模块帽=3 段。
  // 若 key_stages 已超过该帽，说明模型把「4 家流派/8 小时/二十来次坐学」错标成 [单点概念]——
  // 此时以结构为准忽略标签，否则会把已确认的 8h 课程压成 1.2h（真实事故：2 阶段 4 课）。
  // 只否决「帽装不下结构」的标签；p-π 共轭（2 段 + 9.2h 背景污染）仍按单点帽收口。
  const granularityBounds = topicGranularity && topicGranularity !== 'full_subject'
    && keyStageCount <= TOPIC_GRANULARITY_BOUNDS[topicGranularity].milestoneCap
    ? TOPIC_GRANULARITY_BOUNDS[topicGranularity]
    : null;
  const scopeConfig = scope ? SCOPE_SIZE_RANGES[scope] : null;

  let conceptRange: [number, number] = [...paceConfig.conceptRange];
  // 无自由文本会话信号时的任务分钟档：由 pace 档位（时间跨度→粒度）决定，
  // 不是「一次学多久」的兜底——后者统一在 capacity-authority（#106）。
  const defaultMinutesRange: [number, number] = [...paceConfig.defaultMinutesRange];
  // #106：可用时间单一权威——单次时长/每日分钟/展示文本统一由 capacity-authority 解析，
  // 本模块不再保留自己的分钟常量。
  const capacity = resolveCapacity({ timeDimensions, timePerSession, timeBudget });

  const HARD_MILESTONE_CAP = 8;
  // 口径（2026-10-29 收口）：**targetMilestones 存在时是强制值**（prompt 规则 46 与
  // path-planning validator 同口径）；区间是 target 缺失时的边界，用于防压小/防撑大。
  //   为什么仍保留区间：keyStages / 学时信号都缺失时没有可信的精确数，只能给边界让 LLM 定；
  //   一旦有 target，就按 target 精确校验，避免「prompt 写强制、validator 按区间放行」的双源。
  // 2026-11-24 契约收窄：阶段区间只由**内容颗粒度**决定，不再由时间节奏（pace）给上界。
  // 有 scope 标签时用标签区间；无标签时给自然范围 [3,6]，硬顶 8。截止日只裁内容范围，不压阶段数。
  let milestoneRange: [number, number] = scopeConfig
    ? [scopeConfig.milestoneRange[0], Math.min(HARD_MILESTONE_CAP, scopeConfig.milestoneRange[1])]
    : [3, Math.min(HARD_MILESTONE_CAP, 6)];
  // 2026-11-24 契约收窄：targetMilestones 只保留为**内部软建议**（供预算/容量护栏参考），
  // 不再投影进提示词、也不再作为 validator 的精确数量契约。Path 的实际阶段数由
  // cognitiveCore 的自然盲区 + milestoneRange 决定；用户可在路径页调整。
  const keyStageLocked = keyStageCount >= 3 && scope !== 'micro';
  // 2026-12-05 下限松绑：模型（经用户确认）给出的方向数不再被体量档下界顶高——
  // 此前 `max(milestoneRange[0], keyStageCount)` 会把单点概念的 1 站顶成 small 的 2 站 /
  // 无标签的 3 站，validator 再按区间把 1 阶段路径打回，逼出凑数的第二站。
  // 现在下界以方向数为准（区间下界 = min(档位下界, 方向数)），上界仍由体量档封顶。
  let targetMilestones: number | null = keyStageCount > 0
    ? keyStageLocked
      ? Math.min(HARD_MILESTONE_CAP, keyStageCount)
      : Math.min(milestoneRange[1], keyStageCount)
    // 无方向信号时用内容区间下界做内部容量护栏（不读学时）；仍不投影进提示词。
    : milestoneRange[0];

  // 每阶段任务数同理（含 micro 的特殊处理）：否则"每阶段 2 个任务"的塌缩不变。
  let subtasksPerStageRange: [number, number] = scope === 'micro'
    ? [...scopeConfig!.subtasksPerStageRange]
    : [
        scopeConfig ? scopeConfig.subtasksPerStageRange[0] : paceConfig.subtasksPerStageRange[0],
        Math.max(
          scopeConfig ? scopeConfig.subtasksPerStageRange[1] : paceConfig.subtasksPerStageRange[1],
          paceConfig.subtasksPerStageRange[1],
        ),
      ];
  // maxWeeks：优先用 goal 层 LLM 推断的 totalWeeks（×1.2 缓冲）；
  // 其次用自由文本 time_horizon 的确定性周数兜底（LLM 未产出 totalWeeks 时仍能钳制紧迫场景）；
  // 最后回退 pace 档位固定值，硬上限 52
  // ---- 课次锚（2026-09-21）：体量 = **课次 × 一次时长** ----
  // 实测（本地 60 条 run）：让 LLM 估"总学时"产出率仅 10%（estimatedHours 只有 6/60 有值）⇒
  // hints 掉进兜底模具（[3,5] 任务 × 30–90 分钟）⇒ 中位 7.2h、与需求无关。
  // 改口径：让 LLM 估"这件事大概要几节课"（人能估），一次时长取用户原话（sessionsLengthMin）。
  const totalSessions = Number.isFinite(timeDimensions?.totalSessions) && (timeDimensions!.totalSessions as number) > 0
    ? (timeDimensions!.totalSessions as number)
    : null;
  // 一次时长：结构化 timeDimensions 优先，其次用户原话；缺失时由 capacity-authority 统一兜底
  const oneSessionMinutes = totalSessions !== null
    ? capacity.sessionMinutes
    : null;

  // R8：deadlineDate 是唯一日历权威。无期限（或 R8 形状但 deadlineDate=null）时，
  // 不再把 totalWeeks / 相对 time_horizon 乘法变成「总周数要求」，只保留 52 周结构硬顶。
  // 老数据（没有 R8 新键）继续走原兜底链，保证增量兼容。
  const legacyTotalWeeks = Number.isFinite(timeDimensions?.totalWeeks) && (timeDimensions!.totalWeeks as number) > 0
    ? (timeDimensions!.totalWeeks as number)
    : null;
  const inferredWeeksLegacy = legacyTotalWeeks ?? inferMaxWeeksFromTimeHorizon(timeHorizon);
  let maxWeeks: number;
  let maxWeeksSource: PlanningHints['maxWeeksSource'];
  if (deadlineDate !== null && deadlineWeeks === null) {
    // 截止日已过（或落在今天之前）：按最紧 1 周收口，不能因为反推不出正周数就回退 52 周。
    maxWeeks = 1;
    maxWeeksSource = 'deadline_date';
  } else if (deadlineWeeks !== null) {
    maxWeeks = Math.min(52, Math.max(1, Math.ceil(deadlineWeeks)));
    maxWeeksSource = 'deadline_date';
  } else if (!r8TimeShape) {
    maxWeeks = inferredWeeksLegacy
      ? Math.min(52, Math.max(1, Math.ceil(inferredWeeksLegacy * 1.2)))
      : paceConfig.maxWeeks;
    maxWeeksSource = legacyTotalWeeks !== null
      ? 'legacy_total_weeks'
      : inferredWeeksLegacy !== null
        ? 'legacy_time_horizon'
        : 'hard_cap';
  } else {
    // R8：无期限路径只有结构硬顶，不是「必须几周学完」的目标。
    maxWeeks = 52;
    maxWeeksSource = 'hard_cap';
  }

  // 单次时长解析（含中文数字——2026-09-29 第三波评审实证漏解析：「一天三小时」
  // 正则只认阿拉伯数字 → 回退默认档 [30,120]，本该 [45,120]，整条路径排了 90min 课）。
  // 解析实现与默认值统一在 services/learning/capacity-authority.ts（#106）。
  const parsedSessionMinutes = parseSessionMinutes(timePerSession);
  const sessionLengthSource = inferSessionLengthSource(timePerSession, timeDimensions as Record<string, unknown> | null | undefined);

  // 2026-09-28 R2（rw-school-15 案例：20min 早读被排 30min 课）：上界不得突破会话时长——
  // 「每步一次坐完」的硬约束优先于「任务别太小」的下限偏好。
  // 下界=clamp(0.3×会话, 8, 45)；上界=min(会话时长, 120 理智上界)。
  // 2026-09-29 用户口径修正（「没有数据支撑学习者每天不能学八小时，学校里的学生就是这样」）：
  // **去掉 0.8 系数**——它把「课 ≤ 会话」偷偷变成「课 ≤ 0.8×会话」，白吃掉 20% 结构容量，
  // 且无实证依据（原案例只要求「别超会话」，从没要求留 20% 余量）。改为一比一取用户自述会话时长；
  // 120 分钟只作**理智上界**（防「一次 8 小时」这类口语被当单课长度），不是负荷判断。
  // 实证：CPA 案例（自述一次 2h）单课档从 96 → 120，结构容量 240h → 300h（对 416h 目标缺口 42%→28%）。
  let subtaskMinutesRange: [number, number] = parsedSessionMinutes !== null
    ? (() => {
        const s = parsedSessionMinutes;
        const lower = Math.max(8, Math.min(45, Math.round(s * 0.3)));
        const upper = Math.max(15, Math.min(120, s));
        return [lower, Math.max(lower, upper)] as [number, number];
      })()
    : defaultMinutesRange;

  // 日槽位钳制（2026-09-30 广度跑批 + 校内维度 G 评审实证）：自由文本 timePerSession 只描述
  // 「一次能学多久」，可能来自**周末/偶尔**的长块（「周末能到两小时」），而学习者真正的日常
  // 节奏在结构化 timeDimensions.sessionsLengthMin 里（每天 30 分钟）。实测 rw-school5-06：
  // 自述每天 30 分钟，分钟档却被推成 [36,120]，阶段 3 出现 90 分钟单课——家长按半小时排时间，
  // 打开课就不可执行，直接违反提示词「单课必须能在用户一次学习坐姿里上完」的硬规则。
  // 修法：结构化日槽位存在时，**上界不得越过它**（周末长块是学习者自己的选择，不是默认课长）。
  const structuredSessionMinutes = Number(timeDimensions?.sessionsLengthMin)
    || Number(timeDimensions?.sessionLengthMin);
  if (Number.isFinite(structuredSessionMinutes) && structuredSessionMinutes > 0) {
    const dailyCap = Math.max(8, Math.round(structuredSessionMinutes));
    const upper = Math.min(subtaskMinutesRange[1], dailyCap);
    subtaskMinutesRange = [Math.min(subtaskMinutesRange[0], upper), upper];
  }

  // 原子任务硬上界（2026-10-27 外部审查，R8）：一次坐 2 小时 ≠ 单个任务 2 小时。
  // immersive 档此前会把 subtaskMinutesRange 上界抬到 90-120，规则 34「取上沿 70-100%」
  // 随即逼出 100-120 分钟的巨型单课（R6 D15/C17/E03 实证）。硬顶取 90：
  //   - 覆盖全部 100-120 分钟实证问题；
  //   - 不砍大预算结构容量（60 会让 490h 案例容量从 225h 掉到 150h，测试实证）。
  // 更小的原子粒度（30-50 分钟分段）由 path-task-design 提示词在长会话场景要求。
  const ATOMIC_TASK_MINUTES_CAP = 90;
  if (subtaskMinutesRange[1] > ATOMIC_TASK_MINUTES_CAP) {
    const upper = ATOMIC_TASK_MINUTES_CAP;
    subtaskMinutesRange = [Math.min(subtaskMinutesRange[0], upper), upper];
  }

  // 静默默认单次时长（2026-11-11）：用户没提时间时，25 分钟是**均值锚**，不是硬上界。
  // 旧逻辑把它当 explicit，单课被锁死在 25min，4 阶段 × 4 课只能装 6.67h，8h 内容必然被腰斩；
  // 更糟的是所有任务都标“约 25 分钟”，架空 path-task-design 的时长分化要求。
  // 这里只放宽默认来源：显式说“每次只能 20 分钟”的用户仍按 20min 封顶。
  // 2026-11-20：承诺是「每次约 25 分钟」时，上界只允许 +5（30 分钟），不再放到 35——
  // 否则用户按 25 分钟排时间，实际拿到 35 分钟课，直接违反「一次坐姿内收尾」。
  if (sessionLengthSource === 'default') {
    const mean = parsedSessionMinutes ?? (Number.isFinite(structuredSessionMinutes) ? structuredSessionMinutes : 25);
    const lower = Math.max(15, Math.min(subtaskMinutesRange[0], Math.round(mean * 0.6)));
    const upper = Math.min(45, Math.max(25, Math.round(mean + 5)));
    subtaskMinutesRange = [Math.min(lower, upper), upper];
  }

  const parsedBudgetMinutes = parseBudgetMinutes(timeBudget);
  if (Number.isFinite(parsedBudgetMinutes)) {
    const budgetMinutes = parsedBudgetMinutes as number;
    const threshold = tightBudgetConfig.thresholds[timeBudgetCadence || ''] || 0;
    // per_session 是单次坐姿上限，不是整门课的总预算：不能因为「每次 25 分钟」触发
    // tightBudget 去压缩 milestoneRange / 阶段任务数。
    const isTightBudget = threshold > 0 && budgetMinutes <= threshold && timeBudgetCadence !== 'per_session';

    if (isTightBudget) {
      const floors = tightBudgetConfig.rangeReductionFloors;
      milestoneRange = [Math.max(floors.milestoneRange[0], milestoneRange[0] - 1), Math.max(floors.milestoneRange[1], milestoneRange[1] - 1)];
      conceptRange = [Math.max(floors.conceptRange[0], conceptRange[0] - 1), Math.max(floors.conceptRange[1], conceptRange[1] - 1)];
      subtasksPerStageRange = [Math.max(floors.subtasksPerStageRange[0], subtasksPerStageRange[0] - 1), Math.max(floors.subtasksPerStageRange[1], subtasksPerStageRange[1] - 1)];
      // 紧预算必须同时收紧「精确目标」：scope 已知时 effectiveMilestoneRange 恒为 [target,target]，
      // 只改 milestoneRange 的话下调永远到不了输出（255 例扫测发现的空转）；
      // 且下游 path-planning 对里程碑数是**阻断级精确匹配**，这里不收 target 就等于紧预算对体量零影响。
      // 预算是物理约束（用户真没有那些时间），优先于 key_stages 契约——但删掉的站必须显式披露。
      if (targetMilestones !== null) {
        targetMilestones = Math.min(targetMilestones, milestoneRange[1]);
      }
    }
  }

  // 学习者负荷画像收紧（可选、加性）：仅在调用方显式传入 learnerLoadProfile 时生效，
  // 不传时行为与今天完全一致。用于把「虚拟学习者的可用时间/认知负荷耐受」纳入体量推导，
  // 避免生成本人根本跑不动的路径（紧预算/低耐受 → 更少里程碑、更短单任务、更短周期、更少任务）。
  const loadProfile = learnerLoadProfile && typeof learnerLoadProfile === 'object' ? learnerLoadProfile : null;
  if (loadProfile) {
    const availableTimeText = normalizeString(loadProfile.availableTime);
    const loadToleranceText = normalizeString(loadProfile.loadTolerance);
    const isTightAvailability = availableTimeText ? isMinimalAvailabilitySignal(availableTimeText) : false;
    // 碎片化节奏（按天/按次）在传入负荷画像时视为紧预算信号
    const isFragmentedCadence = timeBudgetCadence === 'per_day' || timeBudgetCadence === 'per_session';
    const isLowTolerance = loadToleranceText ? isLowLoadToleranceSignal(loadToleranceText) : false;

    if (isTightAvailability || isFragmentedCadence || isLowTolerance) {
      // 里程碑数：**认知负荷不参与**（2026-09-21 定）。
      //   「这人该分几步」是**结构判断**，归 LLM（问题语义）+ 学习证据；认知负荷管的是
      //   「一次能学多久、多密」——只收紧下面的**资源**。历史教训：这里曾把区间压成 [2,2]，
      //   区间两端相等 ⇒ validator 退化成精确校验 ⇒ 数量被代码拍死（275 例实测 46% 命中，
      //   且被拍的全部恰好 2 段）。边界仍由 scope/pace 给（见上），防膨胀不靠这一层。
      // 单任务分钟上界 ≤45
      subtaskMinutesRange = [Math.min(subtaskMinutesRange[0], 45), Math.min(subtaskMinutesRange[1], 45)];
      // 2026-12-09 撤除「周期上界 ≤2 周」：maxWeeks 既被 PLANNING_HINT_KEYS_HIDDEN_FROM_PROMPT
      // 挡在提示词外，前端与排期链也没有任何读取方（全仓仅 hint 自身与测试引用）——
      // 它是一根只写不读的时间杠杆，留着只会让人以为体量被时间卡住了。
      // 每阶段任务数上界：一般负荷收紧到 4，极低耐受再收到 3
      const loadSubtasksCap = isLowTolerance ? 3 : 4;
      subtasksPerStageRange = [
        Math.min(subtasksPerStageRange[0], loadSubtasksCap),
        Math.min(subtasksPerStageRange[1], loadSubtasksCap),
      ];
    }
  }

  // ---- 分流钳制（出口不变量 B，2026-09-21）：Goal 层判为「低可迁移 × 低复现」⇒ 压到"一节"量级 ----
  // 依据（60 例混合数据实测）：一次性操作类产出 2.3–7.4h，构成为
  //   「阶段数 × 每段任务数(2–3) × 单任务分钟」；单任务中位 37 分钟恰是 standard 档
  //   [30,90] 的下沿 ⇒ 学时是模板产物，不是"这件事要多久"的估计。
  // 只收紧上界，不拍死数字（数字仍由 LLM 在区间内定）；且**不用单点区间**，
  // 与不变量 A（区间永不为单点，见下方出口收束）兼容：最坏 2 段 × 2 任务 × 15 分钟 = 60 分钟。
  // 缺失 triage 时，本分支不生效，行为与今天完全一致。
  const isOneOff = triage?.recurrence === 'oneoff';
  let oneSittingLocked = false;
  if (triage && triage.transferable === false && isOneOff) {
    oneSittingLocked = true;
    const cap = ONE_SITTING_BOUNDS;
    milestoneRange = [...cap.milestoneRange];
    conceptRange = [...cap.conceptRange];
    subtasksPerStageRange = [...cap.subtasksPerStageRange];
    subtaskMinutesRange = [...cap.subtaskMinutesRange];
    maxWeeks = Math.min(maxWeeks, cap.maxWeeks);
    // 一次坐下 / 一次性操作是**物理容器**上限，优先于 key_stages 契约：0.8h 的目标不可能分 3 站
    if (targetMilestones !== null) targetMilestones = Math.min(targetMilestones, cap.milestoneRange[1]);
  }

  // ---- 用户承受力锚（2026-09-21 数据定位 / 2026-12-09 修正）----
  // 实测（本地重放复现生产）：学时 = 段数 × 每段任务数(4–6) × 单任务分钟(37–45)，
  // 与"这件事需要多久"无关 —— 一个 availableTime=minimal 的学习者被排了 **7.4 小时**。
  // 但 minimal 只说明「每次坐得短」，不是「这门课只有一小时」：
  //   · minimal 只收紧单次分钟（≤25），阶段/任务/总学时仍按内容体量走；
  //   · 一节课锁定必须有**正向体量证据**：课次 <1 或客观体量 ≤1h；
  //   · triage 的 oneoff 分支仍可显式锁定。
  // 2026-09-22 的「未知 ≠ 最小」原则保留：objectiveScopeHours 缺失时不再当成小体量。
  const availabilityText = normalizeString(learnerLoadProfile?.availableTime);
  const isTightAvailabilitySignal = availabilityText ? isMinimalAvailabilitySignal(availabilityText) : false;
  // 课次 < 1 ⇒ 这是一次操作（不是一门课）——最干净、且**代码可判**的判据，不需要类型分类
  // R8：objectiveScopeHours 取代 totalSessions 后，≤1h 的客观体量也必须按「一节课」收口。
  const lessThanOneLesson = (totalSessions !== null && totalSessions < 1)
    || (objectiveScopeHoursNum !== null && objectiveScopeHoursNum <= ONE_SITTING_MAX_HOURS);
  // 2026-11-11 三组对照暴露的根因：minimal 时间 =「每次坐得短」，不是「这门课只有一小时」。
  // 旧逻辑把两者合并，导致 8 小时/4 个流派的心理学路径被压成 2 阶段/4 课/0.9 小时。
  // 只有「客观体量 ≤1h」的窄任务才收到一节课；大体量只收紧单课分钟，
  // 结构（阶段数/任务数/总学时）仍按内容体量走——时间少应该拉长周期，不是砍内容。
  //
  // 2026-12-09 修正：`minimal && !tightButLarge` 把「objectiveScopeHours 未知」当成
  // 「体量不大」，于是 [技能模块] + 3-4 个 keyStages 的路径仍被硬压成 [1,2] 阶段
  // （实测 6/22 次 path-planning 重试 = PATH_PLANNING_MILESTONE_COUNT_OUT_OF_RANGE）。
  // 一节课锁定必须有**正向体量证据**（课次 <1 或客观体量 ≤1h）；未知体量保持结构中性，
  // 只走下面的 else if 收紧单次分钟。triage 的 oneoff 分支仍可显式锁定。
  if (lessThanOneLesson) {
    oneSittingLocked = true;
    const cap = ONE_SITTING_BOUNDS;
    milestoneRange = [...cap.milestoneRange];
    conceptRange = [...cap.conceptRange];
    subtasksPerStageRange = [...cap.subtasksPerStageRange];
    subtaskMinutesRange = [...cap.subtaskMinutesRange];
    maxWeeks = Math.min(maxWeeks, cap.maxWeeks);
    // 一次坐下 / 一次性操作是**物理容器**上限，优先于 key_stages 契约：0.8h 的目标不可能分 3 站
    if (targetMilestones !== null) targetMilestones = Math.min(targetMilestones, cap.milestoneRange[1]);
  } else if (isTightAvailabilitySignal) {
    // 时间紧但内容大：只把单课压到 25 分钟以内，阶段/任务/总学时不动。
    const tightMinutesCap = 25;
    subtaskMinutesRange = [
      Math.min(subtaskMinutesRange[0], tightMinutesCap),
      Math.min(subtaskMinutesRange[1], tightMinutesCap),
    ];
  }

  // ---- 课题颗粒度硬上界（2026-11-09 外评建议二，结构手术第 3 刀）----
  // 「考研复习中」是用户背景周期，不是共轭判别的体量；goal 把背景当体量报锚（9.2h/8 课实证）
  // 时，这里按知识点自身颗粒度收上界。只钳上界、不抬下限（下限会诱发凑课注水）。
  // 保持区间非单点（出口不变量 A）：钳后 hi 至少 lo+1。
  if (granularityBounds) {
    if (subtaskMinutesRange[1] > granularityBounds.minutesCap) {
      const upper = granularityBounds.minutesCap;
      subtaskMinutesRange = [Math.min(subtaskMinutesRange[0], upper), upper];
    }
    // 任务区间允许单点（ONE_SITTING 先例，见出口不变量 A 的豁免注）
    const perStageCap = Math.min(subtasksPerStageRange[1], granularityBounds.subtasksPerStageCap);
    subtasksPerStageRange = [Math.min(subtasksPerStageRange[0], perStageCap), perStageCap];
    // 里程碑区间保持非单点且不越帽：lo=max(1, min(lo, cap-1)), hi=cap（cap=2 → [1,2]，cap=3 → [2,3]）
    const milestoneCapGranular = Math.min(milestoneRange[1], granularityBounds.milestoneCap);
    milestoneRange = [
      Math.max(1, Math.min(milestoneRange[0], milestoneCapGranular - 1)),
      milestoneCapGranular,
    ];
    if (targetMilestones !== null) targetMilestones = Math.min(targetMilestones, granularityBounds.milestoneCap);
  }

  // 方案乙：区间即权威（不再塌成点）。确保「建议值」落在区间内，供提示词引用时不自相矛盾。
  // 出口不变量（2026-09-21）：**里程碑区间永不为单点**——两端一旦相等，validator 会退化成
  //   「精确校验」，数量就被代码拍死（这才是体量塌缩的真正机制，而不是"收得小"）。
  //   任何分支的意外塌缩（含今后新增的收紧）都在这里兜住，不必逐个分支打补丁。
  const hintedMilestoneTarget = targetMilestones ?? milestoneRange[0];
  const milestoneLo = Math.min(milestoneRange[0], hintedMilestoneTarget);
  const milestoneHi = Math.max(milestoneRange[1], hintedMilestoneTarget);
  const effectiveMilestoneRange: [number, number] = [milestoneLo, Math.max(milestoneLo + 1, milestoneHi)];

  // 强制每阶段子任务数量：总学时 ÷ 里程碑数 ÷ 每任务约 1 小时 → 每阶段任务目标。
  // 总学时 fallback 链（goal 数值推断产出率极低，必须有多级信号兜底，保证总能算出确定值）：
  //   ① timeDimensions.estimatedHours（goal 直接推断）
  //   ② totalWeeks × sessionsPerWeek × sessionsLengthMin/60（频率×时长×周期推算总小时）
  //   ③ pace 档位中位数（compact→3, standard→4, extended→5）
  // 2026-09-28 P0（真实案例 rw-school-16=2340h / rw-career-14=无锚 双驱动）：
  // a) 结构化 timeDimensions 可能给出荒谬预算（180min/天 × 252 天被算成 2340h）——
  //    用户自述的「每日可投入 × 周期」是现实上限，超过它按现实钳制；
  // b) 结构化字段缺失但 timeHorizon + timePerSession 可解析时，做兜底推断
  //    （周期天数 × 每日分钟），否则这类案例完全没有守恒锚（career-14 空锚）。
  // R8：这里只是诊断/legacy 预算的日历容量，不再参与 objective 路径的预算。
  const inferredBudgetCap = Number.isFinite(parsedSessionMinutes) && inferredWeeksLegacy
    ? Math.round(((parsedSessionMinutes as number) * inferredWeeksLegacy * 7) / 60)
    : null;
  const structuredHoursTotal =
    totalSessions !== null && oneSessionMinutes !== null
      ? totalSessions * oneSessionMinutes / 60
      : Number.isFinite(timeDimensions?.estimatedHours) && (timeDimensions!.estimatedHours as number) > 0
      ? (timeDimensions!.estimatedHours as number)
      : Number.isFinite(timeDimensions?.totalWeeks)
          && (timeDimensions!.totalWeeks as number) > 0
          && Number.isFinite(timeDimensions?.sessionsPerWeek)
          && (timeDimensions!.sessionsPerWeek as number) > 0
          && Number.isFinite(timeDimensions?.sessionsLengthMin)
          && (timeDimensions!.sessionsLengthMin as number) > 0
        ? (timeDimensions!.totalWeeks as number) * (timeDimensions!.sessionsPerWeek as number)
          * (timeDimensions!.sessionsLengthMin as number) / 60
        : null;
  // 显式课次算术（totalSessions × 单次分钟）≠「模型猜的总量」：前者是对话里谈定的课表
  // （「8 层、每层一小时」），后者可能被污染成荒谬小值。R1-d 的日历下限只该防后者。
  // 2026-10-25 实证（phil-sci-03 iter3）：goal 提取 totalSessions=8、sessionsLengthMin=60
  // ⇒ 8h 正确，却被 inferredBudgetCap=60h 的 25% 下限抬到 15h，路径实排 11.8h——
  // 比对话承诺「8 次 × 半小时到一小时」多出近 3 倍，且全程无告警。
  // 注意：走这条分支的前提是 inferredBudgetCap 非空（即有 timePerSession/timeHorizon 可解析），
  // 而 capacity.sessionMinutes 在无结构化字段时也会用同一份原话解析，所以此处的
  // oneSessionMinutes 必然来自真实信号，不需要额外守卫。
  const structuredHoursFromSessions = totalSessions !== null && oneSessionMinutes !== null;
  // 日历算术本身不再产出目标学时（2026-12-05）：目标层不采集总学时/总周数，「三个月、每次
  // 半小时」只是时间窗口与单次时长，不等于一份 45 小时的学习计划——按「每次分钟 × 周数 × 7」
  // 合成目标，再让下游的守恒/夹取去凑它，是把日历容量当成了内容体量。inferredBudgetCap
  // 只保留两个用途：给显式的结构化总量当现实上限，以及进 budgetDerivation 留痕。
  const estimatedHoursTotalRaw =
    structuredHoursTotal !== null && inferredBudgetCap !== null
      // R1-d（rw-school-11/exam-12 target=1h 案例）：结构化锚也可能被污染成荒谬小值，
      // 直接 min() 会信任垃圾下限。预算应落在每日现实上限的 [25%, 100%] 带内。
      // 显式课次算术例外：只取上限（min），不抬下限。
      ? (structuredHoursFromSessions
          ? Math.min(structuredHoursTotal, inferredBudgetCap)
          : Math.max(Math.min(structuredHoursTotal, inferredBudgetCap), inferredBudgetCap * 0.25))
      : structuredHoursTotal !== null
        ? structuredHoursTotal
        : null;
  // 「承诺为顶」（2026-10-25 方向改造 / issue #138 决策 A：uqcit3l 实证 target 3.5h 把
  // 模型合规的 2h 承诺 floor 抬到 3.4h）：goal 层与用户谈定的节奏总量
  // （sessionsPerWeek × 单次分钟 × 总周数，如「4 周每周半小时」= 2h）是对用户的契约。
  // inferredBudgetCap 的「每日分钟 × 7」假设在用户明确每周一次时会把顶错算成 7 倍
  // （30min→14h），R1-d 的 25% 带下限（3.5h）随之把正确的承诺抬高 75%。
  // 修复：仅当 goal 层自己的估计与承诺节奏**自洽**（structured ≤ 承诺×1.25，说明承诺可信、
  // 是 R1-d 带把它放大越过了承诺）时压回承诺；模型自报偏离节奏（structured > 承诺×1.25）
  // 不动——总量估计优先于 cadence 推导。只往下压、不往上抬，R1-d/R4 护栏不受影响。
  const promisedCadenceHours = Number.isFinite(timeDimensions?.sessionsPerWeek)
    && (timeDimensions!.sessionsPerWeek as number) > 0
    && Number.isFinite(timeDimensions?.sessionsLengthMin)
    && (timeDimensions!.sessionsLengthMin as number) > 0
    && Number.isFinite(timeDimensions?.totalWeeks)
    && (timeDimensions!.totalWeeks as number) > 0
    ? (timeDimensions!.sessionsPerWeek as number) * (timeDimensions!.sessionsLengthMin as number)
      * (timeDimensions!.totalWeeks as number) / 60
    : null;
  const estimatedHoursTotalPreScope =
    promisedCadenceHours !== null
    && structuredHoursTotal !== null
    && structuredHoursTotal <= promisedCadenceHours * 1.25
    && estimatedHoursTotalRaw !== null
    && estimatedHoursTotalRaw > promisedCadenceHours * 1.25
      ? promisedCadenceHours
      : estimatedHoursTotalRaw;
  // ---- 内容体量锚（R8，2026-10-27）----------------------------------------------------
  // 优先级：objectiveScopeHours（权威）> (scopeAnchorHours 且未污染，legacy) > keyStages×2.5 兜底。
  // objective 存在时预算**直接取 objective×1.5**；日历/节奏乘法（estimatedHoursTotalPreScope）
  // 只进 budgetDerivation.legacyArithmeticHours 做诊断，不再参与 min/floor（R8 核心）。
  // legacy 锚（含 R7-4 污染检测/双证据兜底）只在 objective 缺失时启用，既有语义原样保留。
  const scopeAnchorHoursNum = positiveFinite(timeDimensions?.scopeAnchorHours);
  const anchorPresent = scopeAnchorHoursNum !== null;
  const calendarCapacityNum = positiveFinite(timeDimensions?.calendarCapacityHours);
  const estimatedHoursSeed = Number(timeDimensions?.estimatedHours);
  // 体量证据：自报学时优先；缺失时用课次算术（totalSessions×单次分钟）——两者都没有才算无证据
  // （独立审查 H2：此前 estH 缺失被无条件当成「日历驱动」，会把 60h 真实课表砍到 15h）。
  const hoursEvidence = Number.isFinite(estimatedHoursSeed) && estimatedHoursSeed > 0
    ? estimatedHoursSeed
    : structuredHoursTotal;
  const hasCalendarCapacity = Number.isFinite(calendarCapacityNum) && (calendarCapacityNum as number) > 0;
  const calendarDrivenEvidence = hasCalendarCapacity
    && Number.isFinite(hoursEvidence as number) && (hoursEvidence as number) > 0
    && (hoursEvidence as number) >= (calendarCapacityNum as number) * 0.85;
  // 锚污染检测（2026-10-27 R7-4，独立审查 H3 收紧）：R6 实证锚被日历预算污染（estH=anchor≈capH）。
  // 三条件同时成立才判污染：①与日历容量近似相等（≤10% 且 ≤1h 容差）②体量 ≤30h（窄目标量级；
  // 74-80h 的考证锚即使贴近 cap 也是真实内容体量）③强窄目标措辞。不满足时**保留原锚**——
  // 绝不因「疑似污染」丢弃唯一护栏（R6 90h 案例：锚 45=cap 45 被判污染后无兜底 → 完全不夹）。
  const scopeAnchorPolluted = anchorPresent
    && hasCalendarCapacity
    && (scopeAnchorHoursNum as number) <= 30
    && narrowScopeSignal === true
    && Math.abs((scopeAnchorHoursNum as number) - (calendarCapacityNum as number))
      <= Math.max(1, (calendarCapacityNum as number) * 0.10);
  // 漏发兜底（2026-10-27 R7-4，独立审查 H1/H2 收紧）：仅在有**日历乘法证据**时启用，
  // 且必须满足其一：
  //   ① 强窄目标措辞 + 体量证据 ≥ 日历容量 85%（E02：22/24 + "这一件事"）
  //   ② 体量证据与日历容量几乎精确相等（≥97%，纯日历乘法，与措辞无关；E04 42/42、B19 54/54）
  // 单纯出现"只要/只想"等宽泛词、或 estH 缺失，都不再触发（前者会误伤真实大预算，后者无证据）。
  const nearExactCalendar = hasCalendarCapacity
    && Number.isFinite(hoursEvidence as number) && (hoursEvidence as number) > 0
    && Math.abs((hoursEvidence as number) - (calendarCapacityNum as number))
      <= Math.max(1, (calendarCapacityNum as number) * 0.03);
  const fallbackEligible = calendarDrivenEvidence
    && (narrowScopeSignal === true || nearExactCalendar);
  const fallbackAnchorHours = fallbackEligible
    && (!anchorPresent || scopeAnchorPolluted)
    && keyStageCount > 0
      ? Math.round(keyStageCount * 2.5 * 10) / 10
      : null;
  // legacy 生效锚：污染且兜底可用 → 兜底；污染但无兜底 → 保留原锚（宁可少夹，不可不夹）；
  // 未污染 → 原锚；缺锚 → 兜底/无。保持 R7 语义（既有单测/落库依赖）。
  const effectiveScopeAnchorHours = anchorPresent
    ? (scopeAnchorPolluted && fallbackAnchorHours !== null ? fallbackAnchorHours : scopeAnchorHoursNum)
    : fallbackAnchorHours;
  // R8：objective 与日历容量近似只告警、不弃用（高估/低估交给后续动态重排校正）。
  const objectiveScopeNearCalendar = objectiveScopeHoursNum !== null
    && hasCalendarCapacity
    && Math.abs(objectiveScopeHoursNum - (calendarCapacityNum as number))
      <= (calendarCapacityNum as number) * 0.2;
  const contentAnchor: {
    hours: number;
    source: NonNullable<BudgetDerivation['contentAnchorSource']>;
  } | null = objectiveScopeHoursNum !== null
    ? { hours: objectiveScopeHoursNum, source: 'objective_scope_hours' }
    : effectiveScopeAnchorHours !== null && effectiveScopeAnchorHours > 0
      ? {
          hours: effectiveScopeAnchorHours,
          // 污染且无兜底时保留的是原 legacy 锚（宁可少夹，不可不夹），来源仍记 scope_anchor_hours。
          source: (anchorPresent && !scopeAnchorPolluted)
            || (scopeAnchorPolluted && fallbackAnchorHours === null)
            ? 'scope_anchor_hours'
            : 'key_stages_fallback',
        }
      : null;
  const effectiveContentAnchorHours = contentAnchor?.hours ?? null;
  const estimatedHoursTotalRawFinal =
    contentAnchor?.source === 'objective_scope_hours'
      // R8（2026-10-27 外部审查收紧）：objectiveScopeHours 本身就是「客观需要多少」，
      // 直接作 targetTotalHours（1.0×）。×1.5 会让「goal 估 10h → hints 15h → core 21h」
      // 平白膨胀一倍。旧日历/节奏算术在此只留痕（legacyArithmeticHours），不参与取值；
      // 上界由 core 落库前的 1.15× 等比夹取与提示词 [0.7,1.2] 区间共同约束。
      ? contentAnchor.hours
      : Number.isFinite(effectiveContentAnchorHours as number) && (effectiveContentAnchorHours as number) > 0
        && estimatedHoursTotalPreScope !== null
        && estimatedHoursTotalPreScope > (effectiveContentAnchorHours as number) * 1.5
        ? (effectiveContentAnchorHours as number) * 1.5
        : estimatedHoursTotalPreScope;
  // 浮点收尾（2026-10-27 R7-5a）：阶段小时累加会产生 5.500000000000001h 这类 IEEE754 尾巴，
  // 落库/展示层统一保留 1 位小数；下界 0.1 防止 round 成 0 后把锚传成 0（L2）。
  // 颗粒度上界在收尾处统一钳（外评建议二）：goal 报 9.2h 的共轭判别锚在此收进 1.2h。
  const estimatedHoursTotalCapped = estimatedHoursTotalRawFinal === null
    ? null
    : granularityBounds
      ? Math.min(estimatedHoursTotalRawFinal, granularityBounds.totalHoursCap)
      : estimatedHoursTotalRawFinal;
  const estimatedHoursTotal = estimatedHoursTotalCapped === null
    ? null
    : Math.max(0.1, Math.round(estimatedHoursTotalCapped * 10) / 10);
  // ---- 大预算扩容（2026-09-27，基线 31 格实测驱动；2026-11-11 修正判据）----
  // 旧判据 `anchorMin > capacityMin && perStageHours > 6` 有两处错：
  //   ① anchorMin 是**全路径总分钟**，capacityMin 是**单阶段容量**，少乘了阶段数；
  //   ② `perStageHours > 6` 把普通 8h 课程（2-2.67h/阶段）全挡在门外——扩容从未为它们生效。
  // 现在按「每阶段锚分钟 > 单阶段容量」判断；普通路径单阶段任务上限封 5：
  // 再往上不是同一认知盲区的不同动作，而是同题复读。装不下的部分由 capacityDeficit 诚实披露，
  // 或由上游拆 key stage（不能在同一个盲区里塞 6-7 课凑时长）。
  // 例外：单阶段锚 >6h 的超大预算（490h 考证型）仍允许抬到 30——这类路径的
  // 正确解是更多阶段，但阶段数被 keyStages 锁死时，先保留旧容量，避免直接塌成几十小时。
  const capacityMin = subtaskMinutesRange[1] * subtasksPerStageRange[1];
  const anchorMin = estimatedHoursTotal !== null ? estimatedHoursTotal * 60 : null;
  const perStageAnchorMin = anchorMin !== null && targetMilestones !== null
    ? anchorMin / targetMilestones
    : null;
  const ABS_SUBTASKS_PER_STAGE_CAP = perStageAnchorMin !== null && perStageAnchorMin > 6 * 60 ? 30 : 5;
  const neededLessonCount = perStageAnchorMin !== null
    ? Math.ceil(perStageAnchorMin / subtaskMinutesRange[1])
    : null;
  const needsCapacityExpansion = neededLessonCount !== null && perStageAnchorMin !== null
    ? neededLessonCount > subtasksPerStageRange[1] && perStageAnchorMin > capacityMin
    : false;
  if (needsCapacityExpansion && neededLessonCount !== null && !oneSittingLocked) {
    // 只加「课数」，不放大「单课时长」：单课仍受用户单次坐姿校准。
    // needed 超过 5 时封顶 5，剩余缺口交给 capacityDeficit，不用同质任务硬凑。
    subtasksPerStageRange = [
      Math.max(3, Math.min(subtasksPerStageRange[0], Math.ceil(neededLessonCount / 3))),
      Math.min(ABS_SUBTASKS_PER_STAGE_CAP, Math.max(subtasksPerStageRange[1], neededLessonCount)),
    ];
  }
  // 锚定总学时透传（供 path-planning prompt 把"总预算"显式交给 LLM 分配）
  const targetTotalHours = estimatedHoursTotal;
  // perStage 从总学时反推时，上限必须被 subtasksPerStageRange 钳制：scope_size 是"问题多大"的硬约束，
  // 不能因为 goal 碰巧推断出 estimatedHours 就突破 scope 的任务密度上限（否则 micro/small 又会被撑大）。
  // 下限为 1（2026-12-05，此前硬编码 2）：一节课量级的阶段锚不该被抬成 2 个任务。
  // 2026-11-11：除数不能再写死 1.0h/任务——单课上限已被单次时长校准（20/25/35/60min），
  // 用 1h 反推会把 8h/4 阶段算成 2 个任务/阶段，再被 25min 上限压成 50min。
  const subtasksCap = subtasksPerStageRange[1];
  // 一次时长缺失时：总学时按 capacity 默认档（40 分钟）折算，锚也用同一默认值——
  // 此前这里固定 60，与折算口径不一致，只是被旧的下限 2 掩盖（下限退役后单测暴露）。
  const perTaskMinutesAnchor = sessionLengthSource === 'unknown'
    ? (oneSessionMinutes !== null ? oneSessionMinutes : 60)
    : Math.min(
        subtaskMinutesRange[1],
        Math.max(
          subtaskMinutesRange[0],
          parsedSessionMinutes
            ?? (Number.isFinite(structuredSessionMinutes) && structuredSessionMinutes > 0 ? structuredSessionMinutes : 25),
        ),
      );
  const perStageFromHours: number | null =
    targetMilestones !== null && estimatedHoursTotal !== null
      ? Math.min(
          subtasksCap,
          Math.max(1, Math.round((estimatedHoursTotal * 60) / (targetMilestones * perTaskMinutesAnchor))),
        )
      : null;
  // 无总学时信息时兜底：取体量档给的单阶段任务数下界（下限 1，2026-12-05 起不再硬抬到 2），
  // 上限仍受 subtasksPerStageRange 钳制。该值不进提示词、不裁课数，只作内部容量护栏。
  const paceFloor = subtasksPerStageRange[0];
  const fallbackPerStage = Math.min(subtasksCap, Math.max(1, paceFloor));
  const targetSubtasksPerStage: number | null =
    perStageFromHours ?? (targetMilestones !== null ? fallbackPerStage : null);
  // 2026-09-28 去等分：学时反推的锚从单点 [t,t] 改为 ±3 带。单点锚 + path-task-design
  // 「恰好 N 课」强规则 = 全路径每阶段等数（真实案例 5×10；WPS 小预算路径 5×2 同理），
  // 与各阶段学时占比脱钩。带内由逐阶段锚（stage-enrichment 的 targetSubtasksForStage）
  // 按本阶段学时定数，全局锚只兜底无学时信息的阶段。
  const effectiveSubtasksPerStageRange: [number, number] = targetSubtasksPerStage !== null
    ? (perStageFromHours !== null
        ? [Math.max(1, targetSubtasksPerStage - 3), Math.min(subtasksCap, targetSubtasksPerStage + 3)]
        : [fallbackPerStage, subtasksCap])
    : subtasksPerStageRange;
    // 注（有意豁免，非遗漏）：上面任务区间在 subtasksCap=2（一节课量级）时允许塌成 [2,2] 单点
    // ——与不变量 A（仅约束**里程碑**区间）不同：任务硬钳制本就是 ONE_SITTING 的 [1,2]
    // （clampStageTasksToHints 用 subtasksPerStageRange，不用本区间），此处单点只是把
    // "一节课 = 每段 2 任务"的锚如实交给提示词；放宽成 [2,3] 反而造成提示词与钳制不一致。

  // ---- 量级锚（2026-09-27 横向扩测驱动）：switch-data 270h 预算实得 94.5h（收缩比 0.35）——
  // 扩容块抬了结构天花板，但模型惯性仍按 ~11h/阶段、~60min/任务填充，守恒 prompt 的抽象区间被无视。
  // 显式数字锚比区间可跟随：每阶段学时锚 + 单任务分钟锚，直接随 hints JSON 进 prompt。
  // 每阶段学时锚被结构容量（任务数上限×分钟上限）钳制：预算真装不下时锚到容量上限（诚实装不下），
  // 而不是给出任务层永远填不满的账面注水锚（里程碑学时与任务分钟两张皮）。
  const structureStageCapacityHours = (effectiveSubtasksPerStageRange[1] * subtaskMinutesRange[1]) / 60;
  const rawTargetHoursPerMilestone =
    targetMilestones !== null && estimatedHoursTotal !== null
      ? Math.round((estimatedHoursTotal / targetMilestones) * 10) / 10
      : null;
  const targetHoursPerMilestone =
    rawTargetHoursPerMilestone !== null
      ? Math.min(structureStageCapacityHours, rawTargetHoursPerMilestone)
      : null;
  const targetMinutesPerTask =
    targetMilestones !== null && estimatedHoursTotal !== null && targetSubtasksPerStage !== null
      ? Math.min(
          subtaskMinutesRange[1],
          Math.round((estimatedHoursTotal * 60) / (targetMilestones * targetSubtasksPerStage)),
        )
      : null;

  // ---- 预算派生链留痕（2026-09-29 I6-3）：把「每阶段锚为什么是这个数」记下来 ----
  // 动机：实审只看到 targetHoursPerMilestone=22.4 与 targetTotalHours/targetMilestones=69.3
  // 相差 68%，两个字段都不带来源，只能记「hints 内部不自洽」；实际是容量夹（22.4 = 14 课 ×
  // 96min / 60）。留痕后「推导错」与「容量夹」当场可分。
  // 注意口径：本字段记的是**锚的夹**（用 effectiveSubtasksPerStageRange[1]，与上一行同源）；
  // 交付侧另有只读对账 skills/path-planning 的 reportBudgetConservation（用 subtasksPerStageRange[1]），
  // 两者在 effective 上界 < 原上界时会不同——所以两处都留痕，不做合并（合并即掩盖分歧）。
  const budgetDerivation: BudgetDerivation | null = estimatedHoursTotal !== null
    ? (() => {
        const requestedPerMilestone = targetMilestones !== null
          ? Math.round((estimatedHoursTotal / targetMilestones) * 10) / 10
          : null;
        const source: BudgetDerivation['source'] =
          objectiveScopeHoursNum !== null
            ? 'objective_scope_hours'
            : structuredHoursTotal !== null
              ? (totalSessions !== null && oneSessionMinutes !== null
                  ? 'structured_sessions'
                  : Number.isFinite(timeDimensions?.estimatedHours) && (timeDimensions!.estimatedHours as number) > 0
                    ? 'structured_estimated_hours'
                    : 'structured_sessions')
              : inferredBudgetCap !== null
                ? 'inferred_daily_minutes'
                : 'none';
        // 日历乘法诊断（2026-10-26 解耦）：goal 层显式给了 calendarCapacityHours 时，
        // 体量与日历容量几乎相等 ⇒ 预算不是从内容需求推出来的。
        // R8：objective 不是日历乘法，不再按「≈日历容量」判 calendarDriven；
        // 是否近日历单独记 objectiveScopeNearCalendar。
        const calendarCapacity = Number(timeDimensions?.calendarCapacityHours);
        const calendarDriven = objectiveScopeHoursNum === null
          && Number.isFinite(calendarCapacity) && calendarCapacity > 0
          ? estimatedHoursTotal >= calendarCapacity * 0.9
          : undefined;
        return {
          source,
          structuredHours: structuredHoursTotal,
          inferredCapHours: inferredBudgetCap,
          totalHours: estimatedHoursTotal,
          perMilestoneRequested: requestedPerMilestone,
          structureStageCapacityHours: targetMilestones !== null ? structureStageCapacityHours : null,
          perMilestoneAnchored: targetHoursPerMilestone,
          anchorClamped: requestedPerMilestone !== null
            && targetHoursPerMilestone !== null
            && targetHoursPerMilestone < requestedPerMilestone - 0.05,
          ...(calendarDriven === undefined ? {} : { calendarDriven }),
          scopeAnchoredHours: scopeAnchorHoursNum,
          // R7-4 可观测：legacy 锚是否被判污染、是否走了兜底、最终生效 legacy 锚值
          scopeAnchorPolluted,
          scopeAnchorFallbackHours: fallbackAnchorHours,
          effectiveScopeAnchorHours: effectiveScopeAnchorHours ?? null,
          // R8 可观测：objective 原值、最终内容锚、来源、被绕过的日历/节奏算术、承诺节奏
          objectiveScopeHours: objectiveScopeHoursNum,
          effectiveContentAnchorHours,
          contentAnchorSource: contentAnchor?.source ?? null,
          anchorSource: contentAnchor?.source ?? null,
          legacyArithmeticHours: estimatedHoursTotalPreScope,
          cadenceHours: promisedCadenceHours,
          objectiveScopeNearCalendar,
          legacyTotalWeeksIgnored: r8TimeShape && deadlineDate === null && legacyTotalWeeks !== null,
        };
      })()
    : null;

  // ---- 结构容量缺口（2026-09-29 I2b）：把「装不下」变成可观测、可复核的事实 ----
  // 口径：容量上界 = 每阶段课数上界 × 单课分钟上界 × 阶段数。该上界同时受两道**有意设计**约束——
  //   ① 每阶段 30 课封顶（防 filler 换皮复读，评审实证 B 维同质化）；
  //   ② 单课分钟上界按用户单次可用坐姿校准（一节课要能一次上完）。
  // 因此长周期/大预算诉求必然装不下，问题从来不是「要不要夹」，而是「夹了多少有没有人知道」。
  // 此前 targetHoursPerMilestone 被钳到容量上界（对规划器诚实），但缺口本身既不落库也无处可看，
  // 用户侧只见 estimatedHours 而不知自述预算被吃掉多少。
  const capacityDeficit: CapacityDeficitReport | null = (() => {
    if (targetMilestones === null || estimatedHoursTotal === null) return null;
    // 课数上界：沿用 `subtasksPerStageRange[1]`（容量扩容分支已按需抬到 ≤30）。
    // 注意：**这里不再对课数封 30**——扩容块已经把上界压到 30 以内，再封一次是恒等的；
    // 真正需要显式封顶的只有扩容块内部那个 `Math.min(30, ...)`。
    const lessonCountCap = subtasksPerStageRange[1];
    // 单课分钟上界：**必须与 targetHoursPerMilestone 的钳制口径逐字一致**（都用
    // `subtaskMinutesRange[1]`，不再额外封 90）。否则报告的容量上界会和锚脱节：
    // 用户单次坐姿只支持 30 分钟时写"上界 90 分钟"，等于把"一节课上不完"的约束瞒报。
    const lessonMinutesCap = subtaskMinutesRange[1];
    const capacityHours = (lessonCountCap * lessonMinutesCap * targetMilestones) / 60;
    const deficitRatio = 1 - capacityHours / estimatedHoursTotal;
    if (!(deficitRatio > 0.05)) return null; // 装得下（或只差一点点）→ 无需声明
    // 瓶颈来源（2026-10-24 修正）：原实现拿 needCount/needMinutes 这两个**绝对量**与 1.0001
    // 比较（量纲错位），两个分支恒假 → limitingFactor 恒为 milestone_count。且数学上三道
    // 单独补救的「相对抬升倍数」恒等于 requestedHours/capacityHours（缺口比例的倒数），
    // 倍数彼此相等、无法区分瓶颈；真正能区分的是各道的**绝对天花板**。
    // 按 2026-09-28 扩容口径——预算缺口优先由课数吸收、里程碑兜底、单课时长不作补救通道
    // （保持会话档一比一校准，2026-09-29 已去掉 90 封顶与课数口径对齐）——判据改为
    // 「单靠这一道（其余两道保持现状）能否装进其硬帽」：
    //   ① 课数：所需课数 ≤ 30（与扩容块 Math.min(30,…) 同源，防 filler 复读的有意设计）；
    //   ② 否则标 milestone_count（课数顶帽后由阶段数兜底；若阶段数也顶 HARD_MILESTONE_CAP，
    //      缺口由结构容量钳制诚实收缩，bounds 仍留三道现值供人工判断）。
    //   'lesson_minutes' 自此不再产出（枚举保留，兼容历史落库数据）。
    const needCount = (estimatedHoursTotal * 60) / (lessonMinutesCap * targetMilestones);
    const limitingFactor: CapacityDeficitReport['limitingFactor'] =
      needCount <= 30
        ? 'lesson_count'
        : 'milestone_count';
    return {
      requestedHours: Math.round(estimatedHoursTotal * 10) / 10,
      capacityHours: Math.round(capacityHours * 10) / 10,
      deficitRatio: Math.round(deficitRatio * 1000) / 1000,
      limitingFactor,
      bounds: {
        subtasksPerStage: lessonCountCap,
        subtaskMinutes: lessonMinutesCap,
        milestones: targetMilestones,
      },
    };
  })();
  // 缺口留痕由 `capacityDeficit` 随 hints 落库承担：本文件是**纯函数层**（被 coordinator / learning.service
  // 直接调用，无 logger 依赖），不在此处打日志；审计侧读 aiPromptTemplate.normalizedInput.planningHints
  // .capacityDeficit 即可拿到全部口径，不必翻日志。

  return {
    paceSignal,
    scopeSize: scope,
    milestoneRange: effectiveMilestoneRange,
    targetMilestones,
    conceptRange,
    subtasksPerStageRange: effectiveSubtasksPerStageRange,
    targetSubtasksPerStage,
    targetSubtasksForStage: null,
    targetTotalHours,
    targetHoursPerMilestone,
    rawTargetHoursPerMilestone,
    targetMinutesPerTask,
    capacityDeficit,
    budgetDerivation,
    subtaskMinutesRange,
    maxWeeks,
    maxWeeksSource,
  };
}

/**
 * 颗粒度硬上界的防御性再钳（2026-11-09 结构手术第 3 刀的装配缝隙修复）。
 * 场景：stage-enrichment 读的是 planning 阶段写进 normalizedInput.planningHints 的旧对象——
 * 会话续聊 / 缓存 analysis 产生的 hints 可能早于 scope_size 前缀链路落地，硬上界从未生效过。
 * 本函数按 scope_size 原文对既有 hints 再钳一次：区间上界、targetMilestones / targetSubtasksPerStage、
 * 总学时锚，以及由总学时派生的两根锚（每阶段学时 / 单任务分钟）——派生公式与容量口径
 * （结构容量 = 课数上界 × 单课分钟上界）与 derivePlanningHints 逐字同源，防止两张皮。
 * 只钳上界不抬下限；钳后装得下时把过期缺口报告置 null（旧报告基于未钳锚）。
 */

export * from './path-planning-hints.framing';
