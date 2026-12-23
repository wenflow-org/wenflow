import {
  assignPairedArms,
  judgeAgreement,
  pairedBinarySummary,
  validateAbDesign,
  type AbDesign,
  type AbPairDesign,
} from '../ab-analysis';
import { buildSevenDayDelayedQueue, isQualifyingTransferEvidence, type RawVerificationEvidenceRow } from '../delayed-verification';
import { normalizeReformComparison, summarizeLessonSessions, diffReplaySessions } from '../replay';
import { buildDashboardModel, escapeHtml, renderDashboardHtml, renderDashboardMarkdown } from '../dashboard';
import { evaluatePressureCalibration } from '../pressure-calibration';
import { buildSyntheticPressureFixture, FIXTURE_NOW } from '../pressure-fixture';

const DAY = 24 * 3600_000;

describe('E1 预注册 A/B：设计校验 / 配对内随机 / 配对统计 / 金标一致性', () => {
  const makePairs = (): AbPairDesign[] => {
    const topics = ['topic-a', 'topic-b', 'topic-c'];
    const pairs: AbPairDesign[] = [];
    for (let i = 0; i < 20; i += 1) {
      pairs.push({ pairId: `pair-${i}`, topicId: topics[i % topics.length], learnerIds: [`learner-${i}-a`, `learner-${i}-b`] });
    }
    return pairs;
  };
  const design = (): AbDesign => ({
    designId: 'e1-ab-v1',
    topics: ['topic-a', 'topic-b', 'topic-c'],
    pairs: makePairs(),
    primaryOutcome: 'far_transfer_7d',
  });

  it('设计校验：3–5 主题、≥20 对、每主题有对、无重复学习者；反例全部报错', () => {
    expect(validateAbDesign(design())).toEqual([]);
    const twoTopics = design();
    twoTopics.topics = ['topic-a', 'topic-b'];
    expect(validateAbDesign(twoTopics).join(' ')).toContain('minTopics=3');
    const tooManyTopics = design();
    tooManyTopics.topics = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(validateAbDesign(tooManyTopics).join(' ')).toContain('maxTopics=5');
    const tooFewPairs = design();
    tooFewPairs.pairs = tooFewPairs.pairs.slice(0, 19);
    expect(validateAbDesign(tooFewPairs).join(' ')).toContain('pairs=19 < minPairs=20');
    const dup = design();
    dup.pairs[1].learnerIds[0] = dup.pairs[0].learnerIds[0];
    expect(validateAbDesign(dup).join(' ')).toContain('appears in multiple pairs');
    const unknownTopic = design();
    unknownTopic.pairs[0].topicId = 'topic-x';
    expect(validateAbDesign(unknownTopic).join(' ')).toContain('topicId not in topics');
    const noPairTopic = design();
    noPairTopic.topics.push('topic-empty');
    expect(validateAbDesign(noPairTopic).join(' ')).toContain('topic has no pair');
    const sameLearner = design();
    sameLearner.pairs[0].learnerIds = ['same', 'same'];
    expect(validateAbDesign(sameLearner).join(' ')).toContain('learners must differ');
  });

  it('配对内分配：确定性、每对 control≠treatment、覆盖全部学习者、输入顺序无关、salt 改变分组', () => {
    const pairs = makePairs();
    const a = assignPairedArms(pairs, 'salt-1');
    const b = assignPairedArms(pairs, 'salt-1');
    expect(a).toEqual(b);
    expect(a.length).toBe(20);
    for (const row of a) {
      expect(row.control).not.toBe(row.treatment);
      const src = pairs.find((p) => p.pairId === row.pairId)!;
      expect([row.control, row.treatment].sort()).toEqual([...src.learnerIds].sort());
    }
    const allLearners = new Set(a.flatMap((r) => [r.control, r.treatment]));
    expect(allLearners.size).toBe(40);
    const reversed = assignPairedArms(pairs.map((p) => ({ ...p, learnerIds: [p.learnerIds[1], p.learnerIds[0]] as [string, string] })), 'salt-1');
    expect(reversed).toEqual(a);
    const other = assignPairedArms(pairs, 'salt-2');
    expect(other).not.toEqual(a);
    // 每对仍有 1 control + 1 treatment
    expect(other.every((r) => r.control !== r.treatment)).toBe(true);
  });

  it('配对二分类摘要：20 对 b=10,c=2 的 McNemar 精确值/风险差/方向；<20 对不报 p', () => {
    const control: boolean[] = [...Array(10).fill(false), true, true, ...Array(8).fill(false)];
    const treatment: boolean[] = [...Array(10).fill(true), false, false, ...Array(8).fill(false)];
    const s = pairedBinarySummary(control, treatment);
    expect(s.nPairs).toBe(20);
    expect(s.treatmentOnly).toBe(10);
    expect(s.controlOnly).toBe(2);
    expect(s.bothFailure).toBe(8);
    expect(s.discordant).toBe(12);
    expect(s.controlRate).toBeCloseTo(0.1, 10);
    expect(s.treatmentRate).toBeCloseTo(0.5, 10);
    expect(s.riskDifference).toBeCloseTo(0.4, 10);
    expect(s.mcnemarP).toBeCloseTo(158 / 4096, 12);
    expect(s.direction).toBe('treatment_higher');
    expect(s.inferentialReady).toBe(true);
    expect(s.controlRateCi95).not.toBeNull();
    expect(s.treatmentRateCi95).not.toBeNull();
    const short = pairedBinarySummary(control.slice(0, 10), treatment.slice(0, 10));
    expect(short.nPairs).toBe(10);
    expect(short.mcnemarP).toBeNull();
    expect(short.inferentialReady).toBe(false);
    expect(short.notes.join(' ')).toContain('minPairs=20');
    const tie = pairedBinarySummary([true, true], [true, true]);
    expect(tie.direction).toBe('tie');
    expect(tie.discordant).toBe(0);
    expect(tie.mcnemarP).toBeNull();
    expect(() => pairedBinarySummary([true], [true, false])).toThrow(/equal length/);
  });

  it('独立 judge 一致率：20 条 po=0.9/κ=0.8 → minGoldMet；5 条 → 未达金标门槛', () => {
    const a = [...Array(10).fill('yes'), ...Array(10).fill('no')];
    const b = [...Array(9).fill('yes'), 'no', ...Array(9).fill('no'), 'yes'];
    const r = judgeAgreement(a, b);
    expect(r.n).toBe(20);
    expect(r.observedAgreement).toBeCloseTo(0.9, 10);
    expect(r.kappa).toBeCloseTo(0.8, 10);
    expect(r.minGoldMet).toBe(true);
    const short = judgeAgreement(['a', 'b', 'a', 'b', 'a'], ['a', 'b', 'a', 'a', 'b']);
    expect(short.n).toBe(5);
    expect(short.minGoldMet).toBe(false);
    expect(short.note).toContain('n=5 < 20');
  });
});

