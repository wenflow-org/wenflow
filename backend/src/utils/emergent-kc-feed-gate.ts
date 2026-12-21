/**
 * 课堂涌现候选 —— feed 级语义 gate（handler-only prompt `emergent-kc-feed-gate`；2026-12-20，先 shadow）。
 *
 * 设计原则（用户 2026-12-20 裁决）：语义由模型做，代码只做运输/完整性校验：
 * - 模型对候选池给出 keep / relevance / novelty / duplicateOf / anchorNodeId / rationale / confidence；
 * - 代码不按 label 匹配、不改写候选原文、不按分数阈值做语义取舍；只校验 id 归属、枚举、重复、keep 上限；
 * - 非法决策整条丢弃并记 droppedDecisionCount；模型失败/输出畸形返回 ok:false（调用方回退现有字段运输）；
 * - 本服务只返回 decisions，不写 DB、不接主 feed（shadow；集成由调用方做）。
 *
 * 放在 utils：learning 与 ai-teaching 都可调用，避免新增 services 域耦合（utils→composers 允许；不 import services）。
 */
import { callPrompt } from '../composers/prompt-composer';
import { getRequestContext } from '../core/request-context';
import { loadPromptFile } from '../composers/prompt-files/loader';
import type { PromptCallContext, PromptValidationResult } from '../composers/types';

export const EMERGENT_FEED_GATE_SKILL_ID = 'emergent-kc-feed-gate';
export const DEFAULT_EMERGENT_FEED_GATE_MAX_KEEP = 5;
/** gate 默认期限（ms，2026-12-20 夜间 A2）：真实调用超过该期限即 fail-open 回退字段运输；env 可覆盖，<=0 关闭期限。 */
export const DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS = 25_000;
export const EMERGENT_FEED_GATE_TIMEOUT_ERROR = 'EMERGENT_FEED_GATE_TIMEOUT';
export const EMERGENT_FEED_GATE_RELEVANCES = ['next_stage', 'next_lesson', 'low'] as const;
export const EMERGENT_FEED_GATE_NOVELTIES = ['novel', 'partial', 'already_covered'] as const;

export type EmergentFeedGateRelevance = (typeof EMERGENT_FEED_GATE_RELEVANCES)[number];
export type EmergentFeedGateNovelty = (typeof EMERGENT_FEED_GATE_NOVELTIES)[number];
export type EmergentFeedGateTargetKind = 'stage' | 'lesson';

export interface EmergentFeedGateCoreKc {
  kcId?: string | null;
  name?: string | null;
  description?: string | null;
}

export interface EmergentFeedGateTarget {
  kind: EmergentFeedGateTargetKind;
  pathId?: string | null;
  stageNumber?: number | null;
  title?: string | null;
  goal?: string | null;
  coreKcs?: Array<string | EmergentFeedGateCoreKc> | null;
  stillLearning?: Array<string | { name?: string | null }> | null;
  /** 可选 telemetry 透传（不进模型 payload）：gate 无 session 时用于 callPrompt 第三参。 */
  sessionId?: string | null;
  userId?: string | null;
  taskId?: string | null;
}

export interface EmergentFeedGateCandidate {
  candidateId: string;
  label: string;
  claim?: string | null;
  anchorKc?: string | null;
  relation?: string | null;
  novelty?: string | null;
  relevance?: string | null;
  confidence?: number | null;
  rationale?: string | null;
  quote?: string | null;
  sessionId?: string | null;
  taskId?: string | null;
}

export interface EmergentFeedGateAnchorNode {
  id: string;
  label: string;
}

export interface EmergentFeedGateInput {
  target: EmergentFeedGateTarget;
  candidates: EmergentFeedGateCandidate[];
  anchorNodes?: EmergentFeedGateAnchorNode[] | null;
  maxKeep?: number;
  /** 可选 telemetry 透传（不进模型 payload）。 */
  sessionId?: string | null;
  userId?: string | null;
  pathId?: string | null;
  taskId?: string | null;
}

export interface EmergentFeedGateDecision {
  candidateId: string;
  keep: boolean;
  relevance: EmergentFeedGateRelevance;
  novelty: EmergentFeedGateNovelty;
  duplicateOf: string | null;
  anchorNodeId: string | null;
  rationale: string | null;
  confidence: number | null;
}

