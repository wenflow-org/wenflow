/** 纯函数自测（node backend/tools/experiments/overnight-semantic/selftest.cjs；无 DB/LLM）。 */
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const m = require('./metrics.cjs'); const jc = require('./judge-common.cjs');
let passed = 0; function t(name, fn) { fn(); passed += 1; console.log('ok -', name); }

t('jaccard empty/identical/disjoint', () => { assert.equal(m.pairwiseJaccard([], []), 1); assert.equal(m.pairwiseJaccard(['a'], ['a']), 1); assert.equal(m.pairwiseJaccard(['a'], ['b']), 0); assert.equal(m.pairwiseJaccard(['a', 'b'], ['b', 'c']), 1 / 3); });
t('feed metrics: duplicate/stale/valuable/false-drop/precision/coverage', () => {
  const pool = ['a', 'b', 'c', 'd']; const labels = { a: 'valuable', b: 'duplicate', c: 'valuable', d: 'stale' };
  const fm = m.computeFeedMetrics(pool, labels, ['a', 'b']);
  assert.equal(fm.keep, 2); assert.equal(fm.empty, false); assert.equal(fm.counts.valuable, 1); assert.equal(fm.counts.duplicate, 1);
  assert.equal(fm.valuePrecision, 0.5); assert.equal(fm.duplicateRate, 0.5); assert.equal(fm.staleRate, 0);
  assert.deepEqual(fm.falseDropIds, ['c']); assert.equal(fm.falseDropCount, 1); assert.equal(fm.valuableCoverage, 0.5);
  const empty = m.computeFeedMetrics(pool, labels, []); assert.equal(empty.keep, 0); assert.equal(empty.empty, true); assert.equal(empty.valuePrecision, null); assert.equal(empty.falseDropCount, 2); assert.equal(empty.valuableCoverage, 0);
  const nonValFeed = m.computeFeedMetrics(pool, labels, ['b', 'd']); assert.equal(nonValFeed.valuableCoverage, 0); assert.equal(nonValFeed.falseDropCount, 2);
  const fullCov = m.computeFeedMetrics(pool, labels, ['a', 'c', 'b']); assert.equal(fullCov.valuableCoverage, 1);
  const onlyDropped = m.computeFeedMetrics(pool, { a: 'valuable', b: 'duplicate', c: 'valuable', d: 'stale' }, ['b', 'd']); assert.equal(onlyDropped.valuePrecision, 0); assert.equal(onlyDropped.nonValuableRate, 1);
});
t('keep-set stability: votes/Jaccard/majority/flips', () => {
  const s = m.keepSetStability([['a', 'b'], ['a', 'b'], ['a', 'c']]);
  assert.equal(s.samples, 3); assert.deepEqual(s.sizes, [2, 2, 2]); assert.deepEqual(s.majorityKeep, ['a', 'b']); assert.deepEqual(s.flipCandidates.sort(), ['b', 'c']); assert.equal(s.allIdenticalKeepSet, false);
  assert.equal(s.candidateCount, 3); assert.equal(s.allSamplesAgreeCandidates, 1);
  const same = m.keepSetStability([['a'], ['a'], ['a']]); assert.equal(same.allIdenticalKeepSet, true); assert.equal(same.meanJaccard, 1);
});
t('decision consistency: full tuple vs keep only', () => {
  const pool = ['a', 'b']; const d = (keep, rel, nov, dup, anchor) => ({ candidateId: '', keep, relevance: rel, novelty: nov, duplicateOf: dup, anchorNodeId: anchor });
  const s1 = [{ ...d(true, 'next_stage', 'novel', null, 'x'), candidateId: 'a' }, { ...d(false, 'low', 'partial', null, null), candidateId: 'b' }];
  const s2 = [{ ...d(true, 'next_stage', 'novel', null, 'y'), candidateId: 'a' }, { ...d(false, 'low', 'partial', null, null), candidateId: 'b' }];
  const c = m.decisionConsistency(pool, [s1, s2]); assert.equal(c.keepAllEqual, 2); assert.equal(c.fullDecisionAllEqual, 1); assert.equal(c.fullDecisionAllEqualRate, 0.5);
});
t('extraction agreement: exact normalized labels only', () => {
  const a = m.extractionAgreement([[{ label: 'A B' }, { label: 'c' }], [{ label: 'ab' }, { label: 'd' }], [{ label: 'A B' }, { label: 'd' }]]);
  assert.equal(a.samples, 3); assert.equal(a.replicatedLabels, 2); assert.equal(a.meanJaccard, (1 / 3 + 1 / 3 + 1) / 3);
});
t('cohen kappa: perfect/zero-ish', () => {
  assert.equal(m.cohenKappa([[true, true], [false, false], [true, true]]).kappa, 1);
  const k = m.cohenKappa([[true, true], [true, false], [false, true], [false, false]]); assert.equal(k.agreement, 0.5); assert.equal(k.kappa, 0);
});
t('pairwise validator: valid / missing id / bad label / unknown id', () => {
  const pool = ['a', 'b']; const ok = { preferred: 'X', poolLabels: { a: { label: 'valuable', reason: '' }, b: { label: 'duplicate', reason: '' } }, falseDropX: [], falseDropY: [] };
  assert.equal(jc.validatePairwiseOutput(ok, pool).valid, true);
  assert.equal(jc.validatePairwiseOutput({ ...ok, poolLabels: { a: ok.poolLabels.a } }, pool).valid, false);
  assert.equal(jc.validatePairwiseOutput({ ...ok, poolLabels: { ...ok.poolLabels, a: { label: 'great' } } }, pool).valid, false);
  assert.equal(jc.validatePairwiseOutput({ ...ok, poolLabels: { ...ok.poolLabels, z: { label: 'valuable' } } }, pool).valid, false);
  assert.equal(jc.validatePairwiseOutput({ ...ok, preferred: 'A' }, pool).valid, false);
  const n = jc.normalizePairwiseOutput({ ...ok, poolLabels: { a: { label: 'valuable', reason: 'r' }, b: 'stale' }, falseDropX: ['a', 'zzz'] }, pool);
  assert.equal(n.poolLabels.b.label, 'stale'); assert.deepEqual(n.falseDropX, ['a']);
});
t('quote validator + normalizer', () => {
  const ids = ['a', 'b']; const ok = { items: [{ candidateId: 'a', quoteSupport: 'supported', triagePlausible: 'yes', note: '' }, { candidateId: 'b', quoteSupport: 'weak', triagePlausible: 'uncertain', note: 'x' }] };
  assert.equal(jc.validateQuoteOutput(ok, ids).valid, true);
  assert.equal(jc.validateQuoteOutput({ items: [ok.items[0]] }, ids).valid, false);
  assert.equal(jc.validateQuoteOutput({ items: [ok.items[0], { ...ok.items[1], quoteSupport: 'bad' }] }, ids).valid, false);
  assert.equal(jc.validateQuoteOutput({ items: [ok.items[0], { ...ok.items[1], triagePlausible: 'maybe' }] }, ids).valid, false);
});
assert.ok(fs.existsSync(path.join(__dirname, '..', '..', '..', '..', 'audit-reports', 'learning-real-and-visual-20261217', 'implementation-20261217', 'overnight-semantic-eval', 'PREREGISTRATION.md')));
console.log('SELFTEST PASSED', passed, 'tests');
