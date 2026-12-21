/**
 * 汇总分析（无 LLM）：读 evidence JSON，写 analysis.json 并打印摘要。
 * 用法: cd backend && node tools/experiments/overnight-semantic/analyze.cjs
 */
const fs = require('node:fs'); const path = require('node:path');
const lib = require('./lib.cjs'); const m = require('./metrics.cjs');
const read = (f) => fs.existsSync(path.join(lib.EVAL_DIR, f)) ? JSON.parse(fs.readFileSync(path.join(lib.EVAL_DIR, f), 'utf8')) : null;
const r3 = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const meanOf = (arr, f = (x) => x) => m.mean(arr.map(f));
const groupBy = (arr, f) => { const mp = new Map(); for (const x of arr) { const k = f(x); if (!mp.has(k)) mp.set(k, []); mp.get(k).push(x); } return mp; };

const units = read('units.json').units;
const gate = read('gate-shadow-runs.json');
const cost = read('cost-summary.json');
const logByPc = new Map(); if (cost) for (const r of cost.records) logByPc.set(r.promptCallId, r);
const result = { schema: 'overnight-semantic-eval-analysis/v1', generatedAt: new Date().toISOString() };

// ============ A3/A6 gate ============
if (gate) {
  const eligible = units.filter((u) => u.pool.length >= 2);
  const byUnit = groupBy(gate.calls, (c) => c.unitId);
  const perUnit = eligible.map((u) => {
    const all = (byUnit.get(u.unitId) || []).slice().sort((a, b) => a.sample - b.sample || a.attempt - b.attempt);
    const ok = all.filter((c) => c.ok && c.run);
    const s1 = all.filter((c) => c.sample === 1).sort((a, b) => (b.ok ? 1 : 0) - (a.ok ? 1 : 0) || a.attempt - b.attempt)[0] || ok[0];
    const keepSets = ok.map((c) => c.run.gateKeptCandidateIds || []);
    const stability = m.keepSetStability(keepSets);
    const poolIds = u.pool.map((c) => c.candidateId);
    const dc = m.decisionConsistency(poolIds, ok.map((c) => c.run.decisions || []));
    const labelById = Object.fromEntries(u.pool.map((c) => [c.candidateId, c.label]));
    const fieldIds = u.fieldFeed.map((c) => c.candidateId);
    const unionKeep = new Set(keepSets.flat());
    const added = Array.from(unionKeep).filter((id) => !fieldIds.includes(id));
    const removed = fieldIds.filter((id) => !unionKeep.has(id));
    const tokens = all.map((c) => { const rec = c.run && c.run.promptCallId ? logByPc.get(c.run.promptCallId) : null; return rec && rec.tokenUsage ? Number(rec.tokenUsage.total || 0) : null; }).filter((x) => x !== null);
    const durations = all.map((c) => c.elapsedMs || 0);
    return {
      unitId: u.unitId, unitType: u.unitType, pathId: u.pathId, poolSize: u.pool.length, fieldIds, fieldSize: fieldIds.length, maxKeep: u.maxKeep,
      calls: all.length, okCalls: ok.length, failedCalls: all.length - ok.length, retries: all.filter((c) => c.attempt > 1).length,
      sampleKeepIds: all.map((c) => ({ sample: c.sample, attempt: c.attempt, ok: c.ok, kept: c.run ? c.run.gateKeptCandidateIds || [] : [], keepSize: c.run ? (c.run.gateKeptCandidateIds || []).length : null, droppedDecisionCount: c.run ? c.run.droppedDecisionCount : null, elapsedMs: c.elapsedMs, cacheHit: c.run ? !!c.run.cacheHit : null, timedOut: c.run ? !!c.run.timedOut : null, error: c.error || null })),
      keepSets, stability: { meanJaccard: r3(stability.meanJaccard), minJaccard: r3(stability.minJaccard), sizes: stability.sizes, allIdenticalKeepSet: stability.allIdenticalKeepSet, flipCandidates: stability.flipCandidates, majorityKeep: stability.majorityKeep, perCandidate: stability.perCandidate }, decisionConsistency: { fullDecisionAllEqualRate: r3(dc.fullDecisionAllEqualRate), keepAllEqualRate: r3(dc.keepAllEqualRate), fullDecisionAllEqual: dc.fullDecisionAllEqual, keepAllEqual: dc.keepAllEqual, candidatesCompared: dc.candidatesCompared },
      sample1: s1 ? { sample: s1.sample, attempt: s1.attempt, kept: s1.run.gateKeptCandidateIds || [], keptLabels: (s1.run.gateKeptCandidateIds || []).map((id) => labelById[id]), droppedDecisionCount: s1.run.droppedDecisionCount } : null,
      unionKeep: Array.from(unionKeep), addedVsField: added.map((id) => ({ candidateId: id, label: labelById[id] })), removedVsField: removed.map((id) => ({ candidateId: id, label: labelById[id] })),
      tokens, meanTokens: r3(m.mean(tokens)), meanElapsedMs: r3(m.mean(durations)), maxElapsedMs: Math.max(0, ...durations), cacheHits: all.filter((c) => c.run && c.run.cacheHit).length, timedOutCount: all.filter((c) => c.run && c.run.timedOut).length,
      labelVotes: u.pool.map((c) => ({ candidateId: c.candidateId, label: c.label, fieldHas: fieldIds.includes(c.candidateId), keepVotes: keepSets.filter((s) => s.includes(c.candidateId)).length, keepSetsSample: keepSets.map((s) => s.includes(c.candidateId) ? 1 : 0) })),
    };
  });
  const okAll = gate.calls.filter((c) => c.ok);
  const allJ = perUnit.filter((p) => p.calls > 0).map((p) => p.stability.meanJaccard).filter((x) => x !== null);
  const tokensAll = perUnit.flatMap((p) => p.tokens);
  result.gate = {
    codeMatchesSnapshot: gate.codeMatchesSnapshot, codeBefore: gate.codeBefore, codeAfter: gate.codeAfter || null, samples: gate.samples,
    totalCalls: gate.calls.length, okCalls: okAll.length, failedCalls: gate.calls.length - okAll.length, retriedSamples: gate.calls.filter((c) => c.attempt > 1).length,
    cacheHits: gate.calls.filter((c) => c.run && c.run.cacheHit).length, timedOut: gate.calls.filter((c) => c.run && c.run.timedOut).length,
    models: Array.from(new Set(gate.calls.map((c) => c.run && c.run.model).filter(Boolean))),
    meanKeepSetJaccard: r3(m.mean(allJ)), minKeepSetJaccard: allJ.length ? r3(Math.min(...allJ)) : null, unitsIdenticalKeepSet: perUnit.filter((p) => p.stability.allIdenticalKeepSet).map((p) => p.unitId),
    meanAllSamplesAgreeRate: r3(m.mean(perUnit.map((p) => p.stability.perCandidate ? p.stability.perCandidate.filter((c) => c.keepVotes === p.okCalls || c.keepVotes === 0).length / p.stability.perCandidate.length : null))),
    meanFullDecisionAgreeRate: r3(m.mean(perUnit.map((p) => p.decisionConsistency.fullDecisionAllEqualRate))), meanKeepAgreeRate: r3(m.mean(perUnit.map((p) => p.decisionConsistency.keepAllEqualRate))),
    emptySampleCount: perUnit.reduce((a, p) => a + p.sampleKeepIds.filter((s) => s.ok && s.keepSize === 0).length, 0), emptySampleUnits: perUnit.filter((p) => p.sampleKeepIds.some((s) => s.ok && s.keepSize === 0)).map((p) => p.unitId), fieldEmptyUnits: perUnit.filter((p) => p.fieldSize === 0).map((p) => p.unitId),
    totalTokens: tokensAll.reduce((a, b) => a + b, 0), meanTokensPerCall: r3(m.mean(tokensAll)), meanElapsedMs: r3(m.mean(gate.calls.map((c) => c.elapsedMs))), medianElapsedMs: r3(m.median(gate.calls.map((c) => c.elapsedMs))), maxElapsedMs: Math.max(0, ...gate.calls.map((c) => c.elapsedMs)),
    perUnit,
  };
  console.log('=== GATE ===');
  console.log('calls', result.gate.totalCalls, 'ok', result.gate.okCalls, 'failed', result.gate.failedCalls, 'retried', result.gate.retriedSamples, 'cacheHits', result.gate.cacheHits, 'timedOut', result.gate.timedOut, 'models', result.gate.models.join(','));
  console.log('meanKeepJaccard', result.gate.meanKeepSetJaccard, 'min', result.gate.minKeepSetJaccard, 'identicalUnits', result.gate.unitsIdenticalKeepSet.length, 'meanFullDecisionAgree', result.gate.meanFullDecisionAgreeRate, 'meanAllSamplesAgreeRate', result.gate.meanAllSamplesAgreeRate);
  console.log('emptySampleUnits', JSON.stringify(result.gate.emptySampleUnits), 'fieldEmptyUnits', JSON.stringify(result.gate.fieldEmptyUnits));
  console.log('tokens', result.gate.totalTokens, 'mean/call', result.gate.meanTokensPerCall, 'elapsed mean/median/max', result.gate.meanElapsedMs, result.gate.medianElapsedMs, result.gate.maxElapsedMs);
  for (const p of perUnit) console.log(' ', p.unitId, 'pool', p.poolSize, 'field', p.fieldSize, 'keeps', JSON.stringify(p.sampleKeepIds.map((s) => s.keepSize)), 'jaccard', p.stability.meanJaccard, 'flip', p.stability.flipCandidates.length, 'fullAgree', p.decisionConsistency.fullDecisionAllEqualRate, 'added', p.addedVsField.length, 'removed', p.removedVsField.length, 'ms', p.meanElapsedMs, 'tok', p.meanTokens);
}