export interface EmergentFeedGateResult {
  ok: boolean;
  decisions: EmergentFeedGateDecision[];
  droppedDecisionCount: number;
  model?: string | null;
  promptCallId?: string | null;
  error?: string;
  skipped?: boolean;
  /** 仅当超过 deadline 时出现：调用方按失败处理（回退字段运输 / fail-open），并记 run.timedOut。 */
  timedOut?: boolean;
  /** 仅 timedOut 时带出，便于账本/测试断言实际生效的期限。 */
  deadlineMs?: number;
}

export interface EmergentFeedGatePayloadCandidate {
  candidateId: string;
  label: string;
  claim: string | null;
  anchorKc: string | null;
  relation: string | null;
  novelty: string | null;
  relevance: string | null;
  confidence: number | null;
  rationale: string | null;
  quote: string | null;
  sessionId: string | null;
  taskId: string | null;
}

export interface EmergentFeedGatePayload {
  target: {
    kind: EmergentFeedGateTargetKind | null;
    pathId: string | null;
    stageNumber: number | null;
    title: string | null;
    goal: string | null;
    coreKcs: string[];
    stillLearning: string[];
  };
  candidates: EmergentFeedGatePayloadCandidate[];
  anchorNodes: EmergentFeedGateAnchorNode[];
  maxKeep: number;
}

export interface EmergentFeedGateModelOutput {
  decisions: unknown[];
}

/** 注入式 evaluator 的返回形状（与 callPrompt 结果结构兼容；测试/集成可注入）。 */
export interface EmergentFeedGateCallResult {
  success: boolean;
  output?: unknown;
  error?: { code?: string; message?: string } | null;
  debug?: { model?: string | null; promptCallId?: string | null } | null;
}

export type EmergentFeedGateEvaluator = (
  input: EmergentFeedGateInput,
  payload: EmergentFeedGatePayload,
) => Promise<EmergentFeedGateCallResult>;

export interface EmergentFeedGateOptions {
  /** 注入式模型调用（测试/集成）；缺省走真实 callPrompt（NODE_ENV=test 时默认不调）。 */
  evaluator?: EmergentFeedGateEvaluator;
  /** 调用方显式跳过（不调模型）：返回 ok:false + skipped:true，由调用方走现有字段运输回退。 */
  skip?: boolean;
  /** 本次 gate 的期限（ms）；缺省取 env KC_EMERGENT_FEED_GATE_DEADLINE_MS（默认 25000）；<=0 关闭。 */
  deadlineMs?: number;
}

type JsonRecord = Record<string, unknown>;

// File-as-Truth：system prompt 直接来自 core.yaml 内存编译产物（与 final-alignment-reviewer / emergent-kc-extract 同款）。
const FEED_GATE_PROMPT = loadPromptFile(`skill:${EMERGENT_FEED_GATE_SKILL_ID}`)?.systemPrompt || '';

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text : null;
}

function asExactStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function normalizeConfidence(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.min(1, parsed));
}

function normalizeMaxKeep(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'string') return DEFAULT_EMERGENT_FEED_GATE_MAX_KEEP;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_EMERGENT_FEED_GATE_MAX_KEEP;
  return Math.max(0, Math.floor(parsed));
}

/** 模型给出的枚举必须逐字合法（仅 trim；不折叠大小写、不默认、不派生）。 */
function pickEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  const text = asTrimmedString(value);
  if (!text || !(allowed as readonly string[]).includes(text)) return null;
  return text as T;
}

/** 归一名称列表（只做结构：字符串或 {name} → 去空白/去重，保持顺序）。 */
function normalizeNameList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const text = typeof item === 'string' ? item.trim() : isRecord(item) ? asTrimmedString(item.name) : '';
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function buildTargetPayload(rawTarget: unknown): EmergentFeedGatePayload['target'] {
  const target: JsonRecord = isRecord(rawTarget) ? rawTarget : {};
  const kind = target.kind === 'lesson' ? 'lesson' : target.kind === 'stage' ? 'stage' : null;
  const stageNumber = typeof target.stageNumber === 'number' && Number.isFinite(target.stageNumber)
    ? target.stageNumber
    : null;
  return {
    kind,
    pathId: asNullableString(target.pathId),
    stageNumber,
    title: asNullableString(target.title),
    goal: asNullableString(target.goal),
    coreKcs: normalizeNameList(target.coreKcs),
    stillLearning: normalizeNameList(target.stillLearning),
  };
}

