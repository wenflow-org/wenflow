/**
 * v4 核心文件 canonical 序列化器（表单模式回写）
 *
 * 职责：
 * - serializeCoreFile：CoreFile → 确定性 YAML 文本（固定键序 + 标准文件头），
 *   输出保证可被 parseCoreFile 重新解析（round-trip）。
 * - normalizeCoreFormInput：网页表单提交的松散 JSON → CoreFile 形状，
 *   仅做类型矫正与兜底；语义校验仍由 parseCoreFile 单点承担。
 */
import { isDeepStrictEqual } from 'util';
import yaml from 'js-yaml';
import {
  CORE_CHANNELS,
  CORE_FAILURE_POLICIES,
  CORE_FIELD_TYPES,
  CORE_OUTPUT_MEDIA,
  CORE_RULE_SCOPES,
  isStructuredCoreRule,
  parseInputRef,
  type CoreChannel,
  type CoreFailurePolicy,
  type CoreFile,
  type CoreInputRef,
  type CoreFileIssue,
  type CoreOutputMedia,
  type CoreRuleEntry,
  type CoreRuleScope,
} from './core-file-loader';

/** 表单提交的核心文件松散形状（全部可选，缺省由 normalize 兜底） */
export interface CoreFormInput {
  skillId?: unknown;
  baseVersion?: unknown;
  coreVersion?: unknown;
  identity?: unknown;
  channels?: unknown;
  stateAdvance?: unknown;
  inputs?: unknown;
  rules?: unknown;
  fields?: unknown;
  constraints?: unknown;
  examples?: unknown;
  params?: unknown;
  deltaOutput?: unknown;
  outputMedia?: unknown;
}

function asTrimmedStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0);
}

function asRuleEntryList(value: unknown): CoreRuleEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: CoreRuleEntry[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) entries.push(trimmed);
      continue;
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      const when = typeof obj.when === 'string' ? obj.when.trim() : '';
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      const rawScope = typeof obj.scope === 'string' ? obj.scope.trim() : '';
      const scope = (CORE_RULE_SCOPES as readonly string[]).includes(rawScope)
        ? (rawScope as CoreRuleScope)
        : undefined;
      if (when || text) {
        entries.push({ when, ...(scope ? { scope } : {}), text });
      }
    }
  }
  return entries;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  const num = typeof value === 'string' ? Number(value) : value;
  return typeof num === 'number' && Number.isFinite(num) ? num : fallback;
}

/**
 * 表单 JSON → CoreFile。
 * 注意：这里不做语义校验（键名/类型词表/必填由 parseCoreFile 复核），
 * 只把输入矫正到可序列化的形状；明显无法矫正的字段返回 diagnostics。
 */
