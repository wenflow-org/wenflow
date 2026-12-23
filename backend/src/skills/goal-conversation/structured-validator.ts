export type GoalStructuredParseMode = 'json-marker' | 'code-fence' | 'raw-json' | 'none';

export type GoalStructuredFailureType =
  | 'none'
  | 'missing_json_block'
  | 'json_parse_error'
  | 'invalid_top_level_keys'
  | 'missing_required_fields'
  | 'invalid_stage'
  | 'invalid_goal_payload';

export type GoalStructuredStage = 'understanding' | 'proposing' | 'ready' | 'completed';

export interface GoalStructuredState {
  [key: string]: unknown;
  stage: GoalStructuredStage;
  understanding?: unknown;
  clarification?: unknown;
  nextQuestions?: unknown;
}

export interface GoalStructuredPayload {
  [key: string]: unknown;
  reply?: unknown;
  stage: GoalStructuredStage;
  state: GoalStructuredState;
  goalConversation?: GoalStructuredPayload | null;
  clarification?: unknown;
  understanding?: unknown;
  nextQuestions?: unknown;
  hints?: { quickReplies?: unknown } | null;
  proposalAction?: unknown;
}

export interface StructuredParseResult {
  parsedJson: GoalStructuredPayload | null;
  dialogueText: string;
  parseMode: GoalStructuredParseMode;
  /** 检测到 JSON 片段但解析失败（失败归因：json_parse_error vs missing_json_block） */
  parseError: boolean;
}

export interface StructuredValidationResult {
  valid: boolean;
  parseMode: GoalStructuredParseMode;
  parsedJson: GoalStructuredPayload | null;
  dialogueText: string;
  failureType: GoalStructuredFailureType;
  violations: string[];
}

// JSON 提取核心（3 级策略 + 不完整 JSON 修复 + 对话文本拆分）已提升至 composers/json-extractor.ts（2026-08 去重合并）
import { extractStructuredPayloadWithDialogue } from '../../composers/json-extractor';
import type { StructuredPayloadParseResult } from '../../composers/json-extractor';
import { normalizeDeadlineDate } from '../../services/learning/deadline-date';

export type { StructuredPayloadParseResult };

/**
 * R8：time_dimensions 的硬校验范围。
 * 只硬校验新权威字段（写错会导致预算静默走兜底，必须 retry）；
 * legacy 字段不阻断（可继续落库供诊断），非法值由归一层丢弃。
 */
const R8_NUMERIC_TIME_FIELDS: ReadonlyArray<{ key: string; min: number; max: number }> = [
  { key: 'sessionsLengthMin', min: 1, max: 480 },
  { key: 'sessionLengthMin', min: 1, max: 480 }, // 兼容单数拼写
  { key: 'objectiveScopeHours', min: 0.1, max: 2000 },
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function collectTimeDimensionViolations(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const record = payload as Record<string, unknown>;
  const raw = asRecord(record.understanding)?.time_dimensions
    ?? asRecord(asRecord(record.goalConversation)?.understanding)?.time_dimensions
    ?? asRecord(asRecord(record.state)?.understanding)?.time_dimensions;
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return ['understanding.time_dimensions 必须是对象'];
  }
  const rawRecord = raw as Record<string, unknown>;
  const violations: string[] = [];
  for (const { key, min, max } of R8_NUMERIC_TIME_FIELDS) {
    const value = rawRecord[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      violations.push(`understanding.time_dimensions.${key} 必须是数字`);
      continue;
    }
    if (value < min || value > max) {
      violations.push(`understanding.time_dimensions.${key} 超出合理范围 [${min}, ${max}]`);
    }
  }
  const deadline = rawRecord.deadlineDate;
  if (deadline !== undefined && deadline !== null && !normalizeDeadlineDate(deadline)) {
    violations.push('understanding.time_dimensions.deadlineDate 必须是 YYYY-MM-DD 或 null');
  }
  const version = rawRecord.timeModelVersion;
  if (version !== undefined && version !== null) {
    if (typeof version !== 'number' || version < 1 || version > 2) {
      violations.push('understanding.time_dimensions.timeModelVersion 必须是 1 或 2');
    }
  }
  return violations;
}

