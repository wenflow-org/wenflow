/**
 * A9 语义抽检（silver，无人工金标）：按 path 分组，让独立 judge 对每条候选判断 quoteSupport 与 triagePlausible。
 * 用法: cd backend && node tools/experiments/overnight-semantic/run-quote-judge.cjs [--judges=grok-4.7,agnes-3.0-flash,deepseek-v4-pro] [--concurrency=3] [--out=quote-judge.json]
 * 支持断点续跑（pathId|judge 已有成功记录则跳过）。
 */
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const fs = require('node:fs'); const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const lib = require('./lib.cjs');
const jc = require('./judge-common.cjs');
const { callPrompt } = require('E:/wenflow/backend/src/composers/prompt-composer.ts');
const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=').slice(1).join('=') : d; };
const JUDGES = arg('judges', jc.QUOTE_JUDGES.join(',')).split(',').filter(Boolean);
const CONCURRENCY = Math.max(1, Number(arg('concurrency', '3')));
const OUT = path.join(lib.EVAL_DIR, arg('out', 'quote-judge.json'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JUDGE_SKILL_ID = 'overnight-semantic-quote-judge';

(async () => {
  const snapshot = lib.loadSnapshot();
  const sessions = new Map(snapshot.sessions.map((s) => [s.id, s]));
  const tasks = new Map(snapshot.subtasks.map((t) => [t.id, t]));
  const milestones = new Map(snapshot.milestones.map((m) => [m.id, m]));
  const paths = new Map(snapshot.paths.map((p) => [p.id, p]));
  const tasksByPath = new Map(); for (const t of snapshot.subtasks) { if (!tasksByPath.has(t.learningPathId)) tasksByPath.set(t.learningPathId, []); tasksByPath.get(t.learningPathId).push(t); }
  const cands = [];
  for (const row of snapshot.candidateRows) {
    let c = null; try { c = JSON.parse(row.payload); } catch {} if (!c) continue;
    const session = sessions.get(row.sessionId) || {}; const art = session.sessionArtifacts || {}; const contract = art.lessonContract || {};
    const task = tasks.get(row.taskId) || {}; const milestone = milestones.get(session.milestoneId) || {};
    const items = lib.wrapupKnowledgeItems(session);
    const stillLearning = items.filter((it) => it.name && it.status && String(it.status) !== 'mastered').map((it) => String(it.name).trim());
    const coreKcs = Array.isArray(contract.coreKcs) ? contract.coreKcs.map((k) => k && k.name).filter(Boolean) : [];
    const taskKcs = Array.isArray(art.taskContext && art.taskContext.taskKcs) ? art.taskContext.taskKcs.map((k) => k && k.name).filter(Boolean) : [];
    cands.push({
      pathId: row.pathId, candidateId: c.candidateId, label: c.label, claim: c.claim, quote: c.provenance && c.provenance.quote, quoteRole: c.provenance && c.provenance.quoteSource,
      anchorKc: c.anchorKc ?? null, captureTriage: { relation: c.relation, novelty: c.novelty, relevance: c.relevance, confidence: c.confidence },
      context: { stageTitle: milestone.title || null, stageGoal: milestone.goal || null, taskTitle: task.title || null, coreKcs, stillLearning: stillLearning.slice(0, 6), knowledgeItems: items.slice(0, 8).map((it) => ({ name: it.name, status: it.status })) },
    });
  }
  const pathIds = Array.from(new Set(cands.map((c) => c.pathId)));
  const groups = pathIds.map((pid) => ({
    pathId: pid, pathTitle: (paths.get(pid) || {}).title || pid, isDemoFixture: pid === lib.DEMO_FIXTURE_PATH,
    items: cands.filter((c) => c.pathId === pid).map((c) => ({ candidateId: c.candidateId, label: c.label, claim: c.claim, quote: c.quote, quoteRole: c.quoteRole, anchorKc: c.anchorKc, captureTriage: c.captureTriage, context: c.context })),
  }));
  const manifest = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const m = manifest && manifest.schema === 'overnight-semantic-quote-judge-calls/v1' ? manifest : { schema: 'overnight-semantic-quote-judge-calls/v1', startedAt: new Date().toISOString(), groups: groups.map((g) => ({ pathId: g.pathId, pathTitle: g.pathTitle, isDemoFixture: g.isDemoFixture, candidateIds: g.items.map((i) => i.candidateId) })), calls: [] };
  fs.writeFileSync(OUT, JSON.stringify(m, null, 1));
  const doneKeys = new Set(m.calls.filter((c) => c.success && c.parsed).map((c) => c.pathId + '|' + c.judge));
  const db = new DatabaseSync(path.join(lib.ROOT, 'backend/prisma/dev.db'), { readOnly: true });
  async function lookupLog(promptCallId) { if (!promptCallId) return null; for (let i = 0; i < 8; i += 1) { try { const row = db.prepare('select id,agentId,model,success,durationMs,tokenUsage,promptAttemptCount,llmRequestCount,pathId,userId,failureStage,errorCode,errorMessage,createdAt from prompt_call_logs where id=?').get(promptCallId); if (row) { let tu = row.tokenUsage; try { tu = JSON.parse(tu || 'null'); } catch {} return { ...row, tokenUsage: tu }; } } catch {} await sleep(250); } return null; }
  const jobs = []; for (const judge of JUDGES) for (const g of groups) if (!doneKeys.has(g.pathId + '|' + judge)) jobs.push({ judge, g });
  console.log('groups', groups.length, 'candidates', cands.length, 'judges', JUDGES.join(','), 'pending', jobs.length);
  let cursor = 0; let done = 0;
  async function runOne(job) {
    const { judge, g } = job; const ids = g.items.map((i) => i.candidateId);
    const payload = { pathTitle: g.pathTitle, pathId: g.pathId, instruction: '请逐条判断下面每一条候选的 quoteSupport 与 triagePlausible，输出 items 覆盖全部 candidateId 的 JSON。', items: g.items };
    let lastErr = null; let lastParsed = null; let lastRaw = ''; let lastDebug = null; let attempts = 0; let promptCallId = null; let elapsedMs = 0; let startedAt = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      attempts = attempt; startedAt = new Date().toISOString(); const t0 = Date.now();
      try {
        const result = await callPrompt({
          agentId: 'skill:' + JUDGE_SKILL_ID,
          defaultSystemPrompt: jc.QUOTE_SYSTEM,
          requireActivePrompt: false,
          caller: { skillId: JUDGE_SKILL_ID },
          buildUserPayload: (p) => p,
          validateParsedOutput: (parsed) => jc.validateQuoteOutput(parsed, ids),
          normalizeOutput: (parsed) => jc.normalizeQuoteOutput(parsed, ids),
          retryStrategy: { maxAttempts: 2, onValidationFail: ({ failureReason }) => '上次输出不合格：' + failureReason + '。请只输出约定 JSON，items 覆盖全部 candidateId，quoteSupport 与 triagePlausible 只能用约定枚举。' },
        }, payload, { generationOverride: { model: judge, temperature: 0, maxTokens: 14000 }, stream: false, traceId: 'overnight-eval-quote-' + judge + '-' + Date.now() });
        elapsedMs = Date.now() - t0; lastDebug = result.debug || null; promptCallId = (result.debug && result.debug.promptCallId) || null; lastRaw = (result.debug && result.debug.rawModelOutput) || '';
        if (!result.success) { lastErr = (result.error && result.error.message) || 'call failed'; lastParsed = null; } else { lastParsed = result.output || null; lastErr = null; }
      } catch (e) { elapsedMs = Date.now() - t0; lastErr = String(e && e.message || e); lastParsed = null; }
      if (lastParsed) break; if (attempt < 2) await sleep(1200);
    }
    const log = promptCallId ? await lookupLog(promptCallId) : null;
    const entry = { pathId: g.pathId, pathTitle: g.pathTitle, isDemoFixture: g.isDemoFixture, judge, candidateIds: ids, success: Boolean(lastParsed), attempts, promptCallId, model: (lastDebug && lastDebug.model) || (log && log.model) || judge, startedAt, elapsedMs, error: lastErr, parsed: lastParsed, promptLog: log };
    m.calls.push(entry); m.calls.sort((a, b) => a.judge.localeCompare(b.judge) || a.pathId.localeCompare(b.pathId)); m.updatedAt = new Date().toISOString(); fs.writeFileSync(OUT, JSON.stringify(m, null, 1));
    done += 1; console.log('[' + done + '/' + jobs.length + ']', judge, g.pathId, 'success', Boolean(lastParsed), 'items', lastParsed ? lastParsed.items.length : 0, 'ms', elapsedMs, 'tokens', log && log.tokenUsage ? log.tokenUsage.total : null, 'err', lastErr ? String(lastErr).slice(0, 100) : '');
  }
  async function worker() { while (cursor < jobs.length) { const job = jobs[cursor]; cursor += 1; await runOne(job); } }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, jobs.length)) }, () => worker()));
  m.finishedAt = new Date().toISOString();
  m.summary = { totalCalls: m.calls.length, successCalls: m.calls.filter((c) => c.success).length, failedCalls: m.calls.filter((c) => !c.success).length };
  fs.writeFileSync(OUT, JSON.stringify(m, null, 1)); console.log('DONE', JSON.stringify(m.summary)); process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