interface CandidateLookup {
  /** 归一（trim）后的 candidateId → 输入里的 canonical candidateId（首个）。 */
  ids: Map<string, string>;
  payloadCandidates: EmergentFeedGatePayloadCandidate[];
}

function buildCandidateLookup(rawCandidates: unknown): CandidateLookup {
  const ids = new Map<string, string>();
  const payloadCandidates: EmergentFeedGatePayloadCandidate[] = [];
  if (!Array.isArray(rawCandidates)) return { ids, payloadCandidates };
  for (const raw of rawCandidates) {
    if (!isRecord(raw)) continue;
    const rawId = typeof raw.candidateId === 'string' ? raw.candidateId : '';
    const key = rawId.trim();
    if (!key || ids.has(key)) continue;
    ids.set(key, rawId);
    payloadCandidates.push({
      candidateId: rawId,
      label: typeof raw.label === 'string' ? raw.label : '',
      claim: asExactStringOrNull(raw.claim),
      anchorKc: asExactStringOrNull(raw.anchorKc),
      relation: asExactStringOrNull(raw.relation),
      novelty: asExactStringOrNull(raw.novelty),
      relevance: asExactStringOrNull(raw.relevance),
      confidence: normalizeConfidence(raw.confidence),
      rationale: asExactStringOrNull(raw.rationale),
      quote: asExactStringOrNull(raw.quote),
      sessionId: asExactStringOrNull(raw.sessionId),
      taskId: asExactStringOrNull(raw.taskId),
    });
  }
  return { ids, payloadCandidates };
}

interface AnchorLookup {
  ids: Map<string, string>;
  payloadAnchorNodes: EmergentFeedGateAnchorNode[];
}

function buildAnchorLookup(rawNodes: unknown): AnchorLookup {
  const ids = new Map<string, string>();
  const payloadAnchorNodes: EmergentFeedGateAnchorNode[] = [];
  if (!Array.isArray(rawNodes)) return { ids, payloadAnchorNodes };
  for (const raw of rawNodes) {
    if (!isRecord(raw)) continue;
    const rawId = typeof raw.id === 'string' ? raw.id : '';
    const key = rawId.trim();
    if (!key || ids.has(key)) continue;
    ids.set(key, rawId);
    payloadAnchorNodes.push({ id: rawId, label: typeof raw.label === 'string' ? raw.label : '' });
  }
  return { ids, payloadAnchorNodes };
}

function uniqueNonEmpty(values: Array<string | null>): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (typeof value === 'string' && value && !out.includes(value)) out.push(value);
  }
  return out;
}

function firstNonEmpty(values: unknown[]): string {
  for (const value of values) {
    const text = asTrimmedString(value);
    if (text) return text;
  }
  return '';
}

