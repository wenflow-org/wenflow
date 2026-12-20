/**
 * P2 首切片：quote 逐字锚定 / criterion 归属 / draft→needs_review / verified→active / 幂等 / judge 超时 fail-open。
 * DB 用带唯一键语义的内存替身，确保「重放不增行」是真的行数，而不只是 mock 调用次数。
 */
interface EvidenceRow { id: string; payload: string; [key: string]: unknown }
interface MockUpsertArgs {
  where: { eventId_evidenceKey: { eventId: string; evidenceKey: string } };
  create: EvidenceRow;
  update?: Record<string, unknown>;
}
const evidenceRows = new Map<string, EvidenceRow>();
const mockUpsert = jest.fn(async (args: MockUpsertArgs) => {
  const { eventId, evidenceKey } = args.where.eventId_evidenceKey;
  const key = eventId + '\u0000' + evidenceKey;
  const existing = evidenceRows.get(key);
  if (existing) { const merged = { ...existing, ...(args.update || {}) }; evidenceRows.set(key, merged); return merged; }
  const created = { ...args.create };
  evidenceRows.set(key, created);
  return created;
});
const mockExecute = jest.fn();
jest.mock('../../../config/database', () => ({ __esModule: true, default: { learner_evidence: { upsert: (args: MockUpsertArgs) => mockUpsert(args) } } }));
jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('../../../gateway/api-gateway', () => ({ getAPIGateway: () => ({ execute: (...args: unknown[]) => mockExecute(...args) }) }));

import {
  applyAnswerExposureCap,
  buildTransferCriteriaByKc,
  compareTransferJudgeOutputs,
  deriveAnswerExposureLog,
  emitTransferEvidenceForSession,
  normalizeExposureText,
  longestCommonSubstringLength,
  validateTransferEvidenceProposal,
  type TransferEvidenceContext,
  type TransferEvidenceMessage,
  type TransferEvidenceProposal,
  type TransferEvidenceJudge,
} from '../transfer-evidence';

const draftContext: TransferEvidenceContext = {
  taskTitle: '请求耗时归因',
  subject: '前端性能',
  topic: '把 Timing 分段与新例子对上',
  taskKcs: [{
    kcId: 'kc-1a',
    conceptId: 'concept-1',
    name: '总耗时等于各分段相加',
    truthCard: {
      sourceStatus: 'draft',
      truthCardVersion: 'tc-1',
      criteria: [{ id: 'kc-1a.c1', text: '能把各段毫秒数相加并与总耗时对照，指出缺的段' }],
    },
  }],
};
const verifiedContext: TransferEvidenceContext = {
  ...draftContext,
  taskKcs: [{ ...draftContext.taskKcs![0], truthCard: { ...draftContext.taskKcs![0].truthCard, sourceStatus: 'verified' } }],
};
const messages: TransferEvidenceMessage[] = [
  { id: 101, role: 'assistant', content: '请在新例子上算一算。', timestamp: '2026-12-20T01:00:00.000Z' },
  { id: 102, role: 'user', content: '我在新例子里把 36.5+12.8+8.7=58.0 加上 TCP 握手那一段，最终对上总耗时 58.0 秒；所以瓶颈是建连不是下载。', timestamp: '2026-12-20T01:01:00.000Z' },
  { id: 103, role: 'assistant', content: '你把相加后的数和总耗时对上了吗？', timestamp: '2026-12-20T01:02:00.000Z' },
];
const baseProposal: TransferEvidenceProposal = {
  messageId: 102,
  quoteText: '我在新例子里把 36.5+12.8+8.7=58.0 加上 TCP 握手那一段，最终对上总耗时 58.0 秒；所以瓶颈是建连不是下载。',
  kcId: 'kc-1a',
  criterionId: 'kc-1a.c1',
  level: 'far',
  independence: 'open_invite',
  correct: true,
  wrongConcept: null,
  confidence: 0.86,
};
const session = { id: 'sess-tr-1', userId: 'user-tr-1', learningPathId: 'path-tr-1', taskId: 'task-tr-1', mode: 'tutor' };
const judgeOf = (candidate: TransferEvidenceProposal = baseProposal): TransferEvidenceJudge => jest.fn(async () => ({ candidates: [candidate], model: 'test-model' }));

