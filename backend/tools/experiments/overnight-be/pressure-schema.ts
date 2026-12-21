/**
 * 压力/疲劳校准评估 —— 数据契约（B1）
 *
 * 设计红线：本文件只定义「记录什么字段 / 如何校验 / 如何脱敏」，不产生任何语义判断，
 * 不改公式、不改阈值。所有语义字段（LSS/KTL/LF/LSB、fatigueRisk、coldStart）都来自现有
 * 状态层已落库的值或既有纯函数 classifyLoad 的输出；缺失就是 null，不填默认语义值。
 */
import { createHmac, createHash } from 'crypto';

export const PRESSURE_SNAPSHOT_SCHEMA = 'pressure-snapshot/v1';
export const PRESSURE_OUTCOME_SCHEMA = 'pressure-outcome/v1';
export const PRESSURE_SELF_REPORT_SCHEMA = 'pressure-self-report/v1';

/** 预注册 id（本目录 prereg/PREREG-PRESSURE-B3-20261220.md 与此常量同源）。 */
export const PRESSURE_PREREG_ID = 'pressure-calibration-v1-20261220';

/** 主结局观察窗：24–72h；主分析用 72h，24h 仅作早期描述性副结局。 */
export const DEFAULT_HORIZONS_HOURS = [24, 72] as const;
export const PRIMARY_HORIZON_HOURS = 72;
export const SECONDARY_HORIZON_HOURS = 24;
/** 预注册最小样本：主分析 learner 级 n < 30 一律只报 insufficient_data，不做任何推断。 */
export const MIN_SAMPLE_FOR_INFERENCE = 30;
export const MIN_STRATUM_SAMPLE = 30;
export const LEAD_TIME_LOOKBACK_DAYS = 7;
export const BOOTSTRAP_RESAMPLES = 1000;
export const BOOTSTRAP_SEED = 20261220;

/** E1 预注册常量（与 prereg/PREREG-AB-E1-20261220.md 同源）。 */
export const E1_MIN_TOPICS = 3;
export const E1_MAX_TOPICS = 5;
export const E1_MIN_PAIRS = 20;
export const E1_MIN_GOLD_ITEMS = 20;

/** E2：7 天延迟迁移验证（不是 24–72h 保持探针）。 */
export const SEVEN_DAY_DELAY_DAYS = 7;
export const SEVEN_DAY_WINDOW_DAYS = 3;

export const FATIGUE_RISKS = ['low', 'medium', 'high'] as const;
export type FatigueRisk = (typeof FATIGUE_RISKS)[number];
export const PACINGS = ['slow', 'moderate', 'fast'] as const;
export type Pacing = (typeof PACINGS)[number];
export const COLD_START_BASES = ['no_prior_state', 'ktl_below_min_ratio', 'mature_base', 'unknown'] as const;
export type ColdStartBasis = (typeof COLD_START_BASES)[number];

// ── 伪名化（可复现；不含原始 userId / sessionId / 任何文本）────────────────────
export type PseudoKind = 'learner' | 'path' | 'session' | 'evidence' | 'row' | 'snapshot' | 'outcome' | 'candidate';
const PSEUDO_PREFIX: Record<PseudoKind, string> = {
  learner: 'lrn',
  path: 'pth',
  session: 'ses',
  evidence: 'evd',
  row: 'row',
  snapshot: 'ps',
  outcome: 'po',
  candidate: 'cand',
};

export function pseudonymize(kind: PseudoKind, raw: string, salt: string): string {
  const digest = createHmac('sha256', salt).update(`${kind}|${raw}`).digest('hex').slice(0, 16);
  return `${PSEUDO_PREFIX[kind]}_${digest}`;
}

/** 由若干已伪名化成分派生稳定 id（确定性、幂等：同一输入重复采集得到同一 id）。 */
export function derivePseudoId(kind: PseudoKind, parts: Array<string | null | undefined>, salt: string): string {
  const digest = createHmac('sha256', salt).update([kind, ...parts.map((p) => p ?? '')].join('|')).digest('hex').slice(0, 16);
  return `${PSEUDO_PREFIX[kind]}_${digest}`;
}

