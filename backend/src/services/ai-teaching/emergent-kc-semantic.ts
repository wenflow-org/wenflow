/**
 * 课堂涌现知识点候选 —— 语义抽取与分诊服务（2026-12-20）。
 *
 * 用户明确要求：涌现候选的抽取/语义去重不能是正则/关键词/标准化代码能替代的——
 * 这里走 handler-only 直调 prompt `emergent-kc-extract`（模型语义判断：契约外、非复述、关系/新颖度/关联 KC），
 * 代码只做**服务端完整性/出处核验**与运输组装，不替模型下语义结论：
 * - quote 必须能在 messages 的某条 content 里逐字定位（允许 trim/标点/空白差异的严格包含）；
 *   evidenceMessageId 对不上时按原文搜索其他消息并回填；都找不到则丢弃（或 parkingLot 原话例外）；
 * - quoteSource 由证据消息 role 派生（user→learner_message / assistant→teacher_message）；
 * - kind/source/actor/relation/novelty/relevance 必须为模型给出的合法枚举原文，缺失/非法整条丢弃（代码不派生、不默认）；
 *   confidence clamp 0-1；
 * - anchorKc 只能取 coreKcs/taskKcs 的 name 原文或 null；字段按上限截断（label≤80 / claim≤200 / quote≤280 / rationale≤240）；
 * - 归一 label 去重 → confidence 降序 → 截断 maxCandidates（默认 5）。
 *
 * 本文件不读写 DB；调用失败/输出畸形一律返回 { ok:false, candidates:[], error }，不向调用方抛错。
 */
import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import type { PromptValidationResult } from '../../composers/types';
import { normalizeAnchorMatchKey, normalizeCandidateLabel } from '../../utils/emergent-kc-candidate-feed';
import { fenceUntrustedValue } from './input-fence';

export interface EmergentCandidateBaselineSignals {
  coreKcNames?: string[];
  stillLearning?: string[];
  parkingLotTopics?: string[];
  fragileConcepts?: string[];
  strugglingConcepts?: string[];
}

export interface SemanticExtractInput {
  session: {
    id: string;
    userId: string;
    learningPathId?: string | null;
    taskId?: string | null;
    mode?: string | null;
  };
  coreKcs?: Array<{ kcId?: string | null; name?: string | null; description?: string | null }> | null;
  taskKcs?: Array<{ kcId?: string | null; name?: string | null }> | null;
  knowledgeState?: Array<{ name?: string | null; status?: string | null; progress?: number | null }> | null;
  wrapup?: unknown;
  parkingLot?: Array<{ topic?: string | null; studentWords?: string | null }> | null;
  messages: Array<{ id: number; role: string; content: string }>;
  baselineSignals?: EmergentCandidateBaselineSignals | null;
  maxCandidates?: number;
}

export interface SemanticEmergentCandidate {
  label: string;
  claim: string;
  kind: 'new_knowledge_point' | 'open_question';
  source:
    | 'learner_summary'
    | 'learner_understanding'
    | 'teacher_supplement'
    | 'knowledge_state_new'
    | 'wrapup_knowledge_item'
    | 'parking_lot';
  actor: 'learner' | 'teacher' | 'mixed' | 'system';
  evidenceMessageId: number | null;
  quote: string;
  quoteSource: 'learner_message' | 'teacher_message' | 'parking_lot' | 'none';
  relation: 'new_claim' | 'extension' | 'boundary' | 'restatement' | 'open_question' | 'misconception';
  novelty: 'novel' | 'partial' | 'already_covered';
  relevance: 'next_stage' | 'next_lesson' | 'low';
  anchorKc: string | null;
  confidence: number | null;
  rationale: string | null;
}

export interface SemanticExtractResult {
  ok: boolean;
  candidates: SemanticEmergentCandidate[];
  model?: string | null;
  error?: string;
  /** 模型原始返回的 candidates 条数（用于区分「显式空判决」与「有候选但全部校验失败」）。 */
  rawCandidateCount?: number;
  /** 原始候选被结构/出处/枚举校验丢弃的条数。 */
  droppedCandidateCount?: number;
  /** 结构校验丢弃原因计数（invalid_shape/missing_label/missing_claim/missing_quote/quote_not_found/invalid_enum/duplicate_label/max_candidates；anchor_rejected 为不丢弃的降级计数）。 */
  dropReasons?: EmergentKcDropReasons;
  /** prompt 调用可观测性（由 callPrompt 的 debug 透传；测试 mock 可缺省）。 */
  promptCallId?: string;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  durationMs?: number | null;
}

