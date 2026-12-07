/**
 * Clarification Contract → Legacy Understanding & nextQuestions 派生层（纯函数，无副作用）。
 *
 * 目标：让模型只输出单一真相源 `clarification`，后端在解析合并阶段非破坏性地派生出
 * 旧 `understanding` 与 `nextQuestions` 兼容字段，确保老下游与前端零破坏。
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
const VALID_BLOCKING_NEEDS = new Set(['none', 'emotional', 'referral']);

/**
 * 非破坏性地从 `clarification` 派生旧 `understanding` 兼容字段：
 * 仅在目标键缺失或为空时填充，绝不覆盖 `understanding` 中已存在的有效值。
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

  if (!hasText(next.surface_goal)) {
    const derivedSurface = coreEvidence[0] || coreQuestion;
    if (derivedSurface) next.surface_goal = derivedSurface;
  }

  if (!hasText(next.real_problem) && coreQuestion) {
    next.real_problem = coreQuestion;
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

  if (!hasText(next.background_experience)) {
    const derivedBg = baselineKnown.join('；') || baselineEvidence.join('；');
    if (derivedBg) next.background_experience = derivedBg;
  }

  const existingResources = isPlainObject(next.available_resources) ? { ...next.available_resources } : {};
  let resourcesTouched = false;
  if (!hasText(existingResources.time_per_session) && sessionsLengthMin !== null) {
    existingResources.time_per_session = `${sessionsLengthMin}分钟`;
    resourcesTouched = true;
  }
  if (!hasText(existingResources.time_horizon) && (deadline || !isPlainObject(next.available_resources))) {
    existingResources.time_horizon = deadline || '未明确';
    resourcesTouched = true;
  }
  if (!hasText(existingResources.time_budget)) {
    existingResources.time_budget = sessionsLengthMin !== null ? `每次${sessionsLengthMin}分钟` : '每次25分钟';
    resourcesTouched = true;
  }
  if (resourcesTouched) {
    next.available_resources = existingResources;
  }

  if (next.deadline_date === undefined) {
    next.deadline_date = isoDeadline;
  }
  if (!hasText(next.deadline_text) && deadline) {
    next.deadline_text = deadline;
  }

  if (!isPlainObject(next.time_dimensions)) {
    next.time_dimensions = {
      timeModelVersion: 2,
      sessionsLengthMin: sessionsLengthMin ?? 25,
      sessionsLengthSource: sessionsLengthMin !== null ? 'explicit' : 'default',
      deadlineDate: isoDeadline,
    };
  }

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

  if (!hasItems(next.pain_points) && coreEvidence.length > 0) {
    next.pain_points = coreEvidence;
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