export function normalizeCoreFormInput(
  input: unknown,
  skillId: string
): { ok: boolean; core: CoreFile; diagnostics: CoreFileIssue[] } {
  const diagnostics: CoreFileIssue[] = [];
  const raw = (input && typeof input === 'object' ? input : {}) as CoreFormInput;

  const channels = asTrimmedStringList(raw.channels).filter((c) =>
    (CORE_CHANNELS as readonly string[]).includes(c)
  ) as CoreChannel[];

  const normalizeFieldList = (items: unknown[]): CoreFile['fields'] =>
    items
      .filter((field) => field && typeof field === 'object')
      .map((field): CoreFile['fields'][number] => {
        const item = field as Record<string, unknown>;
        const baseType = String(item.type ?? 'string').trim().replace(/\?$/, '');
        const type = (CORE_FIELD_TYPES as readonly string[]).includes(baseType)
          ? `${baseType}${String(item.type ?? '').trim().endsWith('?') ? '?' : ''}`
          : String(item.type ?? 'string').trim();
        const spec: CoreFile['fields'][number] = {
          name: String(item.name ?? '').trim(),
          type,
          optional: type.endsWith('?'),
          desc: String(item.desc ?? '').trim(),
          turn: item.turn === true,
        };
        // Q11：结构化 enum 候选值 / 嵌套 object 子字段需 round-trip 保留（与 core-file-loader 读取口径一致）
        const enumValues = Array.isArray(item.enumValues)
          ? item.enumValues.map((v) => String(v).trim()).filter((v) => v.length > 0)
          : [];
        if (enumValues.length) spec.enumValues = enumValues;
        if (Array.isArray(item.properties) && item.properties.length) {
          spec.properties = normalizeFieldList(item.properties);
        }
        return spec;
      })
      .filter((field) => field.name || field.desc);

  const fields = normalizeFieldList(Array.isArray(raw.fields) ? raw.fields : []);

  const rawParams = (raw.params && typeof raw.params === 'object' ? raw.params : {}) as Record<string, unknown>;
  const failurePolicy = (CORE_FAILURE_POLICIES as readonly string[]).includes(String(rawParams.failurePolicy))
    ? (String(rawParams.failurePolicy) as CoreFailurePolicy)
    : 'retry';
  const maxTokensRaw = asFiniteNumber(rawParams.maxTokens, 8000);
  const maxTokens = Number.isInteger(maxTokensRaw) && maxTokensRaw > 0 ? maxTokensRaw : 8000;

  const outputMedia = (CORE_OUTPUT_MEDIA as readonly string[]).includes(String(raw.outputMedia))
    ? (String(raw.outputMedia) as CoreOutputMedia)
    : 'json';

  const inputs = (Array.isArray(raw.inputs) ? raw.inputs : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const entry = item as Record<string, unknown>;
      const ref = String(entry.ref ?? '').trim();
      const note = String(entry.note ?? '').trim();
      const name = String(entry.name ?? '').trim();
      const type = String(entry.type ?? '').trim();
      const desc = String(entry.desc ?? '').trim();
      return { ref, note, name, type, desc };
    })
    .filter((entry) => entry.ref)
    .map((entry) => {
      const parts = parseInputRef(entry.ref);
      const base: CoreInputRef = {
        ref: entry.ref,
        kind: parts?.kind || 'skill',
        skill: parts?.kind === 'skill' ? parts.skill : '',
        fieldPath: parts?.kind === 'skill' ? parts.fieldPath : '',
        sandboxPath: parts?.kind === 'sandbox' ? parts.path : '',
        userPath: parts?.kind === 'user' ? parts.path : '',
      };
      if (entry.name) base.name = entry.name;
      if (entry.type) base.type = entry.type;
      if (entry.desc) base.desc = entry.desc;
      if (entry.note) base.note = entry.note;
      return base;
    });

  const examples = asTrimmedStringList(raw.examples);

  const core: CoreFile = {
    skillId,
    baseVersion: Math.max(1, Math.floor(asFiniteNumber(raw.baseVersion, 1))),
    // 发布流水号随表单回传时原样保留：编辑器保存不得把它擦掉（2026-12-01 起 yaml 自描述）
    ...(typeof raw.coreVersion === 'number' && Number.isInteger(raw.coreVersion) && raw.coreVersion >= 1
      ? { coreVersion: raw.coreVersion }
      : {}),
    identity: String(raw.identity ?? '').trim(),
    channels,
    stateAdvance: raw.stateAdvance === true,
    ...(inputs.length ? { inputs } : {}),
    rules: asRuleEntryList(raw.rules),
    fields,
    constraints: asRuleEntryList(raw.constraints),
    params: {
      temperature: asFiniteNumber(rawParams.temperature, 0.5),
      maxTokens,
      failurePolicy,
    },
    ...(examples.length ? { examples } : {}),
    deltaOutput: raw.deltaOutput === true,
    outputMedia,
  };

  // 语义校验（必填/词表/键名）由路由侧 parseCoreFile 单点复核；此处只负责形状矫正
  return { ok: true, core, diagnostics };
}

/**
 * CoreFile → 确定性 YAML。
 * 键序固定；多行字符串由 js-yaml 自动使用块标量；可选键缺省不输出。
 * headerComment：原文件的头部注释块（逐 # 行原样保留，如 M1 基准血缘信息）；
 * 缺省使用标准头。
 */