export type EmergentKcDropReason =
  | 'invalid_shape'
  | 'missing_label'
  | 'missing_claim'
  | 'missing_quote'
  | 'quote_not_found'
  | 'invalid_enum'
  | 'duplicate_label'
  | 'max_candidates'
  | 'anchor_rejected';
export type EmergentKcDropReasons = Partial<Record<EmergentKcDropReason, number>>;

export const EMERGENT_KC_EXTRACT_SKILL_ID = 'emergent-kc-extract';

// File-as-Truth：system prompt 直接来自 core.yaml 内存编译产物（与 handler-only 直调型 final-alignment-reviewer 同款）。
// loadPromptFile 命中正常文本 identity；命中注入信号才做非破坏性围栏（在 buildUserPayload 里对 payload 副本做）。
const EMERGENT_KC_EXTRACT_PROMPT = loadPromptFile(`skill:${EMERGENT_KC_EXTRACT_SKILL_ID}`)?.systemPrompt || '';
export const DEFAULT_EMERGENT_MAX_CANDIDATES = 5;
export const MAX_EMERGENT_LABEL_CHARS = 80;
export const MAX_EMERGENT_CLAIM_CHARS = 200;
export const MAX_EMERGENT_QUOTE_CHARS = 280;
export const MAX_EMERGENT_RATIONALE_CHARS = 240;
export const MAX_EMERGENT_ANCHOR_KC_CHARS = 120;

export const EMERGENT_CANDIDATE_KINDS = ['new_knowledge_point', 'open_question'] as const;
export const EMERGENT_CANDIDATE_SOURCES = [
  'learner_summary',
  'learner_understanding',
  'teacher_supplement',
  'knowledge_state_new',
  'wrapup_knowledge_item',
  'parking_lot',
] as const;
export const EMERGENT_CANDIDATE_ACTORS = ['learner', 'teacher', 'mixed', 'system'] as const;
export const EMERGENT_CANDIDATE_RELATIONS = [
  'new_claim',
  'extension',
  'boundary',
  'restatement',
  'open_question',
  'misconception',
] as const;
export const EMERGENT_CANDIDATE_NOVELTIES = ['novel', 'partial', 'already_covered'] as const;
export const EMERGENT_CANDIDATE_RELEVANCES = ['next_stage', 'next_lesson', 'low'] as const;

type JsonRecord = Record<string, unknown>;
type EmergentKcExtractCallOutput = { candidates: JsonRecord[] };
type CandidateQuoteSource = SemanticEmergentCandidate['quoteSource'];

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** callPrompt 的硬校验钩子：只有显式 candidates 数组才算模型给出了判决；缺失/null/非数组走重试/失败，不再由代码补 []。 */
function validateExtractParsedOutput(parsed: unknown): PromptValidationResult {
  if (!isRecord(parsed)) return { valid: false, failureReason: 'EMERGENT_KC_EXTRACT_OUTPUT_NOT_OBJECT' };
  if (!Array.isArray(parsed.candidates)) {
    return { valid: false, failureReason: 'EMERGENT_KC_EXTRACT_CANDIDATES_ARRAY_REQUIRED' };
  }
  return { valid: true };
}

/** 契约校验前不改写模型输出：缺 candidates/null/非数组必须被 validate 拦下重试，不能替模型宣布「无候选」。 */
function coerceExtractContractOutput(parsed: unknown): unknown {
  return parsed;
}

