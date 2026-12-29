import { GatewayCache } from '../cache';
import type { ResolvedRoute } from '../types';

function makeRoute(providerId: string): ResolvedRoute {
  return {
    providerId,
    providerType: 'openai-compatible',
    endpoint: 'https://example.com/v1/chat/completions',
    apiKey: 'sk-test',
    model: 'test-model',
    temperature: 0.7,
    maxTokens: 1000,
    source: 'platform',
    privateNetworkPolicy: 'runtime',
  };
}

describe('GatewayCache.invalidate AND semantics', () => {
  it('invalidating (userA, teaching-agent) does not evict userB on the same agent', () => {
    const cache = new GatewayCache();
    cache.setRoute({ agentId: 'teaching-agent', skillId: 'teaching-turn' }, 'userA', makeRoute('p-a'));
    cache.setRoute({ agentId: 'teaching-agent', skillId: 'teaching-turn' }, 'userB', makeRoute('p-b'));
    cache.setRoute({ agentId: 'goal-agent', skillId: 'goal-conversation' }, 'userA', makeRoute('p-a-goal'));

    cache.invalidate('userA', 'teaching-agent');

    expect(cache.getRoute({ agentId: 'teaching-agent', skillId: 'teaching-turn' }, 'userA')).toBeNull();
    expect(cache.getRoute({ agentId: 'teaching-agent', skillId: 'teaching-turn' }, 'userB')?.providerId).toBe('p-b');
    expect(cache.getRoute({ agentId: 'goal-agent', skillId: 'goal-conversation' }, 'userA')?.providerId).toBe('p-a-goal');
  });

  it('invalidating with no dimensions clears all entries', () => {
    const cache = new GatewayCache();
    cache.setRoute({ agentId: 'goal-agent' }, 'userA', makeRoute('p-a'));
    cache.setRoute({ agentId: 'path-agent' }, 'userB', makeRoute('p-b'));

    cache.invalidate();

    expect(cache.getRoute({ agentId: 'goal-agent' }, 'userA')).toBeNull();
    expect(cache.getRoute({ agentId: 'path-agent' }, 'userB')).toBeNull();
  });
});
