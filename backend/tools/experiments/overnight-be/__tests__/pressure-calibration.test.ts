import {
  auroc,
  bootstrapAurocCi,
  buildEvaluationPairs,
  cohenKappa,
  evaluatePressureCalibration,
  mcnemarExact,
  median,
  renderPressureEvaluationMarkdown,
  wilsonInterval,
} from '../pressure-calibration';
import { collectPressureDataset, normalizeSelfReportRow } from '../pressure-collect';
import { buildSyntheticPressureFixture, FIXTURE_NOW, FIXTURE_SALT } from '../pressure-fixture';
import {
  PRESSURE_SELF_REPORT_SCHEMA,
  validatePressureOutcome,
  validatePressureSelfReport,
  validatePressureSnapshot,
} from '../pressure-schema';

describe('B1 统计原语（纯函数）', () => {
  it('AUROC：完美分离/反向/全平局/单类/tie 平均秩', () => {
    expect(auroc([0.1, 0.2, 0.8, 0.9], [false, false, true, true])).toBe(1);
    expect(auroc([0.9, 0.8, 0.2, 0.1], [false, false, true, true])).toBe(0);
    expect(auroc([0.5, 0.5, 0.5, 0.5], [false, false, true, true])).toBe(0.5);
    expect(auroc([0.2, 0.4], [true, true])).toBeNull();
    expect(auroc([], [])).toBeNull();
    // scores [1,1,2], labels [F,T,T]：n1=2,n0=1；秩和=1.5+3=4.5 → U=4.5-3=1.5 → 0.75
    expect(auroc([1, 1, 2], [false, true, true])).toBeCloseTo(0.75, 10);
  });

  it('Wilson 区间：n=0 为 null；p=0.5 对称且在 [0,1]；极端 0/n 仍有上界', () => {
    expect(wilsonInterval(0, 0)).toBeNull();
    const [lo, hi] = wilsonInterval(5, 10) as [number, number];
    expect(lo).toBeGreaterThan(0.2);
    expect(hi).toBeLessThan(0.8);
    expect(lo + hi).toBeCloseTo(1, 10);
    const [zlo, zhi] = wilsonInterval(0, 20) as [number, number];
    expect(zlo).toBe(0);
    expect(zhi).toBeGreaterThan(0);
    expect(zhi).toBeLessThan(0.2);
  });

  it('median：空/奇/偶', () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('bootstrap AUROC CI 确定性、完美分类为 [1,1]、单类为 null', () => {
    const s = [0.1, 0.2, 0.8, 0.9, 0.3, 0.7];
    const y = [false, false, true, true, false, true];
    const a = bootstrapAurocCi(s, y, 200, 7);
    const b = bootstrapAurocCi(s, y, 200, 7);
    expect(a).toEqual(b);
    expect(a).not.toBeNull();
    expect(a![0]).toBeLessThanOrEqual(a![1]);
    expect(bootstrapAurocCi([0.1, 0.2], [false, false], 100, 7)).toBeNull();
  });

  it('McNemar 精确双侧 p：已知值、对称、无 discordant=1', () => {
    // b=10,c=2,n=12: 2*(C(12,0)+C(12,1)+C(12,2))/2^12 = 2*79/4096
    expect(mcnemarExact(10, 2)).toBeCloseTo(158 / 4096, 12);
    expect(mcnemarExact(2, 10)).toBeCloseTo(mcnemarExact(10, 2), 12);
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(5, 5)).toBeCloseTo(1, 12);
    expect(mcnemarExact(0, 6)).toBeCloseTo(2 / 64, 12);
  });

  it('Cohen kappa：完全一致=1、已知列联表=0.5、n=0 为 null', () => {
    expect(cohenKappa(['x', 'y', 'x', 'y'], ['x', 'y', 'x', 'y']).kappa).toBe(1);
    const k = cohenKappa(['x', 'x', 'y', 'y'], ['x', 'y', 'y', 'y']);
    expect(k.observedAgreement).toBeCloseTo(0.75, 10);
    expect(k.expectedAgreement).toBeCloseTo(0.5, 10);
    expect(k.kappa).toBeCloseTo(0.5, 10);
    expect(cohenKappa([], []).kappa).toBeNull();
  });
});

