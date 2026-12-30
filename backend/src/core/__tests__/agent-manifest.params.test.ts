/**
 * manifest 不再承载生成参数（temperature/maxTokens）：
 * 权威源 = prompts/core/*.yaml params → 编译写入 agent_prompts ACTIVE 基线行；
 * 本测试锁定「全部条目无 defaultModelConfig 字段」与「启动校验通过」。
 */
import { listRawManifestEntries, listAgentManifest, validateManifest } from '../agent-manifest';

describe('agent-manifest：生成参数单一权威源', () => {
  it('全部 manifest 条目（含派生 agentMembers）不再带 defaultModelConfig', () => {
    for (const entry of [...listRawManifestEntries(), ...listAgentManifest()]) {
      expect(entry).not.toHaveProperty('defaultModelConfig');
    }
  });

  it('validateManifest 通过（不再要求 skill 声明 defaultModelConfig）', () => {
    expect(validateManifest()).toEqual({ ok: true });
  });
});