beforeEach(() => {
  evidenceRows.clear();
  mockUpsert.mockClear();
  mockExecute.mockReset();
});

describe('transfer-evidence: quote 与 criterion 的机械复核', () => {
  const criteriaByKc = buildTransferCriteriaByKc(draftContext);
  const check = (proposal: TransferEvidenceProposal, context = draftContext) =>
    validateTransferEvidenceProposal({ proposal, messages, criteriaByKc: buildTransferCriteriaByKc(context), context });

  it('逐字原话 + 同 KC criterion → 通过；quote 记录 start/end/sha256；draft 只给 needs_review', () => {
    const result = check(baseProposal);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe('needs_review');
    expect(result.value.gateEligible).toBe(false);
    expect(result.value.independent).toBe(true);
    expect(result.value.quote).toMatchObject({ messageId: 102, start: 0, end: String(baseProposal.quoteText).length });
    expect(result.value.quote.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.value.quote.text).toBe(baseProposal.quoteText);
  });

  it('verified truthCard + 独立原话 → active + gateEligible', () => {
    const result = check(baseProposal, verifiedContext);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.truthCardSourceStatus).toBe('verified');
    expect(result.value.status).toBe('active');
    expect(result.value.gateEligible).toBe(true);
  });

  it.each([
    ['改写一字', { ...baseProposal, quoteText: '我在新例子里把 36.5+12.8+8.7=58.0 加上 TCP 握手那一段，最终对上了总耗时 58.0 秒；所以瓶颈是建连不是下载。' }, 'quote-not-verbatim'],
    ['引用 assistant 的话', { ...baseProposal, messageId: 101 }, 'not-learner-message'],
    ['messageId 不存在', { ...baseProposal, messageId: 999 }, 'message-not-found'],
    ['跨 KC criterion', { ...baseProposal, criterionId: 'kc-1b.c1' }, 'criterion-not-in-kc'],
    ['未知 level', { ...baseProposal, level: 'mastered' }, 'level-invalid'],
    ['未知 independence', { ...baseProposal, independence: 'told' }, 'independence-invalid'],
    ['confidence 过低', { ...baseProposal, confidence: 0.69 }, 'confidence-below-threshold'],
    ['correct 非 true', { ...baseProposal, correct: false }, 'not-correct'],
    ['带错误概念', { ...baseProposal, wrongConcept: '建连是下载' }, 'wrong-concept-not-written'],
  ])('%s → 拒绝并给出 reason', (_name, proposal, reason) => {
    const result = check(proposal as TransferEvidenceProposal);
    expect(result.ok).toBe(false);
    expect('reason' in result ? result.reason : '').toBe(reason);
  });

  it('quote 是消息内部的真实子串时 start/end 正确（不要求整条消息）', () => {
    const quote = '所以瓶颈是建连不是下载。';
    const result = check({ ...baseProposal, quoteText: quote });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const msg = messages.find((m) => m.id === 102)!;
    expect(msg.content.slice(result.value.quote.start, result.value.quote.end)).toBe(quote);
  });
});

