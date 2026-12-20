/**
 * 涌现候选（`learner_evidence` 的 `kc:emergent-candidate`）→ 概念图只读 overlay 投影。
 *
 * 定位（task-12）：课堂中产生的「涌现知识点候选」目前只躺在 evidence ledger 里；
 * C 端知识图谱与 B 端学习者详情图谱需要把它作为**只读候选层**叠加到现有概念图上。
 * 本服务只做读侧投影：
 * - 只读 `learner_evidence`（不写库、不改主图/掌握度，主图仍由 concept-graph.service 计算）；
 * - 按 userId + 可选 pathId 取最近候选，`candidateId` 去重保留最新一条；
 * - 兼容旧确定性 payload（缺 relation/novelty/relevance/anchorKc/confidence/rationale）；
 * - 锚定**只运输 LLM 输出的 anchorKc**：归一后与 view.nodes.label 精确匹配；不做
 *   candidate.label 的 bigram/包含/相似度匹配（字面匹配不具备语义理解，代码不猜语义）；
 * - `feedEligible` 同样只读 LLM 写进 payload 的分诊字段（novelty/relation/relevance），
 *   不在代码里另做语义判断；
 * - 失败由调用方决定 fail-open（本服务不吞 DB 错误，便于 handler 记 warn 后降级为空列表）。
 *
 * 契约字段固定为 `EmergentCandidateGraphItem`（前端 overlay 直接消费），不要增删字段。
 */
import { createHash } from 'node:crypto';
import prisma from '../../config/database';
import {
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_SCHEMA,
  parseEmergentKcCandidatePayload,
} from '../../utils/emergent-kc-candidate-feed';

/** 未传 limit 时返回的最大候选数（前端 overlay 面板）。 */
export const EMERGENT_CANDIDATE_GRAPH_DEFAULT_LIMIT = 30;
/** 单次扫描的最近证据行上限（去重前；同一 candidate 的多次 upsert 会占多行）。 */
export const EMERGENT_CANDIDATE_GRAPH_SCAN_LIMIT = 80;

export interface EmergentCandidateAnchorNode {
  id: string;
  label: string;
  level?: string;
}

/**
 * 概念图 overlay 的一条涌现候选（前端契约，字段与顺序固定）。
 * 缺失字段的默认值见 `listEmergentCandidateGraph` 内的映射。
 */
export interface EmergentCandidateGraphItem {
  candidateId: string;
  label: string;
  claim: string;
  kind: string;
  relation: string;
  novelty: string;
  relevance: string;
  confidence: number | null;
  rationale: string | null;
  anchorKc: string | null;
  anchorNodeId: string | null;
  anchorNodeLabel: string | null;
  quote: string;
  quoteSource: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
  pathId: string | null;
  createdAt: string;
  feedEligible: boolean;
}

export interface ListEmergentCandidateGraphOptions {
  pathId?: string | null;
  anchorNodes?: EmergentCandidateAnchorNode[];
  limit?: number;
}

/** `learner_evidence` 读侧只依赖这些列（select 与单测 fixture 的最小形状）。 */
interface EmergentEvidenceRow {
  payload: unknown;
  occurredAt?: Date | string | null;
  taskId?: string | null;
  pathId?: string | null;
  sessionId?: string | null;
}

