import { createHash } from 'crypto';
import { logger } from '../../utils/logger';
import { derivePlannedOutline } from './path-planning-hints';
import { resolveAuthoritativeGoalStage } from './goal-conversation.stage-authority';
import {
  RESPONSE_TRIAGE_KEY,
  RESPONSE_TRIAGE_PENDING_KEY,
  triageGoalResponse,
} from './response-triage';
import type { GoalTerminalKind } from './goal-conversation.exit';
import { buildClarificationShadowObservation } from './goal-clarification-contract';

/** 显式挂载上限：与 path 层 MAX_UPLOAD_MATERIAL_PACKS / GOAL_PATH_MATERIAL_LIMIT 同一数字。 */
export const GOAL_MATERIAL_ATTACH_LIMIT = 3;
/**
 * 开放专题包的挂载上限（2026-12-26 Topic Pack v2）：
 * 与 `TOPIC_PACK_MATERIAL_LIMIT`（100）对齐，允许会话完整绑定大型专题池；
 * 在线送入模型的详细 Brief 与 Path 打包窗口由下游按 L0 地图 + 文档级 RAG 恒定限流。
 */
export const GOAL_TOPIC_MATERIAL_ATTACH_LIMIT = 100;

export const GOAL_STAGES = ['understanding', 'proposing', 'ready', 'completed'] as const;

/**
 * 复用未完成会话时，把专题边界快照合并回 `collectedData.topicScope`。
 *
 * 复用分支只更新 `materialIds/topicPackId` 列，不改 `collectedData`；若这里不补，
 * path 交接从 `collectedData.topicScope` 取边界会取到 null，路径退化成用户原目标
 * （2026-12-07 实测：同一描述命中旧会话，专题主线失效）。
 * 损坏/缺省的 collectedData 一律重建为新对象，不抛。
 */
export function mergeTopicScopeIntoCollectedData(
  raw: string | null | undefined,
  scope: unknown
): string {
  let parsed: Record<string, unknown> = {};
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
  }
  parsed.topicScope = scope;
  return JSON.stringify(parsed);
}

/**
 * 挂载列表输入净化：只留非空字符串、去重保序、截到上限。
 * 输入不是数组时返回 undefined（调用方未声明）；是数组时恒返回数组（可能为空 = 显式不挂载）。
 *
 * `limit` 缺省为 GOAL_MATERIAL_ATTACH_LIMIT（3）；专题包链路传
 * GOAL_TOPIC_MATERIAL_ATTACH_LIMIT（100）。
 */
export function sanitizeMaterialIdsInput(
  raw: unknown,
  limit: number = GOAL_MATERIAL_ATTACH_LIMIT
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cap = Math.max(1, Math.floor(Number(limit) || GOAL_MATERIAL_ATTACH_LIMIT));
  const seen = new Set<string>();
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (id && !seen.has(id)) seen.add(id);
    if (seen.size >= cap) break;
  }
  return [...seen];
}

/**
 * 学习者会话的挂载列表（学习者对专题无感，2026-12-13）：包内资料是底座，
 * 个人资料在前、包内资料补足到上限（超出的按包内排序从尾部让位）。
 *
 * 为什么每次写入都要合并：前端每个回复回合都会整包回传自己的挂载列表（没挂就是 []），
 * 服务端据此覆盖会话的 materialIds。只认回传列表的话，发起时挂上的包内资料会在下一轮被冲掉。
 * 验课通道不走这里——那边「未声明取包内全集、显式列表照旧整包生效」的口径不变。
 */
export function mergeLearnerMaterialIds(
  declared: string[] | undefined,
  packMaterialIds: string[],
  limit: number = GOAL_TOPIC_MATERIAL_ATTACH_LIMIT
): string[] {
  const cap = Math.max(1, Math.floor(Number(limit) || GOAL_TOPIC_MATERIAL_ATTACH_LIMIT));
  return [...new Set([...(declared ?? []), ...packMaterialIds])].slice(0, cap);
}

/**
 * goal_conversations.materialIds 列（JSON 文本）→ string[] | null。
 * null=存量语义（列缺失/损坏 → 自动扫库兜底）；[] 与非空数组=显式口径。
 */
export function parseConversationMaterialIds(raw: string | null | undefined): string[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.map((id) => String(id || '').trim()).filter(Boolean);
  } catch {
    return null;
  }
}

