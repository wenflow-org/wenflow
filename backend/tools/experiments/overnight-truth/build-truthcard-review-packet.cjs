/**
 * C1 truthCard review packet builder (read-only).
 * Source: learning_paths.aiPromptTemplate.kcAnnotation.conceptKcs (top-level, authoritative for teaching/judge),
 * NOT byStage copies. Structural validation via core normalizeTruthCardWithDiagnostics (no ad-hoc rules).
 * NEVER labels a card verified: all cards without genuine subject review are reported as PENDING.
 * Writes truthcard-review-packet.json, TRUTH-CARD-REVIEW-CHECKLIST.md, truthcard-review-decisions.template.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
process.env.TS_NODE_PROJECT = process.env.TS_NODE_PROJECT || 'E:/wenflow/backend/tsconfig.json';
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const { DatabaseSync } = require('node:sqlite');
const { normalizeTruthCardWithDiagnostics } = require('E:/wenflow/backend/src/core/truth-card.ts');

const ROOT = 'E:/wenflow';
const OUT_DIR = path.join(ROOT, 'backend/tools/experiments/overnight-truth');
const DB = path.join(ROOT, 'backend/prisma/dev.db');
const FIXTURE_REVIEWER_RE = /test fixture|not academic review/i;

function sha256(text) { return crypto.createHash('sha256').update(String(text)).digest('hex'); }

function structuralOf(card, conceptId, kcId) {
  const r = normalizeTruthCardWithDiagnostics(card, { conceptId, kcId });
  const normalized = r.card || null;
  return {
    ok: !!normalized && r.errors.length === 0,
    errors: r.errors,
    warnings: r.warnings,
    downgraded: r.downgraded === true,
    normalizedStatus: normalized ? normalized.sourceStatus : null,
    normalizedReviewedBy: normalized ? normalized.reviewedBy : null,
    // canonical hash of normalized card, for review sign-off binding
    normalizedHash: normalized ? sha256(JSON.stringify(normalized)) : null,
  };
}

function main() {
  const db = new DatabaseSync(DB, { readOnly: true });
  const rows = db.prepare('select id,userId,title,subject,aiPromptTemplate,status from learning_paths').all();
  const completedByPath = new Map(
    db.prepare("select learningPathId pid, count(*) n from teaching_sessions where mode='tutor' and status='completed' and learningPathId is not null group by learningPathId").all().map(r => [r.pid, r.n]));
  const cards = [];
  const issues = [];
  for (const r of rows) {
    let tpl = null; try { tpl = r.aiPromptTemplate ? JSON.parse(r.aiPromptTemplate) : null; } catch { tpl = null; }
    const ann = tpl && tpl.kcAnnotation; if (!ann) continue;
    const byKc = new Map();
    for (const group of Array.isArray(ann.conceptKcs) ? ann.conceptKcs : []) {
      for (const k of Array.isArray(group.kcs) ? group.kcs : []) {
        if (!k || !k.kcId || !k.truthCard) continue;
        const occ = { conceptId: group.conceptId || null, sourceStatus: k.truthCard.sourceStatus || null, reviewedBy: k.truthCard.reviewedBy || null, truthCardVersion: k.truthCard.truthCardVersion || null };
        if (!byKc.has(k.kcId)) byKc.set(k.kcId, { k, occ: [occ] });
        else byKc.get(k.kcId).occ.push(occ);
      }
    }
    for (const [kcId, entry] of byKc) {
      const k = entry.k; const card = k.truthCard; const conceptId = entry.occ[0].conceptId;
      const version = String(card.truthCardVersion || '');
      const structural = structuralOf(card, conceptId, kcId);
      const refs = Array.isArray(card.authorityRefs) ? card.authorityRefs : [];
      const verifiedRefs = refs.filter(x => x && typeof x.verifiedBy === 'string' && x.verifiedBy.trim() && typeof x.verifiedAt === 'string' && x.verifiedAt.trim());
      const distinctConcepts = new Set(entry.occ.map(o => o.conceptId));
      const fixtureMarker = FIXTURE_REVIEWER_RE.test(String(card.reviewedBy || ''));
      const sourceStatus = String(card.sourceStatus || 'unknown');
      let subjectState;
      if (sourceStatus === 'verified' && fixtureMarker) subjectState = 'FIXTURE_ONLY_NOT_SUBJECT_REVIEWED';
      else if (sourceStatus === 'verified' && structural.ok && !structural.downgraded) subjectState = 'HUMAN_REVIEW_FIELDS_PRESENT_NOT_INDEPENDENTLY_VERIFIED';
      else if (sourceStatus === 'verified') subjectState = 'VERIFIED_FIELDS_FAIL_GATE_PENDING';
      else if (sourceStatus === 'disputed') subjectState = 'DISPUTED_PENDING';
      else subjectState = 'PENDING_SUBJECT_REVIEW';
      const gaps = [];
      if (refs.length === 0) gaps.push('missing-authority-refs');
      if (verifiedRefs.length === 0) gaps.push('no-verified-authority-ref');
      if (!card.reviewedBy) gaps.push('missing-reviewedBy');
      if (!card.reviewedAt) gaps.push('missing-reviewedAt');
      if (distinctConcepts.size > 1) gaps.push('duplicate-kc-id-different-concept');
      if (structural.errors.length > 0) gaps.push('structural-errors');
      if (structural.downgraded) gaps.push('verified-gate-downgraded');
      if (fixtureMarker) gaps.push('fixture-reviewer-label-not-subject-review');
      let priority;
      if (subjectState === 'FIXTURE_ONLY_NOT_SUBJECT_REVIEWED' || subjectState === 'HUMAN_REVIEW_FIELDS_PRESENT_NOT_INDEPENDENTLY_VERIFIED') priority = 'P0';
      else if ((completedByPath.get(r.id) || 0) > 0) priority = 'P1';
      else priority = 'P2';
      const item = {
        ref: r.id + '::' + kcId + '@' + version,
        pathId: r.id, pathTitle: r.title, userId: r.userId, subject: r.subject || null,
        completedTutorSessions: completedByPath.get(r.id) || 0,
        kcId, conceptId, name: k.name || card.name || null, shortLabel: k.shortLabel || card.shortLabel || null,
        truthCardVersion: version, halfLifeTier: card.halfLifeTier || null,
        sourceStatus, reviewedBy: card.reviewedBy || null, reviewedAt: card.reviewedAt || null,
        claim: card.claim || null,
        occurrences: entry.occ,
        counts: {
          criteria: Array.isArray(card.criteria) ? card.criteria.length : 0,
          boundaryCases: Array.isArray(card.boundaryCases) ? card.boundaryCases.length : 0,
          boundaryKinds: Array.isArray(card.boundaryCases) ? card.boundaryCases.reduce((a, c) => { const kk = c && c.kind ? c.kind : 'unknown'; a[kk] = (a[kk] || 0) + 1; return a; }, {}) : {},
          misconceptions: Array.isArray(card.commonMisconceptions) ? card.commonMisconceptions.length : 0,
          caseBank: Array.isArray(card.caseBank) ? card.caseBank.length : 0,
          transferProbeSeeds: Array.isArray(card.transferProbeSeeds) ? card.transferProbeSeeds.length : 0,
          authorityRefs: refs.length, verifiedAuthorityRefs: verifiedRefs.length,
        },
        authorityRefs: refs.map(x => ({ refId: x.refId || null, sourceType: x.sourceType || null, citation: x.citation || null, locator: x.locator || null, quoteLength: typeof x.quote === 'string' ? x.quote.length : 0, hasQuote: !!(x.quote && String(x.quote).trim()), verifiedBy: x.verifiedBy || null, verifiedAt: x.verifiedAt || null, url: x.url || null })),
        structural,
        subjectReview: {
          state: subjectState,
          reviewedByIsTestFixtureLabel: fixtureMarker,
          note: subjectState === 'FIXTURE_ONLY_NOT_SUBJECT_REVIEWED'
            ? '现有 verified 仅是 P2 数据通路测试夹具（reviewedBy 自述非学科审阅）；不得当作真实学科 verified。'
            : subjectState === 'PENDING_SUBJECT_REVIEW'
              ? '尚无真实学科审阅；保持 draft，不作为 verified 证据依据。'
              : subjectState === 'DISPUTED_PENDING' ? '标为 disputed；不得用于探针/掌握。'
              : '存在审阅字段，但本轮未做独立核验；仍需人工确认审阅人资质与来源逐字核对。',
        },
        gaps,
        priority,
      };
      cards.push(item);
      if (structural.errors.length > 0) issues.push({ ref: item.ref, kind: 'structural-errors', errors: structural.errors });
      if (entry.occ.length > 1) issues.push({ ref: item.ref, kind: 'duplicate-occurrences', occurrences: entry.occ });
      // byStage stale copies: informational diff only (top-level conceptKcs is authoritative).
      const stageCopies = [];
      for (const stage of Object.values(ann.byStage || {})) {
        for (const g of (stage && stage.conceptKcs) || []) for (const kk of g.kcs || []) {
          if (kk && kk.kcId === kcId && kk.truthCard) stageCopies.push({ conceptId: g.conceptId || null, sourceStatus: kk.truthCard.sourceStatus || null });
        }
      }
      if (stageCopies.length > 0 && stageCopies.some(s => s.sourceStatus !== sourceStatus)) {
        issues.push({ ref: item.ref, kind: 'byStage-copy-differs', topLevel: sourceStatus, stageCopies, note: 'byStage 是旧副本；教学/证据以顶层 conceptKcs 为准（本轮不改 byStage）' });
        item.gaps.push('byStage-stale-copy-differs');
      }
    }
  }
  cards.sort((a, b) => (a.priority.localeCompare(b.priority)) || a.pathId.localeCompare(b.pathId) || a.kcId.localeCompare(b.kcId));
  // Review sample: 6 cards across 3 paths (2 fixture-verified + highest-conversation drafts).
  const sample = [];
  for (const c of cards.filter(c => c.priority === 'P0')) sample.push({ rank: sample.length + 1, ref: c.ref, pathId: c.pathId, kcId: c.kcId, name: c.name, why: '现有 verified 仅为测试夹具，需真实学科审阅（先补权威来源/审阅人）' });
  const p1 = cards.filter(c => c.priority === 'P1');
  const perPath = new Map();
  for (const c of p1) {
    if (sample.length >= 6) break;
    if ((perPath.get(c.pathId) || 0) >= 2) continue;
    if (sample.some(s => s.pathId === c.pathId && s.kcId === c.kcId)) continue;
    perPath.set(c.pathId, (perPath.get(c.pathId) || 0) + 1);
    sample.push({ rank: sample.length + 1, ref: c.ref, pathId: c.pathId, kcId: c.kcId, name: c.name, why: '有 ' + c.completedTutorSessions + ' 节完成课堂；draft 且无 authorityRefs，优先补来源并审阅' });
  }
  const summary = {
    paths: new Set(cards.map(c => c.pathId)).size,
    cards: cards.length,
    bySourceStatus: cards.reduce((a, c) => { a[c.sourceStatus] = (a[c.sourceStatus] || 0) + 1; return a; }, {}),
    bySubjectState: cards.reduce((a, c) => { a[c.subjectReview.state] = (a[c.subjectReview.state] || 0) + 1; return a; }, {}),
    byPriority: cards.reduce((a, c) => { a[c.priority] = (a[c.priority] || 0) + 1; return a; }, {}),
    structurallyValid: cards.filter(c => c.structural.ok).length,
    downgradedByGate: cards.filter(c => c.structural.downgraded).length,
    withAuthorityRefs: cards.filter(c => c.counts.authorityRefs > 0).length,
    withVerifiedAuthorityRefs: cards.filter(c => c.counts.verifiedAuthorityRefs > 0).length,
    genuineSubjectReviewed: 0,
    fixtureOnlyVerified: cards.filter(c => c.subjectReview.state === 'FIXTURE_ONLY_NOT_SUBJECT_REVIEWED').length,
    issueCount: issues.length,
  };
  const packet = {
    schema: 'overnight-truth/truthcard-review-packet/v1',
    generatedAt: new Date().toISOString(),
    source: 'learning_paths.aiPromptTemplate.kcAnnotation.conceptKcs (top-level authoritative; byStage stale copies reported only)',
    policy: {
      verifiedGate: 'core truth-card.ts validateTruthCard/normalizeTruthCard: sourceStatus=verified requires non-empty authorityRefs, non-empty reviewedBy, and at least one authorityRef with verifiedBy + verifiedAt; code can only downgrade, never promote.',
      honesty: '本轮没有任何真实学科审阅发生：0 张真实 verified；ACWR 的 2 张 verified 是 P2 测试夹具（reviewedBy 自述非学科审阅），仅用于数据通路验证。',
      applyRule: '只有 apply-truthcard-review.cjs 收到真实审阅人填写并签字的 decisions 文件（含 reviewerKind=human-subject-reviewer、subjectReviewAttested=true、真实 reviewedBy/reviewedAt、来源逐字核对）才会改库；模板/占位符/夹具标签一律拒绝。',
    },
    summary,
    reviewSample: sample,
    cards,
    issues,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'truthcard-review-packet.json'), JSON.stringify(packet, null, 2));
  const template = {
    schema: 'overnight-truth/truthcard-review-decisions/v1',
    instructions: '由真实学科审阅人填写（不得由 AI/代码代填）；填完后运行 node backend/tools/experiments/overnight-truth/apply-truthcard-review.cjs --decisions=<本文件> --apply。空模板/占位符/夹具标签会被拒绝。',
    reviewer: null,
    reviewerKind: null,
    subjectReviewAttested: false,
    reviewedAt: null,
    decisions: [
      {
        ref: '<pathId>::<kcId>@<truthCardVersion>',
        normalizedHash: '<packet.cards[].structural.normalizedHash>',
        sourceStatus: 'verified | draft | disputed',
        reviewedBy: '<真实审阅人姓名/身份>',
        reviewedAt: '<ISO datetime>',
        authorityRefs: [
          { refId: '<existing refId>', verifiedBy: '<真实核验人>', verifiedAt: '<ISO datetime>', quoteCheckedVerbatim: true, note: '<核对了哪段原文/版本/页码>' }
        ],
        notes: '<审阅意见>',
      },
    ],
  };
  fs.writeFileSync(path.join(OUT_DIR, 'truthcard-review-decisions.template.json'), JSON.stringify(template, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  console.log('sample:', JSON.stringify(sample.map(s => ({ rank: s.rank, ref: s.ref, why: s.why }))));
  console.log('issues:', JSON.stringify(issues.map(i => ({ ref: i.ref, kind: i.kind })), null, 1));
}
main();