// ============ Pairwise blind judge ============
function analyzePairwise(fileName, primaryJudges) {
  const pj = read(fileName); if (!pj) return null;
  const unitMap = new Map(units.map((u) => [u.unitId, u]));
  const calls = pj.calls.filter((c) => c.success && c.parsed);
  const enriched = calls.map((c) => {
    const labels = {}; for (const id of c.poolIds) labels[id] = c.parsed.poolLabels[id].label;
    const fm = m.computeFeedMetrics(c.poolIds, labels, c.feedIds.field); const gm = m.computeFeedMetrics(c.poolIds, labels, c.feedIds.gate);
    const prefArm = c.parsed.preferred === 'tie' ? 'tie' : c.mapping[c.parsed.preferred];
    const overall = { field: c.mapping.X === 'field' ? c.parsed.overall.X : c.parsed.overall.Y, gate: c.mapping.X === 'gate' ? c.parsed.overall.X : c.parsed.overall.Y };
    const scores = { field: c.mapping.X === 'field' ? c.parsed.scores.X : c.parsed.scores.Y, gate: c.mapping.X === 'gate' ? c.parsed.scores.X : c.parsed.scores.Y };
    return { unitId: c.unitId, judge: c.judge, order: c.order, mapping: c.mapping, prefRaw: c.parsed.preferred, prefArm, confidence: c.parsed.confidence, overall, scores, metrics: { field: fm, gate: gm }, labels, why: c.parsed.why, poolIds: c.poolIds, feedIds: c.feedIds, elapsedMs: c.elapsedMs, promptCallId: c.promptCallId };
  });
  const judges = Array.from(new Set(enriched.map((c) => c.judge)));
  const metricKeys = ['keep', 'empty', 'valuePrecision', 'nonValuableRate', 'duplicateRate', 'staleRate', 'unsupportedRate', 'lowValueRate', 'falseDropCount', 'valuableCoverage'];
  const summarizeArm = (arr, arm) => {
    const ms = arr.map((c) => c.metrics[arm]);
    const out = { calls: ms.length };
    for (const k of metricKeys) {
      if (k === 'empty') out.emptyFeedRate = r3(ms.length ? ms.filter((x) => x.empty).length / ms.length : null);
      else if (k === 'falseDropCount') out.meanFalseDropCount = r3(m.mean(ms.map((x) => x.falseDropCount)));
      else if (k === 'keep') out.meanKeep = r3(m.mean(ms.map((x) => x.keep)));
      else out[k] = r3(m.mean(ms.map((x) => x[k]).filter((x) => x !== null)));
    }
    out.meanOverall = r3(m.mean(arr.map((c) => c.overall[arm]).filter((x) => x !== null)));
    const dims = ['relevance', 'nonDuplication', 'evidenceSupport', 'incrementalValue'];
    out.meanDims = {}; for (const d of dims) out.meanDims[d] = r3(m.mean(arr.map((c) => c.scores[arm] && c.scores[arm][d]).filter((x) => x !== null)));
    out.falseDropCalls = arr.filter((c) => c.metrics[arm].falseDropCount > 0).length;
    return out;
  };
  const byJudge = {};
  for (const judge of judges) {
    const cs = enriched.filter((c) => c.judge === judge);
    const votes = { field: 0, gate: 0, tie: 0 }; for (const c of cs) votes[c.prefArm] += 1;
    const votesByOrder = {}; for (const order of [0, 1]) { const sub = cs.filter((c) => c.order === order); votesByOrder[order] = { calls: sub.length, field: sub.filter((c) => c.prefArm === 'field').length, gate: sub.filter((c) => c.prefArm === 'gate').length, tie: sub.filter((c) => c.prefArm === 'tie').length, xPref: sub.filter((c) => c.prefRaw === 'X').length, yPref: sub.filter((c) => c.prefRaw === 'Y').length }; }
    const unitIds = Array.from(new Set(cs.map((c) => c.unitId)));
    const consistent = { gate: [], field: [], tie: [], split: [] };
    const perUnit = {};
    for (const uid of unitIds) {
      const o0 = cs.find((c) => c.unitId === uid && c.order === 0); const o1 = cs.find((c) => c.unitId === uid && c.order === 1);
      perUnit[uid] = { order0: o0 ? o0.prefArm : null, order1: o1 ? o1.prefArm : null, order0Raw: o0 ? o0.prefRaw : null, order1Raw: o1 ? o1.prefRaw : null, metrics: { field: o0 ? o0.metrics.field : null, gate: o0 ? o0.metrics.gate : null } };
      if (o0 && o1) { if (o0.prefArm === o1.prefArm) { consistent[o0.prefArm].push(uid); } else consistent.split.push(uid); }
    }
    byJudge[judge] = { calls: cs.length, votes, votesByOrder, consistent: { gate: consistent.gate, field: consistent.field, tie: consistent.tie, split: consistent.split }, metrics: { field: summarizeArm(cs, 'field'), gate: summarizeArm(cs, 'gate') }, perUnit };
  }
  // primary cross-family judges pooled
  const prim = enriched.filter((c) => primaryJudges.includes(c.judge));
  const primaryUnits = Array.from(new Set(prim.map((c) => c.unitId))).sort();
  const perUnitPrimary = {};
  for (const uid of primaryUnits) {
    const cs = prim.filter((c) => c.unitId === uid);
    const votes = { field: cs.filter((c) => c.prefArm === 'field').length, gate: cs.filter((c) => c.prefArm === 'gate').length, tie: cs.filter((c) => c.prefArm === 'tie').length };
    perUnitPrimary[uid] = { calls: cs.length, votes, verdict: votes.gate >= 3 ? 'gate' : votes.field >= 3 ? 'field' : 'mixed', detail: cs.map((c) => ({ judge: c.judge, order: c.order, prefArm: c.prefArm, prefRaw: c.prefRaw })) };
  }
  const primVotes = { field: prim.filter((c) => c.prefArm === 'field').length, gate: prim.filter((c) => c.prefArm === 'gate').length, tie: prim.filter((c) => c.prefArm === 'tie').length };
  const primMetrics = { field: summarizeArm(prim, 'field'), gate: summarizeArm(prim, 'gate') };
  // per-order pooled for primary
  const primByOrder = {}; for (const order of [0, 1]) { const cs = prim.filter((c) => c.order === order); primByOrder[order] = { calls: cs.length, field: cs.filter((c) => c.prefArm === 'field').length, gate: cs.filter((c) => c.prefArm === 'gate').length, tie: cs.filter((c) => c.prefArm === 'tie').length }; }
  // consistency across primary judges: both judges same arm in both orders
  const bothPrimaryConsistentGate = primaryUnits.filter((uid) => primaryJudges.every((j) => byJudge[j] && byJudge[j].consistent.gate.includes(uid)));
  const bothPrimaryConsistentField = primaryUnits.filter((uid) => primaryJudges.every((j) => byJudge[j] && byJudge[j].consistent.field.includes(uid)));
  return { fileName, totalCalls: pj.calls.length, successCalls: calls.length, failedCalls: pj.calls.filter((c) => !c.success).length, judges, primaryJudges, byJudge, primary: { votes: primVotes, byOrder: primByOrder, metrics: primMetrics, perUnit: perUnitPrimary, unitVerdicts: { gate: primaryUnits.filter((u) => perUnitPrimary[u].verdict === 'gate'), field: primaryUnits.filter((u) => perUnitPrimary[u].verdict === 'field'), mixed: primaryUnits.filter((u) => perUnitPrimary[u].verdict === 'mixed') }, bothJudgesConsistentGate: bothPrimaryConsistentGate, bothJudgesConsistentField: bothPrimaryConsistentField } };
}
const primaryJudges = ['grok-4.7', 'agnes-3.0-flash'];
result.pairwise = analyzePairwise('judge-pairwise.json', primaryJudges);
result.pairwiseMajoritySensitivity = analyzePairwise('judge-pairwise-majority.json', ['agnes-3.0-flash']);
if (result.pairwiseMajoritySensitivity) { const pm = result.pairwiseMajoritySensitivity; console.log('=== PAIRWISE MAJORITY SENSITIVITY (field vs gate majority >=2/3; agnes-3.0-flash only) ==='); for (const j of pm.judges) { const b = pm.byJudge[j]; console.log('JUDGE', j, 'votes', JSON.stringify(b.votes), 'byOrder', JSON.stringify(b.votesByOrder), 'consistent', JSON.stringify({ gate: b.consistent.gate.length, field: b.consistent.field.length, tie: b.consistent.tie.length, split: b.consistent.split.length })); console.log('   metrics field:', JSON.stringify({ keep: b.metrics.field.meanKeep, empty: b.metrics.field.emptyFeedRate, valPrec: b.metrics.field.valuePrecision, dup: b.metrics.field.duplicateRate, low: b.metrics.field.lowValueRate, falseDrop: b.metrics.field.meanFalseDropCount, cov: b.metrics.field.valuableCoverage, overall: b.metrics.field.meanOverall })); console.log('   metrics gate :', JSON.stringify({ keep: b.metrics.gate.meanKeep, empty: b.metrics.gate.emptyFeedRate, valPrec: b.metrics.gate.valuePrecision, dup: b.metrics.gate.duplicateRate, low: b.metrics.gate.lowValueRate, falseDrop: b.metrics.gate.meanFalseDropCount, cov: b.metrics.gate.valuableCoverage, overall: b.metrics.gate.meanOverall })); } }
if (result.pairwise) {
  console.log('=== PAIRWISE (gate sample #1 vs field) ===');
  for (const j of result.pairwise.judges) { const b = result.pairwise.byJudge[j]; console.log('JUDGE', j, 'votes', JSON.stringify(b.votes), 'byOrder', JSON.stringify(b.votesByOrder), 'consistent', JSON.stringify({ gate: b.consistent.gate.length, field: b.consistent.field.length, tie: b.consistent.tie.length, split: b.consistent.split.length })); console.log('   metrics field:', JSON.stringify({ keep: b.metrics.field.meanKeep, empty: b.metrics.field.emptyFeedRate, valPrec: b.metrics.field.valuePrecision, nonVal: b.metrics.field.nonValuableRate, dup: b.metrics.field.duplicateRate, stale: b.metrics.field.staleRate, unsup: b.metrics.field.unsupportedRate, low: b.metrics.field.lowValueRate, falseDrop: b.metrics.field.meanFalseDropCount, cov: b.metrics.field.valuableCoverage, overall: b.metrics.field.meanOverall })); console.log('   metrics gate :', JSON.stringify({ keep: b.metrics.gate.meanKeep, empty: b.metrics.gate.emptyFeedRate, valPrec: b.metrics.gate.valuePrecision, nonVal: b.metrics.gate.nonValuableRate, dup: b.metrics.gate.duplicateRate, stale: b.metrics.gate.staleRate, unsup: b.metrics.gate.unsupportedRate, low: b.metrics.gate.lowValueRate, falseDrop: b.metrics.gate.meanFalseDropCount, cov: b.metrics.gate.valuableCoverage, overall: b.metrics.gate.meanOverall })); }
  console.log('PRIMARY votes', JSON.stringify(result.pairwise.primary.votes), 'byOrder', JSON.stringify(result.pairwise.primary.byOrder), 'verdicts', JSON.stringify({ gate: result.pairwise.primary.unitVerdicts.gate.length, field: result.pairwise.primary.unitVerdicts.field.length, mixed: result.pairwise.primary.unitVerdicts.mixed.length }));
  for (const [uid, v] of Object.entries(result.pairwise.primary.perUnit)) console.log('  ', uid, JSON.stringify(v.votes), v.verdict);
}

