/**
 * feed-gate A2 决策缓存 / 指标（2026-12-21 拆分自 emergent-kc-feed-gate-feed.ts，保持导出兼容）。
 * - 缓存 key = sha1([target, 排序后的候选身份+内容, 排序后的 anchorNodes, maxKeep])，按 evaluator 实例隔离命名空间；
 * - 只缓存 ok:true 决策；TTL（env KC_EMERGENT_FEED_GATE_CACHE_TTL_MS，默认 10min，<=0 关）+ LRU 容量（env ..._CACHE_MAX_ENTRIES，默认 50）；
 * - 指标：evaluations/cacheHits/cacheMisses/skipped/successes/failures/timeouts + 最近 200 次非缓存调用 p50/p95/max。
 * 纯内存、无 DB/IO 依赖（除 sha1）。
 */
import { createHash } from 'node:crypto';
import type {
  EmergentFeedGateAnchorNode,
  EmergentFeedGateCandidate,
  EmergentFeedGateDecision,
  EmergentFeedGateEvaluator,
  EmergentFeedGateTarget,
} from './emergent-kc-feed-gate';

export const DEFAULT_EMERGENT_FEED_GATE_CACHE_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES = 50;

function normalizeNonNegativeInt(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return fallback;
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) return fallback;
    return parsed <= 0 ? 0 : Math.floor(parsed);
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return fallback;
    return raw <= 0 ? 0 : Math.floor(raw);
  }
  return fallback;
}

/** env `KC_EMERGENT_FEED_GATE_CACHE_TTL_MS`（默认 10min；<=0 关闭缓存；空/非法回默认）。 */
export function resolveEmergentFeedGateCacheTtlMs(raw: unknown = process.env.KC_EMERGENT_FEED_GATE_CACHE_TTL_MS): number {
  return normalizeNonNegativeInt(raw, DEFAULT_EMERGENT_FEED_GATE_CACHE_TTL_MS);
}

/** env `KC_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES`（默认 50；<=0 关闭缓存；空/非法回默认）。 */
export function resolveEmergentFeedGateCacheMaxEntries(raw: unknown = process.env.KC_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES): number {
  return normalizeNonNegativeInt(raw, DEFAULT_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES);
}

/* ───────────────────────── A2：决策缓存 / 指标 ───────────────────────── */

export interface EmergentFeedGateCacheEntry {
  decisions: EmergentFeedGateDecision[];
  droppedDecisionCount: number;
  model: string | null;
  promptCallId: string | null;
  originGateRunId: string;
  storedAt: number;
  expiresAt: number;
}

const gateDecisionCache = new Map<string, EmergentFeedGateCacheEntry>();
let evaluatorCacheNamespaces = new WeakMap<object, number>();
let evaluatorCacheNamespaceSeq = 0;

/** 注入的 evaluator 各自独立缓存命名空间：测试之间不串缓存，生产（无 evaluator）共享默认命名空间。 */
export function cacheNamespaceFor(evaluator: EmergentFeedGateEvaluator | undefined): string {
  if (!evaluator) return 'default';
  const key = evaluator as unknown as object;
  let id = evaluatorCacheNamespaces.get(key);
  if (!id) {
    evaluatorCacheNamespaceSeq += 1;
    id = evaluatorCacheNamespaceSeq;
    evaluatorCacheNamespaces.set(key, id);
  }
  return `evaluator:${id}`;
}

export function readGateCache(key: string, now: number): EmergentFeedGateCacheEntry | null {
  const entry = gateDecisionCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    gateDecisionCache.delete(key);
    return null;
  }
  // LRU：命中后移到队尾，容量满时淘汰最久未使用的条目。
  gateDecisionCache.delete(key);
  gateDecisionCache.set(key, entry);
  return entry;
}

export function writeGateCache(key: string, entry: EmergentFeedGateCacheEntry, now: number, maxEntries: number): void {
  if (maxEntries <= 0) return;
  for (const [candidateKey, value] of Array.from(gateDecisionCache.entries())) {
    if (value.expiresAt <= now) gateDecisionCache.delete(candidateKey);
  }
  while (gateDecisionCache.size >= maxEntries) {
    const oldest = gateDecisionCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    gateDecisionCache.delete(oldest);
  }
  gateDecisionCache.delete(key);
  gateDecisionCache.set(key, entry);
}

function normalizeNamesForCache(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const text = typeof item === 'string'
      ? item.trim()
      : item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { name?: unknown }).name === 'string'
        ? (item as { name: string }).name.trim()
        : '';
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function normalizeMaxKeepForCache(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.floor(value));
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.floor(parsed));
  }
  return 5;
}

/**
 * 缓存 key：pathId + target（kind/stage/title/goal/coreKcs/stillLearning）+ 排序后的 candidateId/内容集 +
 * anchorNodes(id/label，排序) + maxKeep 的 sha1。
 * - candidateId 集合按 id 排序 → 池顺序变化仍复用同一决策（模型只看集合内容）；
 * - 同时纳入模型实际看到的候选内容（label/claim/quote/...），同 candidateId 内容变化（重跑 recapture）不会误用旧决策；
 * - anchorNodes 变化（不同图/不同阶段）不会误用旧 anchorNodeId；
 * - 纯身份/完整性哈希，不做任何语义判断或相似度。
 */
