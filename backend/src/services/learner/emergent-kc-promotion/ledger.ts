/**
 * 涌现候选升格账本（path-level 版本账本，模板只保留最近若干版）解析与纯函数 delta 合入。
 */
import type { TruthCardV1 } from '../../../core/truth-card';
import {
  EMERGENT_CANDIDATE_PROMOTION_SCHEMA,
  EMERGENT_KC_PROMOTION_LEDGER_SCHEMA,
  EMERGENT_KC_PROMOTION_TEMPLATE_KEY,
  asRecord,
  nonEmptyString,
  toIso,
  type EmergentCandidatePromotionRecord,
  type EmergentPromotionDelta,
  type EmergentPromotionLedger,
  type EmergentPromotionVersionSnapshot,
  type PromotedTaskKcLink,
} from './types';

export function parseEmergentCandidatePromotionRecord(payload: unknown): EmergentCandidatePromotionRecord | null {
  const record = asRecord(payload);
  if (!record) return null;
  if (record.schema !== EMERGENT_CANDIDATE_PROMOTION_SCHEMA) return null;
  const required = ['promotionId', 'candidateId', 'userId', 'pathId', 'eventId', 'reviewId', 'reviewerId', 'kcId', 'conceptId', 'name'];
  for (const key of required) {
    if (!nonEmptyString(record[key])) return null;
  }
  const truthCard = asRecord(record.truthCard);
  if (!truthCard) return null;
  const taskKcLinksRaw = Array.isArray(record.taskKcLinks) ? record.taskKcLinks as unknown[] : [];
  const taskKcLinks: PromotedTaskKcLink[] = [];
  for (const link of taskKcLinksRaw) {
    const linkRecord = asRecord(link);
    if (!linkRecord || !Array.isArray(linkRecord.linkedKCs)) continue;
    const linkedKCs = linkRecord.linkedKCs.filter((id): id is string => typeof id === 'string' && !!id.trim());
    if (linkedKCs.length === 0) continue;
    taskKcLinks.push({
      ...(nonEmptyString(linkRecord.taskKey) ? { taskKey: nonEmptyString(linkRecord.taskKey)! } : {}),
      ...(nonEmptyString(linkRecord.taskTitle) ? { taskTitle: nonEmptyString(linkRecord.taskTitle)! } : {}),
      ...(nonEmptyString(linkRecord.taskId) ? { taskId: nonEmptyString(linkRecord.taskId)! } : {}),
      linkedKCs,
    });
  }
  return {
    schema: EMERGENT_CANDIDATE_PROMOTION_SCHEMA,
    promotionId: nonEmptyString(record.promotionId)!,
    candidateId: nonEmptyString(record.candidateId)!,
    userId: nonEmptyString(record.userId)!,
    pathId: nonEmptyString(record.pathId)!,
    eventId: nonEmptyString(record.eventId)!,
    reviewId: nonEmptyString(record.reviewId)!,
    reviewerId: nonEmptyString(record.reviewerId)!,
    reviewedAt: toIso(record.reviewedAt) ?? '',
    kcId: nonEmptyString(record.kcId)!,
    conceptId: nonEmptyString(record.conceptId)!,
    name: nonEmptyString(record.name)!,
    shortLabel: nonEmptyString(record.shortLabel) ?? '',
    taxonomy: nonEmptyString(record.taxonomy) ?? 'conceptual',
    claim: nonEmptyString(record.claim) ?? '',
    truthCard: record.truthCard as TruthCardV1,
    prerequisiteKCs: Array.isArray(record.prerequisiteKCs)
      ? record.prerequisiteKCs.filter((id): id is string => typeof id === 'string' && !!id.trim())
      : [],
    taskKcLinks,
    promotedAt: toIso(record.promotedAt) ?? '',
    pathVersion: typeof record.pathVersion === 'number' && Number.isFinite(record.pathVersion) ? record.pathVersion : 0,
  };
}