export function sanitizeVisibleContent(text: string): string {
  if (!text) return '';

  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * S2 数据质量修复：判断会话是否"开始未完成"（collectedData.messages 中尚无任何 AI 回复）。
 * start 流程先建行再调 AI，AI 失败/超时后重试会堆出多条同 description 的 active 空会话；
 * 这类会话可安全复用（没有沉淀任何真实对话），而有 AI 回复的会话代表已完成过一次 start，
 * 后续 start 属于用户显式"规划新目标"，必须新建，保留前端新对话语义。
 */
export function hasAiReplyInCollectedData(conversation: { collectedData: string | null }): boolean {
  try {
    const data = JSON.parse(conversation.collectedData || '{}') as Record<string, unknown> | null;
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    return messages.some((m: unknown) => {
      const role = (m as { role?: unknown } | null | undefined)?.role;
      return role === 'ai' || role === 'assistant';
    });
  } catch {
    return false;
  }
}


export function getCore(internal: unknown): { stage: string; confidence: number; isCompleted: boolean; conversationId?: string | null; learningPath?: unknown } {
  const internalRecord = (internal && typeof internal === 'object' ? internal : {}) as Record<string, unknown>;
  const core = (internalRecord.core && typeof internalRecord.core === 'object'
    ? internalRecord.core
    : {}) as Record<string, unknown>;
  return {
    stage: (core.stage || 'understanding') as string,
    confidence: typeof core.confidence === 'number' ? core.confidence : 0,
    isCompleted: !!core.isCompleted,
    conversationId: (core.conversationId ?? null) as string | null,
    learningPath: core.learningPath || null,
  };
}

/**
 * 预览口径修正（走查 P7）：给 confirmedProposal 附加生成口径的
 * `plannedMilestones` 与清洗后的 `previewStages`。
 */
export function withPlannedOutline<T>(confirmedProposal: T): T {
  if (!confirmedProposal || typeof confirmedProposal !== 'object') return confirmedProposal;
  const proposal = confirmedProposal as Record<string, unknown>;
  const { plannedMilestones, milestoneRange, stages } = derivePlannedOutline(proposal);
  return { ...proposal, plannedMilestones, milestoneRange, previewStages: stages } as unknown as T;
}

interface StructuredGoalDataShape {
  learner?: { identity?: unknown; [key: string]: unknown };
  [key: string]: unknown;
}

export function getGoalExt(internal: unknown): {
  understanding: Record<string, unknown>;
  nextQuestions: unknown[];
  quickReplies?: unknown[];
  collected: Record<string, unknown>;
  structuredData?: StructuredGoalDataShape | null;
  confirmedProposal?: Record<string, unknown> | null;
  confidenceScores?: unknown;
  motivationSignal?: unknown;
  miFrames?: unknown;
  clarification?: unknown;
  nextAction?: 'ask' | 'propose' | 'close';
  proposalAction?: 'keep' | 'update' | 'clear';
} {
  const internalRecord = (internal && typeof internal === 'object' ? internal : {}) as Record<string, unknown>;
  const extRecord = internalRecord.ext;
  const goalConversation = extRecord && typeof extRecord === 'object'
    ? (extRecord as Record<string, unknown>).goalConversation
    : undefined;
  const ext = (goalConversation && typeof goalConversation === 'object'
    ? goalConversation
    : {}) as Record<string, unknown>;
  return {
    understanding: (ext.understanding || {}) as Record<string, unknown>,
    nextQuestions: Array.isArray(ext.nextQuestions) ? ext.nextQuestions : [],
    quickReplies: Array.isArray(ext.quickReplies) ? ext.quickReplies : undefined,
    collected: (ext.collected || {}) as Record<string, unknown>,
    structuredData: ext.structuredData as StructuredGoalDataShape | null | undefined,
    confirmedProposal: withPlannedOutline(ext.confirmedProposal) as Record<string, unknown> | null | undefined,
    confidenceScores: ext.confidenceScores,
    motivationSignal: ext.motivationSignal,
    miFrames: ext.miFrames,
    clarification: ext.clarification,
    nextAction: ext.nextAction as 'ask' | 'propose' | 'close' | undefined,
    proposalAction: ext.proposalAction as 'keep' | 'update' | 'clear' | undefined,
  };
}

/**
 * 澄清契约 shadow（2026-11-20 Phase 1）：只记录「模型给了提案、但契约说还缺
 * 第一站/停机条件级信息」的轮次，不改写回复、不改阶段、不改持久化。
 */
export function logClarificationShadow(
  conversationId: string,
  stage: string,
  goalExt: { clarification?: unknown; nextAction?: string; confirmedProposal?: unknown }
): void {
  const observation = buildClarificationShadowObservation({
    conversationId,
    stage,
    clarification: goalExt?.clarification,
    nextAction: goalExt?.nextAction,
    confirmedProposal: goalExt?.confirmedProposal,
  });
  if (!observation) return;
  logger.warn('[goal-clarification-shadow] 本应拦截的提案（未改变用户可见行为）', observation);
}

export function getStructuredOutputValid(aiResponse: unknown): boolean {
  const debug = (aiResponse as { debug?: { structuredOutputValid?: unknown } } | null | undefined)?.debug;
  return debug?.structuredOutputValid === true;
}

/** 优先 runtimeEnvelope.businessState.phase，否则 internal.core.stage */
export function resolveStageFromResponse(aiResponse: unknown): string {
  const phase = (aiResponse as { runtimeEnvelope?: { businessState?: { phase?: unknown } } } | null | undefined)
    ?.runtimeEnvelope?.businessState?.phase;
  if (typeof phase === 'string' && (GOAL_STAGES as readonly string[]).includes(phase)) {
    return phase;
  }
  return getCore((aiResponse as { internal?: unknown } | null | undefined)?.internal).stage;
}

export function resolveConfidenceFromResponse(aiResponse: unknown): number {
  const envelopeConf = (aiResponse as { runtimeEnvelope?: { businessState?: { confidence?: unknown } } } | null | undefined)
    ?.runtimeEnvelope?.businessState?.confidence;
  if (typeof envelopeConf === 'number' && Number.isFinite(envelopeConf)) return envelopeConf;
  return getCore((aiResponse as { internal?: unknown } | null | undefined)?.internal).confidence;
}

export function buildPreviousState(data: unknown, fallbackStage: string) {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const runtimeNextState = d.runtimeNextState;
  const runtimeEnvelope = d.runtimeEnvelope && typeof d.runtimeEnvelope === 'object'
    ? d.runtimeEnvelope as Record<string, unknown>
    : undefined;
  const envelopeNextState = runtimeEnvelope?.contextUpdate && typeof runtimeEnvelope.contextUpdate === 'object'
    ? (runtimeEnvelope.contextUpdate as Record<string, unknown>).nextState
    : undefined;
  const next = (runtimeNextState && typeof runtimeNextState === 'object'
    ? runtimeNextState
    : (envelopeNextState && typeof envelopeNextState === 'object'
      ? envelopeNextState
      : null)) as Record<string, unknown> | null;

  if (next) {
    return {
      // 172-1：stage 只认持久化权威源；runtimeNextState.stage 是模型自报值副本，不能反向覆盖降级结果
      stage: resolveAuthoritativeGoalStage(data as Record<string, unknown> | null | undefined, fallbackStage),
      confidence: typeof next.confidence === 'number' ? next.confidence : (typeof d.confidence === 'number' ? d.confidence : 0),
      understanding: next.understanding || d.understanding || {},
      collected: next.collected || d.collected || {},
      structuredData: next.structuredData !== undefined ? next.structuredData : (d.structuredData ?? null),
      confirmedProposal: next.confirmedProposal !== undefined ? next.confirmedProposal : (d.confirmedProposal ?? null),
      confidenceScores: next.confidenceScores !== undefined ? next.confidenceScores : (d.confidenceScores ?? null),
      // 收敛窗口起点：proposalAction=clear 时由 updateCollectedData 写入；0/null=未重置。
      convergenceWindowStartUserTurn: typeof d.convergenceWindowStartUserTurn === 'number'
        ? d.convergenceWindowStartUserTurn
        : null,
      motivationSignal: d.motivationSignal ?? d.motivation_signal ?? null,
      miFrames: d.miFrames ?? d.mi_frames ?? null,
      motivation_signal: d.motivation_signal ?? d.motivationSignal ?? null,
      mi_frames: d.mi_frames ?? d.miFrames ?? null,
    };
  }

  return {
    stage: (d.stage || fallbackStage || 'understanding') as string,
    confidence: typeof d.confidence === 'number' ? d.confidence : 0,
    understanding: d.understanding || {},
    collected: d.collected || {},
    structuredData: d.structuredData ?? null,
    confirmedProposal: d.confirmedProposal ?? null,
    confidenceScores: d.confidenceScores ?? null,
    convergenceWindowStartUserTurn: typeof d.convergenceWindowStartUserTurn === 'number'
      ? d.convergenceWindowStartUserTurn
      : null,
    motivationSignal: d.motivationSignal ?? d.motivation_signal ?? null,
    miFrames: d.miFrames ?? d.mi_frames ?? null,
    motivation_signal: d.motivation_signal ?? d.motivationSignal ?? null,
    mi_frames: d.mi_frames ?? d.miFrames ?? null,
  };
}

export function withConversationId<T>(result: T, conversationId: string): T {
  const r = (result ?? {}) as Record<string, unknown>;
  const internal = (r.internal ?? {}) as Record<string, unknown>;
  return {
    ...r,
    runtimeEnvelope: r.runtimeEnvelope || null,
    internal: {
      ...internal,
      core: {
        ...((internal.core ?? {}) as Record<string, unknown>),
        conversationId,
      },
      ext: internal.ext || {
        goalConversation: {
          understanding: {},
          nextQuestions: [],
          collected: {},
        },
      },
    },
  } as unknown as T;
}

export function toServiceResult(aiResponse: unknown, conversationId: string, overrides?: {
  stage?: string;
  confidence?: number;
  isCompleted?: boolean;
  learningPath?: unknown;
  userVisible?: string;
  /** 显式终局类型（answer_only / no_path / hard_blocked / path_bound） */
  terminalKind?: GoalTerminalKind;
  /** 持久化快照回填（#159） */
  fallbackGoalExt?: { confirmedProposal?: unknown; structuredData?: unknown; confidenceScores?: unknown } | null;
}) {
  const ai = (aiResponse ?? {}) as Record<string, unknown>;
  const stage = overrides?.stage || resolveStageFromResponse(aiResponse);
  const confidence = typeof overrides?.confidence === 'number' ? overrides.confidence : resolveConfidenceFromResponse(aiResponse);
  const goalExt = getGoalExt(ai.internal);
  const fallback = overrides?.fallbackGoalExt || null;
  const resolvedGoalExt = {
    ...goalExt,
    confirmedProposal: goalExt.confirmedProposal !== undefined ? goalExt.confirmedProposal : (fallback?.confirmedProposal ?? undefined),
    structuredData: goalExt.structuredData !== undefined ? goalExt.structuredData : (fallback?.structuredData ?? undefined),
    confidenceScores: goalExt.confidenceScores !== undefined ? goalExt.confidenceScores : (fallback?.confidenceScores ?? undefined),
  };
  logClarificationShadow(conversationId, stage, resolvedGoalExt);
  return {
    userVisible: overrides?.userVisible ?? (ai.userVisible as string | undefined) ?? '',
    runtimeEnvelope: ai.runtimeEnvelope || null,
    internal: {
      core: {
        conversationId,
        stage,
        confidence,
        isCompleted: overrides?.isCompleted ?? (stage === 'ready' || stage === 'completed'),
        ...(overrides?.learningPath !== undefined ? { learningPath: overrides.learningPath } : {}),
        ...(overrides?.terminalKind ? { terminalKind: overrides.terminalKind } : {}),
      },
      ext: {
        goalConversation: {
          ...resolvedGoalExt,
          // 分诊结论（纯函数）：随结果透出，供虚拟会话遥测统计「分诊命中率」
          responseTriage: triageGoalResponse({
            ...resolvedGoalExt.understanding,
            clarification: resolvedGoalExt.clarification,
          }),
        },
      },
    },
  };
}

/** 导师上一条回复的尾部摘录（确认裁决输入）：取 collectedData.messages 最后一条 ai 的内容尾段。 */
export function lastAssistantExcerpt(data: unknown): string {
  const source = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const messages = Array.isArray(source.messages) ? source.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i] as { role?: unknown; content?: unknown } | null | undefined;
    if (m?.role === 'ai' && typeof m.content === 'string' && m.content.trim()) {
      return m.content.slice(-300);
    }
  }
  return '';
}

