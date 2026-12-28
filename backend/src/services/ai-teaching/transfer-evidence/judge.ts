/**
 * transfer:evidence judge 调用与影子第二 judge 一致性比对。
 */
import { getAPIGateway, type ChatMessage } from '../../../gateway/api-gateway';
import {
  DEFAULT_TRANSFER_SHADOW_JUDGE_MODEL,
  MAX_CONTEXT_MESSAGES,
  MAX_JUDGE_CANDIDATES,
  type NormalizedTransferEvidence,
  type TransferEvidenceJudgeInput,
  type TransferEvidenceJudgeOutput,
  type TransferEvidenceProposal,
  type TransferJudgeAgreementSummary,
  type TransferJudgeShadowCandidate,
  type TransferJudgeShadowComparison,
} from './types';
import { str } from './validation';

function parseJudgeJson(raw: string): { candidates: TransferEvidenceProposal[]; model?: string | null } | null {
  const text = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { candidates?: unknown };
    if (!Array.isArray(parsed.candidates)) return null;
    return { candidates: parsed.candidates.filter((x): x is TransferEvidenceProposal => !!x && typeof x === 'object').slice(0, MAX_JUDGE_CANDIDATES) };
  } catch {
    return null;
  }
}

const TRANSFER_JUDGE_SYSTEM_PROMPT = [
  '你是学习证据裁判，只依据给定的 truthCard criteria 与学习者原话判断，不根据教师自述、课堂指标或预期满不满意。',
  '任务：找出学习者原话中真正体现「迁移/应用」的候选证据。每一次候选必须满足：',
  '1) quoteText 必须逐字复制某一条 user 消息的连续子串（不改写、不加省略号、不跨消息、不引 assistant 的话）；',
  '2) criterionId 必须来自同一 kcId 的 truthCard.criteria；',
  '3) level：far = 用到了课上未见过的新情境/新例子/新问题；near = 只围绕课上已给例子做同情境应用；restate = 复述/抄题/只重复概念；none = 空泛或无关；',
  '4) independence：spontaneous = 学习者自己主动提出并应用；open_invite = 教师只提问、未给答案或关键提示，学习者自主完成；cued = 教师给了明显提示/半成品后学习者补全（不算独立）；',
  '5) correct：是否事实/逻辑正确；wrongConcept：若包含明确错误概念，简短写出，否则 null；',
  '6) confidence：0-1 的校准置信度；只有证据扎实才 >=0.7。',
  '教师话语只能作局部上下文，绝不能当成学习者证据；不要采信教师对学生的评价。',
  '宁缺毋滥：没有合格候选就返回空数组。只输出一个 JSON 对象：{"candidates":[{"messageId":数字,"quoteText":"逐字原话","kcId":"...","criterionId":"...","level":"far|near|restate|none","independence":"spontaneous|open_invite|cued|none","correct":true|false,"wrongConcept":null|"...","confidence":0.0-1.0}]}。',
].join('\n');

function buildTransferJudgeChat(input: TransferEvidenceJudgeInput): ChatMessage[] {
  const userMessages = input.messages.filter((m) => m.role === 'user');
  const criteria: Array<{ kcId: string; kcName: string; criterionId: string; criterionText: string }> = [];
  for (const kc of Array.isArray(input.context?.taskKcs) ? input.context.taskKcs : []) {
    const kcId = str(kc?.kcId);
    if (!kcId) continue;
    for (const criterion of input.criteriaByKc.get(kcId) || []) {
      criteria.push({ kcId, kcName: str(kc.name) || str(kc.shortLabel) || kcId, criterionId: criterion.id, criterionText: criterion.text });
    }
  }
  const payload = {
    task: {
      title: str(input.context?.taskTitle),
      subject: str(input.context?.subject),
      topic: str(input.context?.topic),
    },
    criteria,
    recentContext: input.messages.slice(-MAX_CONTEXT_MESSAGES).map((m) => ({
      messageId: m.id,
      role: m.role,
      content: m.role === 'user' ? m.content.slice(0, 1500) : m.content.slice(0, 700),
      timestamp: m.timestamp,
    })),
    userMessages: userMessages.map((m) => ({ messageId: m.id, content: m.content.slice(0, 1500), timestamp: m.timestamp })),
  };
  return [
    { role: 'system', content: TRANSFER_JUDGE_SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify(payload) },
  ];
}

async function callGatewayJudge(
  input: TransferEvidenceJudgeInput,
  model: string | null,
  requestPath: string,
): Promise<TransferEvidenceJudgeOutput> {
  const chat = buildTransferJudgeChat(input);
  const response = await getAPIGateway().execute(
    { messages: chat, temperature: 0, max_tokens: 2400, ...(model ? { model } : {}) },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath },
  );
  const raw = response?.choices?.[0]?.message?.content || '';
  const parsed = parseJudgeJson(raw);
  if (!parsed) throw new Error('TRANSFER_EVIDENCE_JUDGE_OUTPUT_INVALID');
  return { candidates: parsed.candidates, model: (response as { model?: string | null } | null)?.model ?? model ?? null };
}

