/**
 * Clarification Contract → Legacy Understanding & nextQuestions 派生层（纯函数，无副作用）。
 *
 * 目标：让模型只输出单一真相源 `clarification`，后端在解析合并阶段非破坏性地派生出
 * 旧 `understanding` 与 `nextQuestions` 兼容字段，确保老下游与前端零破坏。
 *
 * 2026-12-20 槽位归位（P1 真实 C 端反馈）：
 *  - 学习动机只来自 clarification.motivation；背景经验只来自 baseline（并剔除目标/动机原话的回声）；
 *    过往卡点只来自 clarification.painPoints——不再把 core.evidence 整段当卡点。
 *  - 用户没给单次时长时，默认 25 分钟只保留在 time_dimensions（sessionsLengthSource=default）供排课，
 *    不再写进 available_resources 的 time_budget/time_per_session 冒充用户事实；后续用户明确
 *    给出时长时覆盖默认档（仍不覆盖已有的 explicit）。
 */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asNonEmptyStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => asNonEmptyString(item))
    .filter((item): item is string => item !== null);
}

function hasText(value: unknown): boolean {
  return asNonEmptyString(value) !== null;
}

function hasItems(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 明确的第一人称既往经历标记：这类 baseline 条目是真背景经验，不能当目标/动机回声剔除。 */
const PRIOR_EXPERIENCE_RE = /(看过|读过|学过|听过|上过|做过|用过|练过|接触过|了解过|翻过|刷过|背过|考过|写过|玩过|修过|跟过|追过)/;
const VALID_BLOCKING_NEEDS = new Set(['none', 'emotional', 'referral']);
const DEFAULT_SESSION_LENGTH_MIN = 25;
/** 平台默认单次时长的旧派生文案（"25分钟" / "每次25分钟"）；旧版本会把它写进 available_resources。 */
const PLATFORM_DEFAULT_TIME_RE = /^(?:每次\s*)?25\s*分钟$/;

function isPlatformDefaultTimeText(value: unknown): boolean {
  return typeof value === 'string' && PLATFORM_DEFAULT_TIME_RE.test(value.trim());
}

function parseSessionMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const halfHours = text.match(/(\d+(?:\.\d+)?)\s*个?半\s*(?:个)?小时/);
  if (halfHours) return Math.round(Number(halfHours[1]) * 60 + 30);
  const hour = text.match(/(\d+(?:\.\d+)?)\s*(?:个)?\s*(?:小时|钟头)/);
  if (hour) return Math.round(Number(hour[1]) * 60);
  if (/半\s*小时/.test(text)) return 30;
  const match = text.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min)/i);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** 去标点/空白/大小写后的叙述文本，用于判定「同一句话被重复塞进另一个槽位」。 */
