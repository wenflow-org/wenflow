/**
 * 课堂涌现候选的共享类型/只读 feed 投影（无 DB、无 services 依赖）。
 * 放在 utils 是为了让 learning（progressive-design）与 ai-teaching 都能读取，
 * 而不新增服务域之间的跨域 import（见 check-service-domain-coupling.mjs）。
 */
export const EMERGENT_KC_CANDIDATE_EVIDENCE_KEY = 'kc:emergent-candidate';
export const EMERGENT_KC_CANDIDATE_SCHEMA = 'kc:emergent-candidate/v1';
/** 每次语义捕获的 run 判决账本（transport/observability；不进 graph 候选查询，不被 feed 解析）。 */
export const EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY = 'kc:emergent-candidate-run';
export const EMERGENT_KC_CANDIDATE_RUN_SCHEMA = 'kc:emergent-candidate-run/v1';
export const MAX_EMERGENT_KC_CANDIDATES_IN_FEED = 5;

export type EmergentKcCandidateKind = 'new_knowledge_point' | 'open_question';
export type EmergentKcCandidateSource =
  | 'learner_summary'
  | 'learner_understanding'
  | 'teacher_supplement'
  | 'knowledge_state_new'
  | 'wrapup_knowledge_item'
  | 'parking_lot';
export type EmergentCandidateQuoteSource = 'learner_message' | 'teacher_message' | 'parking_lot' | 'none';
/** 语义分诊：模型对候选相对课堂契约/既有学习信号的关系判断（仅候选，不是掌握结论）。 */
export type EmergentCandidateRelation = 'new_claim' | 'extension' | 'boundary' | 'restatement' | 'open_question' | 'misconception' | 'unreviewed';
export type EmergentCandidateNovelty = 'novel' | 'partial' | 'already_covered' | 'unreviewed';
export type EmergentCandidateRelevance = 'next_stage' | 'next_lesson' | 'low' | 'unknown';
/** 新写入只允许语义抽取（'llm'）；旧确定性抽取已删除（a68c1df99）。 */
export type EmergentCandidateExtractionMethod = 'llm';
/** 历史 legacy 行可能带的值，仅读侧兼容用；不得用于新写入（A12 类型清理）。 */
export type LegacyEmergentCandidateExtractionMethod = 'deterministic-fallback';
export type EmergentCandidateExtractionMethodValue = EmergentCandidateExtractionMethod | LegacyEmergentCandidateExtractionMethod;

export interface EmergentKcCandidateProvenance {
  sessionId: string;
  messageId: number | null;
  quote: string | null;
  quoteSource: EmergentCandidateQuoteSource;
  quoteSha: string | null;
}

export interface EmergentKcCandidatePayload {
  schema: typeof EMERGENT_KC_CANDIDATE_SCHEMA;
  candidateId: string;
  label: string;
  claim: string;
  kind: EmergentKcCandidateKind;
  source: EmergentKcCandidateSource;
  sourceFlags: string[];
  actor: 'learner' | 'teacher' | 'mixed' | 'system';
  provenance: EmergentKcCandidateProvenance;
  status: 'candidate';
  reviewStatus: 'unreviewed';
  observedStatus?: string | null;
  observedProgress?: number | null;
  /** 语义分诊字段（2026-12-20 追加；旧确定性候选可缺省 → 按 unreviewed 处理）。 */
  relation?: EmergentCandidateRelation;
  novelty?: EmergentCandidateNovelty;
  relevance?: EmergentCandidateRelevance;
  anchorKc?: string | null;
  confidence?: number | null;
  rationale?: string | null;
  extractionMethod?: EmergentCandidateExtractionMethodValue;
  model?: string | null;
  /** 本次语义抽取运行标识（transport：同一 session 重跑时用最新一次的成功结果替换旧候选集；不参与语义）。 */
  extractionRunId?: string;
  createdAt: string;
}

/** 给下节课 / 下一阶段设计的最小投影（只读、带 quote，不带 mastery）。 */
export interface EmergentKcCandidateFeedItem {
  candidateId: string;
  label: string;
  claim: string;
  kind: EmergentKcCandidateKind;
  source: EmergentKcCandidateSource;
  quote: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
  relation?: EmergentCandidateRelation;
  novelty?: EmergentCandidateNovelty;
  relevance?: EmergentCandidateRelevance;
  anchorKc?: string | null;
  confidence?: number | null;
  rationale?: string | null;
  extractionMethod?: EmergentCandidateExtractionMethodValue;
}

/**
 * label 身份/去重键的**唯一**归一口径（A12）：trim + NFKC + 小写 + 去空白。
 * 只用于身份（candidateId 派生、feed label 去重、semantic 归一 label 去重），不改变展示用 label/quote。
 * 选 NFKC 是为了全角/兼容字符与半角同键（与 semantic 白名单/quote 核验同口径）；不做任何语义相似。
 */