/** 只用于 manifest 里标记 salt 指纹，不泄露 salt 本身。 */
export function saltFingerprint(salt: string): string {
  return createHash('sha256').update(salt).digest('hex').slice(0, 12);
}

// ── 快照（状态输入 + 输出）────────────────────────────────────────────────────
export interface PressureSnapshotProvenance {
  /** learning_metrics.metadata.source，例如 teaching-wrapup / acwr-controlled-seed */
  stateSource: string | null;
  metricVersion: string | null;
  committed: boolean;
  synthetic: boolean;
}

export interface PressureSnapshotState {
  lss: number | null;
  ktl: number | null;
  lf: number | null;
  lsb: number | null;
  /** 既有 classifyLoad 的输出；基座未成熟（ktl < minKtlForRatio）时为 null，不另行计算。 */
  acwr: number | null;
  form: number | null;
  fatigueRisk: FatigueRisk | null;
  pacing: Pacing | null;
  mature: boolean | null;
  imbalanced: boolean | null;
  bandSource: 'existing-load-verdict' | 'unavailable';
}

export interface PressureSnapshotInputs {
  /** 课末 wrapup.evaluation 的原始 LLM 分（未经池化）。 */
  rawSessionLss: number | null;
  rawSessionKtl: number | null;
  rawSessionLf: number | null;
  /** wrapup.evaluation.confidence；缺省即 null（不填默认值）。 */
  confidence: number | null;
  confidenceSource: 'wrapup.evaluation.confidence' | 'unavailable';
  metricTiers: { ktl: string | null; lss: string | null; lf: string | null } | null;
  /** 字段「是否存在」的布尔，不读取/不推断证据文本含义。 */
  lssEvidencePresent: boolean | null;
  durationMin: number | null;
  turnCount: number | null;
  avgUnderstanding: number | null;
  avgEngagement: number | null;
}

export interface PressureSnapshotColdStart {
  /** 该学习者此前是否从未有过 learning_state 行（任意 source）。 */
  firstRecordedState: boolean;
  mature: boolean | null;
  basis: ColdStartBasis;
}

export interface PressurePreviousState {
  snapshotId: string;
  capturedAt: string;
  lss: number | null;
  acwr: number | null;
  fatigueRisk: FatigueRisk | null;
}

export interface PressureSnapshot {
  schema: typeof PRESSURE_SNAPSHOT_SCHEMA;
  snapshotId: string;
  capturedAt: string;
  learnerKey: string;
  pathKey: string | null;
  sessionKey: string | null;
  stateRowRef: string;
  provenance: PressureSnapshotProvenance;
  state: PressureSnapshotState;
  inputs: PressureSnapshotInputs;
  coldStart: PressureSnapshotColdStart;
  previous: PressurePreviousState | null;
  quality: { eligible: boolean; reasons: string[] };
}

// ── 结局（24/72h 行为 + 可选自评）────────────────────────────────────────────
export interface PressureFollowup {
  sessionStarts: number;
  sessionsCompleted: number;
  sessionsTimedOut: number;
  sessionsOther: number;
  firstSessionKey: string | null;
  firstSessionStartAt: string | null;
  firstSessionStartLagHours: number | null;
  firstSessionEndAt: string | null;
  firstSessionStatus: string | null;
  firstSessionDurationMin: number | null;
  firstSessionWrapupStatus: string | null;
  /** 窗口已闭合时：window 内没有新开任何 teaching_session → true；窗口未闭合 → null（不作删失当阴性）。 */
  noFollowupSession: boolean | null;
  /** 窗口已闭合且存在下一节：下一节最终 status==='timeout' → true；否则 false；无下一节/未闭合 → null。 */
  nextSessionTimedOut: boolean | null;
}

