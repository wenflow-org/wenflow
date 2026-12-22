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
 * - A8（additive）：若存在成功的 feed-gate run 决策投影（最新 gate 给该 candidateId 的 anchorNodeId），
 *   且该 id 仍在 anchorNodes 里 → 优先用 gate 的 anchorNodeId（并记 anchorSource='gate'）；
 *   gate 未给/给的 id 不在当前图 → 回落 anchorKc 精确映射（anchorSource='anchorKc'）。
 *   keep / duplicateOf 只作为 `gate` 字段附加输出，**不改变**原 20 字段语义、不隐藏候选、不改 feedEligible；
 *   无 gate 决策的候选不出现 gate/anchorSource 字段（旧契约形状不变）；gate 投影读取失败 best-effort 回落 anchorKc。
 * - `feedEligible` 同样只读 LLM 写进 payload 的分诊字段（novelty/relation/relevance），
 *   不在代码里另做语义判断；
 * - 失败由调用方决定 fail-open（本服务不吞 DB 错误，便于 handler 记 warn 后降级为空列表）。
 *
 * 契约字段固定为 `EmergentCandidateGraphItem`（前端 overlay 直接消费）：原 20 字段不变；
 * A8 只追加可选 `gate`/`anchorSource`（仅当存在 gate 决策投影时出现）。
 */
import { createHash } from 'node:crypto';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import {
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_SCHEMA,
  isEmergentCandidateFeedEligible,
  normalizeAnchorMatchKey,
  normalizeCandidateLabel,
  parseEmergentKcCandidatePayload,
} from '../../utils/emergent-kc-candidate-feed';
import {
  loadLatestEmergentFeedGateDecisions,
  type EmergentFeedGateCandidateProjection,
} from '../../utils/emergent-kc-feed-gate-feed';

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
  /** A8 additive：最新成功 feed-gate run 对该候选的决策投影（keep/duplicateOf/anchorNodeId + 审计字段）；无 gate 决策时省略。 */
  gate?: EmergentFeedGateCandidateProjection;
  /** A8 additive：anchorNodeId 的实际来源（gate / anchorKc）；无 gate 决策时省略。 */
  anchorSource?: 'gate' | 'anchorKc' | null;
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

/** 旧 id 的 label 归一（身份口径，保持 A12 原样）。 */
function normalizeLegacyLabelText(value: unknown): string {
  return normalizeCandidateLabel(value);
}
/**
 * 锚点匹配键（2026-12-22 R19）：在 NFKC + 小写 + 去空白之外吃掉引号/书名号/序号/两端标点，
 * 仍要求整串相等（不做包含/编辑距离/相似度）。只用于 anchorKc ↔ 节点 label/id 的精确匹配。
 */
function normalizeAnchorText(value: unknown): string {
  return normalizeAnchorMatchKey(value);
}

/**
 * 把候选锚定到主图节点：**只采用 LLM 输出的 anchorKc**，归一（trim + lower + 去空白）后与
 * anchorNodes[].label 的归一值做**精确**匹配。
 *
 * 不用 candidate.label 做 bigram / 包含 / 相似度匹配——代码字面匹配没有语义理解，不能替模型
 * 猜锚点；模型没给 anchorKc 或给的值精确对不上主图节点时不兜底：anchorNodeId=null，
 * anchorNodeLabel=null（不伪装成已锚定节点；payload.anchorKc 原文仍保留在 item.anchorKc 字段，
 * 供前端在「未挂接现有概念」组内弱化提示模型提出的锚点）。
 * 精确匹配成功时 anchorNodeId=node.id、anchorNodeLabel=node.label（前端仅按 anchorNodeId 判已锚定）。
 * 2026-12-22 R19：归一升级为 normalizeAnchorMatchKey（空白/引号/书名号/全半角/序号/端点标点），
 * 仍只做整串精确匹配；同时可用 coreKcs kcId 对应的概念键兜底（节点 id 精确匹配）。
 * **歧义保护**：归一后命中 ≥2 个不同节点 id 时不猜，返回 null（宁可未锚定，不可锚错）。
 */
