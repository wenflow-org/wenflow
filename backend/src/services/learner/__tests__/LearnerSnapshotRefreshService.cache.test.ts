/**
 * #176-2 回归 ②/③：快照内存缓存的失效入口与容量上限。
 *
 * 病灶（修复前）：`cache` 是裸 Map + 5 分钟 TTL——没有条数上限、没有主动失效入口
 * （删除只发生在同 key 过期与列表分支顺带清理）。调用方清了画像缓存后，由旧画像
 * 算出的快照仍会在 TTL 内被返回；长跑进程里缓存条目只增不减。
 */
export {}

import { runWithContext } from '../../../core/request-context';

const projectionsFindUnique = jest.fn();
const projectionsUpsert = jest.fn();
const projectionsDeleteMany = jest.fn();
const usersFindUnique = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    users: { findUnique: (...args: unknown[]) => usersFindUnique(...args) },
    learner_projections: {
      findUnique: (...args: unknown[]) => projectionsFindUnique(...args),
      upsert: (...args: unknown[]) => projectionsUpsert(...args),
      deleteMany: (...args: unknown[]) => projectionsDeleteMany(...args),
    },
  },
}));

jest.mock('../LearnerSnapshotService', () => ({
  learnerSnapshotService: { getSnapshot: jest.fn() },
}));

// 用 require 而非 import：避免 import 提升导致 mock 工厂在 jest.fn() 初始化前被求值（TDZ）
const {
  learnerSnapshotRefreshService,
  LEARNER_SNAPSHOT_CACHE_MAX_ENTRIES,
} = require('../LearnerSnapshotRefreshService');
const { learnerSnapshotService } = jest.requireMock('../LearnerSnapshotService');

const serviceInternals = learnerSnapshotRefreshService as unknown as {
  cache: Map<string, unknown>;
};

const snapshotFor = (userId: string) => ({
  snapshotVersion: 'learner-snapshot-v1',
  scope: { userId, mode: 'global' },
  freshness: { generatedAt: new Date().toISOString(), confidence: 0.5 },
});
const snapshotOf = learnerSnapshotService.getSnapshot as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  usersFindUnique.mockResolvedValue({ id: 'u-any' });
  projectionsFindUnique.mockResolvedValue(null);
  projectionsUpsert.mockResolvedValue({});
  projectionsDeleteMany.mockResolvedValue({ count: 0 });
  snapshotOf.mockImplementation(async (input: { userId: string }) => snapshotFor(input.userId));
});

describe('#176-2 invalidate(userId)：清画像缓存时同源失效快照缓存', () => {
  it('invalidate 后下一次 get 必须重算，其他用户的缓存不受影响', async () => {
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-a', scope: 'global' });
    expect(snapshotOf).toHaveBeenCalledTimes(1);

    // 命中缓存：不重算
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-a', scope: 'global' });
    expect(snapshotOf).toHaveBeenCalledTimes(1);

    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-b', scope: 'global' });
    expect(snapshotOf).toHaveBeenCalledTimes(2);

    learnerSnapshotRefreshService.invalidate('u-inv-a');

    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-a', scope: 'global' });
    expect(snapshotOf).toHaveBeenCalledTimes(3);

    // 只清指定用户：u-inv-b 仍在缓存
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-b', scope: 'global' });
    expect(snapshotOf).toHaveBeenCalledTimes(3);
  });

  it('同一用户的多个作用域键一起失效（path / teaching / global）', async () => {
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-multi', pathId: 'p1', scope: 'path' });
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-multi', pathId: 'p1', taskId: 't1', scope: 'teaching' });
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-multi', scope: 'global' });
    expect(snapshotOf).toHaveBeenCalledTimes(3);

    learnerSnapshotRefreshService.invalidate('u-inv-multi');

    await learnerSnapshotRefreshService.getLatest({ userId: 'u-inv-multi', pathId: 'p1', scope: 'path' });
    expect(snapshotOf).toHaveBeenCalledTimes(4);
  });
});

