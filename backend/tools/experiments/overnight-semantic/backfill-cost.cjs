/**
 * 回填成本：读取 evidence JSON 里的 promptCallId，从 live dev.db 的 prompt_call_logs 取 tokenUsage/durationMs/model/success/归因字段。
 * 只读 DB；写出 overnight-semantic-eval/cost-summary.json。
 */
const fs = require('node:fs'); const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const lib = require('./lib.cjs');
const db = new DatabaseSync(path.join(lib.ROOT, 'backend/prisma/dev.db'), { readOnly: true });
const getLog = (id) => { if (!id) return null; const row = db.prepare('select id,agentId,model,success,durationMs,tokenUsage,promptAttemptCount,llmRequestCount,pathId,userId,sessionId,conversationId,failureStage,errorCode,errorMessage,promptDrift,providerId,finalLlmRequestId,createdAt from prompt_call_logs where id=?').get(id); if (!row) return null; let tu = row.tokenUsage; try { tu = JSON.parse(tu || 'null'); } catch {} return { ...row, tokenUsage: tu }; };
const files = ['gate-shadow-runs.json', 'judge-pairwise.json', 'judge-pairwise-majority.json', 'quote-judge.json', 'extraction-multisample.json', 'extraction-alignment-judge.json'];
const records = [];
for (const f of files) {
  const p = path.join(lib.EVAL_DIR, f); if (!fs.existsSync(p)) continue; const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  for (const c of (j.calls || [])) {
    const id = (c.run && c.run.promptCallId) || c.promptCallId || (c.result && c.result.promptCallId) || null;
    if (!id) continue;
    const log = getLog(id);
    records.push({ file: f, unitId: c.unitId || null, pathId: c.pathId || (c.run && c.run.pathId) || null, judge: c.judge || null, sample: c.sample || null, promptCallId: id, found: Boolean(log), log, elapsedMs: c.elapsedMs ?? null, ok: c.ok !== undefined ? c.ok : c.success });
  }
}
const cats = {};
for (const r of records) { const cat = r.file; if (!cats[cat]) cats[cat] = { calls: 0, withLog: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, durationMs: 0, models: {} }; const a = cats[cat]; a.calls += 1; if (r.log) { a.withLog += 1; const tu = r.log.tokenUsage || {}; a.promptTokens += Number(tu.prompt || 0); a.completionTokens += Number(tu.completion || 0); a.totalTokens += Number(tu.total || 0); a.durationMs += Number(r.log.durationMs || 0); const m = r.log.model || 'unknown'; a.models[m] = (a.models[m] || 0) + 1; } }
const out = { schema: 'overnight-semantic-cost-summary/v1', generatedAt: new Date().toISOString(), db: 'backend/prisma/dev.db (readOnly)', totalRecords: records.length, missingLogs: records.filter((r) => !r.found).length, byFile: cats, records: records.map((r) => ({ file: r.file, unitId: r.unitId, judge: r.judge, sample: r.sample, promptCallId: r.promptCallId, found: r.found, model: r.log && r.log.model || null, success: r.log && r.log.success, durationMs: r.log && r.log.durationMs, tokenUsage: r.log && r.log.tokenUsage || null, pathId: r.log && r.log.pathId || null, userId: r.log && r.log.userId || null })) };
fs.writeFileSync(path.join(lib.EVAL_DIR, 'cost-summary.json'), JSON.stringify(out, null, 1));
console.log('records', records.length, 'missingLogs', out.missingLogs);
for (const [k, v] of Object.entries(cats)) console.log(k, JSON.stringify(v));
process.exit(0);
