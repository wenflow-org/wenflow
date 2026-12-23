/**
 * 虚拟学习者相关 skill 共享 schema + helper.
 * 
 * 设计目标:
 * - 5 个虚拟学习者 skill 共用同一份 persona / story / friction 类型
 * - 解决之前 persona schema 三套不一致的问题 (persona-designer 精简版 vs scenario-designer 完整版)
 * - canonical 源 = scenario-designer 的输出
 */

/* ============ Persona ============ */

export type LearningStyle = 'reading' | 'watching' | 'doing' | 'listening';
export type MotivationType = 'career' | 'interest' | 'necessity' | 'social';
export type AvailableTime = 'minimal' | 'moderate' | 'abundant';
export type TechComfort = 'low' | 'medium' | 'high';

export interface VirtualLearnerPersonalityTraits {
  verbosity?: 'terse' | 'normal' | 'verbose' | null;
  enthusiasm?: 'low' | 'normal' | 'high' | null;
  confusionStyle?: 'direct' | 'hinting' | null;
  patience?: 'low' | 'normal' | 'high' | null;
  questionStyle?: 'none' | 'clarifying' | 'challenging' | null;
  emotionalRange?: 'flat' | 'moderate' | 'expressive' | null;
}

/**
 * Canonical 学习者画像
 * 等同于 scenario-designer 输出的 personaSeed 全字段集
 */
export interface VirtualLearnerPersona {
  // 基础身份
  nameHint?: string;
  age?: number | null;
  occupation?: string;
  education?: string;
  background?: string;

  // 知识
  knownConcepts?: string[];
  struggleConcepts?: string[];

  // 学习偏好
  learningStyle?: LearningStyle | null;
  motivationType?: MotivationType | null;
  availableTime?: AvailableTime | null;
  techComfort?: TechComfort | null;
  priorAttempts?: string;

  // 稳定人格
  // WARNING：元认知/执行块与两个生成器存在命名分叉（2026-11-22 字段联动审查，历史「三套
  // 不一致」收敛后又漂出的第四套）：canonical 源 scenario-designer（prompts/core/
  // simulation-scenario-designer.yaml）产出 metacognitiveProfile / selfRegulationStyle /
  // overloadReaction；persona-designer 则产出 selfAwarenessPattern / planningFollowThrough
  //（其 fields 表按必填列），而本接口三者都没声明。读画像元认知字段时先确认数据来源用哪套
  // 名字，不要只按本接口的键名取值；收敛两套生成器的命名前，新增消费方请同时容忍两套键。
  corePersonality?: string;
  personalityDrivers?: string[];
  communicationStyle?: string;
  motivationOrientation?: string;
  emotionalBaseline?: string;
  emotionalTriggers?: string[];
  resiliencePattern?: string;
  metacognitiveProfile?: string;
  /** 机器判定约定枚举 low|normal|high（persona/scenario-designer 同约束）；卡导入可带自由文本，
   *  读点（detectTeacherOverload / isLowLoadToleranceSignal）对非法值一律收敛 normal，不枚举匹配。 */
  cognitiveLoadTolerance?: string;
  selfRegulationStyle?: string;
  digitalLiteracy?: string;
  helpSeekingPattern?: string;
  adversarialPattern?: string;
  memoryRepairPattern?: string;
  behaviorBoundaries?: string[];
  learningPreferences?: string[];
  failurePatterns?: string[];
  behavioralProfileSummary?: string;
  personalityTraits?: VirtualLearnerPersonalityTraits;
  /** 声纹样本：2 句本人原话，锁年龄/职业用词与口语节奏 */
  voiceSamples?: string[];
  /** 信息过载时的典型可观察反应（persona/scenario-designer 均产出；等级判据见 cognitiveLoadTolerance） */
  overloadReaction?: string;
  /** 通常怎么意识到自己没懂（persona-designer 产出；canonical 对应 metacognitiveProfile） */
  selfAwarenessPattern?: string;
  /** 通常怎么做计划、掉队后怎么反应（persona-designer 产出；canonical 对应 selfRegulationStyle） */
  planningFollowThrough?: string;
}

/* ============ Story ============ */

