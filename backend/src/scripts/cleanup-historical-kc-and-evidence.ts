/**
 * 一次性/幂等历史数据清理脚本（2026-12-02）：
 *   Part A：清理历史 KC / 概念图残留（解决“图谱与路径两张皮”的历史脏数据）
 *     1) 删除指向已不存在路径、或 kcId 不在该路径当前活跃 kcAnnotation 里的 `concept_aliases`（`kc:<pathId>:<kcId>`）；
 *     2) 删除指向已不存在路径、或端点不在该路径当前活跃 kcAnnotation/cognitiveCore 里的 `concept_edges`（`scope='path'`）；
 *     3) 清理孤儿 `concepts`：指向已删除路径，或清理后不再有任何 `concept_edges` 的 `level='kc'` 概念：
 *        - 若无任何 `memory_traces` / `misconception_ledger` / 剩余边引用 → 删除（含剩余别名）；
 *        - 若有记忆或误解引用 → 保留概念行但清空 `originPathId = null`，绝不误删用户记忆资产。
 *   Part B：回填历史 `learner_evidence` 的 provenance 契约字段（actorType / sourceType / scorerType / measurementType）。
 *
 * 用法：
 *   npx ts-node --transpile-only src/scripts/cleanup-historical-kc-and-evidence.ts           # 默认 --dry-run
 *   npx ts-node --transpile-only src/scripts/cleanup-historical-kc-and-evidence.ts --apply   # 真实落库
 */
import 'dotenv/config';
import prisma from '../config/database';
import { classifyActorType } from '../services/learner/evidence-provenance';

const applyMode = process.argv.includes('--apply');

function normLabel(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, '').toLowerCase() : '';
}

function parseJsonSafe(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

interface ActivePathKnowledge {
  userId: string;
  hasKcAnnotation: boolean;
  activeKcIds: Set<string>;
  activeLabels: Set<string>;
}

function extractActivePathKnowledge(
  userId: string,
  aiPromptTemplate: string | null,
): ActivePathKnowledge {
  const activeKcIds = new Set<string>();
  const activeLabels = new Set<string>();
  const tpl = parseJsonSafe(aiPromptTemplate);
  const core = (tpl?.cognitiveCore ?? tpl?.cognitiveDesign) as Record<string, unknown> | undefined;
  const coreConcepts = Array.isArray(core?.coreConcepts) ? core!.coreConcepts : [];
  for (const c of coreConcepts) {
    if (!c || typeof c !== 'object') continue;
    const n = normLabel((c as { name?: unknown }).name);
    if (n) activeLabels.add(n);
  }

  const kcAnn = tpl?.kcAnnotation as Record<string, unknown> | undefined;
  const hasKcAnnotation = Boolean(kcAnn && typeof kcAnn === 'object');
  if (hasKcAnnotation) {
    const conceptKcs = Array.isArray(kcAnn?.conceptKcs) ? kcAnn!.conceptKcs : [];
    const prereqMap = new Map<string, string[]>();
    const nameMap = new Map<string, string>();
    for (const item of conceptKcs) {
      if (!item || typeof item !== 'object') continue;
      const kcs = Array.isArray((item as { kcs?: unknown[] }).kcs) ? (item as { kcs: unknown[] }).kcs : [];
      for (const rawKc of kcs) {
        if (!rawKc || typeof rawKc !== 'object') continue;
        const kc = rawKc as { kcId?: unknown; name?: unknown; prerequisiteKCs?: unknown[] };
        const id = typeof kc.kcId === 'string' ? kc.kcId.trim() : '';
        const label = normLabel(kc.name);
        if (id && label) nameMap.set(id, label);
        if (id) {
          const prereqs = Array.isArray(kc.prerequisiteKCs)
            ? kc.prerequisiteKCs.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim())
            : [];
          prereqMap.set(id, prereqs);
        }
      }
    }
    const kcGraph = kcAnn?.kcGraph as { nodes?: unknown[]; edges?: unknown[] } | undefined;
    for (const rawNode of Array.isArray(kcGraph?.nodes) ? kcGraph!.nodes : []) {
      if (!rawNode || typeof rawNode !== 'object') continue;
      const node = rawNode as { kcId?: unknown; name?: unknown };
      const id = typeof node.kcId === 'string' ? node.kcId.trim() : '';
      const label = normLabel(node.name);
      if (id && label && !nameMap.has(id)) nameMap.set(id, label);
    }
    for (const rawEdge of Array.isArray(kcGraph?.edges) ? kcGraph!.edges : []) {
      if (!rawEdge || typeof rawEdge !== 'object') continue;
      const edge = rawEdge as { from?: unknown; to?: unknown };
      const from = typeof edge.from === 'string' ? edge.from.trim() : '';
      const to = typeof edge.to === 'string' ? edge.to.trim() : '';
      if (from && to) {
        const list = prereqMap.get(to) ?? [];
        if (!list.includes(from)) list.push(from);
        prereqMap.set(to, list);
      }
    }

    const taskKcLinks = Array.isArray(kcAnn?.taskKcLinks) ? kcAnn!.taskKcLinks : [];
    const seeds = new Set<string>();
    for (const rawLink of taskKcLinks) {
      if (!rawLink || typeof rawLink !== 'object') continue;
      const linked = Array.isArray((rawLink as { linkedKCs?: unknown[] }).linkedKCs)
        ? (rawLink as { linkedKCs: unknown[] }).linkedKCs
        : [];
      for (const id of linked) {
        if (typeof id === 'string' && id.trim()) seeds.add(id.trim());
      }
    }

    if (seeds.size > 0) {
      const queue = [...seeds];
      while (queue.length > 0) {
        const cur = queue.pop()!;
        if (activeKcIds.has(cur)) continue;
        activeKcIds.add(cur);
        const label = nameMap.get(cur);
        if (label) activeLabels.add(label);
        for (const pre of prereqMap.get(cur) ?? []) {
          if (!activeKcIds.has(pre)) queue.push(pre);
        }
      }
    } else {
      for (const [id, label] of nameMap.entries()) {
        activeKcIds.add(id);
        activeLabels.add(label);
      }
    }
  }

  return { userId, hasKcAnnotation, activeKcIds, activeLabels };
}