export interface PressureOutcome {
  schema: typeof PRESSURE_OUTCOME_SCHEMA;
  outcomeId: string;
  snapshotId: string;
  learnerKey: string;
  horizonHours: number;
  window: { startAt: string; endAt: string; closed: boolean };
  followup: PressureFollowup;
  /** 可选的用户自愿自评（1–5，独立信号；不强制、不污染主流程；缺失为 null）。 */
  selfReport: { score: number; reportedAt: string; lagHours: number } | null;
  quality: { usable: boolean; reasons: string[] };
  collectedAt: string;
}

export interface PressureSelfReport {
  schema: typeof PRESSURE_SELF_REPORT_SCHEMA;
  learnerKey: string;
  reportedAt: string;
  score: number;
  source: 'voluntary_checkin' | 'voluntary_daily';
}

// ── 校验（schema / 枚举 / 必填 / 隐私）────────────────────────────────────────
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIso = (v: unknown): v is string => typeof v === 'string' && v.length >= 10 && !Number.isNaN(Date.parse(v));
const isNumOrNull = (v: unknown): boolean => v === null || (typeof v === 'number' && Number.isFinite(v));
const isStrOrNull = (v: unknown): boolean => v === null || typeof v === 'string';
const isBoolOrNull = (v: unknown): boolean => v === null || typeof v === 'boolean';
const isPseudo = (v: unknown, prefix: string): boolean => typeof v === 'string' && new RegExp(`^${prefix}_[0-9a-f]{16}$`).test(v);

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const FORBIDDEN_KEYS = new Set(['email', 'name', 'password', 'messages', 'content', 'text', 'quote', 'evidenceText', 'wrapup', 'userId', 'sessionId', 'pathId', 'raw', 'note', 'notes', 'title']);
const MAX_STRING_LEN = 80;

/** 递归隐私扫描：禁止的键、邮箱样式、超长自由文本。返回错误列表。 */
export function privacyErrors(value: unknown, path = '$'): string[] {
  const errors: string[] = [];
  if (typeof value === 'string') {
    if (EMAIL_RE.test(value)) errors.push(`${path}: contains e-mail-like string`);
    if (value.length > MAX_STRING_LEN) errors.push(`${path}: string longer than ${MAX_STRING_LEN} (free text not allowed)`);
    return errors;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => errors.push(...privacyErrors(item, `${path}[${idx}]`)));
    return errors;
  }
  if (isObj(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) errors.push(`${path}.${key}: forbidden key (privacy allowlist)`);
      errors.push(...privacyErrors(v, `${path}.${key}`));
    }
  }
  return errors;
}

function checkKeys(errors: string[], path: string, obj: Obj, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  for (const k of Object.keys(obj)) if (!allowedSet.has(k)) errors.push(`${path}.${k}: unexpected key`);
  for (const k of allowed) if (!(k in obj)) errors.push(`${path}.${k}: missing required key`);
}

const SNAPSHOT_KEYS = ['schema', 'snapshotId', 'capturedAt', 'learnerKey', 'pathKey', 'sessionKey', 'stateRowRef', 'provenance', 'state', 'inputs', 'coldStart', 'previous', 'quality'] as const;
const STATE_KEYS = ['lss', 'ktl', 'lf', 'lsb', 'acwr', 'form', 'fatigueRisk', 'pacing', 'mature', 'imbalanced', 'bandSource'] as const;
const INPUTS_KEYS = ['rawSessionLss', 'rawSessionKtl', 'rawSessionLf', 'confidence', 'confidenceSource', 'metricTiers', 'lssEvidencePresent', 'durationMin', 'turnCount', 'avgUnderstanding', 'avgEngagement'] as const;
const OUTCOME_KEYS = ['schema', 'outcomeId', 'snapshotId', 'learnerKey', 'horizonHours', 'window', 'followup', 'selfReport', 'quality', 'collectedAt'] as const;
const FOLLOWUP_KEYS = ['sessionStarts', 'sessionsCompleted', 'sessionsTimedOut', 'sessionsOther', 'firstSessionKey', 'firstSessionStartAt', 'firstSessionStartLagHours', 'firstSessionEndAt', 'firstSessionStatus', 'firstSessionDurationMin', 'firstSessionWrapupStatus', 'noFollowupSession', 'nextSessionTimedOut'] as const;