function normalizeExtractOutput(parsed: unknown): EmergentKcExtractCallOutput {
  const record = isRecord(parsed) ? parsed : {};
  const rawCandidates = Array.isArray(record.candidates) ? record.candidates : [];
  return {
    candidates: rawCandidates
      .filter((item): item is JsonRecord => isRecord(item))
      .map((item) => ({ ...item })),
  };
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 按 Unicode 码点截断，避免把代理对劈成半个字符；长度上限以「可见字符数」口径计。
 * A12：导出为全链路口径（semantic 校验 + candidates payload 复用），不再混用 UTF-16 `.slice`。
 */
export function truncateEmergentTextChars(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length > maxChars ? chars.slice(0, maxChars).join('') : text;
}

/**
 * 严格读取模型给出的语义枚举值：只接受枚举原文（仅 trim 容忍，不做大小写折叠、同义改写或默认兜底）。
 * 缺失/非法返回 null → 调用方丢弃整条候选。语义字段由模型负责，代码不做语义决断。
 */
function pickModelEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  const text = asTrimmedString(value);
  if (!text || !(allowed as readonly string[]).includes(text)) return null;
  return text as T;
}

/** 归一 label：唯一口径 = utils 的 normalizeCandidateLabel（trim + NFKC + 小写 + 去空白）；只用于身份/去重键。 */
function normalizeLabelKey(label: string): string {
  return normalizeCandidateLabel(label);
}

/**
 * quote 定位的归一口径：只容忍 trim / 大小写 / 标点 / 空白差异，仍然要求**连续包含**。
 * 不做编辑距离或分词模糊匹配——被改词、换序、加省略号的转述一律不算逐字原话。
 */
function normalizeQuoteForMatch(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeConfidence(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = typeof value === 'number' ? value : Number((value as string).trim());
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.min(1, parsed));
}

function resolveMaxCandidates(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_EMERGENT_MAX_CANDIDATES;
  if (typeof value !== 'number' && typeof value !== 'string') return DEFAULT_EMERGENT_MAX_CANDIDATES;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_EMERGENT_MAX_CANDIDATES;
  return Math.max(0, Math.floor(parsed));
}

interface NormalizedMessage {
  id: number;
  role: string;
  content: string;
}

function extractMessages(input: SemanticExtractInput): NormalizedMessage[] {
  if (!Array.isArray(input.messages)) return [];
  const messages: NormalizedMessage[] = [];
  for (const raw of input.messages) {
    if (!isRecord(raw)) continue;
    const id = toFiniteNumber(raw.id);
    const content = typeof raw.content === 'string' ? raw.content : '';
    if (id === null || !content) continue;
    messages.push({ id, role: asTrimmedString(raw.role).toLowerCase(), content });
  }
  return messages;
}

function extractParkingTexts(input: SemanticExtractInput): string[] {
  if (!Array.isArray(input.parkingLot)) return [];
  const texts: string[] = [];
  for (const raw of input.parkingLot) {
    if (!isRecord(raw)) continue;
    for (const key of ['studentWords', 'topic'] as const) {
      const text = asTrimmedString(raw[key]);
      if (text) texts.push(text);
    }
  }
  return texts;
}

/**
 * anchorKc 白名单（2026-12-22 R19）：coreKcs / taskKcs 的 name 原文（主口径）+ 本节 knowledgeState 里
 * 已存在的知识点名（模型把锚点落到「现有知识点」而非契约 KC 时，同名应能匹配而不是被判越界）；
 * 同时接受 coreKcs/taskKcs 的 kcId（概念键）指向其 name。
 *
 * 归一用 normalizeAnchorMatchKey（NFKC/空白/引号/书名号/序号）而非 label 身份键；返回值永远是原文，
 * 不改写展示。同一归一键撞到两个不同原名时不猜（置 null 占位 → 候选 anchorKc=null，保留歧义保护）。
 */
function buildAnchorIndex(input: SemanticExtractInput): Map<string, string | null> {
  const index = new Map<string, string | null>();
  const add = (rawKey: unknown, canonicalName: string) => {
    const key = normalizeAnchorMatchKey(rawKey);
    if (!key || !canonicalName) return;
    if (!index.has(key)) { index.set(key, canonicalName); return; }
    if (index.get(key) !== canonicalName) index.set(key, null);
  };
  const addItem = (item: unknown) => {
    if (!isRecord(item)) return;
    const name = asTrimmedString(item.name);
    if (!name) return;
    add(name, name);
    // 概念键（kcId）也可作为锚点输入：解析回同一个 name 原文。
    const kcId = asTrimmedString(item.kcId);
    if (kcId) add(kcId, name);
  };
  for (const item of Array.isArray(input.coreKcs) ? input.coreKcs : []) addItem(item);
  for (const item of Array.isArray(input.taskKcs) ? input.taskKcs : []) addItem(item);
  for (const item of Array.isArray(input.knowledgeState) ? input.knowledgeState : []) addItem(item);
  return index;
}

