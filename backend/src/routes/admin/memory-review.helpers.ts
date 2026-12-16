/**
 * Admin Memory Review 路由层共享助手（P2 #8 路由减薄：从 admin/memory-review.ts 拆出）。
 * 仅承载权限守卫、审计解析、排序键与聚合读数等跨 handler 复用的小函数，不注册路由。
 */
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import { classifyProposals, type ConceptConsolidationAudit } from '../../services/learner/ConceptConsolidatorService';
import { fsrsRetrievability, fsrsStateFromLegacy, type FsrsMemoryState } from '../../services/memory/fsrs';

export async function ensureAdmin(userId?: string) {
  return checkIsAdmin(userId);
}

export function parseAmbiguousPair(item: unknown): { a: string; b: string } {
  const record = item && typeof item === 'object' ? item as { a?: unknown; b?: unknown } : {};
  return { a: String(record.a || '').trim(), b: String(record.b || '').trim() };
}

/**
 * 待审队列深度（outlet D，任务书拍板口径）：人审队列待办条数 =
 * review 档建议数（近形/语义近义，需人判断）+ ambiguous 对数 + 散键清理建议数。
 * auto 档不进队列（预闸门自动执行，无需人工）。
 */
export function pendingReviewQueueDepth(
  audit: Pick<ConceptConsolidationAudit, 'proposals' | 'ambiguous' | 'dropCandidates'> | null
): number {
  if (!audit) return 0;
  const reviewProposals = classifyProposals(audit.proposals ?? []).filter((item) => item.track === 'review');
  return reviewProposals.length + (audit.ambiguous?.length ?? 0) + (audit.dropCandidates?.length ?? 0);
}

export function parseAudit(payload: string | null): ConceptConsolidationAudit | null {
  if (!payload) return null;
  try {
    return JSON.parse(payload) as ConceptConsolidationAudit;
  } catch {
    return null;
  }
}

export function retentionOf(trace: {
  fsrsStability: number | null;
  fsrsDifficulty: number | null;
  fsrsLapses: number | null;
  fsrsReps: number | null;
  masteryScore: number;
  extractionCount: number;
  lastSeenAt: Date | null;
}, asOf: Date = new Date()): number {
  if (!trace.lastSeenAt) return 1;
  const state: FsrsMemoryState = trace.fsrsStability !== null && trace.fsrsStability !== undefined
    ? {
        stability: trace.fsrsStability,
        difficulty: trace.fsrsDifficulty ?? 5,
        reps: trace.fsrsReps ?? trace.extractionCount,
        lapses: trace.fsrsLapses ?? 0,
        lastReviewAt: trace.lastSeenAt,
      }
    : fsrsStateFromLegacy(trace.masteryScore, trace.extractionCount, trace.lastSeenAt);
  /* 基准时刻可传（2026-11-09）：虚拟学习者的记忆池要按**模拟时刻**算可提取率——
     跨用户总览不传（默认真实 now，那里默认不含虚拟账号），学习者详情传解析出的 now。 */
  return Math.round(fsrsRetrievability(state, asOf) * 100) / 100;
}

/** 到期清单预览的可排序键（与界面列一一对应：记忆强度 / 掌握 / 提取次数 / 到期） */
export const DUE_SORT_KEYS = ['retention', 'mastery', 'extractions', 'due'] as const;
export type DueSortKey = (typeof DUE_SORT_KEYS)[number];

/* ---------- 跨用户总览：排序键与「薄弱/平均强度/最近复习」聚合 ---------- */
/* 2026-10-23：归并候选 / 散键 两个读数从 KPI 卡下沉到列表列，排序也走服务端
   （客户端排只会排当前页，判例见 useTableSort 头注）。 */
export const OVERVIEW_SORT_KEYS = ['name', 'traces', 'due', 'weak', 'proposed', 'scatter', 'strength', 'lastReviewed'] as const;
export type OverviewSortKey = (typeof OVERVIEW_SORT_KEYS)[number];
export function isOverviewSortKey(v: unknown): v is OverviewSortKey {
  return typeof v === 'string' && (OVERVIEW_SORT_KEYS as readonly string[]).includes(v);
}

export interface StrengthAggRow {
  userId: string;
  fsrsStability: number | null;
  fsrsDifficulty: number | null;
  fsrsLapses: number | null;
  fsrsReps: number | null;
  masteryScore: number;
  extractionCount: number;
  lastSeenAt: Date | null;
}
export interface StrengthAgg {
  weak: number;
  seen: number;
  sum: number;
  last: Date | null;
}

/** 痕迹 → 每用户读数（薄弱条数 / 有强度痕迹数 / 强度合计 / 最近复习）。
 *  同一份聚合供「排序」与「行读数」两处使用，避免两套口径。 */
export function strengthAggByUser(rows: ReadonlyArray<StrengthAggRow>): Map<string, StrengthAgg> {
  const byUser = new Map<string, StrengthAgg>();
  for (const t of rows) {
    if (!t.lastSeenAt) continue;
    const agg = byUser.get(t.userId) ?? { weak: 0, seen: 0, sum: 0, last: null as Date | null };
    const retention = retentionOf(t);
    agg.seen += 1;
    agg.sum += retention;
    if (retention < 0.4) agg.weak += 1;
    if (!agg.last || t.lastSeenAt > agg.last) agg.last = t.lastSeenAt;
    byUser.set(t.userId, agg);
  }
  return byUser;
}
