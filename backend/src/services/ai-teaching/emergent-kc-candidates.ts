/**
 * 课堂涌现知识点候选（P0，2026-12-20，只读候选层）——语义主路径。
 *
 * 设计原理（用户 2026-12-20 澄清）：面对无穷课堂 case，『抽取/归并/复述判断/锚点判断』都是语义判断，
 * 只能由模型（emergent-kc-extract）产出；代码不具备语义理解，不做关键词/正则抽取，也不做 bigram 相似去重。
 * 代码只负责：校验/标准化出处与枚举完整性、幂等写入 learner_evidence、组装 feed 字段与 UI 投影、权限与计数。
 * 模型不可用时本次不产生候选（fail-open，不影响收束），不再用规则抽取顶上。
 *
 * 明确边界（本期）：
 * - 不写 lessonContract / kcAnnotation / taskKcLinks，不改本课 coreKcs、met、分母、gate；
 * - 不是 transfer:evidence，不进 BKT / review digest；status 恒 candidate，未经审校不得当已掌握；
 * - 候选的语义字段（relation/novelty/relevance/anchorKc/confidence/rationale）全部来自模型；
 *   代码只做白名单校验与出处（quote/messageId）防幻觉核验，语义缺字段的候选不会入账。
 */
import { createHash, randomUUID } from 'node:crypto';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';

import {
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_RUN_SCHEMA,
  EMERGENT_KC_CANDIDATE_SCHEMA,
  MAX_EMERGENT_KC_CANDIDATES_IN_FEED,
  buildEmergentCandidateFeed,
  normalizeCandidateLabel,
  selectEmergentCandidatesForFeed,
  selectEmergentCandidatesForFeedFromRows,
  isEmergentKcCandidateEvidenceType,
  parseEmergentKcCandidatePayload,
  type EmergentCandidateQuoteSource,
  type EmergentCandidateRelation,
  type EmergentCandidateNovelty,
  type EmergentCandidateRelevance,
  type EmergentKcCandidateFeedItem,
  type EmergentKcCandidateKind,
  type EmergentKcCandidatePayload,
  type EmergentKcCandidateProvenance,
  type EmergentKcCandidateSource,
} from '../../utils/emergent-kc-candidate-feed';
import {
  extractEmergentKcCandidatesSemantically,
  truncateEmergentTextChars,
  MAX_EMERGENT_LABEL_CHARS,
  MAX_EMERGENT_CLAIM_CHARS,
  MAX_EMERGENT_QUOTE_CHARS,
  MAX_EMERGENT_RATIONALE_CHARS,
  MAX_EMERGENT_ANCHOR_KC_CHARS,
  type EmergentCandidateBaselineSignals,
  type SemanticEmergentCandidate,
  type SemanticExtractInput,
  type SemanticExtractResult,
  type EmergentKcDropReasons,
} from './emergent-kc-semantic';

export {
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_RUN_SCHEMA,
  EMERGENT_KC_CANDIDATE_SCHEMA,
  MAX_EMERGENT_KC_CANDIDATES_IN_FEED,
  buildEmergentCandidateFeed,
  selectEmergentCandidatesForFeed,
  selectEmergentCandidatesForFeedFromRows,
  isEmergentKcCandidateEvidenceType,
  parseEmergentKcCandidatePayload,
  type EmergentCandidateQuoteSource,
  type EmergentCandidateRelation,
  type EmergentCandidateNovelty,
  type EmergentCandidateRelevance,
  type EmergentKcCandidateFeedItem,
  type EmergentKcCandidateKind,
  type EmergentKcCandidatePayload,
  type EmergentKcCandidateProvenance,
  type EmergentKcCandidateSource,
};

export const MAX_EMERGENT_KC_CANDIDATES_PER_SESSION = 3;

export interface EmergentCandidateMessage {
  id: number;
  role: string;
  content: string;
}

