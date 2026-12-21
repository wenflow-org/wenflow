/**
 * 压力/疲劳校准评估（B1，纯函数）
 *
 * 预注册口径（见 prereg/PREREG-PRESSURE-B3-20261220.md）：
 *   - 主分析单位：每 learner 取一条最新可用快照（避免同一学习者多快照的伪重复）。
 *   - 主结局：72h 窗口已闭合且窗口内没有新开 teaching_session（noFollowupLearning）。
 *   - 主区分度：现有 classifyLoad 输出的 acwr（连续分）对主结局的 AUROC。
 *   - 可靠性：按现有 fatigueRisk 档（low/medium/high）看观察到的结局发生率（Wilson 95% CI）。
 *   - 副结局：24h noFollowupLearning；下一节 nextSessionTimedOut（仅窗口闭合且有下一节）。
 *   - 朴素基线：最近一次学习时长 durationMin、上一次状态 previous.acwr；以及无信息基线（0.5）。
 *   - 冷启动单列：firstRecordedState 或 mature=false。
 *   - 最低样本：主分析 learner 级 n < 30 → 一律 insufficient_data（不报推断、不改公式/阈值）。
 *
 * 只做统计评估：不调参、不改阈值、不写库、不调用 LLM。
 */
import {
  BOOTSTRAP_RESAMPLES,
  BOOTSTRAP_SEED,
  FATIGUE_RISKS,
  LEAD_TIME_LOOKBACK_DAYS,
  MIN_SAMPLE_FOR_INFERENCE,
  MIN_STRATUM_SAMPLE,
  PRESSURE_PREREG_ID,
  PRIMARY_HORIZON_HOURS,
  type FatigueRisk,
  type PressureOutcome,
  type PressureSnapshot,
} from './pressure-schema';

export interface PressureEvaluationOptions {
  horizonHours?: number;
  minSample?: number;
  minStratum?: number;
  bootstrapResamples?: number;
  seed?: number;
  generatedAt?: string;
}

export interface AurocResult {
  key: string;
  label: string;
  role: 'existing_state' | 'naive_baseline';
  n: number;
  events: number;
  auroc: number | null;
  ci95: [number, number] | null;
  minSampleMet: boolean;
  note: string | null;
}

export interface BandCell {
  band: FatigueRisk;
  n: number;
  events: number;
  rate: number | null;
  ci95: [number, number] | null;
  sufficient: boolean;
}

export interface HighVsNonHigh {
  high: BandCell;
  nonHigh: BandCell;
  riskRatio: number | null;
}

export interface AnalysisBlock {
  target: string;
  unit: 'snapshot' | 'learner_latest';
  n: number;
  events: number;
  eventRate: number | null;
  eventRateCi95: [number, number] | null;
  scores: AurocResult[];
  byFatigueBand: BandCell[];
  bandMonotonic: boolean | null;
  highVsNonHigh: HighVsNonHigh;
}

export interface StratumResult {
  key: 'cold_or_immature' | 'established';
  n: number;
  events: number;
  eventRate: number | null;
  eventRateCi95: [number, number] | null;
  aurocAcwr: number | null;
  sufficient: boolean;
}

export interface LeadTimeResult {
  lookbackDays: number;
  timedOutEvents: number;
  eventsWithPriorSnapshot: number;
  flaggedEvents: number;
  flaggedAtLeast24hBefore: number;
  medianLeadHours: number | null;
  leadHours: number[];
  note: string;
}

export interface PressureEvaluationResult {
  preregId: string;
  generatedAt: string;
  horizonHours: number;
  minSample: number;
  minStratum: number;
  outcomeDefinition: {
    target: string;
    definition: string;
    closedWindowOnly: true;
  };
  gate: {
    status: 'insufficient_data' | 'min_sample_met_descriptive_only';
    verdict: 'inconclusive' | 'descriptive_only_no_threshold_change';
    primaryN: number;
    minSample: number;
    reasons: string[];
    canChangeFormula: false;
  };
  coverage: {
    snapshotsTotal: number;
    snapshotsEligible: number;
    outcomesForHorizon: number;
    outcomesClosed: number;
    eligibleClosedPairs: number;
    learnersPrimary: number;
    eventsPrimary: number;
    coldStartRows: number;
    establishedRows: number;
    snapshotsWithConfidence: number;
    snapshotsWithRawSessionLss: number;
    snapshotsWithBand: number;
    selfReportRows: number;
    snapshotQualityReasons: Record<string, number>;
  };
  primary: AnalysisBlock;
  snapshotLevel: AnalysisBlock;
  secondary: AnalysisBlock;
  earlyHorizon: { horizonHours: number; note: string; learnerLatest: AnalysisBlock } | null;
  strata: StratumResult[];
  leadTime: LeadTimeResult;
  selfReport: { n: number; mean: number | null; distribution: Record<string, number>; note: string };
  warnings: string[];
  notes: string[];
}

