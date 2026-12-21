/**
 * C1 truthCard review apply script — safest gate in front of truthCard verification.
 *
 * DEFAULT = DRY-RUN. Nothing is written without `--apply`.
 * NEVER promotes anything on its own: it only applies a decisions file that a real human subject
 * reviewer filled (reviewerKind=human-subject-reviewer, subjectReviewAttested=true), binds each
 * decision to the exact current card via normalizedHash + truthCardVersion, re-validates every
 * updated card with core `validateTruthCard`, and backs up aiPromptTemplate before writing.
 * Empty template / placeholders / fixture labels / AI labels / hash drift are rejected (no write).
 *
 * Usage (from repo root):
 *   node backend/tools/experiments/overnight-truth/apply-truthcard-review.cjs --decisions=<file> [--apply]
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
process.env.TS_NODE_PROJECT = process.env.TS_NODE_PROJECT || 'E:/wenflow/backend/tsconfig.json';
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const ROOT = 'E:/wenflow';
const OUT_DIR = path.join(ROOT, 'backend/tools/experiments/overnight-truth');
const { normalizeTruthCardWithDiagnostics, validateTruthCard } = require(path.join(ROOT, 'backend/src/core/truth-card.ts'));
const prisma = require(path.join(ROOT, 'backend/src/config/database.ts')).default;

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const DECISIONS_FILE = (args.find(a => a.startsWith('--decisions=')) || '').split('=')[1] || path.join(OUT_DIR, 'truthcard-review-decisions.template.json');
const PLACEHOLDER_RE = /^\s*<[^>]*>\s*$|\bTODO\b|\bFIXME\b/i;
const FIXTURE_OR_AI_RE = /test fixture|not academic review/i;
const AI_ONLY_RE = /^(ai|llm|bot|assistant|chatgpt|gpt|claude|deepseek|codex)$/i;

function sha256(text) { return crypto.createHash('sha256').update(String(text)).digest('hex'); }
function str(v) { return typeof v === 'string' ? v.trim() : ''; }
function isIso(v) { const s = str(v); if (!s) return false; const t = Date.parse(s); return !Number.isNaN(t) && /^\d{4}-\d{2}-\d{2}/.test(s); }
function isPlaceholder(v) { const s = str(v); return !s || PLACEHOLDER_RE.test(s); }
function invalidHumanLabel(v) { const s = str(v); return !s || FIXTURE_OR_AI_RE.test(s) || AI_ONLY_RE.test(s) || isPlaceholder(s); }

function parseRef(ref) {
  const s = str(ref);
  const sep = s.indexOf('::');
  if (sep < 0) return null;
  const pathId = s.slice(0, sep);
  const rest = s.slice(sep + 2);
  const at = rest.indexOf('@');
  if (at < 0) return null;
  return { pathId, kcId: rest.slice(0, at), version: rest.slice(at + 1) };
}

function topLevelKc(annotation, kcId) {
  const hits = [];
  for (const group of (annotation && Array.isArray(annotation.conceptKcs)) ? annotation.conceptKcs : []) {
    for (const k of (group && Array.isArray(group.kcs)) ? group.kcs : []) {
      if (k && k.kcId === kcId && k.truthCard) hits.push({ group, k });
    }
  }
  return hits;
}

function fail(reasons, label) {
  console.error('REJECTED' + (label ? ' (' + label + ')' : '') + ': no DB write.');
  for (const r of reasons) console.error(' - ' + r);
  process.exit(1);
}

async function main() {
  let decisions;
  try { decisions = JSON.parse(fs.readFileSync(DECISIONS_FILE, 'utf8')); } catch (e) { fail(['decisions file unreadable: ' + String(e && e.message || e)]); return; }
  const top = [];
  if (isPlaceholder(decisions.reviewer)) top.push('reviewer is missing/placeholder (must be a real subject reviewer name/role)');
  if (invalidHumanLabel(decisions.reviewer)) top.push('reviewer looks like fixture/AI/placeholder');
  if (decisions.reviewerKind !== 'human-subject-reviewer') top.push('reviewerKind must be "human-subject-reviewer"');
  if (decisions.subjectReviewAttested !== true) top.push('subjectReviewAttested must be true (actual subject review required)');
  if (!isIso(decisions.reviewedAt)) top.push('reviewedAt must be an ISO date/datetime');
  const list = Array.isArray(decisions.decisions) ? decisions.decisions : [];
  if (list.length === 0) top.push('decisions[] is empty');
  if (top.length) { fail(top, 'file-level checks'); return; }

  const paths = new Map();
  const validated = [];
  const reasons = [];
  for (let i = 0; i < list.length; i += 1) {
    const d = list[i]; const label = 'decision[' + i + '] ' + str(d && d.ref);
    const ref = parseRef(d && d.ref);
    if (!ref) { reasons.push(label + ': bad ref (expected pathId::kcId@truthCardVersion)'); continue; }
    let pathEntry = paths.get(ref.pathId);
    if (!pathEntry) {
      const row = await prisma.learning_paths.findUnique({ where: { id: ref.pathId }, select: { id: true, aiPromptTemplate: true } });
      if (!row) { reasons.push(label + ': learning path not found'); continue; }
      let tpl; try { tpl = JSON.parse(row.aiPromptTemplate || '{}'); } catch { reasons.push(label + ': path aiPromptTemplate is not JSON'); continue; }
      pathEntry = { row, tpl, original: row.aiPromptTemplate };
      paths.set(ref.pathId, pathEntry);
    }
    const hits = topLevelKc(pathEntry.tpl.kcAnnotation, ref.kcId);
    if (hits.length === 0) { reasons.push(label + ': kcId not found in top-level conceptKcs'); continue; }
    if (hits.length > 1) { reasons.push(label + ': kcId appears ' + hits.length + ' times with different concepts; resolve mapping before review'); continue; }
    const hit = hits[0];
    const rawCard = hit.k.truthCard;
    if (String(rawCard.truthCardVersion || '') !== ref.version) { reasons.push(label + ': truthCardVersion drift (db=' + rawCard.truthCardVersion + ', ref=' + ref.version + ')'); continue; }
    const before = normalizeTruthCardWithDiagnostics(rawCard, { conceptId: hit.group.conceptId || rawCard.conceptId, kcId: ref.kcId });
    if (!before.card || before.errors.length > 0) { reasons.push(label + ': current card fails core structural validation: ' + before.errors.join('; ')); continue; }
    const normalizedHash = sha256(JSON.stringify(before.card));
    if (str(d.normalizedHash) !== normalizedHash) { reasons.push(label + ': normalizedHash mismatch (card changed since review packet; re-generate packet)'); continue; }
    const status = str(d.sourceStatus);
    if (status !== 'verified' && status !== 'draft' && status !== 'disputed') { reasons.push(label + ': sourceStatus must be verified|draft|disputed'); continue; }
    if (!isIso(d.reviewedAt)) { reasons.push(label + ': reviewedAt (ISO) required'); continue; }
    const reviewedBy = str(d.reviewedBy);
    if (invalidHumanLabel(reviewedBy)) { reasons.push(label + ': reviewedBy missing/fixture/AI/placeholder'); continue; }
    const next = JSON.parse(JSON.stringify(rawCard));
    next.sourceStatus = status;
    next.reviewedBy = reviewedBy;
    next.reviewedAt = d.reviewedAt;
    const refDecisions = Array.isArray(d.authorityRefs) ? d.authorityRefs : [];
    if (status === 'verified') {
      if (!Array.isArray(next.authorityRefs) || next.authorityRefs.length === 0) { reasons.push(label + ': cannot verify without authorityRefs (add real sources first)'); continue; }
      if (refDecisions.length === 0) { reasons.push(label + ': verified requires authorityRefs[] verification entries'); continue; }
      let verifiedCount = 0;
      for (const rd of refDecisions) {
        const refId = str(rd && rd.refId);
        const target = next.authorityRefs.find(x => x && x.refId === refId);
        if (!target) { reasons.push(label + ': authorityRefs decision refers to unknown refId ' + JSON.stringify(refId)); continue; }
        if (rd.quoteCheckedVerbatim !== true) { reasons.push(label + ': authorityRef ' + refId + ' quoteCheckedVerbatim must be true'); continue; }
        if (isPlaceholder(rd.note)) { reasons.push(label + ': authorityRef ' + refId + ' note (what was checked) required'); continue; }
        if (invalidHumanLabel(rd.verifiedBy) || !isIso(rd.verifiedAt)) { reasons.push(label + ': authorityRef ' + refId + ' requires human verifiedBy + ISO verifiedAt'); continue; }
        if (!str(target.quote) || !str(target.citation)) { reasons.push(label + ': authorityRef ' + refId + ' lacks quote/citation'); continue; }
        target.verifiedBy = str(rd.verifiedBy);
        target.verifiedAt = str(rd.verifiedAt);
        verifiedCount += 1;
      }
      if (verifiedCount === 0) { reasons.push(label + ': verified requires at least one verified authorityRef'); continue; }
    }
    const checked = validateTruthCard(next);
    if (!checked.ok) { reasons.push(label + ': updated card fails core validateTruthCard: ' + checked.errors.join('; ')); continue; }
    const after = normalizeTruthCardWithDiagnostics(next, { conceptId: hit.group.conceptId || rawCard.conceptId, kcId: ref.kcId });
    if (!after.card || after.downgraded || after.errors.length > 0 || after.card.sourceStatus !== status) { reasons.push(label + ': updated card would be downgraded/rejected by core gate: ' + after.warnings.concat(after.errors).join('; ')); continue; }
    hit.k.truthCard = after.card;
    validated.push({ label, pathId: ref.pathId, kcId: ref.kcId, version: ref.version, status, reviewedBy, reviewedAt: d.reviewedAt });
  }
  if (reasons.length > 0) { fail(reasons, 'decision validation'); return; }
  console.log('VALIDATED ' + validated.length + ' decision(s) against current cards:');
  for (const v of validated) console.log('  PASS ' + v.label + ' -> ' + v.status + ' reviewedBy=' + v.reviewedBy + ' reviewedAt=' + v.reviewedAt);
  if (!APPLY) { console.log('DRY-RUN: no DB write. Re-run with --apply after human sign-off.'); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(OUT_DIR, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, 'truthcard-review-apply-' + stamp + '.json');
  const backup = Array.from(paths.values()).map(p => ({ pathId: p.row.id, aiPromptTemplate: p.original }));
  fs.writeFileSync(backupFile, JSON.stringify({ savedAt: new Date().toISOString(), decisionsFile: DECISIONS_FILE, items: backup }, null, 2));
  for (const [pathId, entry] of paths) {
    await prisma.learning_paths.update({ where: { id: pathId }, data: { aiPromptTemplate: JSON.stringify(entry.tpl) } });
    console.log('WROTE path ' + pathId);
  }
  console.log('APPLIED ' + validated.length + ' decision(s) across ' + paths.size + ' path(s); backup=' + backupFile);
}
main().catch(e => { console.error('apply-truthcard-review crashed:', e); process.exit(1); }).finally(async () => { try { await prisma.$disconnect(); } catch {} });