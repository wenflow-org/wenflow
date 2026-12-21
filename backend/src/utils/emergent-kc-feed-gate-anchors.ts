/**
 * feed-gate A7 anchor 候选节点检索（2026-12-21 拆分自 emergent-kc-feed-gate-feed.ts，保持导出兼容）。
 * path/stage 收窄：stage 核心 KC → 路径图边邻接 → 其它路径边 → 其它 stage → 本路径概念；硬上限 30。
 * 只用 concepts.id / 外键 / concept_edges 图拓扑 / originPathId；不做任何 label 匹配或相似度。
 * 无 path（或路径域为空）时只用 user 级图边（scope='user'）端点；读取失败 best-effort 返回 []。
 */
import prisma from '../config/database';
import { logger } from './logger';
import type { EmergentFeedGateAnchorNode } from './emergent-kc-feed-gate';

/** anchor 候选节点上限（A7：从全用户 concepts 最多 120 收窄到 path/stage 相关的 ≤30 个）。 */
export const EMERGENT_FEED_GATE_ANCHOR_NODE_LIMIT = 30;
/** 每次读路径图边/概念的上限（防异常大图拖慢；正常路径远小于此）。 */
export const EMERGENT_FEED_GATE_ANCHOR_QUERY_LIMIT = 300;

/* ───────────────────────── A7：path/stage 收窄的 anchor 节点检索 ───────────────────────── */

export interface LoadEmergentFeedGateAnchorNodesOptions {
  pathId?: string | null;
  stageNumber?: number | null;
  /** 可选下调；硬上限 EMERGENT_FEED_GATE_ANCHOR_NODE_LIMIT（30）。 */
  maxNodes?: number;
}

function resolveAnchorNodeLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return EMERGENT_FEED_GATE_ANCHOR_NODE_LIMIT;
  return Math.max(1, Math.min(EMERGENT_FEED_GATE_ANCHOR_NODE_LIMIT, Math.floor(value)));
}

function uniqueConceptIds(values: unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const id = typeof value === 'string' ? value.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 路径域 anchor 概念 id：按身份/归属/图拓扑排序（不看 label 语义）：
 * 1) 目标 stage 的 milestone 概念 + 该 stage 子任务的 canonical conceptId（stage 核心 KC）；
 * 2) 路径图边（concept_edges：scope 由 pathId 限定、relation ∈ prerequisite/part_of）中与 stage 核心直接相邻的端点；
 * 3) 路径图边其余端点（同路径其他 stage 的关联概念）；
 * 4) 该路径其它 stage 的 milestone 概念；
 * 5) originPathId = 本路径的概念。
 * 全是 concepts.id / 外键 / graph edge 的精确身份关系，不做任何 label 匹配或相似度。
 */
async function loadPathScopedAnchorConceptIds(userId: string, pathId: string, stageNumber: number | null): Promise<string[]> {
  const [milestoneRows, edgeRows, originRows] = await Promise.all([
    prisma.milestones.findMany({
      where: { learningPathId: pathId },
      select: { id: true, stageNumber: true, conceptId: true },
      orderBy: { stageNumber: 'asc' },
      take: 100,
    }),
    prisma.concept_edges.findMany({
      where: { userId, pathId, relation: { in: ['prerequisite', 'part_of'] } },
      select: { fromConceptId: true, toConceptId: true },
      take: EMERGENT_FEED_GATE_ANCHOR_QUERY_LIMIT,
    }),
    prisma.concepts.findMany({
      where: { userId, originPathId: pathId },
      select: { id: true },
      take: 100,
    }),
  ]);
  const milestones = (Array.isArray(milestoneRows) ? milestoneRows : []) as Array<{ id?: unknown; stageNumber?: unknown; conceptId?: unknown }>;
  const stageMilestones = stageNumber === null
    ? []
    : milestones.filter((row) => Number(row.stageNumber) === stageNumber);
  const stageMilestoneIds = uniqueConceptIds(stageMilestones.map((row) => row.id));
  const stageCoreIds = uniqueConceptIds(stageMilestones.map((row) => row.conceptId));
  if (stageMilestoneIds.length > 0) {
    const stageSubtaskRows = await prisma.subtasks.findMany({
      where: { milestoneId: { in: stageMilestoneIds } },
      select: { conceptId: true },
      take: 100,
    });
    for (const row of (Array.isArray(stageSubtaskRows) ? stageSubtaskRows : []) as Array<{ conceptId?: unknown }>) {
      const id = typeof row?.conceptId === 'string' ? row.conceptId.trim() : '';
      if (id) stageCoreIds.push(id);
    }
  }
  const stageCoreSet = new Set(uniqueConceptIds(stageCoreIds));
  const stageNeighborIds: string[] = [];
  const otherEdgeIds: string[] = [];
  for (const edge of (Array.isArray(edgeRows) ? edgeRows : []) as Array<{ fromConceptId?: unknown; toConceptId?: unknown }>) {
    const from = typeof edge?.fromConceptId === 'string' ? edge.fromConceptId.trim() : '';
    const to = typeof edge?.toConceptId === 'string' ? edge.toConceptId.trim() : '';
    if (!from || !to) continue;
    if (stageCoreSet.has(from) || stageCoreSet.has(to)) {
      stageNeighborIds.push(from, to);
    } else {
      otherEdgeIds.push(from, to);
    }
  }
  const stageMilestoneIdSet = new Set(stageMilestoneIds);
  const otherMilestoneIds = milestones
    .filter((row) => {
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      return !id || !stageMilestoneIdSet.has(id);
    })
    .map((row) => row.conceptId);
  const originIds = ((Array.isArray(originRows) ? originRows : []) as Array<{ id?: unknown }>).map((row) => row?.id);
  return uniqueConceptIds([
    ...uniqueConceptIds(stageCoreIds),
    ...stageNeighborIds,
    ...otherEdgeIds,
    ...otherMilestoneIds,
    ...originIds,
  ]);
}

