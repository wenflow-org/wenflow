import { logger } from '../../utils/logger';
import {
  isProposalConfirmChip,
  PROPOSAL_CONFIRM_CHIP_PATTERN,
  reconcileGoalConversationOutput,
} from './output-consistency';
import { mergeStateDelta } from './delta-merge';
import {
  deriveLegacyUnderstandingFromClarification,
  deriveNextQuestionsFromClarification,
} from './clarification-derivation';
import { extractStructuredPayload, type GoalStructuredFailureType, type StructuredParseResult, validateGoalConversationStructuredOutput } from './structured-validator';
import { mergeUnderstanding, sanitizeUnderstanding, buildCollected } from './understanding';
import { buildDefaultRuntimeContract, type RuntimeContract } from '../../services/prompt-lab/runtime-contract';
import { adaptGoalConversationEnvelope, type RuntimeEnvelope } from '../../services/prompt-lab/envelope-adapter';
import type { QuickReply, GoalConversationInternal, GoalConversationAgentResult, StageControlOptions, GoalConversationStateSnapshot } from './index';

export const DEFAULT_GOAL_RUNTIME_CONTRACT = buildDefaultRuntimeContract('goal-conversation', 'conversational');

export function buildGoalRuntimeEnvelope(
  result: Pick<GoalConversationAgentResult, 'userVisible' | 'internal'>,
  options: {
    contract: RuntimeContract;
    status?: 'succeeded' | 'partial' | 'blocked' | 'failed';
    reason?: string | null;
  }
): RuntimeEnvelope {
  return adaptGoalConversationEnvelope(result, {
    contract: options.contract,
    status: options.status || 'succeeded',
    reason: options.reason ?? null,
  });
}

