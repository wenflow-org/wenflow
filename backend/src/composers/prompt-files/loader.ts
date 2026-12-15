/**
 * Prompt 文件加载器
 *
 * 真源与**读取顺序**（18 号报告观察项 O3；2026-11-30 权威源切到 yaml）：
 * - **人工真源**：`prompts/core/*.yaml`（唯一人工编辑入口，进 git）
 * - **产物层已删除**（2026-12-01）：不再生成 `prompts/skill.<id>.md`。唯一保留的 md 是
 *   `teaching-board-design` 的遗留提示词（无 core 源，走 `promptArtifact` 登记）。
 *
 * 文件命名：agentId 中的冒号(:)在文件名中用点(.)替代，
 * 例如 agentId "skill:teaching-peer-reinforcement" -> 文件 "skill.teaching-peer-reinforcement.md"
 * 但 frontmatter 中的 agentId 字段才是权威标识。
 */

import * as fs from 'fs';
import * as path from 'path';
import yaml from 'js-yaml';
import { logger } from '../../utils/logger';
// 直接引用叶子数据模块（无 import），避免 loader ← skills-readiness ← prompt-manifest 的循环
import { ALL_RETIRED_SKILLS } from '../../skills/retired-skills';
// v4 内存编译（2026-11-30 权威源切到 core yaml）：core-compiler 只依赖 core-file-loader（叶子模块），
// 两者都不会反向依赖本 loader，故不产生 import 循环。
import { compileCoreFile } from '../../services/prompt-lab/core-compiler';
import { CORE_FILES_DIR, loadCoreFile, scanCoreFiles } from '../../services/prompt-lab/core-file-loader';

const RETIRED_SKILL_SET = new Set<string>(ALL_RETIRED_SKILLS);

export interface PromptFileMeta {
  /** 权威标识，对应 agent_prompts.agentId */
  agentId: string;
  /** 基础名称（不含 vN- 版本前缀），用于生成 agent_prompts.name */
  name: string;
  description?: string;
  temperature?: number;
  maxTokens?: number;
  /** 兼容历史 agentId（如 goal-conversation / skill:goal-conversation） */
  acceptableAgentIds?: string[];
  /** 协议模式（PROMPT_AUTHORING_PROTOCOL）：conversational/generator/extractor/distiller/copywriter/code-only */
  archetype?: string;
  /** Skill Prompt Contract v2；描述执行、I/O、上下文暴露与失败策略。 */
  promptContract?: unknown;
  /** 运行时契约声明，由种子同步时校验并快照到 ACTIVE prompt metadata */
  runtimeContract?: unknown;
  /** v4 编译产物锚点：核心文件内容哈希（存在即按 v4 五块结构校验） */
  coreHash?: string;
  /** v4 编译产物锚点：核心文件版本号 */
  coreVersion?: number;
  /** v4 §5.4 Delta 试验锚点（仅编译产物且为 JSON 输出时存在） */
  deltaOutput?: boolean;
}

export interface PromptFile extends PromptFileMeta {
  /** 文件正文，即 systemPrompt */
  systemPrompt: string;
  /** 文件绝对路径 */
  filePath: string;
}

export interface PromptFileScanDiagnostic {
  filePath: string;
  code: 'read-error' | 'frontmatter-parse-error' | 'core-yaml-error' | 'core-compile-error';
  message: string;
}

export interface PromptFileScanResult {
  files: PromptFile[];
  diagnostics: PromptFileScanDiagnostic[];
}

/**
 * prompts 目录解析
 * - 位于仓库根目录 wenflow/prompts/（与 wenflow/backend, wenflow/frontend 同级）
 * - 可通过环境变量 PROMPTS_DIR 覆盖
 */
export const PROMPTS_DIR = process.env.PROMPTS_DIR
  ? path.resolve(process.env.PROMPTS_DIR)
  : path.resolve(__dirname, '../../../../prompts');

/** 「编译产物缺失」告警去重（每个 agentId 每进程只告警一次） */
const warnedMissingPromptFiles = new Set<string>();

