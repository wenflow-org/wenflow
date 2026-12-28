/**
 * transfer:evidence 答案暴露检测（词面 LCS 守卫 + C7 语义 exposure judge + 独立日志读写）。
 */
import { createHash } from 'node:crypto';
import prisma from '../../../config/database';
import { getAPIGateway } from '../../../gateway/api-gateway';
import { logger } from '../../../utils/logger';
import {
  ANSWER_EXPOSURE_THRESHOLDS,
  EXPOSURE_MAX_LOGGED_MESSAGES,
  type AnswerExposureCap,
  type AnswerExposureCitation,
  type AnswerExposureLog,
  type AnswerExposureLogRecord,
  type AnswerExposureMatch,
  type AnswerExposureScope,
  type AnswerExposureScopeLog,
  type CappedTransferEvidence,
  type ExposureDecisionMode,
  type NormalizedTransferEvidence,
  type SemanticExposureDecision,
  type SemanticExposureJudge,
  type SemanticExposureJudgeInput,
  type SemanticExposureJudgeOutput,
  type SemanticExposureOutcome,
  type TransferEvidenceMessage,
} from './types';
import { sha256, str } from './validation';

const SEMANTIC_EXPOSURE_PROMPT = [
  '你是答案暴露裁判（只判断教师是否先给出了答案/关键提示，不判断学习者对错）。',
  '输入是若干学习者消息及每条之前的所有教师消息。对每条 learnerMessages[]，判断此前教师是否：',
  '  told = 已直接说出最终答案/完整结论或示范了完整解法；',
  '  cued = 给出关键提示/半成品/关键中间步骤，学习者只需补全；',
  '  none = 没有给出答案或关键提示（普通提问/澄清/无关内容）。',
  '必须只依据输入消息；每条 cued/told 必须给至少一条 citations，且 citation.messageId 是 priorTeacherMessages 里的 id、',
  'citation.quoteText 是那条教师消息的逐字连续子串（不改写、不加省略号、不跨消息）。cap=none 时 citations=[]。',
  '只输出 JSON：{"decisions":[{"messageId":数字,"cap":"none|cued|told","citations":[{"messageId":数字,"quoteText":"逐字引文"}],"reason":"简短理由"}]}。',
].join('\n');