interface QuoteMatch {
  evidenceMessageId: number | null;
  quoteSource: CandidateQuoteSource;
  role: 'user' | 'assistant' | null;
}

/**
 * 核验 quote 的出处：
 * 1) 优先 evidenceMessageId 指向的消息（quote 需逐字包含于 content）；
 * 2) 对不上则按原文在其他消息里找（若模型给了 quoteSource 提示，先找对应角色）；
 * 3) 仍找不到时，仅允许 parkingLot 的 studentWords / topic 原话（quoteSource=parking_lot，id=null）；
 * 4) 都没有 → 丢弃（防幻觉）。
 */
function resolveQuoteMatch(
  rawQuote: string,
  rawEvidenceMessageId: unknown,
  rawQuoteSource: unknown,
  messages: NormalizedMessage[],
  parkingTexts: string[],
): QuoteMatch | null {
  const normalizedQuote = normalizeQuoteForMatch(rawQuote);
  if (!normalizedQuote) return null;
  const containsQuote = (text: string): boolean => normalizeQuoteForMatch(text).includes(normalizedQuote);
  const declaredId = toFiniteNumber(rawEvidenceMessageId);
  let hit: NormalizedMessage | undefined;
  if (declaredId !== null) {
    hit = messages.find((message) => message.id === declaredId && containsQuote(message.content));
  }
  if (!hit) {
    const hint = asTrimmedString(rawQuoteSource);
    const hintedRole = hint === 'teacher_message' ? 'assistant' : hint === 'learner_message' ? 'user' : null;
    const ordered = hintedRole
      ? [...messages.filter((message) => message.role === hintedRole), ...messages.filter((message) => message.role !== hintedRole)]
      : messages;
    hit = ordered.find((message) => containsQuote(message.content));
  }
  if (hit && (hit.role === 'user' || hit.role === 'assistant')) {
    return {
      evidenceMessageId: hit.id,
      quoteSource: hit.role === 'user' ? 'learner_message' : 'teacher_message',
      role: hit.role,
    };
  }
  if (parkingTexts.some((text) => containsQuote(text))) {
    return { evidenceMessageId: null, quoteSource: 'parking_lot', role: null };
  }
  return null;
}

interface NormalizeContext {
  messages: NormalizedMessage[];
  parkingTexts: string[];
  anchorIndex: Map<string, string | null>;
  dropReasons: EmergentKcDropReasons;
}

function rejectCandidate(ctx: NormalizeContext, reason: EmergentKcDropReason): null {
  ctx.dropReasons[reason] = (ctx.dropReasons[reason] ?? 0) + 1;
  return null;
}

