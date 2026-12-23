/**
 * A12 detached-capture 竞态观察（2026-12-21 拆分自 emergent-kc-feed-gate-feed.ts，保持导出兼容）。
 * 只读 teaching_sessions（completed/tutor + 回看窗口）与 learner_evidence（候选/run 判决行），
 * 按 sessionId 身份集合计算 pending（已结束但既无候选行也无 run 判决）与 stale（超过 grace）；
 * 不写库、不解析语义；调用方 best-effort（logEmergentCaptureRaceMetric 自身永不抛错）。
 */
import prisma from '../config/database';
import { logger } from './logger';
import {
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY,
} from './emergent-kc-candidate-feed';

/* ───────────────────────── A12：detached-capture 竞态观察指标（只读、best-effort） ───────────────────────── */

export const EMERGENT_CAPTURE_RACE_SCHEMA = 'kc:emergent-capture-race/v1';
export const DEFAULT_EMERGENT_CAPTURE_RACE_LOOKBACK_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS = 5 * 60 * 1000;

export interface EmergentCaptureRaceMetric {
  schema: typeof EMERGENT_CAPTURE_RACE_SCHEMA;
  userId: string;
  pathId: string | null;
  measuredAt: string;
  lookbackMs: number;
  pendingAfterMs: number;
  /** 回看窗口内已结束（completed/tutor）的课数。 */
  endedTutorSessions: number;
  /** 其中已有 kc:emergent-candidate 行的课数。 */
  withCandidates: number;
  /** 其中已有 kc:emergent-candidate-run 判决行（含 empty/all_dropped/unavailable）的课数。 */
  withRunVerdict: number;
  /** 已结束但既无候选行也无 run 判决行的课数（detached capture 尚未落地/丢失）。 */
  pendingCapture: number;
  /** pending 中结束已超过 pendingAfterMs 的课数（大概率 detached 链丢失，而非仍在跑）。 */
  stalePendingCapture: number;
  pendingSessionIds: string[];
  stalePendingSessionIds: string[];
}

function resolveRaceWindowMs(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return fallback;
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.floor(parsed);
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return fallback;
}

/**
 * 观察「session 已结束但候选尚未生成」的 detached-capture 竞态（A12）：
 * 只读 teaching_sessions（completed/tutor + 回看窗口）与 learner_evidence（kc:emergent-candidate / -run），
 * 按 sessionId 身份集合判断；不写库、不改任何候选/账本。env：
 * - KC_EMERGENT_CAPTURE_RACE_LOOKBACK_MS（默认 6h）
 * - KC_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS（默认 5min：超过仍无行才算 stale）
 */