export interface ExtractEmergentCandidatesArgs {
  session: { id: string; userId: string; learningPathId?: string | null; taskId?: string | null; mode?: string | null };
  context?: { taskKcs?: Array<{ kcId?: string | null; name?: string | null }> } | null;
  lessonContract?: { coreKcs?: Array<{ kcId?: string | null; name?: string | null }> } | null;
  knowledgeState?: Array<{ name?: string | null; status?: string | null; progress?: number | null }> | null;
  wrapup?: unknown;
  parkingLot?: Array<{ topic?: string | null; studentWords?: string | null }> | null;
  messages: EmergentCandidateMessage[];
  /** 语义去重/分诊的既有信号（可选；缺省由 knowledgeState/wrapup/parkingLot 派生）。 */
  baselineSignals?: EmergentCandidateBaselineSignals | null;
  occurredAt?: Date;
}

export interface CaptureEmergentKcCandidatesResult {
  candidates: number;
  written: number;
  candidateIds: string[];
  sources: string[];
  extractionMethod: 'llm' | 'unavailable';
  model: string | null;
  extractionRunId: string | null;
  /** 运输层判决：accepted 有候选 / empty 显式空判决 / all_dropped 有原始候选但全未过校验 / unavailable 模型不可用。 */
  extractionStatus: 'accepted' | 'empty' | 'all_dropped' | 'unavailable';
  rawCandidateCount: number;
  droppedCandidateCount: number;
  dropReasons: EmergentKcDropReasons;
}

export interface CaptureEmergentKcCandidatesOptions {
  /** 测试注入；生产默认真实语义抽取。 */
  semanticExtractor?: (input: SemanticExtractInput) => Promise<SemanticExtractResult>;
  skipSemantic?: boolean;
  /** 测试用固定 run id；生产每次语义成功捕获生成新 UUID。 */
  extractionRunId?: string;
}

function candidateIdFor(sessionId: string, normLabel: string): string {
  return 'kcc_' + createHash('sha1').update(sessionId + '|' + normLabel, 'utf8').digest('hex').slice(0, 20);
}

function uniqueStrings(...values: unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      const text = String(item ?? '').trim();
      if (text && !seen.has(text)) { seen.add(text); out.push(text); }
    }
  }
  return out;
}

/** 给语义抽取/去重提供「已存在的学习信号」；只读，不决定候选，也不写账本。 */
function buildSemanticBaselineSignals(args: ExtractEmergentCandidatesArgs): EmergentCandidateBaselineSignals {
  let wrapupStill: unknown = [];
  try {
    const w = (args.wrapup ?? null) as { progress?: { stillLearning?: unknown }; summary?: { progress?: { stillLearning?: unknown } } } | null;
    wrapupStill = w?.progress?.stillLearning ?? w?.summary?.progress?.stillLearning ?? [];
  } catch {
    wrapupStill = [];
  }
  return {
    coreKcNames: uniqueStrings(
      (args.lessonContract?.coreKcs ?? []).map((item) => item?.name),
      (args.context?.taskKcs ?? []).map((item) => item?.name),
      args.baselineSignals?.coreKcNames,
    ),
    // 不做 status/progress<0.8 的代码语义推断：只运输上游已判定的 stillLearning（wrapup/caller baselineSignals）；
    // 原始 knowledgeState 会原样进入 prompt，由模型自己判断「仍待学」。
    stillLearning: uniqueStrings(args.baselineSignals?.stillLearning, wrapupStill),
    parkingLotTopics: uniqueStrings(args.baselineSignals?.parkingLotTopics, (args.parkingLot ?? []).map((item) => item?.topic)),
    fragileConcepts: uniqueStrings(args.baselineSignals?.fragileConcepts),
    strugglingConcepts: uniqueStrings(args.baselineSignals?.strugglingConcepts),
  };
}

