/**
 * keyed-lock 性质测试（fast-check）
 *
 * 这个模块保护的是「读整包 JSON → 内存改 → 整包写回」这类没有 DB 级乐观锁的读改写
 * （virtual_learner_profiles.profile 的多字段更新）。它一旦失效，表现是**丢更新**——
 * 两个并发流各自读旧包、各自写回，后写覆盖前写。这种 bug 不会抛错、不会留日志，
 * 只有在并发压测或用户抱怨「我改的没了」时才暴露。所以这里把它的契约钉成性质：
 *  - 同一 key 的临界区严格串行（不交错）；
 *  - 不同 key 之间不被彼此阻塞；
 *  - 前驱失败不阻塞后续任务（注释里明确承诺，也是路由错误处理的前提）；
 *  - 返回值/异常原样透传；
 *  - 「读-改-写」在并发下不丢更新（模块存在的理由）。
 *
 * 2026-12-05 新增：此前该模块零测试覆盖。
 */
import fc from 'fast-check';
import { withKeyedLock } from '../keyed-lock';

/** 记录临界区的进入/退出，用来判断是否交错。 */
interface Trace {
  events: string[];
}

const enter = (trace: Trace, label: string) => trace.events.push(`in:${label}`);
const leave = (trace: Trace, label: string) => trace.events.push(`out:${label}`);

/** 交错 = 出现 in:A, in:B, out:A 这种形状；正确实现下每个 out 紧跟在它自己的 in 之后。 */
function isSerialized(trace: Trace): boolean {
  let open = 0;
  for (const event of trace.events) {
    if (event.startsWith('in:')) {
      open += 1;
      if (open > 1) return false;
    } else {
      open -= 1;
    }
  }
  return open === 0;
}

/** 让出一个宏任务，给其他链机会插入（不 sleep，避免测试变慢）。 */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('withKeyedLock · 性质', () => {
  it('同一 key 的临界区严格串行：任意多个任务都不交错', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 6 }), fc.string({ minLength: 1, maxLength: 8 }), async (count, key) => {
        const trace: Trace = { events: [] };
        const tasks = Array.from({ length: count }, (_, i) =>
          withKeyedLock(key, async () => {
            enter(trace, String(i));
            await tick();
            leave(trace, String(i));
            return i;
          }),
        );

        await Promise.all(tasks);
        expect(isSerialized(trace)).toBe(true);
        expect(trace.events).toHaveLength(count * 2);
      }),
      { numRuns: 60 },
    );
  });

  it('提交顺序被执行顺序保留：结果按入队序逐条完成', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 2, maxLength: 6 }), async (values) => {
        const key = `order-${values.join('-')}`;
        const finished: number[] = [];
        await Promise.all(
          values.map((value) =>
            withKeyedLock(key, async () => {
              await tick();
              finished.push(value);
            }),
          ),
        );
        // 同一 key 串行 → 完成顺序就是提交顺序（不依赖数值大小）
        expect(finished).toEqual(values);
      }),
      { numRuns: 40 },
    );
  });

  it('不同 key 不互相阻塞：两条链可以同时在临界区内', async () => {
    const trace: Trace = { events: [] };
    const a = withKeyedLock('key-a', async () => {
      enter(trace, 'a');
      await tick();
      leave(trace, 'a');
    });
    const b = withKeyedLock('key-b', async () => {
      enter(trace, 'b');
      await tick();
      leave(trace, 'b');
    });

    await Promise.all([a, b]);

    // 两条不同 key 的链不串行：必然出现一个 in 紧跟着另一个 in
    expect(isSerialized(trace)).toBe(false);
    expect(trace.events).toHaveLength(4);
  });

  it('前驱失败不阻塞后续任务（注释承诺的边界）', async () => {
    const key = `fail-${Date.now()}-${Math.random()}`;
    const boom = new Error('first task exploded');

    const failing = withKeyedLock(key, async () => {
      await tick();
      throw boom;
    });
    const after = withKeyedLock(key, async () => 'survived');

    await expect(failing).rejects.toThrow('first task exploded');
    await expect(after).resolves.toBe('survived');
  });

  it('返回值与异常原样透传，且同一 key 上失败只影响它自己那一次调用', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 8 }), async (key) => {
        const value = { payload: key };
        await expect(withKeyedLock(key, async () => value)).resolves.toBe(value);

        const err = new Error(`fail-${key}`);
        await expect(
          withKeyedLock(key, async () => {
            throw err;
          }),
        ).rejects.toBe(err);

        // 队列没被毒住
        await expect(withKeyedLock(key, async () => 'next')).resolves.toBe('next');
      }),
      { numRuns: 20 },
    );
  });

  it('并发读-改-写不丢更新（模块存在的理由）', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 8 }),
        fc.integer({ min: 2, max: 8 }),
        async (key, writers) => {
          // 用对象模拟「整包读改写」的共享状态
          const store = { n: 0 };

          await Promise.all(
            Array.from({ length: writers }, () =>
              withKeyedLock(key, async () => {
                const snapshot = store.n; // 读
                await tick(); // 放大「读后写前」被插入的窗口
                store.n = snapshot + 1; // 改 + 写回
              }),
            ),
          );

          // 无锁时这里会小于 writers（典型丢更新）
          expect(store.n).toBe(writers);
        },
      ),
      { numRuns: 40 },
    );
  });
});
