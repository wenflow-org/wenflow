/**
 * goal-understanding-composer Skill
 *
 * 目标对话阶段的理解数据管理。
 * 处理多轮理解数据的合并、去重、净化，以及 proposal 完整性检查。
 */

import { SkillDefinition } from '../protocol'

export const GOAL_UNDERSTANDING_COMPOSER_PROMPT = ''

export const goalUnderstandingComposerDefinition: SkillDefinition = {
  name: 'goal-understanding-composer',
  displayName: '目标理解编排器',
  version: '1.0.0',
  category: 'analysis',
  description: '管理目标对话阶段的理解数据：合并多轮理解、去重净化、proposal 完整性检查',
  capabilities: ['understanding-merge', 'data-sanitization', 'proposal-validation'],
  inputSchema: {
    type: 'object',
    properties: {
      previousUnderstanding: { type: 'object', description: '上一轮累积的理解数据' },
      parsedJson: { type: 'object', description: '本轮 AI 返回的解析结果' },
      action: { type: 'string', description: '操作类型: merge / sanitize / buildCollected' }
    }
  },
  outputSchema: {
    type: 'object',
    properties: {
      result: { type: 'object', description: '操作结果' }
    }
  },
  stats: { callCount: 0, successRate: 1, avgLatency: 0 }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function spreadRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? { ...(value as Record<string, unknown>) }
    : {}
}

export function isPlaceholderValue(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text) return true
  const placeholderPatterns = [
    /^待确认$/,
    /^待收集$/,
    /^未知$/,
    /^未明确$/,
    /^未确定$/,
    /^null$/i,
    /^undefined$/i,
    /尚未/,
    /不明确/,
    /未.*表达/,
    /可能是/,
    /初步判断/,
    /需要厘清/,
    /待补充/
  ]
  return placeholderPatterns.some((pattern) => pattern.test(text))
}

export function sanitizeUnderstanding(understanding: unknown): Record<string, unknown> {
  if (!understanding || typeof understanding !== 'object') return {}
  const source = understanding as Record<string, unknown>
  const sanitized: Record<string, unknown> = {
    ...source,
    background: { ...spreadRecord(source.background) },
    learning_style: { ...spreadRecord(source.learning_style) },
    cognitive_profile: { ...spreadRecord(source.cognitive_profile) },
    emotional_profile: { ...spreadRecord(source.emotional_profile) }
  }
  const topLevelKeys = ['surface_goal', 'real_problem', 'motivation', 'urgency', 'pain_points', 'background_experience', 'learning_signal', 'goal_orientation', 'cognitive_bandwidth', 'primary_block_type', 'recurrence', 'block_type_evidence', 'support_need']
  topLevelKeys.forEach((key) => {
    if (isPlaceholderValue(sanitized[key])) { delete sanitized[key] }
  })
  const background = asRecord(sanitized.background)
  Object.keys(background).forEach((key) => {
    if (isPlaceholderValue(background[key])) { delete background[key] }
  })
  // 嵌套容器子字段同样清理空串/占位（模型会输出 "" 或"未明确"：time_horizon=""/sdt_needs.autonomy=""）
  const cleanContainer = (container: unknown) => {
    if (!container || typeof container !== 'object') return
    const containerRecord = container as Record<string, unknown>
    Object.keys(containerRecord).forEach((key) => {
      if (isPlaceholderValue(containerRecord[key])) { delete containerRecord[key] }
    })
  }
  cleanContainer(sanitized.available_resources)
  cleanContainer(sanitized.sdt_needs)
  return sanitized
}