export function parseTemplateJson(template: unknown): Record<string, unknown> {
  if (typeof template === 'string') {
    try {
      const parsed = JSON.parse(template) as unknown;
      return asRecord(parsed) ?? {};
    } catch {
      return {};
    }
  }
  return asRecord(template) ?? {};
}

/** 从 aiPromptTemplate 读升格版本账本；缺失/损坏 → null（调用方 fail-open，不发明记录）。 */
export function readEmergentPromotionLedger(template: unknown): EmergentPromotionLedger | null {
  const record = parseTemplateJson(template);
  const raw = asRecord(record[EMERGENT_KC_PROMOTION_TEMPLATE_KEY]);
  if (!raw) return null;
  if (raw.schema !== EMERGENT_KC_PROMOTION_LEDGER_SCHEMA) return null;
  const versionsRaw = Array.isArray(raw.versions) ? raw.versions as unknown[] : [];
  const versions: EmergentPromotionVersionSnapshot[] = [];
  for (const item of versionsRaw) {
    const v = asRecord(item);
    if (!v) continue;
    const version = typeof v.version === 'number' && Number.isFinite(v.version) ? v.version : null;
    if (version === null) continue;
    const delta = asRecord(v.delta);
    const promotions = Array.isArray(v.promotions)
      ? v.promotions.map(parseEmergentCandidatePromotionRecord).filter((p): p is EmergentCandidatePromotionRecord => !!p)
      : [];
    versions.push({
      version,
      createdAt: toIso(v.createdAt) ?? '',
      promotions,
      delta: {
        conceptKcs: Array.isArray(delta?.conceptKcs) ? delta.conceptKcs as EmergentPromotionDelta['conceptKcs'] : [],
        taskKcLinks: Array.isArray(delta?.taskKcLinks) ? delta.taskKcLinks as Array<Record<string, unknown>> : [],
        kcGraph: {
          nodes: Array.isArray(asRecord(delta?.kcGraph)?.nodes) ? asRecord(delta?.kcGraph)!.nodes as Array<Record<string, unknown>> : [],
          edges: Array.isArray(asRecord(delta?.kcGraph)?.edges) ? asRecord(delta?.kcGraph)!.edges as Array<Record<string, unknown>> : [],
        },
      },
    });
  }
  const version = typeof raw.version === 'number' && Number.isFinite(raw.version) ? raw.version : versions.length;
  return {
    schema: EMERGENT_KC_PROMOTION_LEDGER_SCHEMA,
    version,
    updatedAt: toIso(raw.updatedAt) ?? '',
    versions,
  };
}

export function collectAnnotationKcIds(annotation: Record<string, unknown> | null, ledger: EmergentPromotionLedger | null): Set<string> {
  const ids = new Set<string>();
  if (annotation) {
    for (const group of Array.isArray(annotation.conceptKcs) ? annotation.conceptKcs : []) {
      const groupRecord = asRecord(group);
      if (!groupRecord) continue;
      if (Array.isArray(groupRecord.kcs)) {
        for (const kc of groupRecord.kcs) {
          const kcId = nonEmptyString(asRecord(kc)?.kcId);
          if (kcId) ids.add(kcId);
        }
      } else {
        const kcId = nonEmptyString(groupRecord.kcId);
        if (kcId) ids.add(kcId);
      }
    }
    const nodes = asRecord(annotation.kcGraph)?.nodes;
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const kcId = nonEmptyString(asRecord(node)?.kcId);
      if (kcId) ids.add(kcId);
    }
  }
  for (const version of ledger?.versions ?? []) {
    for (const p of version.promotions) ids.add(p.kcId);
  }
  return ids;
}

export function collectAnnotationConceptIds(template: Record<string, unknown>, annotation: Record<string, unknown> | null): Set<string> {
  const ids = new Set<string>();
  if (annotation) {
    for (const group of Array.isArray(annotation.conceptKcs) ? annotation.conceptKcs : []) {
      const conceptId = nonEmptyString(asRecord(group)?.conceptId);
      if (conceptId) ids.add(conceptId);
    }
  }
  for (const key of ['cognitiveCore', 'cognitiveDesign'] as const) {
    const core = asRecord(template[key]);
    const concepts = Array.isArray(core?.coreConcepts) ? core!.coreConcepts as unknown[] : [];
    for (const concept of concepts) {
      const id = nonEmptyString(asRecord(concept)?.id);
      if (id) ids.add(id);
    }
  }
  return ids;
}

