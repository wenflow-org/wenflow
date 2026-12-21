/**
 * A 线语义涌现候选 / feed-gate 的运行账本观测（只读）— 2026-12-21
 *
 * 用途：在不改任何语义决策的前提下，把两份账本聚合成评估视图，供判断 A 线是否可切换：
 *   - 抽取账本 learner_evidence.evidenceType = 'kc:emergent-candidate-run'
 *       （payload schema kc:emergent-candidate-run/v1）
 *   - gate 账本 learner_evidence.evidenceType = 'kc:emergent-feed-gate-run'
 *       （payload schema kc:emergent-feed-gate-run/v1）
 * 指标：
 *   - 抽取：accepted / empty / all_dropped / unavailable 计数与占比、dropReasons、候选数、
 *           latency(p50/p95/max)、tokens、model、按日趋势、按 session 最新判决；
 *   - gate：ok/fail 率、shadow/on 分布、keep rate（gateKept / 候选池）、field feed 保留率对照、
 *           duplicateOf / anchorNodeId 命中、relevance/novelty 分布、droppedDecision、latency、error 分布；
 *   - prompt 归因：两账本 promptCallId → prompt_call_logs（version/success/duration/promptDrift/
 *           session/path/user 归因）；窗口内 prompt 调用与账本的 orphans（有调用无账本 / 有账本无调用）。
 *
 * 重点：**只读统计**，不写 DB、不改 ledger、不重算/覆写任何模型语义字段。
 * 对账本 payload 的额外字段（如 A2 deadline/cache 字段）向后兼容：未知字段忽略，缺失字段按 null/0 统计。
 *
 * 用法（在 backend/ 下）：
 *   npx ts-node --transpile-only tools/experiments/overnight-ops/emergent-observability.ts
 *   npx ts-node --transpile-only tools/experiments/overnight-ops/emergent-observability.ts --days=7 --json
 *   npx ts-node --transpile-only tools/experiments/overnight-ops/emergent-observability.ts --days=7 --out=report.json
 *   --top=10   （dropReasons 展示前 N 项）
 */
import prisma from '../../../src/config/database';
import telemetryPrisma from '../../../src/config/telemetry-database';

export const EMERGENT_EXTRACTION_RUN_EVIDENCE_TYPE = 'kc:emergent-candidate-run';
export const EMERGENT_FEED_GATE_RUN_EVIDENCE_TYPE = 'kc:emergent-feed-gate-run';
export const EMERGENT_EXTRACTION_AGENT_ID = 'skill:emergent-kc-extract';
export const EMERGENT_FEED_GATE_AGENT_ID = 'skill:emergent-kc-feed-gate';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function asNumberRecord(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(value)) return out;
  for (const [key, raw] of Object.entries(value)) {
    const n = asNumberOrNull(raw);
    if (n !== null) out[key] = n;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 账本 payload 解析（容忍缺字段 / 未知字段 / 非法 JSON）
// ---------------------------------------------------------------------------

export interface ExtractionRunRecord {
  runId: string | null;
  sessionId: string | null;
  userId: string | null;
  pathId: string | null;
  taskId: string | null;
  extractionMethod: string | null;
  extractionStatus: string | null;
  model: string | null;
  rawCandidateCount: number | null;
  acceptedCandidateCount: number | null;
  droppedCandidateCount: number | null;
  dropReasons: Record<string, number>;
  promptCallId: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  occurredAt: string | null;
  /** A2 及后续可能追加的可选字段：有则统计，无则不计（不臆造）。 */
  cacheHit: boolean | null;
  deadlineExceeded: boolean | null;
}

export function parseExtractionRunPayload(raw: unknown): ExtractionRunRecord | null {
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isRecord(payload)) return null;
  return {
    runId: asStringOrNull(payload.runId),
    sessionId: asStringOrNull(payload.sessionId),
    userId: asStringOrNull(payload.userId),
    pathId: asStringOrNull(payload.pathId),
    taskId: asStringOrNull(payload.taskId),
    extractionMethod: asStringOrNull(payload.extractionMethod),
    extractionStatus: asStringOrNull(payload.extractionStatus),
    model: asStringOrNull(payload.model),
    rawCandidateCount: asNumberOrNull(payload.rawCandidateCount),
    acceptedCandidateCount: asNumberOrNull(payload.acceptedCandidateCount),
    droppedCandidateCount: asNumberOrNull(payload.droppedCandidateCount),
    dropReasons: asNumberRecord(payload.dropReasons),
    promptCallId: asStringOrNull(payload.promptCallId),
    promptTokens: asNumberOrNull(payload.promptTokens),
    completionTokens: asNumberOrNull(payload.completionTokens),
    totalTokens: asNumberOrNull(payload.totalTokens),
    durationMs: asNumberOrNull(payload.durationMs),
    occurredAt: asStringOrNull(payload.occurredAt),
    cacheHit: typeof payload.cacheHit === 'boolean' ? payload.cacheHit : null,
    deadlineExceeded: typeof payload.deadlineExceeded === 'boolean' ? payload.deadlineExceeded : null,
  };
}

export interface GateDecisionRecord {
  candidateId: string;
  keep: boolean;
  relevance: string | null;
  novelty: string | null;
  duplicateOf: string | null;
  anchorNodeId: string | null;
  confidence: number | null;
}

export interface GateRunRecord {
  gateRunId: string | null;
  mode: string | null;
  targetKind: string | null;
  pathId: string | null;
  stageNumber: number | null;
  ok: boolean;
  applied: boolean;
  error: string | null;
  model: string | null;
  promptCallId: string | null;
  candidatePoolCount: number | null;
  anchorNodeCount: number | null;
  fieldFeedCandidateIds: string[];
  gateKeptCandidateIds: string[];
  appliedCandidateIds: string[];
  droppedDecisionCount: number | null;
  decisions: GateDecisionRecord[];
  occurredAt: string | null;
  /** A2 及后续可能追加的可选字段：有则统计，无则不计。 */
  durationMs: number | null;
  cacheHit: boolean | null;
  deadlineExceeded: boolean | null;
}

export function parseGateRunPayload(raw: unknown): GateRunRecord | null {
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isRecord(payload)) return null;
  const rawDecisions = Array.isArray(payload.decisions) ? payload.decisions : [];
  const decisions: GateDecisionRecord[] = [];
  for (const item of rawDecisions) {
    if (!isRecord(item)) continue;
    const candidateId = asStringOrNull(item.candidateId);
    if (!candidateId) continue;
    decisions.push({
      candidateId,
      keep: item.keep === true,
      relevance: asStringOrNull(item.relevance),
      novelty: asStringOrNull(item.novelty),
      duplicateOf: asStringOrNull(item.duplicateOf),
      anchorNodeId: asStringOrNull(item.anchorNodeId),
      confidence: asNumberOrNull(item.confidence),
    });
  }
  return {
    gateRunId: asStringOrNull(payload.gateRunId),
    mode: asStringOrNull(payload.mode),
    targetKind: asStringOrNull(payload.targetKind),
    pathId: asStringOrNull(payload.pathId),
    stageNumber: asNumberOrNull(payload.stageNumber),
    ok: payload.ok === true,
    applied: payload.applied === true,
    error: asStringOrNull(payload.error),
    model: asStringOrNull(payload.model),
    promptCallId: asStringOrNull(payload.promptCallId),
    candidatePoolCount: asNumberOrNull(payload.candidatePoolCount),
    anchorNodeCount: asNumberOrNull(payload.anchorNodeCount),
    fieldFeedCandidateIds: asStringArray(payload.fieldFeedCandidateIds),
    gateKeptCandidateIds: asStringArray(payload.gateKeptCandidateIds),
    appliedCandidateIds: asStringArray(payload.appliedCandidateIds),
    droppedDecisionCount: asNumberOrNull(payload.droppedDecisionCount),
    decisions,
    occurredAt: asStringOrNull(payload.occurredAt),
    durationMs: asNumberOrNull(payload.durationMs) ?? asNumberOrNull(payload.latencyMs),
    cacheHit: typeof payload.cacheHit === 'boolean' ? payload.cacheHit : null,
    deadlineExceeded: typeof payload.deadlineExceeded === 'boolean' ? payload.deadlineExceeded : null,
  };
}

export interface PromptCallJoinRow {
  id: string;
  agentId: string;
  systemPromptVersion: number | null;
  success: boolean;
  durationMs: number | null;
  promptDrift: boolean;
  errorCode: string | null;
  model: string | null;
  sessionId: string | null;
  pathId: string | null;
  userId: string | null;
  createdAt: string | Date;
}

// ---------------------------------------------------------------------------
// 统计基础
// ---------------------------------------------------------------------------

