/**
 * 合成压力校准夹具（仅用于 selftest / 单测，**不是真实证据，也不得进真实报告数字**）。
 *
 * 构造 40 个 learner 的多场景：高/中/低 fatigueRisk、冷启动（mature=false, acwr=null）、
 * 上一次状态（previous）、缺失 confidence/rawSessionLss、下一节 timeout、少量自评。
 * 通过真实采集器 collectPressureDataset 走完整字段组装路径，避免「测试绕过实现」。
 */
import { collectPressureDataset, type PressureCollectedDataset, type RawPressureMetricRow, type RawPressureSessionRow, type RawPressureUserRow } from './pressure-collect';
import { PRESSURE_SELF_REPORT_SCHEMA, type PressureSelfReport } from './pressure-schema';

export const FIXTURE_SALT = 'pressure-fixture-salt-v1';
export const FIXTURE_NOW = '2026-12-31T00:00:00.000Z';

function iso(ms: number): string { return new Date(ms).toISOString(); }

export interface SyntheticPressureFixture extends PressureCollectedDataset {
  label: 'SYNTHETIC-FIXTURE-NOT-EVIDENCE';
  selfReports: PressureSelfReport[];
}

export function buildSyntheticPressureFixture(): SyntheticPressureFixture {
  const nowMs = Date.parse(FIXTURE_NOW);
  const baseMs = nowMs - 10 * 24 * 3600_000;
  const users: RawPressureUserRow[] = [];
  const metrics: RawPressureMetricRow[] = [];
  const sessions: RawPressureSessionRow[] = [];

  // 组定义：[ktl, lf, 人数, 无后续人数]。acwr = lf/ktl（ktl>=2.5 才有值）。
  const groups: Array<{ ktl: number; lf: number; count: number; noFollowup: number; timeouts: number }> = [
    { ktl: 5.0, lf: 8.0, count: 12, noFollowup: 9, timeouts: 2 }, // high: acwr 1.6
    { ktl: 5.0, lf: 6.0, count: 8, noFollowup: 4, timeouts: 1 },  // medium: acwr 1.2
    { ktl: 5.0, lf: 4.0, count: 20, noFollowup: 4, timeouts: 1 }, // low: acwr 0.8
  ];
  let learnerIdx = 0;
  const addLearner = (opts: { ktl: number; lf: number; noFollowup: boolean; timeout: boolean; coldStart: boolean; withPrevious: boolean; confidence: number | null }): string => {
    const idx = learnerIdx;
    learnerIdx += 1;
    const userId = `fixture-user-${String(idx).padStart(3, '0')}`;
    const pathId = `fixture-path-${idx % 5}`;
    const capturedMs = baseMs + idx * 90 * 60_000; // 每 1.5h 一个快照
    users.push({ id: userId, isVirtualLearner: false, isAdmin: false, deletedAt: null });
    const pushMetric = (id: string, atMs: number, ktl: number, lf: number, sessionId: string | null): void => {
      metrics.push({
        id, userId, pathId, metricType: 'learning_state', lss: 3.2, ktl, lf, lsb: ktl - lf,
        committed: true, synthetic: false, metricVersion: 'state-v2', sourceKey: null,
        metadata: JSON.stringify({ version: 'state-v2', committed: true, source: 'teaching-wrapup', pathId, sessionId }),
        calculatedAt: iso(atMs),
      });
    };
    const lessonId = `fixture-session-${idx}-lesson`;
    const lessonStart = capturedMs - 30 * 60_000;
    const evaluation: Record<string, unknown> = {
      sessionLss: 3.2, sessionKtl: opts.ktl, sessionLf: opts.lf,
      metricTiers: { sessionKtl: 'mid', sessionLss: 'low', sessionLf: 'low' },
      metricEvidence: { sessionLss: 'fixture evidence present (placeholder, not a semantic claim)' },
    };
    if (opts.confidence !== null) evaluation.confidence = opts.confidence;
    sessions.push({
      id: lessonId, userId, learningPathId: pathId, taskId: `fixture-task-${idx}`, status: 'completed',
      startTime: iso(lessonStart), endTime: iso(capturedMs),
      wrapup: JSON.stringify({
        status: 'complete', duration: 20, evaluation,
        evidence: { turnCount: 6, avgUnderstanding: 0.7, avgEngagement: 0.6 },
      }),
    });
    if (opts.withPrevious) {
      const prevMs = capturedMs - 48 * 3600_000;
      pushMetric(`metric-${idx}-prev`, prevMs, 5.0, 4.0, null);
    }
    pushMetric(`metric-${idx}-current`, capturedMs, opts.ktl, opts.lf, lessonId);
    if (!opts.noFollowup) {
      const followupStart = capturedMs + 6 * 3600_000;
      const status = opts.timeout ? 'timeout' : 'completed';
      sessions.push({
        id: `fixture-session-${idx}-followup`, userId, learningPathId: pathId, taskId: `fixture-task-${idx}-next`, status,
        startTime: iso(followupStart), endTime: iso(followupStart + (status === 'timeout' ? 2 * 3600_000 : 20 * 60_000)),
        wrapup: JSON.stringify({ status: status === 'timeout' ? 'summary-only' : 'complete', duration: status === 'timeout' ? 0 : 18, evaluation: null, evidence: { turnCount: 2 } }),
      });
    }
    return userId;
  };

  for (const g of groups) {
    for (let k = 0; k < g.count; k += 1) {
      const globalIdx = learnerIdx;
      addLearner({
        ktl: g.ktl, lf: g.lf,
        noFollowup: k < g.noFollowup,
        timeout: k >= g.noFollowup && k < g.noFollowup + g.timeouts,
        coldStart: false,
        withPrevious: g.ktl === 5.0 && g.lf === 8.0 && k >= g.noFollowup, // 部分 high 有上一次低风险状态
        confidence: globalIdx % 9 === 0 ? null : 0.85,
      });
    }
  }
  // 冷启动组：mature=false（ktl < 2.5）→ acwr=null，全部有后续学习（无事件）。
  for (let k = 0; k < 6; k += 1) {
    addLearner({ ktl: 1.5, lf: 1.0, noFollowup: false, timeout: false, coldStart: true, withPrevious: false, confidence: 0.5 });
  }
  // 虚拟学习者 + synthetic/uncommitted 干扰行：默认应被排除。
  users.push({ id: 'fixture-virtual-1', isVirtualLearner: true, isAdmin: false, deletedAt: null });
  metrics.push({
    id: 'metric-virtual-1', userId: 'fixture-virtual-1', pathId: 'fixture-path-0', metricType: 'learning_state',
    lss: 5, ktl: 5, lf: 9, lsb: -4, committed: true, synthetic: false, metricVersion: 'state-v2', sourceKey: null,
    metadata: JSON.stringify({ source: 'teaching-wrapup' }), calculatedAt: iso(baseMs),
  });
  metrics.push({
    id: 'metric-synthetic-1', userId: 'fixture-user-000', pathId: 'fixture-path-0', metricType: 'learning_state',
    lss: 5, ktl: 5, lf: 7.5, lsb: -2.5, committed: true, synthetic: true, metricVersion: 'state-v2', sourceKey: null,
    metadata: JSON.stringify({ source: 'teaching-wrapup' }), calculatedAt: iso(baseMs + 10 * 60_000),
  });
  metrics.push({
    id: 'metric-other-source-1', userId: 'fixture-user-000', pathId: 'fixture-path-0', metricType: 'learning_state',
    lss: 5, ktl: 5, lf: 7.5, lsb: -2.5, committed: true, synthetic: false, metricVersion: 'state-v2', sourceKey: null,
    metadata: JSON.stringify({ source: 'acwr-controlled-seed' }), calculatedAt: iso(baseMs + 12 * 60_000),
  });

  // 只需前 5 个 learner 的真实 learnerKey 来挂自评（1–5 分，独立信号）。
  // 先跑一次采集拿到 learnerKey 映射（确定性），再补自评重跑。
  const firstPass = collectPressureDataset({ users, metrics, sessions }, { salt: FIXTURE_SALT, now: new Date(FIXTURE_NOW), sources: ['teaching-wrapup'] });
  const keys = firstPass.snapshots.map((s) => s.learnerKey);
  const selfReportRows = keys.slice(0, 5).map((learnerKey, i) => ({
    learnerKey,
    reportedAt: iso(baseMs + i * 90 * 60_000 + 9 * 3600_000),
    score: [2, 3, 3, 4, 5][i],
    source: 'voluntary_checkin' as const,
  }));
  const dataset = collectPressureDataset({ users, metrics, sessions, selfReports: selfReportRows }, { salt: FIXTURE_SALT, now: new Date(FIXTURE_NOW), sources: ['teaching-wrapup'] });
  const selfReports: PressureSelfReport[] = selfReportRows.map((r) => ({ schema: PRESSURE_SELF_REPORT_SCHEMA, ...r }));
  return { label: 'SYNTHETIC-FIXTURE-NOT-EVIDENCE', ...dataset, selfReports };
}
