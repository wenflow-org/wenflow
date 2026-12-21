/** 纯函数指标（无 DB / 无 LLM）：A3/A6/A9 的规则无关统计（集合、Jaccard、一致率、κ、judge 语义标签聚合）。 */
function pairwiseJaccard(a, b) {
  const A = new Set(a || []); const B = new Set(b || []);
  let inter = 0; for (const x of A) if (B.has(x)) inter += 1;
  const union = A.size + B.size - inter;
  return union === 0 ? 1 : inter / union;
}
function mean(nums) { const a = (nums || []).filter((n) => typeof n === 'number' && Number.isFinite(n)); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; }
function median(nums) { const a = (nums || []).filter((n) => typeof n === 'number' && Number.isFinite(n)).slice().sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }
function quantile(nums, q) { const a = (nums || []).filter((n) => typeof n === 'number' && Number.isFinite(n)).slice().sort((x, y) => x - y); if (!a.length) return null; const i = Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1)))); return a[i]; }

/** judge 语义标签聚合：labelsById = {candidateId: 'valuable'|'duplicate'|'stale'|'unsupported'|'low_value'} */
function computeFeedMetrics(poolIds, labelsById, feedIds) {
  const feed = Array.from(new Set(feedIds || []));
  const valuable = (poolIds || []).filter((id) => labelsById[id] === 'valuable');
  const valuableSet = new Set(valuable);
  const counts = { valuable: 0, duplicate: 0, stale: 0, unsupported: 0, low_value: 0 };
  for (const id of feed) { const l = labelsById[id]; if (Object.prototype.hasOwnProperty.call(counts, l)) counts[l] += 1; }
  const keep = feed.length;
  const falseDropIds = (poolIds || []).filter((id) => valuableSet.has(id) && !feed.includes(id));
  return {
    keep, empty: keep === 0, poolSize: (poolIds || []).length, valuableInPool: valuable.length,
    counts, valuePrecision: keep ? counts.valuable / keep : null,
    duplicateRate: keep ? counts.duplicate / keep : null, staleRate: keep ? counts.stale / keep : null,
    unsupportedRate: keep ? counts.unsupported / keep : null, lowValueRate: keep ? counts.low_value / keep : null,
    nonValuableRate: keep ? (keep - counts.valuable) / keep : null,
    falseDropCount: falseDropIds.length, falseDropIds,
    valuableCoverage: valuable.length ? (valuable.length - falseDropIds.length) / valuable.length : null,
  };
}

/** 多采样 keep-set 稳定性（gate N=3） */
function keepSetStability(sampleKeepSets) {
  const sets = (sampleKeepSets || []).filter(Array.isArray);
  const n = sets.length; if (!n) return { samples: 0 };
  const universe = Array.from(new Set(sets.flat()));
  const jaccards = []; for (let i = 0; i < n; i += 1) for (let j = i + 1; j < n; j += 1) jaccards.push(pairwiseJaccard(sets[i], sets[j]));
  const perCandidate = universe.map((id) => { const votes = sets.filter((s) => s.includes(id)).length; return { candidateId: id, keepVotes: votes }; });
  const allSame = perCandidate.filter((c) => c.keepVotes === n || c.keepVotes === 0).length;
  const majority = perCandidate.filter((c) => c.keepVotes * 2 > n).map((c) => c.candidateId);
  const flips = perCandidate.filter((c) => c.keepVotes > 0 && c.keepVotes < n).map((c) => c.candidateId);
  return {
    samples: n, sizes: sets.map((s) => s.length), keepSetJaccards: jaccards, meanJaccard: mean(jaccards), minJaccard: jaccards.length ? Math.min(...jaccards) : null,
    allIdenticalKeepSet: jaccards.length > 0 && jaccards.every((x) => x === 1),
    candidateCount: universe.length, allSamplesAgreeCandidates: allSame, allSamplesAgreeRate: universe.length ? allSame / universe.length : null,
    flipCandidates: flips, majorityKeep: majority, majorityKeepSize: majority.length, perCandidate,
  };
}

