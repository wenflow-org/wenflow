/**
 * v4 coreHash 独立维度对账（SKILL_PROTOCOL_V4 §6.2/§6.3）
 *
 * 对内存编译得到的权威 prompt 文件（core.yaml 编译，不再落盘产物）做检查：
 * 1. 核心文件存在且 schema 合法（core-file-missing / invalid-core-file）
 * 2. 漂移：computeCoreHash(core) === 内存文件 coreHash —— 旧产物层已删除，drift 分支只保留给注入测试/历史数据
 * 3. 同步：DB ACTIVE 基线行（variant: null；列优先，metadata.promptLab 兜底）与文件一致 —— 否则 db-mismatch
 *
 * 未声明 coreHash 的 v2 文件记 not-declared，不影响现有 21/21 对账。
 * 纯函数分析 + 依赖注入，测试不连 DB 不读真实文件（对标 runtime-contract parity 测试模式）。
 */

import 'dotenv/config';
import systemPrisma from '../../config/system-database';
import {
  scanAuthoritativePromptFiles,
  loadAllPromptFiles,
  type PromptFileScanDiagnostic,
  type PromptFileScanResult,
} from '../../composers/prompt-files/loader';
import {
  computeCoreHash,
  loadCoreFile,
  type CoreFile,
} from '../../services/prompt-lab/core-file-loader';
import {
  ensureCoreAgentPrompts,
  mapPromptFileToCoreAgentPromptSeed,
  type CoreAgentPromptEnsureResult,
} from './seed-core-agent-prompts';

export type CoreHashParityStatus =
  | 'not-declared'
  | 'in-sync'
  | 'core-file-missing'
  | 'invalid-core-file'
  | 'drift'
  | 'db-mismatch'
  | 'missing-active';

export interface CoreHashParityFileInput {
  agentId: string;
  filePath: string;
  coreHash?: string;
  coreVersion?: number;
  acceptableAgentIds?: string[];
}

export interface CoreHashParityActiveRow {
  agentId: string;
  metadata?: string | null;
  coreHash?: string | null;
  coreVersion?: number | null;
}

export interface CoreHashParityResult {
  agentId: string;
  filePath: string;
  status: CoreHashParityStatus;
  detail?: string;
}

export interface CoreHashParityReport {
  results: CoreHashParityResult[];
  summary: {
    scannedFiles: number;
    declaredFiles: number;
    inSyncCount: number;
    errorCount: number;
    statuses: Record<string, number>;
  };
  hasErrors: boolean;
}

export type CoreLoader = (skillId: string) => { core: CoreFile | null; diagnostics?: unknown } | null;

function toSkillId(agentId: string): string {
  return String(agentId || '').replace(/^skill:/, '').trim();
}

