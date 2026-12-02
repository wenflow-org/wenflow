import yaml from 'js-yaml';
import { SKILL_STAGES, type SkillKind } from './skills-file';
import type { CoreFile } from '../prompt-lab/core-file-loader';
import type { ScaffoldRequest } from './skill-scaffold.service';

/** 输入非法（400） */
export class ScaffoldInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScaffoldInputError';
  }
}

export const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function asNonEmptyString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    throw new ScaffoldInputError(`${label} 必须为非空字符串`);
  }
  return value.trim();
}

/* ------------------------------------------------------------------ */
/* 骨架与占位模板                                                       */
/* ------------------------------------------------------------------ */

/**
 * 最小合法 core.yaml 骨架（validateCoreFileShape 可过）：
 * channels: [task]；identity/rules/fields 带 TODO 占位标记（core-ready 判定识别，
 * 完成度停在 handler-ready，直到 admin 在 SkillDesignPage 填真实内容）。
 * 骨架按 profile-state-review.yaml 的 25/25 存量惯例显式声明 stateAdvance/deltaOutput/outputMedia。
 */
export function buildCoreSkeleton(skillId: string): CoreFile {
  return {
    skillId,
    baseVersion: 1,
    identity: 'TODO: 填写本 Skill 的身份与职责（scaffold 骨架占位，消除 TODO 后完成度推进到 core-ready）',
    channels: ['task'],
    stateAdvance: false,
    rules: ['TODO: 填写行为规则（scaffold 骨架占位，至少一条非空规则）'],
    fields: [
      {
        name: 'reply',
        type: 'string',
        optional: false,
        desc: 'TODO: 填写输出字段说明（scaffold 骨架占位）',
        turn: false,
      },
    ],
    constraints: [],
    params: { temperature: 0.5, maxTokens: 4000, failurePolicy: 'retry' },
    deltaOutput: false,
    outputMedia: 'json',
  };
}

/** handler 占位源码：最小可编译 TS（无外部依赖），导出占位函数抛 SC_NOT_IMPLEMENTED。 */
export function buildPlaceholderHandlerSource(skillId: string): string {
  const camel = skillId.replace(/-([a-z0-9])/g, (_m, ch: string) => ch.toUpperCase());
  return [
    '/**',
    ` * ${skillId} —— scaffold 占位 handler（SC_NOT_IMPLEMENTED）`,
    ' *',
    ' * 由 POST /api/admin/skills/scaffold 生成：满足 skills:check F5（handlerRef 文件存在）。',
    ' * 本占位不注册进 skillHandlers（注册片段仅返回文本）；实现完成后直接覆盖本文件，',
    ' * 并把返回的注册片段粘贴进 skills/index.ts（aux 为 v4-aux-skills/index.ts 4 处修改）。',
    ' */',
    '',
    '/**',
    ' * 占位 handler：实现完成后替换为本 Skill 的真实执行逻辑（SkillHandler = (input) => Promise<any>）。',
    ' * 若在实现前被调用，将抛出 SC_NOT_IMPLEMENTED（skill 级失败，失败面收敛在调用点）。',
    ' */',
    `export async function ${camel}Handler(_input: unknown): Promise<never> {`,
    `  throw new Error('SC_NOT_IMPLEMENTED: ${skillId} 尚未实现（scaffold 占位）');`,
    '}',
    '',
  ].join('\n');
}

/* ------------------------------------------------------------------ */
/* 文本级追加（保留原文件注释/排版）                                     */
/* ------------------------------------------------------------------ */

/** skills.yaml 追加条目的 YAML 文本（2 空格条目缩进，字段序对齐存量惯例） */
export function buildSkillEntryYaml(
  input: ScaffoldRequest,
  handlerRef: string,
  coreFile: string | undefined,
  now: Date = new Date(),
): string {
  const kind = input.kind;
  const doc: Record<string, unknown> = {
    skillId: input.skillId,
    kind,
  };
  if (input.stage !== undefined) doc.stage = input.stage;
  if (input.parentAgent !== undefined) doc.parentAgent = input.parentAgent;
  doc.handlerRef = handlerRef;
  if (coreFile !== undefined) doc.coreFile = coreFile;
  if (kind === 'handler-only') doc.noPromptFile = true;
  if (input.displayName !== undefined) doc.displayName = input.displayName;
  if (input.description !== undefined) doc.description = input.description;
  if (input.aliases && input.aliases.length > 0) doc.aliases = input.aliases;
  doc.notes = `scaffold 生成（${now.toISOString().slice(0, 10)}）；注册片段未粘贴前处于 draft 态`;
  const dumped = yaml.dump(doc, { lineWidth: -1, noRefs: true, noCompatMode: true }).trimEnd();
  const lines = dumped.split('\n');
  return `\n  - ${lines[0]}\n    ${lines.slice(1).join('\n    ')}`;
}

/** 定位编排文件 contracts 块：返回 { startIdx, endIdx }（endIdx = 块后第一个列 0 非注释行；EOF 用 lines.length） */
export function findContractsBlock(lines: string[]): { startIdx: number; endIdx: number } | null {
  const startIdx = lines.findIndex((line) => /^contracts:\s*(#.*)?$/.test(line));
  if (startIdx === -1) return null;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.length === 0) continue;
    if (line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      endIdx = i;
      break;
    }
  }
  return { startIdx, endIdx };
}

