/** 共享工具：快照读取、边界（evaluation units）派生、feed 复算、哈希/随机顺序、quote 归一。只读；不写 DB。 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = 'E:/wenflow';
const IMPL_DIR = path.join(ROOT, 'audit-reports/learning-real-and-visual-20261217/implementation-20261217');
const EVAL_DIR = path.join(IMPL_DIR, 'overnight-semantic-eval');
const SNAP_PATH = path.join(EVAL_DIR, 'snapshot.json');
const DEMO_FIXTURE_PATH = 'lp_acwr_acute_demo_20261219';
const { buildEmergentCandidateFeed, selectEmergentCandidatesForFeedFromRows } = require('E:/wenflow/backend/src/utils/emergent-kc-candidate-feed.ts');

function loadSnapshot() { return JSON.parse(fs.readFileSync(SNAP_PATH, 'utf8')); }
function sha256(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
function parseJsonSafe(value) { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; } }
function toNum(value) { const n = Number(value); return Number.isFinite(n) ? n : null; }

function wrapupKnowledgeItems(session) {
  const w = parseJsonSafe(session && session.wrapup);
  const items = w && w.summary && Array.isArray(w.summary.knowledgeItems) ? w.summary.knowledgeItems : [];
  return items.filter((it) => it && typeof it === 'object');
}
function deriveStillLearningFromSessions(sessions, cap = 5) {
  const completed = (sessions || []).filter((s) => s && s.status === 'completed' && s.mode === 'tutor');
  const latest = completed.slice().sort((a, b) => (toNum(b.endTime) || 0) - (toNum(a.endTime) || 0))[0];
  if (!latest) return [];
  const names = wrapupKnowledgeItems(latest)
    .filter((it) => it.name && it.status && String(it.status) !== 'mastered')
    .map((it) => String(it.name).trim()).filter(Boolean);
  return Array.from(new Set(names)).slice(0, cap);
}
function deriveParkingLotTopics(sessions, cap = 5) {
  const out = []; const seen = new Set();
  for (const s of sessions || []) {
    const art = s.sessionArtifacts || {}; const report = art.lessonReport || {};
    for (const item of Array.isArray(report.parkingLot) ? report.parkingLot : []) {
      const topic = typeof item?.topic === 'string' ? item.topic.trim() : '';
      if (!topic || topic.startsWith('先修缺口') || topic.startsWith('先修：') || seen.has(topic)) continue;
      seen.add(topic); out.push(topic);
    }
  }
  return out.slice(0, cap);
}
function readRecapUnresolvedPoints(wrapup) {
  const w = parseJsonSafe(wrapup);
  const items = w && w.summary && Array.isArray(w.summary.knowledgeItems) ? w.summary.knowledgeItems : [];
  return items
    .filter((it) => it && typeof it === 'object' && typeof it.name === 'string' && it.name.trim().length > 0 && it.status !== 'mastered')
    .map((it) => String(it.name).trim()).slice(0, 3);
}
function readRecapSummary(wrapup) {
  const w = parseJsonSafe(wrapup);
  const raw = w && w.summary && typeof w.summary === 'object' ? w.summary : null;
  return raw && typeof raw.topicSummary === 'string' ? raw.topicSummary.trim() : null;
}

function snapshotAnchorNodesForUser(snapshot, userId, maxNodes = 120) {
  // 与 loadEmergentFeedGateAnchorNodes 同口径的字段投影；快照内按 id 排序取前 120（生产为 DB 无序 take 120）。
  const rows = snapshot.concepts.filter((c) => c.userId === userId).slice(0, maxNodes);
  const seen = new Set(); const out = [];
  for (const row of rows) {
    const id = String(row.id || '').trim(); const label = String(row.canonicalLabel || '').trim();
    if (!id || !label || seen.has(id)) continue; seen.add(id); out.push({ id, label });
  }
  return out;
}

function deriveStageUnits(snapshot) {
  const units = [];
  const paths = snapshot.paths.filter((p) => p.id !== DEMO_FIXTURE_PATH);
  for (const p of paths) {
    const milestones = snapshot.milestones.filter((m) => m.learningPathId === p.id).sort((a, b) => a.stageNumber - b.stageNumber);
    const maxStage = milestones.reduce((mx, m) => Math.max(mx, m.stageNumber), 0);
    for (let k = 1; k < maxStage; k += 1) {
      const prevMilestone = milestones.find((m) => m.stageNumber === k);
      const targetMilestoneRow = milestones.find((m) => m.stageNumber === k + 1);
      if (!prevMilestone || !targetMilestoneRow) continue;
      // 复刻 progressive-design：上一阶段 completed tutor sessions 按 endTime desc take 40，每 task 取最新
      const prevSessionsRaw = snapshot.sessions.filter((s) => s.learningPathId === p.id && s.milestoneId === prevMilestone.id && s.status === 'completed' && s.mode === 'tutor').sort((a, b) => (toNum(b.endTime) || 0) - (toNum(a.endTime) || 0)).slice(0, 40);
      const latestByTask = new Map();
      for (const s of prevSessionsRaw) { const key = s.taskId || s.id; if (!latestByTask.has(key)) latestByTask.set(key, s); }
      const stageSessions = Array.from(latestByTask.values());
      if (!stageSessions.length) continue;
      const sessionIds = new Set(stageSessions.map((s) => s.id));
      const candidateRows = snapshot.candidateRows
        .filter((r) => r.pathId === p.id && sessionIds.has(r.sessionId))
        .sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)))
        .slice(0, 20);
      if (!candidateRows.length) continue;
      const pool = buildEmergentCandidateFeed(candidateRows, 100);
      const sel = selectEmergentCandidatesForFeedFromRows(candidateRows, { allowedRelevance: ['next_stage'], limit: 5 });
      const savedDesign = p.stageDesigns && p.stageDesigns['stage-' + (k + 1)];
      const savedPrev = savedDesign && savedDesign.inputPayload ? savedDesign.inputPayload.previousStageOutcome : null;
      const derivedStill = deriveStillLearningFromSessions(stageSessions);
      const stillLearning = savedPrev && Array.isArray(savedPrev.stillLearning) ? savedPrev.stillLearning : derivedStill;
      const targetMilestone = savedDesign && savedDesign.inputPayload && savedDesign.inputPayload.milestone
        ? savedDesign.inputPayload.milestone
        : { stageNumber: targetMilestoneRow.stageNumber, title: targetMilestoneRow.title, goal: targetMilestoneRow.goal, description: targetMilestoneRow.description };
      const priorSignals = savedPrev ? {
        stillLearning: Array.isArray(savedPrev.stillLearning) ? savedPrev.stillLearning : [],
        parkingLotTopics: Array.isArray(savedPrev.parkingLotTopics) ? savedPrev.parkingLotTopics : [],
        weakKcs: Array.isArray(savedPrev.weakKcs) ? savedPrev.weakKcs : [],
        contractGaps: Array.isArray(savedPrev.contractGaps) ? savedPrev.contractGaps : [],
        exitTicketGaps: Array.isArray(savedPrev.exitTicketGaps) ? savedPrev.exitTicketGaps : [],
        fragileConcepts: Array.isArray(savedPrev.fragileConcepts) ? savedPrev.fragileConcepts : [],
        strugglingConcepts: Array.isArray(savedPrev.strugglingConcepts) ? savedPrev.strugglingConcepts : [],
        prerequisiteGaps: Array.isArray(savedPrev.prerequisiteGaps) ? savedPrev.prerequisiteGaps : [],
        source: 'saved-stage-design-inputPayload.previousStageOutcome'
      } : {
        stillLearning: derivedStill,
        parkingLotTopics: deriveParkingLotTopics(snapshot.sessions.filter((s) => s.learningPathId === p.id && s.milestoneId === prevMilestone.id && s.mode === 'tutor')),
        weakKcs: [], contractGaps: [], exitTicketGaps: [], fragileConcepts: [], strugglingConcepts: [], prerequisiteGaps: [],
        source: 'derived-from-snapshot-wrapup+lessonReport'
      };
      units.push({
        unitId: 'stage|' + p.id + '|' + k + '->' + (k + 1),
        unitType: 'stage', pathId: p.id, userId: p.userId, pathTitle: p.title,
        fromStage: k, toStage: k + 1,
        previousMilestone: { stageNumber: prevMilestone.stageNumber, title: prevMilestone.title, goal: prevMilestone.goal },
        targetMilestone: { stageNumber: targetMilestone.stageNumber, title: targetMilestone.title, goal: targetMilestone.goal, description: targetMilestone.description || '' },
        target: { kind: 'stage', pathId: p.id, stageNumber: k + 1, title: '下一阶段设计', stillLearning },
        priorSignals,
        maxKeep: 5, allowedRelevance: ['next_stage'],
        sessionIds: stageSessions.map((s) => s.id),
        candidateRowCount: candidateRows.length,
        pool, fieldFeed: sel.candidates, dropped: sel.dropped.map((d) => ({ label: d.label, reason: d.reason })),
        anchorNodes: snapshotAnchorNodesForUser(snapshot, p.userId),
      });
    }
  }
  return units;
}

function deriveLessonUnits(snapshot) {
  const units = [];
  const paths = snapshot.paths.filter((p) => p.id !== DEMO_FIXTURE_PATH);
  for (const p of paths) {
    const milestones = snapshot.milestones.filter((m) => m.learningPathId === p.id).sort((a, b) => a.stageNumber - b.stageNumber);
    const subtasks = snapshot.subtasks.filter((t) => t.learningPathId === p.id).sort((a, b) => (a.stageNumber - b.stageNumber) || (a.ord - b.ord));
    const completedSessions = snapshot.sessions.filter((s) => s.learningPathId === p.id && s.status === 'completed' && s.mode === 'tutor');
    const completedTaskIds = new Set(completedSessions.map((s) => s.taskId));
    if (!completedSessions.length) continue;
    const targetTask = subtasks.find((t) => !completedTaskIds.has(t.id));
    if (!targetTask) continue;
    const targetMilestone = milestones.find((m) => m.id === targetTask.milestoneId);
    if (!targetMilestone) continue;
    const tasksInMilestone = subtasks.filter((t) => t.milestoneId === targetMilestone.id);
    const idx = tasksInMilestone.findIndex((t) => t.id === targetTask.id);
    const prevTask = idx > 0 ? tasksInMilestone[idx - 1] : null;
    let src = null; let recapRelation = null;
    if (prevTask) {
      const list = completedSessions.filter((s) => s.taskId === prevTask.id).sort((a, b) => (toNum(b.endTime) || 0) - (toNum(a.endTime) || 0));
      if (list[0]) { src = list[0]; recapRelation = 'same-milestone-prev-task'; }
    }
    if (!src) {
      const earlierStages = milestones.filter((m) => m.stageNumber < targetMilestone.stageNumber).map((m) => m.id);
      const list = completedSessions.filter((s) => earlierStages.includes(s.milestoneId)).sort((a, b) => (toNum(b.endTime) || 0) - (toNum(a.endTime) || 0));
      if (list[0]) { src = list[0]; recapRelation = 'prev-milestone'; }
    }
    if (!src) {
      const list = completedSessions.slice().sort((a, b) => (toNum(b.endTime) || 0) - (toNum(a.endTime) || 0));
      if (list[0]) { src = list[0]; recapRelation = 'last-any'; }
    }
    if (!src) continue;
    const unresolvedPoints = readRecapUnresolvedPoints(src.wrapup);
    const candidateRows = snapshot.candidateRows
      .filter((r) => r.pathId === p.id)
      .sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)))
      .slice(0, 30);
    if (!candidateRows.length) continue;
    const pool = buildEmergentCandidateFeed(candidateRows, 100);
    const sel = selectEmergentCandidatesForFeedFromRows(candidateRows, { allowedRelevance: ['next_stage', 'next_lesson'], limit: 3 });
    units.push({
      unitId: 'lesson|' + p.id + '|' + targetTask.id,
      unitType: 'lesson', pathId: p.id, userId: p.userId, pathTitle: p.title,
      targetTask: { id: targetTask.id, title: targetTask.title, order: targetTask.ord, stageNumber: targetTask.stageNumber },
      recapSource: { sessionId: src.id, taskId: src.taskId, endTime: src.endTime, relation: recapRelation, topicSummary: readRecapSummary(src.wrapup) },
      targetMilestone: { stageNumber: targetMilestone.stageNumber, title: targetMilestone.title, goal: targetMilestone.goal, description: targetMilestone.description || '' },
      target: { kind: 'lesson', pathId: p.id, stageNumber: targetMilestone.stageNumber, title: targetMilestone.title, goal: targetMilestone.goal, coreKcs: unresolvedPoints, stillLearning: unresolvedPoints, taskId: targetTask.id },
      priorSignals: { stillLearning: unresolvedPoints, parkingLotTopics: [], source: 'recap.unresolvedPoints' },
      unresolvedPoints,
      maxKeep: 3, allowedRelevance: ['next_stage', 'next_lesson'],
      candidateRowCount: candidateRows.length,
      pool, fieldFeed: sel.candidates, dropped: sel.dropped.map((d) => ({ label: d.label, reason: d.reason })),
      anchorNodes: snapshotAnchorNodesForUser(snapshot, p.userId),
    });
  }
  return units;
}

function deriveUnits(snapshot) {
  return [...deriveStageUnits(snapshot), ...deriveLessonUnits(snapshot)];
}

function stableSortById(ids) { return ids.slice().sort(); }
function rngFromSeed(seed) { let a = parseInt(sha256(String(seed)).slice(0, 8), 16) >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffleWithSeed(arr, seed) { const rnd = rngFromSeed(seed); const a = arr.slice(); for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

module.exports = { ROOT, IMPL_DIR, EVAL_DIR, SNAP_PATH, DEMO_FIXTURE_PATH, loadSnapshot, sha256, parseJsonSafe, toNum, wrapupKnowledgeItems, deriveStillLearningFromSessions, deriveParkingLotTopics, readRecapUnresolvedPoints, readRecapSummary, snapshotAnchorNodesForUser, deriveStageUnits, deriveLessonUnits, deriveUnits, stableSortById, rngFromSeed, shuffleWithSeed };
