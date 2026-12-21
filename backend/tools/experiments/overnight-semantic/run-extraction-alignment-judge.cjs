/**
 * A6 补充：judge 语义等价对齐（silver）——同一 session 的 3 次新鲜抽取 + ledger 候选，按核心断言聚簇；
 * 用于区分「精确 label 一致」与「语义等价」两件事（代码不做语义相似匹配）。
 * 用法: cd backend && node tools/experiments/overnight-semantic/run-extraction-alignment-judge.cjs [--judges=agnes-3.0-flash,grok-4.7] [--concurrency=2]
 */
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const fs = require('node:fs'); const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const lib = require('./lib.cjs'); const m = require('./metrics.cjs');
const { callPrompt } = require('E:/wenflow/backend/src/composers/prompt-composer.ts');
const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=').slice(1).join('=') : d; };
const JUDGES = arg('judges', 'agnes-3.0-flash,grok-4.7').split(',').filter(Boolean);
const CONCURRENCY = Math.max(1, Number(arg('concurrency', '2')));
const OUT = path.join(lib.EVAL_DIR, 'extraction-alignment-judge.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SKILL = 'overnight-semantic-extraction-alignment-judge';
const SYSTEM = [
  '你是独立的语义等价评审。给你同一节课堂候选抽取的多个采样结果（s1/s2/s3 = 同一模型三次独立抽取；ledger = 线上账本）中的候选（label + claim）。',
  '请仅根据 label+claim 的核心语义，把表达同一个核心新理解/断言的候选分到同一组：措辞不同不影响；只是主题相关但核心断言不同的不要合并；泛化程度差异很大（如一个说具体机制、一个只给抽象口号）不要合并；互相矛盾不合并。',
  '只输出 JSON：{"clusters":[{"members":["s1:0","s2:1"],"note":"≤25字"}]}。每个输入 id 必须恰好出现在一个 cluster 中；不等价的 id 各自单独成组；不要遗漏、不要编造 id；不要 markdown/解释。',
].join('\n');
function isRecord(v) { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function validate(parsed, ids) {
  if (!isRecord(parsed) || !Array.isArray(parsed.clusters)) return { valid: false, failureReason: 'CLUSTERS_MISSING' };
  const seen = []; for (const c of parsed.clusters) { if (!isRecord(c) || !Array.isArray(c.members) || !c.members.length) return { valid: false, failureReason: 'CLUSTER_INVALID' }; for (const id of c.members) { if (typeof id !== 'string' || !ids.includes(id)) return { valid: false, failureReason: 'UNKNOWN_ID ' + id }; seen.push(id); } }
  const missing = ids.filter((id) => !seen.includes(id)); if (missing.length) return { valid: false, failureReason: 'MISSING_IDS ' + missing.join(',') };
  if (new Set(seen).size !== seen.length) return { valid: false, failureReason: 'DUPLICATE_MEMBER' };
  return { valid: true };
}
function normalize(parsed, ids) { return { clusters: parsed.clusters.map((c) => ({ members: c.members, note: typeof c.note === 'string' ? c.note.slice(0, 120) : '' })) }; }

(async () => {
  const ex = JSON.parse(fs.readFileSync(path.join(lib.EVAL_DIR, 'extraction-multisample.json'), 'utf8'));
  const groups = ex.sessions.map((s) => {
    const cands = [];
    const calls = ex.calls.filter((c) => c.sessionId === s.sessionId && c.ok && c.result).sort((a, b) => a.sample - b.sample || a.attempt - b.attempt);
    const seenSamples = new Set(); for (const c of calls) { if (seenSamples.has(c.sample)) continue; seenSamples.add(c.sample); c.result.candidates.forEach((x, i) => cands.push({ id: 's' + c.sample + ':' + i, group: 's' + c.sample, label: x.label, claim: x.claim, relation: x.relation, novelty: x.novelty, relevance: x.relevance })); }
    (s.ledgerCandidates || []).forEach((x, i) => cands.push({ id: 'ledger:' + i, group: 'ledger', label: x.label, claim: x.claim, relation: x.relation, novelty: x.novelty, relevance: x.relevance }));
    return { sessionId: s.sessionId, suffix: s.suffix, taskTitle: s.taskTitle, stageTitle: s.stageTitle, candidates: cands };
  });
  const manifest = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const mf = manifest && manifest.schema === 'overnight-semantic-extraction-alignment/v1' ? manifest : { schema: 'overnight-semantic-extraction-alignment/v1', startedAt: new Date().toISOString(), judges: JUDGES, groups: groups.map((g) => ({ sessionId: g.sessionId, suffix: g.suffix, candidateIds: g.candidates.map((c) => c.id) })), calls: [] };
  fs.writeFileSync(OUT, JSON.stringify(mf, null, 1));
  const done = new Set(mf.calls.filter((c) => c.success && c.parsed).map((c) => c.sessionId + '|' + c.judge));
  const db = new DatabaseSync(path.join(lib.ROOT, 'backend/prisma/dev.db'), { readOnly: true });
  async function lookupLog(promptCallId) { if (!promptCallId) return null; for (let i = 0; i < 10; i += 1) { try { const row = db.prepare('select id,agentId,model,success,durationMs,tokenUsage,createdAt from prompt_call_logs where id=?').get(promptCallId); if (row) { let tu = row.tokenUsage; try { tu = JSON.parse(tu || 'null'); } catch {} return { ...row, tokenUsage: tu }; } } catch {} await sleep(300); } return null; }
  const jobs = []; for (const judge of JUDGES) for (const g of groups) if (!done.has(g.sessionId + '|' + judge)) jobs.push({ judge, g });
  console.log('groups', groups.length, 'judges', JUDGES.join(','), 'pending', jobs.length);
  let cursor = 0; let doneCount = 0;
  async function runOne(job) {
    const { judge, g } = job; const ids = g.candidates.map((c) => c.id);
    const payload = { session: { taskTitle: g.taskTitle, stageTitle: g.stageTitle }, candidates: g.candidates.map((c) => ({ id: c.id, group: c.group, label: c.label, claim: c.claim, captureTriage: { relation: c.relation, novelty: c.novelty, relevance: c.relevance } })), instruction: '请按 system 约定把语义等价的候选聚成 clusters，覆盖全部 id。' };
    let lastErr = null; let lastParsed = null; let lastRaw = ''; let lastDebug = null; let promptCallId = null; let elapsedMs = 0; let startedAt = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      startedAt = new Date().toISOString(); const t0 = Date.now();
      try {
        const result = await callPrompt({ agentId: 'skill:' + SKILL, defaultSystemPrompt: SYSTEM, requireActivePrompt: false, caller: { skillId: SKILL }, buildUserPayload: (p) => p, validateParsedOutput: (parsed) => validate(parsed, ids), normalizeOutput: (parsed) => normalize(parsed, ids), retryStrategy: { maxAttempts: 2, onValidationFail: ({ failureReason }) => '上次输出不合格：' + failureReason + '。请只输出 JSON；clusters 的 members 必须恰好覆盖全部 id 且不重复。' } }, payload, { generationOverride: { model: judge, temperature: 0, maxTokens: 10000 }, stream: false, traceId: 'overnight-eval-align-' + judge + '-' + Date.now() });
        elapsedMs = Date.now() - t0; lastDebug = result.debug || null; promptCallId = (result.debug && result.debug.promptCallId) || null; lastRaw = (result.debug && result.debug.rawModelOutput) || '';
        if (!result.success) { lastErr = (result.error && result.error.message) || 'call failed'; lastParsed = null; } else { lastParsed = result.output || null; lastErr = null; }
      } catch (e) { elapsedMs = Date.now() - t0; lastErr = String(e && e.message || e); lastParsed = null; }
      if (lastParsed) break; if (attempt < 2) await sleep(1200);
    }
    const log = promptCallId ? await lookupLog(promptCallId) : null;
    const entry = { sessionId: g.sessionId, suffix: g.suffix, judge, candidateIds: ids, success: Boolean(lastParsed), promptCallId, model: (lastDebug && lastDebug.model) || judge, startedAt, elapsedMs, error: lastErr, parsed: lastParsed, promptLog: log };
    mf.calls.push(entry); mf.calls.sort((a, b) => a.judge.localeCompare(b.judge) || a.suffix.localeCompare(b.suffix)); mf.updatedAt = new Date().toISOString(); fs.writeFileSync(OUT, JSON.stringify(mf, null, 1));
    doneCount += 1; console.log('[' + doneCount + '/' + jobs.length + ']', judge, g.suffix, 'success', Boolean(lastParsed), 'clusters', lastParsed ? lastParsed.clusters.length : 0, 'ms', elapsedMs, 'tokens', log && log.tokenUsage && log.tokenUsage.total, 'err', lastErr ? String(lastErr).slice(0, 100) : '');
  }
  async function worker() { while (cursor < jobs.length) { const job = jobs[cursor]; cursor += 1; await runOne(job); } }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, jobs.length)) }, () => worker()));
  // 计算语义 Jaccard（judge 聚簇；仅 s1..s3 之间；ledger 作为参考）
  const analysis = {};
  for (const g of groups) { analysis[g.sessionId] = { suffix: g.suffix, perJudge: {} }; for (const judge of JUDGES) { const c = mf.calls.find((x) => x.sessionId === g.sessionId && x.judge === judge && x.success && x.parsed); if (!c) continue; const clusters = c.parsed.clusters; const sampleGroups = Array.from(new Set(g.candidates.filter((x) => x.group !== 'ledger').map((x) => x.group))).sort(); const sets = {}; for (const sg of sampleGroups) sets[sg] = new Set(); let sharedClusters = 0; const sampleClusters = clusters.filter((cl) => cl.members.some((mid) => g.candidates.find((x) => x.id === mid).group !== 'ledger')); for (const cl of sampleClusters) { const gs = new Set(cl.members.map((mid) => g.candidates.find((x) => x.id === mid).group).filter((x) => x !== 'ledger')); for (const sg of gs) sets[sg].add(sampleClusters.indexOf(cl)); if (gs.size >= 2) sharedClusters += 1; } const jac = []; for (let i = 0; i < sampleGroups.length; i += 1) for (let k = i + 1; k < sampleGroups.length; k += 1) { const a = sets[sampleGroups[i]], b = sets[sampleGroups[k]]; let inter = 0; for (const x of a) if (b.has(x)) inter += 1; const union = a.size + b.size - inter; jac.push(union ? inter / union : 1); } // ledger overlap: clusters containing ledger and sample
      const ledgerClusters = clusters.filter((cl) => cl.members.some((mid) => g.candidates.find((x) => x.id === mid).group === 'ledger')); const ledgerShared = ledgerClusters.filter((cl) => cl.members.some((mid) => g.candidates.find((x) => x.id === mid).group !== 'ledger')); const ledgerOnly = ledgerClusters.filter((cl) => !cl.members.some((mid) => g.candidates.find((x) => x.id === mid).group !== 'ledger')); const sampleOnly = sampleClusters.filter((cl) => !cl.members.some((mid) => g.candidates.find((x) => x.id === mid).group === 'ledger')); analysis[g.sessionId].perJudge[judge] = { clusters, sharedClusters, semanticPairwiseJaccards: jac.map((x) => Math.round(x * 1000) / 1000), semanticMeanJaccard: Math.round(m.mean(jac) * 1000) / 1000, semanticMinJaccard: Math.round(Math.min(...jac) * 1000) / 1000, clusterCount: clusters.length, sampleClusterCount: sampleClusters.length, sharedWithLedger: ledgerShared.length, ledgerOnly: ledgerOnly.length, sampleOnly: sampleOnly.length }; } }
  mf.analysis = analysis; mf.finishedAt = new Date().toISOString(); fs.writeFileSync(OUT, JSON.stringify(mf, null, 1));
  for (const [sid, a] of Object.entries(analysis)) for (const [j, v] of Object.entries(a.perJudge)) console.log('SEMANTIC', a.suffix, j, 'meanJaccard', v.semanticMeanJaccard, 'min', v.semanticMinJaccard, 'clusters', v.clusterCount, 'sharedWithLedger', v.sharedWithLedger);
  console.log('DONE'); process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