/** callPrompt 第三参：sessionId/userId/pathId/taskId；无 session 时用 target / 当前请求 / 候选池中可用字段。 */
function buildGateCallContext(input: EmergentFeedGateInput, candidates: EmergentFeedGatePayloadCandidate[], payload: EmergentFeedGatePayload): PromptCallContext {
  const target: JsonRecord = isRecord(input.target) ? input.target : {};
  const candidateSessionIds = uniqueNonEmpty(candidates.map((candidate) => candidate.sessionId));
  const candidateTaskIds = uniqueNonEmpty(candidates.map((candidate) => candidate.taskId));
  /* 2026-12-21：gate 在各回合上下文构建里执行。此前候选池只有单一 session（几乎总是上一课）时，
     直接拿它当本次 LLM 调用的 sessionId；callPrompt 又优先 context.sessionId 于 requestContext.sessionId，
     导致同一 trace 里 gate 的 api-gateway/prompt_call 记成上一课会话、teaching-turn 记成当前课会话。
     归属优先：target 显式 → 当前请求上下文 → 候选同源兜底（离线/无请求上下文时仍保留原行为）。 */
  const sessionId = firstNonEmpty([
    target.sessionId, input.sessionId, getRequestContext().sessionId,
    candidateSessionIds.length === 1 ? candidateSessionIds[0] : '',
  ]);
  const userId = firstNonEmpty([target.userId, input.userId]);
  const pathId = firstNonEmpty([target.pathId, input.pathId, payload.target.pathId]);
  const taskId = firstNonEmpty([
    target.taskId, input.taskId,
    candidateTaskIds.length === 1 ? candidateTaskIds[0] : '',
  ]);
  const context: PromptCallContext = {};
  if (sessionId) context.sessionId = sessionId;
  if (userId) context.userId = userId;
  if (pathId) context.pathId = pathId;
  if (taskId) context.taskId = taskId;
  return context;
}

function validateFeedGateParsedOutput(parsed: unknown): PromptValidationResult {
  if (!isRecord(parsed) || !Array.isArray(parsed.decisions)) {
    return { valid: false, failureReason: 'EMERGENT_KC_FEED_GATE_DECISIONS_MISSING: 顶层必须是含 decisions 数组的 JSON 对象' };
  }
  return { valid: true };
}

function normalizeFeedGateOutput(parsed: unknown): EmergentFeedGateModelOutput {
  const record = isRecord(parsed) ? parsed : {};
  return { decisions: Array.isArray(record.decisions) ? record.decisions : [] };
}

/** 成功输出解包：必须为含 decisions 数组的对象；否则返回 null（解析坏 → ok:false）。 */
function readRawDecisions(output: unknown): unknown[] | null {
  if (!isRecord(output)) return null;
  return Array.isArray(output.decisions) ? output.decisions : null;
}

function readCallMeta(result: unknown): { model: string | null; promptCallId: string | null } {
  if (!isRecord(result)) return { model: null, promptCallId: null };
  const debug = isRecord(result.debug) ? result.debug : {};
  return {
    model: asTrimmedString(debug.model) || asTrimmedString(result.model) || null,
    promptCallId: asTrimmedString(debug.promptCallId) || null,
  };
}

function normalizeOptionalRef(value: unknown): { ok: true; ref: string | null } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, ref: null };
  if (typeof value !== 'string') return { ok: false };
  const text = value.trim();
  if (!text) return { ok: true, ref: null };
  return { ok: true, ref: text };
}

interface DecisionNormalizeContext {
  candidateIds: Map<string, string>;
  anchorIds: Map<string, string>;
  maxKeep: number;
}

/**
 * 逐条校验模型 decision：
 * - candidateId ∈ 输入且不重复（首个合法决策生效，后续重复决策丢弃）；
 * - keep 必须为 boolean；relevance/novelty 必须为合法枚举；
 * - duplicateOf ∈ 输入候选且 ≠ 自身（null 合法）；anchorNodeId ∈ anchorNodes.id（null 合法）；
 * - keep=true 的条数 ≤ maxKeep，超出的 keep 决策丢弃；
 * - 任一校验不通过 → 整条决策丢弃并计入 droppedDecisionCount。
 * 输出 decision 只含契约字段（不含 label/claim/quote 等候选原文）。
 */