describe('E2 7 天延迟迁移验证队列：字段运输 / 周期 / 桶 / 不写回', () => {
  const t0 = Date.parse('2026-12-01T00:00:00.000Z');
  const now = new Date(t0 + 8 * DAY); // 2026-12-09
  const row = (id: string, userId: string, at: number, payload: Record<string, unknown> | null, overrides: Partial<RawVerificationEvidenceRow> = {}): RawVerificationEvidenceRow => ({
    id, userId, pathId: 'p-1', evidenceType: 'transfer:evidence', occurredAt: new Date(at).toISOString(),
    payload: payload === null ? null : JSON.stringify(payload),
    ...overrides,
  });
  const good = (extra: Record<string, unknown> = {}) => ({
    independent: true, correct: true, status: 'active', truthCardSourceStatus: 'verified',
    conceptId: 'concept-1', kcId: 'kc-1', kcName: '概念一', quote: { text: '我不太确定，大概是这样' }, ...extra,
  });
  const evidence: RawVerificationEvidenceRow[] = [
    // A / concept-1：同一周期内两条 → 1 个 candidate，basis 2
    row('ev-1', 'e2-user-a', t0, good()),
    row('ev-2', 'e2-user-a', t0 + 2 * 3600_000, good()),
    // A / concept-2：周期1 due；周期2 upcoming
    row('ev-3', 'e2-user-a', t0 + 3600_000, good({ conceptId: 'concept-2', kcName: '概念二' })),
    row('ev-4', 'e2-user-a', t0 + 11 * DAY, good({ conceptId: 'concept-2', kcName: '概念二' })),
    // B / concept-3：久远 → missed
    row('ev-5', 'e2-user-b', t0 - 20 * DAY, good({ conceptId: 'concept-3', kcName: '概念三' })),
    // D / concept-4：quote 文本语义消极但显式字段合格 → 仍入队（不做文本语义判断）
    row('ev-6', 'e2-user-d', t0 + 3 * 3600_000, good({ conceptId: 'concept-4', kcName: '概念四' })),
    // 不合格：显式字段不满足
    row('ev-n1', 'e2-user-a', t0, good({ independent: false })),
    row('ev-n2', 'e2-user-a', t0, good({ correct: false })),
    row('ev-n3', 'e2-user-a', t0, good({ status: 'needs_review' })),
    row('ev-n4', 'e2-user-a', t0, good({ truthCardSourceStatus: 'draft' })),
    row('ev-n5', 'e2-user-a', t0, good(), { evidenceType: 'lesson:completed' }),
    // 缺 concept 字段 → skippedMissingConcept
    row('ev-m1', 'e2-user-a', t0, { independent: true, correct: true, status: 'active', truthCardSourceStatus: 'verified' }),
  ];

  it('显式字段资格判定：不读 quote 文本；每个不合格条件单独拦截', () => {
    expect(isQualifyingTransferEvidence(row('q1', 'u', t0, good())).qualifies).toBe(true);
    expect(isQualifyingTransferEvidence(row('q2', 'u', t0, good({ quote: { text: '我完全不会' } }))).qualifies).toBe(true);
    expect(isQualifyingTransferEvidence(row('q3', 'u', t0, good({ independent: false }))).reason).toBe('not_independent');
    expect(isQualifyingTransferEvidence(row('q4', 'u', t0, good({ correct: false }))).reason).toBe('not_correct');
    expect(isQualifyingTransferEvidence(row('q5', 'u', t0, { ...good(), status: 'needs_review' })).reason).toBe('status_not_active');
    expect(isQualifyingTransferEvidence(row('q6', 'u', t0, { ...good(), truthCardSourceStatus: 'draft' })).reason).toBe('truthcard_not_verified');
    expect(isQualifyingTransferEvidence(row('q7', 'u', t0, good({ conceptId: undefined, kcId: undefined, kcName: undefined }))).reason).toBe('missing_concept_ref');
    expect(isQualifyingTransferEvidence(row('q8', 'u', t0, good(), { evidenceType: 'lesson:completed' })).reason).toBe('not_transfer_evidence');
  });

  it('队列：候选 5 个；同一周期合并、跨窗口新周期、due/upcoming/missed 正确；全部 writeback=not_applied', () => {
    const q = buildSevenDayDelayedQueue(evidence, { now, salt: 'e2-salt' });
    expect(q.counts.evidenceRowsScanned).toBe(evidence.length);
    expect(q.counts.qualifyingEvidence).toBe(6);
    expect(q.counts.skippedNotQualifying).toBe(5);
    expect(q.counts.skippedMissingConcept).toBe(1);
    expect(q.counts.candidates).toBe(5);
    expect(q.counts.due).toBe(3);
    expect(q.counts.upcoming).toBe(1);
    expect(q.counts.missed).toBe(1);
    expect(q.delayDays).toBe(7);
    expect(q.windowDays).toBe(3);
    expect(q.candidates.every((c) => c.writeback === 'not_applied')).toBe(true);
    expect(q.candidates.every((c) => c.candidateId.startsWith('cand_') && c.learnerKey.startsWith('lrn_'))).toBe(true);
    const c1 = q.candidates.filter((c) => c.conceptRef === 'concept-1');
    expect(c1.length).toBe(1);
    expect(c1[0].basisEvidenceRefs.length).toBe(2);
    expect(c1[0].bucket).toBe('due');
    expect(c1[0].dueAt).toBe(new Date(t0 + 7 * DAY).toISOString());
    expect(c1[0].windowEndsAt).toBe(new Date(t0 + 10 * DAY).toISOString());
    const c2 = q.candidates.filter((c) => c.conceptRef === 'concept-2');
    expect(c2.map((c) => c.bucket).sort()).toEqual(['due', 'upcoming']);
    expect(q.candidates.find((c) => c.conceptRef === 'concept-3')!.bucket).toBe('missed');
    expect(q.candidates.find((c) => c.conceptRef === 'concept-4')!.bucket).toBe('due');
    const rawJson = JSON.stringify(q);
    expect(rawJson).not.toContain('e2-user-a');
    expect(rawJson).not.toContain('ev-1');
    expect(q.notes.join(' ')).toContain('不是 24–72h');
  });

  it('幂等与 salt 敏感性：重复构建相等；换 salt 候选 id/learnerKey 变、桶不变', () => {
    const a = buildSevenDayDelayedQueue(evidence, { now, salt: 'e2-salt' });
    const b = buildSevenDayDelayedQueue(evidence, { now, salt: 'e2-salt' });
    const c = buildSevenDayDelayedQueue(evidence, { now, salt: 'other' });
    expect(a).toEqual(b);
    expect(a.candidates.map((x) => x.bucket)).toEqual(c.candidates.map((x) => x.bucket));
    expect(a.candidates[0].candidateId).not.toBe(c.candidates[0].candidateId);
    expect(a.candidates[0].learnerKey).not.toBe(c.candidates[0].learnerKey);
  });
});