describe('transfer-evidence: emit 写入与幂等', () => {
  it('draft → 写 1 行 needs_review，payload 带 quote/criterion/status/gateEligible', async () => {
    const result = await emitTransferEvidenceForSession({ session, context: draftContext, messages, enabled: true, judge: judgeOf() });
    expect(result).toMatchObject({ written: 1, needsReview: 1, active: 0 });
    expect(evidenceRows.size).toBe(1);
    const row = [...evidenceRows.values()][0];
    const payload = JSON.parse(row.payload);
    expect(row.id).toBe(result.rowIds[0]);
    expect(payload).toMatchObject({ kcId: 'kc-1a', criterionId: 'kc-1a.c1', status: 'needs_review', gateEligible: false, level: 'far', independence: 'open_invite', independent: true, truthCardSourceStatus: 'draft' });
    expect(payload.quote.text).toBe(baseProposal.quoteText);
    expect(row).toMatchObject({ evidenceType: 'transfer:evidence', pathId: 'path-tr-1', taskId: 'task-tr-1', sessionId: 'sess-tr-1', sourceType: 'dialogue', scorerType: 'model-rubric', measurementType: 'transfer' });
  });

  it('verified → active 行；draft 的 needs_review 不冒充 active', async () => {
    const result = await emitTransferEvidenceForSession({ session: { ...session, id: 'sess-tr-2' }, context: verifiedContext, messages, enabled: true, judge: judgeOf() });
    expect(result).toMatchObject({ written: 1, active: 1, needsReview: 0 });
    const row = [...evidenceRows.values()][0];
    const payload = JSON.parse(row.payload);
    expect(payload.status).toBe('active');
    expect(payload.gateEligible).toBe(true);
  });

  it('同一 (session,message,kc,criterion) 重放 → 行数仍为 1，id 稳定', async () => {
    const judge = judgeOf();
    const first = await emitTransferEvidenceForSession({ session, context: draftContext, messages, enabled: true, judge });
    const second = await emitTransferEvidenceForSession({ session, context: draftContext, messages, enabled: true, judge });
    expect(first.rowIds).toEqual(second.rowIds);
    expect(evidenceRows.size).toBe(1);
    expect(second.written).toBe(1);
  });

  it('enabled=false → 不调 judge、不写行；非 tutor 模式也不写', async () => {
    const judge = judgeOf();
    const off = await emitTransferEvidenceForSession({ session, context: draftContext, messages, enabled: false, judge });
    expect(off).toMatchObject({ written: 0 });
    expect(judge).not.toHaveBeenCalled();
    expect(evidenceRows.size).toBe(0);
    const review = await emitTransferEvidenceForSession({ session: { ...session, mode: 'review' }, context: draftContext, messages, enabled: true, judge });
    expect(review).toMatchObject({ written: 0 });
    expect(review.reasons).toContain('session-mode-not-tutor');
    expect(judge).not.toHaveBeenCalled();
  });

  it('没有 truthCard criteria / 无 user 消息 → 0 行，不调 judge', async () => {
    const judge = judgeOf();
    const noCriteria = await emitTransferEvidenceForSession({ session, context: { taskKcs: [{ kcId: 'kc-1a', name: 'x' }] }, messages, enabled: true, judge });
    expect(noCriteria.reasons).toContain('no-truthcard-criteria');
    const noUser = await emitTransferEvidenceForSession({ session, context: draftContext, messages: messages.filter((m) => m.role !== 'user'), enabled: true, judge });
    expect(noUser.reasons).toContain('no-user-messages');
    expect(judge).not.toHaveBeenCalled();
  });

  it('judge 超时 → 0 行、不抛错（fail-open，无 fallback 行）', async () => {
    const hanging: TransferEvidenceJudge = () => new Promise(() => {});
    const result = await emitTransferEvidenceForSession({ session, context: draftContext, messages, enabled: true, judge: hanging, timeoutMs: 20 });
    expect(result.written).toBe(0);
    expect(result.reasons.some((r) => r.includes('TRANSFER_EVIDENCE_JUDGE_TIMEOUT'))).toBe(true);
    expect(evidenceRows.size).toBe(0);
  });

  it('judge 返回被改写的 quote → 0 行并记原因，不静默落库', async () => {
    const result = await emitTransferEvidenceForSession({ session, context: draftContext, messages, enabled: true, judge: judgeOf({ ...baseProposal, quoteText: '我在新例子里把各段加总对上总耗时，所以是建连瓶颈。' }) });
    expect(result.written).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.reasons).toContain('quote-not-verbatim');
    expect(evidenceRows.size).toBe(0);
  });

  it('默认 judge 走网关并解析 JSON 候选（temp 0，受控直连）', async () => {
    mockExecute.mockResolvedValue({ model: 'm-test', choices: [{ message: { content: '```json\n' + JSON.stringify({ candidates: [baseProposal] }) + '\n```' } }] });
    const result = await emitTransferEvidenceForSession({ session, context: draftContext, messages, enabled: true });
    expect(result.written).toBe(1);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    const req = mockExecute.mock.calls[0][0];
    expect(req).toMatchObject({ temperature: 0 });
    expect(req.max_tokens).toBeGreaterThanOrEqual(1200);
    expect(JSON.parse([...evidenceRows.values()][0].payload).judge.model).toBe('m-test');
  });

  it('默认 judge 输出非法 JSON → 0 行，不回落旧证据', async () => {
    mockExecute.mockResolvedValue({ choices: [{ message: { content: 'not json at all' } }] });
    const result = await emitTransferEvidenceForSession({ session, context: draftContext, messages, enabled: true });
    expect(result.written).toBe(0);
    expect(result.reasons.some((r) => r.includes('TRANSFER_EVIDENCE_JUDGE_OUTPUT_INVALID'))).toBe(true);
    expect(evidenceRows.size).toBe(0);
  });
});