export function normalizeCandidateLabel(value: unknown): string {
  return String(value ?? '').trim().normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

/**
 * 锚点匹配键（2026-12-22 R19）：仅用于 `anchorKc` ↔ 现有概念名/节点名的**精确**比对，
 * 不用于候选身份（candidateId/label 去重仍用 normalizeCandidateLabel）。
 *
 * 在 NFKC + 小写 + 去空白之外，再吃掉模型转述概念名时常见的装饰差异：
 * - 书名号/引号/括号包裹（《概念》/「概念」/“概念”）与两端标点；
 * - 前置序号（「1. 概念」「（2）概念」「① 概念」「第三点：概念」）；
 * - 零宽字符。
 * 不做包含/相似/编辑距离匹配——归一后仍必须整串相等；候选=2 个以上不同节点时不猜（见 graph resolver）。
 */
export function normalizeAnchorMatchKey(value: unknown): string {
  let text = String(value ?? '').trim().normalize('NFKC').toLowerCase();
  if (!text) return '';
  text = text.replace(/[\u200B-\u200D\uFEFF]/g, '');
  // 前置序号：1. / 1、/ (1) / （1） / ① / 第三点： / 一、 等。
  // 必须带分隔符或量词后缀才剥，避免误伤「3D 打印」「第一性原理」这类正常概念名。
  text = text.replace(/^(?:第\s*[0-9一二三四五六七八九十百]+\s*(?:[章节部分课讲点条项]\s*[、，,.:：\-—]?\s*|[、，,.:：\-—]\s*)|[(（]\s*[0-9一二三四五六七八九十]+\s*[)）]\s*|[0-9一二三四五六七八九十]+\s*[、，,.:：)）]\s*|[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]\s*)+/g, '');
  // 装饰性引号/书名号/括号与端点标点（只在两端剥，避免吃掉概念名内部有意义的字符）
  let previous = '';
  while (text !== previous) {
    previous = text;
    // 2026-12-24：先剥掉尾部括号补充说明（「概念（别名）」「概念(说明)」）再剥两端装饰括号。
    // 括号里的内容只是转述时的补充/别名，锚点仍按括号前的概念名整串比对；长度设上限避免吃掉整句。
    text = text.replace(/[（(【\[][^（）()【】\[\]]{1,24}[）)】\]]\s*$/g, '').trimEnd();
    text = text.replace(/^[\s"'“”‘’「」『』《》〈〉【】[\]()（）]+/, '').replace(/[\s"'“”‘’「」『』《》〈〉【】[\]()（）]+$/, '');
    text = text.replace(/^[。.!！?？:：;；,，、·•\-–—/／\\|｜]+/, '').replace(/[。.!！?？:：;；,，、·•\-–—/／\\|｜]+$/, '');
  }
  return text.replace(/\s+/g, '');
}

export function parseEmergentKcCandidatePayload(payload: unknown): EmergentKcCandidatePayload | null {
  try {
    const record = typeof payload === 'string' ? JSON.parse(payload) as unknown : payload;
    if (!record || typeof record !== 'object') return null;
    const candidate = record as Partial<EmergentKcCandidatePayload>;
    if (candidate.schema !== EMERGENT_KC_CANDIDATE_SCHEMA) return null;
    if (typeof candidate.label !== 'string' || !candidate.label.trim()) return null;
    if (typeof candidate.candidateId !== 'string') return null;
    if (!candidate.provenance || typeof candidate.provenance !== 'object') return null;
    return candidate as EmergentKcCandidatePayload;
  } catch {
    return null;
  }
}

/** 从一行 ledger payload 投影成 feed item；只做结构/quote 出处门槛，不做任何语义判断。 */
function projectEmergentCandidateFeedRow(row: { payload: unknown; taskId?: string | null }): EmergentKcCandidateFeedItem | null {
  const candidate = parseEmergentKcCandidatePayload(row.payload);
  if (!candidate) return null;
  const quote = candidate.provenance.quote;
  if (typeof quote !== 'string' || quote.trim().length < 8) return null;
  return {
      candidateId: candidate.candidateId,
      label: candidate.label,
      claim: candidate.claim,
      kind: candidate.kind,
      source: candidate.source,
      quote: quote.trim(),
      messageId: typeof candidate.provenance.messageId === 'number' ? candidate.provenance.messageId : null,
      sessionId: candidate.provenance.sessionId,
      taskId: row.taskId ?? null,
      ...(candidate.relation ? { relation: candidate.relation } : {}),
      ...(candidate.novelty ? { novelty: candidate.novelty } : {}),
      ...(candidate.relevance ? { relevance: candidate.relevance } : {}),
      ...(candidate.anchorKc !== undefined ? { anchorKc: candidate.anchorKc } : {}),
      ...(candidate.confidence !== undefined ? { confidence: candidate.confidence } : {}),
      ...(candidate.rationale !== undefined ? { rationale: candidate.rationale } : {}),
      ...(candidate.extractionMethod ? { extractionMethod: candidate.extractionMethod } : {}),
  };
}

/** 设计输入只收带可追溯原话（quote≥8 字）的候选；无 quote 的候选不喂给下游。 */
export function buildEmergentCandidateFeed(
  rows: Array<{ payload: unknown; taskId?: string | null }>,
  cap = MAX_EMERGENT_KC_CANDIDATES_IN_FEED,
): EmergentKcCandidateFeedItem[] {
  const out: EmergentKcCandidateFeedItem[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const item = projectEmergentCandidateFeedRow(row);
    if (!item) continue;
    const key = normalizeCandidateLabel(item.label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= cap) break;
  }
  return out;
}

export function isEmergentKcCandidateEvidenceType(evidenceType: string): boolean {
  return evidenceType === EMERGENT_KC_CANDIDATE_EVIDENCE_KEY;
}

export interface EmergentFeedSelectionResult {
  candidates: EmergentKcCandidateFeedItem[];
  dropped: Array<{ label: string; reason: 'semantic_untriaged' | 'semantic_already_covered' | 'semantic_restatement' | 'semantic_misconception' | 'semantic_relevance' }>;
}

/** 与 feed 选择同口径的资格判定：只读 LLM 三类分诊字段，缺省/未分诊/非法一律 false。 */
export function isEmergentCandidateFeedEligible(fields: {
  novelty?: EmergentCandidateNovelty | string | null;
  relation?: EmergentCandidateRelation | string | null;
  relevance?: EmergentCandidateRelevance | string | null;
}): boolean {
  const novelty = fields.novelty ?? 'unreviewed';
  const relation = fields.relation ?? 'unreviewed';
  const relevance = fields.relevance ?? 'unknown';
  return (novelty === 'novel' || novelty === 'partial')
    && (relation === 'new_claim' || relation === 'extension' || relation === 'boundary' || relation === 'open_question')
    && (relevance === 'next_stage' || relevance === 'next_lesson');
}

/**
 * feed 层的唯一语义判断来源是 LLM 写进 payload 的分诊字段：relation / novelty / relevance。
 * 代码不按 label 字面做相似度、去重或改写语义：面对无穷课堂 case，字面匹配不具备语义理解。
 * untriaged（旧确定性候选/缺字段）不进入 feed；需要先由模型重新分诊（或重新抽取）后才有资格。
 * allowedRelevance 用于运输层筛选：stage 设计只取 next_stage，下节 recap 取 next_stage/next_lesson；
 * low 永远不喂。
 */
export function selectEmergentCandidatesForFeed(
  candidates: EmergentKcCandidateFeedItem[],
  options: { allowedRelevance?: readonly EmergentCandidateRelevance[] } = {},
): EmergentFeedSelectionResult {
  const kept: EmergentKcCandidateFeedItem[] = [];
  const dropped: EmergentFeedSelectionResult['dropped'] = [];
  for (const candidate of candidates) {
    const novelty = candidate.novelty;
    const relation = candidate.relation;
    const relevance = candidate.relevance;
    if (!novelty || novelty === 'unreviewed' || !relation || relation === 'unreviewed' || !relevance || relevance === 'unknown') {
      dropped.push({ label: candidate.label, reason: 'semantic_untriaged' });
      continue;
    }
    if (novelty === 'already_covered') {
      dropped.push({ label: candidate.label, reason: 'semantic_already_covered' });
      continue;
    }
    if (relation === 'restatement') {
      dropped.push({ label: candidate.label, reason: 'semantic_restatement' });
      continue;
    }
    if (relation === 'misconception') {
      dropped.push({ label: candidate.label, reason: 'semantic_misconception' });
      continue;
    }
    if (relevance === 'low' || (options.allowedRelevance && !options.allowedRelevance.includes(relevance))) {
      dropped.push({ label: candidate.label, reason: 'semantic_relevance' });
      continue;
    }
    kept.push(candidate);
  }
  return { candidates: kept, dropped };
}

/**
 * 运输顺序：先按模型分诊字段过滤 relevance/novelty/relation，再做 label 身份去重，最后才按上限截断。
 * 不能先 cap 再过滤——那会让高排位的 next_lesson/未分诊候选挤掉后面的 next_stage 候选（2026-12-20 调研实测
 * 6078 stage2 4→6、stage3 3→4、1cm3vfo stage1 4→6）。label 去重也放在过滤之后，避免先出现的低相关同名项
 * 挤掉后面的 next_stage 项；仍只是 identity 去重，不是语义合并。
 */
export function selectEmergentCandidatesForFeedFromRows(
  rows: Array<{ payload: unknown; taskId?: string | null }>,
  options: { allowedRelevance?: readonly EmergentCandidateRelevance[]; limit?: number } = {},
): EmergentFeedSelectionResult {
  const projected: EmergentKcCandidateFeedItem[] = [];
  for (const row of rows) {
    const item = projectEmergentCandidateFeedRow(row);
    if (item) projected.push(item);
  }
  const selected = selectEmergentCandidatesForFeed(projected, { allowedRelevance: options.allowedRelevance });
  const seen = new Set<string>();
  const deduped: EmergentKcCandidateFeedItem[] = [];
  for (const candidate of selected.candidates) {
    const key = normalizeCandidateLabel(candidate.label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(candidate);
  }
  const limit = options.limit ?? MAX_EMERGENT_KC_CANDIDATES_IN_FEED;
  return { candidates: deduped.slice(0, Math.max(0, limit)), dropped: selected.dropped };
}