/** 无 path 作用域（或路径尚未物化任何节点）时的兜底：只用用户级图边（scope='user'）关联节点，仍 ≤30。 */
async function loadUserGraphAnchorConceptIds(userId: string): Promise<string[]> {
  const edgeRows = await prisma.concept_edges.findMany({
    where: { userId, scope: 'user', relation: { in: ['prerequisite', 'part_of'] } },
    select: { fromConceptId: true, toConceptId: true },
    take: EMERGENT_FEED_GATE_ANCHOR_QUERY_LIMIT,
  });
  const ids: unknown[] = [];
  for (const edge of (Array.isArray(edgeRows) ? edgeRows : []) as Array<{ fromConceptId?: unknown; toConceptId?: unknown }>) {
    ids.push(edge?.fromConceptId, edge?.toConceptId);
  }
  return uniqueConceptIds(ids);
}

/**
 * 供 gate 选择的现有概念节点（LLM 只能从 id 列表里选，代码不做 label 相似）：
 * A7：按 pathId/stageNumber 收窄（stage 核心 KC + 路径图边关联 + 路径 milestone/本路径概念），上限 30；
 * 不再读取「该用户全部 concepts 最多 120」。无 path 时退到用户级图边端点（仍 ≤30）。
 * 读取失败 best-effort 返回 []（gate 仍可判 keep/重复）。
 */
export async function loadEmergentFeedGateAnchorNodes(
  userId: string,
  options: LoadEmergentFeedGateAnchorNodesOptions = {},
): Promise<EmergentFeedGateAnchorNode[]> {
  const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!normalizedUserId) return [];
  try {
    const maxNodes = resolveAnchorNodeLimit(options.maxNodes);
    const pathId = typeof options.pathId === 'string' ? options.pathId.trim() : '';
    const stageNumber = typeof options.stageNumber === 'number' && Number.isFinite(options.stageNumber)
      ? Math.floor(options.stageNumber)
      : null;
    let orderedIds = pathId
      ? await loadPathScopedAnchorConceptIds(normalizedUserId, pathId, stageNumber)
      : [];
    if (orderedIds.length === 0) {
      orderedIds = await loadUserGraphAnchorConceptIds(normalizedUserId);
    }
    const cappedIds = uniqueConceptIds(orderedIds).slice(0, maxNodes);
    if (cappedIds.length === 0) return [];
    const conceptRows = await prisma.concepts.findMany({
      where: { userId: normalizedUserId, id: { in: cappedIds } },
      select: { id: true, canonicalLabel: true },
      take: cappedIds.length,
    });
    const labelById = new Map<string, string>();
    for (const row of (Array.isArray(conceptRows) ? conceptRows : []) as Array<{ id?: unknown; canonicalLabel?: unknown }>) {
      const id = typeof row?.id === 'string' ? row.id.trim() : '';
      const label = typeof row?.canonicalLabel === 'string' ? row.canonicalLabel.trim() : '';
      if (id && label && !labelById.has(id)) labelById.set(id, label);
    }
    const out: EmergentFeedGateAnchorNode[] = [];
    for (const id of cappedIds) {
      const label = labelById.get(id);
      if (label) out.push({ id, label });
    }
    return out;
  } catch (error) {
    logger.warn('[emergent-feed-gate] 读取 anchor 节点失败（best-effort，gate 用空节点列表）', { error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}