export function findExistingTaskLinkIndex(links: Array<Record<string, unknown>>, candidate: { taskId?: string; taskKey?: string; taskTitle?: string }): number {
  const taskId = nonEmptyString(candidate.taskId);
  if (taskId) {
    const idx = links.findIndex((link) => nonEmptyString(link.taskId) === taskId);
    if (idx >= 0) return idx;
  }
  const taskKey = nonEmptyString(candidate.taskKey);
  if (taskKey) {
    const idx = links.findIndex((link) => nonEmptyString(link.taskKey) === taskKey);
    if (idx >= 0) return idx;
  }
  const taskTitle = nonEmptyString(candidate.taskTitle);
  if (taskTitle) {
    const idx = links.findIndex((link) => nonEmptyString(link.taskTitle) === taskTitle);
    if (idx >= 0) return idx;
  }
  return -1;
}

function cloneAnnotation(base: Record<string, unknown>): {
  conceptKcs: Array<Record<string, unknown>>;
  taskKcLinks: Array<Record<string, unknown>>;
  kcGraph: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
} {
  const conceptKcs = (Array.isArray(base.conceptKcs) ? base.conceptKcs as unknown[] : []).map((group) => {
    const groupRecord = asRecord(group) ?? {};
    if (Array.isArray(groupRecord.kcs)) {
      return { ...groupRecord, kcs: (groupRecord.kcs as unknown[]).map((kc) => ({ ...(asRecord(kc) ?? {}) })) };
    }
    return { ...groupRecord };
  });
  const taskKcLinks = (Array.isArray(base.taskKcLinks) ? base.taskKcLinks as unknown[] : []).map((link) => {
    const linkRecord = asRecord(link) ?? {};
    return {
      ...linkRecord,
      ...(Array.isArray(linkRecord.linkedKCs) ? { linkedKCs: [...linkRecord.linkedKCs] } : {}),
    };
  });
  const graph = asRecord(base.kcGraph) ?? {};
  const nodes = (Array.isArray(graph.nodes) ? graph.nodes as unknown[] : []).map((node) => ({ ...(asRecord(node) ?? {}) }));
  const edges = (Array.isArray(graph.edges) ? graph.edges as unknown[] : []).map((edge) => ({ ...(asRecord(edge) ?? {}) }));
  return { conceptKcs, taskKcLinks, kcGraph: { nodes, edges } };
}

/**
 * 纯函数：把升格账本里的所有 delta 依版本顺序合入一个 kcAnnotation 副本。
 * - conceptKcs：按 conceptId 合并；kcId 已存在则跳过（不覆盖既有 KC / 幂等）；
 * - taskKcLinks：按 taskId → taskKey → taskTitle 找既有链接并并集 linkedKCs；无匹配才追加；
 * - kcGraph：节点按 kcId、边按 from/to/relation 去重追加；
 * - 不修改入参；不重写原有 byStage 快照（新版本应由调用方决定是否标注阶段归属）。
 */
