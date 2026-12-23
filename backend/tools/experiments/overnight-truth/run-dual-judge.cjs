/**
 * C2 dual-judge calibration runner (real gateway calls; no active gate switch).
 * A = runTransferJudgeA (deepseek-v4.1-flash via teaching-turn route, full session window, one KC).
 * B = independent local-window judge (agnes-2.5-flash, explicit model override, own prompt,
 *     only previous assistant turn + target learner message + that KC's truthCard).
 * Both outputs are passed through the SAME code validation (validateTransferEvidenceProposal,
 * per-message collector from transfer-evidence.ts). Raw + validated outputs are cached per unit.
 *
 * Run from backend cwd so dotenv loads backend/.env:
 *   node tools/experiments/overnight-truth/run-dual-judge.cjs [--force] [--limit=N] [--concurrency=3]
 */
const fs = require('node:fs');
const path = require('node:path');
require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');

const ROOT = 'E:/wenflow';
const OUT_DIR = path.join(ROOT, 'backend/tools/experiments/overnight-truth');
const RUN_DIR = path.join(OUT_DIR, 'judge-runs');
const SET_FILE = path.join(OUT_DIR, 'calibration-set.json');

const { runTransferJudgeA, buildTransferCriteriaByKc, validateTransferEvidenceProposal, deriveAnswerExposureLog, applyAnswerExposureCap } = require(path.join(ROOT, 'backend/src/services/ai-teaching/transfer-evidence.ts'));
const { getAPIGateway } = require(path.join(ROOT, 'backend/src/gateway/api-gateway/index.ts'));
const { runWithContext } = require(path.join(ROOT, 'backend/src/core/request-context.ts'));
const { runWithTeachingSession } = require(path.join(ROOT, 'backend/src/services/ai-teaching/teaching-session-context.ts'));

const B_MODEL = process.env.OVERNIGHT_TRUTH_B_MODEL || 'agnes-2.5-flash';
const A_TIMEOUT_MS = 240000;
const B_TIMEOUT_MS = 120000;
const B_MAX_TOKENS = 2400;

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const LIMIT = Number((args.find(a => a.startsWith('--limit=')) || '').split('=')[1] || 0) || 0;
const CONCURRENCY = Number((args.find(a => a.startsWith('--concurrency=')) || '').split('=')[1] || 0) || 3;
const ONLY = (args.find(a => a.startsWith('--only=')) || '').split('=')[1] || '';

const B_SYSTEM_PROMPT = [
  '你是第二位独立学习证据裁判（B）。你只看得到：truthCard、学习者这一条原话，以及紧邻它之前的教师上一句。',
  '你看不到整节课，也不采信教师自述、课堂指标或对学生的评价；判断只依据 truthCard 与学习者原话。',
  '任务：判断学习者这条原话中，是否出现了对该 KC 的「迁移/应用」证据。每条候选必须满足：',
  '1) quoteText 必须逐字复制这条 user 原话的连续子串（不改写、不加省略号、不跨消息、不引教师的话）；',
  '2) criterionId 必须来自给定 truthCard.criteria；',
  '3) level：far = 用到了课上未见过的新情境/新例子/新问题；near = 只围绕课上已给例子做同情境应用；restate = 复述/抄题/只重复概念；none = 空泛或无关；',
  '4) independence：spontaneous = 学习者自己主动提出并应用；open_invite = 教师只提问、未给答案或关键提示，学习者自主完成；cued = 教师给了明显提示/半成品后学习者补全（不算独立）；',
  '5) correct：是否事实/逻辑正确；wrongConcept：若包含明确错误概念，简短写出，否则 null；',
  '6) confidence：0-1 的校准置信度；只有证据扎实才 >=0.7。',
  '宁缺毋滥：没有合格候选就返回空数组。只输出一个 JSON 对象：{"candidates":[{"messageId":数字,"quoteText":"逐字原话","kcId":"...","criterionId":"...","level":"far|near|restate|none","independence":"spontaneous|open_invite|cued|none","correct":true|false,"wrongConcept":null|"...","confidence":0.0-1.0}]}。',
].join('\n');

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label + '_TIMEOUT')), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

function parseBJson(raw) {
  const text = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const start = text.indexOf('{'); const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.candidates)) return null;
    return parsed.candidates.filter(x => x && typeof x === 'object');
  } catch { return null; }
}