const EXPOSURE_PUNCT_RE = /[\s\u3000，。；、：:,.!?！？"'“”‘’【】[\]《》<>…—–_]/g;

/** 仅用于 answer-exposure 比对的轻量归一化：NFKC（全角→半角）、小写、去常见标点 / Markdown 装饰，保留数字、字母、CJK 与数学符号。 */
export function normalizeExposureText(text: string): string {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(^|\n)\s{0,3}#{1,6}\s*/g, '$1')
    .replace(/(^|\n)\s{0,3}>\s?/g, '$1')
    .replace(/\*\*|__|`+|~~/g, '')
    .replace(EXPOSURE_PUNCT_RE, '');
}

/**
 * 最长公共子串长度（按 Unicode code point）：后缀自动机 O(|a|+|b|)。
 * 不做长度截断——旧的 DP + slice(0,900/5000) 会让长消息/后置答案完全漏检（红队 2026-12-20）。
 */
export function longestCommonSubstringLength(a: string, b: string): number {
  if (!a || !b) return 0;
  const textA = Array.from(a);
  const textB = Array.from(b);
  if (textA.length === 0 || textB.length === 0) return 0;
  type State = { len: number; link: number; next: Map<string, number> };
  const states: State[] = [{ len: 0, link: -1, next: new Map() }];
  let last = 0;
  for (const ch of textB) {
    const cur = states.length;
    states.push({ len: states[last].len + 1, link: 0, next: new Map() });
    let p = last;
    while (p !== -1 && !states[p].next.has(ch)) {
      states[p].next.set(ch, cur);
      p = states[p].link;
    }
    if (p === -1) {
      states[cur].link = 0;
    } else {
      const q = states[p].next.get(ch)!;
      if (states[p].len + 1 === states[q].len) {
        states[cur].link = q;
      } else {
        const clone = states.length;
        states.push({ len: states[p].len + 1, link: states[q].link, next: new Map(states[q].next) });
        while (p !== -1 && states[p].next.get(ch) === q) {
          states[p].next.set(ch, clone);
          p = states[p].link;
        }
        states[q].link = clone;
        states[cur].link = clone;
      }
    }
    last = cur;
  }
  // 扫描 A，沿后缀链接退到能接 ch 的状态；matched 是当前匹配长度。
  let state = 0;
  let matched = 0;
  let best = 0;
  for (const ch of textA) {
    while (state !== 0 && !states[state].next.has(ch)) {
      state = states[state].link;
      matched = Math.min(matched, states[state].len);
    }
    const nextState = states[state].next.get(ch);
    if (nextState !== undefined) {
      state = nextState;
      matched += 1;
      if (matched > best) best = matched;
    } else {
      state = 0;
      matched = 0;
    }
  }
  return best;
}

function evaluateExposureScope(
  text: string,
  scope: AnswerExposureScope,
  priorAssistant: TransferEvidenceMessage[],
): AnswerExposureScopeLog {
  const norm = normalizeExposureText(text);
  const rawMatches: AnswerExposureMatch[] = [];
  for (const message of priorAssistant) {
    const teacherNorm = normalizeExposureText(message.content);
    const commonChars = longestCommonSubstringLength(norm, teacherNorm);
    if (commonChars > 0) {
      rawMatches.push({
        messageId: message.id,
        commonChars,
        ratio: norm.length > 0 ? Number((commonChars / norm.length).toFixed(3)) : 0,
      });
    }
  }
  rawMatches.sort((a, b) => b.commonChars - a.commonChars || a.messageId - b.messageId);
  const maxCommonChars = rawMatches[0]?.commonChars ?? 0;
  const overlapRatio = norm.length > 0 ? Number((maxCommonChars / norm.length).toFixed(3)) : 0;
  let cap: AnswerExposureCap = 'none';
  if (norm.length >= 8) {
    if (overlapRatio >= ANSWER_EXPOSURE_THRESHOLDS.toldRatio && maxCommonChars >= ANSWER_EXPOSURE_THRESHOLDS.toldMinCommon) {
      cap = 'told';
    } else if (overlapRatio >= ANSWER_EXPOSURE_THRESHOLDS.cuedRatio && maxCommonChars >= ANSWER_EXPOSURE_THRESHOLDS.cuedMinCommon) {
      cap = 'cued';
    }
  }
  return {
    scope,
    cap,
    textNormalizedLength: norm.length,
    maxCommonChars,
    overlapRatio,
    checkedTeacherMessageCount: priorAssistant.length,
    matches: rawMatches.slice(0, 3),
  };
}

const EXPOSURE_CAP_RANK: Record<AnswerExposureCap, number> = { none: 0, cued: 1, told: 2 };

function pickStricterExposureScope(a: AnswerExposureScopeLog, b: AnswerExposureScopeLog): AnswerExposureScopeLog {
  if (EXPOSURE_CAP_RANK[b.cap] !== EXPOSURE_CAP_RANK[a.cap]) {
    return EXPOSURE_CAP_RANK[b.cap] > EXPOSURE_CAP_RANK[a.cap] ? b : a;
  }
  if (b.overlapRatio !== a.overlapRatio) return b.overlapRatio > a.overlapRatio ? b : a;
  if (b.maxCommonChars !== a.maxCommonChars) return b.maxCommonChars > a.maxCommonChars ? b : a;
  return a;
}

/**
 * 代码算 answerExposureLog：只拿「候选 quote 的 messageId 之前」的 assistant 消息做逐字重合比对。
 * 同时算两个 scope 并取更严 cap：
 *   learner-message —— 整条学习者消息（防“先复述老师答案，再答新例子”被 quote 局部截走）；
 *   quote —— judge 选中的原话片段（防长消息/无关铺垫把 ratio 稀释到阈值以下）。
 * 不做截断；归一化含 NFKC + 去常见 Markdown 装饰。阈值保守（min 8/10 字），记录 maxCommon/ratio/matches 供复核。
 * told：≥55% 且最长公共子串 ≥10 字；cued：≥30% 且 ≥8 字。后置教师消息不算暴露。
 */
export function deriveAnswerExposureLog(input: {
  text: string;
  quoteText?: string;
  messageId: number;
  messages: TransferEvidenceMessage[];
}): AnswerExposureLog {
  const userIndex = input.messages.findIndex((m) => m.id === input.messageId);
  const priorAssistant = (userIndex > 0 ? input.messages.slice(0, userIndex) : [])
    .filter((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim().length > 0);
  const messageScope = evaluateExposureScope(input.text, 'learner-message', priorAssistant);
  const quoteText = typeof input.quoteText === 'string' ? input.quoteText : '';
  if (!quoteText.trim()) {
    return {
      version: 'answer-exposure-v1',
      cap: messageScope.cap,
      scope: 'learner-message',
      textNormalizedLength: messageScope.textNormalizedLength,
      maxCommonChars: messageScope.maxCommonChars,
      overlapRatio: messageScope.overlapRatio,
      checkedTeacherMessageCount: messageScope.checkedTeacherMessageCount,
      matches: messageScope.matches,
      thresholds: { ...ANSWER_EXPOSURE_THRESHOLDS },
    };
  }
  const quoteScope = evaluateExposureScope(quoteText, 'quote', priorAssistant);
  const chosen = pickStricterExposureScope(messageScope, quoteScope);
  return {
    version: 'answer-exposure-v1',
    cap: chosen.cap,
    scope: 'learner-message+quote',
    textNormalizedLength: messageScope.textNormalizedLength,
    quoteNormalizedLength: quoteScope.textNormalizedLength,
    maxCommonChars: chosen.maxCommonChars,
    overlapRatio: chosen.overlapRatio,
    checkedTeacherMessageCount: messageScope.checkedTeacherMessageCount,
    matches: chosen.matches,
    thresholds: { ...ANSWER_EXPOSURE_THRESHOLDS },
    scopes: [messageScope, quoteScope],
  };
}

/** judge 只能被降：exposure=told/cued 时把最终 independence 压到 cued；重算 independent/gateEligible。 */
export function applyAnswerExposureCap(
  value: NormalizedTransferEvidence,
  log: AnswerExposureLog,
): CappedTransferEvidence {
  const original = value.independence;
  const final: 'spontaneous' | 'open_invite' | 'cued' = log.cap === 'none' ? original : 'cued';
  const independent = final === 'spontaneous' || final === 'open_invite';
  // 负证据（correct=false / wrongConcept）永不算独立 gate 资格；只有 verified 的正向独立证据可 gate。
  const gateEligible = value.truthCardSourceStatus === 'verified' && independent && value.correct === true && !value.wrongConcept;
  // exposure=told（教师已给出答案）不能算 covered；cued/supported 仍 covered 但不能 independent。
  const coveredEligible = value.truthCardSourceStatus === 'verified' && value.correct === true && log.cap !== 'told';
  return {
    ...value,
    independence: final,
    independent,
    gateEligible,
    coveredEligible,
    answerExposureLog: log,
    independenceCap: { cap: log.cap, original, final, applied: original !== final },
  };
}

// ─────────────────────── C7: semantic answer exposure judge + standalone log ───────────────────────
export function exposureModeOf(args: { exposureMode?: ExposureDecisionMode; exposureJudge?: SemanticExposureJudge }): ExposureDecisionMode {
  if (args.exposureMode === 'off' || args.exposureMode === 'shadow' || args.exposureMode === 'on') return args.exposureMode;
  const env = str(process.env.TRANSFER_EVIDENCE_EXPOSURE_MODE);
  if (env === 'off' || env === 'shadow' || env === 'on') return env;
  return args.exposureJudge ? 'on' : 'off';
}

function selectedExposureMessages(messages: TransferEvidenceMessage[]): TransferEvidenceMessage[] {
  return messages.filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim().length > 0).slice(-EXPOSURE_MAX_LOGGED_MESSAGES);
}

function priorAssistantMessages(messages: TransferEvidenceMessage[], messageId: number): TransferEvidenceMessage[] {
  const idx = messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return [];
  return messages.slice(0, idx).filter((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim().length > 0);
}

/** 语义 exposure 裁判输入：每条学习者消息 + 它之前的教师消息（只看该消息之前，后置答案不算暴露）。 */
export function buildSemanticExposureJudgeInput(sessionId: string, messages: TransferEvidenceMessage[]): SemanticExposureJudgeInput {
  return {
    sessionId,
    learnerMessages: selectedExposureMessages(messages).map((m) => ({
      messageId: m.id,
      content: m.content.slice(0, 1500),
      priorTeacherMessages: priorAssistantMessages(messages, m.id).map((t) => ({ messageId: t.id, content: t.content.slice(0, 1200) })),
    })),
  };
}

function parseSemanticExposureOutput(raw: unknown): { decisions: unknown[] } {
  const text = String(raw ?? '').trim().replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('SEMANTIC_EXPOSURE_OUTPUT_INVALID');
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { decisions?: unknown };
    if (!Array.isArray(parsed.decisions)) throw new Error('SEMANTIC_EXPOSURE_OUTPUT_INVALID');
    return { decisions: parsed.decisions };
  } catch (error) {
    if (error instanceof Error && error.message === 'SEMANTIC_EXPOSURE_OUTPUT_INVALID') throw error;
    throw new Error('SEMANTIC_EXPOSURE_OUTPUT_INVALID');
  }
}

/** 默认语义 exposure 裁判：LLM 决定 none/cued/told 并给出逐字引文（走网关受控直连，temp 0）。 */
export async function runSemanticExposureJudge(input: SemanticExposureJudgeInput): Promise<SemanticExposureJudgeOutput> {
  const model = str(process.env.TRANSFER_EVIDENCE_EXPOSURE_MODEL) || null;
  const response = await getAPIGateway().execute(
    { messages: [{ role: 'system', content: SEMANTIC_EXPOSURE_PROMPT }, { role: 'user', content: JSON.stringify(input) }], temperature: 0, max_tokens: 1800, ...(model ? { model } : {}) },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath: 'ai-teaching/transfer-evidence-exposure-judge' },
  );
  const parsed = parseSemanticExposureOutput(response?.choices?.[0]?.message?.content || '');
  return { decisions: parsed.decisions, model: (response as { model?: string | null } | null)?.model ?? model ?? null };
}

/**
 * 代码只校验语义 exposure 输出的结构：cap 枚举、messageId 属于学习者消息、citation 指向该消息之前
 * 的 assistant 消息且 quoteText 逐字存在；cued/told 必须至少 1 条有效 citation。不通过校验的判决丢弃（不采信）。
 */
export function validateSemanticExposureDecisions(input: { rawDecisions: unknown[]; messages: TransferEvidenceMessage[] }): { decisions: SemanticExposureDecision[]; invalid: number } {
  const learner = selectedExposureMessages(input.messages);
  const learnerIds = new Set(learner.map((m) => m.id));
  const indexById = new Map<number, number>();
  input.messages.forEach((m, index) => { if (!indexById.has(m.id)) indexById.set(m.id, index); });
  const decisions: SemanticExposureDecision[] = [];
  const seen = new Set<number>();
  let invalid = 0;
  for (const raw of Array.isArray(input.rawDecisions) ? input.rawDecisions : []) {
    const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const messageId = typeof record.messageId === 'number' ? record.messageId : Number(record.messageId);
    const cap = record.cap === 'none' || record.cap === 'cued' || record.cap === 'told' ? record.cap : null;
    if (!Number.isInteger(messageId) || !learnerIds.has(messageId) || !cap || seen.has(messageId)) { invalid += 1; continue; }
    const learnerIndex = indexById.get(messageId) ?? -1;
    const citations: AnswerExposureCitation[] = [];
    let citationsValid = true;
    for (const rawCitation of Array.isArray(record.citations) ? record.citations : []) {
      const citation = (rawCitation && typeof rawCitation === 'object' ? rawCitation : {}) as Record<string, unknown>;
      const citationMessageId = typeof citation.messageId === 'number' ? citation.messageId : Number(citation.messageId);
      const quoteText = typeof citation.quoteText === 'string' ? citation.quoteText.trim() : '';
      const citationIndex = indexById.get(citationMessageId);
      if (!Number.isInteger(citationMessageId) || citationIndex === undefined || citationIndex >= learnerIndex || quoteText.length < 2) { citationsValid = false; break; }
      const target = input.messages[citationIndex];
      if (target.role !== 'assistant') { citationsValid = false; break; }
      const start = target.content.indexOf(quoteText);
      if (start < 0) { citationsValid = false; break; }
      citations.push({ messageId: citationMessageId, quoteText, start, end: start + quoteText.length, sha256: sha256(quoteText) });
    }
    if (!citationsValid) { invalid += 1; continue; }
    if (cap !== 'none' && citations.length === 0) { invalid += 1; continue; }
    seen.add(messageId);
    decisions.push({ messageId, cap, citations: cap === 'none' ? [] : citations, reason: str(record.reason) || null });
  }
  return { decisions, invalid };
}

/** 把语义裁判结果组装进 answerExposureLog：on=语义决定（失败 fail-open cap=none，不回退词面）；shadow=仅留痕，词面继续当守卫。 */
export function composeAnswerExposureLog(
  lexical: AnswerExposureLog,
  semantic: SemanticExposureOutcome | null,
  mode: ExposureDecisionMode,
  decision: SemanticExposureDecision | null,
): AnswerExposureLog {
  const lexicalCap = lexical.cap;
  if (mode === 'off' || !semantic) return { ...lexical, decisionSource: 'lexical-guard', lexicalCap };
  const semanticInfo = {
    ok: semantic.ok,
    cap: decision?.cap ?? null,
    citations: decision?.citations ?? [],
    reason: decision?.reason ?? null,
    model: semantic.model,
    ...(semantic.error ? { error: semantic.error } : {}),
  };
  if (mode === 'shadow') return { ...lexical, decisionSource: 'lexical-guard', lexicalCap, semantic: semanticInfo };
  if (semantic.ok && decision) return { ...lexical, cap: decision.cap, decisionSource: 'semantic-llm', lexicalCap, semantic: semanticInfo };
  // semantic 模式失败/缺判决：语义层为空 → fail-open（cap=none），绝不拿词面结论兜底。
  return { ...lexical, cap: 'none', decisionSource: 'unavailable', lexicalCap, semantic: semanticInfo, exposureUnavailable: true };
}

interface ExposureLogDb { upsert?: (args: Record<string, unknown>) => Promise<unknown>; findMany?: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>; }
function exposureLogDb(): ExposureLogDb | null {
  const db = (prisma as unknown as { answer_exposure_log?: ExposureLogDb }).answer_exposure_log;
  return db && typeof db === 'object' ? db : null;
}

/** 独立 answerExposureLog：最近 EXPOSURE_MAX_LOGGED_MESSAGES 条学习者消息各一行（不依赖是否有 transfer:evidence 候选）。写入失败 fail-open 告警并中止本批剩余写入。 */
export async function writeAnswerExposureLogs(args: {
  session: { id: string; userId: string; learningPathId?: string | null; taskId?: string | null };
  messages: TransferEvidenceMessage[];
  mode: ExposureDecisionMode;
  semanticOutcome: SemanticExposureOutcome | null;
  semanticByMessage: Map<number, SemanticExposureDecision>;
  now?: Date;
}): Promise<number> {
  const db = exposureLogDb();
  if (!db || typeof db.upsert !== 'function') return 0;
  let written = 0;
  for (const message of selectedExposureMessages(args.messages)) {
    const lexical = deriveAnswerExposureLog({ text: message.content, messageId: message.id, messages: args.messages });
    const decision = args.semanticByMessage.get(message.id) ?? null;
    const log = composeAnswerExposureLog(lexical, args.semanticOutcome, args.mode, decision);
    const parsedAt = new Date(message.timestamp);
    const occurredAt = Number.isNaN(parsedAt.getTime()) ? (args.now ?? new Date()) : parsedAt;
    const eventId = 'aex:' + args.session.id + ':' + message.id;
    const id = 'aex_' + createHash('sha1').update(eventId, 'utf8').digest('hex').slice(0, 24);
    const payload = {
      schemaVersion: 'answer-exposure-log/v1', version: log.version, messageId: message.id,
      messageSha256: sha256(message.content), messageChars: message.content.length,
      mode: args.mode, decisionSource: log.decisionSource ?? 'lexical-guard', cap: log.cap,
      lexical: { cap: lexical.cap, scope: lexical.scope, textNormalizedLength: lexical.textNormalizedLength, maxCommonChars: lexical.maxCommonChars, overlapRatio: lexical.overlapRatio, checkedTeacherMessageCount: lexical.checkedTeacherMessageCount, matches: lexical.matches },
      semantic: log.semantic ?? null, exposureUnavailable: log.exposureUnavailable === true,
    };
    const data = {
      eventId, userId: args.session.userId, pathId: args.session.learningPathId ?? null, taskId: args.session.taskId ?? null,
      sessionId: args.session.id, messageId: message.id, mode: args.mode, decisionSource: payload.decisionSource,
      cap: log.cap, lexicalCap: lexical.cap, semanticCap: log.semantic?.cap ?? null, semanticOk: log.semantic?.ok ?? null,
      exposureUnavailable: payload.exposureUnavailable, payload: JSON.stringify(payload), occurredAt,
    };
    try {
      await db.upsert({ where: { eventId }, create: { id, ...data }, update: data });
      written += 1;
    } catch (error) {
      logger.warn('[transfer-evidence] answer exposure log upsert failed (fail-open)', {
        sessionId: args.session.id, messageId: message.id, error: error instanceof Error ? error.message : String(error),
      });
      break;
    }
  }
  return written;
}

/** answer_exposure_log 行 → API DTO（只含元数据/hash/诊断；payload 由写入端保证不含学习者原文）。 */
function mapAnswerExposureLogRow(row: Record<string, unknown>): AnswerExposureLogRecord {
  return {
    id: String(row.id ?? ''), eventId: String(row.eventId ?? ''), userId: String(row.userId ?? ''),
    pathId: typeof row.pathId === 'string' ? row.pathId : null, taskId: typeof row.taskId === 'string' ? row.taskId : null,
    sessionId: String(row.sessionId ?? ''), messageId: Number(row.messageId ?? 0),
    mode: String(row.mode ?? ''), decisionSource: String(row.decisionSource ?? ''), cap: String(row.cap ?? ''), lexicalCap: String(row.lexicalCap ?? ''),
    semanticCap: typeof row.semanticCap === 'string' ? row.semanticCap : null, semanticOk: typeof row.semanticOk === 'boolean' ? row.semanticOk : null,
    exposureUnavailable: row.exposureUnavailable === true, occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : String(row.occurredAt ?? ''),
    payload: (() => { try { const parsed = JSON.parse(String(row.payload ?? '')); return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null; } catch { return null; } })(),
  };
}

/** limit 口径：默认 50，夹在 1..200（0/非数字回退默认；与旧 listAnswerExposureLogs 行为一致）。 */
function normalizeAnswerExposureLogLimit(value: unknown): number {
  const n = Math.floor(Number(value ?? 50) || 50);
  return Math.max(1, Math.min(200, n));
}

async function findAnswerExposureLogs(where: Record<string, unknown>, limitRaw: unknown): Promise<AnswerExposureLogRecord[]> {
  const db = exposureLogDb();
  if (!db || typeof db.findMany !== 'function') return [];
  const rows = await db.findMany({ where, orderBy: { occurredAt: 'desc' }, take: normalizeAnswerExposureLogLimit(limitRaw) });
  return rows.map(mapAnswerExposureLogRow);
}

/** 只读日志 API（service 层）：按 user/path/session 读取独立 answer_exposure_log 行（不含学习者原文，只含 hash/diagnostics）。 */
export async function listAnswerExposureLogs(params: { userId: string; pathId?: string | null; sessionId?: string | null; limit?: number }): Promise<AnswerExposureLogRecord[]> {
  const where: Record<string, unknown> = { userId: params.userId };
  if (params.pathId) where.pathId = params.pathId;
  if (params.sessionId) where.sessionId = params.sessionId;
  return findAnswerExposureLogs(where, params.limit);
}

/**
 * 管理端只读日志查询（跨用户）：userId 可选，仅供已挂 adminRouteMiddleware 的管理端路由调用；
 * pathId/sessionId 仅作过滤；同样只返回元数据/hash/诊断，不含学习者原文。
 */
export async function listAnswerExposureLogsForAdmin(params: { userId?: string | null; pathId?: string | null; sessionId?: string | null; limit?: number } = {}): Promise<AnswerExposureLogRecord[]> {
  const where: Record<string, unknown> = {};
  if (params.userId) where.userId = params.userId;
  if (params.pathId) where.pathId = params.pathId;
  if (params.sessionId) where.sessionId = params.sessionId;
  return findAnswerExposureLogs(where, params.limit);
}