export function validatePressureSnapshot(input: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(input)) return ['snapshot: not an object'];
  checkKeys(errors, 'snapshot', input, SNAPSHOT_KEYS);
  if (input.schema !== PRESSURE_SNAPSHOT_SCHEMA) errors.push('snapshot.schema: wrong schema');
  if (!isPseudo(input.snapshotId, 'ps')) errors.push('snapshot.snapshotId: invalid');
  if (!isIso(input.capturedAt)) errors.push('snapshot.capturedAt: invalid ISO date');
  if (!isPseudo(input.learnerKey, 'lrn')) errors.push('snapshot.learnerKey: invalid');
  if (input.pathKey !== null && !isPseudo(input.pathKey, 'pth')) errors.push('snapshot.pathKey: invalid');
  if (input.sessionKey !== null && !isPseudo(input.sessionKey, 'ses')) errors.push('snapshot.sessionKey: invalid');
  if (!isPseudo(input.stateRowRef, 'row')) errors.push('snapshot.stateRowRef: invalid');
  if (!isObj(input.provenance)) errors.push('snapshot.provenance: not an object');
  else {
    checkKeys(errors, 'snapshot.provenance', input.provenance, ['stateSource', 'metricVersion', 'committed', 'synthetic']);
    if (!isStrOrNull(input.provenance.stateSource)) errors.push('snapshot.provenance.stateSource: invalid');
    if (!isStrOrNull(input.provenance.metricVersion)) errors.push('snapshot.provenance.metricVersion: invalid');
    if (typeof input.provenance.committed !== 'boolean') errors.push('snapshot.provenance.committed: must be boolean');
    if (typeof input.provenance.synthetic !== 'boolean') errors.push('snapshot.provenance.synthetic: must be boolean');
  }
  if (!isObj(input.state)) errors.push('snapshot.state: not an object');
  else {
    checkKeys(errors, 'snapshot.state', input.state, STATE_KEYS);
    for (const k of ['lss', 'ktl', 'lf', 'lsb', 'acwr', 'form'] as const) if (!isNumOrNull(input.state[k])) errors.push(`snapshot.state.${k}: number|null expected`);
    if (input.state.fatigueRisk !== null && !FATIGUE_RISKS.includes(input.state.fatigueRisk as FatigueRisk)) errors.push('snapshot.state.fatigueRisk: invalid enum');
    if (input.state.pacing !== null && !PACINGS.includes(input.state.pacing as Pacing)) errors.push('snapshot.state.pacing: invalid enum');
    if (!isBoolOrNull(input.state.mature)) errors.push('snapshot.state.mature: boolean|null expected');
    if (!isBoolOrNull(input.state.imbalanced)) errors.push('snapshot.state.imbalanced: boolean|null expected');
    if (input.state.bandSource !== 'existing-load-verdict' && input.state.bandSource !== 'unavailable') errors.push('snapshot.state.bandSource: invalid enum');
  }
  if (!isObj(input.inputs)) errors.push('snapshot.inputs: not an object');
  else {
    checkKeys(errors, 'snapshot.inputs', input.inputs, INPUTS_KEYS);
    for (const k of ['rawSessionLss', 'rawSessionKtl', 'rawSessionLf', 'confidence', 'durationMin', 'turnCount', 'avgUnderstanding', 'avgEngagement'] as const) {
      if (!isNumOrNull(input.inputs[k])) errors.push(`snapshot.inputs.${k}: number|null expected`);
    }
    if (input.inputs.confidenceSource !== 'wrapup.evaluation.confidence' && input.inputs.confidenceSource !== 'unavailable') errors.push('snapshot.inputs.confidenceSource: invalid enum');
    const tiers = input.inputs.metricTiers;
    if (tiers !== null) {
      if (!isObj(tiers)) errors.push('snapshot.inputs.metricTiers: object|null expected');
      else checkKeys(errors, 'snapshot.inputs.metricTiers', tiers, ['ktl', 'lss', 'lf']);
    }
    if (!isBoolOrNull(input.inputs.lssEvidencePresent)) errors.push('snapshot.inputs.lssEvidencePresent: boolean|null expected');
  }
  if (!isObj(input.coldStart)) errors.push('snapshot.coldStart: not an object');
  else {
    checkKeys(errors, 'snapshot.coldStart', input.coldStart, ['firstRecordedState', 'mature', 'basis']);
    if (typeof input.coldStart.firstRecordedState !== 'boolean') errors.push('snapshot.coldStart.firstRecordedState: boolean expected');
    if (!isBoolOrNull(input.coldStart.mature)) errors.push('snapshot.coldStart.mature: boolean|null expected');
    if (!COLD_START_BASES.includes(input.coldStart.basis as ColdStartBasis)) errors.push('snapshot.coldStart.basis: invalid enum');
  }
  if (input.previous !== null) {
    if (!isObj(input.previous)) errors.push('snapshot.previous: object|null expected');
    else {
      checkKeys(errors, 'snapshot.previous', input.previous, ['snapshotId', 'capturedAt', 'lss', 'acwr', 'fatigueRisk']);
      if (!isPseudo(input.previous.snapshotId, 'ps')) errors.push('snapshot.previous.snapshotId: invalid');
      if (!isIso(input.previous.capturedAt)) errors.push('snapshot.previous.capturedAt: invalid ISO date');
      if (!isNumOrNull(input.previous.lss) || !isNumOrNull(input.previous.acwr)) errors.push('snapshot.previous: numeric|null expected');
      if (input.previous.fatigueRisk !== null && !FATIGUE_RISKS.includes(input.previous.fatigueRisk as FatigueRisk)) errors.push('snapshot.previous.fatigueRisk: invalid enum');
    }
  }
  if (!isObj(input.quality)) errors.push('snapshot.quality: not an object');
  else {
    checkKeys(errors, 'snapshot.quality', input.quality, ['eligible', 'reasons']);
    if (typeof input.quality.eligible !== 'boolean') errors.push('snapshot.quality.eligible: boolean expected');
    if (!Array.isArray(input.quality.reasons)) errors.push('snapshot.quality.reasons: array expected');
  }
  errors.push(...privacyErrors(input));
  return errors;
}