function normalizeCandidate(raw: unknown, ctx: NormalizeContext): SemanticEmergentCandidate | null {
  if (!isRecord(raw)) return rejectCandidate(ctx, 'invalid_shape');
  const label = truncateEmergentTextChars(asTrimmedString(raw.label), MAX_EMERGENT_LABEL_CHARS);
  if (!label) return rejectCandidate(ctx, 'missing_label');
  const rawQuote = asTrimmedString(raw.quote);
  if (!rawQuote) return rejectCandidate(ctx, 'missing_quote');
  const match = resolveQuoteMatch(rawQuote, raw.evidenceMessageId, raw.quoteSource, ctx.messages, ctx.parkingTexts);
  if (!match) return rejectCandidate(ctx, 'quote_not_found');

  // 先按完整 quote 核验、再截断到上限（截断后的前缀仍是原文的连续子串）。
  const quote = truncateEmergentTextChars(rawQuote, MAX_EMERGENT_QUOTE_CHARS);
  // claim 是模型必须给出的完整断言；缺失时不能由代码用 label 顶替（不做语义默认）。
  const rawClaim = asTrimmedString(raw.claim);
  if (!rawClaim) return rejectCandidate(ctx, 'missing_claim');
  const claim = truncateEmergentTextChars(rawClaim, MAX_EMERGENT_CLAIM_CHARS);

  // 语义字段必须由模型给出合法枚举原文；任一缺失/非法 → 丢弃整条候选。
  // 代码不再从 role/relation/kind 派生，也不再用 partial/low 等默认值兜底（代码不做语义判断）。
  const kind = pickModelEnum(raw.kind, EMERGENT_CANDIDATE_KINDS);
  const source = pickModelEnum(raw.source, EMERGENT_CANDIDATE_SOURCES);
  const actor = pickModelEnum(raw.actor, EMERGENT_CANDIDATE_ACTORS);
  const relation = pickModelEnum(raw.relation, EMERGENT_CANDIDATE_RELATIONS);
  const novelty = pickModelEnum(raw.novelty, EMERGENT_CANDIDATE_NOVELTIES);
  const relevance = pickModelEnum(raw.relevance, EMERGENT_CANDIDATE_RELEVANCES);
  if (!kind || !source || !actor || !relation || !novelty || !relevance) return rejectCandidate(ctx, 'invalid_enum');

  const rawAnchor = asTrimmedString(raw.anchorKc);
  const anchorKc = rawAnchor ? (ctx.anchorIndex.get(normalizeAnchorMatchKey(rawAnchor)) ?? null) : null;
  if (rawAnchor && !anchorKc) ctx.dropReasons.anchor_rejected = (ctx.dropReasons.anchor_rejected ?? 0) + 1;
  const confidence = normalizeConfidence(raw.confidence);
  const rawRationale = asTrimmedString(raw.rationale);
  const rationale = rawRationale ? truncateEmergentTextChars(rawRationale, MAX_EMERGENT_RATIONALE_CHARS) : null;

  return {
    label,
    claim,
    kind,
    source,
    actor,
    evidenceMessageId: match.evidenceMessageId,
    quote,
    quoteSource: match.quoteSource,
    relation,
    novelty,
    relevance,
    anchorKc,
    confidence,
    rationale,
  };
}

/** 按 confidence 降序（null 排最后；同分保持模型原序）→ 归一 label 去重（保留最高分那条）→ 截断上限。 */
function finalizeCandidates(
  rawCandidates: unknown[],
  input: SemanticExtractInput,
  limit: number,
): { candidates: SemanticEmergentCandidate[]; dropReasons: EmergentKcDropReasons } {
  if (limit <= 0 || rawCandidates.length === 0) return { candidates: [], dropReasons: {} };
  const ctx: NormalizeContext = {
    messages: extractMessages(input),
    parkingTexts: extractParkingTexts(input),
    anchorIndex: buildAnchorIndex(input),
    dropReasons: {},
  };
  const normalized = rawCandidates
    .map((raw) => normalizeCandidate(raw, ctx))
    .filter((candidate): candidate is SemanticEmergentCandidate => candidate !== null);
  const sorted = normalized
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => {
      const confidenceA = a.candidate.confidence === null ? -1 : a.candidate.confidence;
      const confidenceB = b.candidate.confidence === null ? -1 : b.candidate.confidence;
      if (confidenceB !== confidenceA) return confidenceB - confidenceA;
      return a.index - b.index;
    })
    .map((entry) => entry.candidate);
  const seen = new Set<string>();
  const deduped: SemanticEmergentCandidate[] = [];
  for (const candidate of sorted) {
    const key = normalizeLabelKey(candidate.label);
    if (!key) continue;
    if (seen.has(key)) {
      ctx.dropReasons.duplicate_label = (ctx.dropReasons.duplicate_label ?? 0) + 1;
      continue;
    }
    seen.add(key);
    deduped.push(candidate);
  }
  const capped = deduped.slice(0, limit);
  if (deduped.length > capped.length) {
    ctx.dropReasons.max_candidates = (ctx.dropReasons.max_candidates ?? 0) + (deduped.length - capped.length);
  }
  return { candidates: capped, dropReasons: ctx.dropReasons };
}

