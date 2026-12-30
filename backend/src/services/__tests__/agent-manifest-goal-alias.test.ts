import { getCanonicalAgentId, getAgentManifest } from '../agents/agent-manifest.service'
import { loadCoreFile } from '../prompt-lab/core-file-loader'

describe('goal-conversation alias (Phase 3)', () => {
  it('resolves bare goal-conversation to skill, not goal-agent', () => {
    expect(getCanonicalAgentId('goal-conversation')).toBe('skill:goal-conversation')
    expect(getCanonicalAgentId('skill:goal-conversation')).toBe('skill:goal-conversation')
    expect(getCanonicalAgentId('goal-conversation-agent')).toBe('skill:goal-conversation')
  })

  it('keeps requirement-agent as goal-agent orchestrator alias', () => {
    expect(getCanonicalAgentId('requirement-agent')).toBe('goal-agent')
    expect(getCanonicalAgentId('goal-agent')).toBe('goal-agent')
  })

  it('manifest 不保存生成参数副本；参数权威源 = core.yaml params', () => {
    const skill = getAgentManifest('skill:goal-conversation')
    expect(skill?.kind).toBe('skill')
    expect(skill).not.toHaveProperty('defaultModelConfig')
    const loaded = loadCoreFile('goal-conversation')
    expect(loaded?.core?.params).toMatchObject({ temperature: 0.35, maxTokens: 64000 })
  })
})