export async function observeEmergentCaptureRaceMetric(options: {
  userId: string;
  pathId?: string | null;
  lookbackMs?: number;
  pendingAfterMs?: number;
  now?: Date;
}): Promise<EmergentCaptureRaceMetric> {
  const measured = options?.now instanceof Date && !Number.isNaN(options.now.getTime()) ? options.now : new Date();
  const measuredAt = measured.toISOString();
  const lookbackMs = resolveRaceWindowMs(options?.lookbackMs, resolveRaceWindowMs(process.env.KC_EMERGENT_CAPTURE_RACE_LOOKBACK_MS, DEFAULT_EMERGENT_CAPTURE_RACE_LOOKBACK_MS));
  const pendingAfterMs = resolveRaceWindowMs(options?.pendingAfterMs, resolveRaceWindowMs(process.env.KC_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS, DEFAULT_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS));
  const normalizedUserId = typeof options?.userId === 'string' ? options.userId.trim() : '';
  const pathId = typeof options?.pathId === 'string' && options.pathId.trim() ? options.pathId.trim() : null;
  const empty: EmergentCaptureRaceMetric = {
    schema: EMERGENT_CAPTURE_RACE_SCHEMA, userId: normalizedUserId, pathId, measuredAt, lookbackMs, pendingAfterMs,
    endedTutorSessions: 0, withCandidates: 0, withRunVerdict: 0, pendingCapture: 0, stalePendingCapture: 0,
    pendingSessionIds: [], stalePendingSessionIds: [],
  };
  if (!normalizedUserId) return empty;
  const since = new Date(measured.getTime() - lookbackMs);
  const sessionRows = await prisma.teaching_sessions.findMany({
    where: {
      userId: normalizedUserId,
      ...(pathId ? { learningPathId: pathId } : {}),
      status: 'completed',
      mode: 'tutor',
      endTime: { gte: since, lte: measured },
    },
    select: { id: true, endTime: true },
    orderBy: { endTime: 'desc' },
    take: 200,
  });
  const ended = ((Array.isArray(sessionRows) ? sessionRows : []) as Array<{ id?: unknown; endTime?: unknown }>)
    .map((row) => {
      const id = typeof row?.id === 'string' ? row.id.trim() : '';
      const endedAt = row?.endTime instanceof Date ? row.endTime.getTime() : typeof row?.endTime === 'string' ? Date.parse(row.endTime) : Number.NaN;
      return { id, endedAt };
    })
    .filter((row) => row.id && Number.isFinite(row.endedAt));
  if (ended.length === 0) return empty;
  const evidenceRows = await prisma.learner_evidence.findMany({
    where: {
      userId: normalizedUserId,
      sessionId: { in: ended.map((row) => row.id) },
      evidenceType: { in: [EMERGENT_KC_CANDIDATE_EVIDENCE_KEY, EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY] },
    },
    select: { sessionId: true, evidenceType: true },
    take: 2000,
  });
  const withCandidates = new Set<string>();
  const withRunVerdict = new Set<string>();
  for (const row of (Array.isArray(evidenceRows) ? evidenceRows : []) as Array<{ sessionId?: unknown; evidenceType?: unknown }>) {
    const sessionId = typeof row?.sessionId === 'string' ? row.sessionId : '';
    if (!sessionId) continue;
    if (row.evidenceType === EMERGENT_KC_CANDIDATE_EVIDENCE_KEY) withCandidates.add(sessionId);
    else if (row.evidenceType === EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY) withRunVerdict.add(sessionId);
  }
  const pending = ended.filter((row) => !withCandidates.has(row.id) && !withRunVerdict.has(row.id));
  const stale = pending.filter((row) => measured.getTime() - row.endedAt >= pendingAfterMs);
  return {
    ...empty,
    endedTutorSessions: ended.length,
    withCandidates: withCandidates.size,
    withRunVerdict: withRunVerdict.size,
    pendingCapture: pending.length,
    stalePendingCapture: stale.length,
    pendingSessionIds: pending.map((row) => row.id),
    stalePendingSessionIds: stale.map((row) => row.id),
  };
}

/** best-effort 版本（调用方 stage 设计/下节 recap 直接 await）：只读观察 + info 日志，自身永不抛错。 */
export async function logEmergentCaptureRaceMetric(options: {
  userId: string;
  pathId?: string | null;
  now?: Date;
}): Promise<EmergentCaptureRaceMetric | null> {
  try {
    const metric = await observeEmergentCaptureRaceMetric(options);
    if (metric.endedTutorSessions > 0) {
      logger.info('[emergent-kc] detached-capture 竞态观察（已结束课 → 候选/判决落地情况）', {
        userId: metric.userId,
        pathId: metric.pathId,
        endedTutorSessions: metric.endedTutorSessions,
        withCandidates: metric.withCandidates,
        withRunVerdict: metric.withRunVerdict,
        pendingCapture: metric.pendingCapture,
        stalePendingCapture: metric.stalePendingCapture,
        pendingSessionIds: metric.pendingSessionIds.slice(0, 5),
        stalePendingSessionIds: metric.stalePendingSessionIds.slice(0, 5),
        measuredAt: metric.measuredAt,
      });
    }
    return metric;
  } catch (error) {
    logger.warn('[emergent-kc] detached-capture 竞态观察失败（best-effort，不影响主流程）', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