describe('transfer-evidence: answerExposureLog + independenceCap（教师先给答案只能降）', () => {
  const exposureQuote = baseProposal.quoteText as string;
  const toldMessages: TransferEvidenceMessage[] = [
    { id: 201, role: 'assistant', content: '直接告诉你答案：' + exposureQuote, timestamp: '2026-12-20T03:00:00.000Z' },
    { id: 202, role: 'user', content: exposureQuote, timestamp: '2026-12-20T03:01:00.000Z' },
    { id: 203, role: 'assistant', content: '对，就是这个。', timestamp: '2026-12-20T03:02:00.000Z' },
  ];
  const toldProposal: TransferEvidenceProposal = { ...baseProposal, messageId: 202, independence: 'spontaneous' };

  it('教师先说原话 → told；无暴露 → none；后置教师消息不算暴露', () => {
    const told = deriveAnswerExposureLog({ text: exposureQuote, messageId: 202, messages: toldMessages });
    expect(told.cap).toBe('told');
    expect(told.maxCommonChars).toBeGreaterThanOrEqual(10);
    expect(told.overlapRatio).toBeGreaterThanOrEqual(0.55);
    expect(told.checkedTeacherMessageCount).toBe(1);
    expect(told.matches[0].messageId).toBe(201);
    const none = deriveAnswerExposureLog({ text: exposureQuote, messageId: 102, messages });
    expect(none.cap).toBe('none');
    expect(none.checkedTeacherMessageCount).toBe(1);
    // 同一句话出现在学习者之后（assistant 203）不构成先暴露
    const onlyAfter: TransferEvidenceMessage[] = [
      { id: 301, role: 'user', content: exposureQuote, timestamp: '2026-12-20T03:01:00.000Z' },
      { id: 302, role: 'assistant', content: exposureQuote, timestamp: '2026-12-20T03:02:00.000Z' },
    ];
    expect(deriveAnswerExposureLog({ text: exposureQuote, messageId: 301, messages: onlyAfter })).toMatchObject({ cap: 'none', checkedTeacherMessageCount: 0 });
  });

  it('教师只给部分提示 → cued，不是 none/told', () => {
    const quote = '所以瓶颈是建连不是下载，因为DNS和TCP都只有几毫秒，内容下载占了总耗时的八成。';
    const cueMessages: TransferEvidenceMessage[] = [
      { id: 401, role: 'assistant', content: '提示：先看 DNS 和 TCP 都只有几毫秒；剩下的内容下载占了总耗时的八成，再判断瓶颈。', timestamp: '2026-12-20T03:00:00.000Z' },
      { id: 402, role: 'user', content: quote, timestamp: '2026-12-20T03:01:00.000Z' },
    ];
    const log = deriveAnswerExposureLog({ text: quote, messageId: 402, messages: cueMessages });
    expect(log.cap).toBe('cued');
    expect(log.overlapRatio).toBeGreaterThanOrEqual(0.3);
    expect(log.overlapRatio).toBeLessThan(0.55);
  });

  it('applyAnswerExposureCap：told/cued 把 open_invite/spontaneous 压到 cued，并清 independent/gateEligible；status 不伪改', () => {
    const checked = validateTransferEvidenceProposal({ proposal: baseProposal, messages, criteriaByKc: buildTransferCriteriaByKc(verifiedContext), context: verifiedContext });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const told = deriveAnswerExposureLog({ text: exposureQuote, messageId: 202, messages: toldMessages });
    const capped = applyAnswerExposureCap(checked.value, told);
    expect(capped).toMatchObject({ independence: 'cued', independent: false, gateEligible: false, coveredEligible: false, status: 'active' });
    expect(capped.independenceCap).toEqual({ cap: 'told', original: 'open_invite', final: 'cued', applied: true });
    expect(capped.answerExposureLog).toBe(told);
    // cued（supported）仍可 covered；只有 told 不能覆盖
    expect(applyAnswerExposureCap(checked.value, { ...told, cap: 'cued' }).coveredEligible).toBe(true);
  });

  it('judge 已给 cued 时，told 只留痕不虚报 applied（只能降不能升）', () => {
    const cuedProposal = { ...baseProposal, independence: 'cued' as const };
    const checked = validateTransferEvidenceProposal({ proposal: cuedProposal, messages, criteriaByKc: buildTransferCriteriaByKc(verifiedContext), context: verifiedContext });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const told = deriveAnswerExposureLog({ text: exposureQuote, messageId: 202, messages: toldMessages });
    const capped = applyAnswerExposureCap(checked.value, told);
    expect(capped.independenceCap).toMatchObject({ cap: 'told', original: 'cued', final: 'cued', applied: false });
    expect(capped.independent).toBe(false);
  });

  it('emit：verified + judge 说 spontaneous 但教师已给原话 → active 行但 cued/independent=false/gateEligible=false，payload 留完整 log', async () => {
    const result = await emitTransferEvidenceForSession({
      session: { ...session, id: 'sess-tr-exposed' },
      context: verifiedContext,
      messages: toldMessages,
      enabled: true,
      judge: judgeOf(toldProposal),
    });
    expect(result).toMatchObject({ written: 1, active: 1, capped: 1, exposed: 1 });
    const row = [...evidenceRows.values()][0];
    const payload = JSON.parse(row.payload);
    expect(payload).toMatchObject({
      status: 'active',
      independence: 'cued',
      independent: false,
      gateEligible: false,
      coveredEligible: false,
      independenceCap: { cap: 'told', original: 'spontaneous', final: 'cued', applied: true },
    });
    expect(payload.judge.independence).toBe('spontaneous');
    expect(payload.answerExposureLog).toMatchObject({ version: 'answer-exposure-v1', cap: 'told', checkedTeacherMessageCount: 1 });
    expect(payload.answerExposureLog.matches[0]).toMatchObject({ messageId: 201 });
  });

  it('emit：无暴露的 verified 证据仍 independent/gateEligible（对照）', async () => {
    const result = await emitTransferEvidenceForSession({ session: { ...session, id: 'sess-tr-control' }, context: verifiedContext, messages, enabled: true, judge: judgeOf() });
    expect(result).toMatchObject({ written: 1, active: 1, capped: 0, exposed: 0 });
    const payload = JSON.parse([...evidenceRows.values()][0].payload);
    expect(payload).toMatchObject({ independence: 'open_invite', independent: true, gateEligible: true, coveredEligible: true });
    expect(payload.answerExposureLog).toMatchObject({ cap: 'none' });
    expect(payload.answerExposureLog.maxCommonChars).toBeLessThan(8);
    expect(payload.independenceCap).toMatchObject({ cap: 'none', applied: false });
  });

  it('emit：draft truthCard 即使 exposure=told 仍 needs_review + cued（不冒充 active）', async () => {
    const result = await emitTransferEvidenceForSession({ session: { ...session, id: 'sess-tr-draft-exposed' }, context: draftContext, messages: toldMessages, enabled: true, judge: judgeOf(toldProposal) });
    expect(result).toMatchObject({ written: 1, active: 0, needsReview: 1, capped: 1, exposed: 1 });
    const payload = JSON.parse([...evidenceRows.values()][0].payload);
    expect(payload).toMatchObject({ status: 'needs_review', independence: 'cued', independent: false, gateEligible: false, coveredEligible: false });
  });

  it('整条学习者消息比对：先复述老师原话、quote 只截新例子 → 仍按 message-level told/cued 降级（旧 quote-level 会漏）', async () => {
    const teacher = '老师直接说：把向量按系数缩放后首尾相接，就能把 (2,2) 写成 2a+2b，所以它不是新方向。';
    const quote = '再换一个新例子 (4,6)=2×(2,0)+2×(0,3)，所以秩=2。';
    const learnerMessage = '我照老师说的：' + teacher + ' ' + quote;
    const msgs: TransferEvidenceMessage[] = [
      { id: 501, role: 'assistant', content: teacher, timestamp: '2026-12-20T03:10:00.000Z' },
      { id: 502, role: 'user', content: learnerMessage, timestamp: '2026-12-20T03:11:00.000Z' },
    ];
    const log = deriveAnswerExposureLog({ text: learnerMessage, messageId: 502, messages: msgs });
    expect(['cued', 'told']).toContain(log.cap);
    expect(log.scope).toBe('learner-message');
    expect(log.textNormalizedLength).toBeGreaterThan(normalizeExposureText(quote).length);
    // 只拿 quote 比：老师没说过新例子，会误判 none —— 证明必须整条消息比
    expect(deriveAnswerExposureLog({ text: quote, messageId: 502, messages: msgs }).cap).toBe('none');
    const proposal = { ...baseProposal, messageId: 502, quoteText: quote, independence: 'spontaneous' as const };
    const result = await emitTransferEvidenceForSession({ session: { ...session, id: 'sess-tr-message-level' }, context: verifiedContext, messages: msgs, enabled: true, judge: judgeOf(proposal) });
    expect(result).toMatchObject({ written: 1, active: 1, capped: 1, exposed: 1 });
    const payload = JSON.parse([...evidenceRows.values()][0].payload);
    expect(payload).toMatchObject({ status: 'active', independence: 'cued', independent: false, gateEligible: false });
    expect(payload.judge.independence).toBe('spontaneous');
    expect(payload.answerExposureLog.scope).toBe('learner-message+quote');
    expect(payload.answerExposureLog.scopes?.map((s) => s.scope)).toEqual(['learner-message', 'quote']);
    expect(payload.answerExposureLog.scopes?.[1]).toMatchObject({ cap: 'none' });
    expect(payload.independenceCap).toMatchObject({ original: 'spontaneous', final: 'cued', applied: true });
  });

  it('LCS helper：已知最长公共子串、Unicode、大小写/全半角归一', () => {
    expect(longestCommonSubstringLength('abcde', 'zzcdezz')).toBe(3);
    expect(longestCommonSubstringLength('箭头反向系数', 'xx箭头反向yy')).toBe(4);
    expect(longestCommonSubstringLength('aaaa', 'aa')).toBe(2);
    expect(longestCommonSubstringLength('ababa', 'babab')).toBe(4);
    expect(longestCommonSubstringLength('', 'abc')).toBe(0);
    expect(normalizeExposureText('**c＝(2，2)**')).toBe(normalizeExposureText('c=(2,2)'));
    expect(normalizeExposureText('`c=(2,2)`')).toBe('c=(22)');
  });

  it('长消息不稀释：quote 仍被教师逐字说过 → quote scope 兜底为 told（message scope 会 none）', () => {
    const teacher = '直接给结论：三条箭头里只有两个独立方向，因为(4,6)=2×(2,0)+2×(0,3)，第三支不增加新方向。';
    const quote = '三条箭头里只有两个独立方向';
    const longPrefix = '我自己先补充一段无关的推理过程，反复说很多遍。'.repeat(12);
    const msgs: TransferEvidenceMessage[] = [
      { id: 601, role: 'assistant', content: teacher, timestamp: '2026-12-20T05:00:00.000Z' },
      { id: 602, role: 'user', content: longPrefix + quote, timestamp: '2026-12-20T05:01:00.000Z' },
    ];
    const log = deriveAnswerExposureLog({ text: msgs[1].content, quoteText: quote, messageId: 602, messages: msgs });
    expect(log.scope).toBe('learner-message+quote');
    expect(log.cap).toBe('told');
    expect(log.scopes?.[0]).toMatchObject({ scope: 'learner-message', cap: 'none' });
    expect(log.scopes?.[1]).toMatchObject({ scope: 'quote', cap: 'told' });
    expect(log.quoteNormalizedLength).toBe(normalizeExposureText(quote).length);
    // 只传 text 不传 quoteText 时仍保持旧单 scope 语义（长铺垫会稀释到 none，由调用方决定是否传 quote）
    expect(deriveAnswerExposureLog({ text: msgs[1].content, messageId: 602, messages: msgs }).cap).toBe('none');
  });

  it('>5000 字教师消息 / 后置答案不再被截断漏检（旧 slice(0,5000) 会 miss）', () => {
    const answer = '所以这两支被凑出来的箭头不增加独立方向';
    const teacher = '先讲一些完全无关的背景。'.repeat(550) + '结论：' + answer;
    const msgs: TransferEvidenceMessage[] = [
      { id: 701, role: 'assistant', content: teacher, timestamp: '2026-12-20T05:10:00.000Z' },
      { id: 702, role: 'user', content: '我复述老师最后的结论：' + answer, timestamp: '2026-12-20T05:11:00.000Z' },
    ];
    const log = deriveAnswerExposureLog({ text: msgs[1].content, quoteText: answer, messageId: 702, messages: msgs });
    expect(log.cap).toBe('told');
    expect(log.scopes?.[1]?.cap).toBe('told');
    expect(log.scopes?.[1]?.maxCommonChars).toBeGreaterThanOrEqual(10);
  });

  it('Markdown 强调 / 全角标点归一：老师加粗、全角括号/等号也能被 quote scope 抓住', () => {
    const teacher = '**结论**：c＝(2，2)＝2a＋2b，所以 `c` 不是新方向。';
    const learnerQuote = '所以 c=(2,2)=2a+2b，c 不是新方向。';
    const msgs: TransferEvidenceMessage[] = [
      { id: 801, role: 'assistant', content: teacher, timestamp: '2026-12-20T05:20:00.000Z' },
      { id: 802, role: 'user', content: learnerQuote, timestamp: '2026-12-20T05:21:00.000Z' },
    ];
    const log = deriveAnswerExposureLog({ text: learnerQuote, quoteText: learnerQuote, messageId: 802, messages: msgs });
    expect(log.cap).toBe('told');
    expect(log.scopes?.every((s) => s.cap === 'told')).toBe(true);
  });
});