/**
 * 剔除历史末尾那条与「本轮即将发送的输入」完全相同的用户消息（#160 落库/调用解耦的配套）。
 * 只认最后一条、且必须同角色同（清洗后）内容；不匹配时原样返回，不复制数组。
 */
export function stripTrailingUserInput(history: unknown[], userInput: string): unknown[] {
  const last = history[history.length - 1] as { role?: unknown; content?: unknown } | null | undefined;
  if (last && last.role === 'user' && String(last.content ?? '') === sanitizeVisibleContent(userInput)) {
    return history.slice(0, -1);
  }
  return history;
}

/** 快捷补充归一化：兼容 string[] 与 {text,icon?}[]，去空去重、最多 4 条（与前端渲染一致） */
export function normalizeQuickReplies(input: unknown): Array<{ text: string; icon?: string }> {
  if (!Array.isArray(input)) return [];
  const out: Array<{ text: string; icon?: string }> = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const rawText = typeof raw === 'string'
      ? raw
      : (raw && typeof raw === 'object' && typeof (raw as { text?: unknown }).text === 'string'
        ? String((raw as { text: string }).text)
        : '');
    const text = rawText.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const icon = raw && typeof raw === 'object' && typeof (raw as { icon?: unknown }).icon === 'string'
      ? (raw as { icon: string }).icon
      : undefined;
    out.push(icon ? { text, icon } : { text });
    if (out.length >= 4) break;
  }
  return out;
}

