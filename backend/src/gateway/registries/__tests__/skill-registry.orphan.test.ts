/**
 * 僵尸注册守卫（2026-12-07）：
 * `skill_registrations` 是历史快照，不能当「Skill 存在」的判据。此前 loadFromDatabase
 * 把 DB 每一行都塞回注册表，管理端 Skill 目录因此显示 ~60 个（代码只注册 35 个），
 * 旧 ID 改名残留（stage-designer / path-task-design）在页面上成了两份。
 * 本测试锁住新语义：DB 行只回填已注册 Skill 的统计，未注册的一律跳过。
 */
import { SkillRegistry } from '../skill-registry';
import type { SkillDefinition } from '../../../skills/protocol';

function makePrismaStub(rows: Array<{ name: string; callCount?: number; successRate?: number }>) {
  return {
    skill_registrations: {
      findMany: jest.fn().mockResolvedValue(rows.map((row) => ({
        id: `skill_${row.name}`,
        name: row.name,
        version: '1.0.0',
        category: 'generation',
        description: '',
        inputSchema: '{}',
        outputSchema: '{}',
        endpoint: null,
        callCount: row.callCount ?? 0,
        successRate: row.successRate ?? 1,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      }))),
      // register() 会顺手 upsert 一行；本测试只关心"读"，写路径给个空实现
      upsert: jest.fn().mockResolvedValue({}),
    },
  } as unknown as ConstructorParameters<typeof SkillRegistry>[0];
}

function def(name: string): SkillDefinition {
  return {
    name,
    version: '1.0.0',
    status: 'working' as const,
    category: 'generation' as const,
    description: '',
    capabilities: [],
    inputSchema: { type: 'object', properties: {} },
    outputSchema: { type: 'object', properties: {} },
    stats: { callCount: 0, successRate: 1, avgLatency: 0 },
  };
}

describe('SkillRegistry.loadFromDatabase：不复活僵尸行', () => {
  it('DB 里有、代码没注册的旧 ID 不进注册表', async () => {
    const registry = new SkillRegistry(makePrismaStub([
      { name: 'path-task-design', callCount: 68 },
      { name: 'stage-designer', callCount: 369 }, // 旧 ID 改名残留
      { name: 'virtual-learner-referee', callCount: 0 }, // 旧 ID 改名残留
    ]));
    await registry.register(def('path-task-design'), async () => ({}));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await registry.loadFromDatabase();

    expect(registry.get('path-task-design')).toBeTruthy();
    expect(registry.get('stage-designer')).toBeUndefined();
    expect(registry.get('virtual-learner-referee')).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('stage-designer'));
    warn.mockRestore();
  });

  it('已注册 Skill 的统计仍从 DB 回填（只更新 stats，不覆盖 handler）', async () => {
    const registry = new SkillRegistry(makePrismaStub([
      { name: 'path-task-design', callCount: 68, successRate: 0.75 },
    ]));
    const handler = async () => ({ ok: true });
    await registry.register(def('path-task-design'), handler);
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    await registry.loadFromDatabase();

    const reg = registry.get('path-task-design');
    expect(reg?.definition.stats.callCount).toBe(68);
    expect(reg?.definition.stats.successRate).toBeCloseTo(0.75);
    expect(reg?.handler).toBe(handler);
  });

  it('全部是僵尸行时注册表保持为空（不凭空造出 Skill）', async () => {
    const registry = new SkillRegistry(makePrismaStub([
      { name: 'skill-author' },
      { name: 'skill-compiler' },
    ]));
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    await registry.loadFromDatabase();

    expect(registry.match({})).toEqual([]);
  });
});