interface ParsedCandidate {
  raw: Record<string, unknown>;
  candidateId: string | null;
  label: string;
  provenance: Record<string, unknown>;
  createdAt: unknown;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function dateString(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  return nonEmptyString(value);
}

/** 公开 helper：只读 JSON（字符串或已解析对象），失败返回 null。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  try {
    const record = typeof value === 'string' ? JSON.parse(value) as unknown : value;
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
    return record as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 归一：trim + 小写 + 去掉全部空白（与 feed 的 normalizeCandidateLabel 同口径；仅用于 anchorKc 精确映射与旧 id）。 */
function normalizeAnchorText(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * `feedEligible` 只读 LLM 写进 payload 的语义分诊字段，代码不做字面/规则语义判断：
 * - novelty 必须属于 {novel, partial}（already_covered / untriaged / unreviewed / 缺省 = false）；
 * - relation 不能是 restatement / misconception，也不能未分诊（unreviewed / untriaged / 缺省 = false）；
 * - relevance 不能是 low / unknown，也不能未分诊（unreviewed / untriaged / 缺省 = false）。
 * 旧确定性 payload 缺这些字段 → 映射默认 unreviewed/unreviewed/unknown → false。
 */
const FEED_ELIGIBLE_NOVELTIES: ReadonlySet<string> = new Set(['novel', 'partial']);
const FEED_INELIGIBLE_RELATIONS: ReadonlySet<string> = new Set(['restatement', 'misconception', 'unreviewed', 'untriaged']);
const FEED_INELIGIBLE_RELEVANCES: ReadonlySet<string> = new Set(['low', 'unknown', 'unreviewed', 'untriaged']);

function isEmergentCandidateFeedEligible(fields: { novelty: string; relation: string; relevance: string }): boolean {
  return FEED_ELIGIBLE_NOVELTIES.has(fields.novelty)
    && !FEED_INELIGIBLE_RELATIONS.has(fields.relation)
    && !FEED_INELIGIBLE_RELEVANCES.has(fields.relevance);
}

/**
 * 把候选锚定到主图节点：**只采用 LLM 输出的 anchorKc**，归一（trim + lower + 去空白）后与
 * anchorNodes[].label 的归一值做**精确**匹配。
 *
 * 不用 candidate.label 做 bigram / 包含 / 相似度匹配——代码字面匹配没有语义理解，不能替模型
 * 猜锚点；模型没给 anchorKc 或给的值精确对不上主图节点时不兜底：anchorNodeId=null，
 * anchorNodeLabel 回落 payload.anchorKc 原文（无则 null），避免有锚点的候选被前端误归入未挂接组。
 * 精确匹配成功时 anchorNodeLabel 用节点 canonical label（便于前端按真实概念分组）。
 */
export function resolveEmergentCandidateAnchor(
  candidate: { label?: string; anchorKc?: string | null },
  anchorNodes: EmergentCandidateAnchorNode[] = [],
): { anchorNodeId: string | null; anchorNodeLabel: string | null } {
  const nodes = Array.isArray(anchorNodes) ? anchorNodes : [];
  const anchorKc = nonEmptyString(candidate?.anchorKc);
  if (!anchorKc) return { anchorNodeId: null, anchorNodeLabel: null };
  const anchorKey = normalizeAnchorText(anchorKc);
  const exact = nodes.find((node) => normalizeAnchorText(node.label) === anchorKey);
  if (!exact) return { anchorNodeId: null, anchorNodeLabel: anchorKc };
  return { anchorNodeId: exact.id, anchorNodeLabel: exact.label };
}

/** 旧 payload 没有 candidateId 时，用 sessionId + 归一 label 合成稳定 id（便于跨行去重）。 */
function legacyCandidateId(sessionId: string, label: string): string {
  const digest = createHash('sha1').update(`${sessionId}|${normalizeAnchorText(label)}`, 'utf8').digest('hex').slice(0, 20);
  return `kcc_legacy_${digest}`;
}

/**
 * 解析 + 校验一条 evidence payload。
 * 正常路径完全复用 utils 的 `parseEmergentKcCandidatePayload`；
 * 仅对「旧 payload 缺 candidateId」放宽一项（parse 要求 candidateId，schema/label/provenance 仍严格校验）。
 */
function parseCandidate(payload: unknown): ParsedCandidate | null {
  const parsed = parseEmergentKcCandidatePayload(payload);
  const record = asRecord(payload);
  if (parsed) {
    const raw: Record<string, unknown> = record ?? {};
    const label = nonEmptyString(parsed.label);
    if (!label) return null;
    const provenance = record?.provenance;
    return {
      raw,
      candidateId: nonEmptyString(parsed.candidateId),
      label,
      provenance: provenance && typeof provenance === 'object' && !Array.isArray(provenance)
        ? provenance as Record<string, unknown>
        : parsed.provenance as unknown as Record<string, unknown>,
      createdAt: raw.createdAt,
    };
  }
  if (!record) return null;
  if (record.schema !== EMERGENT_KC_CANDIDATE_SCHEMA) return null;
  const label = nonEmptyString(record.label);
  if (!label) return null;
  const provenance = record.provenance;
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return null;
  return {
    raw: record,
    candidateId: nonEmptyString(record.candidateId),
    label,
    provenance: provenance as Record<string, unknown>,
    createdAt: record.createdAt,
  };
}

function resolveLimit(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return EMERGENT_CANDIDATE_GRAPH_DEFAULT_LIMIT;
  return Math.max(0, Math.min(EMERGENT_CANDIDATE_GRAPH_SCAN_LIMIT, Math.floor(value)));
}

/**
 * 读取用户（可选按路径收敛）的涌现候选 overlay，按发生时间倒序、candidateId 去重保留最新。
 *
 * - `where`: userId + evidenceType + 可选 pathId；`orderBy.occurredAt desc`，`take` 80；
 * - 旧 payload 默认：relation/novelty='unreviewed'、relevance='unknown'、confidence=null、
 *   rationale=null、kind='new_knowledge_point'、quote=''、quoteSource='none'；
 * - `feedEligible` 只读 LLM 分诊字段：novelty ∈ {novel, partial} 且 relation 不是
 *   restatement/misconception/unreviewed/untriaged 且 relevance 不是 low/unknown/unreviewed/untriaged；
 *   旧 payload 默认（unreviewed/unknown）恒为 false；
 * - anchor 只由 LLM 的 anchorKc 归一精确匹配 view.nodes.label 决定，不用 candidate.label 相似度兜底；
 * - `limit` 默认 30（先取最近 80 行再去重、截断）。
 *
 * DB 异常不在此吞掉：handler catch 后记 warn 并 fail-open 返回空 overlay。
 */
export async function listEmergentCandidateGraph(
  userId: string,
  opts: ListEmergentCandidateGraphOptions = {},
): Promise<EmergentCandidateGraphItem[]> {
  const pathId = nonEmptyString(opts.pathId);
  const anchorNodes = Array.isArray(opts.anchorNodes) ? opts.anchorNodes : [];
  const limit = resolveLimit(opts.limit);
  if (limit <= 0) return [];

  const rows = await prisma.learner_evidence.findMany({
    where: {
      userId,
      evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
      ...(pathId ? { pathId } : {}),
    },
    orderBy: { occurredAt: 'desc' },
    take: EMERGENT_CANDIDATE_GRAPH_SCAN_LIMIT,
    select: {
      payload: true,
      occurredAt: true,
      taskId: true,
      pathId: true,
      sessionId: true,
    },
  });

  const seen = new Set<string>();
  const items: EmergentCandidateGraphItem[] = [];
  for (const row of rows as EmergentEvidenceRow[]) {
    if (items.length >= limit) break;
    const decoded = parseCandidate(row.payload);
    if (!decoded) continue;

    const provenance = decoded.provenance;
    const sessionId = nonEmptyString(provenance.sessionId)
      ?? nonEmptyString(decoded.raw.sessionId)
      ?? nonEmptyString(row.sessionId)
      ?? '';
    const candidateId = decoded.candidateId ?? legacyCandidateId(sessionId, decoded.label);
    if (seen.has(candidateId)) continue;
    seen.add(candidateId);

    const raw = decoded.raw;
    const relation = nonEmptyString(raw.relation) ?? 'unreviewed';
    const novelty = nonEmptyString(raw.novelty) ?? 'unreviewed';
    const relevance = nonEmptyString(raw.relevance) ?? 'unknown';
    const anchorKc = nonEmptyString(raw.anchorKc);
    const anchor = resolveEmergentCandidateAnchor({ anchorKc }, anchorNodes);
    const quote = typeof provenance.quote === 'string' ? provenance.quote.trim() : '';

    items.push({
      candidateId,
      label: decoded.label,
      claim: nonEmptyString(raw.claim) ?? decoded.label,
      kind: nonEmptyString(raw.kind) ?? 'new_knowledge_point',
      relation,
      novelty,
      relevance,
      confidence: finiteNumber(raw.confidence),
      rationale: nonEmptyString(raw.rationale),
      anchorKc,
      anchorNodeId: anchor.anchorNodeId,
      anchorNodeLabel: anchor.anchorNodeLabel,
      quote,
      quoteSource: nonEmptyString(provenance.quoteSource) ?? 'none',
      messageId: finiteNumber(provenance.messageId),
      sessionId,
      taskId: nonEmptyString(row.taskId),
      pathId: nonEmptyString(row.pathId),
      createdAt: nonEmptyString(decoded.createdAt) ?? dateString(row.occurredAt) ?? '',
      feedEligible: isEmergentCandidateFeedEligible({ novelty, relation, relevance }),
    });
  }
  return items;
}

export default listEmergentCandidateGraph;