function normalizeDecisions(
  rawDecisions: unknown[],
  ctx: DecisionNormalizeContext,
): { decisions: EmergentFeedGateDecision[]; droppedDecisionCount: number } {
  const decisions: EmergentFeedGateDecision[] = [];
  const seenCandidateIds = new Set<string>();
  let keptCount = 0;
  let droppedDecisionCount = 0;
  for (const raw of rawDecisions) {
    if (!isRecord(raw)) { droppedDecisionCount += 1; continue; }
    const rawCandidateId = asTrimmedString(raw.candidateId);
    const candidateId = rawCandidateId ? ctx.candidateIds.get(rawCandidateId) : undefined;
    if (!candidateId) { droppedDecisionCount += 1; continue; }
    if (seenCandidateIds.has(candidateId)) { droppedDecisionCount += 1; continue; }
    if (typeof raw.keep !== 'boolean') { droppedDecisionCount += 1; continue; }
    const relevance = pickEnum(raw.relevance, EMERGENT_FEED_GATE_RELEVANCES);
    const novelty = pickEnum(raw.novelty, EMERGENT_FEED_GATE_NOVELTIES);
    if (!relevance || !novelty) { droppedDecisionCount += 1; continue; }

    const duplicateRef = normalizeOptionalRef(raw.duplicateOf);
    if (!duplicateRef.ok) { droppedDecisionCount += 1; continue; }
    let duplicateOf: string | null = null;
    if (duplicateRef.ref) {
      const target = ctx.candidateIds.get(duplicateRef.ref);
      if (!target || target === candidateId) { droppedDecisionCount += 1; continue; }
      duplicateOf = target;
    }

    const anchorRef = normalizeOptionalRef(raw.anchorNodeId);
    if (!anchorRef.ok) { droppedDecisionCount += 1; continue; }
    let anchorNodeId: string | null = null;
    if (anchorRef.ref) {
      const anchor = ctx.anchorIds.get(anchorRef.ref);
      if (!anchor) { droppedDecisionCount += 1; continue; }
      anchorNodeId = anchor;
    }

    if (raw.keep === true && keptCount >= ctx.maxKeep) { droppedDecisionCount += 1; continue; }
    if (raw.keep === true) keptCount += 1;
    seenCandidateIds.add(candidateId);
    decisions.push({
      candidateId,
      keep: raw.keep,
      relevance,
      novelty,
      duplicateOf,
      anchorNodeId,
      rationale: asNullableString(raw.rationale),
      confidence: normalizeConfidence(raw.confidence),
    });
  }
  return { decisions, droppedDecisionCount };
}

const FAILED_BASE = { ok: false as const, decisions: [] as EmergentFeedGateDecision[], droppedDecisionCount: 0 };

/** deadline 归一：空/非法 → 默认 25000ms；数字 <=0 → 0（关闭期限）；否则向下取整。env 同样口径。 */
function normalizeDeadlineMs(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS;
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) return DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS;
    return parsed <= 0 ? 0 : Math.floor(parsed);
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS;
    return raw <= 0 ? 0 : Math.floor(raw);
  }
  return DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS;
}

/** env `KC_EMERGENT_FEED_GATE_DEADLINE_MS` 的解析入口（默认 25000；<=0 关闭；空/非法回默认）。 */
export function resolveEmergentFeedGateDeadlineMs(raw: unknown = process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS): number {
  return normalizeDeadlineMs(raw);
}

/** 给模型调用套 deadline：超时返回 timedOut 标记；已结束的调用清掉 timer（不遗留 open handle）。 */
async function awaitWithDeadline<T>(
  promise: Promise<T>,
  deadlineMs: number,
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  if (deadlineMs <= 0) return { timedOut: false, value: await promise };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), deadlineMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 运行 feed 级语义 gate。
 * - options.skip=true 或 NODE_ENV=test 且未注入 evaluator：不调真实 LLM，返回 ok:false + skipped:true；
 * - 候选池为空：无需语义判断，直接 ok:true + decisions:[]（不调模型）；
 * - 否则经 callPrompt（或注入的 evaluator）获取 decisions；解析坏/失败返回 ok:false，由调用方回退现有字段运输。
 * - 超过 deadline（options.deadlineMs / env，默认 25s）→ ok:false + timedOut:true + error=EMERGENT_FEED_GATE_TIMEOUT；
 *   迟到的模型结果不再改变本次返回值（调用方 fail-open 回退字段运输）。
 */