describe('E3 旧/新课回放、evidenceMode 可见性与看板渲染', () => {
  const rawComparison = {
    at: '2026-12-17T12:49:45.367Z',
    pathId: 'p-1',
    note: 'Temporal/process comparison, not a randomized A/B: differ in content/stage; scripted learner replies.',
    sessions: [
      {
        key: 'baseline_task1_0', label: '修复前基线（旧账本）', durationMin: 13, teachingTurns: 7, checkpointCount: 0,
        phase: { awaitingAtClosure: true },
        evidence: { mode: 'legacy', met: true, independentCount: 2, requiredIndependent: 1, evidenceCount: 7, dialogueEvidenceCount: 6, coveredKcs: ['a', 'b'], missingKcs: [] },
      },
      {
        key: 'retest_task2_0', label: '口径调整后（v2）', durationMin: 11, teachingTurns: 9, checkpointCount: 0,
        phase: { awaitingAtClosure: false },
        evidence: { mode: 'v2', met: false, independentCount: 0, requiredIndependent: 1, evidenceCount: 1, dialogueEvidenceCount: 0, coveredKcs: ['a'], missingKcs: ['b'] },
      },
    ],
    task20Checks: { check_a: true, check_b: false },
  };

  it('回放归一化：legacy met=true 被标 flag；v2 met=false+missingKc 无 flag；非随机标记为 false', () => {
    const view = normalizeReformComparison(rawComparison)!;
    expect(view).not.toBeNull();
    expect(view.noteIsRandomizedAb).toBe(false);
    expect(view.sessions.length).toBe(2);
    expect(view.sessions[0].evidenceMode).toBe('legacy');
    expect(view.sessions[0].flags).toEqual(expect.arrayContaining(['legacy_evidence_mode', 'legacy_met_true']));
    expect(view.sessions[1].evidenceMode).toBe('v2');
    expect(view.sessions[1].flags).toEqual([]);
    expect(view.checksPassed).toBe(1);
    expect(view.checksTotal).toBe(2);
    expect(view.baselineKey).toBe('baseline_task1_0');
    expect(view.latestKey).toBe('retest_task2_0');
    const diffs = diffReplaySessions(view.sessions[0], view.sessions[1]).map((d) => d.field);
    expect(diffs).toEqual(expect.arrayContaining(['evidenceMode', 'met', 'independentCount', 'dialogueEvidenceCount', 'coveredCount', 'missingCount', 'teachingTurns', 'durationMin', 'awaitingAtClosure']));
    expect(normalizeReformComparison({ sessions: [] })).toBeNull();
    expect(normalizeReformComparison(null)).toBeNull();
  });

  it('lesson 汇总：顶层与嵌套 evidenceMode 都识别；unset 不伪称 legacy；输出不泄露原始 sessionId', () => {
    const rows = [
      { id: 'sess-secret-1', userId: 'u1', status: 'completed', startTime: '2026-12-19T15:51:33.024Z', teachingState: JSON.stringify({ sessionArtifacts: { lessonReport: { evidenceMode: 'v2' } } }), wrapup: null },
      { id: 'sess-secret-2', userId: 'u2', status: 'completed', startTime: '2026-12-20T02:28:48.266Z', teachingState: JSON.stringify({ evidenceMode: 'v2' }), wrapup: null },
      { id: 'sess-secret-3', userId: 'u1', status: 'timeout', startTime: '2026-12-18T00:00:00.000Z', teachingState: '{}', wrapup: null },
      { id: 'sess-secret-4', userId: 'u3', status: 'completed', startTime: '2026-12-17T00:00:00.000Z', teachingState: null, wrapup: null },
      { id: 'sess-secret-5', userId: 'u4', status: 'active', startTime: '2026-12-20T07:46:09.450Z', teachingState: JSON.stringify({ sessionArtifacts: { lessonReport: {} } }), wrapup: null },
    ];
    const s = summarizeLessonSessions(rows);
    expect(s.total).toBe(5);
    expect(s.byStatus).toEqual({ completed: 3, timeout: 1, active: 1 });
    expect(s.byEvidenceMode).toEqual({ v2: 2, unset: 3 });
    expect(s.completedByEvidenceMode).toEqual({ v2: 2, unset: 1 });
    expect(s.learnersWithV2).toBe(2);
    expect(s.v2Sessions.length).toBe(2);
    expect(s.v2Sessions[0].startAt <= s.v2Sessions[1].startAt).toBe(true);
    expect(JSON.stringify(s)).not.toContain('sess-secret');
  });

  it('看板 HTML/Markdown：包含四块信息；HTML 转义标签；calibration=null 有明确占位', () => {
    const fixture = buildSyntheticPressureFixture();
    const calibration = evaluatePressureCalibration(fixture, { horizonHours: 72, minStratum: 5, generatedAt: FIXTURE_NOW });
    const replay = normalizeReformComparison({ ...rawComparison, sessions: [{ ...rawComparison.sessions[0], label: '<script>alert(1)</script>' }, rawComparison.sessions[1]] })!;
    const lessonSummary = summarizeLessonSessions([
      { id: 's-1', userId: 'u1', status: 'completed', startTime: '2026-12-19T15:51:33.024Z', teachingState: JSON.stringify({ evidenceMode: 'v2' }), wrapup: null },
    ]);
    const delayedQueue = buildSevenDayDelayedQueue([
      { id: 'ev-1', userId: 'u1', pathId: 'p', evidenceType: 'transfer:evidence', occurredAt: '2026-12-01T00:00:00.000Z', payload: JSON.stringify({ independent: true, correct: true, status: 'active', truthCardSourceStatus: 'verified', conceptId: 'c-1', kcName: '概念X' }) },
    ], { now: new Date('2026-12-10T00:00:00.000Z'), salt: 's' });
    const model = buildDashboardModel({
      generatedAt: '2026-12-20T16:30:00.000Z',
      calibration, calibration24: calibration, calibrationDataset: 'REAL dev.db（测试）',
      replay, lessonSummary, delayedQueue,
      retentionProbe: { pending: 6, expired: 15, answered: 0, other: 0, total: 21 },
      e1Status: { enrolledPairs: 0, requiredPairs: 20, topics: 0, executed: false },
      selftestAvailable: true,
    });
    const html = renderDashboardHtml(model);
    const md = renderDashboardMarkdown(model);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('min_sample_met_descriptive_only');
    expect(html).toContain('legacy_met_true');
    expect(html).toContain('evidenceMode');
    expect(html).toContain('7 天');
    expect(html).toContain('0/20');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(md).toContain('旧/新课回放');
    expect(md).toContain('不是 A/B');
    expect(md).toContain('cand_');
    expect(md).toContain('pending=6');
    expect(md).not.toContain('e2-user-a');
    const empty = buildDashboardModel({ generatedAt: '2026-12-20T16:30:00.000Z' });
    expect(renderDashboardMarkdown(empty)).toContain('尚无校准评估结果');
    expect(renderDashboardHtml(empty)).toContain('尚无校准评估结果');
    expect(escapeHtml('<b>&"x"</b>')).toBe('&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;');
  });
});
