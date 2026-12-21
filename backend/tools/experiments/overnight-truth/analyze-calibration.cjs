/**
 * C2 calibration analysis: reads calibration-set.json + judge-runs/*.json, writes calibration-report.json.
 * ALL labels are SILVER (no human gold): the reference is the existing transfer:evidence ledger
 * (A-produced, quote-validated) plus A-rerun/B agreement. Does NOT switch any active gate.
 */
const fs = require('node:fs');
const path = require('node:path');
const OUT_DIR = path.join('E:/wenflow/backend/tools/experiments/overnight-truth');
const RUN_DIR = path.join(OUT_DIR, 'judge-runs');

function safeName(unitId) { return unitId.replace(/[^a-zA-Z0-9._-]/g, '_') + '.json'; }
function round(n, d = 4) { return typeof n === 'number' && Number.isFinite(n) ? Number(n.toFixed(d)) : null; }

function cohenKappa(pairs) {
  // pairs: [aLabel, bLabel]
  const n = pairs.length;
  if (n === 0) return { kappa: null, observed: null, expected: null, categories: {} };
  const cats = new Map();
  let agree = 0;
  for (const [a, b] of pairs) {
    if (a === b) agree += 1;
    for (const [side, label] of [[0, a], [1, b]]) {
      if (!cats.has(label)) cats.set(label, [0, 0]);
      cats.get(label)[side] += 1;
    }
  }
  const po = agree / n;
  let pe = 0;
  const categories = {};
  for (const [label, [ca, cb]] of cats) {
    pe += (ca / n) * (cb / n);
    categories[label] = { a: ca, b: cb };
  }
  const kappa = pe >= 1 ? (po === 1 ? 1 : 0) : (po - pe) / (1 - pe);
  return { kappa: round(kappa), observed: round(po), expected: round(pe), categories };
}

function prf(tp, fp, fn) {
  const precision = tp + fp > 0 ? tp / (tp + fp) : null;
  const recall = tp + fn > 0 ? tp / (tp + fn) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
  return { tp, fp, fn, precision: round(precision), recall: round(recall), f1: round(f1) };
}

