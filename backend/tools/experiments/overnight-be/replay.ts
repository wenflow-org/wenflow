/**
 * E3：旧/新课回放比较 + evidenceMode 可见性汇总（纯函数；不写库）。
 *
 * 输入是既有的一次性对比产物 `p1-human-browser/course-reform-comparison.json`
 * （旧 task-1-0 legacy met=true / 新 task-2-0 v2 met=false；**非随机 N=3，不是 A/B**）
 * 与 DB teaching_sessions 行的证据模式汇总。
 */

export type ReplayEvidenceMode = 'v2' | 'legacy' | 'unknown';

export interface RawReformSession { key?: unknown; label?: unknown; evidence?: unknown; durationMin?: unknown; teachingTurns?: unknown; checkpointCount?: unknown; phase?: unknown; }
export interface RawReformComparison { at?: unknown; pathId?: unknown; note?: unknown; sessions?: unknown; task20Checks?: unknown; task20FailedChecks?: unknown; }

export interface ReplaySessionRow {
  key: string;
  label: string;
  evidenceMode: ReplayEvidenceMode;
  met: boolean | null;
  independentCount: number | null;
  requiredIndependent: number | null;
  evidenceCount: number | null;
  dialogueEvidenceCount: number | null;
  coveredCount: number;
  missingCount: number;
  coveredKcs: string[];
  missingKcs: string[];
  durationMin: number | null;
  teachingTurns: number | null;
  checkpointCount: number | null;
  awaitingAtClosure: boolean | null;
  flags: string[];
}

export interface ReplayCheck { name: string; pass: boolean; }

