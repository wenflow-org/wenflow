/**
 * Read-only real-DB verification for the C3 truth table + C6 delayed mastery plan.
 * Uses the ACWR demo path (the only path with active transfer:evidence rows; truthCards are
 * clearly-labelled test fixtures, not academic review). Writes nothing.
 */
const fs = require('node:fs');
const path = require('node:path');
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const ROOT = 'E:/wenflow';
const OUT_DIR = path.join(ROOT, 'backend/tools/experiments/overnight-truth');
const { loadEvidenceTruthTable } = require(path.join(ROOT, 'backend/src/services/learner/evidence-truth-table.ts'));

const userId = 'u_acwr_acute_demo_20261219';
const pathId = 'lp_acwr_acute_demo_20261219';

function summarize(label, loaded) {
  if (!loaded) { console.log(label, 'NOT FOUND'); return null; }
  const t = loaded.table;
  console.log('=== ' + label + ' ===');
  console.log('scope', JSON.stringify(t.scope), 'generatedAt', t.generatedAt, 'advisory', t.advisory, 'hardGate', t.hardGate);
  console.log('totals', JSON.stringify({ totalKcs: t.totals.totalKcs, covered: t.totals.covered, independent: t.totals.independent, learned: t.totals.learned, mastered: t.totals.mastered, activeRows: t.totals.activeRows, needsReviewRows: t.totals.needsReviewRows, ignoredRetentionProbeRows: t.totals.ignoredRetentionProbeRows, ignoredOutOfRosterRows: t.totals.ignoredOutOfRosterRows }));
  for (const kc of t.kcs) {
    console.log(' -', kc.kcId, '|', kc.kcName, '| truthCard', kc.truthCardStatus, '| covered', kc.covered, 'independent', kc.independent, 'learned', kc.learned, 'mastered', kc.mastered, '| blocked:', kc.blockedReasons.map(r => r.code).join(','));
  }
  console.log('blockedReasons', JSON.stringify(t.blockedReasons.map(r => ({ code: r.code, count: r.count, kcIds: r.kcIds }))));
  console.log('delayedMasteryPlan', JSON.stringify(t.delayedMasteryPlan.map(p => ({ kcId: p.kcId, state: p.state, reason: p.reason, anchorEvidenceId: p.anchorEvidenceId, anchorAt: p.anchorAt, dueAt: p.dueAt, windowEndsAt: p.windowEndsAt, probeSeeds: p.probeSeeds.length }))));
  return t;
}
async function main() {
  const out = {};
  // 1) path-level state at the wall clock (now)
  const now = new Date();
  const pathLevel = await loadEvidenceTruthTable({ userId, pathId, now });
  out.pathLevel = summarize('path-level (now=' + now.toISOString() + ')', pathLevel);
  // 2) with the latest completed session (roster from session's task, ACWR demo task falls back to all KCs)
  const latestSession = 'teaching_u_acwr_acute_demo_20261219_1e1faf5f-2a10-4824-a02e-e52d131d4f02';
  const withSession = await loadEvidenceTruthTable({ userId, pathId, sessionId: latestSession, now });
  out.withSession = summarize('with-session (latest 1e1f)', withSession);
  // 3) future clock: after the earliest far evidence + 24h, before +72h
  const futureNow = new Date('2026-12-21T06:00:00.000Z');
  const future = await loadEvidenceTruthTable({ userId, pathId, now: futureNow });
  out.future = summarize('future now=' + futureNow.toISOString(), future);
  // 4) ownership negatives
  out.wrongUser = await loadEvidenceTruthTable({ userId: 'someone-else', pathId, now });
  out.wrongPath = await loadEvidenceTruthTable({ userId, pathId: 'lp_missing', now });
  out.wrongSession = await loadEvidenceTruthTable({ userId, pathId, sessionId: 'sess_missing', now });
  console.log('ownership negatives: wrongUser=', out.wrongUser === null, 'wrongPath=', out.wrongPath === null, 'wrongSession=', out.wrongSession === null);
  fs.writeFileSync(path.join(OUT_DIR, 'truth-table-acwr.json'), JSON.stringify({ generatedAt: now.toISOString(), pathLevel: out.pathLevel, withSession: out.withSession, future: out.future, ownershipNegatives: { wrongUser: out.wrongUser === null, wrongPath: out.wrongPath === null, wrongSession: out.wrongSession === null } }, null, 2));
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });