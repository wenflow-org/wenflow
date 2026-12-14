/**
 * v4 核心文件（core.yaml）加载器 —— SKILL_PROTOCOL_V4 §2
 *
 * 设计原则：
 * - 核心文件是业务逻辑的唯一真相源（SSOT），位于 prompts/core/<skillId>.yaml，进 git
 * - 只含业务要素：identity / channels / rules / fields / constraints / params
 * - JSON 输出格式等包装指令由编译器全局注入，禁止写入核心文件
 * - 解析容错：单文件错误进入 diagnostics，不阻断其他文件（对标 prompt-files/loader.ts）
 */

import * as fs from 'fs';
import * as path from 'path';
import crypto from 'crypto';
import yaml from 'js-yaml';
import { CORE_FIELD_TYPES, FAILURE_POLICY_CORE } from '../yaml-vocabulary';
import {
  CORE_RULE_SCOPES,
  formatConditionalRuleMarker,
  validateConditionSyntax,
  type CoreRuleScope,
} from './conditional-rules';

export { CORE_RULE_SCOPES, type CoreRuleScope } from './conditional-rules';

/** 结构化条件规则/约束（{ when, scope?, text }） */
export interface CoreStructuredRule {
  when: string;
  scope?: CoreRuleScope;
  text: string;
}

/** core.yaml 的 rules / constraints 条目：普通字符串或结构化条件对象 */
export type CoreRuleEntry = string | CoreStructuredRule;

export function isStructuredCoreRule(entry: CoreRuleEntry): entry is CoreStructuredRule {
  return typeof entry === 'object' && entry !== null && typeof entry.when === 'string';
}

export function coreRuleText(entry: CoreRuleEntry): string {
  return typeof entry === 'string' ? entry : entry.text;
}

export function coreRuleToCompiledText(entry: CoreRuleEntry): string {
  return typeof entry === 'string' ? entry : formatConditionalRuleMarker(entry.when, entry.text, entry.scope);
}

/** 兼容 re-export：既有 import 路径（core-yaml-writer 等）保持不变，定义单一化到 yaml-vocabulary */
export { CORE_FIELD_TYPES, FAILURE_POLICY_CORE } from '../yaml-vocabulary';

/** 核心文件目录解析：默认仓库根 prompts/core/，可用 CORE_FILES_DIR 覆盖 */
export const CORE_FILES_DIR = process.env.CORE_FILES_DIR
  ? path.resolve(process.env.CORE_FILES_DIR)
  : path.resolve(__dirname, '../../../../prompts/core');

/** 核心文件大小上限（1MB）：超过视为异常，跳过并记录诊断，防止超大文件拖垮目录扫描 */
const MAX_CORE_FILE_SIZE_BYTES = 1024 * 1024;

/** §3.1 六大输入材料池 */
export const CORE_CHANNELS = ['dialogue', 'state', 'task', 'evidence', 'learner', 'path'] as const;
export type CoreChannel = (typeof CORE_CHANNELS)[number];

/** §2.3 字段类型受控词表（不含 ? 后缀；定义单一源：yaml-vocabulary，此处兼容 re-export） */
export const CORE_FAILURE_POLICIES = FAILURE_POLICY_CORE;
export type CoreFailurePolicy = (typeof CORE_FAILURE_POLICIES)[number];

/** §2.4.3 平台包装字段（与 SkillResult/meta 碰撞者）：禁止出现在 fields 表 */
export const FORBIDDEN_PLATFORM_FIELDS = ['success', 'quality', 'stage', 'raw'] as const;

const FIELD_NAME_PATTERN = /^[a-z][A-Za-z0-9_]*$/;

/**
 * 递归解析字段声明：可选地带上**结构化** `enumValues` / 嵌套 `properties`（Q11 前置）。
 * 两者缺省时行为与旧版完全一致（向后兼容）。
 */
