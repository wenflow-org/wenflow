/**
 * log-triage.service 单测：决策调用/DB 全注入，不触网。
 * 口径来源=T5 补测（78 例一致率 100%）：只对 errorCategory 空的失败行、签名去重、
 * unclear/非法答案不写、fail-open。
 */
import {
  triageUnclassifiedFailures,
  triageSignatureKey,
  triageStateOf,
  resetTriageThrottleForTests,
  type TriageDeps,
  type TriageScanRow,
} from '../log-triage.service';
import { TRIAGE_CATEGORIES } from '../failure-classification';

jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const row = (over: Partial<TriageScanRow> = {}): TriageScanRow => ({
  id: 'log-1',
  agentId: 'path-planning',
  executionLayer: 'skill',
  model: 'dsv4.1',
  durationMs: 1200,
  statusCode: null,
  attemptCount: 3,
  maxAttempts: 3,
  errorCode: 'RETRY_BUDGET_EXHAUSTED',
  error: 'all attempts failed with 429',
  ...over,
});

const makeDb = (rows: TriageScanRow[]) => ({
  agent_call_logs: {
    findMany: jest.fn().mockResolvedValue(rows),
    updateMany: jest.fn().mockImplementation((params: { where: { id: { in: string[] } } }) => ({ count: params.where.id.in.length })),
  },
});

const decideOk = (choice: string) => jest.fn().mockResolvedValue({
  model: 'jev-1.14.0',
  answers: { triage: { type: 'choice', choice } },
  provider: 'custom',
  attempts: ['custom'],
  latencyMs: 10,
});

beforeEach(() => {
  resetTriageThrottleForTests();
  process.env.LOG_TRIAGE_DISABLED = '';
  process.env.DECISION_CUSTOM_URL = 'https://gateway.example/v1/systemone';
});
afterEach(() => {
  delete process.env.DECISION_CUSTOM_URL;
});

describe('triageSignatureKey / triageStateOf', () => {
  it('同签名=错误码+归一文本前 400 字', () => {
    const a = triageSignatureKey(row());
    const b = triageSignatureKey(row({ id: 'log-2', error: 'all\nattempts  failed with 429' }));
    const c = triageSignatureKey(row({ error: 'different failure' }));
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it('state 不喂 errorCategory/success（考题答案不进题面）', () => {
    const state = triageStateOf(row());
    expect(JSON.stringify(state)).not.toContain('errorCategory');
    expect(JSON.stringify(state)).not.toContain('success');
    expect(state).toMatchObject({ 错误码: 'RETRY_BUDGET_EXHAUSTED', 已尝试次数: 3 });
  });
});

describe('triageUnclassifiedFailures', () => {
  it('签名去重：同签名多行只调一次模型并批量回写', async () => {
    const rows = [row(), row({ id: 'log-2' }), row({ id: 'log-3', errorCode: 'OTHER', error: 'x' })];
    const db = makeDb(rows);
    const decideImpl = decideOk('rate_limit');
    const outcome = await triageUnclassifiedFailures({}, { decideImpl: decideImpl as unknown as TriageDeps['decideImpl'], db: db as unknown as TriageDeps['db'] });
    expect(decideImpl).toHaveBeenCalledTimes(2);
    expect(db.agent_call_logs.updateMany).toHaveBeenCalledTimes(2);
    expect(outcome.signaturesTriaged).toBe(2);
    expect(outcome.rowsUpdated).toBe(3);
  });

  it('unclear/非法答案不写（行保持 internal），fail-open 不抛', async () => {
    const db = makeDb([row()]);
    const outcome = await triageUnclassifiedFailures({}, { decideImpl: decideOk('unclear') as unknown as TriageDeps['decideImpl'], db: db as unknown as TriageDeps['db'] });
    expect(db.agent_call_logs.updateMany).not.toHaveBeenCalled();
    expect(outcome.unclearSignatures).toBe(1);
    expect(outcome.rowsUpdated).toBe(0);
  });

  it('模型调用失败只计 failed，不阻断其余签名', async () => {
    const rows = [row(), row({ id: 'log-2', errorCode: 'PROTO', error: 'invalid json' })];
    const db = makeDb(rows);
    const decideImpl = jest.fn()
      .mockRejectedValueOnce(new Error('gateway 502'))
      .mockResolvedValueOnce({ model: 'jev-1.14.0', answers: { triage: { type: 'choice', choice: 'protocol' } }, provider: 'custom', attempts: ['custom'], latencyMs: 5 });
    const outcome = await triageUnclassifiedFailures({}, { decideImpl: decideImpl as unknown as TriageDeps['decideImpl'], db: db as unknown as TriageDeps['db'] });
    expect(outcome.failedSignatures).toBe(1);
    expect(outcome.signaturesTriaged).toBe(1);
    expect(db.agent_call_logs.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ triageCategory: 'protocol', triageSource: 'decision' }),
    }));
  });

  it('高频签名优先（一次调用覆盖最多行）', async () => {
    const rows = [
      row({ id: 'rare-1', errorCode: 'RARE', error: 'rare one' }),
      ...Array.from({ length: 5 }, (_, i) => row({ id: `common-${i}` })),
    ];
    const db = makeDb(rows);
    const decideImpl = jest.fn().mockResolvedValue({
      model: 'jev-1.14.0', answers: { triage: { type: 'choice', choice: 'rate_limit' } }, provider: 'custom', attempts: ['custom'], latencyMs: 5,
    });
    await triageUnclassifiedFailures({ maxSignatures: 1 }, { decideImpl: decideImpl as unknown as TriageDeps['decideImpl'], db: db as unknown as TriageDeps['db'] });
    expect(decideImpl).toHaveBeenCalledTimes(1);
    const updateWhere = db.agent_call_logs.updateMany.mock.calls[0][0];
    expect(updateWhere.where.id.in).toHaveLength(5);
  });

  it('TRIAGE_CATEGORIES 覆盖决策模型词表（11 类，GatewayFailureCategory 同源）', () => {
    expect(TRIAGE_CATEGORIES).toContain('provider_http');
    expect(TRIAGE_CATEGORIES).toContain('protocol');
    expect(TRIAGE_CATEGORIES).toHaveLength(11);
  });
});