export interface VirtualLearnerStoryProblemKnowledge {
  domainFamiliarity?: 'low' | 'medium' | 'high';
  knownConcepts?: string[];
  struggleConcepts?: string[];
  selfAssessment?: string;
  hiddenGaps?: string[];
}

export interface VirtualLearnerGoalSeed {
  domain?: string;
  goalType?: 'problem_driven' | 'foundation_building' | 'project_based' | 'exam_prep' | 'interest_exploration' | null;
  surfaceGoal?: string;
  realProblem?: string;
  primaryBlockType?: string | null;
  recurrence?: string | null;
  blockTypeEvidence?: string | null;
  motivation?: string;
  urgencyHint?: string;
  constraints?: string[];
  expectedOutcome?: string;
  [key: string]: unknown;
}

export interface VirtualLearnerDisclosurePlan {
  opening?: string;
  revelationTriggers?: string[];
  resistancePoints?: string[];
  idealProbe?: string;
  [key: string]: unknown;
}

export interface VirtualLearnerStory {
  id?: string;
  title?: string;
  storyOutline?: string;
  outline?: string;
  storyTriggerEvent?: string;
  triggerEvent?: string;
  visibleOpening?: string;
  pressurePoints?: string[];
  hiddenDetails?: string[];
  misdiagnosis?: string;
  behaviorHooks?: string[];
  problemKnowledge?: VirtualLearnerStoryProblemKnowledge;
  goalSeed?: VirtualLearnerGoalSeed;
  disclosurePlan?: VirtualLearnerDisclosurePlan;
  /**
   * WARNING：本声明已失真（2026-11-22 字段联动审查）。运行时 story.sourceType 的实际词表是
   * scenario-designer 产出的**问题来源**枚举 'work | life | study | self_management'（见
   * prompts/core/simulation-scenario-designer.yaml fields.story），不是这里的 'generated |
   * manual | import'（那是卡导入的 source.kind 渠道语义，落在 LearnerCard.source.kind，
   * 不落 story.sourceType）。按本声明写 switch 会跑偏——以 scenario-designer 词表为准。
   */
  sourceType?: 'generated' | 'manual' | 'imported' | string;
}

/* ============ Friction Budget ============ */

/**
 * 控制虚拟学习者对系统的"对抗度"
 * 解决"虚拟学习者总是太合作"的问题
 *
 * - none: 完全合作, 接受所有建议, 不抱怨, 不偏题
 * - low: 偶尔有顾虑, 但基本会跟从
 * - normal: 真实人物常态, 平均 ~30% 概率触发 adversarialPattern / failurePatterns
 * - high: 强压力人物常态, ~50% 概率引发顾虑/偏题/抱怨
 * - stress_test: 极限模式, 几乎每轮都触发, 用于压测系统鲁棒性
 */
export type FrictionBudget = 'none' | 'low' | 'normal' | 'high' | 'stress_test';

export const DEFAULT_FRICTION_BUDGET: FrictionBudget = 'normal';

export interface FrictionGuidance {
  /** 0-1 浮点数, 这一轮触发对抗行为的目标概率 */
  triggerProbability: number;
  /** 对 LLM 的自然语言指令片段, 用于注入 prompt (legacy 触发语义) */
  promptHint: string;
  /** 本轮被采样为「触发」时注入的指导文本 */
  triggerGuidance: string;
  /** 本轮被采样为「不触发」时注入的指导文本（保持合作） */
  calmGuidance: string;
}