function normalizeNarrative(value: string): string {
  return value.replace(/[\s，,。.、；;：:！!？?~～\-—()（）"“”'‘’]/g, '').toLowerCase();
}

/**
 * item 是否只是某段叙述（动机/目标/卡点）的复述或片段。
 * 只做整句/包含判定（较短者 ≥4 字），不按关键词猜语义，避免把正常背景经验误伤。
 */
function isNarrativeEcho(item: string, sources: string[]): boolean {
  const target = normalizeNarrative(item);
  if (!target) return false;
  return sources.some((source) => {
    const candidate = normalizeNarrative(source);
    if (!candidate) return false;
    if (target === candidate) return true;
    const shorter = target.length <= candidate.length ? target : candidate;
    const longer = target.length <= candidate.length ? candidate : target;
    return shorter.length >= 4 && longer.includes(shorter);
  });
}

/**
 * 非破坏性地从 `clarification` 派生旧 `understanding` 兼容字段：
 * 仅在目标键缺失或为空时填充，绝不覆盖 `understanding` 中已存在的有效值
 * （唯一例外：平台默认/推断的时间档位可被用户本轮明确给出的时长覆盖）。
 */
export function deriveLegacyUnderstandingFromClarification(
  understanding: Record<string, unknown> | undefined,
  clarification: unknown
): Record<string, unknown> {
  const next: Record<string, unknown> = isPlainObject(understanding) ? { ...understanding } : {};
  if (!isPlainObject(clarification)) return next;

  const core = isPlainObject(clarification.core) ? clarification.core : {};
  const baseline = isPlainObject(clarification.baseline) ? clarification.baseline : {};
  const stopping = isPlainObject(clarification.stopping) ? clarification.stopping : {};
  const constraints = isPlainObject(clarification.constraints) ? clarification.constraints : {};

  const coreQuestion = asNonEmptyString(core.question);
  const coreEvidence = asNonEmptyStringArray(core.evidence);
  const rawMotivation = asNonEmptyString(clarification.motivation);
  const rawPainPoints = clarification.painPoints;
  const painPointsInput = Array.isArray(rawPainPoints)
    ? asNonEmptyStringArray(rawPainPoints)
    : asNonEmptyStringArray([rawPainPoints]);
  const baselineKnown = asNonEmptyStringArray(baseline.known);
  const baselineEvidence = asNonEmptyStringArray(baseline.evidence);
  const stoppingStatement = asNonEmptyString(stopping.statement);
  const stoppingEvidence = asNonEmptyString(stopping.evidence);
  const environment = asNonEmptyStringArray(constraints.environment);
  const deadline = asNonEmptyString(constraints.deadline);
  const isoDeadline = deadline && ISO_DATE_RE.test(deadline) ? deadline : null;
  const rawMin = constraints.timePerSessionMin;
  const sessionsLengthMin =
    typeof rawMin === 'number' && Number.isFinite(rawMin) && rawMin > 0 ? rawMin : null;
  // 用户原话里的可用时间（带频次限定词，如「每天 20 分钟」「每周三晚 1 小时」「工作日 30 分钟」）：
  // 数值 timePerSessionMin 只够排课，不能拿来当展示文案，否则「每天」在派生时就被抹掉了。
  const rawAvailableTime = asNonEmptyString(constraints.availableTime);
  const availableTimeMin = rawAvailableTime ? parseSessionMinutes(rawAvailableTime) : null;
  const explicitTimeMin = sessionsLengthMin ?? availableTimeMin;

  // 目标/动机/卡点原话：这些叙述不得再被 baseline 的回声填进「背景经验」（避免同一句话两处显示）。
  // 卡点只认显式 clarification.painPoints，不再从 core.evidence 推导——显式槽位是唯一来源，不做二次语义过滤。
  const realPainPoints = painPointsInput;
  const narrativeSources = [
    ...(rawMotivation ? [rawMotivation] : []),
    ...(coreQuestion ? [coreQuestion] : []),
    ...coreEvidence,
    ...realPainPoints,
  ];

  if (!hasText(next.surface_goal)) {
    const derivedSurface = coreEvidence[0] || coreQuestion;
    if (derivedSurface) next.surface_goal = derivedSurface;
  }

  if (!hasText(next.real_problem) && coreQuestion) {
    next.real_problem = coreQuestion;
  }

  // ① 学习动机：只认 clarification.motivation 的显式槽位（不再靠从 baseline/core.evidence 猜）。
  if (rawMotivation && !hasText(next.motivation)) {
    next.motivation = rawMotivation;
  }

  if (baselineEvidence.length > 0) {
    const existingBaseline = isPlainObject(next.current_baseline) ? next.current_baseline : null;
    if (!existingBaseline || (!hasText(existingBaseline.level) && !hasText(existingBaseline.evidence))) {
      next.current_baseline = {
        level: existingBaseline && hasText(existingBaseline.level) ? existingBaseline.level : 'unknown',
        evidence: baselineEvidence.join('；'),
      };
    } else if (!hasText(existingBaseline.evidence)) {
      next.current_baseline = {
        ...existingBaseline,
        evidence: baselineEvidence.join('；'),
      };
    }
  }

  // ② 背景经验：只取 baseline 中有证据的知识/经历；剔除动机/目标原话的回声。
  //    但「看过/读过/学过…（作者/书/课/短视频）」是明确的第一人称既往经历，即使同时被引作
  //    core.evidence 原话，也不能当回声删掉（2026-12-22 R14：看过苏格拉底/柏拉图/尼采短视频）。
  if (!hasText(next.background_experience)) {
    const backgroundSources = narrativeSources;
    const keepExperience = (item: string) => PRIOR_EXPERIENCE_RE.test(item);
    const bgKnown = baselineKnown.filter((item) => !isNarrativeEcho(item, backgroundSources) || keepExperience(item));
    const bgEvidence = baselineEvidence.filter((item) => !isNarrativeEcho(item, backgroundSources) || keepExperience(item));
    const derivedBg = bgKnown.join('；') || bgEvidence.join('；');
    if (derivedBg) next.background_experience = derivedBg;
  }

  // ③ 时间：默认 25 分钟只留在 time_dimensions，不写进 available_resources 当用户事实。
  const existingResources = isPlainObject(next.available_resources) ? { ...next.available_resources } : {};
  const existingTd = isPlainObject(next.time_dimensions) ? { ...next.time_dimensions } : null;
  const rawExistingSource = existingTd?.sessionsLengthSource;
  const existingSource: 'explicit' | 'estimated' | 'default' | null =
    rawExistingSource === 'explicit' || rawExistingSource === 'estimated' || rawExistingSource === 'default'
      ? rawExistingSource
      : null;
  const rawExistingMin = existingTd?.sessionsLengthMin ?? existingTd?.sessionLengthMin;
  const existingMin =
    typeof rawExistingMin === 'number' && Number.isFinite(rawExistingMin) && rawExistingMin > 0
      ? rawExistingMin
      : null;
  const legacyTimeTexts = [existingResources.time_per_session, existingResources.time_budget]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const legacyTimeText = legacyTimeTexts[0] ?? null;
  const legacyLooksDefault = legacyTimeTexts.length > 0 && legacyTimeTexts.every(isPlatformDefaultTimeText);
  const legacyMinutes = legacyTimeText ? parseSessionMinutes(legacyTimeText) : null;

  let effectiveMin: number;
  let effectiveSource: 'explicit' | 'estimated' | 'default';
  /** 当前 understanding 里的时长是否来自平台默认/推断（= 可以被用户本轮 explicit 覆盖）。 */
  let hasDerivedTime = false;

  if (explicitTimeMin !== null && existingSource !== 'explicit') {
    // 用户本轮明确给出时长：覆盖平台默认/推断档；已有 explicit 仍受非破坏保护。
    effectiveMin = explicitTimeMin;
    effectiveSource = 'explicit';
    hasDerivedTime = true;
  } else if (existingSource === 'explicit' || existingSource === 'estimated') {
    effectiveMin = existingMin ?? explicitTimeMin ?? DEFAULT_SESSION_LENGTH_MIN;
    effectiveSource = existingSource;
  } else if (existingSource === 'default') {
    effectiveMin = existingMin ?? DEFAULT_SESSION_LENGTH_MIN;
    effectiveSource = 'default';
  } else if (existingTd !== null) {
    // 旧 time_dimensions 缺 source：25 分钟按平台默认归档，其余按已有推断值保留。
    effectiveMin = existingMin ?? DEFAULT_SESSION_LENGTH_MIN;
    effectiveSource = effectiveMin === DEFAULT_SESSION_LENGTH_MIN ? 'default' : 'estimated';
  } else if (legacyTimeText && !legacyLooksDefault) {
    // 旧数据没有 time_dimensions 但有非默认时长文案：按既有值保留为 estimated。
    effectiveMin = legacyMinutes ?? DEFAULT_SESSION_LENGTH_MIN;
    effectiveSource = 'estimated';
  } else {
    effectiveMin = DEFAULT_SESSION_LENGTH_MIN;
    effectiveSource = 'default';
    hasDerivedTime = true;
  }

  let resourcesTouched = false;
  // 旧派生的占位文案「未明确」不是有效时间信息：先清掉，避免挡住后续 deadline 回填。
  if (existingResources.time_horizon === '未明确') {
    delete existingResources.time_horizon;
    resourcesTouched = true;
  }
  if (effectiveSource === 'default') {
    // source=default 不是用户事实：清掉旧版本写进 available_resources 的默认时长文案。
    if (hasText(existingResources.time_per_session)) {
      delete existingResources.time_per_session;
      resourcesTouched = true;
    }
    if (hasText(existingResources.time_budget)) {
      delete existingResources.time_budget;
      resourcesTouched = true;
    }
  } else {
    // 带频次限定词的原话优先（分钟数与本次有效时长一致时才用，避免把旧 explicit 的 45 分钟写成 20 分钟）。
    const derivedTimeText = effectiveSource === 'explicit'
      && rawAvailableTime
      && parseSessionMinutes(rawAvailableTime) === effectiveMin
      ? rawAvailableTime
      : null;
    const targetPerSession = derivedTimeText ?? `${effectiveMin}分钟`;
    const targetBudget = derivedTimeText ?? `每次${effectiveMin}分钟`;
    if (!hasText(existingResources.time_per_session) || hasDerivedTime || existingResources.time_per_session !== targetPerSession) {
      existingResources.time_per_session = targetPerSession;
      resourcesTouched = true;
    }
    if (!hasText(existingResources.time_budget) || hasDerivedTime || existingResources.time_budget !== targetBudget) {
      existingResources.time_budget = targetBudget;
      resourcesTouched = true;
    }
  }
  if (deadline && !hasText(existingResources.time_horizon)) {
    existingResources.time_horizon = deadline;
    resourcesTouched = true;
  }
  if (resourcesTouched) {
    if (Object.keys(existingResources).length > 0) {
      next.available_resources = existingResources;
    } else {
      delete next.available_resources;
    }
  }

  if (next.deadline_date === undefined) {
    next.deadline_date = isoDeadline;
  }
  if (!hasText(next.deadline_text) && deadline) {
    next.deadline_text = deadline;
  }

  const existingDeadlineDate = existingTd && 'deadlineDate' in existingTd ? existingTd.deadlineDate : null;
  next.time_dimensions = {
    ...(existingTd || {}),
    timeModelVersion: 2,
    sessionsLengthMin: effectiveMin,
    sessionsLengthSource: effectiveSource,
    deadlineDate: isoDeadline ?? existingDeadlineDate ?? null,
  };

  if (stoppingStatement) {
    const existingCriteria = isPlainObject(next.success_criteria) ? { ...next.success_criteria } : {};
    if (!hasText(existingCriteria.observable_result)) {
      existingCriteria.observable_result = stoppingStatement;
      if (!hasText(existingCriteria.acceptance_check) && stoppingEvidence) {
        existingCriteria.acceptance_check = stoppingEvidence;
      }
      next.success_criteria = existingCriteria;
    }
  }

  if (!hasItems(next.constraints_and_boundaries) && environment.length > 0) {
    next.constraints_and_boundaries = environment;
  }

  // ④ 过往卡点：只取 clarification.painPoints 里真正的卡点；不再用 core.evidence 整段填充。
  if (!hasItems(next.pain_points) && realPainPoints.length > 0) {
    next.pain_points = realPainPoints;
  }

  const blockingNeed = asNonEmptyString(clarification.blockingNeed);
  if (!hasText(next.support_need) && blockingNeed && VALID_BLOCKING_NEEDS.has(blockingNeed)) {
    next.support_need = blockingNeed;
  }

  return next;
}

/**
 * 若模型未直接产出 `nextQuestions`，从 `clarification.unknowns[0].question` 派生兜底提问。
 */
export function deriveNextQuestionsFromClarification(
  nextQuestions: string[],
  clarification: unknown
): string[] {
  if (Array.isArray(nextQuestions) && nextQuestions.length > 0) {
    return nextQuestions;
  }
  if (!isPlainObject(clarification) || !Array.isArray(clarification.unknowns) || clarification.unknowns.length === 0) {
    return [];
  }
  const firstUnknown = clarification.unknowns[0];
  if (!isPlainObject(firstUnknown)) return [];
  const firstQuestion = asNonEmptyString(firstUnknown.question);
  return firstQuestion ? [firstQuestion] : [];
}
