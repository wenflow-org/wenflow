/** 独立 judge 的 prompt / 校验 / 归一公共函数（无 DB；供 run-judge-pairwise / run-quote-judge 使用）。 */
const PAIRWISE_LABELS = ['valuable', 'duplicate', 'stale', 'unsupported', 'low_value'];
const PAIRWISE_JUDGES = ['grok-4.7', 'agnes-3.0-flash'];
const PAIRWISE_REFERENCE_JUDGES = ['deepseek-v4-pro'];
const QUOTE_JUDGES = ['grok-4.7', 'agnes-3.0-flash', 'deepseek-v4-pro'];

const PAIRWISE_SYSTEM = [
  '你是一位独立的课程教学设计评审（不参与任何候选抽取 / gate 设计）。你要判断：对给定的下一阶段/下一节课目标，X 与 Y 两份「课堂涌现候选」清单哪份更值得交给下一阶段/下节课的教学设计使用；并对候选池里每条候选做语义标注。你只输出一个 JSON 对象。',
  '',
  '预注册评判标准（同等重要）：',
  '1. 目标相关性：候选的 label/claim 是否紧扣 target 的阶段/课目标（title/goal/description），能在下一阶段/下一节课被自然承接；泛泛相关、越界、只对已经学完的内容有用 → 价值低。',
  '2. 非重复/非过期：与 priorSignals（stillLearning / parkingLot / unresolvedPoints 等）语义重复或复述，或与同池其他候选重复，或已被上阶段覆盖 → duplicate / stale。不要因为文字不同就当作新意。',
  '3. 出处支撑：quote 必须真实支撑 label 与 claim；断章取义、过度概括、把未说出的结论归给说话人 → unsupported。',
  '4. 增量价值：相对本课 coreKcs / 已有信号，是否带来真正的新理解、边界条件、可迁移联系或值得追的开放问题；只是重述课内内容 → duplicate / low_value。',
  '5. 宁缺毋滥：清单更短不一定更差。若某清单加入了复述、弱相关或低价值候选，它应被认为比不含这些的更差；绝不要因为候选更多、更长、更“像教学”而加分。反过来，若池中高价值候选被漏掉（false-drop）也是明显缺陷。',
  '',
  '候选池里的 captureTriage（relation/novelty/relevance）是候选捕获时另一个模型给的标签，仅供参考、可能不准；你的结论以你自己对 label/claim/quote/目标/priorSignals 的语义判断为准，不要照抄它。',
  '',
  '先对候选池中每条候选给出 poolLabels（五选一）：',
  '  valuable = 值得进入最终 feed（目标相关、非重复/非过期、quote 支撑、有增量价值）；',
  '  duplicate = 与池内另一候选或 priorSignals 语义重复/复述；',
  '  stale = 已学过/已被覆盖/与下一阶段或下一课目标无关的旧内容；',
  '  unsupported = quote 不支持 claim/label，或证据不足；',
  '  low_value = 相关但太浅/泛泛/不构成值得带入下一阶段或下一课的增量线索。',
  '再比较 X 与 Y：',
  '  preferred: 整体更值得采用的一份（"X" / "Y" / "tie"）；tie 需要两者整体质量相当。',
  '  overall: X、Y 各自整体质量分 0-10（可用一位小数）。一份“刚好可用”的清单约 5-6 分；8 分以上要求高相关 + 非重复 + 证据扎实；不要因数量多加分。',
  '  scores: X、Y 各给 relevance / nonDuplication / evidenceSupport / incrementalValue 四个 0-10 分。',
  '  falseDropX / falseDropY: 候选池中你标为 valuable、但没有出现在 X（或 Y）里的 candidateId 列表（没有就 []）。',
  '  why: 不超过 100 字，中文，说明核心差异。',
  '  confidence: 0-1。',
  '',
  '只输出 JSON，不要 markdown 代码块或解释，格式如下：',
  '{"preferred":"X"|"Y"|"tie","confidence":0.0,"overall":{"X":0,"Y":0},"scores":{"X":{"relevance":0,"nonDuplication":0,"evidenceSupport":0,"incrementalValue":0},"Y":{"relevance":0,"nonDuplication":0,"evidenceSupport":0,"incrementalValue":0}},"poolLabels":{"<candidateId>":{"label":"valuable","reason":"..."}},"falseDropX":[],"falseDropY":[],"why":"..."}',
  'poolLabels 必须覆盖候选池全部 candidateId；每个 label 只能是 valuable / duplicate / stale / unsupported / low_value 之一。',
].join('\n');

const QUOTE_SYSTEM = [
  '你是独立、严格的语义抽取质检员。输入是一节真实课堂的候选抽取结果（LLM 从课堂对话抽取的「课堂涌现候选」）与对应课堂上下文。你要逐条判断 3 件事；只依据给出的 quote、label、claim、captureTriage 与课堂上下文，不要用外部知识替代证据，也不要把候选写得漂亮当作证据。',
  '',
  '1) quoteSupport: "supported" | "weak" | "unsupported"',
  '   - supported: quote 原文（作为真实课堂发言）确实支持 label 与 claim 的核心断言；允许 claim 是 quote 的合理概括。',
  '   - weak: quote 与 claim 有关，但支撑不足 / 表述含糊 / 明显超出 quote 能支持的范围。',
  '   - unsupported: quote 与 label/claim 无实质关系，或 claim 的核心内容在 quote 中找不到依据（含断章取义、把未说出的结论归给说话人）。',
  '2) triagePlausible: "yes" | "no" | "uncertain"',
  '   判断 captureTriage 的 relation / novelty / relevance 对这条候选是否合理（相对该课的 coreKcs 与仍待学信号）：',
  '   - relation: new_claim=新断言; extension=延伸; boundary=边界/前提/反例; restatement=复述课内; open_question=开放问题; misconception=误解',
  '   - novelty: novel / partial / already_covered（相对本课已学与已有信号）',
  '   - relevance: next_stage / next_lesson / low（对下一阶段/下一节课的用处）',
  '   - 三者只要有一个明显不合理就判 "no"；证据不足难以判断 → "uncertain"。',
  '3) note: ≤40 字，写明主要问题；若都合理写「无」。',
  '',
  '只输出 JSON：{"items":[{"candidateId":"...","quoteSupport":"supported|weak|unsupported","triagePlausible":"yes|no|uncertain","note":"..."}]}；必须覆盖输入全部 candidateId，不要 markdown 或解释。',
].join('\n');