/** 回合幂等标记用：只存哈希，避免把整句用户原文在 collectedData 里再存一份 */
export function hashTurnReply(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/**
 * 回合级幂等（#160）：判定本次用户消息要不要追加；返回 false 表示本回合的用户消息此前已落库。
 */
export function resolveUserTurnAppend(data: Record<string, unknown>, sanitizedContent: string, idempotencyKey?: string, action?: string): boolean {
  const replyHash = hashTurnReply(sanitizedContent);
  const pending = data.pendingUserTurn as { replyHash?: string; idempotencyKey?: string; action?: string; at?: number } | undefined;
  // D2-06：先比较幂等键。pending 已带旧 key、本次带新 key → 同一文本也是「新回合」：
  // 路由层已按新 key 建了新的 in-flight 任务，若这里仍按哈希当重试吞掉，新回合不会追加用户消息
  // 且旧 key 的恢复态错位；同时两个同文本回合会并发跑模型。仅 key 相同、或本次未带 key 时，
  // 才按内容哈希判定为同一回合重试。
  const pendingKey = typeof pending?.idempotencyKey === 'string' ? pending.idempotencyKey : '';
  const incomingKey = typeof idempotencyKey === 'string' ? idempotencyKey : '';
  const keyChanged = Boolean(pendingKey && incomingKey && pendingKey !== incomingKey);
  if (pending && !keyChanged && pending.replyHash === replyHash) {
    // 重试时首轮未带 key（或旧数据无 key）则补写，供刷新后「继续回复」复用同一幂等键。
    if (idempotencyKey && !pending.idempotencyKey) pending.idempotencyKey = idempotencyKey;
    if (action && !pending.action) pending.action = action;
    const messages = data.messages as Array<Record<string, unknown>>;
    const last = messages[messages.length - 1];
    if (last && (last.role === 'ai' || last.role === 'assistant')) messages.pop();
    return false;
  }
  // 记录幂等键与起始时间：GET 恢复快照据此把「用户消息已存、AI 回复未完成」识别为可恢复回合，
  // 前端「继续回复」带同一 key 重放/续等（不重复落用户消息、不重复调模型）。
  // keyChanged 时这里整体覆写 pendingUserTurn，旧 key 的 in-flight 结果按 revision 自然作废。
  data.pendingUserTurn = {
    replyHash,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    ...(action ? { action } : {}),
    at: Date.now()
  };
  return true;
}

/**
 * 确认轮的硬阻断读 storedTriage（快照）而非重新分诊。
 */
export function writeProposalTriageSnapshot(
  stage: 'understanding' | 'proposing' | 'ready' | 'completed',
  data: Record<string, unknown>
): void {
  if (stage !== 'proposing') return;
  if (data[RESPONSE_TRIAGE_KEY] || data[RESPONSE_TRIAGE_PENDING_KEY]) return;
  const understanding = (data.understanding && typeof data.understanding === 'object'
    ? data.understanding
    : {}) as Record<string, unknown>;
  const proposalTriage = triageGoalResponse({
    ...understanding,
    clarification: data.clarification,
  });
  if (proposalTriage) data[RESPONSE_TRIAGE_KEY] = proposalTriage;
}
