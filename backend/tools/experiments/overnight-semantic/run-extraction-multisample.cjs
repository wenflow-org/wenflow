/**
 * A6 补充：对 3 个固定 session 做 N=3 真实语义抽取采样（纯函数；不写 DB），观察 label/claim 漂移与成本。
 * 输入由 snapshot 按 capture 时同口径重建：session/context=sessionArtifacts.taskContext||{}/lessonContract/knowledgeState/wrapup/parkingLot/messages。
 * 用法: cd backend && node tools/experiments/overnight-semantic/run-extraction-multisample.cjs [--samples=3] [--concurrency=3]
 */
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const fs = require('node:fs'); const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const lib = require('./lib.cjs');
const { extractEmergentKcCandidatesSemantically } = require('E:/wenflow/backend/src/services/ai-teaching/emergent-kc-semantic.ts');
const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=').slice(1).join('=') : d; };
const SAMPLES = Number(arg('samples', '3'));
const CONCURRENCY = Math.max(1, Number(arg('concurrency', '3')));
const OUT = path.join(lib.EVAL_DIR, arg('out', 'extraction-multisample.json'));
const TARGET_SUFFIXES = ['a976657c65f5', 'c7522f135bc3', '903689c60d90'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unique = (arr) => Array.from(new Set(arr.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)));

function buildInput(session, snapshot) {
  const art = session.sessionArtifacts || {};
  const ks = lib.parseJsonSafe(session.knowledgeState); const wrapup = lib.parseJsonSafe(session.wrapup);
  const parkingLot = Array.isArray(art.lessonReport && art.lessonReport.parkingLot) ? art.lessonReport.parkingLot : [];
  const messages = snapshot.messages.filter((m) => m.sessionId === session.id).sort((a, b) => Number(a.id) - Number(b.id)).map((m) => ({ id: Number(m.id), role: m.role, content: m.content }));
  const context = art.taskContext || {};
  const coreKcs = (art.lessonContract && Array.isArray(art.lessonContract.coreKcs) ? art.lessonContract.coreKcs : []).map((k) => ({ kcId: k && k.kcId != null ? k.kcId : null, name: k && k.name != null ? k.name : null }));
  const taskKcs = (Array.isArray(context.taskKcs) ? context.taskKcs : []).map((k) => ({ kcId: k && k.kcId != null ? k.kcId : null, name: k && k.name != null ? k.name : null }));
  const wrapupStill = (wrapup && wrapup.progress && wrapup.progress.stillLearning) || (wrapup && wrapup.summary && wrapup.summary.progress && wrapup.summary.progress.stillLearning) || [];
  const baselineSignals = { coreKcNames: unique([...coreKcs.map((k) => k.name), ...taskKcs.map((k) => k.name)]), stillLearning: unique(Array.isArray(wrapupStill) ? wrapupStill : []), parkingLotTopics: unique(parkingLot.map((p) => p && p.topic)), fragileConcepts: [], strugglingConcepts: [] };
  return { input: { session: { id: session.id, userId: session.userId, learningPathId: session.learningPathId, taskId: session.taskId, mode: session.mode }, coreKcs, taskKcs, knowledgeState: Array.isArray(ks) ? ks : [], wrapup: wrapup || null, parkingLot, messages, baselineSignals, maxCandidates: 3 }, meta: { messageCount: messages.length, lessonContractTitle: null, parkingLotCount: parkingLot.length, contextTaskKcCount: taskKcs.length } };
}