/** 逐候选完整决策一致率：decisionsBySample = [[{candidateId, keep, relevance, novelty, duplicateOf, anchorNodeId}...]...] */
function decisionConsistency(poolIds, decisionsBySample) {
  const samples = (decisionsBySample || []).filter(Array.isArray); const n = samples.length;
  if (!n) return { samples: 0 };
  const maps = samples.map((ds) => new Map(ds.map((d) => [d.candidateId, d])));
  let allEqual = 0; let keepAllEqual = 0; let compared = 0;
  for (const id of poolIds || []) {
    const tuples = maps.map((m) => { const d = m.get(id); return d ? [d.keep, d.relevance, d.novelty, d.duplicateOf == null ? null : d.duplicateOf, d.anchorNodeId == null ? null : d.anchorNodeId].join('|') : 'NO_DECISION'; });
    const keepTuples = maps.map((m) => { const d = m.get(id); return d ? String(d.keep) : 'NO_DECISION'; });
    compared += 1; if (new Set(tuples).size === 1) allEqual += 1; if (new Set(keepTuples).size === 1) keepAllEqual += 1;
  }
  return { samples: n, candidatesCompared: compared, fullDecisionAllEqual: allEqual, fullDecisionAllEqualRate: compared ? allEqual / compared : null, keepAllEqual, keepAllEqualRate: compared ? keepAllEqual / compared : null };
}

/** 归一 label 集合 Jaccard（抽取多采样；只做精确归一身份，不做语义相似） */
function normalizeLabelKey(label) { return String(label ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ''); }
function extractionAgreement(samples) {
  const labelSets = (samples || []).map((cs) => new Set((cs || []).map((c) => normalizeLabelKey(c.label)).filter(Boolean)));
  const jaccards = []; for (let i = 0; i < labelSets.length; i += 1) for (let j = i + 1; j < labelSets.length; j += 1) { const a = Array.from(labelSets[i]); const b = Array.from(labelSets[j]); jaccards.push(pairwiseJaccard(a, b)); }
  const universe = Array.from(new Set(labelSets.flatMap((s) => Array.from(s))));
  const labels = universe.map((l) => ({ label: l, inSamples: labelSets.filter((s) => s.has(l)).length }));
  const replicated = labels.filter((l) => l.inSamples >= 2).length;
  return { samples: labelSets.length, labelCounts: labelSets.map((s) => s.size), pairwiseJaccards: jaccards, meanJaccard: mean(jaccards), minJaccard: jaccards.length ? Math.min(...jaccards) : null, universeSize: universe.length, replicatedLabels: replicated, labels };
}

/** Cohen's κ for paired binary ratings */
function cohenKappa(pairs) {
  const valid = (pairs || []).filter((p) => p && p[0] !== null && p[0] !== undefined && p[1] !== null && p[1] !== undefined);
  const n = valid.length; if (!n) return { n: 0, kappa: null, agreement: null };
  let a = 0, b = 0, c = 0, d = 0;
  for (const [x, y] of valid) { if (x && y) a += 1; else if (x && !y) b += 1; else if (!x && y) c += 1; else d += 1; }
  const po = (a + d) / n;
  const px = ((a + b) / n) * ((a + c) / n); const py = ((c + d) / n) * ((b + d) / n); const pe = px + py;
  const kappa = pe === 1 ? (po === 1 ? 1 : 0) : (po - pe) / (1 - pe);
  return { n, agreement: po, kappa, table: { bothTrue: a, firstOnly: b, secondOnly: c, bothFalse: d } };
}

module.exports = { pairwiseJaccard, mean, median, quantile, computeFeedMetrics, keepSetStability, decisionConsistency, normalizeLabelKey, extractionAgreement, cohenKappa };