function isRecord(v) { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function clampScore(v) { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(10, n)) : null; }

/** 校验 pair judge 输出：preferred 合法 + poolLabels 覆盖全部 pool ids + 枚举合法。 */
function validatePairwiseOutput(parsed, poolIds) {
  if (!isRecord(parsed)) return { valid: false, failureReason: 'NOT_OBJECT' };
  if (!['X', 'Y', 'tie'].includes(parsed.preferred)) return { valid: false, failureReason: 'PREFERRED_INVALID' };
  if (!isRecord(parsed.poolLabels)) return { valid: false, failureReason: 'POOL_LABELS_MISSING' };
  const labels = parsed.poolLabels;
  const missing = poolIds.filter((id) => !Object.prototype.hasOwnProperty.call(labels, id));
  if (missing.length) return { valid: false, failureReason: 'POOL_LABELS_MISSING_IDS: ' + missing.join(',') };
  for (const id of poolIds) {
    const entry = labels[id]; const label = isRecord(entry) ? entry.label : entry;
    if (!PAIRWISE_LABELS.includes(label)) return { valid: false, failureReason: 'POOL_LABEL_INVALID: ' + id + '=' + JSON.stringify(label) };
  }
  const extra = Object.keys(labels).filter((id) => !poolIds.includes(id));
  if (extra.length) return { valid: false, failureReason: 'POOL_LABELS_UNKNOWN_IDS: ' + extra.join(',') };
  return { valid: true };
}

function normalizePairwiseOutput(parsed, poolIds) {
  const poolLabels = {};
  for (const id of poolIds) { const e = parsed.poolLabels[id]; poolLabels[id] = isRecord(e) ? { label: e.label, reason: typeof e.reason === 'string' ? e.reason : '' } : { label: e, reason: '' }; }
  const idSet = new Set(poolIds);
  const dd = (arr) => (Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && idSet.has(x)) : []);
  const cleanScores = (s) => { const o = {}; for (const k of ['relevance', 'nonDuplication', 'evidenceSupport', 'incrementalValue']) { const v = isRecord(s) ? clampScore(s[k]) : null; if (v !== null) o[k] = v; } return o; };
  return {
    preferred: parsed.preferred,
    confidence: (() => { const n = Number(parsed.confidence); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : null; })(),
    overall: { X: isRecord(parsed.overall) ? clampScore(parsed.overall.X) : null, Y: isRecord(parsed.overall) ? clampScore(parsed.overall.Y) : null },
    scores: { X: cleanScores(isRecord(parsed.scores) ? parsed.scores.X : null), Y: cleanScores(isRecord(parsed.scores) ? parsed.scores.Y : null) },
    poolLabels,
    falseDropX: dd(parsed.falseDropX), falseDropY: dd(parsed.falseDropY),
    why: typeof parsed.why === 'string' ? parsed.why.slice(0, 500) : '',
  };
}

function validateQuoteOutput(parsed, candidateIds) {
  if (!isRecord(parsed) || !Array.isArray(parsed.items)) return { valid: false, failureReason: 'ITEMS_MISSING' };
  const byId = new Map();
  for (const it of parsed.items) { if (isRecord(it) && typeof it.candidateId === 'string') byId.set(it.candidateId, it); }
  const missing = candidateIds.filter((id) => !byId.has(id));
  if (missing.length) return { valid: false, failureReason: 'ITEMS_MISSING_IDS: ' + missing.join(',') };
  for (const id of candidateIds) {
    const it = byId.get(id);
    if (!['supported', 'weak', 'unsupported'].includes(it.quoteSupport)) return { valid: false, failureReason: 'QUOTE_SUPPORT_INVALID: ' + id + '=' + JSON.stringify(it.quoteSupport) };
    if (!['yes', 'no', 'uncertain'].includes(it.triagePlausible)) return { valid: false, failureReason: 'TRIAGE_INVALID: ' + id + '=' + JSON.stringify(it.triagePlausible) };
  }
  return { valid: true };
}

function normalizeQuoteOutput(parsed, candidateIds) {
  const byId = new Map(parsed.items.filter(isRecord).map((it) => [it.candidateId, it]));
  return { items: candidateIds.map((id) => { const it = byId.get(id); return { candidateId: id, quoteSupport: it.quoteSupport, triagePlausible: it.triagePlausible, note: typeof it.note === 'string' ? it.note.slice(0, 200) : '' }; }) };
}

module.exports = { PAIRWISE_LABELS, PAIRWISE_JUDGES, PAIRWISE_REFERENCE_JUDGES, QUOTE_JUDGES, PAIRWISE_SYSTEM, QUOTE_SYSTEM, validatePairwiseOutput, normalizePairwiseOutput, validateQuoteOutput, normalizeQuoteOutput };
