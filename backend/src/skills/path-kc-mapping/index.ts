import { SkillDefinition, SkillExecutionResult } from '../protocol';
import { callPrompt } from '../../composers/prompt-composer';
import { adaptToRuntimeEnvelope } from '../../services/prompt-lab/envelope-adapter';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { logger } from '../../utils/logger';
import { normalizeTruthCard, type TruthCardV1 } from '../../core/truth-card';

export const KC_MAPPER_PROMPT = loadPromptFile('skill:path-kc-mapping')?.systemPrompt || '';

const KC_TAXONOMY = ['factual', 'conceptual', 'procedural', 'metacognitive'] as const;

export interface ExistingKcRecord {
  kcId?: unknown;
  name?: unknown;
  shortLabel?: unknown;
  claim?: unknown;
  taxonomy?: unknown;
  conceptId?: unknown;
  truthCard?: unknown;
  [key: string]: unknown;
}

export interface KcMapperKcRecord {
  kcId?: unknown;
  name?: unknown;
  shortLabel?: unknown;
  taxonomy?: unknown;
  prerequisiteKCs?: unknown;
  truthCard?: unknown;
  [key: string]: unknown;
}

export interface KcMapperConceptRecord {
  conceptId?: unknown;
  kcs?: KcMapperKcRecord[];
  [key: string]: unknown;
}

export interface KcMapperTaskLinkRecord {
  taskKey?: unknown;
  taskTitle?: unknown;
  linkedKCs?: unknown[];
  [key: string]: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

interface NormalizedExistingKc {
  kcId: string;
  name: string;
  taxonomy: string;
  conceptId?: string;
  shortLabel?: string;
  claim?: string;
  truthCard?: TruthCardV1;
}

function normalizeExistingKcRecord(record: ExistingKcRecord): NormalizedExistingKc | null {
  const kcId = trimmedText(record.kcId);
  if (!kcId) return null;
  let truthCard: TruthCardV1 | undefined;
  if (record.truthCard !== undefined && record.truthCard !== null) {
    const rawCard = asRecord(record.truthCard);
    const conceptId = trimmedText(record.conceptId) || trimmedText(rawCard.conceptId);
    if (conceptId) {
      try {
        truthCard = normalizeTruthCard(record.truthCard, { conceptId, kcId }) ?? undefined;
      } catch {
        truthCard = undefined;
      }
    }
  }
  const normalized: NormalizedExistingKc = {
    kcId,
    name: trimmedText(record.name) || kcId,
    taxonomy: trimmedText(record.taxonomy) || 'conceptual',
  };
  const conceptId = trimmedText(record.conceptId) || truthCard?.conceptId || '';
  if (conceptId) normalized.conceptId = conceptId;
  const shortLabel = trimmedText(record.shortLabel) || truthCard?.shortLabel || '';
  if (shortLabel) normalized.shortLabel = shortLabel;
  const claim = trimmedText(record.claim) || truthCard?.claim || '';
  if (claim) normalized.claim = claim;
  if (truthCard) normalized.truthCard = truthCard;
  return normalized;
}

interface DerivedKcGraphNode {
  kcId: string;
  name: string;
  taxonomy: string;
  /** P1：仅当 KC 带有效 truthCard 时，派生节点才附带这些字段；旧载荷节点保持三字段形状。 */
  conceptId?: string;
  shortLabel?: string;
  claim?: string;
  truthCardVersion?: string;
}

function extrasFromExistingKc(record: NormalizedExistingKc): Partial<DerivedKcGraphNode> {
  const extras: Partial<DerivedKcGraphNode> = {};
  if (record.truthCard) {
    extras.conceptId = record.truthCard.conceptId;
    extras.shortLabel = record.truthCard.shortLabel;
    extras.claim = record.truthCard.claim;
    extras.truthCardVersion = record.truthCard.truthCardVersion;
    return extras;
  }
  if (record.conceptId) extras.conceptId = record.conceptId;
  if (record.shortLabel) extras.shortLabel = record.shortLabel;
  if (record.claim) extras.claim = record.claim;
  return extras;
}

/**
 * prerequisiteKCs 形态归一。
 *
 * 模型偶发把 kcId 写成 `{ kcId }` 对象而不是字符串（2026-12-03 实测：1 条路径 9 条边被
 * `str()` 变空串后静默丢弃）。这里统一收敛成 kcId 字符串数组；`objectShaped` 记录本次
 * 归一了多少个对象形引用，供调用方做审计告警。
 */
export function normalizePrereqIds(value: unknown): { ids: string[]; objectShaped: number } {
  if (!Array.isArray(value)) return { ids: [], objectShaped: 0 };
  const ids: string[] = [];
  let objectShaped = 0;
  for (const entry of value as unknown[]) {
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (trimmed) ids.push(trimmed);
      continue;
    }
    if (entry && typeof entry === 'object') {
      const kcId = (entry as { kcId?: unknown }).kcId;
      if (typeof kcId === 'string' && kcId.trim()) {
        objectShaped += 1;
        ids.push(kcId.trim());
      }
    }
  }
  return { ids, objectShaped };
}

