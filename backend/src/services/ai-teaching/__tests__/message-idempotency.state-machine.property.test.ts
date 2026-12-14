/**
 * 教学写操作幂等账本状态机性质测试（fast-check）
 *
 * 幂等账本是「客户端重试不重复扣费、不重复追加消息、不混用不同请求体」的核心协议。
 * 历史缺陷与反例：
 *  - 此前 `takeover` 的 `updateMany` 只检查 `status: 'processing'` 而未带 `updatedAt` CAS：
 *    两个并发重试同时观察到僵死 `processing` 行时，双方 `updateMany` 都会命中 `count: 1`
 *    并双双返回 `{ kind: 'reserved' }`，导致同一轮教学被跑两遍。
 *
 * 这里用内存事务表 + `fc.asyncModelRun` 验证：
 *  - 请求指纹对任意嵌套对象键序无关，且不同 kind 指纹不同；
 *  - 状态机任意命令序列（Reserve / Complete / Fail / AdvanceTime）满足：
 *    1) 不同 requestHash 恒抛 TeachingIdempotencyConflictError 且不改账本状态；
 *    2) completed 是吸收态，重放返回精确的 result / revision / operationKind；
 *    3) TTL 内 processing 恒抛 TeachingMessageInFlightError；
 *    4) failed 或超 TTL 的 processing 允许同 key 接管并清空旧结果；
 *  - 并发僵死接管竞态测试：两路并发同时看到同一僵死行，严格只有 1 路拿到 reserved，另 1 路 409 in-flight。
 */
import fc from 'fast-check';

interface LedgerRow {
  id: string;
  sessionId: string;
  idempotencyKey: string;
  kind: string;
  requestHash: string;
  status: string;
  resultJson: string | null;
  revision: number | null;
  errorCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const table = new Map<string, LedgerRow>();
let findHook: (() => Promise<void>) | null = null;

function rowKey(sessionId: string, idempotencyKey: string): string {
  return `${sessionId}::${idempotencyKey}`;
}

function matchesWhere(row: LedgerRow, where: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(where)) {
    const actual = row[k as keyof LedgerRow];
    if (v instanceof Date && actual instanceof Date) {
      if (v.getTime() !== actual.getTime()) return false;
    } else if (actual !== v) {
      return false;
    }
  }
  return true;
}

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    teaching_message_operations: {
      findUnique: async (args: { where: { sessionId_idempotencyKey: { sessionId: string; idempotencyKey: string } } }) => {
        const { sessionId, idempotencyKey } = args.where.sessionId_idempotencyKey;
        const found = table.get(rowKey(sessionId, idempotencyKey));
        if (findHook) await findHook();
        return found ? { ...found } : null;
      },
      create: async (args: { data: LedgerRow }) => {
        const key = rowKey(args.data.sessionId, args.data.idempotencyKey);
        if (table.has(key)) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        table.set(key, { ...args.data });
        return { ...args.data };
      },
      updateMany: async (args: { where: Record<string, unknown>; data: Partial<LedgerRow> }) => {
        let count = 0;
        for (const [k, row] of table.entries()) {
          if (matchesWhere(row, args.where)) {
            table.set(k, { ...row, ...args.data });
            count += 1;
          }
        }
        return { count };
      },
    },
  },
}));

import {
  completeTeachingOperation,
  DEFAULT_INFLIGHT_TTL_MS,
  failTeachingOperation,
  reserveTeachingOperation,
  TeachingIdempotencyConflictError,
  TeachingMessageInFlightError,
  teachingOperationRequestHash,
} from '../TeachingMessageIdempotencyService';

interface ModelState {
  phase: 'absent' | 'processing' | 'completed' | 'failed';
  requestHash: string | null;
  kind: string | null;
  result: Record<string, unknown> | null;
  revision: number | null;
  updatedAtMs: number;
}

interface RealHandle {
  sessionId: string;
  idempotencyKey: string;
  nowMs: number;
  setNow: (ms: number) => void;
}

function permuteKeys(obj: Record<string, unknown>, reverse: boolean): Record<string, unknown> {
  const keys = Object.keys(obj);
  const ordered = reverse ? [...keys].reverse() : keys;
  const out: Record<string, unknown> = {};
  for (const k of ordered) {
    const v = obj[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = permuteKeys(v as Record<string, unknown>, reverse);
    } else {
      out[k] = v;
    }
  }
  return out;
}

