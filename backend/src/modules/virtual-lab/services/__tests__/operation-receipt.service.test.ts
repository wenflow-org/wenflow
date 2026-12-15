/**
 * 持久化请求回执（2026-11-21）：同 key 回放 / 不同请求 409 / 在途 409 / stale 接管。
 * 用内存表替代 Prisma，覆盖批量推进与 assisted advance-day 共用的账本语义。
 */
type Row = Record<string, unknown>;

const rows = new Map<string, Row>();

function composite(scope: string, scopeId: string, kind: string, requestKey: string): string {
  return `${scope}\u0000${scopeId}\u0000${kind}\u0000${requestKey}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function fromWhere(where: unknown): string | null {
  if (!isRecord(where)) return null;
  const nested = where.scope_scopeId_kind_requestKey as { scope: string; scopeId: string; kind: string; requestKey: string } | null | undefined;
  if (nested) return composite(nested.scope, nested.scopeId, nested.kind, nested.requestKey);
  if (where.scope && where.scopeId && where.kind && where.requestKey) {
    return composite(
      where.scope as string,
      where.scopeId as string,
      where.kind as string,
      where.requestKey as string,
    );
  }
  return null;
}

function matches(row: Row, where: unknown): boolean {
  for (const [key, value] of Object.entries((where || {}) as Record<string, unknown>)) {
    if (key === 'scope_scopeId_kind_requestKey') continue;
    if (key === 'updatedAt') {
      if (value instanceof Date) {
        if (new Date(row.updatedAt as string | number | Date).getTime() !== value.getTime()) return false;
      } else if (isRecord(value) && 'lt' in value) {
        if (!(new Date(row.updatedAt as string | number | Date) < new Date(value.lt as string | number | Date))) return false;
      }
      continue;
    }
    if (isRecord(value) && 'in' in value) {
      const list = value.in as { includes(candidate: unknown): boolean };
      if (!list.includes(row[key])) return false;
      continue;
    }
    if (row[key] !== value) return false;
  }
  return true;
}

interface ReceiptData {
  scope: string;
  scopeId: string;
  kind: string;
  requestKey: string;
  [key: string]: unknown;
}

const mockFindUnique: jest.Mock = jest.fn(async ({ where }: { where: unknown }) => {
  const key = fromWhere(where);
  return key ? rows.get(key) ?? null : null;
});

const mockCreate: jest.Mock = jest.fn(async ({ data }: { data: ReceiptData }) => {
  const key = composite(data.scope, data.scopeId, data.kind, data.requestKey);
  if (rows.has(key)) throw Object.assign(new Error('unique constraint'), { code: 'P2002' });
  const row = { ...data };
  rows.set(key, row);
  return row;
});

const mockUpdateMany: jest.Mock = jest.fn(async ({ where, data }: { where: unknown; data: Record<string, unknown> }) => {
  let count = 0;
  for (const row of rows.values()) {
    if (!matches(row, where)) continue;
    Object.assign(row, data);
    count += 1;
  }
  return { count };
});

jest.mock('../../../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_operation_receipts: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      create: (...args: unknown[]) => mockCreate(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
  },
}));

import {
  completeOperationReceipt,
  failOperationReceipt,
  failOrphanedProcessingReceipts,
  operationReceiptRequestHash,
  OperationReceiptInFlightError,
  OperationReceiptKeyInvalidError,
  OperationReceiptKeyReusedError,
  OperationReceiptKeyTooLongError,
  reserveOperationReceipt,
  takeoverOperationReceipt,
} from '../operation-receipt.service';

const KEY = { scope: 'assisted-session', scopeId: 's1', kind: 'advance-day', requestKey: 'k1' };

beforeEach(() => {
  rows.clear();
  jest.clearAllMocks();
});

describe('operation receipt：占位/回放/冲突', () => {
  it('首次 reserved；完成后同 key 同请求回放结果', async () => {
    const first = await reserveOperationReceipt({ ...KEY, request: { days: 1, runTasks: true } });
    expect(first.kind).toBe('reserved');
    await completeOperationReceipt({ ...KEY, result: { advancedDayIndexes: [2], reused: false } });
    const second = await reserveOperationReceipt({ ...KEY, request: { days: 1, runTasks: true } });
    expect(second).toEqual({ kind: 'replay', result: { advancedDayIndexes: [2], reused: false } });
  });

  it('同 key 不同请求 → 409 冲突，不回放上一请求结果', async () => {
    await reserveOperationReceipt({ ...KEY, request: { days: 1, runTasks: true } });
    await completeOperationReceipt({ ...KEY, result: { ok: true } });
    await expect(
      reserveOperationReceipt({ ...KEY, request: { days: 2, runTasks: false } }),
    ).rejects.toBeInstanceOf(OperationReceiptKeyReusedError);
  });

  it('processing 且在途 TTL 内 → in_flight（由路由层映射为 409）', async () => {
    await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    const second = await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    expect(second.kind).toBe('in_flight');
    expect(OperationReceiptInFlightError).toBeTruthy();
  });

  it('请求指纹与键顺序无关（规范化 JSON）', () => {
    expect(operationReceiptRequestHash({ a: 1, b: { c: 2, d: 3 } }))
      .toBe(operationReceiptRequestHash({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('空键/超长键 → 400', async () => {
    await expect(reserveOperationReceipt({ ...KEY, requestKey: '', request: {} }))
      .rejects.toBeInstanceOf(OperationReceiptKeyInvalidError);
    await expect(reserveOperationReceipt({ ...KEY, requestKey: 'x'.repeat(129), request: {} }))
      .rejects.toBeInstanceOf(OperationReceiptKeyTooLongError);
  });
});

describe('operation receipt：stale 对账与接管', () => {
  it('stale processing 返回旧 context，接管后可重跑并成功收尾', async () => {
    await reserveOperationReceipt({
      ...KEY,
      request: { days: 1 },
      context: { preDayIndex: 1, plannedIndexes: [2] },
    });
    const stored = rows.get(composite(KEY.scope, KEY.scopeId, KEY.kind, KEY.requestKey))!;
    stored.updatedAt = new Date(Date.now() - 60 * 60 * 1000); // 1h 前 → 超 stale TTL

    const stale = await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    expect(stale.kind).toBe('stale');
    if (stale.kind !== 'stale') throw new Error('expected stale');
    expect(stale.context).toEqual({ preDayIndex: 1, plannedIndexes: [2] });

    const taken = await takeoverOperationReceipt({
      ...KEY,
      previousStatus: stale.previousStatus,
      expectedUpdatedAt: stale.updatedAt,
      context: { preDayIndex: 1, plannedIndexes: [2], resumed: true },
    });
    expect(taken).toBe(true);

    const afterTakeover = rows.get(composite(KEY.scope, KEY.scopeId, KEY.kind, KEY.requestKey))!;
    expect(afterTakeover.status).toBe('processing');
    expect(afterTakeover.resultJson).toBeNull();

    await completeOperationReceipt({ ...KEY, result: { advancedDayIndexes: [2] } });
    const replay = await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    expect(replay).toEqual({ kind: 'replay', result: { advancedDayIndexes: [2] } });
  });

  it('失败回执允许同 key 重试（stale → takeover → completed）', async () => {
    await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    await failOperationReceipt({ ...KEY, error: new Error('boom') });
    const stored = rows.get(composite(KEY.scope, KEY.scopeId, KEY.kind, KEY.requestKey))!;
    expect(stored.status).toBe('failed');

    const stale = await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    expect(stale.kind).toBe('stale');
    if (stale.kind !== 'stale') throw new Error('expected stale');
    expect(await takeoverOperationReceipt({
      ...KEY,
      previousStatus: stale.previousStatus,
      expectedUpdatedAt: stale.updatedAt,
    })).toBe(true);
    await completeOperationReceipt({ ...KEY, result: { ok: true } });
    expect((await reserveOperationReceipt({ ...KEY, request: { days: 1 } })).kind).toBe('replay');
  });

  it('接管时旧状态已被并发请求改变 → 返回 false（不抢别人的处理权）', async () => {
    await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    const stored = rows.get(composite(KEY.scope, KEY.scopeId, KEY.kind, KEY.requestKey))!;
    stored.updatedAt = new Date(Date.now() - 60 * 60 * 1000);
    const stale = await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    if (stale.kind !== 'stale') throw new Error('expected stale');
    stored.status = 'completed';
    expect(await takeoverOperationReceipt({
      ...KEY,
      previousStatus: stale.previousStatus,
      expectedUpdatedAt: stale.updatedAt,
    })).toBe(false);
  });
});

/**
 * 启动清理（2026-12-10）：进程被 kill 时收据停在 processing，同 key 请求会被 409
 * 挡住直到 15 分钟 TTL 过期（实测重启后虚拟学习者干等约 8 分钟）。启动时统一释放。
 */
describe('启动清理：进程重启遗留的在途收据', () => {
  const ORIGINAL_FLAG = process.env.WENFLOW_ALLOW_MULTI_INSTANCE;

  afterEach(() => {
    if (ORIGINAL_FLAG === undefined) delete process.env.WENFLOW_ALLOW_MULTI_INSTANCE;
    else process.env.WENFLOW_ALLOW_MULTI_INSTANCE = ORIGINAL_FLAG;
  });

  it('把遗留 processing 收据置为 failed，随后同 key 可直接重试（不再 409）', async () => {
    // 上一进程占位后被杀：收据停在 processing，没有 complete/fail
    await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    const stored = rows.get(composite(KEY.scope, KEY.scopeId, KEY.kind, KEY.requestKey))!;
    expect(stored.status).toBe('processing');

    // 重启后清理前：同 key 仍是 in_flight（这就是用户看到的「会话忙」）
    const before = await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    expect(before.kind).toBe('in_flight');

    delete process.env.WENFLOW_ALLOW_MULTI_INSTANCE;
    const cleared = await failOrphanedProcessingReceipts();
    expect(cleared).toBe(1);
    expect(stored.status).toBe('failed');

    // 清理后：同 key 走 stale 恢复路径（允许对账后接管），不再是 in_flight
    const after = await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    expect(after.kind).toBe('stale');
  });

  it('不误伤已完成的收据', async () => {
    await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    await completeOperationReceipt({ ...KEY, result: { ok: true } });
    delete process.env.WENFLOW_ALLOW_MULTI_INSTANCE;

    expect(await failOrphanedProcessingReceipts()).toBe(0);
    const stored = rows.get(composite(KEY.scope, KEY.scopeId, KEY.kind, KEY.requestKey))!;
    expect(stored.status).toBe('completed');
  });

  it('多实例调试模式下跳过清理（别的实例可能合法持有）', async () => {
    await reserveOperationReceipt({ ...KEY, request: { days: 1 } });
    process.env.WENFLOW_ALLOW_MULTI_INSTANCE = '1';

    expect(await failOrphanedProcessingReceipts()).toBe(0);
    const stored = rows.get(composite(KEY.scope, KEY.scopeId, KEY.kind, KEY.requestKey))!;
    expect(stored.status).toBe('processing');
  });
});