export function buildEmergentFeedGateCacheKey(input: {
  target: EmergentFeedGateTarget;
  candidates: EmergentFeedGateCandidate[];
  anchorNodes?: EmergentFeedGateAnchorNode[] | null;
  maxKeep: number;
}): string {
  const rawTarget = (input.target && typeof input.target === 'object' ? input.target : {}) as EmergentFeedGateTarget;
  const target = {
    kind: rawTarget.kind ?? null,
    pathId: typeof rawTarget.pathId === 'string' ? rawTarget.pathId.trim() || null : null,
    stageNumber: typeof rawTarget.stageNumber === 'number' && Number.isFinite(rawTarget.stageNumber) ? rawTarget.stageNumber : null,
    title: typeof rawTarget.title === 'string' ? rawTarget.title.trim() || null : null,
    goal: typeof rawTarget.goal === 'string' ? rawTarget.goal.trim() || null : null,
    coreKcs: normalizeNamesForCache(rawTarget.coreKcs),
    stillLearning: normalizeNamesForCache(rawTarget.stillLearning),
  };
  const candidates = (Array.isArray(input.candidates) ? input.candidates : [])
    .filter((item) => item && typeof item === 'object' && typeof item.candidateId === 'string')
    .map((item) => [
      item.candidateId.trim(), item.label ?? null, item.claim ?? null, item.anchorKc ?? null,
      item.relation ?? null, item.novelty ?? null, item.relevance ?? null, item.confidence ?? null,
      item.rationale ?? null, item.quote ?? null, item.sessionId ?? null, item.taskId ?? null,
    ])
    .sort((a, b) => {
      const left = JSON.stringify(a);
      const right = JSON.stringify(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  const anchors = (Array.isArray(input.anchorNodes) ? input.anchorNodes : [])
    .filter((node) => node && typeof node === 'object' && typeof node.id === 'string')
    .map((node) => [node.id.trim(), node.label ?? null])
    .sort((a, b) => {
      const left = JSON.stringify(a);
      const right = JSON.stringify(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  const digest = createHash('sha1')
    .update(JSON.stringify([target, candidates, anchors, normalizeMaxKeepForCache(input.maxKeep)]), 'utf8')
    .digest('hex');
  return `emergent-feed-gate:v1:${digest}`;
}

const DURATION_SAMPLE_LIMIT = 200;
interface MutableGateMetrics {
  evaluations: number;
  cacheHits: number;
  cacheMisses: number;
  skipped: number;
  successes: number;
  failures: number;
  timeouts: number;
  durations: number[];
}

function createEmptyMetrics(): MutableGateMetrics {
  return { evaluations: 0, cacheHits: 0, cacheMisses: 0, skipped: 0, successes: 0, failures: 0, timeouts: 0, durations: [] };
}

let gateMetrics: MutableGateMetrics = createEmptyMetrics();

export interface EmergentFeedGateMetrics {
  /** 真正调用模型的次数（不含缓存命中/skip）；= successes + failures。 */
  evaluations: number;
  cacheHits: number;
  cacheMisses: number;
  skipped: number;
  successes: number;
  failures: number;
  timeouts: number;
  cacheEntries: number;
  /** 最近 200 次非缓存模型调用的耗时分位（nearest-rank）；无样本为 null。 */
  p50DurationMs: number | null;
  p95DurationMs: number | null;
  maxDurationMs: number | null;
  durationSampleCount: number;
}

function nearestRankPercentile(values: number[], percentile: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/** 进程内 gate 延迟/成本/稳定性指标（A2）。跨调用累计；进程重启清零。 */
export function getEmergentFeedGateMetrics(): EmergentFeedGateMetrics {
  return {
    evaluations: gateMetrics.evaluations,
    cacheHits: gateMetrics.cacheHits,
    cacheMisses: gateMetrics.cacheMisses,
    skipped: gateMetrics.skipped,
    successes: gateMetrics.successes,
    failures: gateMetrics.failures,
    timeouts: gateMetrics.timeouts,
    cacheEntries: gateDecisionCache.size,
    p50DurationMs: nearestRankPercentile(gateMetrics.durations, 50),
    p95DurationMs: nearestRankPercentile(gateMetrics.durations, 95),
    maxDurationMs: gateMetrics.durations.length ? Math.max(...gateMetrics.durations) : null,
    durationSampleCount: gateMetrics.durations.length,
  };
}

/** 测试用：清空决策缓存与指标（不改变 env）。 */
export function resetEmergentFeedGateRuntimeForTests(): void {
  gateDecisionCache.clear();
  gateMetrics = createEmptyMetrics();
  evaluatorCacheNamespaces = new WeakMap<object, number>();
  evaluatorCacheNamespaceSeq = 0;
}

function recordEvaluationDuration(durationMs: number): void {
  gateMetrics.evaluations += 1;
  gateMetrics.durations.push(durationMs);
  if (gateMetrics.durations.length > DURATION_SAMPLE_LIMIT) {
    gateMetrics.durations.splice(0, gateMetrics.durations.length - DURATION_SAMPLE_LIMIT);
  }
}

/** 供 apply 层记录指标（不直接暴露 mutable metrics 对象）。 */
export function recordGateCacheHit(): void { gateMetrics.cacheHits += 1; }
export function recordGateCacheMiss(): void { gateMetrics.cacheMisses += 1; }
export function recordGateSkipped(): void { gateMetrics.skipped += 1; }
/** 记录一次非缓存模型调用结果：计入 evaluations/durations；ok→successes，否则 failures；超时另计 timeouts。 */
export function recordGateEvaluationOutcome(durationMs: number, outcome: { ok: boolean; timedOut?: boolean }): void {
  recordEvaluationDuration(durationMs);
  if (outcome.ok) gateMetrics.successes += 1;
  else gateMetrics.failures += 1;
  if (outcome.timedOut) gateMetrics.timeouts += 1;
}