/** 编排文件 contracts 追加 `- agentId: skill:<id>`（块感知，重复追加安全） */
export function appendContractEntry(orchestrationText: string, skillId: string): string | null {
  const lines = orchestrationText.split('\n');
  const block = findContractsBlock(lines);
  if (!block) return null;
  const agentId = `skill:${skillId}`;
  const already = lines.slice(block.startIdx, block.endIdx).some((line) => line.trim() === `- agentId: ${agentId}`);
  if (already) return orchestrationText;
  lines.splice(block.endIdx, 0, `  - agentId: ${agentId}`);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* 字段级追加（M1 统一编辑：加字段向导双文件生成）                        */
/* appendFieldToCore / appendFieldToOrchestration 为纯文本级插入，        */
/* 保留原文件注释与排版（与 appendContractEntry 同源；追加后由调用方       */
/* parseCoreFile / validateOrchestrationContent 硬性校验）。              */
/* ------------------------------------------------------------------ */

/** 定位 YAML 顶层块（`<header>:` 起始；endIdx = 块后第一个列 0 非注释行，EOF 用 lines.length） */
export function findTopLevelBlock(lines: string[], header: string): { startIdx: number; endIdx: number } | null {
  const startIdx = lines.findIndex((line) => new RegExp(`^${header}:\\s*(#.*)?$`).test(line));
  if (startIdx === -1) return null;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.length === 0) continue;
    if (line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      endIdx = i;
      break;
    }
  }
  return { startIdx, endIdx };
}

/** 标量 → 确定性 YAML 文本（多行字符串产出块标量；特殊字符自动加引号） */
export function scalarDumpLines(value: string): string[] {
  return yaml.dump(value, { lineWidth: -1, noRefs: true, noCompatMode: true }).trimEnd().split('\n');
}

/** core.yaml fields 追加条目（key 序对齐 serializeCoreFile：name/type/desc/turn） */
export function buildCoreFieldEntryLines(spec: CoreFieldAppendSpec): string[] {
  const lines: string[] = [`  - name: ${spec.name}`, `    type: ${spec.type}`];
  const descLines = scalarDumpLines(spec.desc);
  lines.push(`    desc: ${descLines[0]}`);
  for (const line of descLines.slice(1)) lines.push(`      ${line}`);
  if (spec.turn) lines.push('    turn: true');
  return lines;
}

/** 编排文件 fields 追加条目（key 序对齐存量惯例：fieldId/promptRole/valueType/path/persistKey/description/锁） */
export function buildOrchestrationFieldEntryLines(field: OrchestrationFieldAppendSpec): string[] {
  const lines: string[] = [
    `  - fieldId: ${field.fieldId}`,
    `    promptRole: ${field.promptRole}`,
    `    valueType: ${field.valueType}`,
  ];
  if (field.pathInRawOutput) lines.push(`    pathInRawOutput: ${scalarDumpLines(field.pathInRawOutput)[0]}`);
  if (field.persistKey) lines.push(`    persistKey: ${scalarDumpLines(field.persistKey)[0]}`);
  const descLines = scalarDumpLines(field.description);
  lines.push(`    description: ${descLines[0]}`);
  for (const line of descLines.slice(1)) lines.push(`      ${line}`);
  if (field.systemLocked) lines.push('    systemLocked: true');
  if (field.structureLocked) lines.push('    structureLocked: true');
  return lines;
}

/** 编排文件 routings 追加条目（handoff 用流式数组对齐存量惯例） */
export function buildOrchestrationRoutingEntryLines(routing: OrchestrationRoutingAppendSpec): string[] {
  const lines: string[] = [
    `  - agentId: ${routing.agentId}`,
    `    fieldId: ${routing.fieldId}`,
    `    render: ${routing.render}`,
    `    handoff: [${routing.handoff.join(', ')}]`,
    `    internal: ${routing.internal ? 'true' : 'false'}`,
    `    accumulate: ${routing.accumulate ? 'true' : 'false'}`,
  ];
  if (routing.visibilityPreset) lines.push(`    visibilityPreset: ${routing.visibilityPreset}`);
  return lines;
}

export interface CoreFieldAppendSpec {
  /** core 字段名（顶层直配 = 字段名；嵌套形态 = 顶层 object 名） */
  name: string;
  /** core 类型（受控词表，可带 ? 后缀） */
  type: string;
  desc: string;
  /** 当轮消费即弃（仅顶层直配生效） */
  turn?: boolean;
  /** 嵌套子字段说明（name 含点分时追加到顶层 object 的 desc；顶层直配忽略） */
  children?: Array<{ path: string; type: string; desc: string }>;
}

export interface OrchestrationFieldAppendSpec {
  fieldId: string;
  promptRole: string;
  valueType: string;
  pathInRawOutput?: string;
  persistKey?: string;
  description: string;
  systemLocked?: boolean;
  structureLocked?: boolean;
}

