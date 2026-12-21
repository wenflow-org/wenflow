/**
 * 压力校准数据采集（B1，纯函数核心）
 *
 * 输入 = 既有持久化行（users / learning_metrics / teaching_sessions / 可选自愿自评）。
 * 输出 = 脱敏后的 state snapshot（输入+输出）与 24h/72h 行为结局事件。
 * 不写库、不发 LLM、不调用语义模型、不补默认语义值、不改任何公式/阈值。
 */
import { classifyLoad } from '../../../src/services/learning/learning-load-verdict';
import {
  DEFAULT_HORIZONS_HOURS,
  PRESSURE_OUTCOME_SCHEMA,
  PRESSURE_SELF_REPORT_SCHEMA,
  PRESSURE_SNAPSHOT_SCHEMA,
  derivePseudoId,
  pseudonymize,
  type ColdStartBasis,
  type FatigueRisk,
  type Pacing,
  type PressureFollowup,
  type PressureOutcome,
  type PressurePreviousState,
  type PressureSnapshot,
  type PressureSnapshotColdStart,
  type PressureSnapshotInputs,
  type PressureSnapshotState,
  validatePressureSelfReport,
} from './pressure-schema';

export interface RawPressureUserRow {
  id: string;
  isVirtualLearner: boolean;
  isAdmin: boolean;
  deletedAt: Date | string | null;
}

export interface RawPressureMetricRow {
  id: string;
  userId: string;
  pathId: string | null;
  metricType: string;
  lss: number | null;
  ktl: number | null;
  lf: number | null;
  lsb: number | null;
  committed: boolean;
  synthetic: boolean;
  metricVersion: string | null;
  sourceKey: string | null;
  metadata: string | null;
  calculatedAt: Date | string;
}

export interface RawPressureSessionRow {
  id: string;
  userId: string;
  learningPathId: string | null;
  taskId: string | null;
  status: string;
  startTime: Date | string;
  endTime: Date | string | null;
  wrapup: string | null;
}

export interface RawPressureSelfReportRow {
  learnerKey?: string | null;
  userId?: string | null;
  reportedAt: string;
  score: number;
  source?: string | null;
}

export interface PressureCollectOptions {
  salt: string;
  now: Date;
  horizons: readonly number[];
  /** 允许进入校准数据集的 learning_state metadata.source 白名单（来源可审计；默认只看真实课末状态）。 */
  sources: readonly string[];
  includeVirtual: boolean;
  /** 运维显式排除的账号（用于剔除明确的工程/演示夹具账号；不写死在代码里）。 */
  excludeUserIds: readonly string[];
}

export const DEFAULT_COLLECT_SOURCES = ['teaching-wrapup'] as const;
export const DEFAULT_COLLECT_SALT = 'wenflow-overnight-be-local-v1';

export function resolveCollectOptions(partial: Partial<PressureCollectOptions> = {}): PressureCollectOptions {
  return {
    salt: partial.salt && partial.salt.length > 0 ? partial.salt : DEFAULT_COLLECT_SALT,
    now: partial.now ?? new Date(),
    horizons: partial.horizons && partial.horizons.length > 0 ? [...partial.horizons] : [...DEFAULT_HORIZONS_HOURS],
    sources: partial.sources && partial.sources.length > 0 ? [...partial.sources] : [...DEFAULT_COLLECT_SOURCES],
    includeVirtual: partial.includeVirtual ?? false,
    excludeUserIds: partial.excludeUserIds ? [...partial.excludeUserIds] : [],
  };
}

export interface PressureCollectStats {
  usersInput: number;
  usersEligible: number;
  learningStateRows: number;
  skippedByUser: number;
  skippedBySource: number;
  snapshots: number;
  eligibleSnapshots: number;
  coldStartSnapshots: number;
  outcomes: number;
  outcomesUsable: number;
  byHorizon: Record<string, { outcomes: number; closed: number; usable: number }>;
  selfReportsInput: number;
  selfReportsValid: number;
  selfReportsAttached: number;
  sourceCounts: Record<string, number>;
  excludedUserKeys: string[];
}