function buildSemanticInput(args: ExtractEmergentCandidatesArgs): SemanticExtractInput {
  return {
    session: args.session,
    coreKcs: (args.lessonContract?.coreKcs ?? []).map((item) => ({ kcId: item?.kcId ?? null, name: item?.name ?? null })),
    taskKcs: (args.context?.taskKcs ?? []).map((item) => ({ kcId: item?.kcId ?? null, name: item?.name ?? null })),
    knowledgeState: args.knowledgeState ?? [],
    wrapup: args.wrapup ?? null,
    parkingLot: args.parkingLot ?? [],
    messages: args.messages.map((message) => ({ id: message.id, role: message.role, content: message.content })),
    baselineSignals: buildSemanticBaselineSignals(args),
    maxCandidates: MAX_EMERGENT_KC_CANDIDATES_PER_SESSION,
  };
}

function payloadFromSemanticCandidate(
  args: ExtractEmergentCandidatesArgs,
  candidate: SemanticEmergentCandidate,
  model: string | null,
  occurredAt: string,
  extractionRunId: string,
): EmergentKcCandidatePayload | null {
  // A12：统一用 Unicode 码点截断（与 semantic 的 truncateEmergentTextChars / 上限常量同口径），
  // 不再用 UTF-16 `.slice`（可能把代理对劈半）；trim 后展示/落库的 label/claim/quote 原文不改写。
  const label = truncateEmergentTextChars(String(candidate.label ?? '').trim(), MAX_EMERGENT_LABEL_CHARS);
  const claim = truncateEmergentTextChars(String(candidate.claim ?? '').trim(), MAX_EMERGENT_CLAIM_CHARS);
  // 身份键与 semantic 归一 label 去重、feed label 去重同一口径（trim + NFKC + 小写 + 去空白）；
  // 仅用于 candidateId 派生，不改变展示 label。NFKC 对普通 label 是恒等变换，旧 candidateId 兼容。
  const key = normalizeCandidateLabel(label);
  const quote = candidate.quote && candidate.quote.trim()
    ? truncateEmergentTextChars(candidate.quote.trim(), MAX_EMERGENT_QUOTE_CHARS)
    : null;
  // 语义候选必须带可核对原话；无 quote 的不入账（证据链优先于数量）。
  if (!label || !key || !quote || !claim) return null;
  const messageId = typeof candidate.evidenceMessageId === 'number' && Number.isFinite(candidate.evidenceMessageId)
    ? candidate.evidenceMessageId
    : null;
  const confidence = typeof candidate.confidence === 'number' && Number.isFinite(candidate.confidence)
    ? Math.max(0, Math.min(1, candidate.confidence))
    : null;
  return {
    schema: EMERGENT_KC_CANDIDATE_SCHEMA,
    candidateId: candidateIdFor(args.session.id, key),
    label,
    claim,
    kind: candidate.kind,
    source: candidate.source,
    sourceFlags: [`semantic:${candidate.relation}`, `semantic:${candidate.novelty}`, `semantic:${candidate.relevance}`],
    actor: candidate.actor,
    provenance: {
      sessionId: args.session.id,
      messageId,
      quote,
      quoteSource: candidate.quoteSource,
      quoteSha: createHash('sha1').update(quote, 'utf8').digest('hex').slice(0, 16),
    },
    status: 'candidate',
    reviewStatus: 'unreviewed',
    relation: candidate.relation,
    novelty: candidate.novelty,
    relevance: candidate.relevance,
    anchorKc: candidate.anchorKc ? truncateEmergentTextChars(String(candidate.anchorKc).trim(), MAX_EMERGENT_ANCHOR_KC_CHARS) : null,
    confidence,
    rationale: candidate.rationale ? truncateEmergentTextChars(String(candidate.rationale).trim(), MAX_EMERGENT_RATIONALE_CHARS) : null,
    extractionMethod: 'llm',
    model,
    extractionRunId,
    createdAt: occurredAt,
  };
}

/** 收束后写候选证据行（幂等、只写 kc:emergent-candidate；不改课堂契约/gate）。
 *  抽取/去重只走模型语义（emergent-kc-extract）；模型不可用/失败时本次不产生候选，**不回退规则抽取**。
 *  测试环境默认不触发真实 LLM（可用 semanticExtractor 注入）；KC_EMERGENT_SEMANTIC=0 可显式关闭语义。 */