export function validatePressureOutcome(input: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(input)) return ['outcome: not an object'];
  checkKeys(errors, 'outcome', input, OUTCOME_KEYS);
  if (input.schema !== PRESSURE_OUTCOME_SCHEMA) errors.push('outcome.schema: wrong schema');
  if (!isPseudo(input.outcomeId, 'po')) errors.push('outcome.outcomeId: invalid');
  if (!isPseudo(input.snapshotId, 'ps')) errors.push('outcome.snapshotId: invalid');
  if (!isPseudo(input.learnerKey, 'lrn')) errors.push('outcome.learnerKey: invalid');
  if (typeof input.horizonHours !== 'number' || !Number.isFinite(input.horizonHours) || input.horizonHours <= 0) errors.push('outcome.horizonHours: positive number expected');
  if (!isObj(input.window)) errors.push('outcome.window: not an object');
  else {
    checkKeys(errors, 'outcome.window', input.window, ['startAt', 'endAt', 'closed']);
    if (!isIso(input.window.startAt) || !isIso(input.window.endAt)) errors.push('outcome.window: invalid ISO date');
    if (typeof input.window.closed !== 'boolean') errors.push('outcome.window.closed: boolean expected');
  }
  if (!isObj(input.followup)) errors.push('outcome.followup: not an object');
  else {
    checkKeys(errors, 'outcome.followup', input.followup, FOLLOWUP_KEYS);
    for (const k of ['sessionStarts', 'sessionsCompleted', 'sessionsTimedOut', 'sessionsOther'] as const) {
      if (typeof input.followup[k] !== 'number' || !Number.isInteger(input.followup[k]) || (input.followup[k] as number) < 0) errors.push(`outcome.followup.${k}: non-negative integer expected`);
    }
    for (const k of ['firstSessionStartLagHours', 'firstSessionDurationMin'] as const) if (!isNumOrNull(input.followup[k])) errors.push(`outcome.followup.${k}: number|null expected`);
    for (const k of ['firstSessionKey', 'firstSessionStartAt', 'firstSessionEndAt', 'firstSessionStatus', 'firstSessionWrapupStatus'] as const) if (!isStrOrNull(input.followup[k])) errors.push(`outcome.followup.${k}: string|null expected`);
    if (input.followup.firstSessionKey !== null && !isPseudo(input.followup.firstSessionKey, 'ses')) errors.push('outcome.followup.firstSessionKey: invalid');
    if (input.followup.firstSessionStartAt !== null && !isIso(input.followup.firstSessionStartAt)) errors.push('outcome.followup.firstSessionStartAt: invalid ISO date');
    if (input.followup.firstSessionEndAt !== null && !isIso(input.followup.firstSessionEndAt)) errors.push('outcome.followup.firstSessionEndAt: invalid ISO date');
    if (!isBoolOrNull(input.followup.noFollowupSession)) errors.push('outcome.followup.noFollowupSession: boolean|null expected');
    if (!isBoolOrNull(input.followup.nextSessionTimedOut)) errors.push('outcome.followup.nextSessionTimedOut: boolean|null expected');
  }
  if (input.selfReport !== null) {
    if (!isObj(input.selfReport)) errors.push('outcome.selfReport: object|null expected');
    else {
      checkKeys(errors, 'outcome.selfReport', input.selfReport, ['score', 'reportedAt', 'lagHours']);
      const score = input.selfReport.score;
      if (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 5) errors.push('outcome.selfReport.score: integer 1..5 expected');
      if (!isIso(input.selfReport.reportedAt)) errors.push('outcome.selfReport.reportedAt: invalid ISO date');
      if (!isNumOrNull(input.selfReport.lagHours)) errors.push('outcome.selfReport.lagHours: number|null expected');
    }
  }
  if (!isObj(input.quality)) errors.push('outcome.quality: not an object');
  else {
    checkKeys(errors, 'outcome.quality', input.quality, ['usable', 'reasons']);
    if (typeof input.quality.usable !== 'boolean') errors.push('outcome.quality.usable: boolean expected');
    if (!Array.isArray(input.quality.reasons)) errors.push('outcome.quality.reasons: array expected');
  }
  if (!isIso(input.collectedAt)) errors.push('outcome.collectedAt: invalid ISO date');
  errors.push(...privacyErrors(input));
  return errors;
}

export function validatePressureSelfReport(input: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(input)) return ['selfReport: not an object'];
  checkKeys(errors, 'selfReport', input, ['schema', 'learnerKey', 'reportedAt', 'score', 'source']);
  if (input.schema !== PRESSURE_SELF_REPORT_SCHEMA) errors.push('selfReport.schema: wrong schema');
  if (!isPseudo(input.learnerKey, 'lrn')) errors.push('selfReport.learnerKey: invalid (must be pseudonymized)');
  if (!isIso(input.reportedAt)) errors.push('selfReport.reportedAt: invalid ISO date');
  if (typeof input.score !== 'number' || !Number.isInteger(input.score) || input.score < 1 || input.score > 5) errors.push('selfReport.score: integer 1..5 expected');
  if (input.source !== 'voluntary_checkin' && input.source !== 'voluntary_daily') errors.push('selfReport.source: invalid enum');
  errors.push(...privacyErrors(input));
  return errors;
}