(async () => {
  const snapshot = lib.loadSnapshot();
  const targetSessions = TARGET_SUFFIXES.map((suffix) => { const s = snapshot.sessions.find((x) => x.id.endsWith(suffix)); if (!s) throw new Error('session not found ' + suffix); return s; });
  const base = { schema: 'overnight-semantic-extraction-multisample/v1', startedAt: new Date().toISOString(), samples: SAMPLES, targetSuffixes: TARGET_SUFFIXES, snapshotSha256: lib.sha256(fs.readFileSync(lib.SNAP_PATH)), sessions: [], calls: [] };
  for (const s of targetSessions) {
    const task = snapshot.subtasks.find((t) => t.id === s.taskId) || {}; const ms = snapshot.milestones.find((m) => m.id === s.milestoneId) || {};
    const ledger = snapshot.candidateRows.filter((r) => r.sessionId === s.id).map((r) => { const p = lib.parseJsonSafe(r.payload) || {}; return { candidateId: p.candidateId, label: p.label, claim: p.claim, relation: p.relation, novelty: p.novelty, relevance: p.relevance, anchorKc: p.anchorKc, quote: p.provenance && p.provenance.quote, extractionRunId: p.extractionRunId || null }; });
    base.sessions.push({ sessionId: s.id, suffix: s.id.slice(-12), pathId: s.learningPathId, taskId: s.taskId, taskTitle: task.title || null, stageNumber: ms.stageNumber || null, stageTitle: ms.title || null, ledgerCandidates: ledger });
  }
  const existing = fs.existsSync(OUT) && JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const manifest = existing && existing.schema === base.schema ? existing : base;
  if (!manifest.sessions || !manifest.sessions.length) manifest.sessions = base.sessions;
  fs.writeFileSync(OUT, JSON.stringify(manifest, null, 1));
  const db = new DatabaseSync(path.join(lib.ROOT, 'backend/prisma/dev.db'), { readOnly: true });
  async function lookupLog(promptCallId) { if (!promptCallId) return null; for (let i = 0; i < 8; i += 1) { try { const row = db.prepare('select id,agentId,model,success,durationMs,tokenUsage,promptAttemptCount,llmRequestCount,pathId,userId,sessionId,createdAt from prompt_call_logs where id=?').get(promptCallId); if (row) { let tu = row.tokenUsage; try { tu = JSON.parse(tu || 'null'); } catch {} return { ...row, tokenUsage: tu }; } } catch {} await sleep(250); } return null; }
  const done = new Set(manifest.calls.filter((c) => c.ok && c.result).map((c) => c.sessionId + '|' + c.sample));
  const jobs = []; for (const s of targetSessions) for (let k = 1; k <= SAMPLES; k += 1) if (!done.has(s.id + '|' + k)) jobs.push({ s, k });
  console.log('targetSessions', targetSessions.map((s) => s.id.slice(-12)).join(','), 'pending calls', jobs.length);
  let cursor = 0; let doneCount = 0;
  async function runOne(job) {
    const { s, k } = job; const { input } = buildInput(s, snapshot);
    let attempt = 0; let lastErr = null; let result = null; let elapsedMs = 0;
    while (true) {
      attempt += 1; const t0 = Date.now();
      try { const res = await extractEmergentKcCandidatesSemantically(input); elapsedMs = Date.now() - t0; result = res; lastErr = res.ok ? null : (res.error || 'ok=false'); } catch (e) { elapsedMs = Date.now() - t0; result = null; lastErr = String(e && e.message || e); }
      if (result && result.ok) break; if (attempt >= 2) break; await sleep(1500);
    }
    const log = result && result.promptCallId ? await lookupLog(result.promptCallId) : null;
    const entry = { sessionId: s.id, suffix: s.id.slice(-12), sample: k, attempt, startedAt: new Date().toISOString(), elapsedMs, ok: Boolean(result && result.ok), error: lastErr, promptCallId: result && result.promptCallId || null, result: result ? { ok: result.ok, model: result.model || null, rawCandidateCount: result.rawCandidateCount ?? null, droppedCandidateCount: result.droppedCandidateCount ?? null, dropReasons: result.dropReasons || {}, promptTokens: result.promptTokens ?? null, completionTokens: result.completionTokens ?? null, totalTokens: result.totalTokens ?? null, durationMs: result.durationMs ?? null, candidates: (result.candidates || []).map((c) => ({ label: c.label, claim: c.claim, kind: c.kind, source: c.source, actor: c.actor, evidenceMessageId: c.evidenceMessageId, quote: c.quote, quoteSource: c.quoteSource, relation: c.relation, novelty: c.novelty, relevance: c.relevance, anchorKc: c.anchorKc, confidence: c.confidence, rationale: c.rationale })) } : null, promptLog: log };
    manifest.calls.push(entry); manifest.calls.sort((a, b) => a.sessionId.localeCompare(b.sessionId) || a.sample - b.sample || a.attempt - b.attempt); manifest.updatedAt = new Date().toISOString(); fs.writeFileSync(OUT, JSON.stringify(manifest, null, 1));
    doneCount += 1; console.log('[' + doneCount + '/' + jobs.length + ']', s.id.slice(-12), 'sample', k, 'ok', entry.ok, 'cands', result ? result.candidates.length : null, 'raw', result && result.rawCandidateCount, 'dropped', result && result.droppedCandidateCount, 'ms', elapsedMs, 'tokens', (result && result.totalTokens) ?? (log && log.tokenUsage && log.tokenUsage.total) ?? null, 'err', lastErr ? String(lastErr).slice(0, 100) : '');
  }
  async function worker() { while (cursor < jobs.length) { const job = jobs[cursor]; cursor += 1; await runOne(job); } }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, jobs.length)) }, () => worker()));
  manifest.finishedAt = new Date().toISOString(); fs.writeFileSync(OUT, JSON.stringify(manifest, null, 1)); console.log('DONE'); process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
