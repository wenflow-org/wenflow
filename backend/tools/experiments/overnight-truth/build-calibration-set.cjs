/**
 * C2 dual-judge calibration set builder (read-only).
 * Source: dev DB, ACWR demo path (the only path with verified truthCards).
 * Units = (session, learner message, KC). 6 sessions / 9 user messages x 2 KCs = 18 units.
 * Silver labels = existing transfer:evidence ledger rows (produced by judge A; quote-validated).
 * NOT human gold. Every metric derived from this file must be labelled 'silver'.
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = 'E:/wenflow';
const DB = path.join(ROOT, 'backend/prisma/dev.db');
const OUT_DIR = path.join(ROOT, 'backend/tools/experiments/overnight-truth');
const PATH_ID = 'lp_acwr_acute_demo_20261219';

function main() {
  const db = new DatabaseSync(DB, { readOnly: true });
  const pathRow = db.prepare('select id,userId,title,subject,aiPromptTemplate from learning_paths where id=?').get(PATH_ID);
  if (!pathRow) throw new Error('path not found: ' + PATH_ID);
  const tpl = JSON.parse(pathRow.aiPromptTemplate || '{}');
  const ann = tpl.kcAnnotation || {};
  const kcs = [];
  const seen = new Set();
  for (const group of ann.conceptKcs || []) {
    for (const k of group.kcs || []) {
      if (!k || !k.kcId || !k.truthCard) continue;
      if (seen.has(k.kcId)) continue;
      seen.add(k.kcId);
      kcs.push({ kcId: k.kcId, conceptId: group.conceptId || k.truthCard.conceptId || null, name: k.name || k.truthCard.name || k.kcId, shortLabel: k.shortLabel || k.truthCard.shortLabel || null, truthCard: k.truthCard });
    }
  }
  const sessions = db.prepare("select id,userId,taskId,status,mode,startTime,endTime,createdAt from teaching_sessions where learningPathId=? and mode='tutor' order by createdAt asc").all(PATH_ID);
  const units = [];
  const sessionSummaries = [];
  for (const s of sessions) {
    const rawMsgs = db.prepare('select id,payload,createdAt from teaching_session_messages where sessionId=? order by id asc').all(s.id);
    const messages = rawMsgs.map((r) => {
      let p = {}; try { p = JSON.parse(r.payload || '{}'); } catch {}
      return { id: r.id, role: String(p.role || ''), content: String(p.content || ''), timestamp: String(p.timestamp || r.createdAt || '') };
    });
    sessionSummaries.push({ sessionId: s.id, status: s.status, taskId: s.taskId, createdAt: s.createdAt, messageCount: messages.length, userMessageIds: messages.filter(m => m.role === 'user').map(m => m.id) });
    for (const m of messages) {
      if (m.role !== 'user' || !m.content.trim()) continue;
      for (const kc of kcs) {
        units.push({
          unitId: s.id + ':' + m.id + ':' + kc.kcId,
          sessionId: s.id, taskId: s.taskId, messageId: m.id, messageContent: m.content, messageTimestamp: m.timestamp,
          kcId: kc.kcId, conceptId: kc.conceptId, kcName: kc.name, shortLabel: kc.shortLabel,
          truthCard: kc.truthCard,
          messages,
        });
      }
    }
  }
  // Silver labels: existing ledger rows (A-produced, quote-validated). Projection is by session+message+kc.
  const evRows = db.prepare("select id,eventId,sessionId,taskId,occurredAt,createdAt,payload from learner_evidence where evidenceType='transfer:evidence' and pathId=? order by occurredAt asc").all(PATH_ID);
  const silver = evRows.map((r) => {
    let p = {}; try { p = JSON.parse(r.payload || '{}'); } catch {}
    return {
      evidenceId: r.id, sessionId: r.sessionId, taskId: r.taskId,
      messageId: p.quote ? p.quote.messageId : null, kcId: p.kcId || null, criterionId: p.criterionId || null,
      kcName: p.kcName || null, level: p.level || null, independence: p.independence || null, independent: p.independent === true,
      correct: p.correct === true, wrongConcept: p.wrongConcept || null, confidence: typeof p.confidence === 'number' ? p.confidence : null,
      status: p.status || null, truthCardSourceStatus: p.truthCardSourceStatus || null,
      quoteText: p.quote ? p.quote.text : null, criterionText: p.criterionText || null,
      hasJudgeShadow: !!p.judgeShadow, ledgerCreatedAt: r.createdAt, occurredAt: r.occurredAt,
    };
  });
  const silverKeys = new Set(silver.map((s) => s.messageId + ':' + s.kcId + ':' + s.criterionId));
  for (const u of units) {
    u.silverRows = silver.filter((s) => s.messageId === u.messageId && s.kcId === u.kcId);
    u.silverCandidateKeys = u.silverRows.filter(s => s.criterionId).map(s => s.messageId + ':' + s.kcId + ':' + s.criterionId);
  }
  const set = {
    schema: 'overnight-truth/calibration-set/v1',
    generatedAt: new Date().toISOString(),
    labelStatus: 'silver-no-human-gold',
    sourcePath: { pathId: PATH_ID, userId: pathRow.userId, title: pathRow.title, subject: pathRow.subject || null, topic: tpl.topic || null },
    kcs: kcs.map(k => ({ kcId: k.kcId, conceptId: k.conceptId, name: k.name, shortLabel: k.shortLabel, sourceStatus: k.truthCard.sourceStatus, reviewedBy: k.truthCard.reviewedBy || null, truthCardVersion: k.truthCard.truthCardVersion, criteria: (k.truthCard.criteria || []).map(c => ({ id: c.id, text: c.text })) })),
    sessions: sessionSummaries,
    units,
    silver,
    summary: { sessions: sessions.length, userMessages: new Set(units.map(u => u.messageId)).size, kcs: kcs.length, units: units.length, ledgerRows: silver.length, unitsWithSilver: units.filter(u => u.silverRows.length > 0).length, distinctSilverKeys: silverKeys.size },
  };
  fs.writeFileSync(path.join(OUT_DIR, 'calibration-set.json'), JSON.stringify(set, null, 2));
  console.log(JSON.stringify(set.summary, null, 2));
  console.log('unit ids:', units.map(u => u.unitId).join('\n  '));
}
main();