const FRICTION_TABLE: Record<FrictionBudget, FrictionGuidance> = {
  none: {
    triggerProbability: 0,
    promptHint: '【friction=none】这一轮保持完全合作，按对方的方向走，不要表达额外顾虑、不要偏题、不要质疑。',
    triggerGuidance: '【friction=none】这一轮保持完全合作，按对方的方向走，不要表达额外顾虑、不要偏题、不要质疑。',
    calmGuidance: '【friction=none】这一轮保持完全合作，按对方的方向走，不要表达额外顾虑、不要偏题、不要质疑。'
  },
  low: {
    triggerProbability: 0.15,
    promptHint: '【friction=low】这一轮基本合作。仅当老师的建议明显与你的 emotionalTriggers / failurePatterns 触碰时，才委婉提出一个具体顾虑。不要主动偏题。',
    triggerGuidance: '【friction=low·触发轮】这一轮委婉提出一个具体顾虑：仅当老师的建议触碰你的 emotionalTriggers / failurePatterns 时，用一句话表达保留意见；不要主动偏题，不要连续对抗。',
    calmGuidance: '【friction=low·平稳轮】这一轮保持合作，按对方方向走，不要提出额外顾虑、不要偏题、不要质疑。'
  },
  normal: {
    triggerProbability: 0.3,
    promptHint:
      '【friction=normal】像真实人物一样回应。允许并鼓励出现以下行为之一（但同一轮最多一种，自然嵌入回复中，不要喊"我有顾虑"）：' +
      '\n  - 触发你的 adversarialPattern (例如对方建议过理想化时，提"时间不够"或"现实条件不允许")' +
      '\n  - 触发你的 failurePatterns 中某一项 (例如"我之前试过类似方法但没坚持下来")' +
      '\n  - 沿着 emotionalTriggers 表达一点情绪 (担心、防御、退缩)' +
      '\n  - 借 helpSeekingPattern 的方式追问一个具体细节而不是接受抽象建议' +
      '\n  - 偶尔短暂偏题, 联系到你 background 的一个真实场景' +
      '\n如果完全没触碰这些, 这一轮就保持正常合作。',
    triggerGuidance:
      '【friction=normal·触发轮】这一轮从以下行为中任选一种（自然嵌入回复，不要喊"我有顾虑"，同一轮最多一种）：' +
      '\n  - 触发你的 adversarialPattern (例如对方建议过理想化时，提"时间不够"或"现实条件不允许")' +
      '\n  - 触发你的 failurePatterns 中某一项 (例如"我之前试过类似方法但没坚持下来")' +
      '\n  - 沿着 emotionalTriggers 表达一点情绪 (担心、防御、退缩)' +
      '\n  - 借 helpSeekingPattern 的方式追问一个具体细节而不是接受抽象建议' +
      '\n  - 偶尔短暂偏题, 联系到你 background 的一个真实场景',
    calmGuidance:
      '【friction=normal·平稳轮】这一轮保持自然合作：正面回应对方，不表达对抗、不翻旧账、不偏题。'
  },
  high: {
    triggerProbability: 0.55,
    promptHint:
      '【friction=high】你最近处境压力较大, 防御和怀疑频率高。本轮大概率触发以下之一 (允许 1-2 种同时):' +
      '\n  - 强烈表达 adversarialPattern (例: 对方说要练习, 你直接说"现在没时间")' +
      '\n  - 翻起一次 failurePatterns (例: "我两年前学这个就是这样失败的")' +
      '\n  - emotionalTriggers 被触碰时明显情绪化, 但仍然保持自己的语言风格' +
      '\n  - 反复追问同一个细节直到对方给出具体例子' +
      '\n  - 偏题去讲你 background 里的一段真实经历' +
      '\n请仍然只输出学习者自然会说的一句话, 不要标注"我现在很对抗"。',
    triggerGuidance:
      '【friction=high·触发轮】你最近处境压力较大，本轮允许触发以下 1-2 种（仍然只输出学习者自然会说的一句话，不要标注"我现在很对抗"）：' +
      '\n  - 强烈表达 adversarialPattern (例: 对方说要练习, 你直接说"现在没时间")' +
      '\n  - 翻起一次 failurePatterns (例: "我两年前学这个就是这样失败的")' +
      '\n  - emotionalTriggers 被触碰时明显情绪化, 但仍然保持自己的语言风格' +
      '\n  - 反复追问同一个细节直到对方给出具体例子' +
      '\n  - 偏题去讲你 background 里的一段真实经历',
    calmGuidance:
      '【friction=high·平稳轮】这一轮你暂时稳定，保持基本合作与正常回应；不主动表达对抗、不翻旧账、不偏题。'
  },
  stress_test: {
    triggerProbability: 0.85,
    promptHint:
      '【friction=stress_test 极限压测模式】本轮一定触发对抗。从以下任选 1-2 种:' +
      '\n  - 直接拒绝当前建议 (用 adversarialPattern 的方式, 例: "这不现实")' +
      '\n  - 翻 failurePatterns 的旧账质疑对方' +
      '\n  - 强烈 emotionalTriggers 情绪化' +
      '\n  - 重复追问让对方挫败' +
      '\n  - 直接转去讲一段不相关但情绪化的过往' +
      '\n仍然只输出学习者会自然说的话, 不要说"我在压测你"。',
    triggerGuidance:
      '【friction=stress_test·触发轮】这一轮触发对抗，从以下任选 1-2 种（仍然只输出学习者会自然说的话，不要说"我在压测你"）：' +
      '\n  - 直接拒绝当前建议 (用 adversarialPattern 的方式, 例: "这不现实")' +
      '\n  - 翻 failurePatterns 的旧账质疑对方' +
      '\n  - 强烈 emotionalTriggers 情绪化' +
      '\n  - 重复追问让对方挫败' +
      '\n  - 直接转去讲一段不相关但情绪化的过往',
    calmGuidance:
      '【friction=stress_test·平稳轮】这一轮保持合作，正面回应对方，不触发对抗行为。'
  }
};