function buildBPayload(unit) {
  const tc = unit.truthCard || {};
  const idx = unit.messages.findIndex(m => m.id === unit.messageId);
  const prevAssistant = idx > 0 ? unit.messages.slice(0, idx).filter(m => m.role === 'assistant').slice(-1)[0] : null;
  return {
    task: { title: unit.taskTitle || null, subject: unit.subject || null },
    kc: {
      kcId: unit.kcId, name: unit.kcName,
      claim: tc.claim || null,
      criteria: (tc.criteria || []).map(c => ({ criterionId: c.id, criterionText: c.text })),
      boundaryCases: (tc.boundaryCases || []).map(c => ({ caseId: c.caseId, text: c.text, kind: c.kind })),
      caseBank: (tc.caseBank || []).map(c => ({ caseId: c.caseId, text: c.text, role: c.role })),
      commonMisconceptions: (tc.commonMisconceptions || []).map(c => ({ label: c.label, claim: c.claim, correction: c.correction })),
    },
    localContext: prevAssistant ? [{ role: 'assistant', content: String(prevAssistant.content || '').slice(0, 800), messageId: prevAssistant.id }] : [],
    targetUserMessage: { messageId: unit.messageId, content: unit.messageContent },
  };
}

async function callB(unit) {
  const chat = [
    { role: 'system', content: B_SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify(buildBPayload(unit)) },
  ];
  const response = await getAPIGateway().execute(
    { messages: chat, temperature: 0, max_tokens: B_MAX_TOKENS, model: B_MODEL },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath: 'overnight-truth/calibration-judge-b' },
  );
  const raw = response?.choices?.[0]?.message?.content || '';
  const candidates = parseBJson(raw);
  if (!candidates) throw new Error('JUDGE_B_OUTPUT_INVALID');
  return { candidates, model: response?.model || B_MODEL, raw };
}

function buildAContext(unit) {
  return {
    taskKcs: [{
      kcId: unit.kcId, conceptId: unit.conceptId, name: unit.kcName, shortLabel: unit.shortLabel || null,
      truthCard: {
        sourceStatus: unit.truthCard.sourceStatus, truthCardVersion: unit.truthCard.truthCardVersion,
        criteria: (unit.truthCard.criteria || []).map(c => ({ id: c.id, text: c.text })),
      },
    }],
    taskTitle: unit.taskTitle || null, subject: unit.subject || null, topic: unit.topic || null,
  };
}

function validateCandidates(unit, rawCandidates) {
  const context = buildAContext(unit);
  const criteriaByKc = buildTransferCriteriaByKc(context);
  const validated = [];
  const rejected = [];
  const outOfUnit = [];
  const seen = new Set();
  for (const proposal of Array.isArray(rawCandidates) ? rawCandidates.slice(0, 12) : []) {
    const msgId = Number(proposal && proposal.messageId);
    const kcId = proposal && typeof proposal.kcId === 'string' ? proposal.kcId.trim() : '';
    if (!(msgId === unit.messageId && kcId === unit.kcId)) {
      outOfUnit.push({ messageId: proposal && proposal.messageId, kcId: proposal && proposal.kcId, criterionId: proposal && proposal.criterionId, quoteText: proposal && proposal.quoteText });
      continue;
    }
    const res = validateTransferEvidenceProposal({ proposal, messages: unit.messages, criteriaByKc, context });
    if (!res.ok) { rejected.push({ reason: res.reason, messageId: proposal && proposal.messageId, criterionId: proposal && proposal.criterionId, level: proposal && proposal.level, independence: proposal && proposal.independence, quoteText: proposal && proposal.quoteText }); continue; }
    const v = res.value;
    const key = v.messageId + ':' + v.kcId + ':' + v.criterionId;
    if (seen.has(key)) { rejected.push({ reason: 'duplicate-proposal', key }); continue; }
    seen.add(key);
    // deterministic code cap (answer exposure) — same for A and B; keeps judge-original fields too.
    const userMessage = unit.messages.find(m => m.id === v.messageId);
    const exposureLog = deriveAnswerExposureLog({ text: userMessage ? userMessage.content : v.quote.text, quoteText: v.quote.text, messageId: v.messageId, messages: unit.messages });
    const capped = applyAnswerExposureCap(v, exposureLog);
    validated.push({
      key, messageId: v.messageId, kcId: v.kcId, criterionId: v.criterionId, criterionText: v.criterionText,
      quoteText: v.quote.text, start: v.quote.start, end: v.quote.end,
      level: v.level, independence: v.independence, independent: v.independent, correct: v.correct,
      wrongConcept: v.wrongConcept, confidence: v.confidence, gateEligible: v.gateEligible, status: v.status,
      coveredEligible: capped.coveredEligible,
      cappedIndependence: capped.independence, cappedIndependent: capped.independent, cappedGateEligible: capped.gateEligible,
      exposureCap: exposureLog.cap, exposureApplied: capped.independenceCap.applied,
    });
  }
  return { validated, rejected, outOfUnit };
}