function parseFieldDeclaration(field: Record<string, unknown>): CoreFieldSpec {
  const type = String(field.type ?? '').trim();
  const spec: CoreFieldSpec = {
    name: String(field.name ?? '').trim(),
    type,
    optional: type.endsWith('?'),
    desc: String(field.desc ?? '').trim(),
    turn: field.turn === true,
  };
  const enumValues = asStringList(field.enumValues);
  if (enumValues && enumValues.length) {
    const cleaned = enumValues.map((value) => value.trim()).filter((value) => value.length > 0);
    if (cleaned.length) spec.enumValues = cleaned;
  }
  if (Array.isArray(field.properties) && field.properties.length) {
    const nested = field.properties
      .filter((item): item is Record<string, unknown> => isPlainObject(item))
      .map((item) => parseFieldDeclaration(item));
    if (nested.length) spec.properties = nested;
  }
  return spec;
}

export interface CoreFieldSpec {
  name: string;
  /** 受控类型，可带 ? 后缀（如 `object?`） */
  type: string;
  /** type 带 ? 后缀时 true */
  optional: boolean;
  /** 功能描述（生成指令） */
  desc: string;
  /** 当轮消费即弃 */
  turn: boolean;
  /**
   * enum 的候选值（结构化声明，可选；缺省时 enum 值只在 desc 里，无法生成 strict schema）。
   * 仅对 `enum` 类型有意义。
   */
  enumValues?: string[];
  /**
   * object / object[] 的子字段（结构化声明，可选；递归同构）。
   * 缺省时子字段只在 desc 里，strict JSON Schema 会误拒未声明子字段。
   */
  properties?: CoreFieldSpec[];
}

export interface CoreFileParams {
  temperature: number;
  maxTokens: number;
  failurePolicy: CoreFailurePolicy;
}

/**
 * §2.5 输入契约声明。ref 前缀 = 来源分类（kind）：
 * - skill:<skillId>.<fieldPath>：上游 Skill 的模型输出字段
 * - sandbox:<agentId>.<key>：编排层注入/确定性定帧/状态池（沙盘路径）
 * - user:<path>：用户/平台注入（自文档化；运行时由执行信封承载）
 */
export interface CoreInputRef {
  /** 原始引用，如 skill:path-planning.milestones / sandbox:path.normalizedInput / user:latestMessage */
  ref: string;
  kind: 'skill' | 'sandbox' | 'user';
  /** 上游 skillId（不含 skill: 前缀）；kind=sandbox/user 时为空 */
  skill: string;
  /** 上游输出字段路径；kind=sandbox/user 时为空 */
  fieldPath: string;
  /** 沙盘路径（不含 sandbox: 前缀，形如 path.normalizedInput）；kind=skill/user 时为空 */
  sandboxPath: string;
  /** 用户注入路径（不含 user: 前缀）；kind≠user 时为空 */
  userPath: string;
  /** 输入别名（写 Prompt 时可引用的名字，可选） */
  name?: string;
  /** 类型（复用 §2.3 受控词表，可选） */
  type?: string;
  /** 用途说明（可选） */
  desc?: string;
  /** 旧版 note（保留兼容） */
  note?: string;
}

const INPUT_REF_PATTERN = /^skill:([a-z0-9][a-z0-9-]*)\.([A-Za-z0-9_.[\]-]+)$/;
const SANDBOX_REF_PATTERN = /^sandbox:([A-Za-z0-9_.[\]-]+)$/;
const USER_REF_PATTERN = /^user:([A-Za-z0-9_.[\]-]+)$/;

export type ParsedInputRef =
  | { kind: 'skill'; skill: string; fieldPath: string }
  | { kind: 'sandbox'; path: string }
  | { kind: 'user'; path: string };

/** 解析 inputs ref（skill:/sandbox:/user: 三前缀）；不合法返回 null */
export function parseInputRef(ref: string): ParsedInputRef | null {
  const trimmed = ref.trim();
  const skillMatch = INPUT_REF_PATTERN.exec(trimmed);
  if (skillMatch) return { kind: 'skill', skill: skillMatch[1], fieldPath: skillMatch[2] };
  const sandboxMatch = SANDBOX_REF_PATTERN.exec(trimmed);
  if (sandboxMatch) return { kind: 'sandbox', path: sandboxMatch[1] };
  const userMatch = USER_REF_PATTERN.exec(trimmed);
  if (userMatch) return { kind: 'user', path: userMatch[1] };
  return null;
}

export interface CoreFile {
  skillId: string;
  baseVersion: number;
  /**
   * 已发布的核心版本号（发布流程递增；2026-12-01 起由 yaml 自描述，不再依赖编译产物 frontmatter）。
   * 不参与 coreHash（见 computeCoreHash），缺省视为未发布。
   */
  coreVersion?: number;
  identity: string;
  channels: CoreChannel[];
  stateAdvance: boolean;
  /** 上游字段输入声明（§2.5，可选；编译进「使用通道」块，供 handoff 对账与血缘推导） */
  inputs?: CoreInputRef[];
  rules: CoreRuleEntry[];
  fields: CoreFieldSpec[];
  constraints: CoreRuleEntry[];
  params: CoreFileParams;
  examples?: string[];
  /** §5.4 Delta 试验条款 */
  deltaOutput: boolean;
  /** 输出媒介（默认 json；markdown/text 时编译器注入非 JSON 交付条款） */
  outputMedia: CoreOutputMedia;
  /** 文件绝对路径（加载时填充，不参与哈希） */
  filePath?: string;
}

export interface CoreFileIssue {
  code: string;
  message: string;
}

export interface CoreFileDiagnostic {
  filePath: string;
  code: 'read-error' | 'yaml-parse-error' | 'schema-error' | 'file-too-large';
  message: string;
  issues?: CoreFileIssue[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const list = value.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
  return list.length === value.length ? list : null;
}

const KNOWN_TOP_LEVEL_KEYS = new Set([
  'skillId',
  'baseVersion',
  'coreVersion',
  'identity',
  'channels',
  'stateAdvance',
  'inputs',
  'rules',
  'fields',
  'constraints',
  'params',
  'examples',
  'deltaOutput',
  'outputMedia',
]);

/** 输出媒介（§4.3 注入条款分支依据；默认 json） */
export const CORE_OUTPUT_MEDIA = ['json', 'markdown', 'text'] as const;
export type CoreOutputMedia = (typeof CORE_OUTPUT_MEDIA)[number];

const STRUCTURED_RULE_KEYS = new Set(['when', 'scope', 'text']);
const LEGACY_WHEN_PREFIX = /^〔when:(.*?)(?:;\s*scope:(session|path|turn))?〕/;

function validateRuleEntryList(
  rawList: unknown,
  kind: 'rules' | 'constraints',
  issues: CoreFileIssue[]
): void {
  if (!Array.isArray(rawList)) return;
  rawList.forEach((entry, index) => {
    const label = `${kind}[${index}]`;
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (!trimmed) {
        issues.push({ code: `${kind}-item-invalid`, message: `${label} 不能为空字符串` });
        return;
      }
      const marker = LEGACY_WHEN_PREFIX.exec(trimmed);
      if (marker && !validateConditionSyntax(marker[1].trim())) {
        issues.push({
          code: `${kind}-when-invalid`,
          message: `${label} 条件语法不合法：${marker[1].trim()}`,
        });
      }
      return;
    }
    if (isPlainObject(entry)) {
      for (const key of Object.keys(entry)) {
        if (!STRUCTURED_RULE_KEYS.has(key)) {
          issues.push({ code: `${kind}-unknown-key`, message: `${label} 含未知键：${key}` });
        }
      }
      const when = asNonEmptyString(entry.when);
      if (when == null || !validateConditionSyntax(when)) {
        issues.push({
          code: `${kind}-when-invalid`,
          message: `${label}.when 必填且必须是合法的条件表达式`,
        });
      }
      if (asNonEmptyString(entry.text) == null) {
        issues.push({ code: `${kind}-text-required`, message: `${label}.text 必填且为非空字符串` });
      }
      if (entry.scope !== undefined && entry.scope !== null) {
        if (typeof entry.scope !== 'string' || !(CORE_RULE_SCOPES as readonly string[]).includes(entry.scope)) {
          issues.push({
            code: `${kind}-scope-invalid`,
            message: `${label}.scope 必须是 ${CORE_RULE_SCOPES.join(' | ')}`,
          });
        }
      }
      return;
    }
    issues.push({
      code: `${kind}-item-invalid`,
      message: `${label} 必须是字符串或 { when, scope?, text } 对象`,
    });
  });
}

