/**
 * A3：盲评 pairwise（独立 judge）：对每个 gate-eligible unit，比较 field feed vs gate 样本#1 feed。
 * 每个 unit × judge × order(0: X=field,Y=gate; 1: X=gate,Y=field)。真实网关调用（callPrompt + generationOverride.model）。
 * 用法: cd backend && node tools/experiments/overnight-semantic/run-judge-pairwise.cjs [--judges=grok-4.7,agnes-3.0-flash,deepseek-v4-pro] [--orders=0,1] [--concurrency=3] [--out=judge-pairwise.json] [--unit=substr]
 * 支持断点续跑（按 unitId|judge|order 跳过已有成功记录）。
 */
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const fs = require('node:fs'); const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const lib = require('./lib.cjs');
const jc = require('./judge-common.cjs');
const { callPrompt } = require('E:/wenflow/backend/src/composers/prompt-composer.ts');
const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=').slice(1).join('=') : d; };
const JUDGES = arg('judges', [...jc.PAIRWISE_JUDGES, ...jc.PAIRWISE_REFERENCE_JUDGES].join(',')).split(',').filter(Boolean);
const ORDERS = arg('orders', '0,1').split(',').map(Number).filter((n) => Number.isFinite(n));
const CONCURRENCY = Math.max(1, Number(arg('concurrency', '3')));
const GATE_ARM = arg('gate-arm', 'sample1');
const OUT = path.join(lib.EVAL_DIR, arg('out', GATE_ARM === 'majority' ? 'judge-pairwise-majority.json' : 'judge-pairwise.json'));
const UNIT_FILTER = arg('unit', '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (rel) => { try { return lib.sha256(fs.readFileSync(path.join(lib.ROOT, rel))); } catch { return null; } };
const JUDGE_SKILL_ID = 'overnight-semantic-pairwise-judge';

function buildTargetContext(u) {
  const base = { type: u.unitType, pathTitle: u.pathTitle, pathId: u.pathId, stage: u.targetMilestone };
  if (u.unitType === 'lesson') return { ...base, targetLesson: { title: u.targetTask.title, order: u.targetTask.order }, unresolvedPoints: u.unresolvedPoints, recapSource: { topicSummary: u.recapSource.topicSummary, relation: u.recapSource.relation } };
  return { ...base, previousStage: u.previousMilestone };
}
function buildPool(u) {
  return u.pool.map((c) => ({ candidateId: c.candidateId, label: c.label, claim: c.claim, quote: c.quote, anchorKc: c.anchorKc ?? null, captureTriage: { relation: c.relation ?? null, novelty: c.novelty ?? null, relevance: c.relevance ?? null, confidence: c.confidence ?? null } }));
}
function buildPayload(u, feedIdsByArm, order) {
  const xArm = order === 0 ? 'field' : 'gate'; const yArm = order === 0 ? 'gate' : 'field';
  const payload = {
    targetContext: buildTargetContext(u),
    priorSignals: u.priorSignals,
    candidatePool: buildPool(u),
    feedX: feedIdsByArm[xArm], feedY: feedIdsByArm[yArm],
    instruction: '请按 system 约定完成：先对候选池每条候选给 poolLabels，再比较 feedX 与 feedY（顺序不代表优劣，可能是空清单），输出 preferred/overall/scores/falseDropX/falseDropY/why/confidence 的 JSON。',
    feedCounts: { X: feedIdsByArm[xArm].length, Y: feedIdsByArm[yArm].length },
  };
  return { payload, mapping: { X: xArm, Y: yArm } };
}

(async () => {
  const units = JSON.parse(fs.readFileSync(path.join(lib.EVAL_DIR, 'units.json'), 'utf8')).units.filter((u) => u.pool.length >= 2 && (!UNIT_FILTER || u.unitId.includes(UNIT_FILTER)));
  const gateRuns = JSON.parse(fs.readFileSync(path.join(lib.EVAL_DIR, 'gate-shadow-runs.json'), 'utf8'));
  const gateByUnit = new Map();
  for (const u of units) {
    const calls = gateRuns.calls.filter((c) => c.unitId === u.unitId && c.ok && c.run);
    const s1 = calls.find((c) => c.sample === 1 && c.attempt === 1) || calls.find((c) => c.sample === 1) || calls[0];
    if (!s1) throw new Error('no ok gate sample for ' + u.unitId);
    let gateIds = s1.run.gateKeptCandidateIds || [];
    if (GATE_ARM === 'majority') {
      // 预注册敏感性：3 样本中 keep 出现 >=2 次的候选；按样本 1 的 keep 顺序排列，其余按首次成功样本顺序。
      const okCalls = calls.slice().sort((a, b) => a.sample - b.sample);
      const counts = new Map(); for (const c of okCalls) for (const id of (c.run.gateKeptCandidateIds || [])) counts.set(id, (counts.get(id) || 0) + 1);
      const majority = new Set(Array.from(counts.entries()).filter(([, n]) => n * 2 > okCalls.length).map(([id]) => id));
      const ordered = []; for (const c of okCalls) for (const id of (c.run.gateKeptCandidateIds || [])) if (majority.has(id) && !ordered.includes(id)) ordered.push(id);
      gateIds = ordered;
    }
    gateByUnit.set(u.unitId, { sampleUsed: s1.sample, attemptUsed: s1.attempt, gateIds, run: s1.run });
  }
  const manifest = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const baseManifest = manifest && manifest.schema === 'overnight-semantic-pairwise-judge-calls/v1' ? manifest : { schema: 'overnight-semantic-pairwise-judge-calls/v1', gateArm: GATE_ARM, startedAt: new Date().toISOString(), units: units.map((u) => ({ unitId: u.unitId, unitType: u.unitType, pathId: u.pathId, sampleUsed: gateByUnit.get(u.unitId).sampleUsed, gateIds: gateByUnit.get(u.unitId).gateIds })), calls: [] };
  const manifestOut = baseManifest; manifestOut.updatedAt = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(manifestOut, null, 1));
  const doneKeys = new Set(manifestOut.calls.filter((c) => c.success && c.parsed).map((c) => c.unitId + '|' + c.judge + '|' + c.order));
  const db = new DatabaseSync(path.join(lib.ROOT, 'backend/prisma/dev.db'), { readOnly: true });
  async function lookupLog(promptCallId) {
    if (!promptCallId) return null;
    for (let i = 0; i < 8; i += 1) { try { const row = db.prepare('select id,agentId,model,success,durationMs,tokenUsage,promptAttemptCount,llmRequestCount,pathId,userId,failureStage,errorCode,errorMessage,createdAt from prompt_call_logs where id=?').get(promptCallId); if (row) { let tu = row.tokenUsage; try { tu = JSON.parse(tu || 'null'); } catch {} return { ...row, tokenUsage: tu }; } } catch {} await sleep(250); }
    return null;
  }
  const jobs = [];
  for (const judge of JUDGES) for (const u of units) for (const order of ORDERS) { if (!doneKeys.has(u.unitId + '|' + judge + '|' + order)) jobs.push({ judge, u, order }); }
  console.log('units', units.length, 'judges', JUDGES.join(','), 'orders', ORDERS.join(','), 'pending jobs', jobs.length, 'existing calls', manifestOut.calls.length);
  let cursor = 0; let done = 0;
  async function runOne(job) {
    const { judge, u, order } = job; const g = gateByUnit.get(u.unitId);
    const feedIdsByArm = { field: u.fieldFeed.map((c) => c.candidateId), gate: g.gateIds };
    const { payload, mapping } = buildPayload(u, feedIdsByArm, order);
    const poolIds = u.pool.map((c) => c.candidateId);
    let lastErr = null; let lastParsed = null; let lastRaw = ''; let lastDebug = null; let attempts = 0; let promptCallId = null; let elapsedMs = 0; let startedAt = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      attempts = attempt; startedAt = new Date().toISOString(); const t0 = Date.now();
      try {
        const result = await callPrompt({
          agentId: 'skill:' + JUDGE_SKILL_ID,
          defaultSystemPrompt: jc.PAIRWISE_SYSTEM,
          requireActivePrompt: false,
          caller: { skillId: JUDGE_SKILL_ID },
          buildUserPayload: (p) => p,
          validateParsedOutput: (parsed) => jc.validatePairwiseOutput(parsed, poolIds),
          normalizeOutput: (parsed) => jc.normalizePairwiseOutput(parsed, poolIds),
          retryStrategy: { maxAttempts: 2, onValidationFail: ({ failureReason }) => '上次输出不合格：' + failureReason + '。请只输出符合约定格式的 JSON 对象；poolLabels 必须覆盖候选池全部 candidateId，label 只能是 valuable/duplicate/stale/unsupported/low_value 之一。' },
        }, payload, { generationOverride: { model: judge, temperature: 0, maxTokens: 14000 }, stream: false, traceId: 'overnight-eval-pairwise-' + judge + '-' + order + '-' + Date.now() });
        elapsedMs = Date.now() - t0; lastDebug = result.debug || null; promptCallId = (result.debug && result.debug.promptCallId) || null; lastRaw = (result.debug && result.debug.rawModelOutput) || '';
        if (!result.success) { lastErr = (result.error && result.error.message) || 'call failed'; lastParsed = null; } else { lastParsed = result.output || null; lastErr = null; }
      } catch (e) { elapsedMs = Date.now() - t0; lastErr = String(e && e.message || e); lastParsed = null; }
      if (lastParsed) break;
      if (attempt < 2) await sleep(1200);
    }
    const log = promptCallId ? await lookupLog(promptCallId) : null;
    const entry = {
      unitId: u.unitId, unitType: u.unitType, pathId: u.pathId, judge, order, mapping,
      feedIds: feedIdsByArm, sampleUsed: g.sampleUsed, poolIds,
      success: Boolean(lastParsed), attempts, promptCallId, model: (lastDebug && lastDebug.model) || (log && log.model) || judge,
      startedAt, elapsedMs, error: lastErr, parsed: lastParsed, promptLog: log,
      debug: lastDebug ? { model: lastDebug.model, promptCallId: lastDebug.promptCallId, tokenUsage: lastDebug.tokenUsage, durationMs: lastDebug.durationMs, attempts: (lastDebug.attempts || []).map((a) => ({ attempt: a.attempt, status: a.status, failureReason: a.failureReason, durationMs: a.durationMs })) } : null,
      rawOutputTail: lastRaw ? lastRaw.slice(-1500) : null,
    };
    manifestOut.calls.push(entry); manifestOut.calls.sort((a, b) => a.judge.localeCompare(b.judge) || a.unitId.localeCompare(b.unitId) || a.order - b.order); manifestOut.updatedAt = new Date().toISOString();
    fs.writeFileSync(OUT, JSON.stringify(manifestOut, null, 1));
    done += 1;
    console.log('[' + done + '/' + jobs.length + ']', judge, u.unitId, 'order', order, 'success', Boolean(lastParsed), 'preferred', lastParsed && lastParsed.preferred, 'ms', elapsedMs, 'tokens', log && log.tokenUsage ? log.tokenUsage.total : null, 'err', lastErr ? String(lastErr).slice(0, 100) : '');
  }
  async function worker() { while (cursor < jobs.length) { const job = jobs[cursor]; cursor += 1; await runOne(job); } }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, jobs.length)) }, () => worker()));
  manifestOut.finishedAt = new Date().toISOString();
  manifestOut.summary = { totalCalls: manifestOut.calls.length, successCalls: manifestOut.calls.filter((c) => c.success).length, failedCalls: manifestOut.calls.filter((c) => !c.success).length, byJudge: {} };
  for (const j of JUDGES) { const cs = manifestOut.calls.filter((c) => c.judge === j); manifestOut.summary.byJudge[j] = { calls: cs.length, success: cs.filter((c) => c.success).length, failed: cs.filter((c) => !c.success).length, totalTokens: cs.reduce((a, c) => a + Number(c.promptLog && c.promptLog.tokenUsage && c.promptLog.tokenUsage.total || 0), 0) }; }
  fs.writeFileSync(OUT, JSON.stringify(manifestOut, null, 1));
  console.log('DONE', JSON.stringify(manifestOut.summary));
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