export async function evaluateEmergentFeedGate(
  input: EmergentFeedGateInput,
  options: EmergentFeedGateOptions = {},
): Promise<EmergentFeedGateResult> {
  try {
    if (options.skip) {
      return { ...FAILED_BASE, error: 'EMERGENT_FEED_GATE_SKIPPED', skipped: true };
    }
    const deadlineMs = options.deadlineMs !== undefined
      ? normalizeDeadlineMs(options.deadlineMs)
      : resolveEmergentFeedGateDeadlineMs();
    const safeInput = (isRecord(input) ? input : {}) as unknown as EmergentFeedGateInput;
    const maxKeep = normalizeMaxKeep(safeInput.maxKeep);
    const { ids: candidateIds, payloadCandidates } = buildCandidateLookup(safeInput.candidates);
    const { ids: anchorIds, payloadAnchorNodes } = buildAnchorLookup(safeInput.anchorNodes);
    if (payloadCandidates.length === 0) {
      return { ok: true, decisions: [], droppedDecisionCount: 0 };
    }
    const target = buildTargetPayload(safeInput.target);
    const payload: EmergentFeedGatePayload = {
      target,
      candidates: payloadCandidates,
      anchorNodes: payloadAnchorNodes,
      maxKeep,
    };
    const context = buildGateCallContext(safeInput, payloadCandidates, payload);
    const evaluator = options.evaluator;
    if (!evaluator && process.env.NODE_ENV === 'test') {
      return { ...FAILED_BASE, error: 'EMERGENT_FEED_GATE_DISABLED_IN_TEST', skipped: true };
    }
    if (!evaluator && !FEED_GATE_PROMPT) {
      return { ...FAILED_BASE, error: 'EMERGENT_FEED_GATE_PROMPT_MISSING' };
    }

    const pending: Promise<EmergentFeedGateCallResult> = evaluator
      ? evaluator(safeInput, payload)
      : callPrompt<EmergentFeedGatePayload, EmergentFeedGateModelOutput>({
        agentId: `skill:${EMERGENT_FEED_GATE_SKILL_ID}`,
        defaultSystemPrompt: FEED_GATE_PROMPT,
        requireActivePrompt: false,
        caller: { skillId: EMERGENT_FEED_GATE_SKILL_ID },
        buildUserPayload: (domainPayload) => domainPayload,
        validateParsedOutput: (parsed) => validateFeedGateParsedOutput(parsed),
        // 非对象决策项是「非法决策」而非整轮解析坏：契约收敛为 {}，让 gate 逐条丢弃并计入 droppedDecisionCount。
        coerceParsedForContract: (parsed) => {
          if (!isRecord(parsed) || !Array.isArray(parsed.decisions)) return parsed;
          return { ...parsed, decisions: parsed.decisions.map((item) => (isRecord(item) ? item : {})) };
        },
        normalizeOutput: (parsed) => normalizeFeedGateOutput(parsed),
        retryStrategy: {
          maxAttempts: 2,
          onValidationFail: ({ failureReason }) =>
            `只输出一个 JSON 对象，第一个字符必须是 {，不要任何解释文字、不要 markdown 代码块围栏；`
            + `顶层必须包含 decisions 数组（可为空 []）。上次失败原因：${failureReason}`,
        },
      }, payload, context);
    const awaited = await awaitWithDeadline(pending, deadlineMs);
    if (!('value' in awaited)) {
      return { ...FAILED_BASE, error: EMERGENT_FEED_GATE_TIMEOUT_ERROR, timedOut: true, deadlineMs };
    }
    const result: EmergentFeedGateCallResult = awaited.value;
    const meta = readCallMeta(result);
    if (!result || result.success !== true) {
      const rawError = result && result.error;
      const message = (isRecord(rawError) ? asTrimmedString(rawError.message) || asTrimmedString(rawError.code) : '')
        || 'emergent-kc-feed-gate failed';
      return { ...FAILED_BASE, error: message };
    }
    const rawDecisions = readRawDecisions(result.output);
    if (rawDecisions === null) {
      return { ...FAILED_BASE, error: 'EMERGENT_FEED_GATE_OUTPUT_INVALID' };
    }
    const { decisions, droppedDecisionCount } = normalizeDecisions(rawDecisions, { candidateIds, anchorIds, maxKeep });
    return {
      ok: true,
      decisions,
      droppedDecisionCount,
      ...(meta.model ? { model: meta.model } : {}),
      ...(meta.promptCallId ? { promptCallId: meta.promptCallId } : {}),
    };
  } catch (error) {
    return { ...FAILED_BASE, error: error instanceof Error ? error.message : String(error) };
  }
}