describe('#176-2 缓存条数上限（LRU）', () => {
  it('超过上限按最久未用淘汰，最近的仍在缓存', async () => {
    const total = LEARNER_SNAPSHOT_CACHE_MAX_ENTRIES + 10;
    for (let i = 0; i < total; i += 1) {
      await learnerSnapshotRefreshService.getLatest({ userId: `u-lru-${i}`, scope: 'global' });
    }
    expect(serviceInternals.cache.size).toBe(LEARNER_SNAPSHOT_CACHE_MAX_ENTRIES);

    const callsBefore = snapshotOf.mock.calls.length;
    // 最久未用的 u-lru-0 已被淘汰 → 再取要重算
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-lru-0', scope: 'global' });
    expect(snapshotOf.mock.calls.length).toBe(callsBefore + 1);
    // 最近写入的仍在缓存 → 不重算
    await learnerSnapshotRefreshService.getLatest({ userId: `u-lru-${total - 1}`, scope: 'global' });
    expect(snapshotOf.mock.calls.length).toBe(callsBefore + 1);
  }, 60000);
});

describe('#176-2 复核：invalidate 必须管住持久化投影（只删内存键＝空转）', () => {
  /** 一行「失效前落地」的持久化投影：仍在 10 分钟窗口内，但早于 invalidate */
  const persistedRow = (snapshot: unknown, ageMs: number) => ({
    projectionKey: 'unused',
    payload: JSON.stringify(snapshot),
    lastEventId: 'evt-1',
    generatedAt: new Date(Date.now() - ageMs),
  });

  it('invalidate 后不得读回窗口内、失效前落地的持久化载荷', async () => {
    projectionsFindUnique.mockResolvedValue(persistedRow({ ...snapshotFor('u-wm-a'), marker: 'old-profile' }, 30_000));

    learnerSnapshotRefreshService.invalidate('u-wm-a');
    const got = (await learnerSnapshotRefreshService.getLatest({ userId: 'u-wm-a', scope: 'global' })) as unknown as { marker?: unknown };

    expect(got.marker).toBeUndefined();
    expect(snapshotOf).toHaveBeenCalledTimes(1);
  });

  it('未失效时仍走持久化窗口（水位不能把缓存打穿）', async () => {
    projectionsFindUnique.mockResolvedValue(persistedRow({ ...snapshotFor('u-wm-b'), marker: 'persisted' }, 30_000));

    const got = (await learnerSnapshotRefreshService.getLatest({ userId: 'u-wm-b', scope: 'global' })) as unknown as { marker?: unknown };

    expect(got.marker).toBe('persisted');
    expect(snapshotOf).not.toHaveBeenCalled();
  });

  it('refresh 的事件去重也不能绕过水位（画像变更不产生事件 id）', async () => {
    projectionsFindUnique.mockResolvedValue(persistedRow({ ...snapshotFor('u-wm-c'), marker: 'old-profile' }, 30_000));

    learnerSnapshotRefreshService.invalidate('u-wm-c');
    const got = (await learnerSnapshotRefreshService.refresh({
      userId: 'u-wm-c',
      scope: 'global',
      lastEventId: 'evt-1',
    })) as unknown as { marker?: unknown };

    expect(got.marker).toBeUndefined();
    expect(snapshotOf).toHaveBeenCalledTimes(1);
  });

  it('invalidate 之后同一用户重算出的新快照可以正常复用（水位只挡失效前的）', async () => {
    projectionsFindUnique.mockResolvedValue(null);

    learnerSnapshotRefreshService.invalidate('u-wm-d');
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-wm-d', scope: 'global' });
    await learnerSnapshotRefreshService.getLatest({ userId: 'u-wm-d', scope: 'global' });

    expect(snapshotOf).toHaveBeenCalledTimes(1);
  });

  /**
   * 复核残留 1：水位只活在进程里。持久化投影的 10 / 60 分钟窗口不随进程消失，
   * 进程在窗口内重启后旧画像那行会被重新采用。修法是把失效落到持久层——作废该用户的快照投影行。
   *
   * 2026-12-06 收窄：评审投影 `profile-state-review-v1` 移出白名单。它由 LLM 诊断产出、读路径从不重建，
   * 只有课末与任务完成才刷新；而 invalidate 由每条学习事件触发，此前诊断刚写完就被后续事件删掉，
   * 课堂读到的诊断洞察恒为空。它不是缓存，不能按缓存作废。
   */
  it('invalidate 只作废「派生自画像的缓存族」，不动额度/信念/审计等账本行，也不删诊断评审（复核误删）', async () => {
    learnerSnapshotRefreshService.invalidate('u-drop-1');

    expect(projectionsDeleteMany).toHaveBeenCalledTimes(1);
    const arg = projectionsDeleteMany.mock.calls[0][0];
    expect(arg.where.userId).toBe('u-drop-1');
    // 白名单：只有快照一族；绝不能是裸 { userId }（那会连当日复习额度、BKT 信念、归并审计一起删）
    expect(arg.where.OR).toEqual([
      { projectionKey: { startsWith: 'learner-snapshot-v1:' } },
    ]);
  });

  it('refresh 在飞期间发生 invalidate → 不把旧画像拼出的结果写回投影（复核残留 3）', async () => {
    let release: (value: unknown) => void = () => {};
    const gate = new Promise((resolve) => { release = resolve; });
    snapshotOf.mockImplementation(async (input: { userId: string }) => {
      await gate;
      return snapshotFor(input.userId);
    });

    const pending = learnerSnapshotRefreshService.refresh({ userId: 'u-race', scope: 'global' });
    // 保证 invalidate 落在 refresh 起跑之后的毫秒（守卫用严格 >）
    await new Promise((resolve) => setTimeout(resolve, 3));
    learnerSnapshotRefreshService.invalidate('u-race');
    release(null);
    const snapshot = await pending;

    expect(snapshot).toBeDefined();
    expect(projectionsUpsert).not.toHaveBeenCalled();
    // 也没进内存缓存：下一次读会重建
    expect(serviceInternals.cache.has(
      ['learner-snapshot-v1', 'u-race', 'global', 'global', 'none', 'none'].join(':'),
    )).toBe(false);
  });

  // P2-3：invalidate 的持久化删除是异步的（fire-and-forget）。invalidate 后立刻 refresh
  // 时，旧实现会先 upsert 新投影、更早发出的 deleteMany 后落地把新行删掉。修复：同一用户的
  // 删除与 upsert 串行，refresh 必须等前面排队的删除完成再写。
  it('invalidate 的删除未完成时 refresh 的 upsert 排队等待，删除后写入的新投影不被抹掉（P2-3）', async () => {
    let releaseDelete: (value: unknown) => void = () => {};
    const rows = new Map<string, string>();
    projectionsDeleteMany.mockImplementation(() => new Promise((resolve) => {
      releaseDelete = () => { rows.clear(); resolve({ count: 1 }); };
    }));
    projectionsUpsert.mockImplementation(async (args: {
      where: { projectionKey: string };
      create?: { payload?: string };
      update?: { payload?: string };
    }) => {
      rows.set(args.where.projectionKey, args.create?.payload ?? args.update?.payload ?? '');
      return {};
    });

    learnerSnapshotRefreshService.invalidate('u-race-order');
    expect(projectionsDeleteMany).toHaveBeenCalledTimes(1);

    const key = ['learner-snapshot-v1', 'u-race-order', 'global', 'global', 'none', 'none'].join(':');
    const pending = learnerSnapshotRefreshService.refresh({ userId: 'u-race-order', scope: 'global' });
    await new Promise((resolve) => setImmediate(resolve));

    // 删除仍在飞：upsert 不得先落地（否则删除随后把它抹掉）
    expect(projectionsUpsert).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);

    releaseDelete(null);
    await pending;

    expect(projectionsUpsert).toHaveBeenCalledTimes(1);
    expect(rows.has(key)).toBe(true);
    expect(rows.get(key)).toContain('u-race-order');
  });

  it('删除失败只记日志，不阻断排队中的 refresh upsert（队列继续串行）', async () => {
    projectionsDeleteMany.mockRejectedValueOnce(new Error('database is locked'));
    learnerSnapshotRefreshService.invalidate('u-race-fail');
    await learnerSnapshotRefreshService.refresh({ userId: 'u-race-fail', scope: 'global' });
    expect(projectionsUpsert).toHaveBeenCalledTimes(1);
  });

  it('作废持久化失败只记日志，不把失效调用打成异常', async () => {
    projectionsDeleteMany.mockRejectedValue(new Error('database is locked'));

    expect(() => learnerSnapshotRefreshService.invalidate('u-drop-2')).not.toThrow();
    // 让 fire-and-forget 的 catch 落地，避免未处理拒绝污染后续用例
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('invalidate() 不带 userId：清空内存缓存，但不下发全表删除', async () => {
    learnerSnapshotRefreshService.invalidate();

    expect(projectionsDeleteMany).not.toHaveBeenCalled();
  });
});

/**
 * 2026-11-09 画像链路核查：教学开课默认 getLatest 允许 10 分钟陈旧。
 * `maxAgeMs` 用于把「一次课只取一次快照」的场景收紧到分钟级——超过就重算。
 */
describe('maxAgeMs：按调用场景收紧可接受的陈旧度', () => {
  const persistedAt = (ageMs: number) => ({
    projectionKey: 'unused',
    payload: JSON.stringify({ ...snapshotFor('u-age'), marker: 'persisted' }),
    lastEventId: null,
    generatedAt: new Date(Date.now() - ageMs),
  });

  it('默认窗口内接受持久化投影；传 60s 时超龄即重算', async () => {
    projectionsFindUnique.mockResolvedValue(persistedAt(5 * 60 * 1000));

    const got = (await learnerSnapshotRefreshService.getLatest({
      userId: 'u-age',
      scope: 'global',
    })) as unknown as { marker?: unknown };
    expect(got.marker).toBe('persisted');
    expect(snapshotOf).not.toHaveBeenCalled();

    // 只清内存键，不动失效水位：让第二次调用真正走到持久化窗口判定
    serviceInternals.cache.clear();

    const fresh = (await learnerSnapshotRefreshService.getLatest(
      { userId: 'u-age', scope: 'global' },
      { maxAgeMs: 60_000 },
    )) as unknown as { marker?: unknown };
    expect(fresh.marker).toBeUndefined();
    expect(snapshotOf).toHaveBeenCalledTimes(1);
  });

  it('maxAgeMs 只收紧不放松：传超大值也不会超过默认 10 分钟', async () => {
    projectionsFindUnique.mockResolvedValue(persistedAt(11 * 60 * 1000));

    await learnerSnapshotRefreshService.getLatest(
      { userId: 'u-age-loose', scope: 'global' },
      { maxAgeMs: 60 * 60 * 1000 },
    );

    expect(snapshotOf).toHaveBeenCalledTimes(1);
  });
});

describe('D4-01 删除用户兜底：不再为已删用户写孤儿快照投影', () => {
  it('用户不存在：refresh 不写投影/缓存，仍返回只读快照', async () => {
    usersFindUnique.mockResolvedValueOnce(null);
    const key = 'learner-snapshot-v1:u-deleted:global:global:none:none';

    const got = await learnerSnapshotRefreshService.refresh({ userId: 'u-deleted', scope: 'global' });

    expect(got).toBeDefined();
    expect(usersFindUnique).toHaveBeenCalledWith({ where: { id: 'u-deleted' }, select: { id: true } });
    expect(projectionsFindUnique).not.toHaveBeenCalled();
    expect(projectionsUpsert).not.toHaveBeenCalled();
    expect(serviceInternals.cache.has(key)).toBe(false);
  });
});

describe('D4-05 租约信号：快照 refresh 在写投影前中止', () => {
  it('signal 已 aborted → 不读用户/不算快照/不写投影，抛 AbortError', async () => {
    const controller = new AbortController();
    controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));

    await expect(
      runWithContext({ abortSignal: controller.signal }, () =>
        learnerSnapshotRefreshService.refresh({ userId: 'u-abort', scope: 'global' }))
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(usersFindUnique).not.toHaveBeenCalled();
    expect(snapshotOf).not.toHaveBeenCalled();
    expect(projectionsUpsert).not.toHaveBeenCalled();
  });

  it('快照计算期间租约丢失 → 写投影前检查 signal，不 upsert', async () => {
    const controller = new AbortController();
    snapshotOf.mockImplementationOnce(async (input: { userId: string }) => {
      controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));
      return snapshotFor(input.userId);
    });

    await expect(
      runWithContext({ abortSignal: controller.signal }, () =>
        learnerSnapshotRefreshService.refresh({ userId: 'u-abort-mid', scope: 'global' }))
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(projectionsUpsert).not.toHaveBeenCalled();
  });
});
