/** 生成 evidence manifest：哈希、调用数、评估副作用核对（只读）。 */
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const lib = require('./lib.cjs');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fileInfo = (full) => ({ file: path.basename(full), bytes: fs.statSync(full).size, sha256: sha(fs.readFileSync(full)) });
const evidence = ['snapshot.json','units.json','PREREGISTRATION.md','gate-shadow-runs.json','judge-pairwise.json','judge-pairwise-majority.json','quote-spotcheck.json','quote-judge.json','extraction-multisample.json','extraction-alignment-judge.json','cost-summary.json','analysis.json','report-numbers.txt','analyze-console.log','jest-targeted.log'].map((f) => fileInfo(path.join(lib.EVAL_DIR, f))).filter((x) => fs.existsSync(path.join(lib.EVAL_DIR, x.file)));
const scriptsDir = path.join(lib.ROOT, 'backend/tools/experiments/overnight-semantic');
const scripts = fs.readdirSync(scriptsDir).filter((f) => /\.(cjs|md|json)$/.test(f)).sort().map((f) => fileInfo(path.join(scriptsDir, f)));
const db = new DatabaseSync(path.join(lib.ROOT, 'backend/prisma/dev.db'), { readOnly: true });
const gatherPc = [];
for (const f of ['gate-shadow-runs.json','judge-pairwise.json','judge-pairwise-majority.json','quote-judge.json','extraction-multisample.json','extraction-alignment-judge.json']) {
  const j = JSON.parse(fs.readFileSync(path.join(lib.EVAL_DIR, f), 'utf8'));
  for (const c of j.calls || []) { const id = (c.run && c.run.promptCallId) || c.promptCallId || (c.result && c.result.promptCallId) || null; if (id) gatherPc.push({ file: f, id, gateRunId: c.run && c.run.gateRunId }); }
}
const uniquePc = Array.from(new Set(gatherPc.map((x) => x.id)));
const found = []; for (const id of uniquePc) { const row = db.prepare('select id,agentId,model,success,durationMs,tokenUsage from prompt_call_logs where id=?').get(id); if (row) found.push(row); }
let tokens = 0; const byAgent = {}; for (const r of found) { let tu = {}; try { tu = JSON.parse(r.tokenUsage || '{}'); } catch {} tokens += Number(tu.total || 0); const k = r.agentId; if (!byAgent[k]) byAgent[k] = { calls: 0, tokens: 0 }; byAgent[k].calls += 1; byAgent[k].tokens += Number(tu.total || 0); }
const gateRunIds = Array.from(new Set(gatherPc.map((x) => x.gateRunId).filter(Boolean)));
const gateRunIdsInLedger = gateRunIds.filter((gid) => db.prepare("select count(*) n from learner_evidence where evidenceType='kc:emergent-feed-gate-run' and payload like ?").get('%' + gid + '%').n > 0);
const gateRunRowsLive = db.prepare("select count(*) n from learner_evidence where evidenceType='kc:emergent-feed-gate-run'").get().n;
const candRowsLive = db.prepare("select count(*) n from learner_evidence where evidenceType='kc:emergent-candidate'").get().n;
const runRowsLive = db.prepare("select count(*) n from learner_evidence where evidenceType='kc:emergent-candidate-run'").get().n;
const reportPath = path.join(lib.IMPL_DIR, 'OVERNIGHT-A-EVAL-20261220.md'); const report = fs.existsSync(reportPath) ? fileInfo(reportPath) : null;
const manifest = { schema: 'overnight-semantic-eval-manifest/v1', generatedAt: new Date().toISOString(), snapshotSha256: sha(fs.readFileSync(lib.SNAP_PATH)), report, evidence, scripts, audit: { evidencePromptCallIds: gatherPc.length, uniquePromptCallIds: uniquePc.length, promptCallIdsFoundInDb: found.length, promptCallsMissingFromDb: uniquePc.length - found.length, totalTokensByPromptCall: tokens, byAgent, evalGateRunIds: gateRunIds.length, evalGateRunIdsFoundInLearnerEvidence: gateRunIdsInLedger.length, liveLearnerEvidenceGateRunRows: gateRunRowsLive, liveLearnerEvidenceCandidateRows: candRowsLive, liveLearnerEvidenceRunLedgerRows: runRowsLive } };
fs.writeFileSync(path.join(lib.EVAL_DIR, 'MANIFEST.json'), JSON.stringify(manifest, null, 1));
console.log('MANIFEST', JSON.stringify(manifest.audit));
process.exit(0);
