import {
  SkillDefinition,
  SkillExecutionResult,
} from '../protocol';
import { callPrompt } from '../../composers/prompt-composer';
import { mapSkillOutputEnvelope } from '../../services/prompt-lab/envelope-adapter';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { logger } from '../../utils/logger';

export const VIRTUAL_LEARNER_SCENARIO_DESIGNER_MAX_TOKENS = 8000;
export const VIRTUAL_LEARNER_SCENARIO_DESIGNER_TEMPERATURE = 0.9;

// File-as-Truth：运行时生效的 ACTIVE prompt 由 prompts/core/*.yaml 编译而来，
// 这里只从编译产物加载，不内嵌第二份 prompt，避免双源漂移。
export const VIRTUAL_LEARNER_SCENARIO_DESIGNER_PROMPT =
  loadPromptFile('skill:simulation-scenario-designer')?.systemPrompt || '';

export const virtualLearnerScenarioDesignerDefinition: SkillDefinition = {
  name: 'simulation-scenario-designer',
  displayName: '虚拟学习者场景设计器',
  version: '1.1.0',
  category: 'generation',
  description: '为虚拟学习者实验生成随机任务、目标切片与匹配画像',
  inputSchema: {
    type: 'object',
    properties: {
      preferredDomains: { type: 'array' },
      preferredGoalTypes: { type: 'array' },
      preferredLevels: { type: 'array' },
      preferredMotivations: { type: 'array' },
      avoidDomains: { type: 'array' },
      candidateDomains: { type: 'array' },
      candidatePersonas: { type: 'array' },
      recentScenarioHints: { type: 'array' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      personaSeed: { type: 'object' },
      story: { type: 'object' },
      consistencyNotes: { type: 'array' },
    },
  },
  capabilities: ['virtual-learner-scenario-design', 'persona-goal-matching'],
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0,
  }
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function normalizeString(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const sanitized = sanitizeGeneratedText(value);
  return sanitized || null;
}

function sanitizeGeneratedText(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/\b(plan|build) mode\b/gi, ' ')
    .replace(/\s*CRITICAL:\s*/gi, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function normalizeStringArray(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return fallback;
  const list = value as unknown[];
  const next = list
    .map((item) => normalizeString(item))
    .filter((item): item is string => !!item);
  return next.length ? Array.from(new Set(next)) : fallback;
}

function isAllowedEnum<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && allowed.includes(value as T);
}

// 问题类型标注（core.yaml fields.goalSeed 定义）：主阻塞类型 + 复发性 + 判定依据。
// 枚举值必须与 prompts/core/simulation-scenario-designer.yaml 保持一致。
export const PRIMARY_BLOCK_TYPES = [
  'capability',
  'oneoff_operation',
  'environment_tooling',
  'permission_process',
  'emotion_relationship',
] as const;
export type PrimaryBlockType = typeof PRIMARY_BLOCK_TYPES[number];

export const RECURRENCE_TYPES = ['oneoff', 'recurring'] as const;
export type RecurrenceType = typeof RECURRENCE_TYPES[number];

/**
 * recurrence 归一（2026-11-11 外部评审隐患 4）：
 * Goal 层 understanding.recurrence 的枚举是 oneoff|recurring，scenario-designer 旧口径是
 * once|recurring。两套名字会让自动对账脚本在 `story.goalSeed.recurrence === understanding.recurrence`
 * 上误判（once !== oneoff）。这里统一输出 oneoff，同时把历史/模型偶发的 once 当别名收下。
 */
export function normalizeRecurrence(value: unknown): RecurrenceType | null {
  const raw = normalizeString(value);
  if (raw === 'once') return 'oneoff';
  return isAllowedEnum(raw, RECURRENCE_TYPES) ? raw : null;
}

/** normalizeStory 里 goalSeed 的三个问题类型标注字段（均可空，非法/缺失时置 null）。 */
export interface GoalSeedBlockAnnotation {
  primaryBlockType: PrimaryBlockType | null;
  recurrence: RecurrenceType | null;
  blockTypeEvidence: string | null;
}

/**
 * 清洗传入的 existingPersonaSeed 中 enum 字段到白名单内。
 *
 * 背景：历史脏链路曾把非法 enum（如 motivationType="internal"）写进 existingPersonaSeed；
 * prompt 规则要求"必须遵守 existingPersonaSeed"，模型会照抄非法值 → validator 失败 → 脏数据自我延续。
 * 此处只对已知 enum 字段做白名单校正（非法值纠正到 persona normalize 同款默认），不改动其他字段。
 */
const EXISTING_PERSONA_ENUM_WHITELISTS: Record<string, { allowed: string[]; fallback: string }> = {
  learningStyle: { allowed: ['reading', 'watching', 'doing', 'listening'], fallback: 'doing' },
  motivationType: { allowed: ['career', 'interest', 'necessity', 'social'], fallback: 'career' },
  availableTime: { allowed: ['minimal', 'moderate', 'abundant'], fallback: 'moderate' },
  techComfort: { allowed: ['low', 'medium', 'high'], fallback: 'medium' },
  sourceType: { allowed: ['work', 'life', 'study', 'self_management'], fallback: 'work' },
};

function sanitizeExistingPersonaSeed(seed: unknown): unknown {
  if (!seed || typeof seed !== 'object') return seed;
  const next: Record<string, unknown> = Array.isArray(seed)
    ? [...seed] as unknown[] & Record<string, unknown>
    : { ...(seed as Record<string, unknown>) };
  for (const [field, { allowed, fallback }] of Object.entries(EXISTING_PERSONA_ENUM_WHITELISTS)) {
    const value = next[field];
    if (value !== undefined && value !== null && !isAllowedEnum(value, allowed)) {
      next[field] = fallback;
    }
  }
  // personalityTraits 子枚举
  if (next.personalityTraits && typeof next.personalityTraits === 'object') {
    const traits: Record<string, unknown> = { ...(next.personalityTraits as Record<string, unknown>) };
    const traitWhitelists: Record<string, { allowed: string[]; fallback: string }> = {
      verbosity: { allowed: ['terse', 'normal', 'verbose'], fallback: 'normal' },
      enthusiasm: { allowed: ['low', 'normal', 'high'], fallback: 'normal' },
      confusionStyle: { allowed: ['direct', 'hinting'], fallback: 'direct' },
      patience: { allowed: ['low', 'normal', 'high'], fallback: 'normal' },
      questionStyle: { allowed: ['none', 'clarifying', 'challenging'], fallback: 'clarifying' },
      emotionalRange: { allowed: ['flat', 'moderate', 'expressive'], fallback: 'moderate' },
    };
    for (const [field, { allowed, fallback }] of Object.entries(traitWhitelists)) {
      const value = traits[field];
      if (value !== undefined && value !== null && !isAllowedEnum(value, allowed)) {
        traits[field] = fallback;
      }
    }
    next.personalityTraits = traits;
  }
  return next;
}

function normalizeDisclosurePlan(raw: unknown) {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return {
    opening: normalizeString(data.opening),
    revelationTriggers: normalizeStringArray(data.revelationTriggers),
    resistancePoints: normalizeStringArray(data.resistancePoints),
    idealProbe: normalizeString(data.idealProbe)
  };
}

function normalizeProblemKnowledge(raw: unknown) {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  // D13（A/B 报告 2026-10-13）：同一概念不得同时出现在 known 与 struggle（struggle 优先，
  // 与 persona-designer 同口径）。story.problemKnowledge 会直接落库为画像的 known/struggle 列。
  const struggleConcepts = normalizeStringArray(data.struggleConcepts)
  const struggleSet = new Set(struggleConcepts)
  const domainFamiliarity = data.domainFamiliarity;
  return {
    domainFamiliarity: isAllowedEnum(domainFamiliarity, ['low', 'medium', 'high']) ? domainFamiliarity : null,
    knownConcepts: normalizeStringArray(data.knownConcepts).filter((c) => !struggleSet.has(c)),
    struggleConcepts,
    selfAssessment: normalizeString(data.selfAssessment),
    hiddenGaps: normalizeStringArray(data.hiddenGaps)
  };
}

export function normalizeStory(raw: unknown) {
  const root = asRecord(raw);
  const goalSeed = root.goalSeed && typeof root.goalSeed === 'object'
    ? root.goalSeed as Record<string, unknown>
    : {};
  const sourceType = root.sourceType;
  const goalType = goalSeed.goalType;
  const primaryBlockType = goalSeed.primaryBlockType;

  return {
    id: normalizeString(root.id) || undefined,
    title: normalizeString(root.title),
    sourceType: isAllowedEnum(sourceType, ['work', 'life', 'study', 'self_management']) ? sourceType : null,
    storyOutline: normalizeString(root.storyOutline),
    triggerEvent: normalizeString(root.triggerEvent),
    visibleOpening: normalizeString(root.visibleOpening),
    hiddenDetails: normalizeStringArray(root.hiddenDetails),
    misdiagnosis: normalizeString(root.misdiagnosis),
    pressurePoints: normalizeStringArray(root.pressurePoints),
    behaviorHooks: normalizeStringArray(root.behaviorHooks),
    problemKnowledge: normalizeProblemKnowledge(root.problemKnowledge),
    goalSeed: {
      domain: normalizeString(goalSeed.domain),
      goalType: isAllowedEnum(goalType, ['problem_driven', 'foundation_building', 'project_based', 'exam_prep', 'interest_exploration']) ? goalType : null,
      surfaceGoal: normalizeString(goalSeed.surfaceGoal),
      realProblem: normalizeString(goalSeed.realProblem),
      // 问题类型标注：非法枚举 / 缺失一律置 null，不默认成 capability，避免把模型偏向藏起来。
      primaryBlockType: isAllowedEnum(primaryBlockType, PRIMARY_BLOCK_TYPES) ? primaryBlockType : null,
      recurrence: normalizeRecurrence(goalSeed.recurrence),
      blockTypeEvidence: normalizeString(goalSeed.blockTypeEvidence),
      motivation: normalizeString(goalSeed.motivation),
      urgencyHint: normalizeString(goalSeed.urgencyHint),
      constraints: normalizeStringArray(goalSeed.constraints),
      expectedOutcome: normalizeString(goalSeed.expectedOutcome)
    },
    disclosurePlan: normalizeDisclosurePlan(root.disclosurePlan)
  };
}

const DEFAULT_CANDIDATE_DOMAINS = [
  '番茄工作法与时间管理',
  '课堂复盘与总结',
  '需求拆解',
  '向上汇报表达',
  'SQL 基础查询',
  'Python 基础',
  'Excel 数据处理',
  '英语口语表达',
  '备考规划',
  '个人记账与财务整理',
  '亲子沟通',
  '演讲与公开表达',
  '阅读方法',
  '健身习惯建立',
  '写作与结构表达',
];

const DEFAULT_CANDIDATE_PERSONAS = [
  '销售主管，常被临时消息打断',
  '运营专员，最近要独立做复盘',
  '产品经理，方案总是越写越散',
  '教培老师，课后复盘全凭感觉',
  '求职转行者，自学总在开头放弃',
  '大三学生，备考节奏很乱',
  '二胎妈妈，想重新建立学习时间',
  '门店店长，排班和复盘都很碎片化',
  '客服组长，沟通记录难以整理',
  '自由职业设计师，项目切换频繁',
  '财务助理，月末报表压力大',
  '社区工作者，信息整理任务很多',
  '短视频创作者，选题和复盘混乱',
  '大学辅导员，事务多且优先级难排',
  '高中英语老师，想提升讲后总结质量',
];

const DEFAULT_RECENT_SCENARIO_HINTS = [
  '避免连续生成 Excel 报表整理类场景',
  '避免连续生成 市场/运营 初学者 的组合',
  '避免连续生成 problem_driven + necessity 的单一搭配',
  '避免 nameHint 总是小陈/小张这类重复模板',
];

/**
 * 学段与年龄一致性校验（P1-15，与 persona-designer 同款；本文件为历史二次固化点
 * index.ts:255 的 Math.max(18, Math.min(60, age))——同一套规则在此同步，
 * 学生身份而 age 越出学段区间 → 校验失败重试，不夹值）。
 */
const SCENARIO_STAGE_AGE_RANGES = [
  { stage: '小学', min: 6, max: 13 },
  { stage: '初中', min: 11, max: 16 },
  { stage: '高中', min: 14, max: 19 },
] as const;

/** 家长/教师/陪读等非学生语境词——命中即不判为「该学段的学生」。 */
const SCENARIO_NON_STUDENT_CONTEXT = /家长|妈妈|爸爸|父母|陪读|家长群|老师|教师|家教|辅导员|班主任|教资|教师编|家长会/;

/** 从身份文本（nameHint/occupation/education）识别「本人是该学段的学生」（不扫 background，避免家长/教师语境误伤）。 */
export function detectScenarioStudentStage(seed: unknown): '小学' | '初中' | '高中' | null {
  const root = asRecord(seed);
  const fields = [root.nameHint, root.occupation, root.education]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  if (!fields.length) return null;
  const idText = fields.join(' ');
  // 高等教育/职校阶段不做年龄区间约束（成人回炉、专升本、考研跨度大）
  if (/大学|本科|大专|高职|大[一二三四]|研究生|硕士|博士|考研|职校|中专|技校|职高|中职/.test(idText)) return null;
  // 逐字段判定：某字段带家长/教师语境只跳过该字段（nameHint 写「妈妈陪学」不影响 occupation 里的学生身份）
  for (const field of fields) {
    if (SCENARIO_NON_STUDENT_CONTEXT.test(field)) continue;
    if (!/学生|在读|年级|在校|应届|考生|复读|女生|男生/.test(field)) continue;
    // 顺序敏感：「高中三年级」不能被 [一二三四五六]年级 判成小学
    if (/高中|高[一二三]/.test(field)) return '高中';
    if (/初中|初[一二三]|[七八九]年级/.test(field)) return '初中';
    if (/小学|[一二三四五六]年级/.test(field)) return '小学';
  }
  return null;
}

/** 学段-年龄一致性：越界返回失败原因（供 validateScenarioOutput 重试），不夹值。 */
export function validateScenarioStageAge(seed: unknown): { valid: boolean; failureReason?: string } {
  const root = asRecord(seed);
  const stage = detectScenarioStudentStage(root);
  if (!stage) return { valid: true };
  const range = SCENARIO_STAGE_AGE_RANGES.find((item) => item.stage === stage)!;
  const age = Number(root.age);
  if (!Number.isFinite(age)) return { valid: true };
  if (age < range.min || age > range.max) {
    return {
      valid: false,
      failureReason: `SCENARIO_OUTPUT_INVALID: age=${age} 与学段「${stage}」不一致（${stage}学段合理区间 ${range.min}-${range.max}）——请修正 age 使其与身份学段相符，不要改身份学段去迁就年龄`,
    };
  }
  return { valid: true };
}

export function normalizeScenarioOutput(raw: unknown) {
  const root = asRecord(raw);
  const storyRaw = root.story && typeof root.story === 'object' ? root.story : null;
  const personaSeed: Record<string, unknown> = root.personaSeed && typeof root.personaSeed === 'object'
    ? root.personaSeed as Record<string, unknown>
    : {};

  const normalizedStory = normalizeStory(storyRaw || {});

  // D13（A/B 报告 2026-10-13）：personaSeed 同一概念不得同时出现在 known 与 struggle（struggle 优先）。
  const struggleConcepts = normalizeStringArray(personaSeed.struggleConcepts);
  const struggleSet = new Set(struggleConcepts);
  const personalityTraits = asRecord(personaSeed.personalityTraits);
  const learningStyle = personaSeed.learningStyle;
  const motivationType = personaSeed.motivationType;
  const availableTime = personaSeed.availableTime;
  const techComfort = personaSeed.techComfort;
  const traitsVerbosity = personalityTraits.verbosity;
  const traitsEnthusiasm = personalityTraits.enthusiasm;
  const traitsConfusionStyle = personalityTraits.confusionStyle;
  const traitsPatience = personalityTraits.patience;
  const traitsQuestionStyle = personalityTraits.questionStyle;
  const traitsEmotionalRange = personalityTraits.emotionalRange;

  return {
    personaSeed: {
      nameHint: normalizeString(personaSeed.nameHint),
      // P1-15：去掉 [18,60] 硬夹（与 persona-designer 同款二次固化点）。学段-年龄一致性由
      // validateScenarioOutput 校验（越界重试而非夹值）；此处只做通用合理区间兜底（3-100）。
      age: Number.isFinite(Number(personaSeed.age))
        ? Math.max(3, Math.min(100, Number(personaSeed.age)))
        : null,
      occupation: normalizeString(personaSeed.occupation),
      education: normalizeString(personaSeed.education),
      background: normalizeString(personaSeed.background),
      knownConcepts: normalizeStringArray(personaSeed.knownConcepts).filter((c) => !struggleSet.has(c)),
      struggleConcepts,
      learningStyle: isAllowedEnum(learningStyle, ['reading', 'watching', 'doing', 'listening']) ? learningStyle : null,
      motivationType: isAllowedEnum(motivationType, ['career', 'interest', 'necessity', 'social']) ? motivationType : null,
      availableTime: isAllowedEnum(availableTime, ['minimal', 'moderate', 'abundant']) ? availableTime : null,
      techComfort: isAllowedEnum(techComfort, ['low', 'medium', 'high']) ? techComfort : null,
      priorAttempts: normalizeString(personaSeed.priorAttempts) || undefined,
      corePersonality: normalizeString(personaSeed.corePersonality),
      personalityDrivers: normalizeStringArray(personaSeed.personalityDrivers),
      communicationStyle: normalizeString(personaSeed.communicationStyle),
      motivationOrientation: normalizeString(personaSeed.motivationOrientation),
      emotionalBaseline: normalizeString(personaSeed.emotionalBaseline),
      emotionalTriggers: normalizeStringArray(personaSeed.emotionalTriggers),
      resiliencePattern: normalizeString(personaSeed.resiliencePattern),
      metacognitiveProfile: normalizeString(personaSeed.metacognitiveProfile),
      cognitiveLoadTolerance: normalizeString(personaSeed.cognitiveLoadTolerance),
      selfRegulationStyle: normalizeString(personaSeed.selfRegulationStyle),
      // 与 persona-designer canonical 对齐（2026-11-21）：这三个字段下游 simulator 会消费，
      // 旧 normalize 会静默丢掉，导致两个人设设计器产出形状继续分叉。
      selfAwarenessPattern: normalizeString(personaSeed.selfAwarenessPattern) || undefined,
      planningFollowThrough: normalizeString(personaSeed.planningFollowThrough) || undefined,
      overloadReaction: normalizeString(personaSeed.overloadReaction) || undefined,
      digitalLiteracy: normalizeString(personaSeed.digitalLiteracy),
      helpSeekingPattern: normalizeString(personaSeed.helpSeekingPattern),
      adversarialPattern: normalizeString(personaSeed.adversarialPattern),
      memoryRepairPattern: normalizeString(personaSeed.memoryRepairPattern),
      behaviorBoundaries: normalizeStringArray(personaSeed.behaviorBoundaries),
      learningPreferences: normalizeStringArray(personaSeed.learningPreferences),
      failurePatterns: normalizeStringArray(personaSeed.failurePatterns),
      behavioralProfileSummary: normalizeString(personaSeed.behavioralProfileSummary),
      // 声纹样本：与 persona-designer canonical 对齐，已有则保留。
      voiceSamples: normalizeStringArray(personaSeed.voiceSamples).slice(0, 2),
      personalityTraits: {
        verbosity: isAllowedEnum(traitsVerbosity, ['terse', 'normal', 'verbose']) ? traitsVerbosity : null,
        enthusiasm: isAllowedEnum(traitsEnthusiasm, ['low', 'normal', 'high']) ? traitsEnthusiasm : null,
        confusionStyle: isAllowedEnum(traitsConfusionStyle, ['direct', 'hinting']) ? traitsConfusionStyle : null,
        patience: isAllowedEnum(traitsPatience, ['low', 'normal', 'high']) ? traitsPatience : null,
        questionStyle: isAllowedEnum(traitsQuestionStyle, ['none', 'clarifying', 'challenging']) ? traitsQuestionStyle : null,
        emotionalRange: isAllowedEnum(traitsEmotionalRange, ['flat', 'moderate', 'expressive']) ? traitsEmotionalRange : null,
      },
    },
    story: normalizedStory,
    consistencyNotes: normalizeStringArray(root.consistencyNotes),
  };
}

export function validateScenarioOutput(parsed: unknown): { valid: boolean; failureReason?: string } {
  const root = asRecord(parsed);
  const personaSeed = root.personaSeed;
  const story = root.story;

  if (!personaSeed || typeof personaSeed !== 'object') {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed is required' };
  }

  if (!story || typeof story !== 'object') {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story is required' };
  }

  const persona = personaSeed as Record<string, unknown>;
  const storyRecord = story as Record<string, unknown>;

  const requiredPersonaStrings = [
    'nameHint',
    'occupation',
    'education',
    'background',
    'corePersonality',
    'emotionalBaseline',
    'helpSeekingPattern',
    'adversarialPattern',
    'metacognitiveProfile',
    'cognitiveLoadTolerance',
    'memoryRepairPattern',
    'behavioralProfileSummary',
  ];
  const missingPersonaStrings = requiredPersonaStrings.filter((field) => !normalizeString(persona[field]));
  if (missingPersonaStrings.length > 0) {
    return { valid: false, failureReason: `SCENARIO_OUTPUT_INVALID: missing personaSeed fields: ${missingPersonaStrings.join(', ')}` };
  }

  if (!Number.isFinite(Number(persona.age))) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.age must be a number' };
  }

  // P1-15：学段与年龄一致性——学生身份而 age 越出学段区间即失败重试（不夹值）
  const stageAge = validateScenarioStageAge(persona);
  if (!stageAge.valid) return stageAge;

  if (normalizeStringArray(persona.knownConcepts).length === 0) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.knownConcepts must contain at least one item' };
  }

  if (normalizeStringArray(persona.struggleConcepts).length === 0) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.struggleConcepts must contain at least one item' };
  }

  if (normalizeStringArray(persona.emotionalTriggers).length === 0) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.emotionalTriggers must contain at least one item' };
  }

  if (normalizeStringArray(persona.failurePatterns).length === 0) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.failurePatterns must contain at least one item' };
  }

  if (!isAllowedEnum(persona.learningStyle, ['reading', 'watching', 'doing', 'listening'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.learningStyle is invalid' };
  }

  if (!isAllowedEnum(persona.motivationType, ['career', 'interest', 'necessity', 'social'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.motivationType is invalid' };
  }

  if (!isAllowedEnum(persona.availableTime, ['minimal', 'moderate', 'abundant'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.availableTime is invalid' };
  }

  if (!isAllowedEnum(persona.techComfort, ['low', 'medium', 'high'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.techComfort is invalid' };
  }

  if (!persona.personalityTraits || typeof persona.personalityTraits !== 'object') {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.personalityTraits is required' };
  }

  const personalityTraits = persona.personalityTraits as Record<string, unknown>;
  const traitsVerbosity = personalityTraits.verbosity;
  const traitsEnthusiasm = personalityTraits.enthusiasm;
  const traitsConfusionStyle = personalityTraits.confusionStyle;
  const traitsPatience = personalityTraits.patience;
  const traitsQuestionStyle = personalityTraits.questionStyle;
  const traitsEmotionalRange = personalityTraits.emotionalRange;

  if (!isAllowedEnum(traitsVerbosity, ['terse', 'normal', 'verbose'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.personalityTraits.verbosity is invalid' };
  }

  if (!isAllowedEnum(traitsEnthusiasm, ['low', 'normal', 'high'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.personalityTraits.enthusiasm is invalid' };
  }

  if (!isAllowedEnum(traitsConfusionStyle, ['direct', 'hinting'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.personalityTraits.confusionStyle is invalid' };
  }

  if (!isAllowedEnum(traitsPatience, ['low', 'normal', 'high'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.personalityTraits.patience is invalid' };
  }

  if (!isAllowedEnum(traitsQuestionStyle, ['none', 'clarifying', 'challenging'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.personalityTraits.questionStyle is invalid' };
  }

  if (!isAllowedEnum(traitsEmotionalRange, ['flat', 'moderate', 'expressive'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: personaSeed.personalityTraits.emotionalRange is invalid' };
  }

  const requiredStoryStrings = ['title', 'storyOutline', 'triggerEvent', 'visibleOpening'];
  const missingStoryStrings = requiredStoryStrings.filter((field) => !normalizeString(storyRecord[field]));
  if (missingStoryStrings.length > 0) {
    return { valid: false, failureReason: `SCENARIO_OUTPUT_INVALID: missing story fields: ${missingStoryStrings.join(', ')}` };
  }

  if (normalizeStringArray(storyRecord.pressurePoints).length === 0) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story.pressurePoints must contain at least one item' };
  }

  if (normalizeStringArray(storyRecord.behaviorHooks).length === 0) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story.behaviorHooks must contain at least one item' };
  }

  const problemKnowledge = storyRecord.problemKnowledge;
  if (!problemKnowledge || typeof problemKnowledge !== 'object') {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story.problemKnowledge is required' };
  }

  const problemKnowledgeRecord = problemKnowledge as Record<string, unknown>;
  if (!isAllowedEnum(problemKnowledgeRecord.domainFamiliarity, ['low', 'medium', 'high'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story.problemKnowledge.domainFamiliarity is invalid' };
  }

  if (normalizeStringArray(problemKnowledgeRecord.struggleConcepts).length === 0) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story.problemKnowledge.struggleConcepts must contain at least one item' };
  }

  if (!normalizeString(problemKnowledgeRecord.selfAssessment)) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story.problemKnowledge.selfAssessment is required' };
  }

  const goalSeed = storyRecord.goalSeed;
  if (!goalSeed || typeof goalSeed !== 'object') {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story.goalSeed is required' };
  }

  const goalSeedRecord = goalSeed as Record<string, unknown>;
  const requiredGoalSeedStrings = ['domain', 'surfaceGoal', 'realProblem', 'motivation'];
  const missingGoalSeedStrings = requiredGoalSeedStrings.filter((field) => !normalizeString(goalSeedRecord[field]));
  if (missingGoalSeedStrings.length > 0) {
    return { valid: false, failureReason: `SCENARIO_OUTPUT_INVALID: missing story.goalSeed fields: ${missingGoalSeedStrings.join(', ')}` };
  }

  if (!isAllowedEnum(goalSeedRecord.goalType, ['problem_driven', 'foundation_building', 'project_based', 'exam_prep', 'interest_exploration'])) {
    return { valid: false, failureReason: 'SCENARIO_OUTPUT_INVALID: story.goalSeed.goalType is invalid' };
  }

  // 问题类型标注为选填：模型偶尔漏产出或给出非法枚举时只告警、不阻断造人流程；
  // 缺失/非法值由 normalizeStory 统一置 null，便于后续统计回填率。
  const missingBlockAnnotationFields: string[] = [];
  if (!isAllowedEnum(goalSeedRecord.primaryBlockType, PRIMARY_BLOCK_TYPES)) {
    missingBlockAnnotationFields.push('primaryBlockType');
  }
  if (!normalizeRecurrence(goalSeedRecord.recurrence)) {
    missingBlockAnnotationFields.push('recurrence');
  }
  if (!normalizeString(goalSeedRecord.blockTypeEvidence)) {
    missingBlockAnnotationFields.push('blockTypeEvidence');
  }
  if (missingBlockAnnotationFields.length > 0) {
    logger.warn('[simulation-scenario-designer] goalSeed 缺少问题类型标注字段（非阻塞，已置 null）', {
      fields: missingBlockAnnotationFields,
    });
  }

  return { valid: true };
}

function summarizeScenarioInput(input: unknown) {
  const root = asRecord(input);
  return {
    preferredDomains: Array.isArray(root.preferredDomains) ? (root.preferredDomains as unknown[]).slice(0, 5) : [],
    preferredGoalTypes: Array.isArray(root.preferredGoalTypes) ? (root.preferredGoalTypes as unknown[]).slice(0, 5) : [],
    preferredLevels: Array.isArray(root.preferredLevels) ? (root.preferredLevels as unknown[]).slice(0, 5) : [],
    preferredMotivations: Array.isArray(root.preferredMotivations) ? (root.preferredMotivations as unknown[]).slice(0, 5) : [],
    candidateDomainsCount: Array.isArray(root.candidateDomains) ? (root.candidateDomains as unknown[]).length : 0,
    candidatePersonasCount: Array.isArray(root.candidatePersonas) ? (root.candidatePersonas as unknown[]).length : 0,
    hasExistingPersonaSeed: !!root.existingPersonaSeed,
    existingStoryPoolCount: Array.isArray(root.existingStoryPool) ? (root.existingStoryPool as unknown[]).length : 0,
  };
}

function summarizeScenarioOutput(output: unknown) {
  const root = asRecord(output);
  const persona = asRecord(root.personaSeed);
  const story = asRecord(root.story);
  return {
    personaNameHint: (persona.nameHint as string | null | undefined) || null,
    personaOccupation: (persona.occupation as string | null | undefined) || null,
    storyTitle: (story.title as string | null | undefined) || null,
    consistencyNotesCount: Array.isArray(root.consistencyNotes) ? (root.consistencyNotes as unknown[]).length : 0,
  };
}

export interface VirtualLearnerScenarioDesignerInput {
  preferredDomains?: unknown;
  preferredGoalTypes?: unknown;
  preferredLevels?: unknown;
  preferredMotivations?: unknown;
  avoidDomains?: unknown;
  candidateDomains?: unknown;
  candidatePersonas?: unknown;
  recentScenarioHints?: unknown;
  existingPersonaSeed?: unknown;
  existingStoryPool?: unknown;
  [key: string]: unknown;
}

type NormalizedScenarioOutput = ReturnType<typeof normalizeScenarioOutput>;

export interface VirtualLearnerScenarioDesignerOutput {
  personaSeed: NormalizedScenarioOutput['personaSeed'];
  story: NormalizedScenarioOutput['story'];
  consistencyNotes: NormalizedScenarioOutput['consistencyNotes'];
  runtimeEnvelope?: ReturnType<typeof mapSkillOutputEnvelope>;
  _debug?: {
    rawModelOutput: string;
    extractedJson: string | null;
    userPayload: string;
    systemPromptVersion: number | null;
  };
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}

/**
 * 当调用方传入 `existingPersonaSeed`（为既有人物补故事）时，模型常按“只补空缺”省略未改动字段。
 * 在校验与归一化前，仅用既有种子回填缺失/空值字段（绝不覆盖模型已产出的非空值），避免无谓校验失败。
 */
export function mergeExistingPersonaFallback(parsed: unknown, existingPersonaSeed?: unknown): unknown {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  if (!existingPersonaSeed || typeof existingPersonaSeed !== 'object' || Array.isArray(existingPersonaSeed)) return parsed;
  const root = parsed as Record<string, unknown>;
  const existing = sanitizeExistingPersonaSeed(existingPersonaSeed);
  const rawPersona = root.personaSeed && typeof root.personaSeed === 'object' && !Array.isArray(root.personaSeed)
    ? (root.personaSeed as Record<string, unknown>)
    : {};
  const mergedPersona: Record<string, unknown> = { ...rawPersona };

  for (const [key, fallbackVal] of Object.entries(existing)) {
    if (fallbackVal === undefined || fallbackVal === null) continue;
    const currentVal = mergedPersona[key];
    if (key === 'personalityTraits' && typeof fallbackVal === 'object' && !Array.isArray(fallbackVal)) {
      const currTraits = currentVal && typeof currentVal === 'object' && !Array.isArray(currentVal)
        ? (currentVal as Record<string, unknown>)
        : {};
      const nextTraits: Record<string, unknown> = { ...currTraits };
      for (const [tk, tv] of Object.entries(fallbackVal as Record<string, unknown>)) {
        if (!normalizeString(nextTraits[tk]) && normalizeString(tv)) nextTraits[tk] = tv;
      }
      mergedPersona.personalityTraits = nextTraits;
      continue;
    }
    if (Array.isArray(fallbackVal)) {
      if (normalizeStringArray(currentVal).length === 0 && normalizeStringArray(fallbackVal).length > 0) {
        mergedPersona[key] = fallbackVal;
      }
      continue;
    }
    if (typeof fallbackVal === 'number') {
      if (!Number.isFinite(Number(currentVal)) && Number.isFinite(fallbackVal)) {
        mergedPersona[key] = fallbackVal;
      }
      continue;
    }
    if (!normalizeString(currentVal) && normalizeString(fallbackVal)) {
      mergedPersona[key] = fallbackVal;
    }
  }

  return { ...root, personaSeed: mergedPersona };
}

export async function virtualLearnerScenarioDesigner(input: VirtualLearnerScenarioDesignerInput): Promise<SkillExecutionResult<VirtualLearnerScenarioDesignerOutput>> {
  try {
    logger.info('[simulation-scenario-designer] 开始生成故事', {
      inputSummary: summarizeScenarioInput(input),
    });

    const result = await callPrompt<VirtualLearnerScenarioDesignerInput, NormalizedScenarioOutput>({
      agentId: 'skill:simulation-scenario-designer',
      defaultSystemPrompt: VIRTUAL_LEARNER_SCENARIO_DESIGNER_PROMPT,
      requireActivePrompt: true,
      caller: { skillId: 'simulation-scenario-designer' },
      buildUserPayload: (payload) => ({
        preferredDomains: normalizeStringArray(payload?.preferredDomains),
        preferredGoalTypes: normalizeStringArray(payload?.preferredGoalTypes),
        preferredLevels: normalizeStringArray(payload?.preferredLevels),
        preferredMotivations: normalizeStringArray(payload?.preferredMotivations),
        avoidDomains: normalizeStringArray(payload?.avoidDomains),
        candidateDomains: normalizeStringArray(payload?.candidateDomains),
        candidatePersonas: normalizeStringArray(payload?.candidatePersonas),
        recentScenarioHints: normalizeStringArray(payload?.recentScenarioHints, DEFAULT_RECENT_SCENARIO_HINTS),
        existingPersonaSeed: payload?.existingPersonaSeed && typeof payload.existingPersonaSeed === 'object' ? sanitizeExistingPersonaSeed(payload.existingPersonaSeed) : undefined,
        existingStoryPool: Array.isArray(payload?.existingStoryPool) ? payload.existingStoryPool.slice(0, 6) : undefined,
      }),
      validateParsedOutput: (parsed) => validateScenarioOutput(mergeExistingPersonaFallback(parsed, input?.existingPersonaSeed)),
      normalizeOutput: (parsed) => normalizeScenarioOutput(mergeExistingPersonaFallback(parsed, input?.existingPersonaSeed)),
      mapEnvelope: (output, _input, runtimeContract) => mapSkillOutputEnvelope(runtimeContract, output, {
        phase: 'completed',
        isTerminal: true,
      }),
      retryStrategy: {
        maxAttempts: 2,
        onValidationFail: ({ failureReason }) => `请只输出一个合法 JSON 对象，必须同时包含完整 personaSeed 与 story。所有必填字段都要具体、非空、可观察，禁止使用模板兜底句或占位词。上次失败原因：${failureReason}`
      }
    }, input || {});

    if (!result.success || !result.output) {
      throw new Error(result.error?.message || 'VIRTUAL_LEARNER_SCENARIO_DESIGN_FAILED');
    }

    logger.info('[simulation-scenario-designer] 生成完成', {
      systemPromptVersion: result.debug.systemPromptVersion,
      durationMs: result.debug.durationMs,
      inputSummary: summarizeScenarioInput(input),
      outputSummary: summarizeScenarioOutput(result.output),
    });

    return {
      success: true,
      output: {
        ...result.output,
        runtimeEnvelope: result.runtimeEnvelope,
        _debug: {
          rawModelOutput: result.debug.rawModelOutput,
          extractedJson: result.debug.extractedJson,
          userPayload: result.debug.userPayload,
          systemPromptVersion: result.debug.systemPromptVersion,
        },
      },
      duration: result.debug.durationMs,
    };
  } catch (error: unknown) {
    logger.error('[simulation-scenario-designer] 生成失败', {
      inputSummary: summarizeScenarioInput(input),
      error: getErrorMessage(error, 'Unknown error'),
    });

    return {
      success: false,
      error: {
        code: 'VIRTUAL_LEARNER_SCENARIO_DESIGNER_FAILED',
        message: getErrorMessage(error, 'Unknown error'),
      },
      duration: 0,
    };
  }
}

export default virtualLearnerScenarioDesigner;
