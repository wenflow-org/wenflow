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
  buildTransferCriteriaByKc,
  emitTransferEvidenceForSession,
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
