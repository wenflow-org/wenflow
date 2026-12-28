import {
  createHookRegistry,
  getLifecycleHookStatsSnapshot,
  resetLifecycleHookStatsForTests,
  runSideEffectHooks,
  runTransformHooks,
  runTransformHooksSync,
  type AsyncTransformHook,
  type SideEffectHook,
  type SyncTransformHook,
} from '../lifecycle-hooks';

describe('core/lifecycle-hooks 统一生命周期 Hook 内核', () => {
  beforeEach(() => {
    resetLifecycleHookStatsForTests();
  });

  it('runTransformHooksSync 按 priority 稳定排序并严格阻止 observe 角色篡改值', () => {
    const order: string[] = [];
    const hooks: Array<SyncTransformHook<{ tag: string }, string>> = [
      {
        id: 'rewrite-second',
        stage: 'goal',
        phase: 'afterModel',
        role: 'rewrite',
        priority: 20,
        run: (_ctx, value) => {
          order.push('rewrite-second');
          return { action: 'rewrite', value: `${value}:rewritten`, reason: 'norm' };
        },
      },
      {
        id: 'observe-first',
        stage: 'goal',
        phase: 'afterModel',
        role: 'observe',
        priority: 10,
        run: (_ctx, value) => {
          order.push('observe-first');
          // 即使误返回 rewrite，observe 角色也必须被框架拦住、不得改写值
          return { action: 'rewrite', value: `${value}:mutated`, reason: 'should-not-mutate' };
        },
      },
      {
        id: 'skipped-hook',
        stage: 'goal',
        phase: 'afterModel',
        role: 'observe',
        priority: 15,
        enabled: () => false,
        run: () => ({ action: 'flag' }),
      },
    ];

    const { value, traces } = runTransformHooksSync(hooks, { tag: 't1' }, 'init');
    expect(order).toEqual(['observe-first', 'rewrite-second']);
    expect(value).toBe('init:rewritten');
    expect(traces.map((t) => `${t.id}:${t.action}`)).toEqual([
      'observe-first:flag',
      'skipped-hook:skipped',
      'rewrite-second:rewrite',
    ]);

    const snapshot = getLifecycleHookStatsSnapshot();
    expect(snapshot.byStage.goal.totalCalls).toBe(2);
    expect(snapshot.byStage.goal.byRole.observe).toEqual({ calls: 1, hits: 1, errors: 0 });
    expect(snapshot.byStage.goal.byRole.rewrite).toEqual({ calls: 1, hits: 1, errors: 0 });
  });

  it('runTransformHooks 支持 failMode=open 隔离异常与 failMode=closed 向上抛错', async () => {
    const errors: string[] = [];
    const openHooks: Array<AsyncTransformHook<Record<string, never>, string>> = [
      {
        id: 'boom-open',
        stage: 'teaching',
        phase: 'afterModel',
        role: 'observe',
        priority: 10,
        failMode: 'open',
        run: async () => {
          throw new Error('guard crashed');
        },
      },
      {
        id: 'survivor',
        stage: 'teaching',
        phase: 'afterModel',
        role: 'rewrite',
        priority: 20,
        run: async (_ctx, value) => ({ action: 'rewrite', value: `${value}+ok` }),
      },
    ];

    const res = await runTransformHooks(openHooks, {}, 'reply', {
      onError: (hook) => errors.push(hook.id),
    });
    expect(res.value).toBe('reply+ok');
    expect(errors).toEqual(['boom-open']);
    expect(res.traces.map((t) => `${t.id}:${t.action}`)).toEqual([
      'boom-open:error',
      'survivor:rewrite',
    ]);

    const closedHooks: Array<AsyncTransformHook<Record<string, never>, string>> = [
      {
        id: 'boom-closed',
        stage: 'teaching',
        phase: 'afterModel',
        role: 'rewrite',
        priority: 10,
        failMode: 'closed',
        run: async () => {
          throw new Error('fatal guard');
        },
      },
    ];
    await expect(runTransformHooks(closedHooks, {}, 'reply')).rejects.toThrow('fatal guard');
  });

  it('runSideEffectHooks 区分 teaching(failMode=open) 与 profile(failMode=closed) 语义', async () => {
    const ran: string[] = [];
    const teachingEffects: Array<SideEffectHook<{ id: string }>> = [
      {
        id: 'e1-boom',
        stage: 'teaching',
        phase: 'afterCommit',
        role: 'effect',
        priority: 10,
        failMode: 'open',
        run: () => {
          throw new Error('side effect fail');
        },
      },
      {
        id: 'e2-ok',
        stage: 'teaching',
        phase: 'afterCommit',
        role: 'effect',
        priority: 20,
        failMode: 'open',
        run: (ctx) => {
          ran.push(ctx.id);
        },
      },
    ];

    const { traces } = await runSideEffectHooks(teachingEffects, { id: 's1' });
    expect(ran).toEqual(['s1']);
    expect(traces.map((t) => `${t.id}:${t.action}`)).toEqual(['e1-boom:error', 'e2-ok:ran']);

    const profileEffects: Array<SideEffectHook<{ id: string }>> = [
      {
        id: 'p1-boom',
        stage: 'profile',
        phase: 'afterCommit',
        role: 'effect',
        priority: 10,
        failMode: 'closed',
        run: async () => {
          throw new Error('outbox must retry');
        },
      },
      {
        id: 'p2-never',
        stage: 'profile',
        phase: 'afterCommit',
        role: 'effect',
        priority: 20,
        failMode: 'closed',
        run: () => {
          ran.push('should-not-run');
        },
      },
    ];
    await expect(runSideEffectHooks(profileEffects, { id: 'p1' })).rejects.toThrow('outbox must retry');
    expect(ran).toEqual(['s1']);
  });

  it('createHookRegistry 统一承接动态注册、覆盖、注销与 veto 短路并记入分层统计', async () => {
    const registry = createHookRegistry<{ skillId: string }, { result?: unknown }, { code: string }>();
    const unregister = registry.register({
      id: 'quota',
      stage: 'skill',
      phase: 'before',
      role: 'gate',
      priority: 10,
      run: () => ({ code: 'QUOTA' }),
    });
    const veto = await registry.runGatePhase(
      'before',
      { skillId: 'web-search' },
      (o): o is { code: string } => Boolean(o && typeof o === 'object' && 'code' in o),
    );
    expect(veto).toEqual({ code: 'QUOTA' });
    expect(getLifecycleHookStatsSnapshot().byStage.skill.byRole.gate).toEqual({ calls: 1, hits: 1, errors: 0 });

    unregister();
    const afterRemove = await registry.runGatePhase(
      'before',
      { skillId: 'web-search' },
      (o): o is { code: string } => Boolean(o && typeof o === 'object' && 'code' in o),
    );
    expect(afterRemove).toBeNull();
  });
});