describe('B1 数据契约与隐私（schema/枚举/必填/脱敏）', () => {
  const fixture = buildSyntheticPressureFixture();

  it('合成夹具经真实采集器产出：全部通过 schema 校验', () => {
    expect(fixture.snapshots.length).toBeGreaterThan(40);
    for (const s of fixture.snapshots) expect(validatePressureSnapshot(s)).toEqual([]);
    for (const o of fixture.outcomes) expect(validatePressureOutcome(o)).toEqual([]);
    for (const r of fixture.selfReports) expect(validatePressureSelfReport(r)).toEqual([]);
  });

  it('隐私：输出不含原始 userId/email/自由文本；错误 key/长文本/邮箱会被校验拒绝', () => {
    const rawJson = JSON.stringify({ snapshots: fixture.snapshots, outcomes: fixture.outcomes });
    expect(rawJson).not.toContain('fixture-user-');
    expect(rawJson).not.toContain('fixture-session-');
    expect(rawJson).not.toContain('@');
    const good = fixture.snapshots[0];
    expect(validatePressureSnapshot({ ...good, email: 'a@b.com' }).some((e) => e.includes('forbidden key'))).toBe(true);
    expect(validatePressureSnapshot({ ...good, learnerKey: 'fixture-user-000' }).some((e) => e.includes('learnerKey'))).toBe(true);
    expect(validatePressureSnapshot({ ...good, state: { ...good.state, fatigueRisk: 'severe' } }).some((e) => e.includes('fatigueRisk'))).toBe(true);
    expect(validatePressureSnapshot({ ...good, quality: { eligible: true, reasons: ['x'.repeat(200)] } }).some((e) => e.includes('longer than'))).toBe(true);
    const missing = { ...good } as Record<string, unknown>;
    delete missing['inputs'];
    expect(validatePressureSnapshot(missing).some((e) => e.includes('inputs'))).toBe(true);
    const outcome = fixture.outcomes[0];
    expect(validatePressureOutcome({ ...outcome, followup: { ...outcome.followup, sessionStarts: -1 } }).some((e) => e.includes('sessionStarts'))).toBe(true);
  });

  it('自评只接受 1–5 整数与伪名化 key；note 等自由文本不被接受', () => {
    const ok = normalizeSelfReportRow({ learnerKey: 'lrn_0123456789abcdef', reportedAt: '2026-12-20T00:00:00.000Z', score: 4, note: '自由文本不应保留' });
    expect(ok.error).toBeNull();
    expect(ok.report).not.toBeNull();
    expect(Object.keys(ok.report!)).toEqual(['learnerKey', 'reportedAt', 'score', 'source']);
    expect(validatePressureSelfReport({ ...fixture.selfReports[0], note: 'hi' }).some((e) => e.includes('unexpected key'))).toBe(true);
    expect(validatePressureSelfReport({ ...fixture.selfReports[0], score: 6 }).some((e) => e.includes('score'))).toBe(true);
    expect(normalizeSelfReportRow({ learnerKey: 'lrn_0123456789abcdef', reportedAt: '2026-12-20T00:00:00.000Z', score: 3.5 }).report).toBeNull();
    expect(normalizeSelfReportRow({ learnerKey: 'not-pseudo', reportedAt: '2026-12-20T00:00:00.000Z', score: 3 }).error).not.toBeNull();
  });
});