// ============ A9 quote / triage ============
if (fs.existsSync(path.join(lib.EVAL_DIR, 'quote-judge.json'))) {
  const qj = read('quote-judge.json'); const spot = read('quote-spotcheck.json');
  const calls = qj.calls.filter((c) => c.success && c.parsed);
  const judges = Array.from(new Set(calls.map((c) => c.judge)));
  const itemsByCand = new Map();
  for (const c of calls) for (const it of c.parsed.items) { if (!itemsByCand.has(it.candidateId)) itemsByCand.set(it.candidateId, {}); itemsByCand.get(it.candidateId)[c.judge] = it; }
  const rowById = new Map(spot.rows.map((r) => [r.candidateId, r]));
  const perCandidate = [];
  for (const [cid, byJudge] of itemsByCand) {
    const row = rowById.get(cid) || {};
    const qVotes = { supported: 0, weak: 0, unsupported: 0 }; const tVotes = { yes: 0, no: 0, uncertain: 0 };
    for (const j of judges) { const it = byJudge[j]; if (!it) continue; qVotes[it.quoteSupport] += 1; tVotes[it.triagePlausible] += 1; }
    const maj = (votes) => { const e = Object.entries(votes).sort((a, b) => b[1] - a[1]); return e[0][1] > e[1][1] ? e[0][0] : 'split'; };
    const primQ = judges.filter((j) => primaryJudges.includes(j)).map((j) => byJudge[j] && byJudge[j].quoteSupport).filter(Boolean);
    const primT = judges.filter((j) => primaryJudges.includes(j)).map((j) => byJudge[j] && byJudge[j].triagePlausible).filter(Boolean);
    perCandidate.push({ candidateId: cid, label: row.label, pathId: row.pathId, isDemoFixture: !!row.isDemoFixture, quoteCheck: row.quoteCheck ? row.quoteCheck.status : null, byJudge: Object.fromEntries(judges.map((j) => [j, byJudge[j] ? { quoteSupport: byJudge[j].quoteSupport, triagePlausible: byJudge[j].triagePlausible, note: byJudge[j].note } : null])), qVotes, tVotes, quoteConsensus3: maj(qVotes), triageConsensus3: maj(tVotes), primaryQuote: primQ.length === 2 ? (primQ[0] === primQ[1] ? primQ[0] : 'split') : primQ[0] || null, primaryTriage: primT.length === 2 ? (primT[0] === primT[1] ? primT[0] : 'split') : primT[0] || null });
  }
  function summarize(arr) {
    const out = { n: arr.length, byJudge: {}, consensus: {}, primary: {} };
    for (const j of judges) { const ok = arr.filter((c) => c.byJudge[j]); out.byJudge[j] = { n: ok.length, quoteSupport: { supported: ok.filter((c) => c.byJudge[j].quoteSupport === 'supported').length, weak: ok.filter((c) => c.byJudge[j].quoteSupport === 'weak').length, unsupported: ok.filter((c) => c.byJudge[j].quoteSupport === 'unsupported').length }, triage: { yes: ok.filter((c) => c.byJudge[j].triagePlausible === 'yes').length, no: ok.filter((c) => c.byJudge[j].triagePlausible === 'no').length, uncertain: ok.filter((c) => c.byJudge[j].triagePlausible === 'uncertain').length }, bothSupportedYes: ok.filter((c) => c.byJudge[j].quoteSupport === 'supported' && c.byJudge[j].triagePlausible === 'yes').length }; }
    out.consensus = { supported: arr.filter((c) => c.quoteConsensus3 === 'supported').length, weak: arr.filter((c) => c.quoteConsensus3 === 'weak').length, unsupported: arr.filter((c) => c.quoteConsensus3 === 'unsupported').length, split: arr.filter((c) => c.quoteConsensus3 === 'split').length, triageYes: arr.filter((c) => c.triageConsensus3 === 'yes').length, triageNo: arr.filter((c) => c.triageConsensus3 === 'no').length, triageUncertain: arr.filter((c) => c.triageConsensus3 === 'uncertain').length, triageSplit: arr.filter((c) => c.triageConsensus3 === 'split').length, bothSupportedYes: arr.filter((c) => c.quoteConsensus3 === 'supported' && c.triageConsensus3 === 'yes').length };
    out.primary = { quoteBothSupported: arr.filter((c) => c.primaryQuote === 'supported').length, quoteBothWeak: arr.filter((c) => c.primaryQuote === 'weak').length, quoteBothUnsupported: arr.filter((c) => c.primaryQuote === 'unsupported').length, quoteSplit: arr.filter((c) => c.primaryQuote === 'split').length, triageBothYes: arr.filter((c) => c.primaryTriage === 'yes').length, triageSplit: arr.filter((c) => c.primaryTriage === 'split').length };
    return out;
  }
  const natural = perCandidate.filter((c) => !c.isDemoFixture); const demo = perCandidate.filter((c) => c.isDemoFixture);
  const pairs = {};
  for (let i = 0; i < judges.length; i += 1) for (let k = i + 1; k < judges.length; k += 1) {
    const a = judges[i], b = judges[k]; const valid = perCandidate.filter((c) => c.byJudge[a] && c.byJudge[b]);
    const qp = valid.map((c) => [c.byJudge[a].quoteSupport === 'supported', c.byJudge[b].quoteSupport === 'supported']);
    const tp = valid.map((c) => [c.byJudge[a].triagePlausible === 'yes', c.byJudge[b].triagePlausible === 'yes']);
    const exactQ = valid.filter((c) => c.byJudge[a].quoteSupport === c.byJudge[b].quoteSupport).length; const exactT = valid.filter((c) => c.byJudge[a].triagePlausible === c.byJudge[b].triagePlausible).length;
    pairs[a + ' vs ' + b] = { n: valid.length, quoteKappa: (() => { const x = m.cohenKappa(qp); return { kappa: r3(x.kappa), agreement: r3(x.agreement), table: x.table }; })(), triageKappa: (() => { const x = m.cohenKappa(tp); return { kappa: r3(x.kappa), agreement: r3(x.agreement), table: x.table }; })(), quoteExact3ClassAgreement: r3(exactQ / valid.length), triageExact3ClassAgreement: r3(exactT / valid.length) };
  }
  const flags = perCandidate.filter((c) => c.quoteConsensus3 === 'unsupported' || c.quoteConsensus3 === 'weak' || c.triageConsensus3 === 'no' || c.triageConsensus3 === 'uncertain' || c.quoteConsensus3 === 'split' || c.triageConsensus3 === 'split' || c.primaryQuote === 'split' || c.primaryTriage === 'split');
  result.quote = { judges, totalCandidates: perCandidate.length, all: summarize(perCandidate), natural: summarize(natural), demo: summarize(demo), judgePairs: pairs, flags, perCandidate, mechanical: spot.aggregates, mechanicalNatural: spot.naturalOnly };
  console.log('=== QUOTE / TRIAGE (silver; no human gold) ===');
  console.log('mechanical', JSON.stringify({ total: spot.aggregates.total, verifiedDeclared: spot.aggregates.verifiedDeclared, relocated: spot.aggregates.relocated, notFound: spot.aggregates.notFound, exactDeclared: spot.aggregates.exactDeclared, sourceConsistent: spot.aggregates.sourceConsistent }));
  for (const j of judges) { const b = result.quote.all.byJudge[j]; console.log('JUDGE', j, 'n', b.n, 'quote', JSON.stringify(b.quoteSupport), 'triage', JSON.stringify(b.triage), 'bothSupportedYes', b.bothSupportedYes); }
  console.log('consensus3 all', JSON.stringify(result.quote.all.consensus)); console.log('primary2 all', JSON.stringify(result.quote.all.primary)); console.log('natural', JSON.stringify(result.quote.natural.consensus)); console.log('demo', JSON.stringify(result.quote.demo.consensus));
  console.log('judgePairs', JSON.stringify(pairs));
  console.log('flags', flags.length, flags.map((c) => c.candidateId + ':' + c.quoteConsensus3 + '/' + c.triageConsensus3).join(' '));
}