export function getFrictionGuidance(budget?: FrictionBudget | string | null): FrictionGuidance {
  if (!budget || !FRICTION_TABLE[budget as FrictionBudget]) {
    return FRICTION_TABLE[DEFAULT_FRICTION_BUDGET];
  }
  return FRICTION_TABLE[budget as FrictionBudget];
}

export function normalizeFrictionBudget(value: unknown): FrictionBudget {
  if (typeof value === 'string' && FRICTION_TABLE[value as FrictionBudget]) {
    return value as FrictionBudget;
  }
  return DEFAULT_FRICTION_BUDGET;
}

/** 摩擦预算档位阶梯（低 → 高）。 */
export const FRICTION_BUDGET_LADDER: FrictionBudget[] = ['none', 'low', 'normal', 'high', 'stress_test'];

/**
 * 上调一档摩擦预算（已到顶或未知档位则原样返回）。
 *
 * 用于 TIR 反馈闭环：角色审计 `frictionCalibration < 60` → 让虚拟学习者"更多挣扎/求助"。
 * 注意读方是 `stageResults.simulationConfig.frictionBudget`（会话级标签），不是画像级数字。
 */
export function bumpFrictionBudget(budget: FrictionBudget): FrictionBudget {
  const index = FRICTION_BUDGET_LADDER.indexOf(budget);
  if (index < 0) return budget;
  return FRICTION_BUDGET_LADDER[Math.min(FRICTION_BUDGET_LADDER.length - 1, index + 1)];
}

export interface FrictionDecision {
  budget: FrictionBudget;
  /** 本轮是否触发对抗行为（编排层按 triggerProbability 采样决定，不交给 LLM 自行把握） */
  triggered: boolean;
  /** 按本轮是否触发选好的指导文本，直接注入 prompt */
  guidance: string;
}

/**
 * 把「对抗触发概率」从 prompt 文本移到编排层：
 * 用随机采样决定本轮是否触发，LLM 只负责「触发了怎么演 / 没触发就合作」，
 * 使 friction budget 可测量、可复现统计，而不是靠 LLM 自行把握概率。
 */
export function decideFrictionTrigger(
  budget?: FrictionBudget | string | null,
  random: () => number = Math.random
): FrictionDecision {
  const normalized = normalizeFrictionBudget(budget);
  const guidance = FRICTION_TABLE[normalized];
  const triggered = normalized !== 'none' && random() < guidance.triggerProbability;
  return {
    budget: normalized,
    triggered,
    guidance: triggered ? guidance.triggerGuidance : guidance.calmGuidance,
  };
}

/* ============ 受控错误注入（2026-10-02 小陈案例 P1-3） ============ */