export const kcMapperDefinition: SkillDefinition = {
  name: 'path-kc-mapping',
  displayName: '知识组件映射器',
  version: '1.0.0',
  category: 'analysis',
  description: '将认知概念和子任务分解为 claim 型 KC（含 truthCard v1），标注前置依赖',
  inputSchema: {
    type: 'object',
    properties: { cognitiveCore: { type: 'object' }, milestones: { type: 'array' }, subtasks: { type: 'array' }, prerequisiteTree: { type: 'object' }, existingKcs: { type: 'array' }, candidateKcs: { type: 'array' } },
  },
  outputSchema: { type: 'object', properties: { conceptKcs: { type: 'array', description: '概念级 KC（kcs[].truthCard 为 truthCard/v1）' }, taskKcLinks: { type: 'array' }, kcGraph: { type: 'object' } } },
  capabilities: ['kc-mapping', 'knowledge-graph'],
  stats: { callCount: 0, successRate: 0, avgLatency: 0 }
};

export function validateKcMapperOutput(parsed: unknown) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { valid: false as const, failureReason: 'KC_MAPPER_OUTPUT_NOT_OBJECT' };
  const record = parsed as { conceptKcs?: unknown };
  if (!Array.isArray(record.conceptKcs)) return { valid: false as const, failureReason: 'KC_MAPPER_CONCEPT_KCS_MISSING' };
  return { valid: true as const };
}

/**
 * 契约校验前的等价变体归一（core fields 契约校验用；业务形态仍由 normalizeOutput 决定）。
 *
 * 归一 taskKcLinks 的 kcIds/linkedKcIds/linkedKC/kcs 别名 → linkedKCs；
 * kcGraph **不再由模型输出**（2026-11-18）：统一从 conceptKcs 的 prerequisiteKCs 派生，
 * 避免同一个 JSON 里手抄两份边、方向写反或漏节点。
 */
