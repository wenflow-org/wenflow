import {
  getAgentMembersOfAgent,
  getAgentManifest,
  listTopLevelAgents,
  listAgentManifest,
  getAgentRelations,
  invalidateDerivedAgentMembersCache,
  validateManifest,
} from '../agents/agent-manifest.service';
import { loadSkillsBookRaw } from '../skill-registry/skills-file';

describe('agentMembers 派生自 prompts/skills.yaml（单真源）', () => {
  const expectedByAgent: Record<string, string[]> = {};
  for (const agent of listTopLevelAgents()) {
    expectedByAgent[agent.id] = [];
  }
  for (const entry of loadSkillsBookRaw().skills) {
    if (!entry.parentAgent) continue;
    if (!expectedByAgent[entry.parentAgent]) expectedByAgent[entry.parentAgent] = [];
    expectedByAgent[entry.parentAgent].push(`skill:${entry.skillId}`);
  }
  const agentIds = Object.keys(expectedByAgent);

  beforeEach(() => {
    invalidateDerivedAgentMembersCache();
  });

  it('getAgentMembersOfAgent 与 prompts/skills.yaml parentAgent 逐项相等（保序）', () => {
    for (const agentId of agentIds) {
      expect(getAgentMembersOfAgent(agentId)).toEqual(expectedByAgent[agentId]);
    }
  });

  it('getAgentManifest / listAgentManifest / listTopLevelAgents 返回的 agentMembers 与 skills.yaml 一致', () => {
    for (const agentId of agentIds) {
      expect(getAgentManifest(agentId)?.agentMembers).toEqual(expectedByAgent[agentId]);
    }
    const fromList = listAgentManifest().filter((item) => item.kind === 'agent');
    for (const agent of fromList) {
      expect(agent.agentMembers).toEqual(expectedByAgent[agent.id]);
    }
    const topAgents = listTopLevelAgents();
    expect(topAgents).toHaveLength(agentIds.length);
    for (const agent of topAgents) {
      expect(agent.agentMembers).toEqual(expectedByAgent[agent.id]);
    }
  });

  it('getAgentRelations members 与 skills.yaml 一致（拓扑消费方依赖）', () => {
    const relations = getAgentRelations();
    expect(relations.map((relation) => relation.agentId).sort()).toEqual([...agentIds].sort());
    for (const relation of relations) {
      expect(relation.members).toEqual(expectedByAgent[relation.agentId]);
    }
  });

  it('skill 条目不附加 agentMembers（kind=skill 行为不变）', () => {
    expect(getAgentManifest('skill:goal-conversation')?.agentMembers).toBeUndefined();
  });

  it('validateManifest 基于派生成员仍通过（启动自洽）', () => {
    expect(validateManifest()).toEqual({ ok: true });
  });
});