export interface EvaluationPair { snapshot: PressureSnapshot; outcome: PressureOutcome }

// ── 统计工具（纯函数，确定性）────────────────────────────────────────────────
export function auroc(scores: readonly number[], labels: readonly boolean[]): number | null {
  if (scores.length !== labels.length || scores.length === 0) return null;
  const pairs = scores.map((score, i) => ({ score, label: labels[i] })).filter((p) => Number.isFinite(p.score));
  const n1 = pairs.filter((p) => p.label).length;
  const n0 = pairs.length - n1;
  if (n1 === 0 || n0 === 0) return null;
  const sorted = [...pairs].sort((a, b) => a.score - b.score);
  // 平均秩处理 ties（Mann–Whitney U 口径）。
  const ranks = new Array<number>(sorted.length).fill(0);
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].score === sorted[i].score) j += 1;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) ranks[k] = avgRank;
    i = j + 1;
  }
  let rankSumPos = 0;
  for (let k = 0; k < sorted.length; k += 1) if (sorted[k].label) rankSumPos += ranks[k];
  const u = rankSumPos - (n1 * (n1 + 1)) / 2;
  return u / (n1 * n0);
}

export function wilsonInterval(successes: number, n: number, z = 1.96): [number, number] | null {
  if (!Number.isFinite(successes) || !Number.isFinite(n) || n <= 0) return null;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** 确定性 PRNG（mulberry32），bootstrap 可复现。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function bootstrapAurocCi(
  scores: readonly number[],
  labels: readonly boolean[],
  resamples = BOOTSTRAP_RESAMPLES,
  seed = BOOTSTRAP_SEED,
): [number, number] | null {
  const valid = scores.map((s, i) => ({ s, y: labels[i] })).filter((p) => Number.isFinite(p.s));
  if (valid.length === 0) return null;
  const rng = mulberry32(seed);
  const values: number[] = [];
  for (let r = 0; r < resamples; r += 1) {
    const ss: number[] = [];
    const yy: boolean[] = [];
    for (let k = 0; k < valid.length; k += 1) {
      const pick = valid[Math.floor(rng() * valid.length)];
      ss.push(pick.s);
      yy.push(pick.y);
    }
    const a = auroc(ss, yy);
    if (a !== null) values.push(a);
  }
  if (values.length < Math.max(20, Math.floor(resamples * 0.5))) return null;
  values.sort((a, b) => a - b);
  const lo = values[Math.floor(0.025 * (values.length - 1))];
  const hi = values[Math.ceil(0.975 * (values.length - 1))];
  return [lo, hi];
}

/** 配对二分类的精确 McNemar 双侧 p（二项分布 b | b+c, p=0.5）。 */
export function mcnemarExact(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let tail = 0;
  for (let i = 0; i <= k; i += 1) {
    let comb = 1;
    for (let j = 0; j < i; j += 1) comb = (comb * (n - j)) / (j + 1);
    tail += comb * Math.pow(0.5, n);
  }
  return Math.min(1, 2 * tail);
}

export function cohenKappa(a: readonly string[], b: readonly string[]): {
  n: number; observedAgreement: number | null; expectedAgreement: number | null; kappa: number | null;
} {
  if (a.length !== b.length) throw new Error('cohenKappa: arrays must have equal length');
  const n = a.length;
  if (n === 0) return { n: 0, observedAgreement: null, expectedAgreement: null, kappa: null };
  const cats = new Set<string>([...a, ...b]);
  let agree = 0;
  for (let i = 0; i < n; i += 1) if (a[i] === b[i]) agree += 1;
  const po = agree / n;
  let pe = 0;
  for (const cat of cats) {
    const pa = a.filter((x) => x === cat).length / n;
    const pb = b.filter((x) => x === cat).length / n;
    pe += pa * pb;
  }
  return { n, observedAgreement: po, expectedAgreement: pe, kappa: pe < 1 ? (po - pe) / (1 - pe) : null };
}

// ── 评估 ─────────────────────────────────────────────────────────────────────
interface ScoreSpec {
  key: string;
  label: string;
  role: AurocResult['role'];
  get: (s: PressureSnapshot) => number | null;
}

const SCORE_SPECS: ScoreSpec[] = [
  { key: 'acwr', label: 'ACWR（现有 classifyLoad 输出，主区分度分）', role: 'existing_state', get: (s) => s.state.acwr },
  { key: 'lf', label: 'LF（现有疲劳值）', role: 'existing_state', get: (s) => s.state.lf },
  { key: 'lss', label: 'LSS（池化后状态值）', role: 'existing_state', get: (s) => s.state.lss },
  { key: 'rawSessionLss', label: '课末原始 sessionLss（模型分）', role: 'existing_state', get: (s) => s.inputs.rawSessionLss },
  {
    key: 'fatigueBandOrdinal',
    label: 'fatigueRisk 档位序数（low=0/medium=1/high=2）',
    role: 'existing_state',
    get: (s) => (s.state.fatigueRisk === 'high' ? 2 : s.state.fatigueRisk === 'medium' ? 1 : s.state.fatigueRisk === 'low' ? 0 : null),
  },
  { key: 'naive:lastDurationMin', label: '朴素基线：最近一次学习时长 durationMin', role: 'naive_baseline', get: (s) => s.inputs.durationMin },
  { key: 'naive:previousAcwr', label: '朴素基线：上一次快照的 ACWR', role: 'naive_baseline', get: (s) => s.previous?.acwr ?? null },
];

function evaluateScore(
  rows: readonly EvaluationPair[],
  spec: ScoreSpec,
  labelOf: (o: PressureOutcome) => boolean | null,
  opts: { minSample: number; resamples: number; seed: number; index: number },
): AurocResult {
  const scores: number[] = [];
  const labels: boolean[] = [];
  let missing = 0;
  let missingLabel = 0;
  for (const row of rows) {
    const y = labelOf(row.outcome);
    if (y === null) { missingLabel += 1; continue; }
    const s = spec.get(row.snapshot);
    if (s === null || !Number.isFinite(s)) { missing += 1; continue; }
    scores.push(s);
    labels.push(y);
  }
  const n = scores.length;
  const events = labels.filter(Boolean).length;
  const value = auroc(scores, labels);
  const ci = value === null ? null : bootstrapAurocCi(scores, labels, opts.resamples, opts.seed + opts.index * 7919);
  const minSampleMet = n >= opts.minSample && events > 0 && events < n;
  const notes: string[] = [];
  if (n === 0) notes.push('no_scored_pairs');
  if (events === 0) notes.push('no_events');
  else if (events === n) notes.push('all_events');
  if (missing > 0) notes.push(`missing_scores=${missing}`);
  if (missingLabel > 0) notes.push(`missing_labels=${missingLabel}`);
  if (n > 0 && n < opts.minSample) notes.push(`n_below_min_sample(${n}<${opts.minSample})`);
  return { key: spec.key, label: spec.label, role: spec.role, n, events, auroc: value, ci95: ci, minSampleMet, note: notes.length ? notes.join('; ') : null };
}

function bandCell(rows: readonly EvaluationPair[], band: FatigueRisk, labelOf: (o: PressureOutcome) => boolean | null, minStratum: number): BandCell {
  let n = 0;
  let events = 0;
  for (const row of rows) {
    if (row.snapshot.state.fatigueRisk !== band) continue;
    const y = labelOf(row.outcome);
    if (y === null) continue;
    n += 1;
    if (y) events += 1;
  }
  return { band, n, events, rate: n > 0 ? events / n : null, ci95: wilsonInterval(events, n), sufficient: n >= minStratum };
}

function buildAnalysisBlock(
  rows: readonly EvaluationPair[],
  unit: AnalysisBlock['unit'],
  target: string,
  labelOf: (o: PressureOutcome) => boolean | null,
  opts: { minSample: number; minStratum: number; resamples: number; seed: number },
): AnalysisBlock {
  const labelled = rows.filter((r) => labelOf(r.outcome) !== null);
  const events = labelled.filter((r) => labelOf(r.outcome) === true).length;
  const n = labelled.length;
  const byFatigueBand = FATIGUE_RISKS.map((band) => bandCell(labelled, band, labelOf, opts.minStratum));
  const allSufficient = byFatigueBand.every((c) => c.sufficient);
  const bandMonotonic = allSufficient
    ? byFatigueBand[0].rate !== null && byFatigueBand[1].rate !== null && byFatigueBand[2].rate !== null
      ? byFatigueBand[0].rate <= byFatigueBand[1].rate && byFatigueBand[1].rate <= byFatigueBand[2].rate
      : null
    : null;
  const high = byFatigueBand.find((c) => c.band === 'high') as BandCell;
  const low = byFatigueBand.find((c) => c.band === 'low') as BandCell;
  const medium = byFatigueBand.find((c) => c.band === 'medium') as BandCell;
  const nonHighN = low.n + medium.n;
  const nonHighEvents = low.events + medium.events;
  const nonHigh: BandCell = {
    band: 'low', // 组合格：字段 band 仅占位，标签见 highVsNonHigh 语义（low+medium）
    n: nonHighN,
    events: nonHighEvents,
    rate: nonHighN > 0 ? nonHighEvents / nonHighN : null,
    ci95: wilsonInterval(nonHighEvents, nonHighN),
    sufficient: nonHighN >= opts.minStratum,
  };
  const riskRatio = high.rate !== null && nonHigh.rate !== null && high.rate > 0 && nonHigh.rate > 0 ? high.rate / nonHigh.rate : null;
  return {
    target,
    unit,
    n,
    events,
    eventRate: n > 0 ? events / n : null,
    eventRateCi95: wilsonInterval(events, n),
    scores: SCORE_SPECS.map((spec, index) => evaluateScore(labelled, spec, labelOf, { ...opts, index })),
    byFatigueBand,
    bandMonotonic,
    highVsNonHigh: { high, nonHigh, riskRatio },
  };
}

const labelNoFollowup = (o: PressureOutcome): boolean | null => (o.quality.usable ? o.followup.noFollowupSession : null);
const labelTimedOut = (o: PressureOutcome): boolean | null => (o.quality.usable ? o.followup.nextSessionTimedOut : null);

function dedupeLatestPerLearner(rows: readonly EvaluationPair[]): EvaluationPair[] {
  const latest = new Map<string, EvaluationPair>();
  for (const row of rows) {
    const cur = latest.get(row.snapshot.learnerKey);
    if (!cur) { latest.set(row.snapshot.learnerKey, row); continue; }
    const a = Date.parse(row.snapshot.capturedAt);
    const b = Date.parse(cur.snapshot.capturedAt);
    if (a > b || (a === b && row.snapshot.snapshotId > cur.snapshot.snapshotId)) latest.set(row.snapshot.learnerKey, row);
  }
  return [...latest.values()].sort((x, y) => Date.parse(x.snapshot.capturedAt) - Date.parse(y.snapshot.capturedAt));
}

export function buildEvaluationPairs(
  snapshots: readonly PressureSnapshot[],
  outcomes: readonly PressureOutcome[],
  horizonHours: number,
): EvaluationPair[] {
  const snapBy = new Map(snapshots.map((s) => [s.snapshotId, s]));
  const rows: EvaluationPair[] = [];
  for (const outcome of outcomes) {
    if (outcome.horizonHours !== horizonHours) continue;
    if (!outcome.quality.usable) continue;
    const snapshot = snapBy.get(outcome.snapshotId);
    if (!snapshot || !snapshot.quality.eligible) continue;
    if (outcome.followup.noFollowupSession === null) continue;
    rows.push({ snapshot, outcome });
  }
  return rows.sort((a, b) => Date.parse(a.snapshot.capturedAt) - Date.parse(b.snapshot.capturedAt));
}

export function evaluatePressureCalibration(
  input: { snapshots: PressureSnapshot[]; outcomes: PressureOutcome[] },
  partial: PressureEvaluationOptions = {},
): PressureEvaluationResult {
  const horizonHours = partial.horizonHours ?? PRIMARY_HORIZON_HOURS;
  const minSample = partial.minSample ?? MIN_SAMPLE_FOR_INFERENCE;
  const minStratum = partial.minStratum ?? MIN_STRATUM_SAMPLE;
  const resamples = partial.bootstrapResamples ?? BOOTSTRAP_RESAMPLES;
  const seed = partial.seed ?? BOOTSTRAP_SEED;
  const generatedAt = partial.generatedAt ?? new Date().toISOString();
  const opts = { minSample, minStratum, resamples, seed };

  const outcomesForHorizon = input.outcomes.filter((o) => o.horizonHours === horizonHours);
  const outcomesClosed = outcomesForHorizon.filter((o) => o.quality.usable);
  const rowsAll = buildEvaluationPairs(input.snapshots, input.outcomes, horizonHours);
  const rowsPrimary = dedupeLatestPerLearner(rowsAll);

  const primary = buildAnalysisBlock(rowsPrimary, 'learner_latest', 'noFollowupLearning', labelNoFollowup, opts);
  const snapshotLevel = buildAnalysisBlock(rowsAll, 'snapshot', 'noFollowupLearning', labelNoFollowup, opts);
  const timedOutRows = rowsAll.filter((r) => labelTimedOut(r.outcome) !== null);
  const secondary = buildAnalysisBlock(timedOutRows, 'snapshot', 'nextSessionTimedOut', labelTimedOut, opts);

  // 24h 副结局（早期描述性；当前时点下通常比 72h 有更多闭合窗口）。
  let earlyHorizon: PressureEvaluationResult['earlyHorizon'] = null;
  if (horizonHours !== 24) {
    const earlyPairs = buildEvaluationPairs(input.snapshots, input.outcomes, 24);
    const earlyLearner = dedupeLatestPerLearner(earlyPairs);
    earlyHorizon = {
      horizonHours: 24,
      note: '早期描述性副结局（24h）；不作为主结论，不与 72h 主结局混算。',
      learnerLatest: buildAnalysisBlock(earlyLearner, 'learner_latest', 'noFollowupLearning', labelNoFollowup, opts),
    };
  }

  const strata: StratumResult[] = (['cold_or_immature', 'established'] as const).map((key) => {
    const rows = rowsAll.filter((r) => {
      const cold = r.snapshot.coldStart.firstRecordedState === true || r.snapshot.coldStart.mature === false;
      return key === 'cold_or_immature' ? cold : !cold;
    });
    const labels = rows.map((r) => labelNoFollowup(r.outcome)).filter((v): v is boolean => v !== null);
    const events = labels.filter(Boolean).length;
    const scores: number[] = [];
    const ys: boolean[] = [];
    for (const r of rows) {
      const y = labelNoFollowup(r.outcome);
      const acwr = r.snapshot.state.acwr;
      if (y === null || acwr === null) continue;
      scores.push(acwr);
      ys.push(y);
    }
    return {
      key,
      n: labels.length,
      events,
      eventRate: labels.length > 0 ? events / labels.length : null,
      eventRateCi95: wilsonInterval(events, labels.length),
      aurocAcwr: auroc(scores, ys),
      sufficient: labels.length >= minStratum,
    };
  });

  // 提前量：对「下一节 timeout」事件，回看事件前 7 天内最早一次 fatigueRisk=high 的快照。
  const timedOutEvents = rowsAll.filter((r) => r.outcome.followup.nextSessionTimedOut === true && labelNoFollowup(r.outcome) === false);
  const leadHours: number[] = [];
  let eventsWithPriorSnapshot = 0;
  for (const row of timedOutEvents) {
    const eventMs = Date.parse(row.outcome.followup.firstSessionEndAt ?? row.outcome.followup.firstSessionStartAt ?? '');
    if (!Number.isFinite(eventMs)) continue;
    const lookbackStart = eventMs - LEAD_TIME_LOOKBACK_DAYS * 24 * 3600_000;
    const priors = input.snapshots
      .filter((s) => s.quality.eligible && s.learnerKey === row.snapshot.learnerKey)
      .filter((s) => { const t = Date.parse(s.capturedAt); return t >= lookbackStart && t < eventMs; })
      .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
    if (priors.length > 0) eventsWithPriorSnapshot += 1;
    const flagged = priors.find((s) => s.state.fatigueRisk === 'high');
    if (flagged) leadHours.push(Math.round(((eventMs - Date.parse(flagged.capturedAt)) / 3600_000) * 100) / 100);
  }
  const leadTime: LeadTimeResult = {
    lookbackDays: LEAD_TIME_LOOKBACK_DAYS,
    timedOutEvents: timedOutEvents.length,
    eventsWithPriorSnapshot,
    flaggedEvents: leadHours.length,
    flaggedAtLeast24hBefore: leadHours.filter((h) => h >= 24).length,
    medianLeadHours: median(leadHours),
    leadHours: [...leadHours].sort((a, b) => a - b),
    note: '仅对 nextSessionTimedOut 事件描述；提前量 = timeout 发生时刻（下一节 endTime，缺则 startTime）− 事件前 7 天内最早一条 fatigueRisk=high 快照时刻。样本不足时只作观察，不作结论。',
  };

  // 自评（可选；当前产品无上报通道 → 通常 n=0）。
  const reports = rowsAll.map((r) => r.outcome.selfReport).filter((x): x is NonNullable<PressureOutcome['selfReport']> => x !== null);
  const distribution: Record<string, number> = {};
  for (const r of reports) distribution[String(r.score)] = (distribution[String(r.score)] ?? 0) + 1;
  const selfReport = {
    n: reports.length,
    mean: reports.length > 0 ? Math.round((reports.reduce((sum, r) => sum + r.score, 0) / reports.length) * 1000) / 1000 : null,
    distribution,
    note: '自评 1–5 为可选独立信号（非强制、不污染主流程）；缺失不插补。',
  };

  const qualityReasons: Record<string, number> = {};
  let snapshotsWithConfidence = 0;
  let snapshotsWithRawSessionLss = 0;
  let snapshotsWithBand = 0;
  let coldStartRows = 0;
  for (const s of input.snapshots) {
    if (s.inputs.confidence !== null) snapshotsWithConfidence += 1;
    if (s.inputs.rawSessionLss !== null) snapshotsWithRawSessionLss += 1;
    if (s.state.fatigueRisk !== null) snapshotsWithBand += 1;
    if (s.coldStart.firstRecordedState || s.coldStart.mature === false) coldStartRows += 1;
    for (const reason of s.quality.reasons) qualityReasons[reason] = (qualityReasons[reason] ?? 0) + 1;
  }

  const primaryN = primary.n;
  const primaryEvents = primary.events;
  const gateReasons: string[] = [];
  if (primaryN < minSample) gateReasons.push(`primary learner-level n=${primaryN} < minSample=${minSample}`);
  if (primaryEvents === 0) gateReasons.push('primary events = 0（无法估计区分度）');
  if (primaryN > 0 && primaryEvents === primaryN) gateReasons.push('primary events = n（无阴性，无法估计区分度）');
  if (outcomesClosed.length === 0) gateReasons.push(`no closed ${horizonHours}h outcome windows at ${generatedAt}`);
  const sufficient = primaryN >= minSample && primaryEvents > 0 && primaryEvents < primaryN;

  const warnings: string[] = [];
  if (!sufficient) warnings.push(`insufficient_data：主分析 learner 级 n=${primaryN}（events=${primaryEvents}），低于预注册最小样本 ${minSample} → 不报推断、不改公式/阈值。`);
  if (outcomesForHorizon.length > 0 && outcomesClosed.length === 0) warnings.push(`当前时点 ${generatedAt}：${horizonHours}h 观察窗全部尚未闭合（0/${outcomesForHorizon.length}），窗口未闭合不能当阴性。`);
  if (snapshotsWithConfidence < input.snapshots.length) warnings.push(`${input.snapshots.length - snapshotsWithConfidence}/${input.snapshots.length} 条快照没有 wrapup.evaluation.confidence（保持 null，不填默认值）。`);
  if (reports.length === 0) warnings.push('无自愿自评数据（当前产品无上报通道；自评不计入主结局）。');
  warnings.push('冻结口径：观察性、非随机；不能作因果结论；虚拟学习者默认排除；任何结论只用于提示层，不用于学习准入/封锁。');

  const notes: string[] = [
    '不修改 LSS/KTL/LF/LSB/ACWR 公式与阈值；不拟合任何参数。',
    '所有语义字段来自既有持久化值或 classifyLoad 现成输出；缺失=null，不插补、不用默认语义值。',
    '冷启动单列：firstRecordedState 或 mature=false；不与成熟基座合并解读。',
    'AUROC 95% CI 为确定性 bootstrap（seed=' + seed + '，resamples=' + resamples + '）；n 未达门槛时仅展示数字，不据此下结论。',
    '结论门槛：主分析 learner 级 n≥' + minSample + ' 且事件/非事件均非 0，才可称 min_sample_met；即便如此也只作描述性评估，不自动调参。',
  ];

  return {
    preregId: PRESSURE_PREREG_ID,
    generatedAt,
    horizonHours,
    minSample,
    minStratum,
    outcomeDefinition: {
      target: 'noFollowupLearning',
      definition: `${horizonHours}h 窗口（自快照 capturedAt 起）已闭合，且窗口内没有任何新 teaching_session 开始（startTime > capturedAt 且 ≤ capturedAt+${horizonHours}h）。`,
      closedWindowOnly: true,
    },
    gate: {
      status: sufficient ? 'min_sample_met_descriptive_only' : 'insufficient_data',
      verdict: sufficient ? 'descriptive_only_no_threshold_change' : 'inconclusive',
      primaryN,
      minSample,
      reasons: gateReasons,
      canChangeFormula: false,
    },
    coverage: {
      snapshotsTotal: input.snapshots.length,
      snapshotsEligible: input.snapshots.filter((s) => s.quality.eligible).length,
      outcomesForHorizon: outcomesForHorizon.length,
      outcomesClosed: outcomesClosed.length,
      eligibleClosedPairs: rowsAll.length,
      learnersPrimary: rowsPrimary.length,
      eventsPrimary: primaryEvents,
      coldStartRows,
      establishedRows: input.snapshots.length - coldStartRows,
      snapshotsWithConfidence,
      snapshotsWithRawSessionLss,
      snapshotsWithBand,
      selfReportRows: reports.length,
      snapshotQualityReasons: qualityReasons,
    },
    primary,
    snapshotLevel,
    secondary,
    earlyHorizon,
    strata,
    leadTime,
    selfReport,
    warnings,
    notes,
  };
}

// ── Markdown 渲染 ─────────────────────────────────────────────────────────────
const fmt = (n: number | null | undefined, digits = 3): string => (n === null || n === undefined || !Number.isFinite(n) ? '—' : n.toFixed(digits));
const pct = (n: number | null): string => (n === null ? '—' : `${(n * 100).toFixed(1)}%`);
const ci = (c: [number, number] | null): string => (c ? `[${fmt(c[0])}, ${fmt(c[1])}]` : '—');

function renderAnalysisBlockMd(block: AnalysisBlock, title: string): string[] {
  const lines: string[] = [];
  lines.push(`### ${title}`);
  lines.push('');
  lines.push(`- 分析单位：${block.unit}；target=${block.target}；n=${block.n}；events=${block.events}；eventRate=${pct(block.eventRate)}（95% CI ${pct(block.eventRateCi95 ? block.eventRateCi95[0] : null)}–${pct(block.eventRateCi95 ? block.eventRateCi95[1] : null)}）`);
  lines.push('');
  lines.push('| 分数 | 角色 | n | events | AUROC | 95% CI (bootstrap) | n≥门槛 | 备注 |');
  lines.push('|---|---|---:|---:|---:|---|---|---|');
  for (const s of block.scores) {
    lines.push(`| ${s.label} | ${s.role === 'existing_state' ? '现有状态' : '朴素基线'} | ${s.n} | ${s.events} | ${fmt(s.auroc)} | ${ci(s.ci95)} | ${s.minSampleMet ? '是' : '否'} | ${s.note ?? ''} |`);
  }
  lines.push('');
  lines.push('按现有 `fatigueRisk` 档的结局发生率（Wilson 95% CI；n<门槛只展示、不推断）：');
  lines.push('');
  lines.push('| 档 | n | events | 发生率 | 95% CI | n≥门槛 |');
  lines.push('|---|---:|---:|---:|---|---|');
  for (const c of block.byFatigueBand) lines.push(`| ${c.band} | ${c.n} | ${c.events} | ${pct(c.rate)} | ${pct(c.ci95 ? c.ci95[0] : null)}–${pct(c.ci95 ? c.ci95[1] : null)} | ${c.sufficient ? '是' : '否'} |`);
  lines.push('');
  lines.push(`- 档位单调性（low ≤ medium ≤ high；三档均达 n≥门槛才计算）：${block.bandMonotonic === null ? '—（样本不足）' : block.bandMonotonic ? '单调' : '非单调（评审失效信号）'}`);
  lines.push(`- high vs 非 high：high ${block.highVsNonHigh.high.events}/${block.highVsNonHigh.high.n}（${pct(block.highVsNonHigh.high.rate)}） vs 非 high ${block.highVsNonHigh.nonHigh.events}/${block.highVsNonHigh.nonHigh.n}（${pct(block.highVsNonHigh.nonHigh.rate)}）；riskRatio=${fmt(block.highVsNonHigh.riskRatio)}`);
  lines.push('');
  return lines;
}

export function renderPressureEvaluationMarkdown(result: PressureEvaluationResult): string {
  const lines: string[] = [];
  lines.push('# 压力/疲劳校准评估报告（自动生成）');
  lines.push('');
  lines.push(`> 预注册：${result.preregId} ｜ 生成时间：${result.generatedAt} ｜ 观察窗：${result.horizonHours}h ｜ 最低样本：${result.minSample}（learner 级）`);
  lines.push('> 口径：**只评估、不调参**；不改 LSS/KTL/LF/LSB/ACWR 公式或阈值；缺失=null，不插补；虚拟学习者默认排除。');
  lines.push('');
  lines.push('## 0. 结论闸门');
  lines.push('');
  lines.push(`- status = **${result.gate.status}**；verdict = **${result.gate.verdict}**；canChangeFormula = ${String(result.gate.canChangeFormula)}`);
  lines.push(`- 主分析 learner 级 n = **${result.gate.primaryN}** / 门槛 ${result.gate.minSample}；events = ${result.primary.events}`);
  for (const reason of result.gate.reasons) lines.push(`- gate reason：${reason}`);
  lines.push('');
  lines.push('## 1. 覆盖与数据质量');
  lines.push('');
  const c = result.coverage;
  lines.push('| 指标 | 值 |');
  lines.push('|---|---:|');
  lines.push(`| 快照总数 / eligible | ${c.snapshotsTotal} / ${c.snapshotsEligible} |`);
  lines.push(`| ${result.horizonHours}h 结局数 / 闭合 / eligible 配对 | ${c.outcomesForHorizon} / ${c.outcomesClosed} / ${c.eligibleClosedPairs} |`);
  lines.push(`| 主分析 learner 数 / events | ${c.learnersPrimary} / ${c.eventsPrimary} |`);
  lines.push(`| 冷启动快照（firstRecordedState 或 mature=false） | ${c.coldStartRows} |`);
  lines.push(`| 带 raw sessionLss / confidence / fatigueRisk 档的快照 | ${c.snapshotsWithRawSessionLss} / ${c.snapshotsWithConfidence} / ${c.snapshotsWithBand} |`);
  lines.push(`| 自愿自评行 | ${c.selfReportRows} |`);
  lines.push('');
  if (Object.keys(c.snapshotQualityReasons).length > 0) {
    lines.push(`- 快照不合格原因计数：${Object.entries(c.snapshotQualityReasons).map(([k, v]) => `${k}=${v}`).join('，')}`);
    lines.push('');
  }
  lines.push('## 2. 主分析（learner 级，每 learner 取最新可用快照）');
  lines.push('');
  lines.push(`- 结局定义：${result.outcomeDefinition.definition}`);
  lines.push('');
  lines.push(...renderAnalysisBlockMd(result.primary, '主结局 noFollowupLearning'));
  lines.push('## 3. 副结局（描述性）');
  lines.push('');
  lines.push(...renderAnalysisBlockMd(result.secondary, '下一节 timeout（nextSessionTimedOut，仅窗口闭合且有下一节）'));
  lines.push(...renderAnalysisBlockMd(result.snapshotLevel, '快照级（未去重，仅参考，不作主结论）'));
  if (result.earlyHorizon) {
    lines.push(`## 4. 早期副结局（${result.earlyHorizon.horizonHours}h）`);
    lines.push('');
    lines.push(`> ${result.earlyHorizon.note}`);
    lines.push('');
    lines.push(...renderAnalysisBlockMd(result.earlyHorizon.learnerLatest, '24h noFollowupLearning（learner 级）'));
  }
  lines.push('## 5. 冷启动分层（快照级，描述性）');
  lines.push('');
  lines.push('| 层 | n | events | 发生率 | 95% CI | ACWR AUROC | n≥门槛 |');
  lines.push('|---|---:|---:|---:|---|---:|---|');
  for (const s of result.strata) {
    lines.push(`| ${s.key} | ${s.n} | ${s.events} | ${pct(s.eventRate)} | ${pct(s.eventRateCi95 ? s.eventRateCi95[0] : null)}–${pct(s.eventRateCi95 ? s.eventRateCi95[1] : null)} | ${fmt(s.aurocAcwr)} | ${s.sufficient ? '是' : '否'} |`);
  }
  lines.push('');
  lines.push('## 6. 提前量（lead time，描述性）');
  lines.push('');
  const lt = result.leadTime;
  lines.push(`- 下一节 timeout 事件：${lt.timedOutEvents}；有事件前快照：${lt.eventsWithPriorSnapshot}；被 high 标记：${lt.flaggedEvents}；≥24h 前标记：${lt.flaggedAtLeast24hBefore}；中位提前小时数：${fmt(lt.medianLeadHours)}`);
  lines.push(`- 口径：${lt.note}`);
  lines.push('');
  lines.push('## 7. 自愿自评（可选独立信号）');
  lines.push('');
  lines.push(`- n=${result.selfReport.n}；mean=${fmt(result.selfReport.mean)}；distribution=${JSON.stringify(result.selfReport.distribution)}`);
  lines.push(`- ${result.selfReport.note}`);
  lines.push('');
  lines.push('## 8. 警告与说明');
  lines.push('');
  for (const w of result.warnings) lines.push(`- ⚠️ ${w}`);
  for (const n of result.notes) lines.push(`- ${n}`);
  lines.push('');
  return lines.join('\n');
}