describe('B1 采集器多场景（过滤/窗口/幂等/冷启动/state 值不发明）', () => {
  const fixture = buildSyntheticPressureFixture();

  it('虚拟学习者与不允许的 source 被排除；synthetic 状态行进入但 quality.eligible=false', () => {
    const stats = fixture.stats;
    expect(stats.snapshots).toBe(fixture.snapshots.length);
    expect(fixture.snapshots.some((s) => s.learnerKey === 'fixture-virtual-1')).toBe(false);
    expect(fixture.snapshots.some((s) => s.provenance.stateSource === 'acwr-controlled-seed')).toBe(false);
    expect(stats.skippedBySource).toBe(1);
    const synthetic = fixture.snapshots.find((s) => s.provenance.synthetic === true);
    expect(synthetic).toBeTruthy();
    expect(synthetic!.quality.eligible).toBe(false);
    expect(synthetic!.quality.reasons).toContain('synthetic_state_row');
    expect(stats.eligibleSnapshots).toBe(stats.snapshots - 1);
  });

  it('幂等与伪名：确定性 id 格式；同 raw 输入重复采集深层相等；不同 salt 改变 learnerKey', () => {
    expect(fixture.snapshots.every((s) => s.learnerKey.startsWith('lrn_'))).toBe(true);
    expect(fixture.outcomes.every((o) => o.outcomeId.startsWith('po_'))).toBe(true);
    expect(fixture.snapshots[0].snapshotId).toMatch(/^ps_[0-9a-f]{16}$/);
    const raw = {
      users: [{ id: 'u-1', isVirtualLearner: false, isAdmin: false, deletedAt: null }],
      metrics: [{
        id: 'm-1', userId: 'u-1', pathId: 'p-1', metricType: 'learning_state', lss: 3, ktl: 5, lf: 8, lsb: -3,
        committed: true, synthetic: false, metricVersion: 'state-v2', sourceKey: null,
        metadata: JSON.stringify({ source: 'teaching-wrapup', sessionId: 's-1' }), calculatedAt: '2026-12-01T00:00:00.000Z',
      }],
      sessions: [],
    };
    const a = collectPressureDataset(raw, { salt: FIXTURE_SALT, now: new Date(FIXTURE_NOW) });
    const b = collectPressureDataset(raw, { salt: FIXTURE_SALT, now: new Date(FIXTURE_NOW) });
    const c = collectPressureDataset(raw, { salt: 'another-salt', now: new Date(FIXTURE_NOW) });
    expect(a.snapshots).toEqual(b.snapshots);
    expect(a.outcomes).toEqual(b.outcomes);
    expect(a.snapshots[0].learnerKey).not.toBe(c.snapshots[0].learnerKey);
    expect(JSON.stringify(a)).not.toContain('u-1');
  });

  it('窗口语义：24/72h 各自闭合与结局；noFollowupSession 仅窗口闭合时给布尔，未闭合给 null', () => {
    const outcomes72 = fixture.outcomes.filter((o) => o.horizonHours === 72);
    expect(outcomes72.length).toBe(fixture.snapshots.length);
    expect(outcomes72.every((o) => o.window.closed)).toBe(true);
    // 17 个 eligible no-followup + 1 个 synthetic 干扰行的 outcome（synthetic 在评估中被 quality.eligible=false 排除）
    expect(outcomes72.filter((o) => o.followup.noFollowupSession === true).length).toBe(18);
    expect(outcomes72.filter((o) => o.followup.noFollowupSession === true && o.quality.usable).length).toBe(18);
    expect(outcomes72.filter((o) => o.followup.nextSessionTimedOut === true).length).toBe(4);
    const timeoutOutcome = outcomes72.find((o) => o.followup.nextSessionTimedOut === true)!;
    expect(timeoutOutcome.followup.firstSessionStatus).toBe('timeout');
    expect(timeoutOutcome.followup.firstSessionWrapupStatus).toBe('summary-only');
    expect(timeoutOutcome.followup.sessionStarts).toBe(1);
    // 未闭合窗口：不能把未知当阴性
    const earlyNow = new Date(Date.parse(FIXTURE_NOW) - 9.5 * 24 * 3600_000);
    const open = collectPressureDataset(
      { users: [], metrics: [], sessions: [] },
      { salt: FIXTURE_SALT, now: earlyNow },
    );
    expect(open.outcomes.every((o) => o.quality.usable === false && o.followup.noFollowupSession === null)).toBe(true);
  });

  it('冷启动/上次状态：firstRecordedState、mature、previous 均由显式数据得出；缺失 confidence=null 不填默认', () => {
    const cold = fixture.snapshots.find((s) => s.coldStart.firstRecordedState && s.state.mature === false)!;
    expect(cold.state.acwr).toBeNull();
    expect(cold.state.fatigueRisk).toBe('low');
    expect(cold.coldStart.basis).toBe('no_prior_state');
    const withPrev = fixture.snapshots.find((s) => s.previous !== null && s.quality.eligible && s.previous.fatigueRisk === 'low')!;
    expect(withPrev.previous!.acwr).toBeCloseTo(0.8, 10);
    expect(withPrev.coldStart.firstRecordedState).toBe(false);
    // synthetic 干扰行（时间在 user-000 之后）也会挂 previous，但 quality.eligible=false 不进评估
    const syntheticPrev = fixture.snapshots.find((s) => s.quality.eligible === false)!;
    expect(syntheticPrev.previous).not.toBeNull();
    expect(fixture.snapshots.some((s) => s.inputs.confidence === null && s.inputs.confidenceSource === 'unavailable')).toBe(true);
    const noConf = fixture.snapshots.find((s) => s.inputs.confidence === null)!;
    expect(noConf.inputs.confidence).toBeNull();
    expect(noConf.inputs.rawSessionLss).toBe(3.2);
    // 既有 classifyLoad 输出被直接运输（high: 5/8 → acwr 1.6）
    const high = fixture.snapshots.find((s) => s.state.fatigueRisk === 'high')!;
    expect(high.state.acwr).toBeCloseTo(1.6, 10);
    expect(high.state.mature).toBe(true);
  });

  it('运维显式排除账号生效：被排除用户不产生快照，manifest 只记伪名 key；默认 fixture 统计不变', () => {
    const partial = buildSyntheticPressureFixture();
    expect(partial.stats.excludedUserKeys).toEqual([]);
    expect(partial.stats.snapshots).toBe(50);
    expect(partial.stats.sourceCounts['teaching-wrapup']).toBe(50);
    const mk = (uid: string) => ({
      id: `m-${uid}`, userId: uid, pathId: null, metricType: 'learning_state', lss: 3, ktl: 5, lf: 8, lsb: -3,
      committed: true, synthetic: false, metricVersion: 'state-v2', sourceKey: null,
      metadata: JSON.stringify({ source: 'teaching-wrapup' }), calculatedAt: '2026-12-01T00:00:00.000Z',
    });
    const users = [
      { id: 'keep-me', isVirtualLearner: false, isAdmin: false, deletedAt: null },
      { id: 'drop-me', isVirtualLearner: false, isAdmin: false, deletedAt: null },
    ];
    const d = collectPressureDataset(
      { users, metrics: [mk('keep-me'), mk('drop-me')], sessions: [] },
      { salt: FIXTURE_SALT, now: new Date(FIXTURE_NOW), excludeUserIds: ['drop-me'] },
    );
    expect(d.snapshots.length).toBe(1);
    expect(d.stats.excludedUserKeys.length).toBe(1);
    expect(d.stats.excludedUserKeys[0]).toMatch(/^lrn_[0-9a-f]{16}$/);
    expect(JSON.stringify(d)).not.toContain('drop-me');
  });
});