function inferHistoricalEvidenceProvenance(row: {
  evidenceType: string;
  eventId: string;
  payload: string;
}): { sourceType: string; scorerType: string; measurementType: string } {
  const payload = parseJsonSafe(row.payload);
  const et = row.evidenceType;

  if (et === 'review:completed') {
    const mode = typeof payload?.mode === 'string' ? payload.mode.trim() : '';
    const source = typeof payload?.source === 'string' ? payload.source.trim() : '';
    if (mode === 'retention-probe' || source === 'retention-probe' || row.eventId.startsWith('retention-probe:')) {
      return { sourceType: 'retention-probe', scorerType: 'code', measurementType: 'intervention' };
    }
    if (mode === 'simulation-recall' || source === 'simulation-recall' || row.eventId.startsWith('sim-recall:')) {
      return { sourceType: 'simulation-recall', scorerType: 'code', measurementType: 'scheduled-review' };
    }
    if (mode === 'tutor' || source === 'warmup-writeback') {
      return { sourceType: 'warmup', scorerType: 'model-state', measurementType: 'scheduled-review' };
    }
    return { sourceType: 'review', scorerType: 'model-state', measurementType: 'scheduled-review' };
  }
  if (et === 'retention:probe:result') {
    const judgedBy = typeof payload?.judgedBy === 'string' ? payload.judgedBy.trim() : 'code';
    return { sourceType: 'retention-probe', scorerType: judgedBy || 'code', measurementType: 'observation' };
  }
  if (et === 'checkpoint:result') {
    const judgedBy = typeof payload?.judgedBy === 'string' ? payload.judgedBy.trim() : 'code';
    return { sourceType: 'checkpoint', scorerType: judgedBy || 'code', measurementType: 'observation' };
  }
  if (et === 'checkpoint:attempt') {
    return { sourceType: 'checkpoint', scorerType: 'system', measurementType: 'process' };
  }
  if (et === 'anchor:result') {
    return { sourceType: 'anchor', scorerType: 'code', measurementType: 'observation' };
  }
  if (et === 'session:outcome') {
    return { sourceType: 'review', scorerType: 'model-state', measurementType: 'process' };
  }
  return { sourceType: 'event', scorerType: 'system', measurementType: 'process' };
}

