/**
 * core 字段契约快照与兼容性分级（纯函数，无 IO）。
 *
 * 为什么需要它（2026-12-09 用户提问引出）：日志层是**按发布版快照**保存的
 * （`prompt_call_logs.systemPromptVersion` 实测就等于 coreVersion，goal 里有
 * v2/3/4/6/8/11/12/13/14/24 九代），而 core 字段声明会随开发版本演进。两者一旦不同步，
 * 会出现两类**静默**故障：
 *
 *  1) **老数据按新 schema 重放全判失败**：新增必填字段后，历史 428 份输出全缺这个键，
 *     离线回归的重试率直接被污染的假失败顶高（真实数据里没有这个键，不是模型没写）。
 *  2) **老消费者对着新声明静默拿到 null**：字段被删/改名后，读取方不报错、不告警，
 *     只是永远读到 undefined（2026-12-09 实证：`learning_signal` 退役后仍有五层读取链，
 *     129 轮携带 → 0 轮，教学开场偏好静默丢失）。
 *
 * 本模块把「字段树的形状」抽成可逐字节复现的快照，并把每一处变化分成三档：
 *  - `safe`    历史与新数据两向兼容（加可选字段、放宽可选性、枚举加值）
 *  - `review`  校验不失败但语义面变了，必须人工认领（删字段、枚举声明退化成自由文本）
 *  - `breaking` 历史数据会开始判失败（加必填、可选收严、枚举收窄、类型变更）
 *
 * 只比较**声明面**（路径 / 基础类型 / 是否可选 / 枚举集合），不比较 `desc` 文本——
 * 说明文字的调整不该触发门禁。
 */
import type { CoreFieldDeclaration } from '../skill-registry/skill-output-validator';

/** 单个字段的规范化声明（不含 desc：文案调整不进入兼容性判定）。 */
export interface SchemaFieldNode {
  /** 基础类型，去掉可选后缀：'string' | 'string[]' | 'object' | 'object[]' | 'enum' | ... */
  type: string;
  optional: boolean;
  /** 排序后的枚举集合；非枚举字段为 null */
  enumValues: string[] | null;
}

/** path → 节点。path 用点号分隔，数组子项以 `[]` 结尾（如 `clarification.unknowns[].id`）。 */
export type SkillSchemaInventory = Record<string, SchemaFieldNode>;
export type FieldSchemaInventory = Record<string, SkillSchemaInventory>;

export type SchemaDriftKind =
  | 'added-optional'
  | 'added-required'
  | 'removed'
  | 'became-optional'
  | 'became-required'
  | 'type-changed'
  | 'enum-widened'
  | 'enum-narrowed'
  | 'enum-added'
  | 'enum-removed';

export type SchemaDriftSeverity = 'safe' | 'review' | 'breaking';

export interface SchemaDrift {
  skillId: string;
  path: string;
  kind: SchemaDriftKind;
  severity: SchemaDriftSeverity;
  from: SchemaFieldNode | null;
  to: SchemaFieldNode | null;
}

const SEVERITY: Record<SchemaDriftKind, SchemaDriftSeverity> = {
  'added-optional': 'safe',
  'became-optional': 'safe',
  'enum-widened': 'safe',
  'added-required': 'breaking',
  'became-required': 'breaking',
  'type-changed': 'breaking',
  'enum-narrowed': 'breaking',
  'enum-added': 'review',
  'enum-removed': 'review',
  removed: 'review',
};

function splitType(declaration: string): { type: string; optional: boolean } {
  const raw = String(declaration || '').trim();
  if (raw.endsWith('?')) return { type: raw.slice(0, -1).trim(), optional: true };
  return { type: raw, optional: false };
}

function sortedEnum(values: string[] | undefined): string[] | null {
  if (!values || values.length === 0) return null;
  return [...values].map((value) => String(value)).sort();
}

/** 把一棵字段树摊平成 path → 节点；递归进 object / object[] 的 properties。 */
function flattenFields(
  fields: CoreFieldDeclaration[] | undefined,
  prefix: string,
  out: SkillSchemaInventory
): void {
  for (const field of fields ?? []) {
    const name = String(field.name || '').trim();
    if (!name) continue;
    const { type, optional } = splitType(field.type);
    const path = prefix ? `${prefix}.${name}` : name;
    out[path] = { type, optional, enumValues: sortedEnum(field.enumValues) };
    const childPrefix = type.endsWith('[]') ? `${path}[]` : path;
    if (field.properties && field.properties.length > 0) {
      flattenFields(field.properties, childPrefix, out);
    }
  }
}