function normalizeRuleEntryList(rawList: unknown[]): CoreRuleEntry[] {
  return rawList.map((entry) => {
    if (typeof entry === 'string') return entry.trim();
    const item = entry as Record<string, unknown>;
    const scope = asNonEmptyString(item.scope) as CoreRuleScope | null;
    return {
      when: String(item.when).trim(),
      ...(scope ? { scope } : {}),
      text: String(item.text).trim(),
    };
  });
}

/**
 * 校验核心文件形状（SKILL_PROTOCOL_V4 §2.2/§2.3/§2.4）。
 * 收集全部问题，不提前返回；返回的 issues 为空即合法。
 */
export function validateCoreFileShape(raw: unknown): CoreFileIssue[] {
  const issues: CoreFileIssue[] = [];
  if (!isPlainObject(raw)) {
    return [{ code: 'not-an-object', message: '核心文件必须是 YAML 对象' }];
  }

  for (const key of Object.keys(raw)) {
    if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
      issues.push({ code: 'unknown-key', message: `未知顶层键：${key}` });
    }
  }

  if (asNonEmptyString(raw.skillId) == null) {
    issues.push({ code: 'skillId-required', message: 'skillId 必填且为非空字符串' });
  }

  if (typeof raw.baseVersion !== 'number' || !Number.isInteger(raw.baseVersion) || raw.baseVersion < 1) {
    issues.push({ code: 'baseVersion-invalid', message: 'baseVersion 必须是 >= 1 的整数' });
  }

  if (raw.coreVersion !== undefined) {
    if (typeof raw.coreVersion !== 'number' || !Number.isInteger(raw.coreVersion) || raw.coreVersion < 1) {
      issues.push({ code: 'coreVersion-invalid', message: 'coreVersion 若填写必须是 >= 1 的整数' });
    }
  }

  if (asNonEmptyString(raw.identity) == null) {
    issues.push({ code: 'identity-required', message: 'identity 必填且为非空字符串' });
  }

  // channels：六池子集，至少一个
  if (!Array.isArray(raw.channels) || raw.channels.length === 0) {
    issues.push({ code: 'channels-required', message: 'channels 必填且至少声明一个材料池' });
  } else {
    for (const channel of raw.channels) {
      if (!CORE_CHANNELS.includes(channel as CoreChannel)) {
        issues.push({
          code: 'channel-unknown',
          message: `未知材料池：${String(channel)}（可选：${CORE_CHANNELS.join('/')}）`,
        });
      }
    }
  }

  // inputs：可选；每项 { ref: skill:<skillId>.<fieldPath> | sandbox:<path> | user:<path>, name?, type?, desc?, note? }
  if (raw.inputs !== undefined && raw.inputs !== null) {
    if (!Array.isArray(raw.inputs)) {
      issues.push({ code: 'inputs-invalid', message: 'inputs 必须是数组：每项 { ref, name?, type?, desc?, note? }' });
    } else {
      const seenRefs = new Set<string>();
      const seenNames = new Set<string>();
      raw.inputs.forEach((item, index) => {
        const label = `inputs[${index}]`;
        if (!isPlainObject(item)) {
          issues.push({ code: 'input-not-object', message: `${label} 必须是对象 { ref, name?, type?, desc?, note? }` });
          return;
        }
        const ref = asNonEmptyString(item.ref);
        if (ref == null) {
          issues.push({ code: 'input-ref-required', message: `${label}.ref 必填（形如 skill:path-planning.milestones 或 sandbox:path.normalizedInput）` });
        } else {
          if (!parseInputRef(ref)) {
            issues.push({
              code: 'input-ref-invalid',
              message: `${label}.ref "${ref}" 格式不合法（应为 skill:<skillId>.<fieldPath> / sandbox:<path> / user:<path>）`,
            });
          }
          if (seenRefs.has(ref)) {
            issues.push({ code: 'input-ref-duplicate', message: `输入声明重复：${ref}` });
          }
          seenRefs.add(ref);
        }
        const name = asNonEmptyString(item.name);
        if (name != null) {
          if (seenNames.has(name)) {
            issues.push({ code: 'input-name-duplicate', message: `${label}.name "${name}" 与既有输入别名重复` });
          }
          seenNames.add(name);
        }
        if (item.type !== undefined && item.type !== null) {
          if (typeof item.type !== 'string') {
            issues.push({ code: 'input-type-invalid', message: `${label}.type 必须是字符串（复用 §2.3 受控词表）` });
          } else {
            const base = item.type.trim().replace(/\?$/, '');
            if (!(CORE_FIELD_TYPES as readonly string[]).includes(base)) {
              issues.push({
                code: 'input-type-unknown',
                message: `${label}.type "${item.type}" 不在受控词表（${CORE_FIELD_TYPES.join(' | ')}，可带 ? 后缀）`,
              });
            }
          }
        }
        if (item.desc !== undefined && item.desc !== null && typeof item.desc !== 'string') {
          issues.push({ code: 'input-desc-invalid', message: `${label}.desc 必须是字符串` });
        }
        if (item.note !== undefined && item.note !== null && typeof item.note !== 'string') {
          issues.push({ code: 'input-note-invalid', message: `${label}.note 必须是字符串` });
        }
      });
    }
  }

  // rules：非空数组（string | { when, scope?, text }）
  if (!Array.isArray(raw.rules) || raw.rules.length === 0) {
    issues.push({ code: 'rules-required', message: 'rules 必填且至少一条非空条目' });
  } else {
    validateRuleEntryList(raw.rules, 'rules', issues);
  }

  // fields：至少一行，逐行校验
  if (!Array.isArray(raw.fields) || raw.fields.length === 0) {
    issues.push({ code: 'fields-required', message: 'fields 必填且至少一行' });
  } else {
    const seen = new Set<string>();
    raw.fields.forEach((field, index) => {
      const label = `fields[${index}]`;
      if (!isPlainObject(field)) {
        issues.push({ code: 'field-not-object', message: `${label} 必须是对象 {name, type, desc}` });
        return;
      }
      const name = asNonEmptyString(field.name);
      if (name == null) {
        issues.push({ code: 'field-name-required', message: `${label}.name 必填` });
      } else {
        if (!FIELD_NAME_PATTERN.test(name)) {
          issues.push({
            code: 'field-name-invalid',
            message: `${label}.name "${name}" 必须小写字母开头，仅含字母/数字/下划线`,
          });
        }
        if ((FORBIDDEN_PLATFORM_FIELDS as readonly string[]).includes(name)) {
          issues.push({
            code: 'field-name-platform',
            message: `${label}.name "${name}" 是平台包装字段，禁止出现在字段表（§2.4.3）`,
          });
        }
        if (seen.has(name)) {
          issues.push({ code: 'field-name-duplicate', message: `字段名重复：${name}` });
        }
        seen.add(name);
      }
      const type = asNonEmptyString(field.type);
      if (type == null) {
        issues.push({ code: 'field-type-required', message: `${label}.type 必填` });
      } else {
        const base = type.replace(/\?$/, '');
        if (!(CORE_FIELD_TYPES as readonly string[]).includes(base)) {
          issues.push({
            code: 'field-type-unknown',
            message: `${label}.type "${type}" 不在受控词表（${CORE_FIELD_TYPES.join(' | ')}，可带 ? 后缀）`,
          });
        }
      }
      if (asNonEmptyString(field.desc) == null) {
        issues.push({ code: 'field-desc-required', message: `${label}.desc 必填（功能描述即生成指令）` });
      }
      if (field.turn !== undefined && typeof field.turn !== 'boolean') {
        issues.push({ code: 'field-turn-invalid', message: `${label}.turn 必须是布尔值` });
      }
      if (field.enumValues !== undefined) {
        const values = asStringList(field.enumValues);
        if (!values || values.length === 0) {
          issues.push({ code: 'field-enumValues-invalid', message: `${label}.enumValues 必须是非空字符串数组` });
        }
      }
      if (field.properties !== undefined) {
        const baseType = String(field.type ?? '').replace(/\?$/, '');
        if (!Array.isArray(field.properties) || field.properties.length === 0) {
          issues.push({ code: 'field-properties-invalid', message: `${label}.properties 必须是非空对象数组` });
        } else if (baseType !== 'object' && baseType !== 'object[]') {
          issues.push({ code: 'field-properties-unsupported', message: `${label}.properties 仅适用于 object / object[]` });
        }
      }
    });
  }

  // constraints：必填，可为空数组（string | { when, scope?, text }）
  if (raw.constraints === undefined || raw.constraints === null) {
    issues.push({ code: 'constraints-required', message: 'constraints 必填（可为空数组 []）' });
  } else if (!Array.isArray(raw.constraints)) {
    issues.push({ code: 'constraints-invalid', message: 'constraints 必须是数组' });
  } else {
    validateRuleEntryList(raw.constraints, 'constraints', issues);
  }

  // params
  if (!isPlainObject(raw.params)) {
    issues.push({ code: 'params-required', message: 'params 必填：{temperature, maxTokens, failurePolicy}' });
  } else {
    if (typeof raw.params.temperature !== 'number' || !Number.isFinite(raw.params.temperature)) {
      issues.push({ code: 'params-temperature-invalid', message: 'params.temperature 必须是有限数字' });
    }
    if (typeof raw.params.maxTokens !== 'number' || !Number.isInteger(raw.params.maxTokens) || raw.params.maxTokens <= 0) {
      issues.push({ code: 'params-maxTokens-invalid', message: 'params.maxTokens 必须是正整数' });
    }
    if (!CORE_FAILURE_POLICIES.includes(raw.params.failurePolicy as CoreFailurePolicy)) {
      issues.push({
        code: 'params-failurePolicy-unknown',
        message: `params.failurePolicy 必须是 ${CORE_FAILURE_POLICIES.join(' | ')}`,
      });
    }
  }

  if (raw.examples !== undefined && asStringList(raw.examples) == null) {
    issues.push({ code: 'examples-invalid', message: 'examples 必须是字符串数组' });
  }
  if (raw.outputMedia !== undefined && !CORE_OUTPUT_MEDIA.includes(raw.outputMedia as CoreOutputMedia)) {
    issues.push({
      code: 'outputMedia-unknown',
      message: `outputMedia 必须是 ${CORE_OUTPUT_MEDIA.join(' | ')}`,
    });
  }
  if (raw.stateAdvance !== undefined && typeof raw.stateAdvance !== 'boolean') {
    issues.push({ code: 'stateAdvance-invalid', message: 'stateAdvance 必须是布尔值' });
  }
  if (raw.deltaOutput !== undefined && typeof raw.deltaOutput !== 'boolean') {
    issues.push({ code: 'deltaOutput-invalid', message: 'deltaOutput 必须是布尔值' });
  }

  return issues;
}