export interface OrchestrationRoutingAppendSpec {
  agentId: string;
  fieldId: string;
  render: string;
  handoff: string[];
  internal: boolean;
  accumulate: boolean;
  visibilityPreset?: string;
}

/** 嵌套字段追加到顶层 object 的 desc 说明（对齐 goal-conversation.yaml 子字段列表惯例） */
export function buildNestedChildNotes(children: Array<{ path: string; type: string; desc: string }>): string {
  return children.map((child) => `· ${child.path}（${child.type}）${child.desc}`).join('\n');
}

/**
 * core.yaml 文本级字段追加（保留原文件注释/排版）：
 * - 顶层直配（name 无点分）：fields 段末尾追加 `- name: …/type/desc(/turn)`
 * - 嵌套形态（name 含点分）：顶层 object 存在则仅补 desc 子字段说明（保留原块标量；
 *   无则追加 object 顶层 + desc 列子字段）
 */

export function buildSnippets(input: ScaffoldRequest): Array<{ title: string; content: string }> {
  const { skillId } = input;
  const camel = skillId.replace(/-([a-z0-9])/g, (_m, ch: string) => ch.toUpperCase());
  if (input.kind === 'aux') {
    return [
      {
        title: 'v4-aux-skills/index.ts 4 处修改（aux 实际注册点）',
        content: [
          `// 1) AuxSkillId 联合类型追加：'${skillId}'`,
          `// 2) META 表追加（参考 profile-state-review 形态）：`,
          `//    ${skillId}: { name: '${skillId}', displayName: '${input.displayName || skillId}', description: '${input.description || ''}', category: 'generation' },`,
          `// 3) handler 函数（runAux 模板，参考 learnerStateReviewHandler）：`,
          `//    async function ${camel}Handler(input: any) {`,
          `//      return runAux({ meta: META['${skillId}'], input,`,
          `//        buildUserPayload: (d) => d.message ?? '',`,
          `//        normalize: (parsed) => typeof parsed === 'string' ? parsed : String(parsed || ''),`,
          `//        validate: (parsed) => typeof parsed === 'string' && parsed.length > 0 ? { valid: true } : { valid: false, failureReason: '${skillId.toUpperCase()}_OUTPUT_EMPTY' },`,
          `//      });`,
          `//    }`,
          `// 4) auxSkillHandlers 映射追加：${skillId}: ${camel}Handler`,
          '',
        ].join('\n'),
      },
    ];
  }
  const snippets: Array<{ title: string; content: string }> = [
    {
      title: 'skills/index.ts 注册片段（两段：定义 + handler）',
      content: [
        `// 1) allSkillDefinitions 数组追加一项（参考既有 definition 形态）：`,
        `//    { name: '${skillId}', version: 1, category: 'generation', description: '${input.description || ''}', capabilities: [], inputSchema: {}, outputSchema: {} },`,
        `// 2) skillHandlers 映射追加：`,
        `//    '${skillId}': (input) => ${camel}Handler(input),`,
        `//    （import { ${camel}Handler } from './${skillId}';）`,
        '',
      ].join('\n'),
    },
    // F12 铁律：mainline/handler-only 必须在 AGENT_MANIFEST 登记（check-skills-file F12 双向一致）。
    // 对照既有 skill 条目（agent-manifest.service.ts:60 AGENT_MANIFEST 数组）的占位结构。
    {
      title: 'agent-manifest.service.ts 条目模板（F12：mainline/handler-only 必须登记，kind=skill）',
      content: [
        `// 粘贴进 AGENT_MANIFEST 数组（backend/src/services/agent-manifest.service.ts:60），字段对照既有 skill 条目：`,
        `{`,
        `  id: 'skill:${skillId}',`,
        `  name: '${input.displayName || skillId} Skill',`,
        `  description: '${input.description || 'TODO: 填写职责描述'}',`,
        `  category: '${input.stage || 'skill'}',`,
        `  kind: 'skill',`,
        `  runtimeEnabled: true,`,
        `  userVisible: false,`,
        ...(input.stage ? [`  monitoringGroup: '${input.stage.charAt(0).toUpperCase()}${input.stage.slice(1)}',`] : []),
        ...(input.aliases && input.aliases.length > 0 ? [`  aliases: ['${input.aliases.join("', '")}'],`] : []),
        `  ioContractVersion: 'agent-output-v1',`,
        `  // 与 core.yaml params / handler codeDefaults 对齐（仅展示/兜底，权威在 ACTIVE prompt）`,
        `  defaultModelConfig: { temperature: 0.5, maxTokens: 4000 },`,
        `},`,
        '',
      ].join('\n'),
    },
  ];
  if (input.kind === 'mainline' && input.parentAgent) {
    snippets.push({
      title: 'coordinator steps 片段（可选，粘贴进户口簿条目 coordinator 块）',
      content: [
        `// 参考存量条目（如 goal-conversation）追加：`,
        `coordinator:`,
        `  agentId: ${input.parentAgent}`,
        `  steps:`,
        `    - { step: 1, role: <填入角色>, condition: <填入触发条件> }`,
        '',
      ].join('\n'),
    });
  }
  return snippets;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