/** A：当前默认 judge（deepseek-v4.1-flash 经 teaching-turn 路由）。 */
export async function runTransferJudgeA(input: TransferEvidenceJudgeInput): Promise<TransferEvidenceJudgeOutput> {
  return callGatewayJudge(input, null, 'ai-teaching/transfer-evidence-judge');
}

/** B：影子第二 judge（默认 agnes-2.5-flash；可由显式 model 或 TRANSFER_EVIDENCE_SHADOW_MODEL 覆盖，不改全局 JUDGE_CHAT_MODEL）。 */
export async function runTransferShadowJudge(
  input: TransferEvidenceJudgeInput,
  model?: string | null,
): Promise<TransferEvidenceJudgeOutput> {
  const shadowModel = str(model) || str(process.env.TRANSFER_EVIDENCE_SHADOW_MODEL) || DEFAULT_TRANSFER_SHADOW_JUDGE_MODEL;
  return callGatewayJudge(input, shadowModel, 'ai-teaching/transfer-evidence-judge-shadow');
}

export const defaultJudge = runTransferJudgeA;

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('TRANSFER_EVIDENCE_JUDGE_TIMEOUT')), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

function shadowStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') { const t = value.trim(); return t || null; }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function shadowBool(value: unknown): boolean | null {
  return value === true ? true : value === false ? false : null;
}

function shadowNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function judgeKeyOf(messageId: number | string, kcId: string, criterionId: string): string {
  return `${messageId}:${kcId}:${criterionId}`;
}

/**
 * 纯函数：对齐 A（已通过代码校验的候选）与 B（影子第二 judge 原始候选）。
 * 对齐键 = messageId + kcId + criterionId；agreement 要求 key 命中、quote 逐字相同、
 * level/independence/correct/wrongConcept 全部相同（confidence 不参与一致率）。
 */
export function compareTransferJudgeOutputs(
  aValues: NormalizedTransferEvidence[],
  bCandidates: TransferEvidenceProposal[],
): TransferJudgeAgreementSummary {
  const bMap = new Map<string, TransferEvidenceProposal>();
  let bInvalid = 0;
  for (const candidate of Array.isArray(bCandidates) ? bCandidates : []) {
    const messageId = Number(candidate?.messageId);
    const kcId = str(candidate?.kcId);
    const criterionId = str(candidate?.criterionId);
    if (!Number.isInteger(messageId) || !kcId || !criterionId) { bInvalid += 1; continue; }
    const key = judgeKeyOf(messageId, kcId, criterionId);
    if (!bMap.has(key)) bMap.set(key, candidate);
  }
  const byKey: Record<string, TransferJudgeShadowComparison> = {};
  const aKeys = new Set<string>();
  let agree = 0;
  let disagree = 0;
  let substanceAgree = 0;
  let missing = 0;
  for (const a of aValues) {
    const key = judgeKeyOf(a.messageId, a.kcId, a.criterionId);
    aKeys.add(key);
    const b = bMap.get(key);
    if (!b) {
      missing += 1;
      byKey[key] = { agreement: 'missing', quoteMatches: false, fieldsAgree: false, fieldConflicts: [], bCandidate: null };
      continue;
    }
    const bCandidate: TransferJudgeShadowCandidate = {
      quoteText: typeof b.quoteText === 'string' ? b.quoteText : null,
      level: shadowStr(b.level),
      independence: shadowStr(b.independence),
      correct: shadowBool(b.correct),
      wrongConcept: shadowStr(b.wrongConcept),
      confidence: shadowNum(b.confidence),
    };
    const quoteMatches = (typeof b.quoteText === 'string' ? b.quoteText : '') === a.quote.text;
    const fieldConflicts: string[] = [];
    if (bCandidate.level !== a.level) fieldConflicts.push('level');
    if (bCandidate.independence !== a.independence) fieldConflicts.push('independence');
    if (bCandidate.correct !== a.correct) fieldConflicts.push('correct');
    if ((bCandidate.wrongConcept ?? null) !== (a.wrongConcept ?? null)) fieldConflicts.push('wrongConcept');
    const fieldsAgree = fieldConflicts.length === 0;
    if (fieldsAgree) substanceAgree += 1;
    const agreement = quoteMatches && fieldConflicts.length === 0 ? 'agree' : 'disagree';
    if (agreement === 'agree') agree += 1; else disagree += 1;
    byKey[key] = { agreement, quoteMatches, fieldsAgree, fieldConflicts, bCandidate };
  }
  const bOnlyKeys = Array.from(bMap.keys()).filter((key) => !aKeys.has(key));
  const bOnlyCandidates = bOnlyKeys.map((key) => bMap.get(key)).filter((c): c is TransferEvidenceProposal => !!c);
  return {
    ok: agree === aValues.length && disagree === 0 && missing === 0 && bOnlyKeys.length === 0 && bInvalid === 0,
    totalA: aValues.length,
    totalB: Array.isArray(bCandidates) ? bCandidates.length : 0,
    agree,
    disagree,
    substanceAgree,
    missing,
    bOnly: bOnlyKeys.length,
    bOnlyKeys,
    bOnlyCandidates,
    bInvalid,
    byKey,
  };
}