describe('B1 校准评估（预注册门槛 / 区分度 / 校准 / 朴素基线 / 冷启动 / 提前量）', () => {
  const fixture = buildSyntheticPressureFixture();
  const result = evaluatePressureCalibration(fixture, { horizonHours: 72, minStratum: 5, generatedAt: FIXTURE_NOW });

  it('主分析 learner 级：46 learners / 17 events；达到最小样本但仅 descriptive，canChangeFormula=false', () => {
    expect(result.gate.status).toBe('min_sample_met_descriptive_only');
    expect(result.gate.verdict).toBe('descriptive_only_no_threshold_change');
    expect(result.gate.primaryN).toBe(46);
    expect(result.gate.minSample).toBe(30);
    expect(result.gate.canChangeFormula).toBe(false);
    expect(result.primary.events).toBe(17);
    expect(result.primary.unit).toBe('learner_latest');
    expect(result.coverage.snapshotsEligible).toBe(49);
    expect(result.coverage.outcomesClosed).toBe(50);
    expect(result.coverage.eligibleClosedPairs).toBe(49);
  });

  it('区分度：ACWR 相对朴素/无信息基线有正向区分；档位序数同向', () => {
    const acwr = result.primary.scores.find((s) => s.key === 'acwr')!;
    expect(acwr.n).toBe(40); // 6 个冷启动 acwr=null 不计入
    expect(acwr.events).toBe(17);
    expect(acwr.auroc).not.toBeNull();
    expect(acwr.auroc!).toBeGreaterThan(0.65);
    expect(acwr.auroc!).toBeLessThanOrEqual(1);
    expect(acwr.ci95).not.toBeNull();
    expect(acwr.ci95![0]).toBeLessThanOrEqual(acwr.auroc!);
    const band = result.primary.scores.find((s) => s.key === 'fatigueBandOrdinal')!;
    expect(band.auroc!).toBeGreaterThan(0.65);
    const naive = result.primary.scores.find((s) => s.key === 'naive:lastDurationMin')!;
    expect(naive.role).toBe('naive_baseline');
    expect(naive.auroc).toBeCloseTo(0.5, 10); // 夹具里 duration 恒定 20 → 无信息
    const prev = result.primary.scores.find((s) => s.key === 'naive:previousAcwr')!;
    expect(prev.n).toBe(3);
    expect(prev.minSampleMet).toBe(false);
    expect(result.primary.scores.some((s) => s.key === 'lss' && s.auroc === 0.5)).toBe(true); // 常量分数 = 0.5
  });

  it('可靠性：high 档发生率最高（45.8%? 实际 75%），单调性仅在三档均达门槛时为真', () => {
    const high = result.primary.byFatigueBand.find((b) => b.band === 'high')!;
    const low = result.primary.byFatigueBand.find((b) => b.band === 'low')!;
    expect(high.rate!).toBeCloseTo(9 / 12, 10);
    expect(low.rate!).toBeCloseTo(4 / 26, 10);
    expect(result.primary.bandMonotonic).toBe(true); // minStratum=5，三档 n≥5
    expect(result.primary.highVsNonHigh.riskRatio!).toBeGreaterThan(1);
    const strict = evaluatePressureCalibration(fixture, { horizonHours: 72 }); // 默认 minStratum=30
    expect(strict.primary.bandMonotonic).toBeNull();
    expect(strict.primary.byFatigueBand.find((b) => b.band === 'high')!.sufficient).toBe(false);
  });

  it('副结局 nextSessionTimedOut 与冷启动分层（样本不足只描述）', () => {
    expect(result.secondary.n).toBe(32);
    expect(result.secondary.events).toBe(4);
    expect(result.secondary.unit).toBe('snapshot');
    const cold = result.strata.find((s) => s.key === 'cold_or_immature')!;
    expect(cold.n).toBe(46);
    expect(cold.events).toBe(17);
    expect(cold.aurocAcwr).not.toBeNull();
    expect(cold.sufficient).toBe(true); // minStratum=5 时 n=46≥5；默认 30 时另算
    const est = result.strata.find((s) => s.key === 'established')!;
    expect(est.n).toBe(3);
    expect(est.events).toBe(0);
    expect(est.aurocAcwr).toBeNull();
    expect(est.sufficient).toBe(false);
  });

  it('提前量：4 个 timeout 事件；有 prior snapshot 的被 high 标记 2 个，中位 8h；均 <24h', () => {
    expect(result.leadTime.timedOutEvents).toBe(4);
    expect(result.leadTime.flaggedEvents).toBe(2);
    expect(result.leadTime.flaggedAtLeast24hBefore).toBe(0);
    expect(result.leadTime.medianLeadHours).toBeCloseTo(8, 10);
  });

  it('24h 早期副结局与主分析分开；自评覆盖 4 条且仅 1–5 分', () => {
    expect(result.earlyHorizon).not.toBeNull();
    expect(result.earlyHorizon!.horizonHours).toBe(24);
    expect(result.earlyHorizon!.learnerLatest.n).toBe(46); // 所有 learn 的最后一个快照都在 24h 闭合之外? 实际上 base+2.8d → 全部闭合
    expect(result.coverage.selfReportRows).toBe(4);
    expect(result.selfReport.n).toBe(4);
    expect(result.selfReport.mean).not.toBeNull();
    expect(result.selfReport.note).toContain('自评');
  });

  it('最小样本门槛：门槛提到 100 → insufficient_data / inconclusive；开放窗口 → n=0 且不把未知当阴性', () => {
    const strict = evaluatePressureCalibration(fixture, { horizonHours: 72, minSample: 100, generatedAt: FIXTURE_NOW });
    expect(strict.gate.status).toBe('insufficient_data');
    expect(strict.gate.verdict).toBe('inconclusive');
    expect(strict.gate.reasons.join(' ')).toContain('minSample=100');
    expect(strict.warnings.some((w) => w.includes('insufficient_data'))).toBe(true);
    // 用早于所有窗口闭合的时点重采集 → 无 closed outcome
    const openNow = new Date(Date.parse(FIXTURE_NOW) - 9.9 * 24 * 3600_000);
    const openUnknown = collectPressureDataset({ users: [], metrics: [], sessions: [] }, { salt: FIXTURE_SALT, now: openNow });
    const openResult = evaluatePressureCalibration(openUnknown, { horizonHours: 72, generatedAt: openNow.toISOString() });
    expect(openResult.gate.status).toBe('insufficient_data');
    expect(openResult.coverage.outcomesClosed).toBe(0);
    expect(openResult.primary.n).toBe(0);
  });

  it('评估回归：反转 acwr 方向后 AUROC 变低（防写死）', () => {
    const inverted = {
      snapshots: fixture.snapshots.map((s) => ({ ...s, state: { ...s.state, acwr: s.state.acwr === null ? null : 2 - s.state.acwr } })),
      outcomes: fixture.outcomes,
    };
    const inv = evaluatePressureCalibration(inverted, { horizonHours: 72, minStratum: 5 });
    const base = result.primary.scores.find((s) => s.key === 'acwr')!.auroc!;
    const flipped = inv.primary.scores.find((s) => s.key === 'acwr')!.auroc!;
    expect(flipped).toBeLessThan(base);
  });

  it('Markdown 报告包含 gate/口径/不调参声明，且不含原始 fixture id', () => {
    const md = renderPressureEvaluationMarkdown(result);
    expect(md).toContain(result.gate.status);
    expect(md).toContain('只评估、不调参');
    expect(md).toContain('canChangeFormula');
    expect(md).not.toContain('fixture-user-');
    expect(md).toContain('冷启动');
    expect(md).toContain('朴素基线');
  });

  it('buildEvaluationPairs 只取闭合、eligible 的配对并按 capturedAt 排序', () => {
    const pairs = buildEvaluationPairs(fixture.snapshots, fixture.outcomes, 72);
    expect(pairs.length).toBe(49);
    expect(pairs.every((p) => p.snapshot.quality.eligible && p.outcome.quality.usable)).toBe(true);
    for (let i = 1; i < pairs.length; i += 1) expect(Date.parse(pairs[i - 1].snapshot.capturedAt)).toBeLessThanOrEqual(Date.parse(pairs[i].snapshot.capturedAt));
  });
});
