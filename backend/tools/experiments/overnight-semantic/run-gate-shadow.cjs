/**
 * A3/A6：对每个 gate-eligible 边界跑 N=3 次真实 applyEmergentFeedGate(mode:'shadow')，记录 run/decisions/成本。
 * 用法: cd backend && node tools/experiments/overnight-semantic/run-gate-shadow.cjs [--samples=3] [--concurrency=3] [--out=gate-shadow-runs.json] [--unit=substr]
 * 不写 learner_evidence（recordRun 收集到 evidence JSON）；真实网关调用写 prompt_call_logs。
 */
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
// A3/A6 采样：显式放宽 deadline 以观察完整 gate 结果/时延；关闭决策缓存以让 N=3 都是独立 LLM 样本（gate-runtime task-19 的 A2 保护）。
process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS = process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS || '240000';
process.env.KC_EMERGENT_FEED_GATE_CACHE_TTL_MS = process.env.KC_EMERGENT_FEED_GATE_CACHE_TTL_MS || '0';
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const lib = require('./lib.cjs');
const { applyEmergentFeedGate } = require('E:/wenflow/backend/src/utils/emergent-kc-feed-gate-feed.ts');
const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=').slice(1).join('=') : d; };
const SAMPLES = Number(arg('samples', '3'));
const CONCURRENCY = Math.max(1, Number(arg('concurrency', '3')));
const OUT = path.join(lib.EVAL_DIR, arg('out', 'gate-shadow-runs.json'));
const UNIT_FILTER = arg('unit', '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (rel) => { try { return lib.sha256(fs.readFileSync(path.join(lib.ROOT, rel))); } catch { return null; } };
const CODE_FILES = ['backend/src/utils/emergent-kc-feed-gate.ts','backend/src/utils/emergent-kc-feed-gate-feed.ts','backend/src/utils/emergent-kc-candidate-feed.ts','prompts/core/emergent-kc-feed-gate.yaml'];

(async () => {
  const snapshot = lib.loadSnapshot();
  const units = JSON.parse(fs.readFileSync(path.join(lib.EVAL_DIR, 'units.json'), 'utf8')).units;
  const eligible = units.filter((u) => u.pool.length >= 2 && (!UNIT_FILTER || u.unitId.includes(UNIT_FILTER)));
  const preregHash = lib.sha256(fs.readFileSync(path.join(lib.EVAL_DIR, 'PREREGISTRATION.md')));
  const codeBefore = Object.fromEntries(CODE_FILES.map((f) => [f, sha(f)]));
  const snapshotCode = snapshot.codeHashes;
  const codeMatchesSnapshot = CODE_FILES.every((f) => codeBefore[f] && snapshotCode[f] && codeBefore[f] === snapshotCode[f].sha256);
  console.log('eligible units', eligible.length, 'samples', SAMPLES, 'calls', eligible.length * SAMPLES, 'codeMatchesSnapshot', codeMatchesSnapshot);
  if (!codeMatchesSnapshot) { console.error('WARN: gate source differs from snapshot; recording actual hashes', JSON.stringify(codeBefore)); }
  const db = new DatabaseSync(path.join(lib.ROOT, 'backend/prisma/dev.db'), { readOnly: true });
  async function lookupLog(promptCallId) {
    if (!promptCallId) return null;
    for (let i = 0; i < 8; i += 1) {
      try {
        const row = db.prepare('select id,agentId,model,success,durationMs,tokenUsage,promptAttemptCount,llmRequestCount,pathId,userId,sessionId,conversationId,failureStage,errorCode,errorMessage,promptDrift,routingContextHash,promptHash,createdAt,providerId,finalLlmRequestId from prompt_call_logs where id=?').get(promptCallId);
        if (row) return { ...row, tokenUsage: (() => { try { return JSON.parse(row.tokenUsage || 'null'); } catch { return row.tokenUsage; } })() };
      } catch (e) { /* retry */ }
      await sleep(250);
    }
    return null;
  }
  const manifest = { schema: 'overnight-semantic-gate-shadow-runs/v1', startedAt: new Date().toISOString(), samples: SAMPLES, preregHash, snapshotSha256: crypto.createHash('sha256').update(fs.readFileSync(lib.SNAP_PATH)).digest('hex'), codeBefore, codeMatchesSnapshot, calls: [] };
  fs.writeFileSync(OUT, JSON.stringify(manifest, null, 1));
  const jobs = [];
  for (const u of eligible) for (let s = 1; s <= SAMPLES; s += 1) jobs.push({ u, s });
  let cursor = 0; let done = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const job = jobs[cursor]; cursor += 1;
      const { u, s } = job;
      let attempt = 0;
      while (true) {
        attempt += 1;
        const startedAt = new Date().toISOString(); const t0 = Date.now();
        let captured = [];
        let result = null; let thrown = null;
        try {
          result = await applyEmergentFeedGate({
            target: u.target, fieldFeed: u.fieldFeed, pool: u.pool, maxKeep: u.maxKeep,
            anchorNodes: u.anchorNodes, userId: u.userId, mode: 'shadow',
            deadlineMs: 240000, cacheTtlMs: 0,
            recordRun: async (rec) => { captured.push(rec); },
          });
        } catch (e) { thrown = (e && e.stack) || String(e); }
        const elapsedMs = Date.now() - t0;
        const run = result && result.run ? result.run : (captured[0] && captured[0].run) || null;
        const ok = Boolean(run && run.ok);
        const log = run && run.promptCallId ? await lookupLog(run.promptCallId) : null;
        const entry = {
          unitId: u.unitId, unitType: u.unitType, pathId: u.pathId, sample: s, attempt, startedAt, elapsedMs,
          mode: result ? result.mode : 'shadow', applied: result ? result.applied : null,
          resultCandidateIds: result ? result.candidates.map((c) => c.candidateId) : null,
          run, persistRecord: captured[0] ? { userId: captured[0].userId, pathId: captured[0].pathId, taskId: captured[0].taskId } : null,
          promptLog: log, ok, error: (run && run.error) || (log && log.errorMessage) || null, thrown,
        };
        manifest.calls.push(entry);
        manifest.calls.sort((a, b) => a.unitId.localeCompare(b.unitId) || a.sample - b.sample || a.attempt - b.attempt);
        manifest.updatedAt = new Date().toISOString();
        fs.writeFileSync(OUT, JSON.stringify(manifest, null, 1));
        done += 1;
        console.log('[' + done + '/' + jobs.length + ']', u.unitId, 'sample', s, 'attempt', attempt, 'ok', ok, 'kept', run ? (run.gateKeptCandidateIds || []).length : null, 'ms', elapsedMs, 'tokens', log && log.tokenUsage ? log.tokenUsage.total : null, 'err', entry.error ? String(entry.error).slice(0, 120) : '');
        if (ok || attempt >= 2) break;
        await sleep(1500);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, () => worker()));
  manifest.finishedAt = new Date().toISOString();
  manifest.codeAfter = Object.fromEntries(CODE_FILES.map((f) => [f, sha(f)]));
  manifest.summary = {};
  manifest.summary.totalCalls = manifest.calls.length;
  manifest.summary.okCalls = manifest.calls.filter((c) => c.ok).length;
  manifest.summary.failedCalls = manifest.calls.filter((c) => !c.ok).length;
  manifest.summary.retriedSamples = manifest.calls.filter((c) => c.attempt > 1).length;
  manifest.summary.models = Array.from(new Set(manifest.calls.map((c) => c.run && c.run.model).filter(Boolean)));
  manifest.summary.totalTokens = manifest.calls.reduce((a, c) => a + (c.promptLog && c.promptLog.tokenUsage && Number(c.promptLog.tokenUsage.total) || 0), 0);
  manifest.summary.totalDurationMs = manifest.calls.reduce((a, c) => a + (c.elapsedMs || 0), 0);
  fs.writeFileSync(OUT, JSON.stringify(manifest, null, 1));
  console.log('DONE', JSON.stringify(manifest.summary));
  console.log('OUT', OUT);
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