export function mergeUnderstanding(previousUnderstanding: unknown, parsedJson: unknown): Record<string, unknown> {
  const understanding = spreadRecord(previousUnderstanding)
  const parsed = asRecord(parsedJson)
  const nextUnderstanding = (parsed.understanding && typeof parsed.understanding === 'object'
    ? parsed.understanding
    : {}) as Record<string, unknown>
  if (parsed.real_problem && !nextUnderstanding.real_problem) nextUnderstanding.real_problem = parsed.real_problem
  if (parsed.motivation && !nextUnderstanding.motivation) nextUnderstanding.motivation = parsed.motivation
  if (parsed.urgency && !nextUnderstanding.urgency) nextUnderstanding.urgency = parsed.urgency
  if (parsed.pain_points && !nextUnderstanding.pain_points) nextUnderstanding.pain_points = parsed.pain_points
  if (parsed.background) {
    nextUnderstanding.background = { ...spreadRecord(nextUnderstanding.background), ...spreadRecord(parsed.background) }
  }
  return {
    ...understanding, ...nextUnderstanding,
    background: { ...spreadRecord(understanding.background), ...spreadRecord(nextUnderstanding.background) },
    learning_style: { ...spreadRecord(understanding.learning_style), ...spreadRecord(nextUnderstanding.learning_style) },
    cognitive_profile: { ...spreadRecord(understanding.cognitive_profile), ...spreadRecord(nextUnderstanding.cognitive_profile) },
    emotional_profile: { ...spreadRecord(understanding.emotional_profile), ...spreadRecord(nextUnderstanding.emotional_profile) },
    // canonical 容器是硬必填的读取来源（available_resources.time_budget/time_horizon、
    // success_criteria.observable_result 等）。本轮只输出子集时若整包覆盖，上一轮兄弟键会丢，
    // 阶段被从 proposing 压回 understanding。此处与 delta 路径（mergeStateDelta 的"缺席=不变"）对齐。
    available_resources: { ...spreadRecord(understanding.available_resources), ...spreadRecord(nextUnderstanding.available_resources) },
    success_criteria: { ...spreadRecord(understanding.success_criteria), ...spreadRecord(nextUnderstanding.success_criteria) },
    current_baseline: { ...spreadRecord(understanding.current_baseline), ...spreadRecord(nextUnderstanding.current_baseline) },
    time_dimensions: { ...spreadRecord(understanding.time_dimensions), ...spreadRecord(nextUnderstanding.time_dimensions) },
    // 同为「静默累积」的对象容器，且都有下游读取方：
    // - sdt_needs（prompts/core/goal-conversation.yaml:175 明写「静默累积」）供 proposal 设计参考；
    // - school_anchor（:96 明写「静默累积」）由 path.coordinator 读进 schoolAnchor（path.coordinator.ts:395）。
    // 上面 `...nextUnderstanding` 会整包覆盖这两个容器：本轮只补其中一项时兄弟项丢失
    //（只给 competence 则 autonomy 消失、只给 examScope 则 textbook 消失）。
    sdt_needs: { ...spreadRecord(understanding.sdt_needs), ...spreadRecord(nextUnderstanding.sdt_needs) },
    school_anchor: { ...spreadRecord(understanding.school_anchor), ...spreadRecord(nextUnderstanding.school_anchor) }
  }
}

export function buildCollected(understanding: unknown, parsedJson: unknown): Record<string, unknown> {
  const u = asRecord(understanding)
  const p = asRecord(parsedJson)
  const background = asRecord(u.background)
  const currentBaseline = asRecord(u.current_baseline)
  const availableResources = asRecord(u.available_resources)
  // level/timePerDay/expected_time 优先读主契约路径（current_baseline / available_resources），
  // legacy background.* 仅作旧数据兜底
  return {
    surface_goal: u.surface_goal || null,
    real_problem: u.real_problem || null,
    background_experience: u.background_experience || null,
    learning_signal: u.learning_signal || null,
    motivation: u.motivation || null,
    urgency: u.urgency || null,
    pain_points: u.pain_points || null,
    background: u.background || {},
    learning_style: u.learning_style || {},
    goal: u.real_problem || u.surface_goal || null,
    level: currentBaseline.level || background.current_level || null,
    timePerDay: availableResources.time_budget || background.available_time || background.expected_time || null,
    expected_time: availableResources.time_horizon || background.expected_time || null,
    questions_to_ask: p.nextQuestions || p.next_questions || []
  }
}