describe('TeachingMessageIdempotencyService · 状态机与竞态性质', () => {
  afterEach(() => {
    findHook = null;
    jest.restoreAllMocks();
  });

  it('teachingOperationRequestHash 对嵌套对象键序无关，且不同 kind 产生不同指纹', () => {
    fc.assert(
      fc.property(
        fc.dictionary(
          fc.array(fc.constantFrom('a', 'b', 'c', 'd'), { minLength: 1, maxLength: 4 }).map((c) => c.join('')),
          fc.oneof(fc.integer(), fc.string(), fc.boolean()),
          { minKeys: 1, maxKeys: 6 },
        ),
        fc.array(fc.constantFrom('x', 'y', 'z'), { minLength: 1, maxLength: 4 }).map((c) => c.join('')),
        (payload, nestedKey) => {
          const obj = { ...payload, [nestedKey]: payload };
          const rev = permuteKeys(obj, true);
          expect(teachingOperationRequestHash('message', obj)).toBe(
            teachingOperationRequestHash('message', rev),
          );
          expect(teachingOperationRequestHash('message', obj)).not.toBe(
            teachingOperationRequestHash('resume-continue', obj),
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  it('状态机随机命令序列与抽象模型完全等价（asyncModelRun）', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.record({ type: fc.constant('reserve' as const), hashIdx: fc.integer({ min: 0, max: 1 }), kind: fc.constantFrom('message', 'resume-continue') }),
            fc.record({ type: fc.constant('complete' as const), revision: fc.integer({ min: 1, max: 100 }), token: fc.integer({ min: 1, max: 9999 }) }),
            fc.record({ type: fc.constant('fail' as const) }),
            fc.record({ type: fc.constant('advance' as const), deltaMs: fc.integer({ min: 1000, max: DEFAULT_INFLIGHT_TTL_MS + 60_000 }) }),
          ),
          { minLength: 1, maxLength: 20 },
        ),
        async (ops) => {
          table.clear();
          let clockMs = Date.UTC(2026, 11, 6, 0, 0, 0);
          jest.spyOn(Date, 'now').mockImplementation(() => clockMs);

          // 固定 Date 构造时间戳与 clockMs 同步，确保 updatedAt 与 TTL 判定一致。
          // spyOn(global,'Date') 的类型按可调用签名描述构造器（无 now / mockRestore 细节），
          // 实现体与句柄形状在这里就地收敛。
          const RealDate = Date;
          const dateSpy = jest.spyOn(global, 'Date').mockImplementation(((...args: unknown[]) => {
            if (args.length === 0) return new RealDate(clockMs);
            return new (RealDate as unknown as { new (...a: unknown[]): Date })(...args);
          }) as unknown as (value: string | number | Date) => Date) as unknown as {
            now: () => number;
            mockRestore: () => void;
          };
          dateSpy.now = () => clockMs;

          const model: ModelState = {
            phase: 'absent',
            requestHash: null,
            kind: null,
            result: null,
            revision: null,
            updatedAtMs: clockMs,
          };
          const real: RealHandle = {
            sessionId: 'sess-pbt',
            idempotencyKey: 'key-pbt',
            nowMs: clockMs,
            setNow: (ms: number) => {
              clockMs = ms;
              real.nowMs = ms;
            },
          };

          const hashes = ['hash-alpha', 'hash-beta'];

          type Cmd = fc.AsyncCommand<ModelState, RealHandle>;
          const commands: Cmd[] = ops.map((op) => {
            if (op.type === 'advance') {
              return {
                check: () => true,
                run: async (_m, r) => {
                  const next = r.nowMs + op.deltaMs;
                  r.setNow(next);
                },
                toString: () => `advance(${op.deltaMs})`,
              };
            }
            if (op.type === 'complete') {
              return {
                check: () => true,
                run: async (m, r) => {
                  const result = { ok: true, token: op.token };
                  await completeTeachingOperation({
                    sessionId: r.sessionId,
                    idempotencyKey: r.idempotencyKey,
                    result,
                    revision: op.revision,
                  });
                  if (m.phase === 'processing') {
                    m.phase = 'completed';
                    m.result = result;
                    m.revision = op.revision;
                    m.updatedAtMs = r.nowMs;
                  }
                },
                toString: () => `complete(rev=${op.revision})`,
              };
            }
            if (op.type === 'fail') {
              return {
                check: () => true,
                run: async (m, r) => {
                  await failTeachingOperation({
                    sessionId: r.sessionId,
                    idempotencyKey: r.idempotencyKey,
                    errorCode: 'ERR_TEST',
                  });
                  if (m.phase === 'processing') {
                    m.phase = 'failed';
                    m.updatedAtMs = r.nowMs;
                  }
                },
                toString: () => 'fail()',
              };
            }
            const reqHash = hashes[op.hashIdx];
            return {
              check: () => true,
              run: async (m, r) => {
                const input = {
                  sessionId: r.sessionId,
                  idempotencyKey: r.idempotencyKey,
                  kind: op.kind,
                  requestHash: reqHash,
                };
                if (m.phase === 'absent') {
                  const res = await reserveTeachingOperation(input);
                  expect(res).toMatchObject({ kind: 'reserved' });
                  m.phase = 'processing';
                  m.requestHash = reqHash;
                  m.kind = op.kind;
                  m.updatedAtMs = r.nowMs;
                  return;
                }
                if (m.requestHash !== reqHash) {
                  await expect(reserveTeachingOperation(input)).rejects.toBeInstanceOf(
                    TeachingIdempotencyConflictError,
                  );
                  return;
                }
                if (m.phase === 'completed') {
                  const res = await reserveTeachingOperation(input);
                  expect(res).toEqual({
                    kind: 'replay',
                    result: m.result,
                    revision: m.revision,
                    operationKind: m.kind,
                  });
                  return;
                }
                const stale = r.nowMs - m.updatedAtMs > DEFAULT_INFLIGHT_TTL_MS;
                if (m.phase === 'processing' && !stale) {
                  await expect(reserveTeachingOperation(input)).rejects.toBeInstanceOf(
                    TeachingMessageInFlightError,
                  );
                  return;
                }
                // failed or stale processing -> takeover
                const res = await reserveTeachingOperation(input);
                expect(res).toMatchObject({ kind: 'reserved' });
                m.phase = 'processing';
                m.result = null;
                m.revision = null;
                m.updatedAtMs = r.nowMs;
              },
              toString: () => `reserve(${reqHash})`,
            };
          });

          try {
            await fc.asyncModelRun(() => ({ model, real }), commands);
          } finally {
            dateSpy.mockRestore();
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  it('并发僵死接管竞态（CAS 反例回归）：两路同时观察到超时行，严格只有一路拿到 reserved', async () => {
    table.clear();
    const staleAt = new Date(Date.now() - DEFAULT_INFLIGHT_TTL_MS - 60_000);
    table.set(rowKey('sess-race', 'key-race'), {
      id: 'row-1',
      sessionId: 'sess-race',
      idempotencyKey: 'key-race',
      kind: 'message',
      requestHash: 'hash-same',
      status: 'processing',
      resultJson: null,
      revision: null,
      errorCode: null,
      createdAt: staleAt,
      updatedAt: staleAt,
    });

    // 强制两路并发都在 findUnique 之后交错再进入 takeover updateMany
    let barrierCount = 0;
    let releaseBarrier: (() => void) | null = null;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    findHook = async () => {
      barrierCount += 1;
      if (barrierCount === 2 && releaseBarrier) {
        releaseBarrier();
        findHook = null;
      } else if (barrierCount < 2) {
        await barrier;
      }
    };

    const req = {
      sessionId: 'sess-race',
      idempotencyKey: 'key-race',
      kind: 'message',
      requestHash: 'hash-same',
    };

    const outcomes = await Promise.allSettled([
      reserveTeachingOperation(req),
      reserveTeachingOperation(req),
    ]);

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect((fulfilled[0] as PromiseFulfilledResult<{ kind: string }>).value).toMatchObject({ kind: 'reserved' });
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(TeachingMessageInFlightError);
  });
});