export function normalizeDialogueText(text: string): string {
  return text
    .replace(/^第一段[：:]/m, '')
    .replace(/^第二段[：:].*$/m, '')
    .replace(/```json[\s\S]*$/m, '')
    .trim();
}

export function enforceSingleQuestionForUnderstanding(text: string, stage: 'understanding' | 'proposing' | 'ready' | 'completed'): string {
  if (!text || stage !== 'understanding') {
    return text;
  }

  let usedQuestion = false;
  const lines = text.split('\n');
  const normalizedLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      normalizedLines.push(line);
      continue;
    }

    const hasQuestion = /[？?]/.test(trimmed);
    if (!hasQuestion) {
      normalizedLines.push(line);
      continue;
    }

    if (!usedQuestion) {
      const chineseIdx = trimmed.indexOf('？');
      const englishIdx = trimmed.indexOf('?');
      const firstQuestionIdx = chineseIdx === -1
        ? englishIdx
        : englishIdx === -1
          ? chineseIdx
          : Math.min(chineseIdx, englishIdx);
      if (firstQuestionIdx >= 0) {
        normalizedLines.push(trimmed.slice(0, firstQuestionIdx + 1));
      } else {
        normalizedLines.push(trimmed);
      }
      usedQuestion = true;
      continue;
    }

    // 超过 1 个问题时，将其改写为说明句，避免连续追问
    normalizedLines.push(trimmed.replace(/[？?]/g, '。'));
  }

  return normalizedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 快选里的「确认/放行」语义（2026-10-31 用户走查）。
 * 正则定义已收口到 `./output-consistency`（单一真理源），此处仅透传导出以保持既有导入兼容。
 */
export { PROPOSAL_CONFIRM_CHIP_PATTERN, isProposalConfirmChip };

/**
 * proposing 阶段的快选归一化：剔除确认语义项，且**不再凭空补齐**。
 *
 * 历史行为：模型没给快选时补一对 `[确认，生成学习路径][需要调整]`（旧实现），
 * 于是实测 136/136 个 proposing 回合都带着快选，与确认条同屏。
 * 现在 proposing 的快选只承担「调整方向」，确认由界面确认条唯一承担；
 * 剔空＝整行不渲染，页面只剩一个下一步。
 *
 * 只做归一化、不判 invalid：这不是格式错误，不该让整轮重试
 * （goal 回合重试成本高，且连续失败会以 422 掉到用户脸上）。
 */
export function normalizeProposingQuickReplies(quickReplies: QuickReply[], stage: string): QuickReply[] {
  if (stage !== 'proposing') return quickReplies;
  const dropped = quickReplies.filter((item) => isProposalConfirmChip(item.text));
  if (!dropped.length) return quickReplies;
  logger.warn('[skill:goal-conversation] proposing 剔除确认类快选（确认动作归界面确认条）', {
    droppedCount: dropped.length,
    droppedTexts: dropped.map((item) => item.text),
    keptCount: quickReplies.length - dropped.length,
  });
  return quickReplies.filter((item) => !isProposalConfirmChip(item.text));
}

export function inferQuickRepliesFromList(content: string): QuickReply[] {
  const listItems = content.match(/(?:^|\n)\s*(?:\d+[.、]|[•-])\s*(.+?)(?=\n|$)/g);
  if (!listItems || listItems.length < 2 || listItems.length > 5) return [];

  return listItems.map((item) => ({
    text: item.replace(/^\s*(?:\d+[.、]|[•-])\s*/, '').trim()
  }));
}

function asLooseRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function asOptionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

export function buildConfirmationBlock(parsedJson: unknown): string {
  const parsed = asLooseRecord(parsedJson);
  const understanding = asOptionalRecord(parsed.understanding);
  const parsedBackground = asOptionalRecord(parsed.background);
  const understandingBackground = asOptionalRecord(understanding?.background);
  const painPoints = parsed.pain_points || understanding?.pain_points;
  return `【确认方案】
你想学的是：${parsed.real_problem || understanding?.real_problem || understanding?.surface_goal || '学习目标'}
你的情况是：${parsedBackground?.current_level || understandingBackground?.current_level || '待确认'}
期望见效：${parsedBackground?.expected_time || understandingBackground?.expected_time || '待确认'}
${painPoints ? `你的痛点是：${painPoints}\n` : ''}
确认这个方向对吗？如有补充可以告诉我。`;
}


/**
 * 各 stage 的置信度档位上下界（172-1 的单一置信度口径）。
 *
 * 降级回合（模型自报 ready/completed → 平台回落 proposing）必须把 confidence 一并重算进
 * proposing 档，不能沿用模型自报的 ready 档值，否则会出现「stage=proposing 且 confidence≥0.95」
 * 的自相矛盾组合（stage 的结构性双源已由 goal-conversation.stage-authority 收口，只剩置信度口径）。
 *
 * proposing 的上界 0.94 刻意严格低于 ready 的下界 0.95：两档不重叠，
 * 「proposing + ≥0.95」在结构上不再可能出现（降级重算与常规归一都走这张表）。
 */
export const STAGE_CONFIDENCE_BANDS = {
  understanding: { min: 0.15, max: 0.92, mid: 0.5 },
  proposing: { min: 0.75, max: 0.94, mid: 0.85 },
  ready: { min: 0.95, max: 0.98, mid: 0.96 }
} as const;

/** 置信度档位表（只读导出）：服务层降级重算与这里同口径，测试用它做一致性校验。 */
export const GOAL_STAGE_CONFIDENCE_BANDS = STAGE_CONFIDENCE_BANDS;

/**
 * 平台派生的回合置信度：取 stage 档位的代表值（`band.mid`，落在档位区间内）。
 *
 * 2026-12-09（core v22）起 confidence 不再由模型输出：模型每轮编一个两位小数，
 * 代码拿到后第一件事就是按 stage 档位把它夹回区间（信息熵归零），同时它还是
 * 每轮必填的数字字段——漏写就判 missing_required_fields 整轮重试。
 * 现在档位是唯一来源，模型每轮少填一个必填项。
 */
export function deriveStageConfidence(
  stage: 'understanding' | 'proposing' | 'ready' | 'completed'
): number {
  const band = STAGE_CONFIDENCE_BANDS[stage as keyof typeof STAGE_CONFIDENCE_BANDS]
    || STAGE_CONFIDENCE_BANDS.understanding;
  return band.mid;
}

export function normalizeStageAndConfidence(
  stage: 'understanding' | 'proposing' | 'ready' | 'completed',
  confidence: number,
  options?: StageControlOptions
): { stage: 'understanding' | 'proposing' | 'ready' | 'completed'; confidence: number } {
  let normalizedStage = stage;
  let normalizedConfidence = Number.isFinite(confidence) ? confidence : 0.2;

  const previousStage = options?.previousStage;

  if (previousStage === 'proposing' && options?.confirmProposal === true) {
    normalizedStage = 'ready';
  }

  // completed 不在档位表内：沿用历史兜底口径（cap 0.92 / floor 0.15），行为不变。
  const band = STAGE_CONFIDENCE_BANDS[normalizedStage as keyof typeof STAGE_CONFIDENCE_BANDS]
    || STAGE_CONFIDENCE_BANDS.understanding;
  normalizedConfidence = Math.min(normalizedConfidence, band.max);
  normalizedConfidence = Math.max(normalizedConfidence, band.min);

  return {
    stage: normalizedStage,
    confidence: Math.min(normalizedConfidence, 0.99)
  };
}

/**
 * 缺失硬字段 → 确定性收集提问（修复批 17-①）。路由表字段路径映射成学员能答的人话；
 * 未映射的字段给通用模板。压回死锁的破局点：把「再确认」对话强制转向「补字段」。
 */
export function buildMissingFieldQuestion(missing: string[]): string | null {
  if (!Array.isArray(missing) || missing.length === 0) return null;
  const joined = missing.join('|');
  if (/time_budget|time_horizon/i.test(joined)) {
    return '排路径前还差一项时间安排：这几周你打算怎么投入？每周练几天、每天大概多久？';
  }
  if (/exam|deadline|timeline/i.test(joined)) {
    return '还差一个时间锚点：这件事的截止时间或目标节点大概是什么时候？';
  }
  const firstField = String(missing[0] || '').split('(')[0];
  return `还差一项关键信息（${firstField}），用一句话告诉我你的情况就行。`;
}
export function hasThinProposalPayload(payload: {
  understanding?: unknown;
  confirmedProposal?: unknown;
  structuredData?: unknown;
}): { thin: boolean; missing: string[] } {
  const understanding = asLooseRecord(payload.understanding);
  const confirmedProposal = asLooseRecord(payload.confirmedProposal);
  const structuredData = asLooseRecord(payload.structuredData);

  // V3 §10 P1.7: 优先从 routing 表（cache）取门禁字段，回落到硬编码。
  // 门禁 = hard-required（推进的硬条件）+ proposal-output（提案本身的内容），
  // 后者此前只有渲染用途、无人校验，于是「理解够了、模型没给提案」也进 proposing（#162）。
  const gateFields = getCachedGateFields();
  const requiredFields = gateFields
    ? [...gateFields.hardRequired, ...gateFields.proposalOutput]
    : null;

  // 取嵌套路径值
  const valueAt = (obj: Record<string, unknown>, path: string): unknown => {
    if (!obj || typeof obj !== 'object') return undefined;
    return path.split('.').reduce<unknown>((cur, p) => (
      cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[p] : undefined
    ), obj);
  };
  const isNonEmptyString = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;
  const isNonEmptyArray = (v: unknown): boolean =>
    Array.isArray(v) && v.filter((item: unknown) => typeof item === 'string' && item.trim().length > 0).length >= 2;
  // key_stages 至少 1 个有效阶段（2026-12-05）：单点概念可以只有一站，2 段下限退役——
  // 此前模型如实给出 1 站会被判「方案太薄」压回 understanding，逼出凑数的第二站。
  const isStageList = (v: unknown): boolean =>
    Array.isArray(v) && v.filter((item: unknown) => typeof item === 'string' && item.trim().length > 0).length >= 1;

  // real_problem 只做结构判定（2026-12-07）：非空即视为已填写。
  // 此前用“长度 <6 字 / 与 surface_goal 二字组重叠 ≥0.6”猜它是不是“真诊断”，
  // 会把如实复述用户原话的输入压回 understanding；诊断质量交给提示词与后续产品优化。

  // 时间字段只做结构判定（2026-12-07）：非空即视为已采集。此前用「未明确/不清楚/不知道/无」
  // 词表猜语义，会把模型如实写出的“未明确”判成缺失、反复追问；这类判断交回模型与后续产品优化。

  // 缺失字段收集（排障用）：checkField 返回 false 时记录 fieldId
  const missing: string[] = [];

  if (requiredFields && requiredFields.length > 0) {
    // 把 fieldId 拆到 understanding / confirmedProposal 两个根上
    const checkField = (fieldId: string): boolean => {
      if (fieldId.startsWith('understanding.')) {
        const path = fieldId.slice('understanding.'.length);
        const v = valueAt(understanding, path);
        if (path === 'real_problem') {
          return isNonEmptyString(v);
        }
        if (path === 'available_resources.time_budget' || path === 'available_resources.time_horizon') {
          return isNonEmptyString(v);
        }
        return isNonEmptyString(v) || isNonEmptyArray(v);
      }
      if (fieldId.startsWith('confirmedProposal.')) {
        const path = fieldId.slice('confirmedProposal.'.length);
        const v = valueAt(confirmedProposal, path);
        if (path === 'key_stages') return isStageList(v);
        if (path === 'out_of_scope') return Array.isArray(v);
        return isNonEmptyString(v);
      }
      return true; // userVisible / core.* 等不参与该判定
    };

    // 时间信号三选一（2026-11-17 进入态改造）：time_budget / time_horizon 之外，
    // 单次可投入时长 time_per_session 与 time_dimensions.sessionsLengthMin 也是有效时间信息。
    // 规则 23 的「无期限自由学习按单次 25 分钟静默落档即视为满足」此前在代码里没有兑现：
    // 模型按提示词落了 time_per_session=25，thinCheck 却只认 time_budget/time_horizon，
    // 方案被压回 understanding（真机 gc_1794910169154_01o30g0）。
    const tb = valueAt(understanding, 'available_resources.time_budget');
    const th = valueAt(understanding, 'available_resources.time_horizon');
    const tps = valueAt(understanding, 'available_resources.time_per_session');
    const sessionsMin = valueAt(understanding, 'time_dimensions.sessionsLengthMin');
    const hasTimeAny = isNonEmptyString(tb) || isNonEmptyString(th) || isNonEmptyString(tps)
      || (typeof sessionsMin === 'number' && Number.isFinite(sessionsMin) && sessionsMin > 0);
    if (!hasTimeAny) {
      missing.push('available_resources.time_budget/time_horizon/time_per_session(缺失)');
    }

    const nonTimeFields = requiredFields.filter(
      (id) =>
        id !== 'understanding.available_resources.time_budget' &&
        id !== 'understanding.available_resources.time_horizon'
    );
    const otherChecks = nonTimeFields.map(checkField);

    for (let i = 0; i < otherChecks.length; i++) {
      if (!otherChecks[i]) {
        const fieldId = nonTimeFields[i];
        if (fieldId) missing.push(fieldId);
      }
    }

    const allRequiredHit = hasTimeAny && otherChecks.every(Boolean);
    // V3：阈值 = 硬必需字段数（time_budget/time_horizon 二选一算 1 个）
    // 旧硬编码兜底固定阈值 5，但 V3 routing 实际数量可能少于 5（当前 5 个 = 3 + 1）
    // 用 otherChecks.length + 1 与 allRequiredHit 含义一致；不再 max(_, 5)
    return { thin: !allRequiredHit, missing };
  }

  // 兜底：原硬编码逻辑（real_problem 只判非空，2026-12-07）
  const hasRealProblem = isNonEmptyString(understanding.real_problem);
  const hasTimeBudget = isNonEmptyString(valueAt(understanding, 'available_resources.time_budget'));
  const hasTimeHorizon = isNonEmptyString(valueAt(understanding, 'available_resources.time_horizon'));
  const hasTimePerSession = isNonEmptyString(valueAt(understanding, 'available_resources.time_per_session'))
    || (typeof valueAt(understanding, 'time_dimensions.sessionsLengthMin') === 'number'
      && Number(valueAt(understanding, 'time_dimensions.sessionsLengthMin')) > 0);
  const hasAnyTime = hasTimeBudget || hasTimeHorizon || hasTimePerSession;
  const successCriteria = asLooseRecord(understanding.success_criteria);
  const hasSuccessCriteria = typeof successCriteria.observable_result === 'string'
    && successCriteria.observable_result.trim().length > 0;
  const hasProposalDirection = typeof confirmedProposal.learning_direction === 'string'
    && confirmedProposal.learning_direction.trim().length > 0;
  const hasFirstDeliverable = typeof confirmedProposal.first_deliverable === 'string'
    && confirmedProposal.first_deliverable.trim().length > 0;
  const hasKeyStages = Array.isArray(confirmedProposal.key_stages)
    && confirmedProposal.key_stages.filter((item: unknown) => typeof item === 'string' && item.trim().length > 0).length >= 1;
  const hasOutOfScope = Array.isArray(confirmedProposal.out_of_scope);
  const hasStructuredOutline = structuredData && typeof structuredData === 'object' && Object.keys(structuredData).length > 0;

  const evidenceCount = [
    hasRealProblem,
    hasAnyTime,
    hasSuccessCriteria,
    hasProposalDirection,
    hasFirstDeliverable,
    hasKeyStages,
    hasOutOfScope,
    hasStructuredOutline
  ].filter(Boolean).length;

  const thin = !(hasRealProblem && hasAnyTime && hasSuccessCriteria && hasProposalDirection && hasFirstDeliverable && hasKeyStages && hasOutOfScope) || evidenceCount < 6;
  if (thin) {
    if (!hasRealProblem) missing.push('real_problem');
    if (!hasAnyTime) missing.push('available_resources.time_budget/time_horizon/time_per_session');
    if (!hasSuccessCriteria) missing.push('success_criteria.observable_result');
    if (!hasProposalDirection) missing.push('confirmedProposal.learning_direction');
    if (!hasFirstDeliverable) missing.push('confirmedProposal.first_deliverable');
    if (!hasKeyStages) missing.push('confirmedProposal.key_stages');
    if (!hasOutOfScope) missing.push('confirmedProposal.out_of_scope');
  }
  return { thin, missing };
}

// V3 §10 P1.7: 模块级缓存——门禁字段清单（hard-required + proposal-output）
export interface GoalGateFieldRouting {
  /** routing 表里 promptRole=hard-required 的 understanding 字段（推进的硬条件） */
  hardRequired: string[];
  /** routing 表里 promptRole=proposal-output 的 confirmedProposal 字段（提案本身） */
  proposalOutput: string[];
}

let _goalGateFieldsCache: GoalGateFieldRouting | null = null;
let _goalGateFieldsLoadingAt = 0;
export const HARD_REQUIRED_CACHE_TTL_MS = 30_000;

// jest 下跳过模块级异步预热：fire-and-forget 的 import() 链会在测试环境拆除后执行，
// 触发 "import after environment torn down"（--runInBand 全量回归会以非零码退出）。
// 该缓存为尽力而为（冷缓存回落硬编码校验），跳过不影响任何断言语义。
export const isUnderJest = process.env.JEST_WORKER_ID !== undefined;

export function getCachedGateFields(): GoalGateFieldRouting | null {
  // 同步访问；过期时间到了启动后台刷新（但不阻塞）
  const now = Date.now();
  if (_goalGateFieldsCache && now - _goalGateFieldsLoadingAt < HARD_REQUIRED_CACHE_TTL_MS) {
    return _goalGateFieldsCache;
  }
  if (!isUnderJest && now - _goalGateFieldsLoadingAt > HARD_REQUIRED_CACHE_TTL_MS) {
    _goalGateFieldsLoadingAt = now;
    void refreshGateFieldsCache();
  }
  return _goalGateFieldsCache;
}

/**
 * 由 routing 行装配门禁字段清单；导出供单测注入（生产只由 refreshGateFieldsCache 调用）。
 *
 * proposal-output 行（confirmedProposal.learning_direction / first_deliverable /
 * key_stages / out_of_scope / scope_size）此前**只用于渲染 supplement**——routing 加载后
 * 门禁只校验 hard-required 的 4 个 understanding 字段，于是「理解够了但模型没给提案」
 * 照样进入 proposing，确认后生成一条 confirmedProposal=null 的路径（#162）。
 */
export function applyGoalGateRoutingRows(
  rows: Array<{ fieldId: string; promptRole?: string | null }>
): void {
  _goalGateFieldsCache = {
    hardRequired: rows.filter((r) => r.promptRole === 'hard-required').map((r) => r.fieldId),
    proposalOutput: rows.filter((r) => r.promptRole === 'proposal-output').map((r) => r.fieldId),
  };
  _goalGateFieldsLoadingAt = Date.now();
}

export async function refreshGateFieldsCache(): Promise<void> {
  try {
    const { getAgentRoutings } = await import('../../services/field-dispatcher');
    const rows = await getAgentRoutings('goal-conversation');
    // 允许清空：admin 移除全部 hard-required 后缓存必须同步更新（旧守卫会永久保留旧清单）
    applyGoalGateRoutingRows(rows);
  } catch (err) {
    logger.debug('[skill:goal-conversation] refresh gate field cache failed', {
      error: (err as Error).message,
    });
  }
}

// 启动时预热一次（不 await）；jest 下跳过（见 isUnderJest 说明）
if (!isUnderJest) {
  void refreshGateFieldsCache();
}

/**
 * 从 ACTIVE prompt metadata 解析 Delta 开关（§5.4）。
 * 锚点链：core.yaml deltaOutput → 编译产物 frontmatter → seed metadata.promptLab.deltaOutput。
 */
export function extractDeltaOutputMode(metadata: unknown): boolean {
  if (!metadata) return false;
  try {
    const parsed = typeof metadata === 'string' ? JSON.parse(metadata) : metadata;
    return parsed?.promptLab?.deltaOutput === true;
  } catch {
    return false;
  }
}

/**
 * 模型响应 → 会话状态（纯函数；导出以便对确定性判分/跨轮回退做单测）。
 */
export function parseGoalConversationResponse(
  content: string,
  previousUnderstanding?: unknown,
  stageControlOptions?: StageControlOptions,
  deltaOptions?: { deltaMode?: boolean }
): GoalConversationAgentResult {
  const { parsedJson, dialogueText: extractedDialogueText } = extractStructuredPayload(content);
  let dialogueText = extractedDialogueText;

  let stage: 'understanding' | 'proposing' | 'ready' | 'completed' = 'understanding';
  let quickReplies: QuickReply[] = [];
  let structuredData: Record<string, unknown> | null | undefined = undefined;
  let confirmedProposal: Record<string, unknown> | null | undefined = undefined;
  let confidenceScores: Record<string, unknown> | null | undefined = undefined;
  // shadow 观测（Phase 1）：只透传，不参与 stage/提案门禁。
  let clarification: unknown = undefined;
  let nextAction: 'ask' | 'propose' | 'close' | undefined;
  let proposalAction: 'keep' | 'update' | 'clear' | undefined;
  let nextQuestions: string[] = [];
  let understanding: Record<string, unknown> = { ...(previousUnderstanding as Record<string, unknown> | null | undefined || {}) };
  let normalizedPayload: Record<string, unknown> = {};
  // 动机信号/动机帧跨轮累积（hidden）：模型输出在 state.motivation_signal / state.mi_frames，
  // normalize 展开到顶层；上一轮值经 previousState 传入，做浅合并保持跨轮
  const previousStateRecord = asOptionalRecord(stageControlOptions?.previousState);
  const previousMotivationSignal = stageControlOptions?.previousState?.motivationSignal
    || previousStateRecord?.motivation_signal
    || null;
  const previousMiFrames = stageControlOptions?.previousState?.miFrames
    || previousStateRecord?.mi_frames
    || null;
  let motivationSignal: unknown = previousMotivationSignal;
  let miFrames: unknown = previousMiFrames;

  if (parsedJson) {
    normalizedPayload = normalizeGoalConversationModelPayload(parsedJson);
    if (deltaOptions?.deltaMode) {
      // Delta 试验（§5.4）：模型只产出变动字段，平台合并回完整状态
      understanding = mergeStateDelta(previousUnderstanding, normalizedPayload.understanding) as Record<string, unknown>;
    } else {
      understanding = mergeUnderstanding(previousUnderstanding, normalizedPayload);
    }
    // needsMaterial（hidden，goal→path 资料采集缝）：统一收进 understanding 随既有
    // collectedData.understanding 持久化，避免新增存储列。跨轮累积：本轮缺席=沿用上一轮，
    // null=清空。放在 merge 之后统一处理，同时覆盖 delta / 非 delta 两种模式。
    if (normalizedPayload.needsMaterial !== undefined) {
      understanding = { ...understanding, needsMaterial: normalizedPayload.needsMaterial };
    }
    const validStages = ['understanding', 'proposing', 'ready', 'completed'];
    const stageFromPayload = parsedJson.stage || parsedJson.state?.stage;
    if (validStages.includes(stageFromPayload)) {
      stage = stageFromPayload;
    } else if (deltaOptions?.deltaMode && validStages.includes(stageControlOptions?.previousStage as string)) {
      // Delta：stage 缺席=不变，回填上一轮阶段
      stage = stageControlOptions!.previousStage as typeof stage;
    } else {
      stage = 'understanding';
    }

    const payloadNextQuestions = normalizedPayload.nextQuestions;
    nextQuestions = Array.isArray(payloadNextQuestions) ? payloadNextQuestions as string[] : [];

    // 本轮模型新输出的动机信号：delta 模式缺席=沿用上一轮；非 delta 覆盖
    const newMotivationSignal = normalizedPayload.motivation_signal ?? normalizedPayload.motivationSignal;
    const newMiFrames = normalizedPayload.mi_frames ?? normalizedPayload.miFrames;
    if (newMotivationSignal !== undefined && newMotivationSignal !== null) {
      motivationSignal = motivationSignal && typeof motivationSignal === 'object' && typeof newMotivationSignal === 'object'
        ? { ...(motivationSignal as Record<string, unknown>), ...(newMotivationSignal as Record<string, unknown>) }
        : newMotivationSignal;
    }
    if (newMiFrames !== undefined && newMiFrames !== null) {
      miFrames = miFrames && typeof miFrames === 'object' && typeof newMiFrames === 'object' && !Array.isArray(miFrames) && !Array.isArray(newMiFrames)
        ? { ...(miFrames as Record<string, unknown>), ...(newMiFrames as Record<string, unknown>) }
        : newMiFrames;
    }

    const payloadQuickReplies = normalizedPayload.quickReplies || parsedJson.hints?.quickReplies;
    if (Array.isArray(payloadQuickReplies)) {
      quickReplies = payloadQuickReplies.map((item: unknown) => (
        typeof item === 'string' ? { text: item } : { text: (item as QuickReply).text, icon: (item as QuickReply).icon }
      )).filter((item: QuickReply) => item.text && item.text.trim().length > 0);
    }

    structuredData = normalizedPayload.structuredData as Record<string, unknown> | null | undefined;
    confirmedProposal = normalizedPayload.confirmedProposal as Record<string, unknown> | null | undefined;
    confidenceScores = normalizedPayload.confidenceScores as Record<string, unknown> | null | undefined;
    clarification = normalizedPayload.clarification;
    nextAction = normalizeNextAction(normalizedPayload.nextAction);
    proposalAction = normalizeProposalAction(normalizedPayload.proposalAction);

    if (!understanding || Object.keys(understanding).length === 0) {
      understanding = mergeUnderstanding(previousUnderstanding, normalizedPayload);
    }
    understanding = deriveLegacyUnderstandingFromClarification(understanding, clarification);
    nextQuestions = deriveNextQuestionsFromClarification(nextQuestions, clarification);
  } else {
    if (content.includes('【确认方案】')) {
      stage = 'proposing';

      const goalMatch = content.match(/你想学的是[：:]\s*([\s\S]+?)(?=\n你的情况|\n背景|\n期望|\n每周|$)/);
      const baseMatch = content.match(/你的情况(?:是)?[：:]\s*([\s\S]+?)(?=\n期望|\n每周|\n痛点|\n确认|$)/);
      const timeMatch = content.match(/期望见效[：:]\s*(.+?)(?:\n|$)/);
      const painMatch = content.match(/你的痛点(?:是)?[：:]\s*([\s\S]+?)(?=\n确认|\n如有|$)/);

      if (goalMatch) understanding.real_problem = goalMatch[1].trim();
      if (baseMatch || timeMatch) {
        understanding.background = {
          ...asLooseRecord(understanding.background),
          ...(baseMatch ? { current_level: baseMatch[1].trim() } : {}),
          ...(timeMatch ? { expected_time: timeMatch[1].trim() } : {})
        };
      }
      if (painMatch) understanding.pain_points = painMatch[1].trim();
    } else {
      quickReplies = inferQuickRepliesFromList(content);
    }

    const contentLower = content.toLowerCase();
    if (contentLower.includes('确认请回复') || contentLower.includes('如有补充')) {
      stage = 'proposing';
    }
  }

  // confidence：唯一来源是 stage（2026-12-09 v22 起退出模型输出，见 deriveStageConfidence）。
  // 模型即使仍回写旧值也不会被采用——同一件事不再有两个真源。
  let confidence = deriveStageConfidence(stage);

  const explicitClear = proposalAction === 'clear';
  if (explicitClear) {
    // 显式清空：用户换了根本目标。旧草稿不得复活，也不得被状态机自动提升回 proposing。
    confirmedProposal = null;
    if (stage === 'proposing' || stage === 'ready') stage = 'understanding';
    if (nextAction === 'propose') nextAction = 'ask';
  }

  // stage 可能被 explicitClear / 提案门改写，统一在归一前按最终 stage 重算
  const stageControl = normalizeStageAndConfidence(stage, deriveStageConfidence(stage), stageControlOptions);
  stage = stageControl.stage;
  confidence = stageControl.confidence;

  // 提案的跨轮口径是「缺席=不变」：模型本轮没复述 confirmedProposal（delta 模式常态，
  // 或只是没再贴一遍）时，门禁要看上一轮落库的那份，否则同一个已有提案的会话会在
  // 每轮不复述时被误判「提案为空」而压回 understanding（#159 同类跨轮语义）。
  // proposalAction=clear 是唯一例外：本轮就是要把上一份清掉，不能回退。
  const previousConfirmedProposal = stageControlOptions?.previousState?.confirmedProposal ?? null;
  const shouldDropProposal = explicitClear || stage === 'completed';
  const resolvedConfirmedProposal = shouldDropProposal
    ? null
    : (confirmedProposal !== undefined
      ? confirmedProposal
      : (previousConfirmedProposal ?? undefined));
  const effectiveConfirmedProposal = shouldDropProposal ? null : (confirmedProposal ?? previousConfirmedProposal);
  const thinCheck = hasThinProposalPayload({
    understanding,
    confirmedProposal: effectiveConfirmedProposal,
    structuredData,
  });
  if (stage === 'proposing' && thinCheck.thin) {
    stage = 'understanding';
    confidence = Math.min(confidence, 0.78);
    // 压回可观测性：记录缺失的 hard-required 字段（路由表驱动），便于排障
    logger.warn('[skill:goal-conversation] proposing → understanding 压回（硬必需字段不齐）', {
      missing: thinCheck.missing,
    });
 
    // 死锁破解（修复批 17-①，u19 GOAL_STUCK_LOOP critical 实证）：压回后若只让模型自然续写，
    // 它会重发方案再要确认，而学员确认又被 stage 门挡在裁决之外——双向死锁 10 分钟。
    // 这里把缺失字段转成一条确定性收集提问顶掉模型的下一问，逼对话走向「补字段」而非「再确认」。
    const collectedQuestion = buildMissingFieldQuestion(thinCheck.missing);
    if (collectedQuestion) nextQuestions = [collectedQuestion];
  }

  understanding = sanitizeUnderstanding(understanding);
  dialogueText = normalizeDialogueText(dialogueText);
  if (parsedJson?.reply) {
    dialogueText = normalizeDialogueText(String(parsedJson.reply));
  }
  if (!dialogueText && parsedJson) {
    dialogueText = stage === 'proposing' ? buildConfirmationBlock(parsedJson) : '我来帮你分析一下...';
  }

  if (!dialogueText) {
    dialogueText = content.trim();
  }

  dialogueText = enforceSingleQuestionForUnderstanding(dialogueText, stage);

  if (stage === 'understanding') {
    nextQuestions = nextQuestions.slice(0, 1);
  }

  quickReplies = normalizeProposingQuickReplies(quickReplies, stage);
  // 输出一致性护栏（2026-11-26）：结构是唯一真值——阶段数/成功标准/确认类快选/默认时间假设
  // 都在这里做确定性收敛，不依赖模型每次把数字说对。
  const reconciled = reconcileGoalConversationOutput({
    reply: dialogueText,
    quickReplies,
    understanding,
    confirmedProposal: resolvedConfirmedProposal,
    stage,
  });
  dialogueText = reconciled.reply;
  quickReplies = reconciled.quickReplies;
  understanding = reconciled.understanding;

  const parsed: GoalConversationAgentResult = {
    userVisible: dialogueText,
    internal: {
      core: {
        stage,
        confidence,
        isCompleted: stage === 'ready' || stage === 'completed'
      },
      ext: {
        goalConversation: {
          understanding,
          nextQuestions,
          quickReplies: quickReplies.length > 0 ? quickReplies : undefined,
          collected: buildCollected(understanding, normalizedPayload),
          structuredData,
          confirmedProposal: resolvedConfirmedProposal,
          confidenceScores,
          motivationSignal: motivationSignal as Record<string, unknown> | null,
          miFrames: miFrames as Record<string, unknown> | null,
          // shadow 观测：仅在模型本轮确实产出时透出，保持既有 DTO 形状不变。
          ...(clarification !== undefined ? { clarification: clarification as Record<string, unknown> | null } : {}),
          ...(nextAction ? { nextAction } : {}),
          ...(proposalAction ? { proposalAction } : {})
        }
      }
    }
  };

  // Delta 试验（§5.4）量测：漏报率观测（emitted=模型本轮产出，merged=合并后全量）
  if (deltaOptions?.deltaMode) {
    const emittedKeys = Object.keys((normalizedPayload.understanding || {}) as object).length;
    parsed.deltaStats = {
      mode: true,
      emittedUnderstandingKeys: emittedKeys,
      mergedUnderstandingKeys: Object.keys(understanding || {}).length,
      emptyDelta: emittedKeys === 0,
      stateEmitted: Boolean(parsedJson?.state),
    };
  }
  return parsed;
}

/**
 * Accept legacy wrapper and input-shaped state fields, then give the parser one
 * canonical raw payload. The preferred model shape remains top-level fields.
 */
export function normalizeGoalConversationModelPayload(parsedJson: unknown): Record<string, unknown> {
  const topLevel: Record<string, unknown> = parsedJson && typeof parsedJson === 'object'
    ? parsedJson as Record<string, unknown>
    : {};
  const legacyRaw = topLevel.goalConversation;
  const legacy: Record<string, unknown> = legacyRaw && typeof legacyRaw === 'object'
    ? legacyRaw as Record<string, unknown>
    : {};
  const stateRaw = topLevel.state;
  const state: Record<string, unknown> = stateRaw && typeof stateRaw === 'object'
    ? stateRaw as Record<string, unknown>
    : {};

  return {
    ...state,
    ...legacy,
    ...topLevel,
    understanding: topLevel.understanding ?? legacy.understanding ?? state.understanding,
    nextQuestions: topLevel.nextQuestions ?? legacy.nextQuestions ?? state.nextQuestions,
    quickReplies: topLevel.quickReplies ?? legacy.quickReplies ?? state.quickReplies,
    confirmedProposal: topLevel.confirmedProposal ?? legacy.confirmedProposal ?? state.confirmedProposal,
    structuredData: topLevel.structuredData ?? legacy.structuredData ?? state.structuredData,
    confidenceScores: topLevel.confidenceScores ?? legacy.confidenceScores ?? state.confidenceScores,
    // 澄清契约 shadow（Phase 1）：仅透传观测，不参与状态合并与阶段推进。
    clarification: topLevel.clarification ?? legacy.clarification ?? state.clarification,
    nextAction: topLevel.nextAction ?? legacy.nextAction ?? state.nextAction,
    proposalAction: topLevel.proposalAction ?? legacy.proposalAction ?? state.proposalAction,
  };
}

export function normalizeNextAction(value: unknown): 'ask' | 'propose' | 'close' | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === 'ask' || text === 'propose' || text === 'close' ? text : undefined;
}

export function normalizeProposalAction(value: unknown): 'keep' | 'update' | 'clear' | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === 'keep' || text === 'update' || text === 'clear' ? text : undefined;
}

export function buildStructuredOutputErrorMessage(attemptCount: number): string {
  return `本轮结构化输出连续 ${attemptCount} 次未通过校验，状态未更新。请点击重试，再尝试一次。`;
}

/**
 * 统一协议 v2：把上一次校验失败的 violations 注入下一次重试的 user message，
 * 让模型知道哪里错了，下次怎么调整。原版只是原样重发同一份 messages，
 * 模型反复用同一错误形状回写。注入点：user content 尾部追加 retry notice。
 */
/**
 * 讲课漂移检测（2026-11-12 实证 gc_1794449336845）：goal 对话的身份是「收敛学习方案」，
 * 不是教学回合。用户说「你给我讲」时，导师切讲课模式成段授课（**小标题**+多段机制讲解），
 * 阶段停在 understanding、确认面板永不出現——用户被漂移进了一场没有出口的即时答疑。
 *
 * 判据（2026-11-21 按回合阶段 + 结构，覆盖合法长提案）：
 * - understanding / 未知阶段：成段预演就是越界——≥2 个 6 字以上粗体小标题且总长 ≥400，
 *   或总长 ≥800（即使无小标题）→ 命中；
 * - proposing / ready / completed：**合法的长提案**可以远超 800 字（阶段、边界、假设写全），
 *   此时只按「结构形态」判：出现 ≥2 个粗体小标题的成段授课才命中，纯长文不拦。
 * 这样既不放过真讲课，也不会把写详细的方案当成漂移而强制重试。
 */
export function assessGoalTeachingDrift(reply: string, stage: string): { valid: boolean; failureReason?: string; violations?: string[] } {
  const text = String(reply || '');
  if (!text) return { valid: true };
  const stageKey = String(stage || '').trim().toLowerCase();
  const proposalStage = stageKey === 'proposing' || stageKey === 'ready' || stageKey === 'completed';
  const boldHeadings = text.match(/\*\*[^*\n]{6,}\*\*/g) || [];
  const structuralLecture = boldHeadings.length >= 2 && text.length >= 400;
  const lectureLike = structuralLecture || (!proposalStage && text.length >= 800);
  if (!lectureLike) return { valid: true };
  return {
    valid: false,
    failureReason: 'GOAL_TEACHING_DRIFT',
    violations: [
      `reply 呈讲课形态（${boldHeadings.length} 个粗体小标题、${text.length} 字、阶段=${stageKey || 'unknown'}）——goal 对话不是教学回合`,
    ],
  };
}

/**
 * 收敛窗口超时检测（2026-11-13 20 用户实证 u10）。
 *
 * 现象：文献综述目标在 6 个 AI 回合里持续追问/给建议，始终不产 confirmedProposal，
 * 时间紧张的学习者最后一轮说完就离场，goal 以 `learner-left` 收尾、零路径。
 * 提示词已有「第 5 轮 AI 回合必须显式假设并进入 proposing」的硬规则，但模型没有遵守——
 * 这类「轮数到达仍不收敛」是确定性可判的，放进软校验强制带反馈重试。
 *
 * 判据：历史用户轮次 + 本轮 ≥ 5，且输出 stage 不在 proposing/completed、且没有
 * confirmedProposal。已有提案/已收口不拦；1-4 轮的正常采集不拦。
 */
export function assessGoalConvergenceOverdue(
  parsed: unknown,
  input: unknown,
): { valid: boolean; failureReason?: string; violations?: string[] } {
  const parsedRecord = asOptionalRecord(parsed);
  const parsedState = asOptionalRecord(parsedRecord?.state);
  // 显式大幅转向本身会退回 understanding 并清空草稿；这不是“迟迟不收敛”，
  // 本轮不能触发收敛窗口重试（否则平台会把用户刚换的新方向又顶回旧方案）。
  if (String(parsedRecord?.proposalAction ?? parsedState?.proposalAction ?? '') === 'clear') {
    return { valid: true };
  }
  const stage = String(parsedState?.stage ?? parsedRecord?.stage ?? '');
  if (stage === 'proposing' || stage === 'completed' || stage === 'ready') return { valid: true };
  if (parsedRecord?.confirmedProposal || parsedState?.confirmedProposal) return { valid: true };

  const inputRecord = asOptionalRecord(input);
  const rawHistory = inputRecord?.conversationHistory;
  const history: unknown[] = Array.isArray(rawHistory) ? rawHistory : [];
  const priorUserTurns = history.filter((m) => String(asOptionalRecord(m)?.role || '') === 'user').length;
  // 转向重置：clear 那一轮把窗口起点记到当时的用户轮次；之后按“起点之后”的轮数计。
  const previousState = asOptionalRecord(inputRecord?.previousState);
  const rawStart = Number(previousState?.convergenceWindowStartUserTurn);
  const startTurn = Number.isFinite(rawStart) && rawStart > 0 ? rawStart : 0;
  const userTurns = priorUserTurns + 1 - startTurn;
  if (userTurns < 5) return { valid: true };

  return {
    valid: false,
    failureReason: 'GOAL_CONVERGENCE_OVERDUE',
    violations: [
      `已进行 ${userTurns} 轮用户回合仍未给出 confirmedProposal（stage=${stage || 'unknown'}）——超出收敛窗口`,
    ],
  };
}

export function buildRetryNotice(prevFailureType: string, prevViolations: string[]): string {
  if (prevFailureType === 'GOAL_TEACHING_DRIFT') {
    return [
      '[上一轮 reply 越界成讲课 — 请修正后重新输出]',
      '你的身份是收敛学习方案的导师，不是教学回合。用户要「直接讲给我/现在就解释」时：',
      '① 只给最简定位（≤3 句，给概念锚点，不展开机制讲解，如「Agent＝大模型＋循环＋工具＋记事板，展开讲正是这条路径的主线」）；',
      '② 立刻把信号转回方案（「从头讲透这件事就是这条路径第一段的核心——方案定下来，第一课就从最底下那块讲起」）；',
      '③ reply 里禁止小标题式成段授课与课程内容预演——那是方案确认后 teaching-turn 的职责，越界会让用户失去确认面板与路径出口。',
      `违规格条目: ${(prevViolations || []).join('；')}`,
    ].join('\n');
  }
  if (prevFailureType === 'GOAL_CONVERGENCE_OVERDUE') {
    return [
      '[收敛窗口已到 — 本轮必须进入 proposing 并给出 confirmedProposal]',
      '你已经追问多轮仍没给方案，时间紧张的学习者会直接离场（2026-11-13 u10 实证：6 轮追问后 learner-left、零路径）。',
      '本轮只做三件事：',
      '① 用一句话确认你已经掌握的问题与方向判断（不要复述原话、不要罗列分析过程）；',
      '② 未明确单次时长时不要编造时间，留空 clarification.constraints，把其余非硬性缺口写入 clarification.assumptions（不在 reply 逐条播报假设）；',
      '③ 输出 confirmedProposal（learning_direction / first_deliverable / key_stages / scope_size / out_of_scope），state.stage=proposing，nextAction=propose，',
      '   reply 结尾引导点击下方「查看并确认」，不得再问任何新问题。',
      `违规格条目: ${(prevViolations || []).join('；')}`,
    ].join('\n');
  }
  const lines: string[] = [];
  lines.push('[上一轮结构化输出校验失败 — 请修正后重新输出]');
  lines.push(`失败类型: ${prevFailureType}`);
  if (prevViolations.length > 0) {
    lines.push('违规格条目:');
    for (const v of prevViolations) {
      lines.push(`- ${v}`);
    }
  }
  lines.push('');
  lines.push('请基于上述反馈修正输出 JSON 形态。常见修正点:');
  lines.push('- 若把 understanding 嵌进 state.understanding，请改为放到顶层（与 state 同级）');
  lines.push('- 若把 nextQuestions 嵌进 state.nextQuestions，请改为放到顶层');
  lines.push('- 不要使用 goalConversation 包装层；quickReplies / understanding / nextQuestions 等字段直接放在顶层');
  // 2026-12-09（core v22）：confidence 已退出模型输出，由平台按 stage 档位派生。
  // 旧文案要求「必须包含 stage / confidence」，照做会多出一个未声明键，反而再失败一轮。
  lines.push('- state 只包含 stage 一个字段（understanding / proposing / completed；不要填 done 或 confidence），不要把 understanding 塞进 state');
  lines.push('- 时间约束写在 clarification.constraints（availableTime 保留频次原话、timePerSessionMin 为数字、deadline 为 YYYY-MM-DD）；未提及则留空，不要输出已退役的 time_dimensions');
  lines.push('- 起草时严格按 system prompt 的输出规格，参考但不要照搬输入 payload 的嵌套形态');
  return lines.join('\n');
}