export async function captureEmergentKcCandidatesForSession(
  args: ExtractEmergentCandidatesArgs,
  options: CaptureEmergentKcCandidatesOptions = {},
): Promise<CaptureEmergentKcCandidatesResult> {
  const occurredAt = args.occurredAt ?? new Date();
  const occurredAtIso = occurredAt.toISOString();
  const semanticEnabled = !options.skipSemantic
    && process.env.KC_EMERGENT_SEMANTIC !== '0'
    && (process.env.NODE_ENV !== 'test' || typeof options.semanticExtractor === 'function');
  let extractionMethod: 'llm' | 'unavailable' = 'unavailable';
  let model: string | null = null;
  let extractionRunId: string | null = null;
  let rawCandidateCount = 0;
  let droppedCandidateCount = 0;
  let dropReasons: EmergentKcDropReasons = {};
  let promptCallId: string | null = null;
  let promptTokens: number | null = null;
  let completionTokens: number | null = null;
  let totalTokens: number | null = null;
  let durationMs: number | null = null;
  let extractionStatus: CaptureEmergentKcCandidatesResult['extractionStatus'] = 'unavailable';
  const candidates: EmergentKcCandidatePayload[] = [];
  if (semanticEnabled) {
    extractionRunId = options.extractionRunId ?? randomUUID();
    let semanticResult: SemanticExtractResult;
    try {
      const extractor = options.semanticExtractor ?? extractEmergentKcCandidatesSemantically;
      semanticResult = await extractor(buildSemanticInput(args));
    } catch (error) {
      semanticResult = { ok: false, candidates: [], error: error instanceof Error ? error.message : String(error) };
    }
    if (semanticResult.ok) {
      extractionMethod = 'llm';
      model = semanticResult.model ?? null;
      rawCandidateCount = typeof semanticResult.rawCandidateCount === 'number'
        ? semanticResult.rawCandidateCount
        : semanticResult.candidates.length;
      droppedCandidateCount = typeof semanticResult.droppedCandidateCount === 'number'
        ? semanticResult.droppedCandidateCount
        : 0;
      dropReasons = { ...(semanticResult.dropReasons ?? {}) };
      promptCallId = semanticResult.promptCallId ?? null;
      promptTokens = semanticResult.promptTokens ?? null;
      completionTokens = semanticResult.completionTokens ?? null;
      totalTokens = semanticResult.totalTokens ?? null;
      durationMs = semanticResult.durationMs ?? null;
      const seen = new Set<string>();
      for (const candidate of semanticResult.candidates) {
        const payload = payloadFromSemanticCandidate(args, candidate, model, occurredAtIso, extractionRunId);
        if (!payload || seen.has(payload.candidateId)) continue;
        seen.add(payload.candidateId);
        candidates.push(payload);
        if (candidates.length >= MAX_EMERGENT_KC_CANDIDATES_PER_SESSION) break;
      }
      extractionStatus = candidates.length > 0 ? 'accepted' : rawCandidateCount === 0 ? 'empty' : 'all_dropped';
    } else {
      logger.warn('[emergent-kc] 语义抽取不可用（本次不产生候选；不回退规则抽取）', {
        sessionId: args.session.id,
        error: semanticResult.error ?? 'unknown',
      });
    }
  }
  let written = 0;
  const candidateIds: string[] = candidates.map((candidate) => candidate.candidateId);
  // 显式空判决（raw=0, accepted=0）也是模型给出的有效语义结论：清掉该 session 旧候选，避免旧脉冲继续进 feed。
  // 有原始候选但全部未过校验（all_dropped）或模型不可用 → 不删旧集（保留上一次成功集，fail-open）。
  if (extractionStatus === 'empty') {
    await prisma.$transaction(async (tx) => {
      await tx.learner_evidence.deleteMany({
        where: {
          userId: args.session.userId,
          sessionId: args.session.id,
          evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
        },
      });
    });
  } else if (candidates.length > 0) {
    const rows = candidates.map((candidate) => {
      const eventId = `kcc:${args.session.id}:${candidate.candidateId}`;
      const rowId = 'lev_kcc_' + createHash('sha1').update(eventId, 'utf8').digest('hex').slice(0, 24);
      const payload = JSON.stringify(candidate);
      return {
        eventId,
        upsert: {
          where: { eventId_evidenceKey: { eventId, evidenceKey: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY } },
          create: {
            id: rowId, eventId, evidenceKey: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
            userId: args.session.userId, pathId: args.session.learningPathId ?? null, taskId: args.session.taskId ?? null, sessionId: args.session.id,
            evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY, actorType: 'system', sourceType: 'dialogue', scorerType: 'llm-extraction', measurementType: 'kc-candidate',
            payload, confidence: candidate.confidence ?? 0, occurredAt,
          },
          update: { payload, occurredAt },
        },
      };
    });
    // LLM 重跑可能给出不同的 label（candidateId 随归一 label 变）；若只 upsert 新行，旧候选会滞留成重复。
    // 这是 transport 层的「最新一次成功语义抽取替换该 session 的旧候选集」：
    // - 仅当本次有可入账候选时替换（空结果/失败不删除已有候选，保持 fail-open）；
    // - 按 eventId 的身份集合替换，不做任何语义相似/合并判断；
    // - 同事务写入，避免删除后写入失败丢候选。
    await prisma.$transaction(async (tx) => {
      await tx.learner_evidence.deleteMany({
        where: {
          userId: args.session.userId,
          sessionId: args.session.id,
          evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
          eventId: { notIn: rows.map((row) => row.eventId) },
        },
      });
      for (const row of rows) {
        await tx.learner_evidence.upsert(row.upsert);
        written += 1;
      }
    });
  }
  droppedCandidateCount = Math.max(0, rawCandidateCount - candidates.length);
  const reasonCount = Object.entries(dropReasons)
    .filter(([reason]) => reason !== 'anchor_rejected')
    .reduce((sum, [, count]) => sum + (count ?? 0), 0);
  if (droppedCandidateCount > reasonCount) {
    dropReasons.max_candidates = (dropReasons.max_candidates ?? 0) + (droppedCandidateCount - reasonCount);
  }
  if (semanticEnabled && extractionRunId) {
    const runPayload = {
      schema: EMERGENT_KC_CANDIDATE_RUN_SCHEMA,
      runId: extractionRunId,
      sessionId: args.session.id,
      userId: args.session.userId,
      pathId: args.session.learningPathId ?? null,
      taskId: args.session.taskId ?? null,
      extractionMethod,
      extractionStatus,
      model,
      rawCandidateCount,
      acceptedCandidateCount: candidates.length,
      droppedCandidateCount,
      dropReasons,
      promptCallId,
      promptTokens,
      completionTokens,
      totalTokens,
      durationMs,
      occurredAt: occurredAtIso,
    };
    const runEventId = `kccrun:${args.session.id}:${extractionRunId}`;
    const runRowId = 'lev_kccrun_' + createHash('sha1').update(runEventId, 'utf8').digest('hex').slice(0, 24);
    // 每次语义捕获尝试都写一条 run 判决账本（含 accepted/empty/all_dropped/unavailable）；
    // evidenceType 独立于候选（graph 只查 kc:emergent-candidate，feed 解析 schema 也不同），不参与语义/feed。
    await prisma.learner_evidence.create({
      data: {
        id: runRowId, eventId: runEventId, evidenceKey: EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY,
        userId: args.session.userId, pathId: args.session.learningPathId ?? null, taskId: args.session.taskId ?? null, sessionId: args.session.id,
        evidenceType: EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY, actorType: 'system', sourceType: 'dialogue', scorerType: 'llm-extraction', measurementType: 'kc-candidate-run',
        payload: JSON.stringify(runPayload), confidence: 1, occurredAt,
      },
    });
  }
  return {
    candidates: candidates.length,
    written,
    candidateIds,
    sources: Array.from(new Set(candidates.map((c) => c.source))),
    extractionMethod,
    model,
    extractionRunId,
    extractionStatus,
    rawCandidateCount,
    droppedCandidateCount,
    dropReasons,
  };
}