async function runUnit(unit, attempt) {
  const tag = '[' + attempt + '] ' + unit.unitId.split(':').slice(1).join(':');
  const taskIds = { userId: unit.userId, sessionId: unit.sessionId, pathId: unit.pathId, taskId: unit.taskId };
  const runA = async () => {
    const context = buildAContext(unit);
    const criteriaByKc = buildTransferCriteriaByKc(context);
    const t0 = Date.now();
    const out = await runWithTeachingSession(unit.sessionId, () => runWithContext({ ...taskIds, sourceEntry: 'test', traceId: 'truth-cal-a-' + unit.messageId + '-' + unit.kcId + '-' + Date.now() }, () => withTimeout(runTransferJudgeA({ context, criteriaByKc, messages: unit.messages }), A_TIMEOUT_MS, 'JUDGE_A')));
    return { ms: Date.now() - t0, candidates: out.candidates || [], model: out.model || null };
  };
  const runB = async () => {
    const t0 = Date.now();
    const out = await runWithTeachingSession(unit.sessionId, () => runWithContext({ ...taskIds, sourceEntry: 'test', traceId: 'truth-cal-b-' + unit.messageId + '-' + unit.kcId + '-' + Date.now() }, () => withTimeout(callB(unit), B_TIMEOUT_MS, 'JUDGE_B')));
    return { ms: Date.now() - t0, candidates: out.candidates || [], model: out.model || null, raw: out.raw };
  };
  const [aRes, bRes] = await Promise.allSettled([runA(), runB()]);
  const result = { unitId: unit.unitId, sessionId: unit.sessionId, messageId: unit.messageId, kcId: unit.kcId, attempt, startedAt: new Date().toISOString(), a: null, b: null };
  if (aRes.status === 'fulfilled') {
    const v = validateCandidates(unit, aRes.value.candidates);
    result.a = { ok: true, ms: aRes.value.ms, model: aRes.value.model, rawCandidates: aRes.value.candidates, ...v };
  } else {
    result.a = { ok: false, error: aRes.reason instanceof Error ? aRes.reason.message : String(aRes.reason), rawCandidates: [] };
  }
  if (bRes.status === 'fulfilled') {
    const v = validateCandidates(unit, bRes.value.candidates);
    result.b = { ok: true, ms: bRes.value.ms, model: bRes.value.model, rawText: bRes.value.raw, rawCandidates: bRes.value.candidates, ...v };
  } else {
    result.b = { ok: false, error: bRes.reason instanceof Error ? bRes.reason.message : String(bRes.reason), rawCandidates: [] };
  }
  console.log(tag, 'A:', result.a.ok ? ('ok ' + result.a.ms + 'ms valid=' + result.a.validated.length + ' rej=' + result.a.rejected.length + ' out=' + result.a.outOfUnit.length) : ('FAIL ' + result.a.error), '| B:', result.b.ok ? ('ok ' + result.b.ms + 'ms valid=' + result.b.validated.length + ' rej=' + result.b.rejected.length + ' out=' + result.b.outOfUnit.length) : ('FAIL ' + result.b.error));
  return result;
}

async function main() {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const set = JSON.parse(fs.readFileSync(SET_FILE, 'utf8'));
  const source = set.sourcePath || {};
  let units = set.units.map(u => ({ ...u, userId: source.userId, pathId: source.pathId, subject: source.subject, topic: source.topic || null, taskTitle: source.title || null }));
  if (ONLY) units = units.filter(u => u.unitId.includes(ONLY));
  if (LIMIT > 0) units = units.slice(0, LIMIT);
  const pending = units.filter(u => FORCE || !fs.existsSync(path.join(RUN_DIR, u.unitId.replace(/[^a-zA-Z0-9._-]/g, '_') + '.json')));
  console.log('units total', units.length, 'pending', pending.length, 'concurrency', CONCURRENCY, 'B model', B_MODEL);
  let cursor = 0; let done = 0;
  async function worker() {
    while (cursor < pending.length) {
      const unit = pending[cursor++];
      const file = path.join(RUN_DIR, unit.unitId.replace(/[^a-zA-Z0-9._-]/g, '_') + '.json');
      let result = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try { result = await runUnit(unit, attempt); } catch (e) { console.error('unit crashed', unit.unitId, e); result = { unitId: unit.unitId, a: { ok: false, error: String(e) }, b: { ok: false, error: String(e) } }; }
        const bothOk = result.a && result.a.ok && result.b && result.b.ok;
        if (bothOk || attempt === 2) break;
        await new Promise(r => setTimeout(r, 3000));
      }
      fs.writeFileSync(file, JSON.stringify(result, null, 2));
      done += 1;
      process.stdout.write('[' + done + '/' + pending.length + '] saved ' + path.basename(file) + '\n');
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, pending.length)) }, () => worker()));
  console.log('DONE pending', pending.length);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });