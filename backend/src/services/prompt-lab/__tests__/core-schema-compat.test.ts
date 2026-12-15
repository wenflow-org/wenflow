/**
 * core 字段契约兼容性分级单测。
 *
 * 背景（2026-12-09）：日志按发布版快照留档（`prompt_call_logs.systemPromptVersion` = coreVersion），
 * 字段声明一变，老数据的可重放性就可能被静默破坏。这里锁死三档结论，防止门禁本身漂移：
 *  - 安全：加可选字段 / 放宽可选性 / 枚举加值（老数据仍合法）
 *  - 需认领：删字段 / 枚举声明退化（校验不失败，但老消费者会静默读空）
 *  - 破坏历史：加必填 / 收严 / 枚举收窄 / 类型变更（老日志会开始判失败）
 */
import type { CoreFieldDeclaration } from '../../skill-registry/skill-output-validator';
import {
  buildSkillSchemaInventory,
  diffFieldSchema,
  formatSchemaDrift,
  summarizeDrift,
  type FieldSchemaInventory,
} from '../core-schema-compat';

function fields(): CoreFieldDeclaration[] {
  return [
    { name: 'reply', type: 'string', desc: 'a' },
    {
      name: 'understanding',
      type: 'object',
      properties: [
        { name: 'primary_block_type', type: 'enum?', enumValues: ['capability', 'oneoff_operation'] },
        { name: 'learning_signal', type: 'string?' },
        {
          name: 'needsMaterial',
          type: 'object?',
          properties: [{ name: 'title', type: 'string?' }],
        },
      ],
    },
    {
      name: 'unknowns',
      type: 'object[]',
      properties: [{ name: 'id', type: 'string' }],
    },
    // 只写在 desc、没有 enumValues 的枚举：宽容路径（Q11 前向兼容形态）
    { name: 'stage', type: 'enum', desc: 'understanding | proposing' },
  ];
}

function inventory(): FieldSchemaInventory {
  return { goal: buildSkillSchemaInventory(fields()) };
}

function driftOf(mutator: (fields: CoreFieldDeclaration[]) => void) {
  const next = fields();
  mutator(next);
  return diffFieldSchema(inventory(), { goal: buildSkillSchemaInventory(next) });
}

describe('buildSkillSchemaInventory', () => {
  it('摊平嵌套对象，数组子项路径以 [] 结尾，可选后缀不进入 type', () => {
    const inv = buildSkillSchemaInventory(fields());
    expect(inv['understanding.needsMaterial.title']).toEqual({ type: 'string', optional: true, enumValues: null });
    expect(inv['unknowns[].id']).toEqual({ type: 'string', optional: false, enumValues: null });
    expect(inv['understanding.primary_block_type']).toEqual({
      type: 'enum',
      optional: true,
      enumValues: ['capability', 'oneoff_operation'],
    });
  });

  it('路径按字典序输出（跨声明的书写顺序可复现）', () => {
    const paths = Object.keys(buildSkillSchemaInventory(fields()));
    expect(paths).toEqual([...paths].sort((a, b) => a.localeCompare(b)));
  });
});

describe('diffFieldSchema：安全档', () => {
  it('完全相同 → 无漂移', () => {
    expect(diffFieldSchema(inventory(), inventory())).toEqual([]);
  });

  it('新增可选字段 = 安全（老日志缺这个键仍合法）', () => {
    const drift = driftOf((next) => {
      (next[1].properties ?? []).push({ name: 'goal_orientation', type: 'string?' });
    });
    expect(drift).toHaveLength(1);
    expect(drift[0]).toMatchObject({ kind: 'added-optional', severity: 'safe' });
  });

  it('必填放宽为可选 = 安全', () => {
    const drift = driftOf((next) => {
      next[0].type = 'string?';
    });
    expect(drift[0]).toMatchObject({ path: 'reply', kind: 'became-optional', severity: 'safe' });
  });

  it('枚举加值 = 安全（历史输出是子集）', () => {
    const drift = driftOf((next) => {
      next[1].properties![0].enumValues = ['capability', 'oneoff_operation', 'emotion_relationship'];
    });
    expect(drift[0]).toMatchObject({ kind: 'enum-widened', severity: 'safe' });
  });
});

describe('diffFieldSchema：破坏历史档', () => {
  it('新增必填字段 = 破坏（老日志按新 schema 全判 missing-required）', () => {
    const drift = driftOf((next) => {
      (next[1].properties ?? []).push({ name: 'new_required', type: 'string' });
    });
    expect(drift[0]).toMatchObject({ kind: 'added-required', severity: 'breaking' });
    expect(formatSchemaDrift(drift)[0]).toContain('重放会全部判 missing-required');
  });

  it('可选收严为必填 = 破坏', () => {
    const drift = driftOf((next) => {
      next[1].properties![0].type = 'enum';
      next[1].properties![0].enumValues = ['capability', 'oneoff_operation'];
    });
    expect(drift[0]).toMatchObject({ kind: 'became-required', severity: 'breaking' });
  });

  it('枚举收窄 = 破坏（历史输出可能持有被删值）', () => {
    const drift = driftOf((next) => {
      next[1].properties![0].enumValues = ['capability'];
    });
    expect(drift[0]).toMatchObject({ kind: 'enum-narrowed', severity: 'breaking' });
  });

  it('类型变更 = 破坏', () => {
    const drift = driftOf((next) => {
      next[0].type = 'number';
    });
    expect(drift[0]).toMatchObject({ kind: 'type-changed', severity: 'breaking' });
  });
});

describe('diffFieldSchema：需认领档', () => {
  it('删字段 = 需认领（下游会静默读空）', () => {
    const drift = driftOf((next) => {
      next[1].properties = (next[1].properties ?? []).filter((field) => field.name !== 'learning_signal');
    });
    expect(drift[0]).toMatchObject({ path: 'understanding.learning_signal', kind: 'removed', severity: 'review' });
    expect(formatSchemaDrift(drift)[0]).toContain('learning_signal');
    expect(formatSchemaDrift(drift)[0]).toContain('静默拿到 undefined/null');
  });

  it('枚举声明退化（退回自由文本）= 需认领', () => {
    const drift = driftOf((next) => {
      delete next[1].properties![0].enumValues;
    });
    expect(drift[0]).toMatchObject({ kind: 'enum-removed', severity: 'review' });
  });

  it('枚举声明化（原本只写在 desc）= 需认领', () => {
    const drift = driftOf((next) => {
      next[3].enumValues = ['understanding', 'proposing'];
    });
    expect(drift[0]).toMatchObject({ path: 'stage', kind: 'enum-added', severity: 'review' });
  });

  it('摘要按三档计数', () => {
    const next = fields();
    (next[1].properties ?? []).push({ name: 'x', type: 'string' });
    next[0].type = 'number';
    const drift = diffFieldSchema(inventory(), { goal: buildSkillSchemaInventory(next) });
    expect(summarizeDrift(drift)).toEqual({ safe: 0, review: 0, breaking: 2 });
  });
});