// ============ A6 extraction multi-sample ============
if (fs.existsSync(path.join(lib.EVAL_DIR, 'extraction-multisample.json'))) {
  const ex = read('extraction-multisample.json');
  const perSession = [];
  for (const s of ex.sessions) {
    const all = ex.calls.filter((c) => c.sessionId === s.sessionId).sort((a, b) => a.sample - b.sample || a.attempt - b.attempt);
    const okBySample = new Map(); for (const c of all) if (c.ok && c.result && !okBySample.has(c.sample)) okBySample.set(c.sample, c);
    const samples = Array.from(okBySample.values()).map((c) => ({ sample: c.sample, candidates: c.result.candidates, raw: c.result.rawCandidateCount, dropped: c.result.droppedCandidateCount, totalTokens: c.result.totalTokens, durationMs: c.elapsedMs, model: c.result.model }));
    const ea = m.extractionAgreement(samples.map((x) => x.candidates));
    // triage consistency for exact normalized labels that appear in >=2 samples
    const byLabel = new Map(); let si = 0; for (const smp of samples) { for (const c of smp.candidates) { const key = m.normalizeLabelKey(c.label); if (!byLabel.has(key)) byLabel.set(key, []); byLabel.get(key).push({ sample: smp.sample, label: c.label, relation: c.relation, novelty: c.novelty, relevance: c.relevance, anchorKc: c.anchorKc, claim: c.claim, quote: c.quote }); } si += 1; }
    const replicated = Array.from(byLabel.values()).filter((v) => new Set(v.map((x) => x.sample)).size >= 2);
    const triageConsistent = replicated.filter((v) => new Set(v.map((x) => [x.relation, x.novelty, x.relevance].join('|'))).size === 1).length;
    const ledgerLabels = (s.ledgerCandidates || []).map((c) => ({ label: c.label, relation: c.relation, novelty: c.novelty, relevance: c.relevance }));
    const ledgerNorm = new Set(ledgerLabels.map((c) => m.normalizeLabelKey(c.label)));
    const sampleVsLedger = samples.map((smp) => m.pairwiseJaccard(Array.from(new Set(smp.candidates.map((c) => m.normalizeLabelKey(c.label)))), Array.from(ledgerNorm)));
    const tokens = samples.map((x) => Number(x.totalTokens || 0)); const durations = samples.map((x) => x.durationMs || 0);
    perSession.push({ sessionId: s.sessionId, suffix: s.suffix, pathId: s.pathId, taskTitle: s.taskTitle, stageNumber: s.stageNumber, ledgerLabels, ledgerCount: ledgerLabels.length, samples, sampleCount: samples.length, candidateCounts: samples.map((x) => x.candidates.length), agreement: { meanJaccard: r3(ea.meanJaccard), minJaccard: r3(ea.minJaccard), pairwiseJaccards: ea.pairwiseJaccards.map(r3), labelCounts: ea.labelCounts, universeSize: ea.universeSize, replicatedLabels: ea.replicatedLabels, replicatedTriageConsistent: triageConsistent, labels: ea.labels }, sampleVsLedgerJaccard: sampleVsLedger.map(r3), meanSampleVsLedgerJaccard: r3(m.mean(sampleVsLedger)), samplesDetail: samples.map((x) => ({ sample: x.sample, count: x.candidates.length, raw: x.raw, dropped: x.dropped, totalTokens: x.totalTokens, durationMs: x.durationMs, labels: x.candidates.map((c) => ({ label: c.label, relation: c.relation, novelty: c.novelty, relevance: c.relevance, anchorKc: c.anchorKc })) })), tokens, totalTokens: tokens.reduce((a, b) => a + b, 0), meanTokens: r3(m.mean(tokens)), meanDurationMs: r3(m.mean(durations)), maxDurationMs: Math.max(0, ...durations) });
  }
  result.extraction = { totalCalls: ex.calls.length, okCalls: ex.calls.filter((c) => c.ok).length, failedCalls: ex.calls.filter((c) => !c.ok).length, totalTokens: perSession.reduce((a, s) => a + s.totalTokens, 0), meanTokensPerCall: r3(m.mean(perSession.flatMap((s) => s.tokens))), perSession };
  console.log('=== EXTRACTION MULTISAMPLE ===');
  for (const s of perSession) console.log(' ', s.suffix, 'samples', s.sampleCount, 'counts', JSON.stringify(s.candidateCounts), 'meanJaccard', s.agreement.meanJaccard, 'min', s.agreement.minJaccard, 'universe', s.agreement.universeSize, 'replicated', s.agreement.replicatedLabels, 'replicatedTriageConsistent', s.agreement.replicatedTriageConsistent, 'ledgerVsSample', s.meanSampleVsLedgerJaccard, 'tokens', s.totalTokens);
  console.log('totalCalls', result.extraction.totalCalls, 'ok', result.extraction.okCalls, 'tokens', result.extraction.totalTokens, 'mean/call', result.extraction.meanTokensPerCall);
}

// ============ cost ============
if (cost) { result.cost = { totalRecords: cost.totalRecords, missingLogs: cost.missingLogs, byFile: cost.byFile }; console.log('=== COST ==='); for (const [k, v] of Object.entries(cost.byFile)) console.log(k, JSON.stringify({ calls: v.calls, withLog: v.withLog, totalTokens: v.totalTokens, durationMs: v.durationMs, models: v.models })); }
fs.writeFileSync(path.join(lib.EVAL_DIR, 'analysis.json'), JSON.stringify(result, null, 1));
console.log('analysis ->', path.join(lib.EVAL_DIR, 'analysis.json'));
process.exit(0);