/** 将校验过的原始对象规整为标准 CoreFile（调用前须保证 validateCoreFileShape 通过） */
export function normalizeCoreFile(raw: Record<string, unknown>): CoreFile {
  return {
    skillId: String(raw.skillId).trim(),
    baseVersion: raw.baseVersion as number,
    ...(typeof raw.coreVersion === 'number' ? { coreVersion: raw.coreVersion } : {}),
    identity: String(raw.identity).trim(),
    channels: (raw.channels as string[]).map((c) => c.trim()) as CoreChannel[],
    stateAdvance: raw.stateAdvance === true,
    ...(Array.isArray(raw.inputs) && raw.inputs.length
      ? {
          inputs: (raw.inputs as Array<Record<string, unknown>>).map((item) => {
            const ref = String(item.ref).trim();
            const parts = parseInputRef(ref)!;
            const base: CoreInputRef = {
              ref,
              kind: parts.kind,
              skill: parts.kind === 'skill' ? parts.skill : '',
              fieldPath: parts.kind === 'skill' ? parts.fieldPath : '',
              sandboxPath: parts.kind === 'sandbox' ? parts.path : '',
              userPath: parts.kind === 'user' ? parts.path : '',
            };
            const name = asNonEmptyString(item.name);
            if (name) base.name = name.trim();
            const type = asNonEmptyString(item.type);
            if (type) base.type = type.trim();
            const desc = asNonEmptyString(item.desc);
            if (desc) base.desc = desc.trim();
            const note = asNonEmptyString(item.note);
            if (note) base.note = note.trim();
            return base;
          }),
        }
      : {}),
    rules: normalizeRuleEntryList(raw.rules as unknown[]),
    fields: (raw.fields as Array<Record<string, unknown>>).map((field) => parseFieldDeclaration(field)),
    constraints: normalizeRuleEntryList(raw.constraints as unknown[]),
    params: {
      temperature: (raw.params as Record<string, unknown>).temperature as number,
      maxTokens: (raw.params as Record<string, unknown>).maxTokens as number,
      failurePolicy: (raw.params as Record<string, unknown>).failurePolicy as CoreFailurePolicy,
    },
    ...(raw.examples !== undefined ? { examples: (raw.examples as string[]).map((e) => e.trim()) } : {}),
    deltaOutput: raw.deltaOutput === true,
    outputMedia: (raw.outputMedia as CoreOutputMedia) ?? 'json',
  };
}

