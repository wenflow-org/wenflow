/**
 * 字段血缘一致性门禁：
 * - prompts/field-lineage.yaml 是编辑真源，TS 内置 FIELD_LINEAGE 只作兜底，二者必须一致；
 * - 每条 skillId 必须登记在 prompts/skills.yaml 的活跃清单里；
 * - 不允许重复的 skillId::field 键。
 */
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { FIELD_LINEAGE, type FieldLineageEntry } from '../services/prompt-lab/field-lineage';
import { PROMPTS_ROOT } from '../services/prompt-lab/prompt-paths';

interface RawLineageFile {
  entries?: unknown;
}

function isEntry(value: unknown): value is FieldLineageEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.skillId === 'string' &&
    typeof entry.field === 'string' &&
    Array.isArray(entry.consumers) &&
    entry.consumers.every((c) => typeof c === 'string') &&
    (entry.note === undefined || typeof entry.note === 'string')
  );
}

function keyOf(entry: FieldLineageEntry): string {
  return `${entry.skillId}::${entry.field}`;
}

function signature(entry: FieldLineageEntry): string {
  return JSON.stringify({ consumers: entry.consumers, note: entry.note ?? null });
}

function loadYamlEntries(errors: string[]): FieldLineageEntry[] {
  const file = path.join(PROMPTS_ROOT, 'field-lineage.yaml');
  if (!fs.existsSync(file)) {
    errors.push(`缺少血缘真源文件：${file}`);
    return [];
  }
  let parsed: RawLineageFile;
  try {
    parsed = (yaml.load(fs.readFileSync(file, 'utf8')) as RawLineageFile) ?? {};
  } catch (error) {
    errors.push(`血缘 YAML 解析失败：${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
  if (!Array.isArray(parsed.entries) || parsed.entries.length === 0) {
    errors.push('field-lineage.yaml 的 entries 必须是非空数组');
    return [];
  }
  const invalid = parsed.entries.findIndex((entry) => !isEntry(entry));
  if (invalid >= 0) {
    errors.push(`field-lineage.yaml 第 ${invalid + 1} 条 entry 结构非法`);
    return [];
  }
  return parsed.entries as FieldLineageEntry[];
}

function loadActiveSkillIds(errors: string[]): Set<string> {
  const file = path.join(PROMPTS_ROOT, 'skills.yaml');
  try {
    const parsed = yaml.load(fs.readFileSync(file, 'utf8')) as { skills?: unknown } | null;
    const skillIds = Array.isArray(parsed?.skills)
      ? parsed.skills
          .map((skill) => (skill && typeof skill === 'object' ? (skill as { skillId?: unknown }).skillId : undefined))
          .filter((id): id is string => typeof id === 'string')
      : [];
    if (skillIds.length === 0) {
      errors.push('prompts/skills.yaml 缺少带 skillId 的活跃 skill 登记');
      return new Set();
    }
    return new Set(skillIds);
  } catch (error) {
    errors.push(`skills.yaml 解析失败：${error instanceof Error ? error.message : String(error)}`);
    return new Set();
  }
}

const errors: string[] = [];
const yamlEntries = loadYamlEntries(errors);
const activeSkills = loadActiveSkillIds(errors);

const yamlMap = new Map<string, FieldLineageEntry>();
for (const entry of yamlEntries) {
  const key = keyOf(entry);
  if (yamlMap.has(key)) errors.push(`field-lineage.yaml 存在重复键：${key}`);
  yamlMap.set(key, entry);
  if (activeSkills.size > 0 && !activeSkills.has(entry.skillId)) {
    errors.push(`field-lineage.yaml 引用了未注册为活跃 skill 的 skillId：${entry.skillId}`);
  }
}

const tsMap = new Map<string, FieldLineageEntry>();
for (const entry of FIELD_LINEAGE) {
  const key = keyOf(entry);
  if (tsMap.has(key)) errors.push(`field-lineage.ts FIELD_LINEAGE 存在重复键：${key}`);
  tsMap.set(key, entry);
}

for (const [key, yamlEntry] of yamlMap) {
  const tsEntry = tsMap.get(key);
  if (!tsEntry) {
    errors.push(`FIELD_LINEAGE 缺少与 YAML 一致的条目：${key}`);
    continue;
  }
  if (signature(yamlEntry) !== signature(tsEntry)) {
    errors.push(`FIELD_LINEAGE 与 YAML 内容不一致：${key}（consumers/note 漂移）`);
  }
}
for (const key of tsMap.keys()) {
  if (!yamlMap.has(key)) errors.push(`FIELD_LINEAGE 含 YAML 未登记的陈旧条目：${key}`);
}

if (errors.length > 0) {
  console.error('[field-lineage] ✗ 字段血缘一致性检查失败：');
  for (const error of errors) console.error(`  - ${error}`);
  console.error('[field-lineage] 修复：以 prompts/field-lineage.yaml 为真源，同步 backend/src/services/prompt-lab/field-lineage.ts 的 FIELD_LINEAGE 兜底表');
  process.exit(1);
}

console.log(`[field-lineage] ✓ YAML 与内置兜底表一致（${yamlEntries.length} 条，skillId 均在 skills.yaml 活跃清单内）`);
