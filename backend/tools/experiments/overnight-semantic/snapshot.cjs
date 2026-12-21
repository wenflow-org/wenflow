/**
 * 只读快照：在 lead 补跑 9 个缺 run 账本 session 之前，把评估要用到的所有 DB 事实一次性落盘。
 * 用法: node backend/tools/experiments/overnight-semantic/snapshot.cjs [outPath]
 * 只读打开 dev.db；不写 DB；输出 JSON。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const ROOT = 'E:/wenflow';
const db = new DatabaseSync(path.join(ROOT, 'backend/prisma/dev.db'), { readOnly: true });
const q = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);
const outPath = process.argv[2] || path.join(ROOT, 'audit-reports/learning-real-and-visual-20261217/implementation-20261217/overnight-semantic-eval/snapshot.json');
const now = new Date().toISOString();
const candidatePaths = q("select distinct pathId, userId from learner_evidence where evidenceType='kc:emergent-candidate' order by pathId").map(r => r.pathId);
const candidateRows = q("select id,eventId,evidenceKey,userId,pathId,milestoneId,taskId,sessionId,evidenceType,payload,confidence,occurredAt,createdAt,actorType,sourceType,scorerType,measurementType from learner_evidence where evidenceType='kc:emergent-candidate' order by occurredAt desc");
const runRows = q("select id,eventId,userId,pathId,milestoneId,taskId,sessionId,evidenceType,payload,occurredAt from learner_evidence where evidenceType='kc:emergent-candidate-run' order by occurredAt asc");
const gateRunRows = q("select id,eventId,userId,pathId,taskId,payload,occurredAt from learner_evidence where evidenceType='kc:emergent-feed-gate-run' order by occurredAt asc");
const paths = [];
for (const p of q('select id,userId,title,status,subject,aiPromptTemplate from learning_paths where id in (' + candidatePaths.map(() => '?').join(',') + ')', ...candidatePaths)) {
  let tpl = null; try { tpl = JSON.parse(p.aiPromptTemplate || 'null'); } catch {}
  const stageDesigns = {};
  if (tpl && tpl.stageDesigns && typeof tpl.stageDesigns === 'object') {
    for (const [k, sd] of Object.entries(tpl.stageDesigns)) {
      stageDesigns[k] = { inputPayload: sd.inputPayload ?? null, normalizedOutput: sd.normalizedOutput ?? null, rawModelOutputLen: (sd.rawModelOutput || '').length };
    }
  }
  paths.push({ id: p.id, userId: p.userId, title: p.title, status: p.status, subject: p.subject, stageDesigns, tplKeys: tpl ? Object.keys(tpl) : [] });
}
const milestones = q('select id,learningPathId,stageNumber,title,description,goal,estimatedHours,status,"order" ord,coreConceptId,coreConceptName,conceptId from milestones where learningPathId in (' + candidatePaths.map(() => '?').join(',') + ') order by learningPathId, stageNumber, "order"', ...candidatePaths);
const subtasks = q('select s.id,s.milestoneId,s.userId,s.title,s.description,s.taskType,s.estimatedMinutes,s.acceptanceCriteria,s."order" ord,s.status,s.linkedConceptId,s.linkedConceptName,s.conceptId,s.learningObjectives,m.learningPathId,m.stageNumber from subtasks s join milestones m on m.id=s.milestoneId where m.learningPathId in (' + candidatePaths.map(() => '?').join(',') + ') order by m.learningPathId, m.stageNumber, s."order"', ...candidatePaths);
const users = Array.from(new Set(candidateRows.map(r => r.userId).concat(paths.map(p => p.userId))));
const concepts = q('select id,userId,canonicalLabel from concepts where userId in (' + users.map(() => '?').join(',') + ') order by userId, id', ...users);
const sessions = q('select id,userId,taskId,learningPathId,milestoneId,subject,topic,mode,status,startTime,endTime,knowledgeState,wrapup,teachingState from teaching_sessions where learningPathId in (' + candidatePaths.map(() => '?').join(',') + ') order by endTime asc', ...candidatePaths).map(s => {
  let art = {}; let ts = null; try { ts = JSON.parse(s.teachingState || 'null'); art = (ts && ts.sessionArtifacts) || {}; } catch {}
  return { id: s.id, userId: s.userId, taskId: s.taskId, learningPathId: s.learningPathId, milestoneId: s.milestoneId, subject: s.subject, topic: s.topic, mode: s.mode, status: s.status, startTime: s.startTime, endTime: s.endTime, knowledgeState: s.knowledgeState, wrapup: s.wrapup, sessionArtifacts: { lessonContract: art.lessonContract ?? null, lessonReport: art.lessonReport ?? null, taskContext: art.taskContext ?? null } };
});
const candidateSessionIds = Array.from(new Set(candidateRows.map(r => r.sessionId).filter(Boolean)));
const messages = q('select id,sessionId,payload,createdAt from teaching_session_messages where sessionId in (' + candidateSessionIds.map(() => '?').join(',') + ') order by sessionId, id', ...candidateSessionIds).map(m => { let p = {}; try { p = JSON.parse(m.payload || '{}'); } catch {} return { id: m.id, sessionId: m.sessionId, role: p.role || null, content: p.content || '', createdAt: m.createdAt }; });
const telemetryBaseline = { at: now, promptCallMaxCreatedAt: one('select max(createdAt) m from prompt_call_logs')?.m || null, promptCallCount: one('select count(*) n from prompt_call_logs')?.n || 0, byAgent: q('select agentId, count(*) n from prompt_call_logs group by agentId') };
const git = { head: execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim(), statusCount: execSync('git status --porcelain=v1', { cwd: ROOT }).toString().split(/\r?\n/).filter(Boolean).length };
const codeHashes = {};
for (const rel of ['backend/src/utils/emergent-kc-feed-gate.ts','backend/src/utils/emergent-kc-feed-gate-feed.ts','backend/src/utils/emergent-kc-candidate-feed.ts','backend/src/services/ai-teaching/emergent-kc-semantic.ts','backend/src/services/ai-teaching/emergent-kc-candidates.ts','backend/src/services/learning/generation/progressive-design.ts','backend/src/services/ai-teaching/TeachingContextBuilder.ts','backend/src/services/learner/emergent-candidate-graph.service.ts','prompts/core/emergent-kc-feed-gate.yaml','prompts/core/emergent-kc-extract.yaml']) {
  try { const buf = fs.readFileSync(path.join(ROOT, rel)); codeHashes[rel] = { sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length, mtime: fs.statSync(path.join(ROOT, rel)).mtime.toISOString() }; } catch (e) { codeHashes[rel] = { error: String(e.message || e) }; }
}
const snapshot = { schema: 'overnight-semantic-eval-snapshot/v1', capturedAt: now, git, codeHashes, candidatePaths, counts: { paths: paths.length, candidateRows: candidateRows.length, candidateSessions: candidateSessionIds.length, runRows: runRows.length, gateRunRows: gateRunRows.length, milestones: milestones.length, subtasks: subtasks.length, concepts: concepts.length, sessions: sessions.length, messages: messages.length }, telemetryBaseline, candidateRows, runRows, gateRunRows, paths, milestones, subtasks, concepts, sessions, messages };
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 1));
console.log('snapshot ->', outPath, 'bytes', fs.statSync(outPath).size, JSON.stringify(snapshot.counts));
process.exit(0);