/** agentId -> 文件名（不含扩展名） */
export function agentIdToFileBase(agentId: string): string {
  return agentId.replace(/:/g, '.');
}

interface ParsedFrontmatter {
  meta: Record<string, unknown>;
  body: string;
}

function parseFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) {
    return { meta: {}, body: normalized.trim() };
  }
  const meta = (yaml.load(match[1]) as Record<string, unknown>) || {};
  return { meta, body: match[2].trim() };
}

/**
 * 只读提取 frontmatter 原始 meta（BOM/CRLF 感知，与 File-as-Truth 加载器同一实现）。
 * 供 prompt-lab 镜像合并、恢复脚本等只需要 meta 的场景复用；
 * 无 frontmatter 时返回空对象。
 */
export function parsePromptFrontmatterMeta(raw: string): Record<string, unknown> {
  return parseFrontmatter(raw).meta;
}

/**
 * 发布版本号来源（2026-12-01 第二步起）：core.yaml 自描述 `coreVersion`，不再读编译产物。
 * 发布流程通过 `writeCoreVersionToCoreFile` 回写 yaml，yaml 因此始终等于最后一次发布的核心版本。
 */

/**
 * core.yaml → 编译产物 PromptFile（内存，不落盘）。无 core 源时返回 null，由调用方回退盘上产物。
 * 编译是确定性纯函数（同一 core + 同一 coreVersion 必得同一产物）；单测覆盖「与快照逐字一致」。
 */
function compilePromptFileFromCore(agentId: string): PromptFile | null {
  const skillId = String(agentId || '').replace(/^skill:/, '').trim();
  if (!skillId) return null;
  const loaded = loadCoreFile(skillId);
  if (!loaded?.core) return null;
  // filePath 按 **core 的 skillId** 拼（而不是调用方传入的 agentId）：历史别名（如 goal-conversation）也指向规范路径
  const artifactPath = path.join(PROMPTS_DIR, `skill.${loaded.core.skillId}.md`);
  const compiled = compileCoreFile(loaded.core, { coreVersion: loaded.core.coreVersion });
  return parsePromptFile(artifactPath, compiled.prompt);
}