/** 从 ACTIVE 行提取 coreHash：列优先，metadata.promptLab 快照兜底 */
export function extractRowCoreHash(row: CoreHashParityActiveRow): string | undefined {
  if (typeof row.coreHash === 'string' && row.coreHash.trim()) return row.coreHash.trim();
  if (!row.metadata) return undefined;
  try {
    const parsed = JSON.parse(row.metadata);
    const value = parsed?.promptLab?.coreHash;
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function analyzeCoreHashParity(input: {
  files: CoreHashParityFileInput[];
  activeRows: CoreHashParityActiveRow[];
  loadCore: CoreLoader;
  diagnostics?: PromptFileScanDiagnostic[];
}): CoreHashParityReport {
  const results: CoreHashParityResult[] = [];

  for (const file of [...input.files].sort((a, b) => a.agentId.localeCompare(b.agentId))) {
    if (file.coreHash === undefined) {
      results.push({ agentId: file.agentId, filePath: file.filePath, status: 'not-declared' });
      continue;
    }

    const skillId = toSkillId(file.agentId);
    const loaded = input.loadCore(skillId);
    if (!loaded) {
      results.push({
        agentId: file.agentId,
        filePath: file.filePath,
        status: 'core-file-missing',
        detail: `声明 coreHash 但找不到核心文件 core/${skillId}.yaml`,
      });
      continue;
    }
    if (!loaded.core) {
      results.push({
        agentId: file.agentId,
        filePath: file.filePath,
        status: 'invalid-core-file',
        detail: `核心文件 core/${skillId}.yaml schema 不合法`,
      });
      continue;
    }

    const expectedHash = computeCoreHash(loaded.core);
    if (expectedHash !== file.coreHash) {
      results.push({
        agentId: file.agentId,
        filePath: file.filePath,
        status: 'drift',
        detail: `旧产物手改痕迹：coreHash=${file.coreHash.slice(0, 12)}… ≠ 核心文件实际哈希=${expectedHash.slice(0, 12)}…；应回补 core.yaml 后执行同步（产物层已删除）`,
      });
      continue;
    }

    const acceptedIds = new Set(
      (file.acceptableAgentIds?.length ? file.acceptableAgentIds : [file.agentId]).map((v) => v.trim()).filter(Boolean)
    );
    const activeRows = input.activeRows.filter((row) => acceptedIds.has(row.agentId));
    if (activeRows.length === 0) {
      results.push({
        agentId: file.agentId,
        filePath: file.filePath,
        status: 'missing-active',
        detail: 'DB 无 ACTIVE 版本，待 sync',
      });
      continue;
    }

    const rowHash = extractRowCoreHash(activeRows[0]);
    if (rowHash !== file.coreHash) {
      results.push({
        agentId: file.agentId,
        filePath: file.filePath,
        status: 'db-mismatch',
        detail: `DB ACTIVE 锚点=${rowHash ? `${rowHash.slice(0, 12)}…` : '缺失'} ≠ 文件=${file.coreHash.slice(0, 12)}…，待 sync`,
      });
      continue;
    }

    results.push({ agentId: file.agentId, filePath: file.filePath, status: 'in-sync' });
  }

  const statuses: Record<string, number> = {};
  for (const result of results) statuses[result.status] = (statuses[result.status] || 0) + 1;
  const diagnosticCount = input.diagnostics?.length ?? 0;
  const errorCount =
    diagnosticCount + results.filter((r) => !['in-sync', 'not-declared'].includes(r.status)).length;

  return {
    results,
    summary: {
      scannedFiles: input.files.length,
      declaredFiles: results.filter((r) => r.status !== 'not-declared').length,
      inSyncCount: results.filter((r) => r.status === 'in-sync').length,
      errorCount,
      statuses: Object.fromEntries(Object.entries(statuses).sort(([a], [b]) => a.localeCompare(b))),
    },
    hasErrors: errorCount > 0,
  };
}

export interface CoreHashParityQueryAdapter {
  agent_prompts: {
    findMany: (args: {
      where: { status: 'ACTIVE'; variant: null };
      select: { agentId: true; metadata: true; coreHash: true; coreVersion: true };
    }) => Promise<CoreHashParityActiveRow[]>;
  };
}

export async function checkCoreHashParity(
  prisma: CoreHashParityQueryAdapter,
  // 2026-11-30：权威集合 = core.yaml 内存编译；本对账从此是 yaml ↔ DB 两方差
  // （'drift' 分支保留给注入测试与历史数据，正常路径下 hash 由同一 core 现算，不会漂移）
  scan = scanAuthoritativePromptFiles()
): Promise<CoreHashParityReport> {
  // 只比**基线**行（variant: null）——A/B 实验臂（variant='xxx'）与文件本就该不同哈希，
  // 漏掉该过滤会把臂行当基线参与比对 → 误报 db-mismatch（实测 teaching-turn/teaching-wrapup
  // 两个带臂的 skill 长期挂着假 red）。「当前生效基线」在仓库内处处是 variant:null 口径。
  const activeRows = await prisma.agent_prompts.findMany({
    where: { status: 'ACTIVE', variant: null },
    select: { agentId: true, metadata: true, coreHash: true, coreVersion: true },
  });
  return analyzeCoreHashParity({
    files: scan.files,
    activeRows,
    loadCore: (skillId) => loadCoreFile(skillId),
    diagnostics: scan.diagnostics,
  });
}

export interface CoreHashParityCliArgs {
  readonly: boolean;
}

/** 解析 CLI 参数：默认模式保持原有行为（先 sync 再对账）；`--readonly` 严格只读。 */
export function parseCoreHashParityArgs(argv: string[]): CoreHashParityCliArgs {
  if (argv.includes('--apply')) {
    throw new Error('core-hash parity checker does not support --apply; use --readonly to skip seeding.');
  }
  const unknown = argv.filter((arg) => arg !== '--readonly');
  if (unknown.length > 0) {
    throw new Error(
      `core-hash parity checker only supports --readonly; unexpected argument(s): ${unknown.join(' ')}`
    );
  }
  return { readonly: argv.includes('--readonly') };
}

export type CoreHashParityEnsureSeeds = (
  prisma: typeof systemPrisma,
  mode: 'sync'
) => Promise<Pick<CoreAgentPromptEnsureResult, 'created' | 'updated'>>;

export interface CoreHashParityMainOptions {
  argv?: string[];
  prisma?: CoreHashParityQueryAdapter;
  scan?: PromptFileScanResult;
  ensureSeeds?: CoreHashParityEnsureSeeds;
  directSeed?: (prisma: typeof systemPrisma) => Promise<void>;
  log?: (message: string) => void;
  errorLog?: (message: string) => void;
  setExitCode?: (code: number) => void;
}

const READONLY_DB_REMEDIATION =
  '本模式不会自动迁移或 seed；请先执行 `npm --prefix backend run prisma:migrate:deploy:all` 与 `npm --prefix backend run prompts:sync`（或运行完整的 `npm run check:quality`）准备数据库后重试。';

function isAgentPromptsUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'P2021' || code === 'P2022' || code === 'P1003') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /does not exist in the current database|no such table|table .*does not exist|doesn't exist/i.test(message);
}