function buildExtractPayload(input: SemanticExtractInput, limit: number): Record<string, unknown> {
  return {
    session: input.session ?? null,
    coreKcs: Array.isArray(input.coreKcs) ? input.coreKcs : [],
    taskKcs: Array.isArray(input.taskKcs) ? input.taskKcs : [],
    knowledgeState: Array.isArray(input.knowledgeState) ? input.knowledgeState : [],
    wrapup: input.wrapup ?? null,
    parkingLot: Array.isArray(input.parkingLot) ? input.parkingLot : [],
    messages: Array.isArray(input.messages)
      ? input.messages.map((message) => ({ id: message.id, role: message.role, content: message.content }))
      : [],
    baselineSignals: isRecord(input.baselineSignals) ? input.baselineSignals : {},
    maxCandidates: limit,
  };
}

/** 成功输出解包：只接受显式 candidates 数组；null/undefined/缺字段/非数组 → null（按解析异常处理）。 */
function readRawCandidates(output: unknown): unknown[] | null {
  if (!isRecord(output) || !Array.isArray(output.candidates)) return null;
  return output.candidates;
}

/**
 * 软校验（A12 strict schema + A4 retry）：用与 normalizeCandidate 完全相同的结构/枚举/quote 核验预检输出；
 * 只要至少有 1 条候选能通过就放行（部分坏的由 normalize 逐条丢弃并计 dropReasons）；
 * 全部原始候选都会未通过（all_dropped）时返回 invalid → callPrompt 的 soft 校验会带原因反馈重试一次，
 * 最后一次仍失败则按当前输出继续（normalize 得 [] → capture 记 all_dropped → fail-open 保留旧集）。
 * 显式 candidates: [] 是合法空判决，永远不触发重试。纯完整性/出处校验，不新增语义判断。
 */
export function softValidateExtractParsedOutput(parsed: unknown, input: unknown): PromptValidationResult {
  const rawCandidates = readRawCandidates(parsed);
  if (rawCandidates === null || rawCandidates.length === 0) return { valid: true };
  const safeInput = (isRecord(input) ? input : {}) as unknown as SemanticExtractInput;
  const limit = resolveMaxCandidates(safeInput.maxCandidates);
  if (limit <= 0) return { valid: true };
  const { candidates, dropReasons } = finalizeCandidates(rawCandidates, safeInput, limit);
  if (candidates.length > 0) return { valid: true };
  const detail = Object.entries(dropReasons)
    .filter(([reason, count]) => reason !== 'anchor_rejected' && (count ?? 0) > 0)
    .map(([reason, count]) => `${reason}×${count}`)
    .join(', ') || 'unknown';
  return {
    valid: false,
    failureReason: `EMERGENT_KC_EXTRACT_ALL_DROPPED: ${rawCandidates.length} 条候选全部未通过结构/枚举/quote 校验（${detail}）；`
      + '请只使用 fields 的枚举原文，quote 必须逐字连续摘自 messages 某条 content（或 parkingLot 原话），字段缺失/非法就省略该条；确实没有合格候选就输出 {"candidates":[]}。',
  };
}

function readModel(result: unknown): string | null {
  if (!isRecord(result)) return null;
  const debug = result.debug;
  const debugModel = isRecord(debug) ? asTrimmedString(debug.model) : '';
  if (debugModel) return debugModel;
  // 兼容调用方/测试在结果顶层直接给 model 的形态（协议标准位置是 debug.model）。
  return asTrimmedString(result.model) || null;
}

function readCallMeta(result: unknown): Pick<SemanticExtractResult, 'promptCallId' | 'promptTokens' | 'completionTokens' | 'totalTokens' | 'durationMs'> {
  if (!isRecord(result) || !isRecord(result.debug)) return {};
  const debug = result.debug;
  const usage = isRecord(debug.tokenUsage) ? debug.tokenUsage : null;
  const promptTokens = usage && typeof usage.prompt === 'number' && Number.isFinite(usage.prompt) ? usage.prompt : null;
  const completionTokens = usage && typeof usage.completion === 'number' && Number.isFinite(usage.completion) ? usage.completion : null;
  const totalTokens = usage && typeof usage.total === 'number' && Number.isFinite(usage.total) ? usage.total : null;
  const durationMs = typeof debug.durationMs === 'number' && Number.isFinite(debug.durationMs) ? debug.durationMs : null;
  const promptCallId = asTrimmedString(debug.promptCallId) || undefined;
  return {
    ...(promptCallId ? { promptCallId } : {}),
    ...(promptTokens !== null ? { promptTokens } : {}),
    ...(completionTokens !== null ? { completionTokens } : {}),
    ...(totalTokens !== null ? { totalTokens } : {}),
    ...(durationMs !== null ? { durationMs } : {}),
  };
}