function toNumberOrUndefined(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

function toStringArrayOrUndefined(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((v) => String(v).trim()).filter(Boolean);
}

/** 解析单个文件内容为 PromptFile */
export function parsePromptFile(filePath: string, raw: string): PromptFile {
  const { meta, body } = parseFrontmatter(raw);

  const fileBase = path.basename(filePath).replace(/\.md$/i, '');
  // frontmatter 中的 agentId 优先；缺失时由文件名反推（. -> :）
  const agentId = (typeof meta.agentId === 'string' && meta.agentId.trim())
    ? meta.agentId.trim()
    : fileBase.replace(/\./g, ':');

  const name = (typeof meta.name === 'string' && meta.name.trim())
    ? meta.name.trim().replace(/^v\d+-/, '')
    : `default-${fileBase}`;

  return {
    agentId,
    name,
    description: typeof meta.description === 'string' ? meta.description : undefined,
    temperature: toNumberOrUndefined(meta.temperature),
    maxTokens: toNumberOrUndefined(meta.maxTokens),
    acceptableAgentIds: toStringArrayOrUndefined(meta.acceptableAgentIds),
    archetype: typeof meta.archetype === 'string' ? meta.archetype.trim() : undefined,
    promptContract: meta.promptContract,
    runtimeContract: meta.runtimeContract,
    coreHash: typeof meta.coreHash === 'string' && meta.coreHash.trim() ? meta.coreHash.trim() : undefined,
    coreVersion: toNumberOrUndefined(meta.coreVersion),
    deltaOutput: meta.deltaOutput === true ? true : undefined,
    systemPrompt: body,
    filePath,
  };
}

/** 与 File-as-Truth 加载器共用的顶层候选规则。 */
function getPromptFilePaths(promptsDir: string): string[] {
  if (!fs.existsSync(promptsDir)) return [];

  return fs.readdirSync(promptsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile()
      && /\.md$/i.test(entry.name)
      && !entry.name.startsWith('_')
      // agent-snapshots.md 与 AGENTS_SELF_INTRO.md 是自动生成的说明书/手册（非 prompt 源），排除防止误入 agent_prompts
      && entry.name !== 'agent-snapshots.md'
      && entry.name !== 'AGENTS_SELF_INTRO.md')
    .map((entry) => path.join(promptsDir, entry.name));
}

function sortPromptFiles(files: PromptFile[]): PromptFile[] {
  return files.sort((a, b) => a.agentId.localeCompare(b.agentId));
}

/**
 * 容错扫描 prompt 文件。单个文件的读取或 YAML frontmatter 错误会记录诊断，
 * 不会阻断其他文件，适合只读审计脚本使用。
 */
export function scanPromptFiles(promptsDir = PROMPTS_DIR): PromptFileScanResult {
  const files: PromptFile[] = [];
  const diagnostics: PromptFileScanDiagnostic[] = [];

  for (const filePath of getPromptFilePaths(promptsDir)) {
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

    try {
      const parsed = parsePromptFile(filePath, raw);
      if (parsed.systemPrompt) files.push(parsed);
    } catch (error) {
      diagnostics.push({
        filePath,
        code: 'frontmatter-parse-error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    files: sortPromptFiles(files),
    diagnostics: diagnostics.sort((a, b) => a.filePath.localeCompare(b.filePath)),
  };
}

/**
 * 权威 prompt 集合（2026-11-30）：**core.yaml 是内容真源**。
 * - 有 core 源的 skill：内容由 core.yaml 内存编译（与发布快照逐字一致，见 compilePromptFileFromCore）
 * - 没有 core 源的遗留能力（当前只有 teaching-board-design）：仍读盘上产物
 * 枚举顺序与产物集保持与旧实现一致（同样排除 `_*` 与 agent-snapshots.md），供 seed / lint / 对账共用。
 */
export function scanAuthoritativePromptFiles(): PromptFileScanResult {
  const files: PromptFile[] = [];
  const diagnostics: PromptFileScanDiagnostic[] = [];
  const coveredAgentIds = new Set<string>();

  const coreScan = (() => {
    try {
      return scanCoreFiles();
    } catch (error) {
      diagnostics.push({
        filePath: CORE_FILES_DIR,
        code: 'read-error',
        message: error instanceof Error ? error.message : String(error),
      });
      return { files: [], diagnostics: [] };
    }
  })();

  for (const core of coreScan.files) {
    const artifactPath = path.join(PROMPTS_DIR, `skill.${core.skillId}.md`);
    try {
      const compiled = compileCoreFile(core, { coreVersion: core.coreVersion });
      const parsed = parsePromptFile(artifactPath, compiled.prompt);
      coveredAgentIds.add(parsed.agentId);
      if (parsed.systemPrompt) files.push(parsed);
    } catch (error) {
      diagnostics.push({
        filePath: core.filePath ?? artifactPath,
        code: 'core-compile-error',
        message: `${core.skillId}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  for (const coreDiagnostic of coreScan.diagnostics) {
    diagnostics.push({
      filePath: coreDiagnostic.filePath,
      code: 'core-yaml-error',
      message: coreDiagnostic.message,
    });
  }

  // 没有 core 源的遗留文件（teaching-board-design / 历史非 skill prompt）从盘上读
  for (const filePath of getPromptFilePaths(PROMPTS_DIR)) {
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
    try {
      const parsed = parsePromptFile(filePath, raw);
      if (coveredAgentIds.has(parsed.agentId)) continue;
      if (parsed.systemPrompt) files.push(parsed);
    } catch (error) {
      diagnostics.push({
        filePath,
        code: 'frontmatter-parse-error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    files: sortPromptFiles(files),
    diagnostics: diagnostics.sort((a, b) => a.filePath.localeCompare(b.filePath)),
  };
}

/**
 * 容错加载所有 prompt 文件（权威集合：core.yaml 编译 + 无 core 源的遗留产物）。
 * 单个文件的读取 / yaml / 编译错误会记入 diagnostics 并跳过该文件，不阻断其余文件。
 */
export function loadAllPromptFilesWithDiagnostics(): PromptFileScanResult {
  return scanAuthoritativePromptFiles();
}

/** 加载所有 prompt 文件（坏文件跳过；需要诊断明细时使用 loadAllPromptFilesWithDiagnostics） */
export function loadAllPromptFiles(): PromptFile[] {
  return loadAllPromptFilesWithDiagnostics().files;
}

/**
 * 按 agentId 加载单个 prompt 文件（找不到返回 null）。
 * 容错：本函数被 20+ 个 skill 在模块顶层同步调用，文件存在但 IO 失败/frontmatter YAML
 * 损坏时若抛异常会导致整个后端启动崩溃；此处与扫描路径（loadAllPromptFilesWithDiagnostics）
 * 语义对齐——记日志并返回 null，由调用方的 `?.systemPrompt || ''` 兜底。
 */
export function loadPromptFile(agentId: string): PromptFile | null {
  const fileBase = agentIdToFileBase(agentId);
  const filePath = path.join(PROMPTS_DIR, `${fileBase}.md`);

  // 2026-11-30：有 core 源时直接内存编译（core.yaml 是内容真源），不再读盘上产物
  const compiledFromCore = compilePromptFileFromCore(agentId);
  if (compiledFromCore) return compiledFromCore;

  if (!fs.existsSync(filePath)) {
    // 默认实现缺失：core.yaml 不存在且盘上无产物（运行时优先读 DB ACTIVE prompt；DB 也没有 ACTIVE 时才会用到这里的默认实现）。
    // 明确告警而非静默：请确认 core.yaml 已 compile + publish。
    // 每个 agentId 只告警一次，避免 20+ skill 在模块顶层同步调用时刷屏。
    // 已退役技能跳过（2026-10-08）：退役 ≠ 删代码（离线脚本仍调用），其模块顶层照样走这里，
    // 于是每次启动/jest 都刷一条「DB 无 ACTIVE prompt」——而退役位的 prompt 恰恰留在 DB 里
    // （见 skills-readiness 的 retiredExempt）。退役名单内的不再告警；若哪天取消退役，名单一变告警自动回来。
    if (!warnedMissingPromptFiles.has(agentId)) {
      warnedMissingPromptFiles.add(agentId);
      if (!RETIRED_SKILL_SET.has(agentId.replace(/^skill:/, '').trim())) {
        logger.warn('[prompt-files] 默认实现缺失（core.yaml 不存在且无静态 prompt 文件）：DB 无 ACTIVE prompt 时该能力将没有默认提示词（请确认 core.yaml 已存在并 publish/sync 到 DB）', {
          agentId,
          filePath
        });
      }
    }
    return null;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return parsePromptFile(filePath, raw);
  } catch (error) {
    logger.warn('[prompt-files] 加载 prompt 文件失败，返回 null（DB ACTIVE prompt 仍可用）', {
      agentId,
      filePath,
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

/** 将 PromptFile 元数据 + 正文序列化回 .md 文本（供导出/回写脚本使用） */
export function serializePromptFile(file: Omit<PromptFile, 'filePath'>): string {
  const meta: Record<string, unknown> = {
    agentId: file.agentId,
    name: file.name,
  };
  if (file.description) meta.description = file.description;
  if (file.archetype) meta.archetype = file.archetype;
  if (file.promptContract !== undefined) meta.promptContract = file.promptContract;
  if (file.temperature !== undefined) meta.temperature = file.temperature;
  if (file.maxTokens !== undefined) meta.maxTokens = file.maxTokens;
  if (file.acceptableAgentIds !== undefined) {
    meta.acceptableAgentIds = file.acceptableAgentIds;
  }
  if (file.runtimeContract !== undefined) meta.runtimeContract = file.runtimeContract;
  if (file.coreHash !== undefined) meta.coreHash = file.coreHash;
  if (file.coreVersion !== undefined) meta.coreVersion = file.coreVersion;
  if (file.deltaOutput) meta.deltaOutput = true;

  const frontmatter = yaml.dump(meta, { lineWidth: -1 }).trimEnd();
  return `---\n${frontmatter}\n---\n\n${file.systemPrompt.trim()}\n`;
}