export interface PressureCollectedDataset {
  snapshots: PressureSnapshot[];
  outcomes: PressureOutcome[];
  stats: PressureCollectStats;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const toMs = (v: Date | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const ms = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
};
const iso = (ms: number): string => new Date(ms).toISOString();
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const intOrNull = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && Number.isInteger(n) ? n : null;
};
const parseJsonObject = (text: string | null | undefined): Obj | null => {
  if (typeof text !== 'string' || text.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isObj(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

function extractStateSource(meta: Obj | null): string | null {
  return meta && typeof meta.source === 'string' && meta.source.length > 0 ? meta.source : null;
}

function extractSessionId(meta: Obj | null): string | null {
  return meta && typeof meta.sessionId === 'string' && meta.sessionId.length > 0 ? meta.sessionId : null;
}

/** 从 wrapup.evaluation 读取「模型原始输出」字段；不做任何默认值/语义推断。 */
function extractWrapupInputs(wrapup: Obj | null): {
  inputs: Omit<PressureSnapshotInputs, 'confidenceSource'>;
  tierFieldsPresent: boolean;
} {
  const evaluation = wrapup && isObj(wrapup.evaluation) ? wrapup.evaluation : null;
  const tiersRaw = evaluation && isObj(evaluation.metricTiers) ? evaluation.metricTiers : null;
  const metricEvidence = evaluation && isObj(evaluation.metricEvidence) ? evaluation.metricEvidence : null;
  const evidence = wrapup && isObj(wrapup.evidence) ? wrapup.evidence : null;
  const rawLss = num(evaluation?.sessionLss);
  const rawKtl = num(evaluation?.sessionKtl);
  const rawLf = num(evaluation?.sessionLf);
  const confidenceRaw = num(evaluation?.confidence);
  const lssEvidence = metricEvidence ? metricEvidence.sessionLss : null;
  const lssEvidencePresent = evaluation === null
    ? null
    : typeof lssEvidence === 'string' && lssEvidence.trim().length > 0;
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
  return {
    inputs: {
      rawSessionLss: rawLss,
      rawSessionKtl: rawKtl,
      rawSessionLf: rawLf,
      confidence: confidenceRaw !== null && confidenceRaw >= 0 && confidenceRaw <= 1 ? confidenceRaw : null,
      metricTiers: tiersRaw
        ? { ktl: strOrNull(tiersRaw.sessionKtl), lss: strOrNull(tiersRaw.sessionLss), lf: strOrNull(tiersRaw.sessionLf) }
        : null,
      lssEvidencePresent,
      durationMin: num(wrapup?.duration),
      turnCount: intOrNull(evidence?.turnCount),
      avgUnderstanding: num(evidence?.avgUnderstanding),
      avgEngagement: num(evidence?.avgEngagement),
    },
    tierFieldsPresent: tiersRaw !== null,
  };
}

/** 从 session.wrapup 读取 wrapup.status 与 duration（下一节结局描述用，严格只读字段）。 */
function extractWrapupSummary(wrapup: Obj | null): { status: string | null; durationMin: number | null } {
  return {
    status: wrapup && typeof wrapup.status === 'string' ? wrapup.status : null,
    durationMin: num(wrapup?.duration),
  };
}

function buildStateFields(metric: RawPressureMetricRow): {
  state: PressureSnapshotState;
  reasons: string[];
} {
  const reasons: string[] = [];
  const lss = num(metric.lss);
  const ktl = num(metric.ktl);
  const lf = num(metric.lf);
  const lsb = num(metric.lsb);
  if (lss === null) reasons.push('missing_lss');
  if (ktl === null) reasons.push('missing_ktl');
  if (lf === null) reasons.push('missing_lf');
  if (lsb === null) reasons.push('missing_lsb');
  if (metric.synthetic) reasons.push('synthetic_state_row');
  if (!metric.committed) reasons.push('uncommitted_state_row');
  const verdict = ktl !== null && lf !== null ? classifyLoad({ ktl, lf }) : null;
  if (!verdict) reasons.push('load_verdict_unavailable');
  const state: PressureSnapshotState = {
    lss,
    ktl,
    lf,
    lsb,
    acwr: verdict ? verdict.acwr : null,
    form: verdict ? verdict.form : null,
    fatigueRisk: verdict ? (verdict.fatigueRisk as FatigueRisk) : null,
    pacing: verdict ? (verdict.pacing as Pacing) : null,
    mature: verdict ? verdict.mature : null,
    imbalanced: verdict ? verdict.imbalanced : null,
    bandSource: verdict ? 'existing-load-verdict' : 'unavailable',
  };
  return { state, reasons };
}

export function collectPressureDataset(
  input: {
    users: RawPressureUserRow[];
    metrics: RawPressureMetricRow[];
    sessions: RawPressureSessionRow[];
    selfReports?: RawPressureSelfReportRow[];
  },
  partialOptions: Partial<PressureCollectOptions> = {},
): PressureCollectedDataset {
  const options = resolveCollectOptions(partialOptions);
  const nowMs = options.now.getTime();
  const salt = options.salt;
  const userById = new Map(input.users.map((u) => [u.id, u]));
  const excluded = new Set(options.excludeUserIds);
  const sourceAllow = new Set(options.sources);
  const sessionById = new Map(input.sessions.map((s) => [s.id, s]));
  const sessionsByUser = new Map<string, RawPressureSessionRow[]>();
  for (const s of input.sessions) {
    const list = sessionsByUser.get(s.userId) ?? [];
    list.push(s);
    sessionsByUser.set(s.userId, list);
  }
  for (const list of sessionsByUser.values()) {
    list.sort((a, b) => (toMs(a.startTime) ?? 0) - (toMs(b.startTime) ?? 0) || a.id.localeCompare(b.id));
  }

  const isEligibleUser = (userId: string): boolean => {
    const user = userById.get(userId);
    if (!user) return false;
    if (user.deletedAt !== null && user.deletedAt !== undefined) return false;
    if (user.isAdmin) return false;
    if (!options.includeVirtual && user.isVirtualLearner) return false;
    if (excluded.has(userId)) return false;
    return true;
  };

  const allStateRows = input.metrics.filter((m) => m.metricType === 'learning_state');
  // 每个用户最早的 state 时间（任意 source）：用于 firstRecordedState（是否从未有过状态记录）。
  const earliestStateMsByUser = new Map<string, number>();
  for (const m of allStateRows) {
    const ms = toMs(m.calculatedAt);
    if (ms === null) continue;
    const prev = earliestStateMsByUser.get(m.userId);
    if (prev === undefined || ms < prev) earliestStateMsByUser.set(m.userId, ms);
  }

  // 过滤 + 稳定排序（按用户、时间、id）。
  const allowedRows: Array<{ metric: RawPressureMetricRow; ms: number; meta: Obj | null; source: string | null }> = [];
  let skippedByUser = 0;
  let skippedBySource = 0;
  for (const metric of allStateRows) {
    const ms = toMs(metric.calculatedAt);
    if (ms === null) { skippedByUser += 1; continue; }
    if (!isEligibleUser(metric.userId)) { skippedByUser += 1; continue; }
    const meta = parseJsonObject(metric.metadata);
    const source = extractStateSource(meta);
    if (source === null || !sourceAllow.has(source)) { skippedBySource += 1; continue; }
    allowedRows.push({ metric, ms, meta, source });
  }
  allowedRows.sort((a, b) => a.metric.userId.localeCompare(b.metric.userId) || a.ms - b.ms || a.metric.id.localeCompare(b.metric.id));

  const snapshots: PressureSnapshot[] = [];
  const snapshotRawUserId = new Map<string, string>();
  let eligibleSnapshots = 0;
  let coldStartSnapshots = 0;
  const sourceCounts: Record<string, number> = {};
  const previousByUser = new Map<string, PressureSnapshot>();

  for (const row of allowedRows) {
    const { metric, ms, meta, source } = row;
    const userRawId = metric.userId;
    const sessionId = extractSessionId(meta);
    const session = sessionId ? sessionById.get(sessionId) ?? null : null;
    const wrapup = session ? parseJsonObject(session.wrapup) : null;
    const { inputs } = extractWrapupInputs(wrapup);
    const { state, reasons } = buildStateFields(metric);
    const confidenceSource: PressureSnapshotInputs['confidenceSource'] = inputs.confidence !== null ? 'wrapup.evaluation.confidence' : 'unavailable';
    const snapshotId = derivePseudoId('snapshot', ['pressure-snapshot/v1', userRawId, metric.id], salt);
    const firstRecordedState = earliestStateMsByUser.get(userRawId) === ms;
    const mature = state.mature;
    const basis: ColdStartBasis = firstRecordedState
      ? 'no_prior_state'
      : mature === false
        ? 'ktl_below_min_ratio'
        : mature === true
          ? 'mature_base'
          : 'unknown';
    const coldStart: PressureSnapshotColdStart = { firstRecordedState, mature, basis };
    if (firstRecordedState || mature === false) coldStartSnapshots += 1;
    const prev = previousByUser.get(userRawId) ?? null;
    const previous: PressurePreviousState | null = prev
      ? { snapshotId: prev.snapshotId, capturedAt: prev.capturedAt, lss: prev.state.lss, acwr: prev.state.acwr, fatigueRisk: prev.state.fatigueRisk }
      : null;
    const eligible = reasons.length === 0;
    if (eligible) eligibleSnapshots += 1;
    const snapshot: PressureSnapshot = {
      schema: PRESSURE_SNAPSHOT_SCHEMA,
      snapshotId,
      capturedAt: iso(ms),
      learnerKey: pseudonymize('learner', userRawId, salt),
      pathKey: metric.pathId ? pseudonymize('path', metric.pathId, salt) : null,
      sessionKey: session ? pseudonymize('session', session.id, salt) : null,
      stateRowRef: pseudonymize('row', metric.id, salt),
      provenance: {
        stateSource: source,
        metricVersion: metric.metricVersion,
        committed: metric.committed,
        synthetic: metric.synthetic,
      },
      state,
      inputs: { ...inputs, confidenceSource },
      coldStart,
      previous,
      quality: { eligible, reasons },
    };
    snapshots.push(snapshot);
    snapshotRawUserId.set(snapshotId, userRawId);
    previousByUser.set(userRawId, snapshot);
    sourceCounts[source] = (sourceCounts[source] ?? 0) + 1;
  }

  // 自评：只接受已伪名化 learnerKey；不存文本。
  const learnerKeyByUserId = new Map<string, string>();
  for (const u of input.users) learnerKeyByUserId.set(u.id, pseudonymize('learner', u.id, salt));
  const reportsByLearner = new Map<string, Array<{ ms: number; score: number; raw: RawPressureSelfReportRow }>>();
  let selfReportsValid = 0;
  for (const raw of input.selfReports ?? []) {
    const reportedMs = Date.parse(raw.reportedAt);
    if (!Number.isFinite(reportedMs)) continue;
    if (typeof raw.score !== 'number' || !Number.isInteger(raw.score) || raw.score < 1 || raw.score > 5) continue;
    const learnerKey = raw.learnerKey && raw.learnerKey.length > 0
      ? raw.learnerKey
      : raw.userId
        ? learnerKeyByUserId.get(raw.userId) ?? null
        : null;
    if (!learnerKey) continue;
    selfReportsValid += 1;
    const list = reportsByLearner.get(learnerKey) ?? [];
    list.push({ ms: reportedMs, score: raw.score, raw });
    reportsByLearner.set(learnerKey, list);
  }
  for (const list of reportsByLearner.values()) list.sort((a, b) => a.ms - b.ms);

  const outcomes: PressureOutcome[] = [];
  const byHorizon: Record<string, { outcomes: number; closed: number; usable: number }> = {};
  let selfReportsAttached = 0;
  for (const snapshot of snapshots) {
    const rawUserId = snapshotRawUserId.get(snapshot.snapshotId);
    if (!rawUserId) continue;
    const capturedMs = Date.parse(snapshot.capturedAt);
    const userSessions = sessionsByUser.get(rawUserId) ?? [];
    for (const horizonHours of options.horizons) {
      const endMs = capturedMs + horizonHours * 3600_000;
      const closed = nowMs >= endMs;
      const windowSessions = userSessions.filter((s) => {
        const startMs = toMs(s.startTime);
        return startMs !== null && startMs > capturedMs && startMs <= endMs;
      });
      const first = windowSessions[0] ?? null;
      const firstStartMs = first ? toMs(first.startTime) : null;
      const firstWrapup = first ? parseJsonObject(first.wrapup) : null;
      const firstWrapupSummary = extractWrapupSummary(firstWrapup);
      const followup: PressureFollowup = {
        sessionStarts: windowSessions.length,
        sessionsCompleted: windowSessions.filter((s) => s.status === 'completed').length,
        sessionsTimedOut: windowSessions.filter((s) => s.status === 'timeout').length,
        sessionsOther: windowSessions.filter((s) => s.status !== 'completed' && s.status !== 'timeout').length,
        firstSessionKey: first ? pseudonymize('session', first.id, salt) : null,
        firstSessionStartAt: firstStartMs !== null ? iso(firstStartMs) : null,
        firstSessionStartLagHours: firstStartMs !== null ? Math.round(((firstStartMs - capturedMs) / 3600_000) * 1000) / 1000 : null,
        firstSessionEndAt: first ? (() => { const e = toMs(first.endTime); return e !== null ? iso(e) : null; })() : null,
        firstSessionStatus: first ? first.status : null,
        firstSessionDurationMin: firstWrapupSummary.durationMin,
        firstSessionWrapupStatus: firstWrapupSummary.status,
        noFollowupSession: closed ? windowSessions.length === 0 : null,
        nextSessionTimedOut: closed && first ? first.status === 'timeout' : null,
      };
      let selfReport: PressureOutcome['selfReport'] = null;
      const reports = reportsByLearner.get(snapshot.learnerKey) ?? [];
      const hit = reports.find((r) => r.ms > capturedMs && r.ms <= endMs && r.ms <= nowMs);
      if (hit) {
        selfReport = {
          score: hit.score,
          reportedAt: iso(hit.ms),
          lagHours: Math.round(((hit.ms - capturedMs) / 3600_000) * 1000) / 1000,
        };
        selfReportsAttached += 1;
      }
      const outcomeId = derivePseudoId('outcome', [snapshot.snapshotId, String(horizonHours)], salt);
      outcomes.push({
        schema: PRESSURE_OUTCOME_SCHEMA,
        outcomeId,
        snapshotId: snapshot.snapshotId,
        learnerKey: snapshot.learnerKey,
        horizonHours,
        window: { startAt: iso(capturedMs), endAt: iso(endMs), closed },
        followup,
        selfReport,
        quality: { usable: closed, reasons: closed ? [] : ['window_open'] },
        collectedAt: iso(nowMs),
      });
      const bucket = byHorizon[String(horizonHours)] ?? { outcomes: 0, closed: 0, usable: 0 };
      bucket.outcomes += 1;
      if (closed) bucket.closed += 1;
      if (closed) bucket.usable += 1;
      byHorizon[String(horizonHours)] = bucket;
    }
  }

  const excludedUserKeys = [...excluded].sort().map((id) => pseudonymize('learner', id, salt));
  const stats: PressureCollectStats = {
    usersInput: input.users.length,
    usersEligible: input.users.filter((u) => isEligibleUser(u.id)).length,
    learningStateRows: allStateRows.length,
    skippedByUser,
    skippedBySource,
    snapshots: snapshots.length,
    eligibleSnapshots,
    coldStartSnapshots,
    outcomes: outcomes.length,
    outcomesUsable: outcomes.filter((o) => o.quality.usable).length,
    byHorizon,
    selfReportsInput: (input.selfReports ?? []).length,
    selfReportsValid,
    selfReportsAttached,
    sourceCounts,
    excludedUserKeys,
  };
  return { snapshots, outcomes, stats };
}

/** 自评 JSONL 行校验（CLI 解析用）：缺 schema 的行补上 schema；其他字段严格校验。 */
export function normalizeSelfReportRow(row: unknown): { report: PressureCollectedSelfReport | null; error: string | null } {
  if (!isObj(row)) return { report: null, error: 'self-report row is not an object' };
  const candidate: Obj = { ...row };
  if (!('schema' in candidate)) candidate.schema = PRESSURE_SELF_REPORT_SCHEMA;
  if (candidate.source === undefined || candidate.source === null) candidate.source = 'voluntary_checkin';
  if (typeof candidate.learnerKey !== 'string') return { report: null, error: 'learnerKey missing' };
  if (typeof candidate.reportedAt !== 'string') return { report: null, error: 'reportedAt missing' };
  if (typeof candidate.score !== 'number') return { report: null, error: 'score missing' };
  if (candidate.source !== 'voluntary_checkin' && candidate.source !== 'voluntary_daily') {
    return { report: null, error: 'source invalid' };
  }
  if (!Number.isInteger(candidate.score) || candidate.score < 1 || candidate.score > 5) {
    return { report: null, error: 'score must be an integer in 1..5' };
  }
  const report: PressureCollectedSelfReport = {
    learnerKey: candidate.learnerKey,
    reportedAt: candidate.reportedAt,
    score: candidate.score,
    source: candidate.source,
  };
  const errors = validatePressureSelfReport({ schema: PRESSURE_SELF_REPORT_SCHEMA, ...report });
  if (errors.length > 0) return { report: null, error: errors.join('; ') };
  return { report, error: null };
}

export interface PressureCollectedSelfReport {
  learnerKey: string;
  reportedAt: string;
  score: number;
  source: 'voluntary_checkin' | 'voluntary_daily';
}