/** 解析单个核心文件内容；schema 不合法时 core 为 null 且带 schema-error 诊断 */
export function parseCoreFile(
  filePath: string,
  raw: string
): { core: CoreFile | null; diagnostics: CoreFileDiagnostic[] } {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  let parsed: unknown;
  try {
    parsed = yaml.load(normalized);
  } catch (error) {
    return {
      core: null,
      diagnostics: [
        {
          filePath,
          code: 'yaml-parse-error',
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }

  const issues = validateCoreFileShape(parsed);
  if (issues.length > 0) {
    return {
      core: null,
      diagnostics: [
        {
          filePath,
          code: 'schema-error',
          message: issues.map((issue) => issue.message).join('；'),
          issues,
        },
      ],
    };
  }

  const core = normalizeCoreFile(parsed as Record<string, unknown>);
  core.filePath = filePath;
  return { core, diagnostics: [] };
}

/** skillId 字符白名单：与路由层 assertValidSkillId 同式；在加载器内复验，防新调用点绕过路由校验拼路径 */
const SKILL_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

/**
 * 把发布流水号写回 core.yaml（2026-12-01：版本号随 yaml 进 git，产物层已删除）。
 * 行级替换/插入，保留注释、键序与行尾（CRLF 检出不会被改写）；失败返回 false 由调用方降级。
 */
export function writeCoreVersionToCoreFile(skillId: string, version: number, dir = CORE_FILES_DIR): boolean {
  if (!SKILL_ID_PATTERN.test(String(skillId || '')) || !Number.isInteger(version) || version < 1) return false;
  const filePath = path.join(dir, `${skillId}.yaml`);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return false;
  }
  const lines = raw.split('\n');
  const stripCr = (line: string) => line.replace(/\r$/, '');
  const withCr = (line: string) => (line.endsWith('\r') ? '\r' : '');
  const existing = lines.findIndex((line) => /^coreVersion:/.test(stripCr(line)));
  if (existing >= 0) {
    lines[existing] = `coreVersion: ${version}${withCr(lines[existing])}`;
  } else {
    const base = lines.findIndex((line) => /^baseVersion:/.test(stripCr(line)));
    if (base < 0) return false;
    lines.splice(base + 1, 0, `coreVersion: ${version}${withCr(lines[base])}`);
  }
  // 原子替换：先写同目录临时文件再 rename，避免进程中断把 SSOT 截断成半截 yaml。
  // Windows 上 rename 覆盖偶发 EPERM（杀软/句柄占用）时回退为直接写，保持旧行为可用。
  const content = lines.join('\n');
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);
    return true;
  } catch {
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    try {
      fs.writeFileSync(filePath, content, 'utf-8');
      return true;
    } catch {
      return false;
    }
  }
}

