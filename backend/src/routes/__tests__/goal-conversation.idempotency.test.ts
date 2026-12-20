import {
  clearGoalIdempotencyCache,
  isGoalTaskInFlight,
  readGoalIdempotencyKey,
  runIdempotentGoalTask,
} from '../goal-conversation.idempotency';

describe('goal-conversation.idempotency', () => {
  beforeEach(() => {
    clearGoalIdempotencyCache();
  });

  it('并发重放同一 idempotencyKey 时复用 in-flight Promise，只执行一次 task', async () => {
    let calls = 0;
    let resolveTask!: (value: string) => void;
    const task = () => {
      calls += 1;
      return new Promise<string>((resolve) => {
        resolveTask = resolve;
      });
    };

    const p1 = runIdempotentGoalTask({ userId: 'u1', action: 'reply', conversationId: 'c1', idempotencyKey: 'k1' }, task);
    const p2 = runIdempotentGoalTask({ userId: 'u1', action: 'reply', conversationId: 'c1', idempotencyKey: 'k1' }, task);

    expect(calls).toBe(1);
    resolveTask('ok-1');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe('ok-1');
    expect(r2).toBe('ok-1');
  });

  it('完成后再次携带同一 idempotencyKey 时直接返回缓存结果，不再调用 task', async () => {
    let calls = 0;
    const task = async () => {
      calls += 1;
      return { turn: calls };
    };

    const r1 = await runIdempotentGoalTask({ userId: 'u1', action: 'start', idempotencyKey: 'k2' }, task);
    const r2 = await runIdempotentGoalTask({ userId: 'u1', action: 'start', idempotencyKey: 'k2' }, task);

    expect(calls).toBe(1);
    expect(r1).toEqual({ turn: 1 });
    expect(r2).toEqual({ turn: 1 });
  });

  it('task 失败时驱逐缓存，允许后续重试', async () => {
    let calls = 0;
    const task = async () => {
      calls += 1;
      if (calls === 1) throw new Error('transient');
      return 'recovered';
    };

    await expect(
      runIdempotentGoalTask({ userId: 'u1', action: 'regenerate', conversationId: 'c1', idempotencyKey: 'k3' }, task)
    ).rejects.toThrow('transient');

    const r2 = await runIdempotentGoalTask(
      { userId: 'u1', action: 'regenerate', conversationId: 'c1', idempotencyKey: 'k3' },
      task
    );
    expect(calls).toBe(2);
    expect(r2).toBe('recovered');
  });

  it('不同 userId / action / idempotencyKey 互不干扰', async () => {
    let calls = 0;
    const task = async () => {
      calls += 1;
      return calls;
    };

    const a = await runIdempotentGoalTask({ userId: 'u1', action: 'reply', conversationId: 'c1', idempotencyKey: 'k' }, task);
    const b = await runIdempotentGoalTask({ userId: 'u2', action: 'reply', conversationId: 'c1', idempotencyKey: 'k' }, task);
    const c = await runIdempotentGoalTask({ userId: 'u1', action: 'regenerate', conversationId: 'c1', idempotencyKey: 'k' }, task);

    expect([a, b, c]).toEqual([1, 2, 3]);
    expect(readGoalIdempotencyKey('  abc  ')).toBe('abc');
    expect(readGoalIdempotencyKey('   ')).toBeUndefined();
  });

  it('isGoalTaskInFlight 只在同 key 任务未完成时为 true（GET 恢复据此区分仍在生成/已失败）', async () => {
    let resolveTask!: (value: string) => void;
    const pending = runIdempotentGoalTask(
      { userId: 'u1', action: 'reply', conversationId: 'c1', idempotencyKey: 'k-flight' },
      () => new Promise<string>((resolve) => { resolveTask = resolve; }),
    );
    expect(isGoalTaskInFlight({ userId: 'u1', action: 'reply', conversationId: 'c1', idempotencyKey: 'k-flight' })).toBe(true);
    expect(isGoalTaskInFlight({ userId: 'u1', action: 'reply', conversationId: 'c1', idempotencyKey: 'other' })).toBe(false);
    expect(isGoalTaskInFlight({ userId: 'u2', action: 'reply', conversationId: 'c1', idempotencyKey: 'k-flight' })).toBe(false);
    resolveTask('done');
    await pending;
    expect(isGoalTaskInFlight({ userId: 'u1', action: 'reply', conversationId: 'c1', idempotencyKey: 'k-flight' })).toBe(false);
  });
});