export interface ReplayView {
  at: string | null;
  pathId: string | null;
  note: string;
  sessions: ReplaySessionRow[];
  checks: ReplayCheck[];
  checksPassed: number;
  checksTotal: number;
  baselineKey: string | null;
  latestKey: string | null;
  noteIsRandomizedAb: false;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arrStr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function normalizeReformComparison(raw: unknown): ReplayView | null {
  if (!isObj(raw)) return null;
  const rawSessions = raw.sessions;
  if (!Array.isArray(rawSessions) || rawSessions.length === 0) return null;
  const sessions: ReplaySessionRow[] = [];
  for (const item of rawSessions) {
    if (!isObj(item)) continue;
    const key = str(item.key);
    if (!key) continue;
    const evidence = isObj(item.evidence) ? item.evidence : {};
    const modeRaw = str(evidence.mode);
    const evidenceMode: ReplayEvidenceMode = modeRaw === 'v2' ? 'v2' : modeRaw === 'legacy' ? 'legacy' : 'unknown';
    const met = typeof evidence.met === 'boolean' ? evidence.met : null;
    const independentCount = numOrNull(evidence.independentCount);
    const requiredIndependent = numOrNull(evidence.requiredIndependent);
    const dialogueEvidenceCount = numOrNull(evidence.dialogueEvidenceCount);
    const coveredKcs = arrStr(evidence.coveredKcs);
    const missingKcs = arrStr(evidence.missingKcs);
    const phase = isObj(item.phase) ? item.phase : null;
    const flags: string[] = [];
    if (evidenceMode === 'legacy') flags.push('legacy_evidence_mode');
    if (met === true && evidenceMode === 'legacy') flags.push('legacy_met_true');
    if (met === true && independentCount !== null && requiredIndependent !== null && independentCount < requiredIndependent) flags.push('met_true_below_required_independent');
    if (evidenceMode === 'v2' && dialogueEvidenceCount !== null && dialogueEvidenceCount > 0) flags.push('v2_with_dialogue_evidence');
    if (met === false && missingKcs.length === 0 && coveredKcs.length > 0) flags.push('met_false_without_missing_kc');
    sessions.push({
      key,
      label: str(item.label) ?? key,
      evidenceMode,
      met,
      independentCount,
      requiredIndependent,
      evidenceCount: numOrNull(evidence.evidenceCount),
      dialogueEvidenceCount,
      coveredCount: coveredKcs.length,
      missingCount: missingKcs.length,
      coveredKcs,
      missingKcs,
      durationMin: numOrNull(item.durationMin),
      teachingTurns: numOrNull(item.teachingTurns),
      checkpointCount: numOrNull(item.checkpointCount),
      awaitingAtClosure: phase && typeof phase.awaitingAtClosure === 'boolean' ? phase.awaitingAtClosure : null,
      flags,
    });
  }
  if (sessions.length === 0) return null;
  const checks: ReplayCheck[] = [];
  if (isObj(raw.task20Checks)) {
    for (const [name, value] of Object.entries(raw.task20Checks)) checks.push({ name, pass: value === true });
  }
  return {
    at: str(raw.at),
    pathId: str(raw.pathId),
    note: str(raw.note) ?? '',
    sessions,
    checks,
    checksPassed: checks.filter((c) => c.pass).length,
    checksTotal: checks.length,
    baselineKey: sessions[0].key,
    latestKey: sessions[sessions.length - 1].key,
    noteIsRandomizedAb: false,
  };
}

/** 两节课回放逐字段差异（只列不同字段；不做因果解读）。 */
export function diffReplaySessions(a: ReplaySessionRow, b: ReplaySessionRow): Array<{ field: string; baseline: unknown; latest: unknown }> {
  const fields: Array<keyof ReplaySessionRow> = [
    'evidenceMode', 'met', 'independentCount', 'requiredIndependent', 'evidenceCount', 'dialogueEvidenceCount',
    'coveredCount', 'missingCount', 'durationMin', 'teachingTurns', 'checkpointCount', 'awaitingAtClosure',
  ];
  const diffs: Array<{ field: string; baseline: unknown; latest: unknown }> = [];
  for (const f of fields) if (a[f] !== b[f]) diffs.push({ field: String(f), baseline: a[f], latest: b[f] });
  return diffs;
}

// ── DB teaching_sessions 汇总（evidenceMode 可见性）──────────────────────────
export interface RawLessonSessionRow {
  id: string;
  userId: string;
  status: string;
  startTime: Date | string;
  teachingState: string | null;
  wrapup: string | null;
}

export interface LessonSummary {
  total: number;
  byStatus: Record<string, number>;
  byEvidenceMode: { v2: number; unset: number };
  completedByEvidenceMode: { v2: number; unset: number };
  learnersWithV2: number;
  /** v2 会话列表（脱敏：仅 sessionKey 前 12 位哈希 + 状态/时间）。 */
  v2Sessions: Array<{ sessionRef: string; status: string; startAt: string }>;
}

function parseObj(text: string | null | undefined): Obj | null {
  if (!text) return null;
  try { const parsed: unknown = JSON.parse(text); return isObj(parsed) ? parsed : null; } catch { return null; }
}

function shortRef(id: string): string {
  // 仅展示用：不暴露完整 session id（可能内嵌 userId）。
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
  return `ses_${h.toString(16).padStart(8, '0')}`;
}

export function summarizeLessonSessions(rows: readonly RawLessonSessionRow[]): LessonSummary {
  const byStatus: Record<string, number> = {};
  const byEvidenceMode = { v2: 0, unset: 0 };
  const completedByEvidenceMode = { v2: 0, unset: 0 };
  const v2Learners = new Set<string>();
  const v2Sessions: LessonSummary['v2Sessions'] = [];
  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    const state = parseObj(row.teachingState);
    const wrapup = parseObj(row.wrapup);
    const artifacts = state && isObj(state.sessionArtifacts) ? state.sessionArtifacts : null;
    const lessonReport = artifacts && isObj(artifacts.lessonReport) ? artifacts.lessonReport : null;
    const mode = state?.evidenceMode === 'v2' || lessonReport?.evidenceMode === 'v2' || wrapup?.evidenceMode === 'v2' ? 'v2' : 'unset';
    byEvidenceMode[mode] += 1;
    if (row.status === 'completed') completedByEvidenceMode[mode] += 1;
    if (mode === 'v2') {
      v2Learners.add(row.userId);
      v2Sessions.push({ sessionRef: shortRef(row.id), status: row.status, startAt: new Date(row.startTime).toISOString() });
    }
  }
  v2Sessions.sort((a, b) => a.startAt.localeCompare(b.startAt));
  return { total: rows.length, byStatus, byEvidenceMode, completedByEvidenceMode, learnersWithV2: v2Learners.size, v2Sessions };
}