export function coerceKcMapperParsed(
  parsed: unknown,
  existingKcs?: ExistingKcRecord[] | null,
): KcMapperCoercedOutput {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed as KcMapperCoercedOutput;

  const out: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };

  // #193：gapCoverage 已不是契约字段；模型若残留该键，一律丢弃，避免非契约字段流入落库产物。
  delete out.gapCoverage;

  // 前序阶段 KC 的归一索引（含 shortLabel/claim/truthCard）：P1 起用于复用同 kcId 时回填缺失的 truthCard。
  const existingKcMap = new Map<string, NormalizedExistingKc>();
  for (const ek of Array.isArray(existingKcs) ? existingKcs : []) {
    if (!ek || typeof ek !== 'object') continue;
    const normalizedExisting = normalizeExistingKcRecord(ek);
    if (normalizedExisting) existingKcMap.set(normalizedExisting.kcId, normalizedExisting);
  }

  // 2026-12-03：prerequisiteKCs 的对象形引用（{ kcId }）统一收敛为字符串。
  // 不归一的话下游 `str()` 会把对象变成空串，整条边被静默丢弃且不进 dangling 审计。
  // P1：同一遍里归一 truthCard：conceptId/kcId 以父概念组与 KC 为准；结构无效的 truthCard
  // 直接丢弃（不阻断路径）；旧版无 truthCard 的 KC 原样放行。
  let objectShapedPrereqs = 0;
  const droppedTruthCards: string[] = [];
  if (Array.isArray(out.conceptKcs)) {
    out.conceptKcs = (out.conceptKcs as unknown[]).map((item: unknown) => {
      if (!item || typeof item !== 'object' || !Array.isArray((item as { kcs?: unknown }).kcs)) return item;
      const itemRecord = item as Record<string, unknown>;
      const parentConceptId = trimmedText(itemRecord.conceptId);
      let changed = false;
      const kcs = (itemRecord.kcs as unknown[]).map((kc: unknown) => {
        if (!kc || typeof kc !== 'object') return kc;
        const kcRecord = kc as Record<string, unknown>;
        const kcId = trimmedText(kcRecord.kcId);
        let next: Record<string, unknown> = kcRecord;

        if (Array.isArray(kcRecord.prerequisiteKCs)) {
          const prerequisiteKCs = kcRecord.prerequisiteKCs as unknown[];
          const { ids, objectShaped } = normalizePrereqIds(prerequisiteKCs);
          const unchanged = objectShaped === 0
            && ids.length === prerequisiteKCs.length
            && ids.every((id, index) => id === prerequisiteKCs[index]);
          if (!unchanged) {
            objectShapedPrereqs += objectShaped;
            next = { ...next, prerequisiteKCs: ids };
          }
        }

        const existing = kcId ? existingKcMap.get(kcId) : undefined;
        const rawTruthCard = kcRecord.truthCard;
        let normalizedCard: TruthCardV1 | null = null;
        if (rawTruthCard !== undefined && rawTruthCard !== null) {
          const rawCardRecord = asRecord(rawTruthCard);
          const conceptId = parentConceptId || trimmedText(rawCardRecord.conceptId);
          const cardKcId = kcId || trimmedText(rawCardRecord.kcId);
          if (conceptId && cardKcId) {
            try {
              normalizedCard = normalizeTruthCard(rawTruthCard, { conceptId, kcId: cardKcId });
            } catch {
              normalizedCard = null;
            }
          }
        }
        // 复用前序阶段同一 kcId：模型漏写/写坏 truthCard 时回填既有卡片（仅概念身份一致时），
        // 避免把别的概念的 claim 嫁接到本组；不重造新版本。
        if (!normalizedCard && existing?.truthCard
          && (!parentConceptId || existing.truthCard.conceptId === parentConceptId)) {
          normalizedCard = existing.truthCard;
        }
        if (normalizedCard) {
          if (rawTruthCard !== normalizedCard) next = { ...next, truthCard: normalizedCard };
          if (!trimmedText(next.shortLabel)) next = { ...next, shortLabel: normalizedCard.shortLabel };
        } else if (rawTruthCard !== undefined && rawTruthCard !== null) {
          const { truthCard: _dropped, ...withoutTruthCard } = next;
          next = withoutTruthCard;
          droppedTruthCards.push(kcId || trimmedText(asRecord(rawTruthCard).kcId) || '(unknown)');
        }

        if (next !== kcRecord) changed = true;
        return next;
      });
      return changed ? { ...itemRecord, kcs } : item;
    });
  }
  if (objectShapedPrereqs > 0) {
    logger.warn('[path-kc-mapping] prerequisiteKCs 出现对象形引用，已归一化为 kcId 字符串', {
      count: objectShapedPrereqs,
    });
  }
  if (droppedTruthCards.length > 0) {
    logger.warn('[path-kc-mapping] truthCard 结构无效，已丢弃该字段（不阻断路径）', {
      count: droppedTruthCards.length,
      kcIds: droppedTruthCards.slice(0, 8),
    });
  }

  if (Array.isArray(out.taskKcLinks)) {
    out.taskKcLinks = (out.taskKcLinks as unknown[]).map((link: unknown) => {
      if (!link || typeof link !== 'object') return link;
      const linkRecord = link as Record<string, unknown>;
      if (Array.isArray(linkRecord.linkedKCs)) return link;
      // linkedKC（单数）曾在 rules 里被写错，历史/漂移模型仍可能输出；与 kcIds 等同级归一。
      const alias = Array.isArray(linkRecord.linkedKC) ? linkRecord.linkedKC
        : Array.isArray(linkRecord.kcIds) ? linkRecord.kcIds
        : Array.isArray(linkRecord.linkedKcIds) ? linkRecord.linkedKcIds
        : Array.isArray(linkRecord.kcs) ? linkRecord.kcs
        : null;
      return alias ? { ...linkRecord, linkedKCs: alias } : link;
    });
  }

  // 2026-12-02 双向引用收口：
  // 1) 过滤 taskKcLinks[].linkedKCs 里未在 conceptKcs（及前序阶段 existingKcs）定义的悬空 kcId；
  // 2) 当 taskKcLinks 存在有效链接时，按「linkedKCs + 上游 prerequisiteKCs 闭包」裁剪孤岛 KC，
  //    避免未关联任务的节点流入知识图谱造成“图谱与路径两张皮”。
  const reusedExistingIds = new Set<string>();
  if (Array.isArray(out.conceptKcs) && Array.isArray(out.taskKcLinks)) {
    const definedKcs = new Map<string, string[]>();
    for (const item of out.conceptKcs as unknown[]) {
      const itemRecord = item && typeof item === 'object' ? item as { kcs?: unknown } : null;
      for (const kc of itemRecord && Array.isArray(itemRecord.kcs) ? itemRecord.kcs as unknown[] : []) {
        if (!kc || typeof kc !== 'object' || typeof (kc as { kcId?: unknown }).kcId !== 'string') continue;
        const kcRecord = kc as { kcId: string; prerequisiteKCs?: unknown };
        const id = kcRecord.kcId.trim();
        if (!id) continue;
        const prereqs = normalizePrereqIds(kcRecord.prerequisiteKCs).ids;
        definedKcs.set(id, prereqs);
        for (const pre of prereqs) {
          if (existingKcMap.has(pre)) reusedExistingIds.add(pre);
        }
      }
    }

    const activeSeeds = new Set<string>();
    if (definedKcs.size > 0 || existingKcMap.size > 0) {
      out.taskKcLinks = (out.taskKcLinks as unknown[]).map((link: unknown) => {
        if (!link || typeof link !== 'object') return link;
        const linkRecord = link as { linkedKCs?: unknown };
        if (!Array.isArray(linkRecord.linkedKCs)) return link;
        const validIds = linkRecord.linkedKCs
          .filter((id: unknown): id is string => typeof id === 'string' && (definedKcs.has(id.trim()) || existingKcMap.has(id.trim())))
          .map((id: string) => id.trim());
        for (const id of validIds) {
          activeSeeds.add(id);
          if (existingKcMap.has(id)) reusedExistingIds.add(id);
        }
        return { ...(link as Record<string, unknown>), linkedKCs: validIds };
      });
    }

    if (activeSeeds.size > 0) {
      const closure = new Set<string>();
      const queue = [...activeSeeds];
      while (queue.length > 0) {
        const cur = queue.pop()!;
        if (closure.has(cur)) continue;
        closure.add(cur);
        for (const pre of definedKcs.get(cur) ?? []) {
          if (definedKcs.has(pre) && !closure.has(pre)) queue.push(pre);
        }
      }
      out.conceptKcs = (out.conceptKcs as unknown[]).map((item: unknown) => {
        if (!item || typeof item !== 'object' || !Array.isArray((item as { kcs?: unknown }).kcs)) return item;
        const itemRecord = item as { kcs: unknown[] };
        return {
          ...(item as Record<string, unknown>),
          kcs: itemRecord.kcs.filter((kc: unknown) => {
            if (!kc || typeof kc !== 'object') return false;
            const kcId = (kc as { kcId?: unknown }).kcId;
            return typeof kcId === 'string' && closure.has(kcId.trim());
          }),
        };
      });
    }
  }

  const reusedNodes = [...reusedExistingIds]
    .map((id) => existingKcMap.get(id))
    .filter((n): n is NormalizedExistingKc => Boolean(n))
    .map((n) => ({
      kcId: n.kcId,
      name: n.name,
      taxonomy: n.taxonomy,
      ...extrasFromExistingKc(n),
    }));
  const parsedRecord = asRecord(parsed);
  const legacyGraph = asRecord(parsedRecord.kcGraph);
  const legacyNodes = Array.isArray(legacyGraph.nodes) ? legacyGraph.nodes as unknown[] : [];
  const legacyEdges = Array.isArray(legacyGraph.edges) ? legacyGraph.edges as unknown[] : [];
  const mergedLegacyGraph: { nodes?: unknown[]; edges?: unknown[] } | null = reusedNodes.length > 0
    ? {
        nodes: [...legacyNodes, ...reusedNodes],
        edges: legacyEdges,
      }
    : (parsedRecord.kcGraph && typeof parsedRecord.kcGraph === 'object'
        ? parsedRecord.kcGraph as { nodes?: unknown[]; edges?: unknown[] }
        : null);
  const derived = deriveKcGraph(out.conceptKcs, mergedLegacyGraph);
  out.kcGraph = { nodes: derived.nodes, edges: derived.edges };
  return out as unknown as KcMapperCoercedOutput;
}

