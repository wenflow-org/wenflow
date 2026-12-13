import { computeWirePrefixFingerprint, resolveCacheSessionKey } from '../executor';
import { renderWireMessages } from '../wire-format';
import type { ExecutionContext } from '../types';

function ctx(over: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    sourceEntry: 'user',
    ...over,
  } as ExecutionContext;
}

describe('resolveCacheSessionKey（前缀缓存会话亲和键）', () => {
  const ENV = process.env.AI_CACHE_SESSION_HEADER;
  afterAll(() => {
    if (ENV === undefined) delete process.env.AI_CACHE_SESSION_HEADER;
    else process.env.AI_CACHE_SESSION_HEADER = ENV;
  });

  it('未设置 AI_CACHE_SESSION_HEADER 时恒空（零行为变化契约）', () => {
    delete process.env.AI_CACHE_SESSION_HEADER;
    expect(resolveCacheSessionKey(ctx({ conversationId: 'gc_1' }))).toBe('');
  });

  it('常规形态：conversationId 优先，回落 agentId，兜底 wenflow-global', () => {
    process.env.AI_CACHE_SESSION_HEADER = 'x-opencode-session';
    expect(resolveCacheSessionKey(ctx({ conversationId: 'gc_1', agentId: 'a1' }))).toBe('gc_1');
    expect(resolveCacheSessionKey(ctx({ agentId: 'a1' }))).toBe('a1');
    expect(resolveCacheSessionKey(ctx({}))).toBe('wenflow-global');
  });

  it('虚拟学习者（simulation）：优先虚拟会话 id（跨任务稳定，2026-10-02）', () => {
    process.env.AI_CACHE_SESSION_HEADER = 'x-opencode-session';
    expect(
      resolveCacheSessionKey(ctx({ sourceEntry: 'simulation', sessionId: 'vs_1', conversationId: 'gc_stale', agentId: 'a1' }))
    ).toBe('vlsess:vs_1');
    // 无虚拟会话 id 时回落常规链（如 persona/scenario 设计类无会话调用）
    expect(
      resolveCacheSessionKey(ctx({ sourceEntry: 'simulation', conversationId: 'gc_2', agentId: 'a1' }))
    ).toBe('gc_2');
    expect(
      resolveCacheSessionKey(ctx({ sourceEntry: 'simulation', agentId: 'a1' }))
    ).toBe('a1');
  });

  it('教学会话键（2026-10-08 修复）：conversationId=教学会话 id → 会话级亲和', () => {
    process.env.AI_CACHE_SESSION_HEADER = 'x-opencode-session';
    // 同一会话跨轮次 → 键稳定（暖前缀粘住本会话）
    const turnA = () => resolveCacheSessionKey(ctx({ conversationId: 'tsess_a', agentId: 'agent:teaching-turn' }));
    expect(turnA()).toBe(turnA());
    // 不同会话 → 键散开（修复前退化为 agentId：同一 agent 全体用户共享一个暖前缀实例）
    expect(resolveCacheSessionKey(ctx({ conversationId: 'tsess_a', agentId: 'agent:teaching-turn' })))
      .not.toBe(resolveCacheSessionKey(ctx({ conversationId: 'tsess_b', agentId: 'agent:teaching-turn' })));
  });

  it('教学 envelope 双写 conversationId 后 VL simulation 键仍不变（vlsess: 特判优先）', () => {
    process.env.AI_CACHE_SESSION_HEADER = 'x-opencode-session';
    // 修复后教学链路 envelope 现也带 conversationId=教学会话 id，VL 走同一调用点：
    // 键必须仍是 vlsess:<sessionId>，与修复前逐字节一致
    expect(
      resolveCacheSessionKey(ctx({ sourceEntry: 'simulation', sessionId: 'vs_1', conversationId: 'vs_1', agentId: 'a1' }))
    ).toBe('vlsess:vs_1');
  });

  it('无 conversationId 但有 sessionId（如板书/课后总结等会话内辅助技能）按 sessionId 亲和', () => {
    process.env.AI_CACHE_SESSION_HEADER = 'x-opencode-session';
    expect(
      resolveCacheSessionKey(ctx({ sessionId: 'tsess_board_1', pathId: 'path_1', agentId: 'teaching-agent' }))
    ).toBe('tsess_board_1');
  });
});

describe('computeWirePrefixFingerprint（前缀漂移可观测指纹）', () => {
  it('同 system 跨回合产出相同 wireSystemHash；system 变动则 hash 变化', () => {
    const t1 = [
      { role: 'system' as const, content: 'STATIC_SYS+STABLE_CTX' },
      { role: 'assistant' as const, content: 'OPENING' },
      { role: 'user' as const, content: 'U1' },
    ];
    const t2 = [
      { role: 'system' as const, content: 'STATIC_SYS+STABLE_CTX' },
      { role: 'assistant' as const, content: 'OPENING' },
      { role: 'user' as const, content: 'U1' },
      { role: 'assistant' as const, content: 'A1' },
      { role: 'user' as const, content: 'U2' },
    ];
    const drifted = [
      { role: 'system' as const, content: 'STATIC_SYS+CHANGED_CTX' },
      { role: 'assistant' as const, content: 'OPENING' },
      { role: 'user' as const, content: 'U1' },
    ];

    const fp1 = computeWirePrefixFingerprint(t1, renderWireMessages(t1, { foldSystem: true }), true);
    const fp2 = computeWirePrefixFingerprint(t2, renderWireMessages(t2, { foldSystem: true }), true);
    const fpDrifted = computeWirePrefixFingerprint(drifted, renderWireMessages(drifted, { foldSystem: true }), true);

    expect(fp1.wireSystemHash).toBeTruthy();
    expect(fp1.wireSystemHash).toBe(fp2.wireSystemHash);
    expect(fp1.wireHeadHash).toBe(fp2.wireHeadHash);
    // 折叠后 system 置顶为 user，首条角色不再是 assistant
    expect(fp1.wireHeadRole).toBe('user');
    expect(fp1.wireFolded).toBe(true);
    expect(fpDrifted.wireSystemHash).not.toBe(fp1.wireSystemHash);
    expect(fpDrifted.wireHeadHash).not.toBe(fp1.wireHeadHash);
  });
});