export function buildSkillSchemaInventory(fields: CoreFieldDeclaration[] | undefined): SkillSchemaInventory {
  const out: SkillSchemaInventory = {};
  flattenFields(fields, '', out);
  // 路径排序：声明的书写顺序不属于契约形状，快照必须跨平台逐字节复现
  return Object.fromEntries(Object.entries(out).sort((a, b) => a[0].localeCompare(b[0])));
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((value) => set.has(value));
}

function isSubset(subset: string[], superset: string[]): boolean {
  const set = new Set(superset);
  return subset.every((value) => set.has(value));
}

function classify(
  skillId: string,
  path: string,
  from: SchemaFieldNode | null,
  to: SchemaFieldNode | null
): SchemaDrift | null {
  const push = (kind: SchemaDriftKind): SchemaDrift => ({
    skillId,
    path,
    kind,
    severity: SEVERITY[kind],
    from,
    to,
  });

  if (!from && to) return push(to.optional ? 'added-optional' : 'added-required');
  if (from && !to) return push('removed');
  if (!from || !to) return null;

  if (from.type !== to.type) return push('type-changed');
  if (from.optional && !to.optional) return push('became-required');
  if (!from.optional && to.optional) return push('became-optional');

  const before = from.enumValues;
  const after = to.enumValues;
  if (!before && after) return push('enum-added');
  if (before && !after) return push('enum-removed');
  if (before && after) {
    if (sameSet(before, after)) return null;
    // 新集合包含旧集合 = 只加值（老数据仍合法）；否则视为收窄（老数据可能越界）
    if (isSubset(before, after)) return push('enum-widened');
    return push('enum-narrowed');
  }
  return null;
}

/** 比较两份快照，返回按 skillId + path 排序的漂移清单（无漂移返回空数组）。 */
export function diffFieldSchema(
  baseline: FieldSchemaInventory,
  current: FieldSchemaInventory
): SchemaDrift[] {
  const drift: SchemaDrift[] = [];
  const skillIds = [...new Set([...Object.keys(baseline), ...Object.keys(current)])].sort();
  for (const skillId of skillIds) {
    const before = baseline[skillId] ?? {};
    const after = current[skillId] ?? {};
    const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const path of paths) {
      const change = classify(skillId, path, before[path] ?? null, after[path] ?? null);
      if (change) drift.push(change);
    }
  }
  return drift;
}

const KIND_LABEL: Record<SchemaDriftKind, string> = {
  'added-optional': '新增可选字段',
  'added-required': '新增必填字段',
  removed: '删除字段',
  'became-optional': '必填放宽为可选',
  'became-required': '可选收严为必填',
  'type-changed': '类型变更',
  'enum-widened': '枚举加值',
  'enum-narrowed': '枚举收窄',
  'enum-added': '枚举声明化（原本只写在 desc）',
  'enum-removed': '枚举声明退化（退回自由文本）',
};

const SEVERITY_TAG: Record<SchemaDriftSeverity, string> = {
  safe: '[安全]',
  review: '[需认领]',
  breaking: '[破坏历史]',
};

/**
 * 把漂移翻译成能直接指导处置的文本。`breaking` 与 `review` 的提示必须点明
 * 「老日志会怎样」——这是本门禁存在的唯一理由。
 */
export function formatSchemaDrift(drift: SchemaDrift[]): string[] {
  return drift.map((item) => {
    const lines = [`${SEVERITY_TAG[item.severity]} ${item.skillId}:${item.path} — ${KIND_LABEL[item.kind]}`];
    if (item.kind === 'added-required') {
      lines.push('  历史日志/快照里没有这个键，按新 schema 重放会全部判 missing-required；离线回归必须按 systemPromptVersion 分段比较。');
    } else if (item.kind === 'became-required') {
      lines.push('  老数据里该键可能缺席，收严后历史回合会开始判失败。');
    } else if (item.kind === 'removed') {
      lines.push('  删除后仍在读它的下游不报错、只静默拿到 undefined/null（learning_signal 实证：退役后五层读取链全部读空）；请先 rg 引用面，或一并清掉读取方。');
    } else if (item.kind === 'enum-narrowed') {
      lines.push('  历史输出可能持有被移除的枚举值，重放会判 enum-out-of-range。');
    } else if (item.kind === 'type-changed') {
      lines.push('  历史输出按旧类型写入，新 schema 下会判 type-mismatch。');
    } else if (item.kind === 'enum-removed') {
      lines.push('  字段退回自由文本：严格校验面变窄为无，等价于静默放宽（与 strict-activation 门禁同类风险）。');
    }
    return lines.join('\n');
  });
}

export function summarizeDrift(drift: SchemaDrift[]): { safe: number; review: number; breaking: number } {
  const summary = { safe: 0, review: 0, breaking: 0 };
  for (const item of drift) summary[item.severity] += 1;
  return summary;
}