export function serializeCoreFile(core: CoreFile, headerComment?: string): string {
  // Q11：结构化 enumValues / 嵌套 properties 需 round-trip 保留（与 core-file-loader 读取口径一致）
  const serializeFieldList = (items: CoreFile['fields']): Record<string, unknown>[] =>
    items.map((field) => ({
      name: field.name,
      type: field.type,
      desc: field.desc,
      ...(field.turn ? { turn: true } : {}),
      ...(field.enumValues && field.enumValues.length ? { enumValues: field.enumValues } : {}),
      ...(field.properties && field.properties.length
        ? { properties: serializeFieldList(field.properties) }
        : {}),
    }));

  const doc: Record<string, unknown> = {
    skillId: core.skillId,
    baseVersion: core.baseVersion,
    ...(typeof core.coreVersion === 'number' ? { coreVersion: core.coreVersion } : {}),
    identity: core.identity,
    channels: core.channels,
    stateAdvance: core.stateAdvance,
    ...(core.inputs?.length
      ? {
          inputs: core.inputs.map((input) => ({
            ...(input.name ? { name: input.name } : {}),
            ...(input.type ? { type: input.type } : {}),
            ...(input.desc ? { desc: input.desc } : {}),
            ref: input.ref,
            ...(input.note ? { note: input.note } : {}),
          })),
        }
      : {}),
    rules: core.rules.map((entry) =>
      isStructuredCoreRule(entry)
        ? { when: entry.when, ...(entry.scope ? { scope: entry.scope } : {}), text: entry.text }
        : entry
    ),
    fields: serializeFieldList(core.fields),
    constraints: core.constraints.map((entry) =>
      isStructuredCoreRule(entry)
        ? { when: entry.when, ...(entry.scope ? { scope: entry.scope } : {}), text: entry.text }
        : entry
    ),
    ...(core.examples && core.examples.length ? { examples: core.examples } : {}),
    params: {
      temperature: core.params.temperature,
      maxTokens: core.params.maxTokens,
      failurePolicy: core.params.failurePolicy,
    },
    deltaOutput: core.deltaOutput,
    outputMedia: core.outputMedia,
  };
  const body = yaml.dump(doc, {
    lineWidth: -1,
    noRefs: true,
    noCompatMode: true,
    quotingType: '"',
  });
  const header = headerComment?.trim()
    ? `${headerComment.trimEnd()}\n`
    : [
        `# v4 核心文件：${core.skillId}（SKILL_PROTOCOL_V4 §2）`,
        `# 由 Skill 设计页「协议」表单生成；编译在内存发生，无 md 产物（2026-12-01）`,
        '',
      ].join('\n');
  return `${header}${body}`;
}

/** 去掉加载期填充的 filePath（不参与语义比较） */
function withoutFileRef(core: CoreFile): Omit<CoreFile, 'filePath'> {
  const { filePath: _filePath, ...rest } = core;
  void _filePath;
  return rest;
}

/**
 * 语义等价比较（忽略 filePath）。
 * 供表单「无编辑保存」守卫复用：等价时直接沿用磁盘原文本，避免确定性序列化器
 * 把原文的键序 / 引号 / 块标量风格整体改写（#9：不做任何编辑也会产生纯格式 diff）。
 */
export function coreFileSemanticallyEqual(a: CoreFile, b: CoreFile): boolean {
  return isDeepStrictEqual(withoutFileRef(a), withoutFileRef(b));
}

/** 提取 YAML 文本开头的连续注释块（# 行，允许行间空行），无则返回 undefined */
export function extractHeaderComment(yamlText: string): string | undefined {
  const lines = yamlText.split('\n');
  const header: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      header.push(line);
      continue;
    }
    if (trimmed === '' && header.length > 0) {
      // 注释块内的空行保留，但若之后没有更多注释行会在末尾裁剪
      header.push(line);
      continue;
    }
    break;
  }
  while (header.length && header[header.length - 1].trim() === '') header.pop();
  return header.length ? header.join('\n') : undefined;
}