/**
 * 用 handler-only 直调模式调用 emergent-kc-extract（callPrompt；不进 v4-aux / skillHandlers 派发表），
 * 并在服务层逐条核验（防幻觉）后返回。任何调用/解析异常均返回 { ok:false, candidates:[], error }，不向调用方抛错。
 */
export async function extractEmergentKcCandidatesSemantically(
  input: SemanticExtractInput,
): Promise<SemanticExtractResult> {
  try {
    const limit = resolveMaxCandidates(input?.maxCandidates);
    const payload = buildExtractPayload(input, limit);
    if (!EMERGENT_KC_EXTRACT_PROMPT) {
      return { ok: false, candidates: [], error: 'EMERGENT_KC_EXTRACT_PROMPT_MISSING' };
    }
    const result = await callPrompt<Record<string, unknown>, EmergentKcExtractCallOutput>({
      agentId: `skill:${EMERGENT_KC_EXTRACT_SKILL_ID}`,
      defaultSystemPrompt: EMERGENT_KC_EXTRACT_PROMPT,
      requireActivePrompt: false,
      caller: { skillId: EMERGENT_KC_EXTRACT_SKILL_ID },
      // 与 runAux 同款非破坏性围栏：命中注入信号才转义并包 UNTRUSTED 边界；normalize 仍用原始 input。
      buildUserPayload: (domainPayload) => fenceUntrustedValue(domainPayload),
      validateParsedOutput: (parsed) => validateExtractParsedOutput(parsed),
      // A12/A4：全部候选都被完整性/出处校验丢弃时，带原因反馈重试一次（最后一次仍失败按原输出继续 → all_dropped fail-open）。
      softValidateParsedOutput: (parsed, input) => softValidateExtractParsedOutput(parsed, input),
      coerceParsedForContract: (parsed) => coerceExtractContractOutput(parsed),
      normalizeOutput: (parsed) => normalizeExtractOutput(parsed),
      retryStrategy: {
        maxAttempts: 2,
        onValidationFail: ({ failureReason }) =>
          `只输出一个 JSON 对象，第一个字符必须是 {，不要任何解释文字、不要 markdown 代码块围栏；`
          + `顶层必须包含 candidates 数组（可为空 []）。上次失败原因：${failureReason}`,
      },
    }, payload, {
      // prompt_call_logs 归因：callPrompt 的第三参 context 才写 sessionId/pathId/userId；
      // 只放 requestContext 不进 prompt 正文（detached 收束链没有 HTTP ALS，必须显式传）。
      sessionId: input.session?.id,
      userId: input.session?.userId,
      pathId: input.session?.learningPathId ?? undefined,
      taskId: input.session?.taskId ?? undefined,
      requestPath: 'emergent-kc-extract',
    });
    const model = readModel(result);
    const callMeta = readCallMeta(result);
    if (!result || result.success !== true) {
      const rawError = result && result.error;
      const message = (isRecord(rawError) ? asTrimmedString(rawError.message) || asTrimmedString(rawError.code) : '')
        || 'emergent-kc-extract failed';
      return { ok: false, candidates: [], error: message };
    }
    const rawCandidates = readRawCandidates(result.output);
    if (rawCandidates === null) {
      return { ok: false, candidates: [], error: 'EMERGENT_KC_EXTRACT_OUTPUT_INVALID' };
    }
    const { candidates, dropReasons } = finalizeCandidates(rawCandidates, input, limit);
    return {
      ok: true,
      candidates,
      rawCandidateCount: rawCandidates.length,
      droppedCandidateCount: Math.max(0, rawCandidates.length - candidates.length),
      dropReasons,
      ...callMeta,
      ...(model ? { model } : {}),
    };
  } catch (error) {
    return { ok: false, candidates: [], error: error instanceof Error ? error.message : String(error) };
  }
}