describe('transfer-evidence: 双 judge 影子（B 只记录，不改变 A 的 active/gateEligible 资格）', () => {
  const B_MODEL = 'agnes-3.0-flash-test';
  const shadowOk = (candidates: TransferEvidenceProposal[]) => jest.fn(async () => ({ candidates, model: B_MODEL }));

  function checkedValue() {
    const checked = validateTransferEvidenceProposal({ proposal: baseProposal, messages, criteriaByKc: buildTransferCriteriaByKc(verifiedContext), context: verifiedContext });
    if (!checked.ok) throw new Error('baseProposal invalid: ' + ('reason' in checked ? checked.reason : 'invalid'));
    return checked.value;
  }

  it('compareTransferJudgeOutputs：agree / level 冲突 / quote 不同 / missing / bOnly / bInvalid', () => {
    const a = checkedValue();
    const agree = compareTransferJudgeOutputs([a], [{ ...baseProposal }]);
    expect(agree).toMatchObject({ ok: true, totalA: 1, totalB: 1, agree: 1, disagree: 0, substanceAgree: 1, missing: 0, bOnly: 0, bInvalid: 0 });
    const key = '102:kc-1a:kc-1a.c1';
    expect(agree.byKey[key]).toMatchObject({ agreement: 'agree', quoteMatches: true, fieldsAgree: true, fieldConflicts: [] });
    expect(agree.byKey[key].bCandidate).toMatchObject({ level: 'far', independence: 'open_invite', correct: true, wrongConcept: null, confidence: 0.86 });

    const levelConflict = compareTransferJudgeOutputs([a], [{ ...baseProposal, level: 'near' }]);
    expect(levelConflict).toMatchObject({ ok: false, agree: 0, disagree: 1 });
    expect(levelConflict.byKey[key]).toMatchObject({ agreement: 'disagree', quoteMatches: true, fieldsAgree: false, fieldConflicts: ['level'] });

    const indepConflict = compareTransferJudgeOutputs([a], [{ ...baseProposal, independence: 'cued' }]);
    expect(indepConflict.byKey[key].fieldConflicts).toEqual(['independence']);

    const quoteChanged = compareTransferJudgeOutputs([a], [{ ...baseProposal, quoteText: '另一句学习者原话' }]);
    expect(quoteChanged.byKey[key]).toMatchObject({ agreement: 'disagree', quoteMatches: false, fieldsAgree: true, fieldConflicts: [] });
    expect(quoteChanged.substanceAgree).toBe(1);

    const missing = compareTransferJudgeOutputs([a], []);
    expect(missing).toMatchObject({ ok: false, missing: 1, agree: 0, disagree: 0 });
    expect(missing.byKey[key]).toMatchObject({ agreement: 'missing', bCandidate: null });

    const extra = compareTransferJudgeOutputs([a], [{ ...baseProposal, messageId: 103, quoteText: '额外候选' }]);
    expect(extra).toMatchObject({ ok: false, bOnly: 1, missing: 1 });
    expect(extra.bOnlyKeys).toEqual(['103:kc-1a:kc-1a.c1']);
    expect(extra.bOnlyCandidates).toEqual([expect.objectContaining({ messageId: 103 })]);

    const invalid = compareTransferJudgeOutputs([a], [{ ...baseProposal, messageId: undefined }]);
    expect(invalid).toMatchObject({ ok: false, bInvalid: 1, missing: 1 });
  });

  it('B 与 A 一致 → judgeShadow.agreement=agree；A 照常 independent/gateEligible', async () => {
    const shadowJudge = shadowOk([{ ...baseProposal }]);
    const result = await emitTransferEvidenceForSession({ session: { ...session, id: 'sess-tr-shadow-agree' }, context: verifiedContext, messages, enabled: true, judge: judgeOf(), shadowJudge });
    expect(result).toMatchObject({ written: 1, active: 1, shadow: { enabled: true, ok: true, model: B_MODEL, agree: 1, disagree: 0, missing: 0, bOnly: 0, bInvalid: 0 } });
    expect(shadowJudge).toHaveBeenCalledTimes(1);
    const payload = JSON.parse([...evidenceRows.values()][0].payload);
    expect(payload).toMatchObject({ status: 'active', independence: 'open_invite', independent: true, gateEligible: true });
    expect(payload.judge.kind).toBe('single');
    expect(payload.judgeShadow).toMatchObject({ version: 'transfer-judge-shadow-v1', model: B_MODEL, ok: true, agreement: 'agree', quoteMatches: true, fieldConflicts: [] });
    expect(payload.judgeShadow.bCandidate).toMatchObject({ level: 'far', independence: 'open_invite', correct: true });
  });

  it('B 判 cued 而 A 判 open_invite → agreement=disagree，但 A 的 active/independent/gateEligible 不变（影子不改资格）', async () => {
    const shadowJudge = shadowOk([{ ...baseProposal, independence: 'cued' }]);
    const result = await emitTransferEvidenceForSession({ session: { ...session, id: 'sess-tr-shadow-disagree' }, context: verifiedContext, messages, enabled: true, judge: judgeOf(), shadowJudge });
    expect(result).toMatchObject({ written: 1, active: 1, shadow: { ok: true, agree: 0, disagree: 1, missing: 0 } });
    const payload = JSON.parse([...evidenceRows.values()][0].payload);
    expect(payload).toMatchObject({ status: 'active', independence: 'open_invite', independent: true, gateEligible: true });
    expect(payload.judge.independence).toBe('open_invite');
    expect(payload.judgeShadow).toMatchObject({ agreement: 'disagree', fieldConflicts: ['independence'] });
    expect(payload.judgeShadow.bCandidate.independence).toBe('cued');
  });

  it('B 抛错/超时 → 影子失败不阻断 A：A 照常写行，judgeShadow.ok=false/agreement=unavailable', async () => {
    const shadowJudge = jest.fn(async () => { throw new Error('B_DOWN'); });
    const result = await emitTransferEvidenceForSession({ session: { ...session, id: 'sess-tr-shadow-fail' }, context: verifiedContext, messages, enabled: true, judge: judgeOf(), shadowJudge, shadowModel: 'b-fallback' });
    expect(result).toMatchObject({ written: 1, active: 1, shadow: { enabled: true, ok: false, model: 'b-fallback', error: 'B_DOWN' } });
    const payload = JSON.parse([...evidenceRows.values()][0].payload);
    expect(payload).toMatchObject({ status: 'active', independence: 'open_invite', independent: true, gateEligible: true });
    expect(payload.judgeShadow).toMatchObject({ ok: false, model: 'b-fallback', agreement: 'unavailable', error: 'B_DOWN' });
  });

  it('未启用 shadow 时不调 B、不写 judgeShadow、result 无 shadow', async () => {
    const shadowJudge = jest.fn();
    const result = await emitTransferEvidenceForSession({ session: { ...session, id: 'sess-tr-shadow-off' }, context: verifiedContext, messages, enabled: true, judge: judgeOf(), shadow: false, shadowJudge });
    expect(shadowJudge).not.toHaveBeenCalled();
    expect(result.shadow).toBeUndefined();
    expect(JSON.parse([...evidenceRows.values()][0].payload).judgeShadow).toBeUndefined();
  });
});