export interface LatencyStats {
  n: number;
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

export function latencyStats(values: Array<number | null | undefined>): LatencyStats {
  const nums = values
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (nums.length === 0) return { n: 0, avgMs: null, p50Ms: null, p95Ms: null, maxMs: null };
  const sum = nums.reduce((acc, v) => acc + v, 0);
  return {
    n: nums.length,
    avgMs: round1(sum / nums.length),
    p50Ms: percentile(nums, 0.5),
    p95Ms: percentile(nums, 0.95),
    maxMs: nums[nums.length - 1],
  };
}

export interface PromptAttributionStats {
  totalRuns: number;
  withPromptCallId: number;
  withPromptCallIdRate: number | null;
  joinedPromptCall: number;
  joinedRate: number | null;
  promptCallNotFound: number;
  promptLogSuccess: number;
  promptLogFailure: number;
  promptLogFailureRate: number | null;
  promptDriftCount: number;
  promptLogVersion: Record<string, number>;
  promptLogVersionUnattributed: number;
  promptLogMissingUserId: number;
  promptLogMissingSessionId: number;
  promptLogMissingPathId: number;
}

export function summarizePromptAttribution(
  promptCallIds: Array<string | null | undefined>,
  promptCallsById: Record<string, PromptCallJoinRow>,
): PromptAttributionStats {
  let withId = 0;
  let joined = 0;
  let notFound = 0;
  let success = 0;
  let failure = 0;
  let drift = 0;
  let versionUnattributed = 0;
  let missingUserId = 0;
  let missingSessionId = 0;
  let missingPathId = 0;
  const versions: Record<string, number> = {};
  const seen = new Set<string>();
  for (const id of promptCallIds) {
    if (!id) continue;
    withId += 1;
    if (seen.has(id)) continue;
    seen.add(id);
    const row = promptCallsById[id];
    if (!row) {
      notFound += 1;
      continue;
    }
    joined += 1;
    if (row.success) success += 1;
    else failure += 1;
    if (row.promptDrift) drift += 1;
    if (row.systemPromptVersion === null || row.systemPromptVersion === undefined) versionUnattributed += 1;
    else versions[String(row.systemPromptVersion)] = (versions[String(row.systemPromptVersion)] || 0) + 1;
    if (!row.userId) missingUserId += 1;
    if (!row.sessionId) missingSessionId += 1;
    if (!row.pathId) missingPathId += 1;
  }
  const totalRuns = promptCallIds.length;
  return {
    totalRuns,
    withPromptCallId: withId,
    withPromptCallIdRate: totalRuns > 0 ? withId / totalRuns : null,
    joinedPromptCall: joined,
    joinedRate: withId > 0 ? joined / withId : null,
    promptCallNotFound: notFound,
    promptLogSuccess: success,
    promptLogFailure: failure,
    promptLogFailureRate: joined > 0 ? failure / joined : null,
    promptDriftCount: drift,
    promptLogVersion: versions,
    promptLogVersionUnattributed: versionUnattributed,
    promptLogMissingUserId: missingUserId,
    promptLogMissingSessionId: missingSessionId,
    promptLogMissingPathId: missingPathId,
  };
}

function dateKeyLocal(iso: string | null): string {
  if (!iso) return 'unknown';
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 'unknown';
  // 产品日界口径 Asia/Shanghai（UTC+8，无 DST）
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
}

function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

// ---------------------------------------------------------------------------
// 抽取账本汇总
// ---------------------------------------------------------------------------

export interface ExtractionSummary {
  window: { days: number; since: string; until: string };
  totalRuns: number;
  byStatus: Record<string, number>;
  rates: { accepted: number | null; empty: number | null; all_dropped: number | null; unavailable: number | null };
  rawCandidates: number;
  acceptedCandidates: number;
  droppedCandidates: number;
  dropReasons: Record<string, number>;
  dropReasonShares: Record<string, number>;
  latency: LatencyStats;
  latencySources: { ledgerDurationMs: number; promptCallDurationMs: number };
  tokens: { prompt: number; completion: number; total: number; runsWithUsage: number };
  models: Record<string, number>;
  attribution: PromptAttributionStats;
  sessions: { distinct: number; multiRunSessions: number; latestStatusBySession: Record<string, number> };
  byDay: Array<{ date: string; runs: number; accepted: number; empty: number; all_dropped: number; unavailable: number }>;
  optional: { cacheHitCount: number; cacheHitKnown: number; deadlineExceededCount: number };
  promptCallsInWindow: number;
  orphanPromptCalls: number;
}

export interface ObservabilityWindow {
  days: number;
  since: string;
  until: string;
}

export function summarizeExtractionRuns(input: {
  runs: ExtractionRunRecord[];
  promptCallsById?: Record<string, PromptCallJoinRow>;
  promptCallsInWindow?: number;
  window: ObservabilityWindow;
}): ExtractionSummary {
  const { runs, window } = input;
  const promptCallsById = input.promptCallsById ?? {};
  const byStatus: Record<string, number> = { accepted: 0, empty: 0, all_dropped: 0, unavailable: 0 };
  const dropReasons: Record<string, number> = {};
  const models: Record<string, number> = {};
  const byDayMap = new Map<string, ExtractionSummary['byDay'][number]>();
  const sessions = new Set<string>();
  const sessionCounts = new Map<string, number>();
  let rawCandidates = 0;
  let acceptedCandidates = 0;
  let droppedCandidates = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let runsWithUsage = 0;
  let cacheHitKnown = 0;
  let cacheHitCount = 0;
  let deadlineExceededCount = 0;
  const latencyValues: Array<number | null | undefined> = [];
  let ledgerDurationMs = 0;
  let promptCallDurationMs = 0;

  for (const run of runs) {
    const status = run.extractionStatus && run.extractionStatus in byStatus ? run.extractionStatus : (run.extractionStatus || 'unknown');
    byStatus[status] = (byStatus[status] || 0) + 1;
    rawCandidates += run.rawCandidateCount ?? 0;
    acceptedCandidates += run.acceptedCandidateCount ?? 0;
    droppedCandidates += run.droppedCandidateCount ?? 0;
    for (const [reason, count] of Object.entries(run.dropReasons)) {
      dropReasons[reason] = (dropReasons[reason] || 0) + count;
    }
    if (run.model) models[run.model] = (models[run.model] || 0) + 1;
    if (run.promptTokens !== null) promptTokens += run.promptTokens;
    if (run.completionTokens !== null) completionTokens += run.completionTokens;
    if (run.totalTokens !== null) totalTokens += run.totalTokens;
    if (run.promptTokens !== null || run.completionTokens !== null || run.totalTokens !== null) runsWithUsage += 1;
    if (run.durationMs !== null) {
      latencyValues.push(run.durationMs);
      ledgerDurationMs += 1;
    } else {
      const joinedMs = run.promptCallId ? promptCallsById[run.promptCallId]?.durationMs ?? null : null;
      if (joinedMs !== null) {
        latencyValues.push(joinedMs);
        promptCallDurationMs += 1;
      }
    }
    if (run.cacheHit !== null) {
      cacheHitKnown += 1;
      if (run.cacheHit) cacheHitCount += 1;
    }
    if (run.deadlineExceeded === true) deadlineExceededCount += 1;
    if (run.sessionId) {
      sessions.add(run.sessionId);
      sessionCounts.set(run.sessionId, (sessionCounts.get(run.sessionId) || 0) + 1);
    }
    const day = dateKeyLocal(run.occurredAt);
    if (!byDayMap.has(day)) byDayMap.set(day, { date: day, runs: 0, accepted: 0, empty: 0, all_dropped: 0, unavailable: 0 });
    const dayRow = byDayMap.get(day)!;
    dayRow.runs += 1;
    if (status === 'accepted') dayRow.accepted += 1;
    else if (status === 'empty') dayRow.empty += 1;
    else if (status === 'all_dropped') dayRow.all_dropped += 1;
    else if (status === 'unavailable') dayRow.unavailable += 1;
  }

  // 每个 session 的「最新一次成功语义捕获」判决：按 occurredAt 排序取最后一条（同刻取数组顺序后者）。
  const latestBySession = new Map<string, { at: number; status: string }>();
  for (const run of runs) {
    if (!run.sessionId) continue;
    const at = run.occurredAt ? new Date(run.occurredAt).getTime() : 0;
    const prev = latestBySession.get(run.sessionId);
    if (!prev || at >= prev.at) latestBySession.set(run.sessionId, { at, status: run.extractionStatus || 'unknown' });
  }
  const latestStatusBySession: Record<string, number> = {};
  for (const entry of latestBySession.values()) latestStatusBySession[entry.status] = (latestStatusBySession[entry.status] || 0) + 1;

  const totalDroppedReasonCount = Object.values(dropReasons).reduce((sum, v) => sum + v, 0);
  const dropReasonShares: Record<string, number> = {};
  for (const [reason, count] of Object.entries(dropReasons)) {
    dropReasonShares[reason] = totalDroppedReasonCount > 0 ? count / totalDroppedReasonCount : 0;
  }

  const attribution = summarizePromptAttribution(
    runs.map((run) => run.promptCallId),
    promptCallsById,
  );
  const linkedPromptCalls = new Set(runs.map((run) => run.promptCallId).filter((id): id is string => Boolean(id))).size;
  const promptCallsInWindow = input.promptCallsInWindow ?? 0;

  return {
    window,
    totalRuns: runs.length,
    byStatus,
    rates: {
      accepted: rate(byStatus.accepted || 0, runs.length),
      empty: rate(byStatus.empty || 0, runs.length),
      all_dropped: rate(byStatus.all_dropped || 0, runs.length),
      unavailable: rate(byStatus.unavailable || 0, runs.length),
    },
    rawCandidates,
    acceptedCandidates,
    droppedCandidates,
    dropReasons,
    dropReasonShares,
    latency: latencyStats(latencyValues),
    latencySources: { ledgerDurationMs, promptCallDurationMs },
    tokens: { prompt: promptTokens, completion: completionTokens, total: totalTokens, runsWithUsage },
    models,
    attribution,
    sessions: {
      distinct: sessions.size,
      multiRunSessions: [...sessionCounts.values()].filter((count) => count > 1).length,
      latestStatusBySession,
    },
    byDay: [...byDayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    optional: { cacheHitCount, cacheHitKnown, deadlineExceededCount },
    promptCallsInWindow,
    orphanPromptCalls: promptCallsInWindow > 0 ? Math.max(0, promptCallsInWindow - linkedPromptCalls) : 0,
  };
}

// ---------------------------------------------------------------------------
// feed-gate 账本汇总
// ---------------------------------------------------------------------------

export interface GateSummary {
  window: { days: number; since: string; until: string };
  totalRuns: number;
  ok: number;
  failed: number;
  okRate: number | null;
  appliedRuns: number;
  byMode: Record<string, number>;
  byTargetKind: Record<string, number>;
  candidatePool: { total: number; avg: number | null; p50: number | null; p95: number | null; max: number | null };
  fieldFeedTotal: number;
  gateKeptTotal: number;
  keepRate: number | null;
  fieldKeepRate: number | null;
  avgKeptPerOkRun: number | null;
  appliedCandidateTotal: number;
  decisions: {
    total: number;
    keepTrue: number;
    keepTrueRate: number | null;
    duplicateFlagged: number;
    anchorAssigned: number;
    anchorAssignedRate: number | null;
    droppedDecisionCount: number;
    relevance: Record<string, number>;
    novelty: Record<string, number>;
    keptRelevance: Record<string, number>;
    keptNovelty: Record<string, number>;
  };
  latency: LatencyStats;
  latencySources: { ledgerDurationMs: number; promptCallDurationMs: number };
  errors: Record<string, number>;
  attribution: PromptAttributionStats;
  byDay: Array<{ date: string; runs: number; ok: number; failed: number; kept: number; pool: number }>;
  optional: { cacheHitCount: number; cacheHitKnown: number; deadlineExceededCount: number };
  promptCallsInWindow: number;
  orphanPromptCalls: number;
}

export function summarizeGateRuns(input: {
  runs: GateRunRecord[];
  promptCallsById?: Record<string, PromptCallJoinRow>;
  promptCallsInWindow?: number;
  window: ObservabilityWindow;
}): GateSummary {
  const { runs, window } = input;
  const promptCallsById = input.promptCallsById ?? {};
  const byMode: Record<string, number> = {};
  const byTargetKind: Record<string, number> = {};
  const errors: Record<string, number> = {};
  const relevance: Record<string, number> = {};
  const novelty: Record<string, number> = {};
  const keptRelevance: Record<string, number> = {};
  const keptNovelty: Record<string, number> = {};
  const byDayMap = new Map<string, GateSummary['byDay'][number]>();
  const poolSizes: number[] = [];
  let ok = 0;
  let appliedRuns = 0;
  let fieldFeedTotal = 0;
  let gateKeptTotal = 0;
  let appliedCandidateTotal = 0;
  let decisionsTotal = 0;
  let keepTrue = 0;
  let duplicateFlagged = 0;
  let anchorAssigned = 0;
  let droppedDecisionCount = 0;
  let cacheHitKnown = 0;
  let cacheHitCount = 0;
  let deadlineExceededCount = 0;
  const latencyValues: Array<number | null | undefined> = [];
  let ledgerDurationMs = 0;
  let promptCallDurationMs = 0;

  for (const run of runs) {
    const mode = run.mode || 'unknown';
    byMode[mode] = (byMode[mode] || 0) + 1;
    const targetKind = run.targetKind || 'unknown';
    byTargetKind[targetKind] = (byTargetKind[targetKind] || 0) + 1;
    if (run.ok) ok += 1;
    if (run.applied) appliedRuns += 1;
    if (run.error) errors[run.error] = (errors[run.error] || 0) + 1;
    if (run.candidatePoolCount !== null) poolSizes.push(run.candidatePoolCount);
    if (run.ok) {
      fieldFeedTotal += run.fieldFeedCandidateIds.length;
      gateKeptTotal += run.gateKeptCandidateIds.length;
    }
    appliedCandidateTotal += run.appliedCandidateIds.length;
    if (run.droppedDecisionCount !== null) droppedDecisionCount += run.droppedDecisionCount;
    if (run.durationMs !== null) {
      latencyValues.push(run.durationMs);
      ledgerDurationMs += 1;
    } else {
      const joinedMs = run.promptCallId ? promptCallsById[run.promptCallId]?.durationMs ?? null : null;
      if (joinedMs !== null) {
        latencyValues.push(joinedMs);
        promptCallDurationMs += 1;
      }
    }
    if (run.cacheHit !== null) {
      cacheHitKnown += 1;
      if (run.cacheHit) cacheHitCount += 1;
    }
    if (run.deadlineExceeded === true) deadlineExceededCount += 1;
    for (const decision of run.decisions) {
      decisionsTotal += 1;
      if (decision.keep) keepTrue += 1;
      if (decision.duplicateOf) duplicateFlagged += 1;
      if (decision.anchorNodeId) anchorAssigned += 1;
      const rel = decision.relevance || 'unknown';
      const nov = decision.novelty || 'unknown';
      relevance[rel] = (relevance[rel] || 0) + 1;
      novelty[nov] = (novelty[nov] || 0) + 1;
      if (decision.keep) {
        keptRelevance[rel] = (keptRelevance[rel] || 0) + 1;
        keptNovelty[nov] = (keptNovelty[nov] || 0) + 1;
      }
    }
    const day = dateKeyLocal(run.occurredAt);
    if (!byDayMap.has(day)) byDayMap.set(day, { date: day, runs: 0, ok: 0, failed: 0, kept: 0, pool: 0 });
    const dayRow = byDayMap.get(day)!;
    dayRow.runs += 1;
    if (run.ok) dayRow.ok += 1;
    else dayRow.failed += 1;
    dayRow.kept += run.gateKeptCandidateIds.length;
    dayRow.pool += run.candidatePoolCount ?? 0;
  }

  const sortedPools = [...poolSizes].sort((a, b) => a - b);
  const poolTotal = poolSizes.reduce((sum, v) => sum + v, 0);
  const okRuns = runs.filter((run) => run.ok);
  const attribution = summarizePromptAttribution(
    runs.map((run) => run.promptCallId),
    promptCallsById,
  );
  const linkedPromptCalls = new Set(runs.map((run) => run.promptCallId).filter((id): id is string => Boolean(id))).size;
  const promptCallsInWindow = input.promptCallsInWindow ?? 0;

  return {
    window,
    totalRuns: runs.length,
    ok,
    failed: runs.length - ok,
    okRate: rate(ok, runs.length),
    appliedRuns,
    byMode,
    byTargetKind,
    candidatePool: {
      total: poolTotal,
      avg: poolSizes.length > 0 ? round1(poolTotal / poolSizes.length) : null,
      p50: percentile(sortedPools, 0.5),
      p95: percentile(sortedPools, 0.95),
      max: sortedPools.length > 0 ? sortedPools[sortedPools.length - 1] : null,
    },
    fieldFeedTotal,
    gateKeptTotal,
    keepRate: rate(gateKeptTotal, poolTotal),
    fieldKeepRate: rate(fieldFeedTotal, poolTotal),
    avgKeptPerOkRun: okRuns.length > 0 ? round1(gateKeptTotal / okRuns.length) : null,
    appliedCandidateTotal,
    decisions: {
      total: decisionsTotal,
      keepTrue,
      keepTrueRate: rate(keepTrue, decisionsTotal),
      duplicateFlagged,
      anchorAssigned,
      anchorAssignedRate: rate(anchorAssigned, decisionsTotal),
      droppedDecisionCount,
      relevance,
      novelty,
      keptRelevance,
      keptNovelty,
    },
    latency: latencyStats(latencyValues),
    latencySources: { ledgerDurationMs, promptCallDurationMs },
    errors,
    attribution,
    byDay: [...byDayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    optional: { cacheHitCount, cacheHitKnown, deadlineExceededCount },
    promptCallsInWindow,
    orphanPromptCalls: promptCallsInWindow > 0 ? Math.max(0, promptCallsInWindow - linkedPromptCalls) : 0,
  };
}

// ---------------------------------------------------------------------------
// 总报告
// ---------------------------------------------------------------------------

export interface EmergentObservabilityReport {
  generatedAt: string;
  window: ObservabilityWindow;
  extraction: ExtractionSummary;
  gate: GateSummary;
  inputs: {
    extractionLedgerRows: number;
    gateLedgerRows: number;
    malformedExtractionRows: number;
    malformedGateRows: number;
    promptLogsJoined: number;
    promptLogsInWindow: { extraction: number; gate: number };
  };
}

export interface LedgerEvidenceRowLike {
  evidenceType?: string | null;
  payload?: string | null;
  occurredAt?: Date | string | null;
}

export function buildEmergentObservabilityReport(input: {
  extractionLedgerRows: LedgerEvidenceRowLike[];
  gateLedgerRows: LedgerEvidenceRowLike[];
  promptCallsById?: Record<string, PromptCallJoinRow>;
  promptCallsInWindow?: { extraction: number; gate: number };
  window: ObservabilityWindow;
  now?: Date;
}): EmergentObservabilityReport {
  const extractionRuns: ExtractionRunRecord[] = [];
  let malformedExtractionRows = 0;
  for (const row of input.extractionLedgerRows) {
    const parsed = parseExtractionRunPayload(row.payload ?? null);
    if (parsed) extractionRuns.push(parsed);
    else malformedExtractionRows += 1;
  }
  const gateRuns: GateRunRecord[] = [];
  let malformedGateRows = 0;
  for (const row of input.gateLedgerRows) {
    const parsed = parseGateRunPayload(row.payload ?? null);
    if (parsed) gateRuns.push(parsed);
    else malformedGateRows += 1;
  }
  const promptCallsById = input.promptCallsById ?? {};
  const promptCallsInWindow = input.promptCallsInWindow ?? { extraction: 0, gate: 0 };
  return {
    generatedAt: (input.now ?? new Date()).toISOString(),
    window: input.window,
    extraction: summarizeExtractionRuns({
      runs: extractionRuns,
      promptCallsById,
      promptCallsInWindow: promptCallsInWindow.extraction,
      window: input.window,
    }),
    gate: summarizeGateRuns({
      runs: gateRuns,
      promptCallsById,
      promptCallsInWindow: promptCallsInWindow.gate,
      window: input.window,
    }),
    inputs: {
      extractionLedgerRows: input.extractionLedgerRows.length,
      gateLedgerRows: input.gateLedgerRows.length,
      malformedExtractionRows,
      malformedGateRows,
      promptLogsJoined: Object.keys(promptCallsById).length,
      promptLogsInWindow: promptCallsInWindow,
    },
  };
}

// ---------------------------------------------------------------------------
// IO 装配（只读）
// ---------------------------------------------------------------------------

function toIso(value: Date | string | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

export async function loadEmergentObservabilityReport(input: { days?: number; now?: Date } = {}): Promise<EmergentObservabilityReport> {
  const days = input.days ?? 7;
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - days * 86400000);
  const window: ObservabilityWindow = { days, since: since.toISOString(), until: now.toISOString() };

  const [extractionRows, gateRows] = await Promise.all([
    prisma.learner_evidence.findMany({
      where: { evidenceType: EMERGENT_EXTRACTION_RUN_EVIDENCE_TYPE, occurredAt: { gte: since, lte: now } },
      select: { payload: true, occurredAt: true, evidenceType: true },
      orderBy: { occurredAt: 'asc' },
    }),
    prisma.learner_evidence.findMany({
      where: { evidenceType: EMERGENT_FEED_GATE_RUN_EVIDENCE_TYPE, occurredAt: { gte: since, lte: now } },
      select: { payload: true, occurredAt: true, evidenceType: true },
      orderBy: { occurredAt: 'asc' },
    }),
  ]);

  // 从账本里收集 promptCallId，再按 id 查 prompt_call_logs（窗口内 + 略早，避免边界）。
  const promptCallIds = new Set<string>();
  for (const row of [...extractionRows, ...gateRows]) {
    const payload = (() => {
      try {
        return JSON.parse(row.payload || 'null') as UnknownRecord | null;
      } catch {
        return null;
      }
    })();
    if (payload && typeof payload.promptCallId === 'string' && payload.promptCallId) promptCallIds.add(payload.promptCallId);
  }

  const promptCallsById: Record<string, PromptCallJoinRow> = {};
  if (promptCallIds.size > 0) {
    const logs = await telemetryPrisma.prompt_call_logs.findMany({
      where: { id: { in: [...promptCallIds] } },
      select: {
        id: true,
        agentId: true,
        systemPromptVersion: true,
        success: true,
        durationMs: true,
        promptDrift: true,
        errorCode: true,
        model: true,
        sessionId: true,
        pathId: true,
        userId: true,
        createdAt: true,
      },
    });
    for (const log of logs) {
      promptCallsById[log.id] = {
        id: log.id,
        agentId: log.agentId,
        systemPromptVersion: log.systemPromptVersion ?? null,
        success: log.success === true,
        durationMs: log.durationMs ?? null,
        promptDrift: log.promptDrift === true,
        errorCode: log.errorCode ?? null,
        model: log.model ?? null,
        sessionId: log.sessionId ?? null,
        pathId: log.pathId ?? null,
        userId: log.userId ?? null,
        createdAt: toIso(log.createdAt),
      };
    }
  }

  const [extractionCallsInWindow, gateCallsInWindow] = await Promise.all([
    telemetryPrisma.prompt_call_logs.count({
      where: { agentId: EMERGENT_EXTRACTION_AGENT_ID, createdAt: { gte: since, lte: now } },
    }),
    telemetryPrisma.prompt_call_logs.count({
      where: { agentId: EMERGENT_FEED_GATE_AGENT_ID, createdAt: { gte: since, lte: now } },
    }),
  ]);

  return buildEmergentObservabilityReport({
    extractionLedgerRows: extractionRows,
    gateLedgerRows: gateRows,
    promptCallsById,
    promptCallsInWindow: { extraction: extractionCallsInWindow, gate: gateCallsInWindow },
    window,
    now,
  });
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------

function pct(value: number | null): string {
  return value === null ? 'n/a' : (value * 100).toFixed(1) + '%';
}

function mapText(record: Record<string, number>): string {
  const entries = Object.entries(record).sort((a, b) => b[1] - a[1]);
  return entries.length === 0 ? '—' : entries.map(([key, count]) => key + '×' + count).join(', ');
}

export function renderHumanObservability(report: EmergentObservabilityReport, options: { top?: number } = {}): string {
  const top = options.top ?? 10;
  const e = report.extraction;
  const g = report.gate;
  const lines: string[] = [];
  lines.push('=== A 线语义涌现候选 / feed-gate 观测（只读） ===');
  lines.push('生成: ' + report.generatedAt + '  窗口: ' + report.window.days + 'd (' + report.window.since + ' → ' + report.window.until + ')');
  lines.push('');
  lines.push('[抽取账本 kc:emergent-candidate-run] runs=' + e.totalRuns + ' 未解析=' + report.inputs.malformedExtractionRows);
  lines.push('  accepted=' + (e.byStatus.accepted || 0) + ' (' + pct(e.rates.accepted) + ') / empty=' + (e.byStatus.empty || 0) + ' (' + pct(e.rates.empty) + ') / all_dropped=' + (e.byStatus.all_dropped || 0) + ' (' + pct(e.rates.all_dropped) + ') / unavailable=' + (e.byStatus.unavailable || 0) + ' (' + pct(e.rates.unavailable) + ')');
  lines.push('  candidates: raw=' + e.rawCandidates + ' accepted=' + e.acceptedCandidates + ' dropped=' + e.droppedCandidates);
  const topReasons = Object.entries(e.dropReasons).sort((a, b) => b[1] - a[1]).slice(0, top);
  lines.push('  dropReasons: ' + (topReasons.length === 0 ? '—' : topReasons.map(([k, v]) => k + '×' + v + ' (' + pct(e.dropReasonShares[k] ?? null) + ')').join(', ')));
  lines.push('  latency(ms): p50=' + String(e.latency.p50Ms) + ' p95=' + String(e.latency.p95Ms) + ' max=' + String(e.latency.maxMs) + ' avg=' + String(e.latency.avgMs) + ' n=' + e.latency.n + '（ledger=' + e.latencySources.ledgerDurationMs + ', promptLog=' + e.latencySources.promptCallDurationMs + '）');
  lines.push('  tokens: prompt=' + e.tokens.prompt + ' completion=' + e.tokens.completion + ' total=' + e.tokens.total + '（有用量 runs=' + e.tokens.runsWithUsage + '） models: ' + mapText(e.models));
  lines.push('  prompt 归因: 有 promptCallId=' + e.attribution.withPromptCallId + '/' + e.attribution.totalRuns + ' (' + pct(e.attribution.withPromptCallIdRate) + ') joined=' + e.attribution.joinedPromptCall + ' notFound=' + e.attribution.promptCallNotFound + ' success=' + e.attribution.promptLogSuccess + ' fail=' + e.attribution.promptLogFailure + ' drift=' + e.attribution.promptDriftCount + ' versions=' + mapText(e.attribution.promptLogVersion));
  lines.push('  窗口内 prompt_call_logs=' + e.promptCallsInWindow + '，其中未被账本引用的 orphan 调用=' + e.orphanPromptCalls);
  lines.push('  sessions: distinct=' + e.sessions.distinct + ' multiRun=' + e.sessions.multiRunSessions + ' 最新判决=' + mapText(e.sessions.latestStatusBySession));
  lines.push('  byDay: ' + (e.byDay.length === 0 ? '—' : e.byDay.map((d) => d.date + ' runs=' + d.runs + ' acc=' + d.accepted + ' empty=' + d.empty + ' drop=' + d.all_dropped + ' unavail=' + d.unavailable).join(' | ')));
  if (e.optional.cacheHitKnown > 0 || e.optional.deadlineExceededCount > 0) {
    lines.push('  optional(A2 字段): cacheHit=' + e.optional.cacheHitCount + '/' + e.optional.cacheHitKnown + ' deadlineExceeded=' + e.optional.deadlineExceededCount);
  }
  lines.push('');
  lines.push('[feed-gate 账本 kc:emergent-feed-gate-run] runs=' + g.totalRuns + ' 未解析=' + report.inputs.malformedGateRows);
  lines.push('  ok=' + g.ok + ' (' + pct(g.okRate) + ') failed=' + g.failed + ' appliedRuns=' + g.appliedRuns + ' modes=' + mapText(g.byMode) + ' targets=' + mapText(g.byTargetKind));
  lines.push('  pool: total=' + g.candidatePool.total + ' avg=' + String(g.candidatePool.avg) + ' p50=' + String(g.candidatePool.p50) + ' p95=' + String(g.candidatePool.p95) + ' max=' + String(g.candidatePool.max));
  lines.push('  keep: gateKept=' + g.gateKeptTotal + ' / pool=' + g.candidatePool.total + ' → keepRate=' + pct(g.keepRate) + '；fieldFeed=' + g.fieldFeedTotal + ' → fieldKeepRate=' + pct(g.fieldKeepRate) + '；avgKeptPerOkRun=' + String(g.avgKeptPerOkRun));
  lines.push('  decisions: total=' + g.decisions.total + ' keepTrue=' + g.decisions.keepTrue + ' (' + pct(g.decisions.keepTrueRate) + ') duplicateFlagged=' + g.decisions.duplicateFlagged + ' anchorAssigned=' + g.decisions.anchorAssigned + ' (' + pct(g.decisions.anchorAssignedRate) + ') droppedDecision=' + g.decisions.droppedDecisionCount);
  lines.push('  relevance: ' + mapText(g.decisions.relevance) + ' | kept: ' + mapText(g.decisions.keptRelevance));
  lines.push('  novelty: ' + mapText(g.decisions.novelty) + ' | kept: ' + mapText(g.decisions.keptNovelty));
  lines.push('  latency(ms): p50=' + String(g.latency.p50Ms) + ' p95=' + String(g.latency.p95Ms) + ' max=' + String(g.latency.maxMs) + ' avg=' + String(g.latency.avgMs) + ' n=' + g.latency.n + '（ledger=' + g.latencySources.ledgerDurationMs + ', promptLog=' + g.latencySources.promptCallDurationMs + '）');
  lines.push('  errors: ' + mapText(g.errors));
  lines.push('  prompt 归因: 有 promptCallId=' + g.attribution.withPromptCallId + '/' + g.attribution.totalRuns + ' (' + pct(g.attribution.withPromptCallIdRate) + ') joined=' + g.attribution.joinedPromptCall + ' notFound=' + g.attribution.promptCallNotFound + ' drift=' + g.attribution.promptDriftCount + ' versions=' + mapText(g.attribution.promptLogVersion) + ' 归因缺口 userId=' + g.attribution.promptLogMissingUserId + ' pathId=' + g.attribution.promptLogMissingPathId + ' sessionId=' + g.attribution.promptLogMissingSessionId);
  lines.push('  窗口内 prompt_call_logs=' + g.promptCallsInWindow + '，其中未被账本引用的 orphan 调用=' + g.orphanPromptCalls);
  lines.push('  byDay: ' + (g.byDay.length === 0 ? '—' : g.byDay.map((d) => d.date + ' runs=' + d.runs + ' ok=' + d.ok + ' fail=' + d.failed + ' kept=' + d.kept + ' pool=' + d.pool).join(' | ')));
  if (g.optional.cacheHitKnown > 0 || g.optional.deadlineExceededCount > 0) {
    lines.push('  optional(A2 字段): cacheHit=' + g.optional.cacheHitCount + '/' + g.optional.cacheHitKnown + ' deadlineExceeded=' + g.optional.deadlineExceededCount);
  }
  return lines.join('\n');
}

interface CliArgs {
  days: number;
  json: boolean;
  out: string | null;
  top: number;
  help: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = { days: 7, json: false, out: null, top: 10, help: false };
  for (const raw of argv) {
    if (raw === '--json') args.json = true;
    else if (raw === '--help' || raw === '-h') args.help = true;
    else if (raw.startsWith('--days=')) {
      const value = Number(raw.slice('--days='.length));
      if (Number.isFinite(value) && value > 0) args.days = value;
    } else if (raw.startsWith('--out=')) {
      args.out = raw.slice('--out='.length);
    } else if (raw.startsWith('--top=')) {
      const value = Number(raw.slice('--top='.length));
      if (Number.isFinite(value) && value > 0) args.top = Math.trunc(value);
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write('用法: ts-node --transpile-only tools/experiments/overnight-ops/emergent-observability.ts [--days=7] [--json] [--out=file.json] [--top=10]\n');
    return;
  }
  const report = await loadEmergentObservabilityReport({ days: args.days });
  if (args.out) {
    const fs = await import('node:fs');
    const path = await import('node:path');
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (args.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  else process.stdout.write(renderHumanObservability(report, { top: args.top }) + '\n');
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error('[emergent-observability] 运行失败：', error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await Promise.allSettled([prisma.$disconnect(), telemetryPrisma.$disconnect()]);
    });
}
