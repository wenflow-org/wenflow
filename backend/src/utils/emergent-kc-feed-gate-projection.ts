/**
 * feed-gate A8 决策读投影（2026-12-21 拆分自 emergent-kc-feed-gate-feed.ts，保持导出兼容）。
 * 只读既有 `kc:emergent-feed-gate-run` 账本，按 candidateId 投影最新成功 run 的 keep/duplicateOf/anchorNodeId；
 * 不新增写入、不改候选 payload、不改写 label/claim/quote；乱码/ok=false/非本 schema/非法枚举跳过。
 */
import prisma from '../config/database';
import type { EmergentFeedGateNovelty, EmergentFeedGateRelevance } from './emergent-kc-feed-gate';
import {
  EMERGENT_FEED_GATE_PROJECTION_SCHEMA,
  EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
  EMERGENT_KC_FEED_GATE_RUN_SCHEMA,
  type EmergentFeedGateMode,
} from './emergent-kc-feed-gate-shared';

/* ───────────────────────── A8：gate 决策读投影（复用 gate-run 账本，不新增写入） ───────────────────────── */

export interface EmergentFeedGateCandidateProjection {
  schema: typeof EMERGENT_FEED_GATE_PROJECTION_SCHEMA;
  gateRunId: string;
  mode: EmergentFeedGateMode;
  applied: boolean;
  targetKind: 'stage' | 'lesson';
  stageNumber: number | null;
  pathId: string | null;
  keep: boolean;
  relevance: EmergentFeedGateRelevance;
  novelty: EmergentFeedGateNovelty;
  duplicateOf: string | null;
  anchorNodeId: string | null;
  rationale: string | null;
  confidence: number | null;
  decidedAt: string;
}

const GATE_RELEVANCE_VALUES = new Set<string>(['next_stage', 'next_lesson', 'low']);
const GATE_NOVELTY_VALUES = new Set<string>(['novel', 'partial', 'already_covered']);

function parseGateRunPayload(payload: unknown): Record<string, unknown> | null {
  try {
    const record = typeof payload === 'string' ? JSON.parse(payload) as unknown : payload;
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
    return record as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * 读取某用户（���选 pathId）最近若干条成功的 gate-run 账本，按 candidateId 投影出最新决策：
 * keep / duplicateOf / anchorNodeId / relevance / novelty（+ gateRunId/mode/applied/decidedAt 供审计）。
 * - 只读既有 `kc:emergent-feed-gate-run` 行，不写库、不改候选 payload、不改写 label/claim/quote；
 * - 最新一条成功 run（ok=true）里出现过的 candidateId 以该 run 为准；旧的决策仅在该 candidate 之后没再被决策时保留；
 * - 乱码/非本 schema/ok!=true/非法枚举的行跳过（不抛错）；DB 错误交给调用方 best-effort 处理。
 */
export async function loadLatestEmergentFeedGateDecisions(
  userId: string,
  options: { pathId?: string | null; limit?: number } = {},
): Promise<Map<string, EmergentFeedGateCandidateProjection>> {
  const result = new Map<string, EmergentFeedGateCandidateProjection>();
  const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!normalizedUserId) return result;
  const pathId = typeof options.pathId === 'string' && options.pathId.trim() ? options.pathId.trim() : null;
  const limit = typeof options.limit === 'number' && Number.isFinite(options.limit)
    ? Math.max(1, Math.min(50, Math.floor(options.limit)))
    : 20;
  const rows = await prisma.learner_evidence.findMany({
    where: {
      userId: normalizedUserId,
      evidenceType: EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
      ...(pathId ? { pathId } : {}),
    },
    orderBy: { occurredAt: 'desc' },
    take: limit,
    select: { payload: true, occurredAt: true, pathId: true },
  });
  for (const row of (Array.isArray(rows) ? rows : []) as Array<{ payload?: unknown; occurredAt?: unknown; pathId?: unknown }>) {
    const record = parseGateRunPayload(row?.payload);
    if (!record) continue;
    if (record.schema !== EMERGENT_KC_FEED_GATE_RUN_SCHEMA) continue;
    if (record.ok !== true) continue;
    const gateRunId = typeof record.gateRunId === 'string' && record.gateRunId.trim() ? record.gateRunId.trim() : '';
    if (!gateRunId) continue;
    const mode: EmergentFeedGateMode = record.mode === 'on' || record.mode === 'off' ? record.mode : 'shadow';
    const applied = record.applied === true;
    const targetKind: 'stage' | 'lesson' | null = record.targetKind === 'lesson' ? 'lesson' : record.targetKind === 'stage' ? 'stage' : null;
    if (!targetKind) continue;
    const stageNumber = typeof record.stageNumber === 'number' && Number.isFinite(record.stageNumber) ? record.stageNumber : null;
    const runPathId = typeof record.pathId === 'string' && record.pathId.trim() ? record.pathId.trim() : null;
    const rowPathId = typeof row.pathId === 'string' && row.pathId.trim() ? row.pathId.trim() : null;
    const rowOccurredAt = row.occurredAt instanceof Date
      ? row.occurredAt.toISOString()
      : typeof row.occurredAt === 'string' && row.occurredAt ? row.occurredAt : null;
    const decidedAt = typeof record.occurredAt === 'string' && record.occurredAt ? record.occurredAt : rowOccurredAt;
    if (!decidedAt) continue;
    const decisions = Array.isArray(record.decisions) ? record.decisions : [];
    for (const rawDecision of decisions) {
      if (!rawDecision || typeof rawDecision !== 'object' || Array.isArray(rawDecision)) continue;
      const decision = rawDecision as Record<string, unknown>;
      const candidateId = typeof decision.candidateId === 'string' ? decision.candidateId.trim() : '';
      if (!candidateId || result.has(candidateId)) continue;
      if (typeof decision.keep !== 'boolean') continue;
      const relevance = typeof decision.relevance === 'string' && GATE_RELEVANCE_VALUES.has(decision.relevance)
        ? decision.relevance as EmergentFeedGateRelevance
        : null;
      const novelty = typeof decision.novelty === 'string' && GATE_NOVELTY_VALUES.has(decision.novelty)
        ? decision.novelty as EmergentFeedGateNovelty
        : null;
      if (!relevance || !novelty) continue;
      const duplicateOf = typeof decision.duplicateOf === 'string' && decision.duplicateOf.trim() ? decision.duplicateOf.trim() : null;
      const anchorNodeId = typeof decision.anchorNodeId === 'string' && decision.anchorNodeId.trim() ? decision.anchorNodeId.trim() : null;
      result.set(candidateId, {
        schema: EMERGENT_FEED_GATE_PROJECTION_SCHEMA,
        gateRunId,
        mode,
        applied,
        targetKind,
        stageNumber,
        pathId: runPathId ?? rowPathId,
        keep: decision.keep,
        relevance,
        novelty,
        duplicateOf,
        anchorNodeId,
        rationale: typeof decision.rationale === 'string' ? decision.rationale : null,
        confidence: typeof decision.confidence === 'number' && Number.isFinite(decision.confidence) ? decision.confidence : null,
        decidedAt,
      });
    }
  }
  return result;
}