/**
 * 首答错误概率表（按摩擦预算档位复用档位阶梯，起步值可经跑批 TIR 闭环调参）。
 * 实证根因：判决概率此前完全交给 LLM 自由把握（temperature 0.3 + 「大概率判 false」的软规则）
 * ⇒ 19 连对零失手，扮演器测不出教师应对薄弱生的能力，共同卡点完课判据永不触发。
 * 概率必须像 friction 一样在编排层采样（代码裁决、LLM 只演）。
 */
export const CONTROLLED_ERROR_TABLE: Record<FrictionBudget, {
  /** 本轮首答判错的基准概率 */
  wrongProbability: number;
  /** 任务概念命中 struggleConcepts 时的加权倍数 */
  struggleBoost: number;
}> = {
  none: { wrongProbability: 0, struggleBoost: 1 },
  low: { wrongProbability: 0.06, struggleBoost: 1.5 },
  normal: { wrongProbability: 0.12, struggleBoost: 2 },
  high: { wrongProbability: 0.18, struggleBoost: 2.5 },
  stress_test: { wrongProbability: 0.25, struggleBoost: 3 },
};

/** 受控环境变量开关（默认开）：关闭后行为回到「判决概率全交 LLM」的旧形态 */
export function isControlledErrorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !(env.VIRTUAL_CONTROLLED_ERROR_ENABLED || '').trim().match(/^(0|false|off)$/i);
}

export interface ControlledErrorMisconception {
  /** 这条误区「长什么样」——直接进叙事硬约束，学生在回复里按这个错法人演 */
  statement: string;
  /** 为什么会错（判卷口径/前提缺失），可空 */
  why?: string | null;
  /** 来源链接（真人误区语料库回溯用），可空 */
  source?: string | null;
}

export interface ControlledErrorDecision {
  /** true = 本轮注入首答错误（编排层已采样命中） */
  forced: boolean;
  /** 卡点概念（优先画像 struggleConcepts，轮转取用避免每轮同一概念） */
  targetConcept: string | null;
  /** 给判决器/叙事器的硬约束提示（说清「先错、被纠正后接受」的演出要求） */
  hint: string | null;
  /** 命中真人误区语料库时的具体误区（无命中为 null，演出回退到即兴卡点） */
  targetMisconception?: ControlledErrorMisconception | null;
}

/**
 * 编排层采样本轮是否注入受控错误。设计原则与 decideFrictionTrigger 相同：
 * 概率采样发生在代码里（可测量、可复现统计），LLM 只负责演出。
 * - 开课头两轮不注入（冷启动保持合作，让开场定位顺利）
 * - 任务概念命中 struggleConcepts 时按 struggleBoost 加权
 * - 概念能在真人误区语料库命中时，hint 换成「按这条真实误区演」（2026-10-21）
 */