async function main(): Promise<void> {
  console.log(`[cleanup] mode=${applyMode ? 'APPLY' : 'DRY-RUN'}`);

  // ── Part A: 历史 KC / 概念图残留清理 ──────────────────────────────────
  const paths = await prisma.learning_paths.findMany({
    select: { id: true, userId: true, aiPromptTemplate: true },
  });
  const activeByPath = new Map<string, ActivePathKnowledge>();
  for (const p of paths) {
    activeByPath.set(p.id, extractActivePathKnowledge(p.userId, p.aiPromptTemplate));
  }

  const allConcepts = await prisma.concepts.findMany({
    select: { id: true, userId: true, canonicalLabel: true, level: true, originPathId: true },
  });
  const conceptById = new Map(allConcepts.map((c) => [c.id, c]));

  // 1) 失效的 kc:<pathId>:<kcId> 别名
  const kcAliases = await prisma.concept_aliases.findMany({
    where: { aliasNorm: { startsWith: 'kc:' } },
    select: { id: true, aliasNorm: true },
  });
  const staleAliasIds: string[] = [];
  for (const alias of kcAliases) {
    const parts = alias.aliasNorm.split(':');
    if (parts.length < 3) continue;
    const pathId = parts[1]!;
    const kcId = parts.slice(2).join(':');
    const active = activeByPath.get(pathId);
    if (!active || (active.hasKcAnnotation && !active.activeKcIds.has(kcId))) {
      staleAliasIds.push(alias.id);
    }
  }

  // 2) 失效的 scope='path' 边
  const pathEdges = await prisma.concept_edges.findMany({
    where: { scope: 'path' },
    select: { id: true, pathId: true, fromConceptId: true, toConceptId: true },
  });
  const staleEdgeIds: string[] = [];
  const remainingEdgesByConcept = new Set<string>();
  const activePathWithRemainingEdges = new Set<string>();
  for (const edge of pathEdges) {
    const active = edge.pathId ? activeByPath.get(edge.pathId) : undefined;
    const fromLabel = normLabel(conceptById.get(edge.fromConceptId)?.canonicalLabel);
    const toLabel = normLabel(conceptById.get(edge.toConceptId)?.canonicalLabel);
    const isStale = !edge.pathId
      || !active
      || (active.hasKcAnnotation && (!active.activeLabels.has(fromLabel) || !active.activeLabels.has(toLabel)));
    if (isStale) {
      staleEdgeIds.push(edge.id);
    } else {
      remainingEdgesByConcept.add(edge.fromConceptId);
      remainingEdgesByConcept.add(edge.toConceptId);
      if (edge.pathId) activePathWithRemainingEdges.add(edge.pathId);
    }
  }

  // 也把 scope='user' 的边计入引用，避免跨路径边悬空
  const userEdges = await prisma.concept_edges.findMany({
    where: { scope: { not: 'path' } },
    select: { fromConceptId: true, toConceptId: true },
  });
  for (const edge of userEdges) {
    remainingEdgesByConcept.add(edge.fromConceptId);
    remainingEdgesByConcept.add(edge.toConceptId);
  }

  const [traceRefs, misconceptionRefs] = await Promise.all([
    prisma.memory_traces.findMany({ where: { conceptId: { not: null } }, select: { conceptId: true } }),
    prisma.misconception_ledger.findMany({ where: { conceptId: { not: null } }, select: { conceptId: true } }),
  ]);
  const protectedConceptIds = new Set<string>();
  for (const row of traceRefs) if (row.conceptId) protectedConceptIds.add(row.conceptId);
  for (const row of misconceptionRefs) if (row.conceptId) protectedConceptIds.add(row.conceptId);

  const deleteConceptIds: string[] = [];
  const detachOriginConceptIds: string[] = [];
  for (const c of allConcepts) {
    if (!c.originPathId) continue;
    const pathExists = activeByPath.has(c.originPathId);
    const isOrphanKc = c.level === 'kc' && !remainingEdgesByConcept.has(c.id);
    if (!pathExists || isOrphanKc) {
      if (!remainingEdgesByConcept.has(c.id) && !protectedConceptIds.has(c.id)) {
        deleteConceptIds.push(c.id);
      } else {
        detachOriginConceptIds.push(c.id);
      }
    }
  }

  // ── Part B: learner_evidence provenance 回填 ──────────────────────────
  const users = await prisma.users.findMany({
    select: { id: true, isVirtualLearner: true, email: true },
  });
  const actorByUserId = new Map(users.map((u) => [u.id, classifyActorType(u)]));

  const evidenceToBackfill = await prisma.learner_evidence.findMany({
    where: {
      OR: [
        { actorType: null },
        { sourceType: null },
        { scorerType: null },
        { measurementType: null },
      ],
    },
    select: {
      id: true,
      userId: true,
      evidenceType: true,
      eventId: true,
      payload: true,
      actorType: true,
      sourceType: true,
      scorerType: true,
      measurementType: true,
    },
  });

  console.log(JSON.stringify({
    mode: applyMode ? 'apply' : 'dry-run',
    partA_kcGraph: {
      totalPaths: paths.length,
      staleKcAliases: staleAliasIds.length,
      stalePathEdges: staleEdgeIds.length,
      orphanConceptsToDelete: deleteConceptIds.length,
      conceptsToDetachOriginPath: detachOriginConceptIds.length,
    },
    partB_evidenceProvenance: {
      rowsToBackfill: evidenceToBackfill.length,
    },
  }, null, 2));

  if (!applyMode) return;

  if (staleAliasIds.length > 0) {
    await prisma.concept_aliases.deleteMany({ where: { id: { in: staleAliasIds } } });
  }
  if (staleEdgeIds.length > 0) {
    await prisma.concept_edges.deleteMany({ where: { id: { in: staleEdgeIds } } });
  }
  if (deleteConceptIds.length > 0) {
    await prisma.concept_aliases.deleteMany({ where: { conceptId: { in: deleteConceptIds } } });
    await prisma.concepts.deleteMany({ where: { id: { in: deleteConceptIds } } });
  }
  if (detachOriginConceptIds.length > 0) {
    await prisma.concepts.updateMany({
      where: { id: { in: detachOriginConceptIds } },
      data: { originPathId: null },
    });
  }

  for (const row of evidenceToBackfill) {
    const inferred = inferHistoricalEvidenceProvenance(row);
    const actorType = row.actorType ?? actorByUserId.get(row.userId) ?? 'human';
    await prisma.learner_evidence.update({
      where: { id: row.id },
      data: {
        actorType,
        sourceType: row.sourceType ?? inferred.sourceType,
        scorerType: row.scorerType ?? inferred.scorerType,
        measurementType: row.measurementType ?? inferred.measurementType,
      },
    });
  }

  console.log('[cleanup] APPLY 完成。');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