export function resolveEmergentCandidateAnchor(
  candidate: { label?: string; anchorKc?: string | null },
  anchorNodes: EmergentCandidateAnchorNode[] = [],
): { anchorNodeId: string | null; anchorNodeLabel: string | null } {
  const nodes = Array.isArray(anchorNodes) ? anchorNodes : [];
  const anchorKc = nonEmptyString(candidate?.anchorKc);
  if (!anchorKc) return { anchorNodeId: null, anchorNodeLabel: null };
  const anchorKey = normalizeAnchorText(anchorKc);
  if (!anchorKey) return { anchorNodeId: null, anchorNodeLabel: null };
  const uniqueById = (list: EmergentCandidateAnchorNode[]) => {
    const byId = new Map<string, EmergentCandidateAnchorNode>();
    for (const node of list) {
      const id = nonEmptyString(node?.id);
      if (id && !byId.has(id)) byId.set(id, node);
    }
    return [...byId.values()];
  };
  const labelHits = uniqueById(nodes.filter((node) => normalizeAnchorText(node?.label) === anchorKey));
  if (labelHits.length === 1) {
    return { anchorNodeId: labelHits[0].id, anchorNodeLabel: labelHits[0].label };
  }
  if (labelHits.length > 1) return { anchorNodeId: null, anchorNodeLabel: null };
  // 概念键（kcId）兜底：模型把 anchorKc 填成 KC 的 key 时，节点 id 整串相等仍可命中；同样做唯一性保护。
  const idHits = uniqueById(nodes.filter((node) => normalizeAnchorText(node?.id) === anchorKey));
  if (idHits.length === 1) return { anchorNodeId: idHits[0].id, anchorNodeLabel: idHits[0].label };
  return { anchorNodeId: null, anchorNodeLabel: null };
}

/** 旧 payload 没有 candidateId 时，用 sessionId + 归一 label 合成稳定 id（便于跨行去重）。 */
function legacyCandidateId(sessionId: string, label: string): string {
  const digest = createHash('sha1').update(`${sessionId}|${normalizeLegacyLabelText(label)}`, 'utf8').digest('hex').slice(0, 20);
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
 *   命中 → anchorNodeId=node.id、anchorNodeLabel=node.label；未命中/无 anchorKc → 两者 null
 *   （anchorKc 原文仍保留在 item.anchorKc 字段，前端据此在未挂接组内弱化提示）；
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
  // A8：gate 决策读投影（只读既有 gate-run 账本；best-effort，失败回落 anchorKc，不影响 overlay 主投影）。
  // 只有存在候选行时才查（无候选时不必多查一次 DB）。
  let gateDecisions = new Map<string, EmergentFeedGateCandidateProjection>();
  if (rows.length > 0) {
    try {
      gateDecisions = await loadLatestEmergentFeedGateDecisions(userId, { pathId });
    } catch (error) {
      logger.warn('[emergent-candidate-graph] 读取 gate 决策投影失败（best-effort，回落 anchorKc）', {
        userId, pathId, error: error instanceof Error ? error.message : String(error),
      });
      gateDecisions = new Map();
    }
  }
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
    // A8：gate anchorNodeId 优先（必须仍在当前 anchorNodes 中，按 id 精确匹配、不猜 label）；否则回落 anchorKc 精确映射。
    const gateDecision = gateDecisions.get(candidateId) ?? null;
    const gateAnchorNode = gateDecision?.anchorNodeId
      ? anchorNodes.find((node) => node.id === gateDecision.anchorNodeId) ?? null
      : null;
    const anchorNodeId = gateAnchorNode ? gateAnchorNode.id : anchor.anchorNodeId;
    const anchorNodeLabel = gateAnchorNode ? gateAnchorNode.label : anchor.anchorNodeLabel;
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
      anchorNodeId,
      anchorNodeLabel,
      quote,
      quoteSource: nonEmptyString(provenance.quoteSource) ?? 'none',
      messageId: finiteNumber(provenance.messageId),
      sessionId,
      taskId: nonEmptyString(row.taskId),
      pathId: nonEmptyString(row.pathId),
      createdAt: nonEmptyString(decoded.createdAt) ?? dateString(row.occurredAt) ?? '',
      feedEligible: isEmergentCandidateFeedEligible({ novelty, relation, relevance }),
      ...(gateDecision
        ? {
            gate: gateDecision,
            anchorSource: gateAnchorNode ? 'gate' : anchor.anchorNodeId ? 'anchorKc' : null,
          }
        : {}),
    });
  }
  return items;
}

export default listEmergentCandidateGraph;