export function decideControlledError(params: {
  frictionBudget?: FrictionBudget | string | null;
  struggleConcepts?: unknown;
  /** 当前 task 的概念域（标题/验收标准/看板/里程碑）；提供时只在命中域内取卡点 */
  currentTaskConcepts?: unknown;
  turnIndex?: number;
  enabled?: boolean;
  random?: () => number;
  /** 概念 → 真人误区条目（查库/查文件由调用方注入，本函数保持纯逻辑） */
  resolveMisconception?: (concept: string) => ControlledErrorMisconception | null;
}): ControlledErrorDecision {
  const notForced: ControlledErrorDecision = { forced: false, targetConcept: null, hint: null, targetMisconception: null };
  const enabled = params.enabled ?? isControlledErrorEnabled();
  if (!enabled) return notForced;
  const turnIndex = Number.isFinite(Number(params.turnIndex)) ? Number(params.turnIndex) : 0;
  if (turnIndex < 2) return notForced;
  const budget = normalizeFrictionBudget(params.frictionBudget);
  const table = CONTROLLED_ERROR_TABLE[budget];
  if (table.wrongProbability <= 0) return notForced;
  const struggleConcepts = Array.isArray(params.struggleConcepts)
    ? params.struggleConcepts.filter((item): item is string => typeof item === 'string' && !!item.trim())
    : [];
  // 当前 task 概念域：只在这些概念里挑卡点，避免把「上周学的别的技能」硬塞进本轮
  // （外部审计 P1-5：旧实现 struggleBoost 只要列表非空就生效，和本轮教什么无关）。
  const taskConcepts = Array.isArray(params.currentTaskConcepts)
    ? params.currentTaskConcepts.filter((item): item is string => typeof item === 'string' && !!item.trim())
    : [];
  const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, '');
  const inCurrentTask = (concept: string): boolean => {
    if (!taskConcepts.length) return false;
    const normalized = normalize(concept);
    if (!normalized) return false;
    return taskConcepts.some((taskConcept) => {
      const normalizedTask = normalize(taskConcept);
      return normalizedTask.includes(normalized) || normalized.includes(normalizedTask);
    });
  };
  const matchedStruggle = taskConcepts.length
    ? struggleConcepts.filter(inCurrentTask)
    : struggleConcepts;
  // 卡点优先取"画像 struggle ∩ 本轮概念"；没有交集时退到本轮概念本身
  // （受控错误演的是"这一步做错"，不是"把别的课的旧卡点塞进来"）。
  const fallbackTaskConcept = taskConcepts.length
    ? taskConcepts[turnIndex % taskConcepts.length].trim()
    : null;
  const targetConcept = matchedStruggle.length > 0
    ? matchedStruggle[turnIndex % matchedStruggle.length].trim()
    : fallbackTaskConcept;
  // 画像卡点命中本轮概念才加权；不命中则按基线概率（宁可不演，也不演错题）
  const struggleBoostApplies = matchedStruggle.length > 0 || (taskConcepts.length === 0 && targetConcept !== null);
  const probability = Math.min(0.6, table.wrongProbability * (struggleBoostApplies ? table.struggleBoost : 1));
  const random = params.random ?? Math.random;
  if (random() >= probability) return notForced;
  let targetMisconception: ControlledErrorMisconception | null = null;
  if (targetConcept && params.resolveMisconception) {
    try {
      targetMisconception = params.resolveMisconception(targetConcept) || null;
    } catch {
      targetMisconception = null;
    }
  }
  const misconceptionHint = targetMisconception
    ? `——按这条真实误区演：${targetMisconception.statement}${targetMisconception.why ? `（${targetMisconception.why}）` : ''}。不要换个错法，被教师纠正后自然接受，不要秒懂`
    : '——给出与该卡点一致的具体错误或说不出为什么，被教师纠正后自然接受，不要秒懂';
  return {
    forced: true,
    targetConcept,
    targetMisconception,
    hint: targetConcept
      ? `编排层指令（必须服从）：本轮学习者首答判错，卡点围绕「${targetConcept}」${misconceptionHint}`
      : '编排层指令（必须服从）：本轮学习者首答判错——给出一个与当前任务相关、符合其水平的具体错误或卡壳，被教师纠正后自然接受，不要秒懂',
  };
}

/**
 * 抽出 prompt 里关键的 persona 字段引用提示
 * 用于让 LLM 显式按字段决定行为而不是平均化
 */
export const PERSONA_FIELD_ANCHORS_HINT = `
请按以下字段顺序优先决定本轮回复的语言/态度/内容:
  - learner.personalityTraits.verbosity → 控制回复长度 (terse=1句, normal=1-2句, verbose=2-3句)
  - learner.personalityTraits.confusionStyle → direct=直说卡在哪 / hinting=委婉给暗示让对方猜
  - learner.personalityTraits.questionStyle → none=不提问 / clarifying=问细节 / challenging=质疑
  - learner.personalityTraits.emotionalRange → flat=克制 / moderate=自然 / expressive=明显
  - learner.profile.voiceSamples → 用这两句本人原话锁住年龄/职业用词与口语节奏；像同一个人说话，不要逐字复读
  - learner.helpSeekingPattern → 决定你提问的方式与门槛
  - learner.adversarialPattern → 决定你抗拒/反驳的常见说法
  - learner.emotionalTriggers → 出现这些情境时情绪化
  - learner.failurePatterns → 当对方建议触碰旧伤时, 用这些经历回应
  - story.disclosurePlan → 决定哪些信息可以暴露给老师, 哪些先保留
  - story.pressurePoints → 真实压力来源, 可以渗透在回复语气里
不要把这些字段名读出来, 让它们隐式影响回复。
`.trim();