function toReadonlyAgentPromptsError(error: unknown): Error {
  if (!isAgentPromptsUnavailableError(error)) {
    return error instanceof Error ? error : new Error(String(error));
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(
    `[core-hash-check] readonly 模式无法读取 system 库 agent_prompts 表（尚未迁移或 schema 已过期）：${detail}。${READONLY_DB_REMEDIATION}`
  );
}

function readonlyNeedsPromptSync(report: CoreHashParityReport): boolean {
  return report.results.some((result) => result.status === 'missing-active' || result.status === 'db-mismatch');
}

export async function main(options: CoreHashParityMainOptions = {}): Promise<void> {
  const argv = options.argv ?? process.argv.slice(2);
  const { readonly } = parseCoreHashParityArgs(argv);
  const prisma = options.prisma ?? systemPrisma;
  const scan = options.scan ?? scanAuthoritativePromptFiles();
  const log = options.log ?? console.log;
  const errorLog = options.errorLog ?? console.error;
  const setExitCode = options.setExitCode ?? ((code: number) => { process.exitCode = code; });

  if (readonly) {
    errorLog('[core-hash-check] readonly 模式：跳过 seed/写库，仅比较现有 DB 与源文件。');
  } else {
    // 检查前同步核心 prompt 到 DB（消除 CI 种子步骤脱节风险）
    const ensureSeeds = options.ensureSeeds ?? ensureCoreAgentPrompts;
    const seedResult = await ensureSeeds(prisma as typeof systemPrisma, 'sync');
    errorLog('[core-hash-check] seed result:', JSON.stringify(seedResult));

    if (seedResult.created.length === 0 && seedResult.updated.length === 0) {
      errorLog('[core-hash-check] seed created 0 records, falling back to direct seed');
      const directSeed = options.directSeed ?? directSeedFromPromptFiles;
      await directSeed(prisma as typeof systemPrisma);
    }
  }

  let report: CoreHashParityReport;
  try {
    report = await checkCoreHashParity(prisma, scan);
  } catch (error) {
    if (readonly) throw toReadonlyAgentPromptsError(error);
    throw error;
  }
  log(JSON.stringify(report, null, 2));
  if (report.hasErrors) {
    if (readonly && readonlyNeedsPromptSync(report)) {
      errorLog(
        `[core-hash-check] readonly 模式发现 DB 缺少 ACTIVE prompt 行或锚点不一致（missing-active/db-mismatch）。${READONLY_DB_REMEDIATION}`
      );
    }
    setExitCode(1);
  }
}

async function directSeedFromPromptFiles(prisma: typeof systemPrisma): Promise<void> {
  const files = loadAllPromptFiles().filter((f) => f.archetype !== 'code-only');

  for (const file of files) {
    const existingActive = await prisma.agent_prompts.findFirst({
      where: { agentId: file.agentId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (existingActive) continue;

    const latest = await prisma.agent_prompts.findFirst({
      where: { agentId: file.agentId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const nextVersion = (latest?.version ?? 0) + 1;
    // 与正常 seed 同源：提示词工件不承载模型绑定，且必须带完整 metadata/coreHash/coreVersion，
    // 否则兜底写入的 ACTIVE 行会破坏 v4 锚点对账（2026-12-28）。
    const seed = mapPromptFileToCoreAgentPromptSeed(file);

    await prisma.agent_prompts.create({
      data: {
        id: `ap_seed_${file.agentId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        agentId: file.agentId,
        version: nextVersion,
        name: `v${nextVersion}-${seed.name}`,
        description: seed.description,
        systemPrompt: seed.systemPrompt,
        temperature: seed.temperature,
        maxTokens: seed.maxTokens,
        model: null,
        status: 'ACTIVE',
        createdBy: 'core-hash-check',
        publishedAt: new Date(),
        ...(seed.metadata === undefined ? {} : { metadata: seed.metadata }),
        ...(seed.coreHash === undefined ? {} : { coreHash: seed.coreHash }),
        ...(seed.coreVersion === undefined ? {} : { coreVersion: seed.coreVersion }),
      },
    });
  }
  console.error(`[core-hash-check] direct seed checked ${files.length} files`);
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.log(
        JSON.stringify(
          { hasErrors: true, error: error instanceof Error ? error.message : String(error) },
          null,
          2
        )
      );
      process.exitCode = 1;
    })
    .finally(async () => {
      await systemPrisma.$disconnect();
    });
}