interface DerivedKcGraph {
  nodes: DerivedKcGraphNode[];
  edges: Array<{ from: string; to: string; relation: 'prerequisite' }>;
  /** 被 prerequisiteKCs 引用、但概念树里没有完整定义的 kcId（旧实现会静默丢边）。 */
  danglingKcIds: string[];
}

interface KcMapperGraph {
  nodes: DerivedKcGraph['nodes'];
  edges: DerivedKcGraph['edges'];
}

export interface KcMapperCoercedOutput {
  conceptKcs: KcMapperConceptRecord[];
  taskKcLinks: KcMapperTaskLinkRecord[];
  kcGraph: KcMapperGraph;
  [key: string]: unknown;
}

/**
 * 从 conceptKcs 派生 KC 依赖图（单一真相源：prerequisiteKCs 是子→父，派生成 from=前置→to=后继）。
 * 兼容旧载荷：模型若仍带 kcGraph，只把它当补充节点/边；方向仍按本函数的 from=前置解释。
 */
export function deriveKcGraph(
  conceptKcs: unknown,
  legacyGraph?: { nodes?: unknown[]; edges?: unknown[] } | null,
): DerivedKcGraph {
  const nodes = new Map<string, DerivedKcGraphNode>();
  const edgeKeys = new Set<string>();
  const edges: DerivedKcGraph['edges'] = [];
  const referenced = new Set<string>();

  const addNode = (kcId: string, name?: unknown, taxonomy?: unknown, extras?: Partial<DerivedKcGraphNode>) => {
    if (!kcId) return;
    const prev = nodes.get(kcId);
    const nextName = typeof name === 'string' && name.trim() ? name : prev?.name || kcId;
    const nextTax = typeof taxonomy === 'string' && taxonomy.trim() ? taxonomy : prev?.taxonomy || 'conceptual';
    nodes.set(kcId, { ...(prev ?? {}), ...(extras ?? {}), kcId, name: nextName, taxonomy: nextTax });
  };

  // P1：有效 truthCard 的投影进入派生节点（conceptId/shortLabel/claim/truthCardVersion）；
  // 完整 truthCard 只保留在 conceptKcs[].kcs[].truthCard（单一事实源，避免 remap 后两份不一致）。
  // 旧载荷无 truthCard 时返回空 extras，节点保持原三字段形状（兼容精确形状断言与旧下游）。
  const extrasFromTruthCard = (kcRecord: Record<string, unknown>, parentConceptId: string): Partial<DerivedKcGraphNode> => {
    const rawCard = kcRecord.truthCard;
    if (!rawCard || typeof rawCard !== 'object' || Array.isArray(rawCard)) return {};
    const kcId = trimmedText(kcRecord.kcId);
    const conceptId = parentConceptId || trimmedText((rawCard as { conceptId?: unknown }).conceptId);
    if (!kcId || !conceptId) return {};
    try {
      const card = normalizeTruthCard(rawCard, { conceptId, kcId });
      if (!card) return {};
      return {
        conceptId,
        shortLabel: trimmedText(kcRecord.shortLabel) || card.shortLabel,
        claim: card.claim,
        truthCardVersion: card.truthCardVersion,
      };
    } catch {
      return {};
    }
  };

  for (const item of Array.isArray(conceptKcs) ? conceptKcs as unknown[] : []) {
    const itemRecord = item && typeof item === 'object' ? item as { conceptId?: unknown; kcs?: unknown } : null;
    const parentConceptId = itemRecord ? trimmedText(itemRecord.conceptId) : '';
    for (const kc of itemRecord && Array.isArray(itemRecord.kcs) ? itemRecord.kcs as unknown[] : []) {
      if (!kc || typeof kc !== 'object') continue;
      const kcRecord = kc as { kcId?: unknown; name?: unknown; taxonomy?: unknown } & Record<string, unknown>;
      if (typeof kcRecord.kcId !== 'string') continue;
      const extras = extrasFromTruthCard(kcRecord, parentConceptId);
      addNode(kcRecord.kcId, kcRecord.name, kcRecord.taxonomy, Object.keys(extras).length > 0 ? extras : undefined);
    }
  }
  // 旧载荷补充节点（只补 kcId 已知、概念树里没定义的）
  for (const raw of Array.isArray(legacyGraph?.nodes) ? legacyGraph.nodes : []) {
    const node = typeof raw === 'string' ? { kcId: raw } : raw;
    if (!node || typeof node !== 'object') continue;
    const n = node as { kcId?: unknown; name?: unknown; taxonomy?: unknown } & Record<string, unknown>;
    if (typeof n.kcId !== 'string') continue;
    if (nodes.has(n.kcId)) continue;
    // 旧载荷节点通常只有三字段；若带 P1 扩展（如 existingKcs 复用节点）则原样保留有效部分。
    const extras: Partial<DerivedKcGraphNode> = {};
    if (n.truthCard && typeof n.truthCard === 'object' && !Array.isArray(n.truthCard)) {
      Object.assign(extras, extrasFromTruthCard(n, trimmedText(n.conceptId)));
    } else {
      const conceptId = trimmedText(n.conceptId);
      const shortLabel = trimmedText(n.shortLabel);
      const claim = trimmedText(n.claim);
      const truthCardVersion = trimmedText(n.truthCardVersion);
      if (conceptId) extras.conceptId = conceptId;
      if (shortLabel) extras.shortLabel = shortLabel;
      if (claim) extras.claim = claim;
      if (truthCardVersion) extras.truthCardVersion = truthCardVersion;
    }
    addNode(n.kcId, n.name, n.taxonomy, Object.keys(extras).length > 0 ? extras : undefined);
  }

  for (const item of Array.isArray(conceptKcs) ? conceptKcs as unknown[] : []) {
    const itemRecord = item && typeof item === 'object' ? item as { kcs?: unknown } : null;
    for (const kc of itemRecord && Array.isArray(itemRecord.kcs) ? itemRecord.kcs as unknown[] : []) {
      if (!kc || typeof kc !== 'object') continue;
      const kcRecord = kc as { kcId?: unknown; prerequisiteKCs?: unknown };
      if (typeof kcRecord.kcId !== 'string') continue;
      const { ids: prereqIds } = normalizePrereqIds(kcRecord.prerequisiteKCs);
      for (const from of prereqIds) {
        if (!from || from === kcRecord.kcId) continue;
        referenced.add(from);
        const key = `${from}->${kcRecord.kcId}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        edges.push({ from, to: kcRecord.kcId, relation: 'prerequisite' });
      }
    }
  }
  // 旧载荷边：两端已定义才并入（方向沿用 from=前置）
  for (const raw of Array.isArray(legacyGraph?.edges) ? legacyGraph.edges : []) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as { from?: unknown; to?: unknown };
    const from = typeof e.from === 'string' ? e.from : '';
    const to = typeof e.to === 'string' ? e.to : '';
    if (!from || !to || from === to) continue;
    const key = `${from}->${to}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    edges.push({ from, to, relation: 'prerequisite' });
  }

  const danglingKcIds = [...new Set([
    ...[...referenced].filter((id) => !nodes.has(id)),
    ...edges.flatMap((e) => [e.from, e.to]).filter((id) => !nodes.has(id)),
  ])];
  return {
    nodes: [...nodes.values()],
    // 悬空端点的边不落图：下游 materialize 会静默 skip，这里提前过滤并留审计
    edges: edges.filter((e) => nodes.has(e.from) && nodes.has(e.to)),
    danglingKcIds,
  };
}

/**
 * KC 粒度控制（警告级审计，不阻断）：
 * - 每个 coreConcept 的 KC 数：原则 1-3；法条清单/多流派并列允许到 4（上限 4，与提示词口径一致）
 * - 每个 subtask 应关联 ≥1 个 KC（path-kc-mapping.yaml rule 36）
 * 不足时记录 warning 供审计，不打断路径生成（与 hub 复用同理，避免打回破坏生产）。
 */
export function auditKcGranularity(parsed: unknown, input: unknown): string[] {
  const warnings: string[] = [];
  const parsedRecord = asRecord(parsed);
  const inputRecord = asRecord(input);
  const conceptKcs = Array.isArray(parsedRecord.conceptKcs) ? parsedRecord.conceptKcs as unknown[] : [];
  const taskKcLinks = Array.isArray(parsedRecord.taskKcLinks) ? parsedRecord.taskKcLinks as unknown[] : [];

  // 对象形前置引用（{ kcId }）：coerce 已归一化，这里兜底告警——直接调用 audit/derive 的
  // 调用方仍可能传原始形态，不能让它在归一化之前被静默吞掉。
  let objectShapedPrereqs = 0;
  for (const item of conceptKcs) {
    if (!item || typeof item !== 'object') continue;
    const itemRecord = item as { kcs?: unknown };
    if (!Array.isArray(itemRecord.kcs)) continue;
    for (const kc of itemRecord.kcs as unknown[]) {
      if (!kc || typeof kc !== 'object') continue;
      const kcRecord = kc as { prerequisiteKCs?: unknown };
      if (!Array.isArray(kcRecord.prerequisiteKCs)) continue;
      objectShapedPrereqs += kcRecord.prerequisiteKCs.filter((p: unknown) => p && typeof p === 'object').length;
    }
  }
  if (objectShapedPrereqs > 0) {
    warnings.push(`KC_PREREQ_SHAPE_OBJECT(count=${objectShapedPrereqs})`);
  }

  // 悬空前置：被 prerequisiteKCs 引用、但 conceptKcs 里没有完整定义的 kcId。
  // 旧实现只在物化时静默 skip，等于把依赖边悄悄丢掉；这里显式告警。
  const { danglingKcIds } = deriveKcGraph(conceptKcs);
  if (danglingKcIds.length > 0) {
    warnings.push(`KC_DANGLING_PREREQ(ids=${danglingKcIds.slice(0, 8).join(',')})`);
  }

  // P1 truthCard 覆盖审计（警告级）：无效 truthCard 已在 coerce 中丢弃并告警；这里统计
  // 归一后仍缺 truthCard 的 KC（旧路径兼容，不阻断；新契约要求 100% 覆盖）。
  const missingTruthCardIds: string[] = [];
  for (const item of conceptKcs) {
    if (!item || typeof item !== 'object') continue;
    const itemRecord = item as { kcs?: unknown };
    if (!Array.isArray(itemRecord.kcs)) continue;
    for (const kc of itemRecord.kcs as unknown[]) {
      if (!kc || typeof kc !== 'object') continue;
      const kcRecord = kc as { kcId?: unknown; truthCard?: unknown };
      const card = kcRecord.truthCard;
      if (!card || typeof card !== 'object' || Array.isArray(card)) {
        missingTruthCardIds.push(trimmedText(kcRecord.kcId) || '(unknown)');
      }
    }
  }
  if (missingTruthCardIds.length > 0) {
    warnings.push(`KC_TRUTH_CARD_MISSING(count=${missingTruthCardIds.length}, ids=${missingTruthCardIds.slice(0, 8).join(',')})`);
  }

  // 每个 coreConcept 的 KC 数
  const cognitiveCore = asRecord(inputRecord.cognitiveCore);
  const concepts = Array.isArray(cognitiveCore.coreConcepts)
    ? cognitiveCore.coreConcepts as unknown[]
    : [];
  const kcByConcept = new Map<unknown, number>();
  let totalKcs = 0;
  for (const item of conceptKcs) {
    if (!item || typeof item !== 'object') continue;
    const itemRecord = item as { conceptId?: unknown; kcs?: unknown };
    const conceptId = itemRecord.conceptId;
    const kcs = Array.isArray(itemRecord.kcs) ? itemRecord.kcs.filter(Boolean) : [];
    kcByConcept.set(conceptId, kcs.length);
    totalKcs += kcs.length;
  }
  for (const concept of concepts) {
    if (!concept || typeof concept !== 'object') continue;
    const conceptRecord = concept as { id?: unknown };
    const count = kcByConcept.get(conceptRecord.id) ?? 0;
    if (count < 1 || count > 4) {
      warnings.push(`KC_GRANULARITY_OUT_OF_RANGE(concept=${String(conceptRecord.id)}, kcCount=${count}, expected 1-4)`);
    }
  }
  if (totalKcs > 16) {
    warnings.push(`KC_TOTAL_OVER_BUDGET(totalKcs=${totalKcs}, recommended <=16)`);
  }

  // 每个 subtask 关联 ≥1 KC（2026-11-19：优先按 taskKey 对齐；标题只作无 key 时的回退，
  // 同阶段同名任务不会再把另一条 link 当成自己的关联）
  const subtasks = Array.isArray(inputRecord.subtasks) ? inputRecord.subtasks as unknown[] : [];
  const linkedTaskTitles = new Set<string>();
  const linkedTaskKeys = new Set<string>();
  for (const link of taskKcLinks) {
    if (!link || typeof link !== 'object') continue;
    const linkRecord = link as { taskTitle?: unknown; taskKey?: unknown };
    const title = typeof linkRecord.taskTitle === 'string' ? linkRecord.taskTitle : null;
    const taskKey = typeof linkRecord.taskKey === 'string' ? linkRecord.taskKey : null;
    if (title) linkedTaskTitles.add(title);
    if (taskKey) linkedTaskKeys.add(taskKey);
  }
  for (const task of subtasks) {
    if (!task || typeof task !== 'object') continue;
    const taskRecord = task as { title?: unknown; taskKey?: unknown };
    const title = typeof taskRecord.title === 'string' ? taskRecord.title : null;
    const taskKey = typeof taskRecord.taskKey === 'string' ? taskRecord.taskKey : null;
    const linked = taskKey
      ? linkedTaskKeys.has(taskKey)
      : (title ? linkedTaskTitles.has(title) : false);
    if (!linked) {
      const label = taskKey ? `taskKey=${taskKey.slice(0, 24)}` : `task=${(title || '').slice(0, 20)}`;
      warnings.push(`KC_TASK_UNLINKED(${label}, linkedKCs 缺失)`);
    }
  }

  return warnings;
}

export interface KcMapperInput {
  cognitiveCore?: unknown;
  milestones?: unknown;
  subtasks?: unknown;
  prerequisiteTree?: unknown;
  existingKcs?: unknown;
  /** 学习者已采纳的课堂补充发现（A10 learner 版；可选项；不改变旧调用行为）。 */
  candidateKcs?: unknown;
  [key: string]: unknown;
}

export interface KcMapperOutput {
  conceptKcs: KcMapperConceptRecord[];
  taskKcLinks: KcMapperTaskLinkRecord[];
  kcGraph: KcMapperGraph;
}

export interface KcMapperNormalizeOptions {
  existingKcs?: ExistingKcRecord[] | null;
  input?: unknown;
}

/**
 * path-kc-mapping 产物归一（normalizeOutput 与测试共用）：
 * - 别名归一（linkedKC→linkedKCs、prerequisiteKCs 对象形→字符串）；
 * - truthCard 归一：conceptId/kcId 以父组/KC 为准，无效直接丢弃（不阻断），缺失保持兼容；
 * - kcGraph 从 conceptKcs 派生，并把有效 truthCard 的版本/身份带到节点；
 * - 粒度与 truthCard 覆盖审计只打 warning，不作为失败条件。
 */
export function normalizeKcMapperOutput(
  parsed: unknown,
  optionsOrExisting: KcMapperNormalizeOptions | ExistingKcRecord[] | null = {},
): KcMapperOutput {
  // 兼容两种调用：normalizeKcMapperOutput(parsed, { existingKcs, input }) 与 normalizeKcMapperOutput(parsed, existingKcs)。
  const options: KcMapperNormalizeOptions = Array.isArray(optionsOrExisting)
    ? { existingKcs: optionsOrExisting }
    : (optionsOrExisting ?? {});
  const normalized = coerceKcMapperParsed(parsed, options.existingKcs ?? null);
  const conceptKcs = Array.isArray(normalized?.conceptKcs) ? normalized.conceptKcs : [];
  const taskKcLinks = Array.isArray(normalized?.taskKcLinks) ? normalized.taskKcLinks : [];
  const auditWarnings = auditKcGranularity(normalized, options.input ?? {});
  if (auditWarnings.length > 0) {
    logger.warn('[path-kc-mapping] KC 审计告警（粒度 / truthCard / 关联）', { warnings: auditWarnings });
  }
  return {
    conceptKcs,
    taskKcLinks,
    kcGraph: normalized?.kcGraph || { nodes: [], edges: [] },
  };
}

function toExistingKcList(value: unknown): ExistingKcRecord[] | null {
  return Array.isArray(value) ? value as ExistingKcRecord[] : null;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}

export async function kcMapper(input: KcMapperInput): Promise<SkillExecutionResult<KcMapperOutput>> {
  try {
    const result = await callPrompt<KcMapperInput, KcMapperOutput>({
      agentId: 'skill:path-kc-mapping',
      defaultSystemPrompt: KC_MAPPER_PROMPT,
      requireActivePrompt: true,
      caller: { skillId: 'path-kc-mapping' },
      buildUserPayload: (payload) => ({
        cognitiveCore: payload.cognitiveCore,
        milestones: payload.milestones || [],
        subtasks: payload.subtasks || [],
        prerequisiteTree: payload.prerequisiteTree || null,
        ...(Array.isArray(payload.existingKcs) && payload.existingKcs.length > 0
          ? { existingKcs: payload.existingKcs }
          : {}),
        ...(Array.isArray(payload.candidateKcs) && payload.candidateKcs.length > 0
          ? { candidateKcs: payload.candidateKcs }
          : {}),
      }),
      normalizeOutput: (parsed) => {
        // 落库前同样走契约归一：否则校验通过、落库的却仍是别名字段（kcIds / type 形态），
        // 下游按 linkedKCs / relation 读取会静默读空（2026-09-22 实测）。
        return normalizeKcMapperOutput(parsed, {
          existingKcs: toExistingKcList(input?.existingKcs),
          input,
        });
      },
      validateParsedOutput: (parsed) => validateKcMapperOutput(parsed),
      // 契约校验前的等价变体归一（见 coerceKcMapperParsed 头注：kcIds 别名 / kcGraph 补全）
      coerceParsedForContract: (parsed) => coerceKcMapperParsed(parsed, toExistingKcList(input?.existingKcs)),
      mapEnvelope: (output, _input, runtimeContract) => adaptToRuntimeEnvelope({
        contract: runtimeContract,
        artifact: output,
        phase: 'kc-mapped',
        status: 'succeeded',
        isTerminal: true,
        nextAction: null,
        nextState: null,
      }),
      retryStrategy: {
        maxAttempts: 2,
        // 重试必须带上失败反馈：2026-09-22 诊断——path-kc-mapping 此前只有 maxAttempts 而缺本回调，
        // 重试时不告知模型上次哪里不合规，弱模型/漂移模型会原样再犯；对齐 teaching-turn/goal-conversation 的既有做法。
        onValidationFail: ({ failureReason }) =>
          `上一次输出未通过结构化校验，原因：${failureReason || '输出不是合法 JSON 对象'}。`
          + '请直接输出且只输出一个 JSON 对象，不要输出任何解释、标题、markdown 标题或代码块围栏。'
          + '对象必须包含顶层字段 conceptKcs（数组，每项 { conceptId, kcs: [{ kcId, name, shortLabel, taxonomy, prerequisiteKCs, truthCard }] }），'
          + '每个 KC 必须带合法 truthCard JSON 对象（schema=truthCard/v1、truthCardVersion=truthCard/v1@YYYY-MM-DD.N、conceptId/kcId 与父级对齐、sourceStatus 默认 draft、reviewedBy 默认 null）；'
          + '并可包含 taskKcLinks；字段名必须与约定完全一致，不要自创字段、不要返回讲解文字。',
      },
    }, input);

    if (!result.success || !result.output) throw new Error(result.error?.message || 'KC_MAPPER_FAILED');
    return { success: true, output: result.output, duration: result.debug.durationMs };
  } catch (error: unknown) {
    return { success: false, error: { code: 'KC_MAPPER_FAILED', message: getErrorMessage(error, 'Unknown error') }, duration: 0 };
  }
}

export default kcMapper;