function main() {
  const set = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'calibration-set.json'), 'utf8'));
  const units = set.units;
  const details = [];
  let aOk = 0, bOk = 0;
  const unitPairs = [];
  const levelPairs = [], independencePairs = [], levelPairsMatched = [], independencePairsMatched = [];
  const aKeys = new Set(), bKeys = new Set(), silverKeys = new Set();
  let aRawCount = 0, bRawCount = 0, aValidCount = 0, bValidCount = 0;
  let aRejected = 0, bRejected = 0, aOutOfUnit = 0, bOutOfUnit = 0;
  const aKeyMap = new Map(), bKeyMap = new Map(), silverKeyMap = new Map();
  const aOnlyKeys = [], bOnlyKeys = [], bothKeys = [];
  const fieldConflicts = [];
  let strictAgree = 0, quoteExact = 0, quoteContains = 0, substanceAgree = 0, correctBothAgree = 0;
  const silverCoveredUnits = [];
  const silverMissingUnits = [];
  for (const u of units) {
    const file = path.join(RUN_DIR, safeName(u.unitId));
    if (!fs.existsSync(file)) { details.push({ unitId: u.unitId, missingRun: true }); continue; }
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    const a = run.a || {}; const b = run.b || {};
    if (a.ok) aOk += 1; if (b.ok) bOk += 1;
    const aVal = Array.isArray(a.validated) ? a.validated : [];
    const bVal = Array.isArray(b.validated) ? b.validated : [];
    aRawCount += (a.rawCandidates || []).length; bRawCount += (b.rawCandidates || []).length;
    aValidCount += aVal.length; bValidCount += bVal.length;
    aRejected += (a.rejected || []).length; bRejected += (b.rejected || []).length;
    aOutOfUnit += (a.outOfUnit || []).length; bOutOfUnit += (b.outOfUnit || []).length;
    for (const c of aVal) { aKeys.add(c.key); aKeyMap.set(c.key, c); }
    for (const c of bVal) { bKeys.add(c.key); bKeyMap.set(c.key, c); }
    const sRows = Array.isArray(u.silverRows) ? u.silverRows : [];
    for (const s of sRows) {
      const key = s.messageId + ':' + s.kcId + ':' + s.criterionId;
      silverKeys.add(key); if (!silverKeyMap.has(key)) silverKeyMap.set(key, s);
    }
    const aHas = aVal.length > 0, bHas = bVal.length > 0;
    unitPairs.push([aHas ? 'has' : 'none', bHas ? 'has' : 'none']);
    if (sRows.length > 0) silverCoveredUnits.push(u.unitId); else silverMissingUnits.push(u.unitId);
    details.push({
      unitId: u.unitId, sessionId: u.sessionId, messageId: u.messageId, kcId: u.kcId,
      a: { ok: !!a.ok, ms: a.ms ?? null, error: a.error || null, raw: (a.rawCandidates || []).length, valid: aVal.map(c => c.key), rejected: (a.rejected || []).length, outOfUnit: (a.outOfUnit || []).length },
      b: { ok: !!b.ok, ms: b.ms ?? null, error: b.error || null, raw: (b.rawCandidates || []).length, valid: bVal.map(c => c.key), rejected: (b.rejected || []).length, outOfUnit: (b.outOfUnit || []).length },
      silver: sRows.map(s => ({ key: s.messageId + ':' + s.kcId + ':' + s.criterionId, level: s.level, independence: s.independence, status: s.status, evidenceId: s.evidenceId })),
      cell: aHas && bHas ? 'both' : aHas ? 'aOnly' : bHas ? 'bOnly' : 'neither',
    });
  }
  for (const key of aKeys) if (!bKeys.has(key)) aOnlyKeys.push(key);
  for (const key of bKeys) if (!aKeys.has(key)) bOnlyKeys.push(key);
  const unionKeys = Array.from(new Set([...aKeys, ...bKeys])).sort();
  for (const key of unionKeys) {
    const av = aKeyMap.get(key) || null; const bv = bKeyMap.get(key) || null;
    levelPairs.push([av ? av.level : 'absent', bv ? bv.level : 'absent']);
    independencePairs.push([av ? av.independence : 'absent', bv ? bv.independence : 'absent']);
    if (av && bv) {
      bothKeys.push(key);
      levelPairsMatched.push([av.level, bv.level]);
      independencePairsMatched.push([av.independence, bv.independence]);
      const conflicts = [];
      if (av.level !== bv.level) conflicts.push('level');
      if (av.independence !== bv.independence) conflicts.push('independence');
      if (av.correct !== bv.correct) conflicts.push('correct');
      if (av.wrongConcept !== bv.wrongConcept) conflicts.push('wrongConcept');
      if (av.correct === bv.correct) correctBothAgree += 1;
      const q = av.quoteText === bv.quoteText;
      if (q) quoteExact += 1;
      const contains = !q && typeof av.quoteText === 'string' && typeof bv.quoteText === 'string' && (av.quoteText.includes(bv.quoteText) || bv.quoteText.includes(av.quoteText));
      if (contains) quoteContains += 1;
      if (conflicts.length === 0) substanceAgree += 1;
      if (q && conflicts.length === 0) strictAgree += 1;
      fieldConflicts.push({ key, quoteMatches: q, quoteOneContainsOther: contains, fieldsAgree: conflicts.length === 0, conflicts, a: { level: av.level, independence: av.independence, confidence: av.confidence, quoteText: av.quoteText }, b: { level: bv.level, independence: bv.independence, confidence: bv.confidence, quoteText: bv.quoteText } });
    }
  }
  const both = details.filter(d => d.cell === 'both').length;
  const aOnly = details.filter(d => d.cell === 'aOnly').length;
  const bOnly = details.filter(d => d.cell === 'bOnly').length;
  const neither = details.filter(d => d.cell === 'neither').length;
  const unitKappa = cohenKappa(unitPairs);
  const unitAgreement = round((both + neither) / Math.max(1, unitPairs.length));
  const unitPosAgreement = round(both / Math.max(1, both + aOnly + bOnly));
  const candidatePrecisionRecall = {
    bVsA: prf(bothKeys.length, bOnlyKeys.length, aOnlyKeys.length),
    aVsB: prf(bothKeys.length, aOnlyKeys.length, bOnlyKeys.length),
  };
  // silver-ledger reconciliation (historical A rows; NOT gold).
  const silverReconcile = (keyMap) => {
    const predicted = Array.from(keyMap.keys());
    const hitKeys = predicted.filter(k => silverKeys.has(k));
    const newKeys = predicted.filter(k => !silverKeys.has(k));
    const missedKeys = Array.from(silverKeys).filter(k => !keyMap.has(k));
    let levelEq = 0, indepEq = 0;
    for (const k of hitKeys) { const p = keyMap.get(k), s = silverKeyMap.get(k); if (p.level === s.level) levelEq += 1; if (p.independence === s.independence) indepEq += 1; }
    return {
      ...prf(hitKeys.length, newKeys.length, missedKeys.length),
      hitKeys, newKeys, missedKeys,
      levelMatchOnHits: hitKeys.length ? round(levelEq / hitKeys.length) : null,
      independenceMatchOnHits: hitKeys.length ? round(indepEq / hitKeys.length) : null,
    };
  };
  const aSilver = silverReconcile(aKeyMap);
  const bSilver = silverReconcile(bKeyMap);
  const silverCoveredUnitCount = silverCoveredUnits.length;
  // Silver-consensus (both judges agree on fields) as an exploratory silver set.
  const consensusKeys = fieldConflicts.filter(f => f.fieldsAgree).map(f => f.key);
  // Pre-registered provisional switch criteria (NOT acted on; no human gold).
  const criteria = [
    { id: 'unit-kappa>=0.80', pass: unitKappa.kappa !== null && unitKappa.kappa >= 0.80, actual: unitKappa.kappa },
    { id: 'candidate-substance-agreement>=0.85', pass: bothKeys.length > 0 && substanceAgree / bothKeys.length >= 0.85, actual: bothKeys.length ? round(substanceAgree / bothKeys.length) : null },
    { id: 'candidate-strict-agreement>=0.70', pass: bothKeys.length > 0 && strictAgree / bothKeys.length >= 0.70, actual: bothKeys.length ? round(strictAgree / bothKeys.length) : null },
    { id: 'b-only-rate<=0.10', pass: bValidCount > 0 && bOnlyKeys.length / bValidCount <= 0.10, actual: bValidCount > 0 ? round(bOnlyKeys.length / bValidCount) : null },
    { id: 'silver-referenced-B-precision>=0.80', pass: bSilver.precision !== null && bSilver.precision >= 0.80, actual: bSilver.precision },
    { id: 'silver-referenced-B-recall>=0.85', pass: bSilver.recall !== null && bSilver.recall >= 0.85, actual: bSilver.recall },
    { id: 'human-gold-calibration-present', pass: false, actual: '0 (no human gold; all metrics are silver)' },
  ];
  const report = {
    schema: 'overnight-truth/calibration-report/v1',
    generatedAt: new Date().toISOString(),
    labelStatus: 'SILVER — no human gold; not a basis to switch active dual-judge gate',
    design: {
      unit: '(session, learner message, KC); 6 sessions x user messages x 2 KCs = 18 units; 36 (message,KC,criterion) slots',
      judgeA: 'runTransferJudgeA — deepseek-v4.1-flash via teaching-turn route, full session window, one KC at a time',
      judgeB: 'independent local-window judge — agnes-2.5-flash explicit model override, own prompt, previous assistant turn + target learner message + truthCard only',
      codeGate: 'both A and B candidates pass the SAME validateTransferEvidenceProposal + answer-exposure cap (from transfer-evidence.ts); unit scoring only counts candidates for the unit message+KC',
      sourcePath: set.sourcePath,
      truthCardStatus: 'ACWR path truthCards are verified TEST FIXTURES (reviewedBy = P2 test fixture — not academic review), not subject review',
    },
    coverage: {
      units: units.length, unitsWithRuns: details.filter(d => !d.missingRun).length,
      aOk, bOk, aRawCandidates: aRawCount, bRawCandidates: bRawCount, aValidCandidates: aValidCount, bValidCandidates: bValidCount,
      aRejected, bRejected, aOutOfUnit, bOutOfUnit,
      silverCoveredUnits: silverCoveredUnitCount, silverMissingUnits: silverMissingUnits.length,
      silverLedgerRows: set.silver.length, silverKeys: silverKeys.size,
      unitCells: { both, aOnly, bOnly, neither },
    },
    unitLevel: {
      agreement: unitAgreement, positiveAgreementJaccard: unitPosAgreement,
      kappa: unitKappa,
      table: { both, aOnly, bOnly, neither },
      bVsA: prf(both, bOnly, aOnly), aVsB: prf(both, aOnly, bOnly),
    },
    candidateLevel: {
      aKeys: aKeys.size, bKeys: bKeys.size, unionKeys: unionKeys.length, bothKeys: bothKeys.length, aOnlyKeys: aOnlyKeys.length, bOnlyKeys: bOnlyKeys.length,
      quoteExactMatches: quoteExact, quoteOneContainsOther: quoteContains, substanceAgree, strictAgree,
      substanceAgreementRate: bothKeys.length ? round(substanceAgree / bothKeys.length) : null,
      strictAgreementRate: bothKeys.length ? round(strictAgree / bothKeys.length) : null,
      correctAgreeOnBothKeys: bothKeys.length ? round(correctBothAgree / bothKeys.length) : null,
      precisionRecall: candidatePrecisionRecall,
      levelKappaOnUnion: cohenKappa(levelPairs), independenceKappaOnUnion: cohenKappa(independencePairs),
      levelKappaOnMatchedKeys: cohenKappa(levelPairsMatched), independenceKappaOnMatchedKeys: cohenKappa(independencePairsMatched),
      fieldConflicts, aOnlyKeys, bOnlyKeys,
    },
    silverReconciliation: {
      note: 'Reference = existing transfer:evidence ledger rows (A-produced, quote-validated). NOT human gold. 8/18 units have no ledger silver rows (incl. first 3c0076 session where judge timed out and wrote 0 rows, and messages where historical A returned nothing); treat silent negatives as unknown.',
      silverCoveredUnits: silverCoveredUnitCount, silverMissingUnits,
      aRerunVsSilver: aSilver, bVsSilver: bSilver,
    },
    silverConsensus: { keys: consensusKeys.length, keysList: consensusKeys, note: 'both judges agree on level/independence/correct/wrongConcept; exploratory silver only' },
    provisionalSwitchCriteria: { note: 'pre-registered thresholds for a FUTURE human-gold calibration; none of this switches any gate', criteria, allPass: criteria.every(c => c.pass) },
    decision: 'NO GATE SWITCH: A remains the only writer; shadow/B stays observational; dual-judge active eligibility requires human-gold calibration (17–40 judge-human pairs) — not satisfied tonight.',
    units: details,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'calibration-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ coverage: report.coverage, unitLevel: report.unitLevel, candidateLevel: { ...report.candidateLevel, fieldConflicts: undefined, aOnlyKeys: undefined, bOnlyKeys: undefined }, silverReconciliation: { aRerunVsSilver: { ...report.silverReconciliation.aRerunVsSilver, hitKeys: undefined, newKeys: undefined, missedKeys: undefined }, bVsSilver: { ...report.silverReconciliation.bVsSilver, hitKeys: undefined, newKeys: undefined, missedKeys: undefined } }, provisionalSwitchCriteria: report.provisionalSwitchCriteria }, null, 2));
}
main();