/** 按 skillId 加载单个核心文件；文件不存在返回 null，存在但非法时 core 为 null */
export function loadCoreFile(
  skillId: string,
  dir = CORE_FILES_DIR
): { core: CoreFile | null; diagnostics: CoreFileDiagnostic[] } | null {
  if (!SKILL_ID_PATTERN.test(String(skillId || ''))) return null;
  const filePath = path.join(dir, `${skillId}.yaml`);
  if (!fs.existsSync(filePath)) return null;
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (error) {
    return {
      core: null,
      diagnostics: [
        {
          filePath,
          code: 'read-error',
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
  return parseCoreFile(filePath, raw);
}

/** 容错扫描目录下全部核心文件（*.yaml） */
export function scanCoreFiles(dir = CORE_FILES_DIR): {
  files: CoreFile[];
  diagnostics: CoreFileDiagnostic[];
} {
  const files: CoreFile[] = [];
  const diagnostics: CoreFileDiagnostic[] = [];
  if (!fs.existsSync(dir)) return { files, diagnostics };

  let entries: string[];
  try {
    entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name) && !entry.name.startsWith('_'))
      .map((entry) => path.join(dir, entry.name));
  } catch (error) {
    // 目录级读取失败：返回空列表 + 诊断，不让 /core-list 等接口整体 500
    diagnostics.push({
      filePath: dir,
      code: 'read-error',
      message: `无法读取核心文件目录：${error instanceof Error ? error.message : String(error)}`,
    });
    return { files, diagnostics };
  }

  for (const filePath of entries) {
    let size: number;
    try {
      size = fs.statSync(filePath).size;
    } catch (error) {
      diagnostics.push({
        filePath,
        code: 'read-error',
        message: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (size > MAX_CORE_FILE_SIZE_BYTES) {
      diagnostics.push({
        filePath,
        code: 'file-too-large',
        message: `核心文件超过大小上限（${MAX_CORE_FILE_SIZE_BYTES} 字节），已跳过`,
      });
      continue;
    }
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf-8');
    } catch (error) {
      diagnostics.push({
        filePath,
        code: 'read-error',
        message: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    const parsed = parseCoreFile(filePath, raw);
    if (parsed.core) files.push(parsed.core);
    diagnostics.push(...parsed.diagnostics);
  }

  files.sort((a, b) => a.skillId.localeCompare(b.skillId));
  diagnostics.sort((a, b) => a.filePath.localeCompare(b.filePath));
  return { files, diagnostics };
}

/** 键序无关的稳定序列化（数组保序），供 coreHash 使用 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * 计算核心文件内容哈希（§6.2 漂移检测锚点）。
 * 基于规整后的结构做键序无关序列化，不受 YAML 排版/键顺序影响。
 */
export function computeCoreHash(core: CoreFile): string {
  // coreVersion 是发布流水号（元数据），与内容无关：排除在哈希外，避免「只升版本号」导致全库漂移
  const hashable: Record<string, unknown> = { ...core };
  delete hashable.filePath;
  delete hashable.coreVersion;
  return crypto.createHash('sha256').update(stableStringify(hashable), 'utf8').digest('hex');
}