export function applyEmergentPromotionLedgerToKcAnnotation(
  baseAnnotation: unknown,
  ledger: EmergentPromotionLedger | null | undefined,
): Record<string, unknown> {
  const base = asRecord(baseAnnotation) ?? {};
  const cloned = cloneAnnotation(base);
  if (!ledger || !Array.isArray(ledger.versions)) return { ...base, ...cloned };
  for (const version of ledger.versions) {
    const delta = version?.delta;
    if (!delta) continue;
    for (const group of Array.isArray(delta.conceptKcs) ? delta.conceptKcs : []) {
      const groupRecord = asRecord(group);
      if (!groupRecord) continue;
      const conceptId = nonEmptyString(groupRecord.conceptId);
      const kcs = Array.isArray(groupRecord.kcs) ? groupRecord.kcs as unknown[] : [];
      if (!conceptId || kcs.length === 0) continue;
      let target = cloned.conceptKcs.find((g) => nonEmptyString(g.conceptId) === conceptId);
      if (!target) {
        target = { conceptId, kcs: [] };
        cloned.conceptKcs.push(target);
      }
      if (!Array.isArray(target.kcs)) target.kcs = [];
      const targetKcs = target.kcs as Array<Record<string, unknown>>;
      for (const kc of kcs) {
        const kcRecord = asRecord(kc);
        const kcId = nonEmptyString(kcRecord?.kcId);
        if (!kcRecord || !kcId) continue;
        if (targetKcs.some((existing) => nonEmptyString(existing.kcId) === kcId)) continue;
        targetKcs.push({ ...kcRecord });
      }
    }
    for (const rawLink of Array.isArray(delta.taskKcLinks) ? delta.taskKcLinks : []) {
      const link = asRecord(rawLink);
      if (!link || !Array.isArray(link.linkedKCs)) continue;
      const linkedKCs = (link.linkedKCs as unknown[]).map((id) => nonEmptyString(id)).filter((id): id is string => !!id);
      if (linkedKCs.length === 0) continue;
      const idx = findExistingTaskLinkIndex(cloned.taskKcLinks, {
        taskId: nonEmptyString(link.taskId) ?? undefined,
        taskKey: nonEmptyString(link.taskKey) ?? undefined,
        taskTitle: nonEmptyString(link.taskTitle) ?? undefined,
      });
      if (idx >= 0) {
        const existing = cloned.taskKcLinks[idx];
        const existingLinks = Array.isArray(existing.linkedKCs) ? existing.linkedKCs as string[] : [];
        existing.linkedKCs = Array.from(new Set([...existingLinks, ...linkedKCs]));
      } else {
        cloned.taskKcLinks.push({ ...link, linkedKCs: [...linkedKCs] });
      }
    }
    const deltaGraph = delta.kcGraph;
    for (const node of Array.isArray(deltaGraph?.nodes) ? deltaGraph.nodes : []) {
      const nodeRecord = asRecord(node);
      const kcId = nonEmptyString(nodeRecord?.kcId);
      if (!nodeRecord || !kcId) continue;
      if (cloned.kcGraph.nodes.some((existing) => nonEmptyString(existing.kcId) === kcId)) continue;
      cloned.kcGraph.nodes.push({ ...nodeRecord });
    }
    for (const edge of Array.isArray(deltaGraph?.edges) ? deltaGraph.edges : []) {
      const edgeRecord = asRecord(edge);
      if (!edgeRecord) continue;
      const from = nonEmptyString(edgeRecord.from);
      const to = nonEmptyString(edgeRecord.to);
      if (!from || !to) continue;
      const relation = nonEmptyString(edgeRecord.relation) ?? 'prerequisite';
      const exists = cloned.kcGraph.edges.some((existing) =>
        nonEmptyString(existing.from) === from
        && nonEmptyString(existing.to) === to
        && (nonEmptyString(existing.relation) ?? 'prerequisite') === relation);
      if (!exists) cloned.kcGraph.edges.push({ ...edgeRecord, from, to, relation });
    }
  }
  return { ...base, ...cloned };
}

/** 模板读侧 helper：返回「下一次路径版本」应采用的 kcAnnotation（纯函数，不落库）。 */
export function resolveNextKcAnnotationFromTemplate(template: unknown): Record<string, unknown> | null {
  const parsed = parseTemplateJson(template);
  const annotation = asRecord(parsed.kcAnnotation);
  if (!annotation) return null;
  const ledger = readEmergentPromotionLedger(parsed);
  if (!ledger || ledger.versions.length === 0) return annotation;
  return applyEmergentPromotionLedgerToKcAnnotation(annotation, ledger);
}
