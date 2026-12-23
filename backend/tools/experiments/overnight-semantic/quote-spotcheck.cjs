/**
 * A9 机械出处核验：全部 47 条候选的 quote 对照快照中的原始课堂消息与 parkingLot。
 * 只读快照；不调用 LLM。用法: cd backend && node tools/experiments/overnight-semantic/quote-spotcheck.cjs
 */
const fs = require('node:fs'); const path = require('node:path');
const lib = require('./lib.cjs');
const snapshot = lib.loadSnapshot();
const unitsFile = JSON.parse(fs.readFileSync(path.join(lib.EVAL_DIR, 'units.json'), 'utf8'));
const demoPath = lib.DEMO_FIXTURE_PATH;
const normQuote = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const msgsBySession = new Map();
for (const m of snapshot.messages) { if (!msgsBySession.has(m.sessionId)) msgsBySession.set(m.sessionId, []); msgsBySession.get(m.sessionId).push({ id: Number(m.id), role: String(m.role || '').toLowerCase(), content: String(m.content || '') }); }
const sessionsById = new Map(snapshot.sessions.map((s) => [s.id, s]));
const tasksById = new Map(snapshot.subtasks.map((t) => [t.id, t]));
const milestonesById = new Map(snapshot.milestones.map((m) => [m.id, m]));
const conceptsByUser = new Map();
for (const c of snapshot.concepts) { if (!conceptsByUser.has(c.userId)) conceptsByUser.set(c.userId, []); conceptsByUser.get(c.userId).push(c); }
const rows = [];
const aggregates = { total: 0, verifiedDeclared: 0, relocated: 0, verifiedParkingLot: 0, notFound: 0, exactDeclared: 0, normalizedOnlyDeclared: 0, messageIdCorrect: 0, sourceConsistent: 0, declaredMessageExists: 0, quoteSourceCounts: {}, relationCounts: {}, noveltyCounts: {}, relevanceCounts: {}, kindCounts: {}, anchorExactMatch: 0, anchorNonNull: 0, quoteLength: {}, runIdPresent: 0 };
const quoteLens = [];
for (const row of snapshot.candidateRows) {
  let c = null; try { c = JSON.parse(row.payload); } catch {}
  if (!c) { rows.push({ rowId: row.id, error: 'bad_payload' }); continue; }
  const prov = c.provenance || {}; const quote = String(prov.quote || ''); const declaredId = Number(prov.messageId);
  const messages = msgsBySession.get(row.sessionId) || [];
  const declared = Number.isFinite(declaredId) ? messages.find((m) => m.id === declaredId) : null;
  const nq = normQuote(quote);
  const textMatches = nq ? messages.filter((m) => normQuote(m.content).includes(nq)) : [];
  const exactDeclared = Boolean(declared && quote.trim() && declared.content.includes(quote.trim()));
  const normDeclared = Boolean(declared && nq && normQuote(declared.content).includes(nq));
  const session = sessionsById.get(row.sessionId) || {}; const report = session.sessionArtifacts && session.sessionArtifacts.lessonReport;
  const parkingTexts = [];
  for (const it of (report && Array.isArray(report.parkingLot) ? report.parkingLot : [])) { if (it && typeof it.studentWords === 'string' && it.studentWords.trim()) parkingTexts.push({ field: 'studentWords', text: it.studentWords }); if (it && typeof it.topic === 'string' && it.topic.trim()) parkingTexts.push({ field: 'topic', text: it.topic }); }
  const parkingMatch = nq ? parkingTexts.filter((p) => normQuote(p.text).includes(nq)) : [];
  const expectedSource = prov.quoteSource;
  let status = 'not_found';
  if (exactDeclared || normDeclared) status = 'verified_declared';
  else if (textMatches.length > 0) status = 'relocated';
  else if (parkingMatch.length > 0) status = 'verified_parking_lot';
  if (status === 'verified_parking_lot' && expectedSource !== 'parking_lot') { /* 仍记录，下面 sourceConsistent=false */ }
  let derivedSource = null;
  if (status === 'verified_declared') derivedSource = declared.role === 'user' ? 'learner_message' : declared.role === 'assistant' ? 'teacher_message' : null;
  else if (status === 'relocated') derivedSource = textMatches[0].role === 'user' ? 'learner_message' : textMatches[0].role === 'assistant' ? 'teacher_message' : null;
  else if (status === 'verified_parking_lot') derivedSource = 'parking_lot';
  const sourceConsistent = derivedSource !== null && derivedSource === expectedSource;
  const hitIds = status === 'verified_declared' ? [declared.id] : status === 'relocated' ? textMatches.map((m) => m.id) : [];
  const task = tasksById.get(row.taskId) || {}; const milestone = milestonesById.get(task.milestoneId) || {};
  const conceptLabels = (conceptsByUser.get(row.userId) || []).map((x) => String(x.canonicalLabel || ''));
  const anchorKc = c.anchorKc == null ? null : String(c.anchorKc);
  const anchorExact = anchorKc ? conceptLabels.some((l) => l.trim().toLowerCase().replace(/\s+/g, '') === anchorKc.trim().toLowerCase().replace(/\s+/g, '')) : false;
  aggregates.total += 1;
  if (status === 'verified_declared') aggregates.verifiedDeclared += 1;
  if (status === 'relocated') aggregates.relocated += 1;
  if (status === 'verified_parking_lot') aggregates.verifiedParkingLot += 1;
  if (status === 'not_found') aggregates.notFound += 1;
  if (exactDeclared) aggregates.exactDeclared += 1;
  if (normDeclared && !exactDeclared) aggregates.normalizedOnlyDeclared += 1;
  if (status === 'verified_declared' && declared) { aggregates.messageIdCorrect += 1; aggregates.declaredMessageExists += 1; }
  if (sourceConsistent) aggregates.sourceConsistent += 1;
  aggregates.quoteSourceCounts[expectedSource || 'null'] = (aggregates.quoteSourceCounts[expectedSource || 'null'] || 0) + 1;
  aggregates.relationCounts[c.relation || 'null'] = (aggregates.relationCounts[c.relation || 'null'] || 0) + 1;
  aggregates.noveltyCounts[c.novelty || 'null'] = (aggregates.noveltyCounts[c.novelty || 'null'] || 0) + 1;
  aggregates.relevanceCounts[c.relevance || 'null'] = (aggregates.relevanceCounts[c.relevance || 'null'] || 0) + 1;
  aggregates.kindCounts[c.kind || 'null'] = (aggregates.kindCounts[c.kind || 'null'] || 0) + 1;
  if (anchorKc) aggregates.anchorNonNull += 1;
  if (anchorExact) aggregates.anchorExactMatch += 1;
  if (c.extractionRunId) aggregates.runIdPresent += 1;
  quoteLens.push(quote.length);
  rows.push({
    candidateId: c.candidateId, evidenceRowId: row.id, pathId: row.pathId, sessionId: row.sessionId, taskId: row.taskId, isDemoFixture: row.pathId === demoPath,
    taskTitle: task.title || null, stageNumber: milestone.stageNumber || null, milestoneTitle: milestone.title || null,
    label: c.label, claim: c.claim, quote, quoteLength: quote.length, relation: c.relation, novelty: c.novelty, relevance: c.relevance, confidence: c.confidence, anchorKc,
    anchorExactMatch: anchorKc ? anchorExact : null, extractionRunId: c.extractionRunId || null, source: c.source, actor: c.actor,
    provenance: { messageId: Number.isFinite(declaredId) ? declaredId : null, quoteSource: expectedSource || null, quoteSha: prov.quoteSha || null },
    quoteCheck: {
      status, exactDeclared, normDeclared, declaredMessageExists: Boolean(declared), declaredRole: declared ? declared.role : null,
      textMatchMessageIds: textMatches.map((m) => m.id), textMatchRoles: textMatches.map((m) => m.role),
      parkingMatchFields: parkingMatch.map((p) => p.field), derivedSource, sourceConsistent, hitIds,
      ambiguousMultipleMessages: status === 'relocated' && textMatches.length > 1,
    },
  });
}
quoteLens.sort((a, b) => a - b);
const pct = (p) => quoteLens.length ? quoteLens[Math.min(quoteLens.length - 1, Math.floor(p * (quoteLens.length - 1)))] : null;
aggregates.quoteLength = { min: quoteLens[0] ?? null, p50: pct(0.5), max: quoteLens[quoteLens.length - 1] ?? null };
const nonDemoRows = rows.filter((r) => !r.isDemoFixture);
const summarize = (arr) => { const a = { total: arr.length, byStatus: {}, sourceConsistent: 0, exactDeclared: 0, notFound: 0, relocated: 0 }; for (const r of arr) { if (!r.quoteCheck) continue; a.byStatus[r.quoteCheck.status] = (a.byStatus[r.quoteCheck.status] || 0) + 1; if (r.quoteCheck.sourceConsistent) a.sourceConsistent += 1; if (r.quoteCheck.exactDeclared) a.exactDeclared += 1; if (r.quoteCheck.status === 'not_found') a.notFound += 1; if (r.quoteCheck.status === 'relocated') a.relocated += 1; } return a; };
const out = { schema: 'overnight-semantic-quote-spotcheck/v1', generatedAt: new Date().toISOString(), snapshotSha256: lib.sha256(fs.readFileSync(lib.SNAP_PATH)), aggregates, naturalOnly: summarize(nonDemoRows), demoOnly: summarize(rows.filter((r) => r.isDemoFixture)), failures: rows.filter((r) => r.quoteCheck && r.quoteCheck.status !== 'verified_declared' && r.quoteCheck.status !== 'verified_parking_lot'), rows };
const outPath = path.join(lib.EVAL_DIR, 'quote-spotcheck.json');
fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log('TOTAL', aggregates.total, 'verifiedDeclared', aggregates.verifiedDeclared, 'relocated', aggregates.relocated, 'verifiedParkingLot', aggregates.verifiedParkingLot, 'notFound', aggregates.notFound);
console.log('exactDeclared', aggregates.exactDeclared, 'normalizedOnly', aggregates.normalizedOnlyDeclared, 'sourceConsistent', aggregates.sourceConsistent, 'runIdPresent', aggregates.runIdPresent);
console.log('quoteSource', JSON.stringify(aggregates.quoteSourceCounts));
console.log('relation', JSON.stringify(aggregates.relationCounts), 'novelty', JSON.stringify(aggregates.noveltyCounts), 'relevance', JSON.stringify(aggregates.relevanceCounts));
console.log('quoteLength', JSON.stringify(aggregates.quoteLength), 'anchorNonNull', aggregates.anchorNonNull, 'anchorExact', aggregates.anchorExactMatch);
console.log('naturalOnly', JSON.stringify(out.naturalOnly));
for (const f of out.failures) console.log('NON-EXACT:', f.candidateId, f.quoteCheck.status, 'declaredMsg', f.provenance.messageId, 'hitIds', f.quoteCheck.hitIds, 'label', (f.label || '').slice(0, 40));
process.exit(0);