/**
 * 从 LLM 原始响应中提取结构化 JSON 与对话正文。
 * 复用共享核心（raw-trailing → code-fence → JSON: marker），行为与原实现一致。
 */
export function extractStructuredPayload(content: string): StructuredParseResult {
  const result = extractStructuredPayloadWithDialogue(content);
  return {
    parsedJson: result.parsedJson as GoalStructuredPayload | null,
    dialogueText: result.dialogueText,
    parseMode: result.parseMode as GoalStructuredParseMode,
    parseError: result.parseError,
  };
}

export function validateGoalConversationStructuredOutput(
  content: string,
  options: { deltaMode?: boolean } = {}
): StructuredValidationResult {
  // 允许新版扁平结构（understanding/nextQuestions/...直接在顶层）和旧版包装结构（goalConversation 包装层）
  const allowedTopLevelKeys = new Set([
    'reply', 'state', 'goalConversation', 'hints',
    'understanding', 'nextQuestions', 'quickReplies', 'confirmedProposal', 'confidenceScores', 'structuredData',
    // 澄清契约 shadow 观测（2026-11-20 Phase 1）：只透传给服务端记录「本应拦截的提案」，
    // 不改变用户可见行为；不是对话推进的权威字段。
    'clarification', 'nextAction', 'proposalAction',
    // goal→path 资料采集缝：hidden 顶层输出（不向用户展示，由 path-material-collect 消费）
    'needsMaterial',
    // 动机信号/动机帧（规则：hidden，静默累积）：规范位置在 state 下，但模型可能直接写在顶层
    // （输入 shape 回写的既有兼容口径，见 normalizeGoalConversationModelPayload 的 `...state` 展开）。
    // 不在这里放行会整轮 invalid_top_level_keys 失败——内容由 skill 侧缺省留空，不会误采。
    'motivation_signal', 'mi_frames', 'motivationSignal', 'miFrames'
  ]);
  const { parsedJson, dialogueText, parseMode, parseError } = extractStructuredPayload(content);

  if (!parsedJson || typeof parsedJson !== 'object') {
    return {
      valid: false,
      parseMode,
      parsedJson: null,
      dialogueText,
      failureType: parseError ? 'json_parse_error' : 'missing_json_block',
      violations: parseError
        ? ['检测到 JSON 片段，但未能成功解析']
        : ['响应中未检测到合法的结构化 JSON 输出']
    };
  }

  const stage = parsedJson.stage || parsedJson.state?.stage;
  const hasReply = typeof parsedJson.reply === 'string' && parsedJson.reply.trim().length > 0;
  const goalConversation = parsedJson.goalConversation;
  const topLevelKeys = Object.keys(parsedJson);
  const invalidTopLevelKeys = topLevelKeys.filter((key) => !allowedTopLevelKeys.has(key));

  if (invalidTopLevelKeys.length > 0) {
    return {
      valid: false,
      parseMode,
      parsedJson,
      dialogueText,
      failureType: 'invalid_top_level_keys',
      violations: [`存在未允许的顶层字段: ${invalidTopLevelKeys.join(', ')}`]
    };
  }

  if (parsedJson.proposalAction !== undefined
    && !['keep', 'update', 'clear'].includes(String(parsedJson.proposalAction))) {
    return {
      valid: false,
      parseMode,
      parsedJson,
      dialogueText,
      failureType: 'invalid_goal_payload',
      violations: ['proposalAction 必须是 keep / update / clear 之一']
    };
  }

  if (parsedJson.hints !== undefined) {
    return {
      valid: false,
      parseMode,
      parsedJson,
      dialogueText,
      failureType: 'invalid_top_level_keys',
      violations: ['新版结构化输出不应包含 hints；quickReplies 直接放在顶层']
    };
  }

  // reply + state 在新旧两版都必需；Delta 模式（§5.4）下 state 缺席合法（缺席=不变）
  const stateRequired = !options.deltaMode;
  if (!hasReply || (stateRequired && (!parsedJson.state || typeof parsedJson.state !== 'object'))) {
    const missing: string[] = [];
    if (!hasReply) missing.push('reply');
    if (stateRequired && (!parsedJson.state || typeof parsedJson.state !== 'object')) missing.push('state');
    return {
      valid: false,
      parseMode,
      parsedJson,
      dialogueText,
      failureType: 'missing_required_fields',
      violations: [`缺少必要字段: ${missing.join(', ')}`]
    };
  }
  if (parsedJson.state !== undefined && (typeof parsedJson.state !== 'object' || parsedJson.state === null)) {
    return {
      valid: false,
      parseMode,
      parsedJson,
      dialogueText,
      failureType: 'missing_required_fields',
      violations: ['state 必须是对象（Delta 模式下可整体缺席）']
    };
  }

  // 兼容新旧两版结构：新版 understanding 等字段在顶层；旧版在 goalConversation 包装层；
  // 同时兼容模型按输入 shape 回写、把 understanding/nextQuestions 嵌进 state 的情况（统一协议 v2 止血）。
  // 优先级：顶层 > goalConversation 包装 > state.xxx
  //
  // 2026-12-06 澄清契约：clarification 是唯一事实源，nextQuestions 由后端从
  // clarification.unknowns 派生。只输出 clarification 的响应是合法形态——
  // 此处接受「显式 nextQuestions」或「clarification 对象」二者之一。
  const payload = asRecord(goalConversation || parsedJson);
  const hasUnderstanding =
    (payload?.understanding && typeof payload.understanding === 'object')
    || (parsedJson.state?.understanding && typeof parsedJson.state.understanding === 'object');
  const hasClarification =
    (payload?.clarification && typeof payload.clarification === 'object')
    || (parsedJson.state?.clarification && typeof parsedJson.state.clarification === 'object');
  const hasNextQuestions =
    Array.isArray(payload?.nextQuestions)
    || Array.isArray(parsedJson.state?.nextQuestions)
    || hasClarification;

  if (!hasUnderstanding && !options.deltaMode) {
    return {
      valid: false,
      parseMode,
      parsedJson,
      dialogueText,
      failureType: 'missing_required_fields',
      violations: ['缺少 understanding 对象 (查找位置：顶层 | goalConversation.understanding | state.understanding)']
    };
  }
  if (!hasNextQuestions) {
    return {
      valid: false,
      parseMode,
      parsedJson,
      dialogueText,
      failureType: 'missing_required_fields',
      violations: ['缺少 nextQuestions 数组或 clarification 对象 (查找位置：顶层 | goalConversation | state)']
    };
  }

  // R8：新时间模型字段类型/范围校验（不合法 → invalid_goal_payload，触发既有 retry notice）
  const timeDimensionViolations = collectTimeDimensionViolations(payload);
  if (timeDimensionViolations.length > 0) {
    return {
      valid: false,
      parseMode,
      parsedJson,
      dialogueText,
      failureType: 'invalid_goal_payload',
      violations: timeDimensionViolations,
    };
  }

  // Delta 模式：state 缺席时整体跳过；state 存在时按字段出现校验（缺席=不变，由合并层回填 previous）
  // 2026-12-09：confidence 已退出模型输出（平台按 stage 档位派生），不再作为必填数字校验。
  const statePresent = parsedJson.state && typeof parsedJson.state === 'object';
  if (!options.deltaMode) {
    if (!['understanding', 'proposing', 'ready', 'completed'].includes(stage)) {
      return {
        valid: false,
        parseMode,
        parsedJson,
        dialogueText,
        failureType: 'invalid_stage',
        violations: ['state.stage 必须是 understanding / proposing / ready / completed 之一']
      };
    }
  } else if (statePresent) {
    if (parsedJson.state.stage !== undefined && !['understanding', 'proposing', 'ready', 'completed'].includes(parsedJson.state.stage)) {
      return {
        valid: false,
        parseMode,
        parsedJson,
        dialogueText,
        failureType: 'invalid_stage',
        violations: ['state.stage 必须是 understanding / proposing / ready / completed 之一']
      };
    }
  }

  return {
    valid: true,
    parseMode,
    parsedJson,
    dialogueText,
    failureType: 'none',
    violations: []
  };
}

export function hasValidStructuredPayload(content: string): boolean {
  return validateGoalConversationStructuredOutput(content).valid;
}
