/**
 * F1：新 prompt 部署同步体检（只读；不写库、不改文件、不调 LLM）— 2026-12-21
 *
 * 目标：emergent-kc-extract / emergent-kc-feed-gate 走 requireActivePrompt:false 的
 * handler-only 直调（默认实现 = prompts/core/<id>.yaml 内存编译；但 callPrompt 仍然会优先
 * 使用 DB 里的 ACTIVE prompt）。所以「部署成功」必须同时成立：
 *   1) 文件真源可编译：core.yaml → compileCoreFile → coreHash；
 *   2) manifest 可解析且生效（resolvePromptContract / resolveRuntimeContract 的 source=manifest，
 *      不是 fallback 到 default）；
 *   3) prompts/skills.yaml 户口簿登记一致（handler-only / coreFile / handlerRef / noPromptFile=false）；
 *   4) DB ACTIVE 基线行与文件同版（systemPrompt、coreHash、metadata.promptLab.coreHash、
 *      temperature/maxTokens 全一致；等价于启动 prompts:sync 为 no-op）；健康中心 w4-corehash 维度 in-sync；
 *   5) 近 N 天 prompt_call_logs 的 prompt 归因完整（版本、promptDrift、session/path/user 归因）。
 *
 * 用法（在 backend/ 下）：
 *   npx ts-node --transpile-only tools/experiments/overnight-ops/prompt-deployment-check.ts
 *   npx ts-node --transpile-only tools/experiments/overnight-ops/prompt-deployment-check.ts --json [--days=7]
 *   npx ts-node --transpile-only tools/experiments/overnight-ops/prompt-deployment-check.ts --strict
 *      （默认 fail 级问题退出码 1；--strict 时 warn 级也退出 1）
 *
 * 退出码：0 通过；1 有 fail（或 --strict 下有 warn）；2 运行异常。
 * 注意：只读，不调用 ensureCoreAgentPrompts('sync')；要修复请按提示运行 prompts:sync 或重启后端。
 */
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import systemPrisma from '../../../src/config/system-database';
import telemetryPrisma from '../../../src/config/telemetry-database';
import {
  loadPromptFile,
  parsePromptFile,
  scanAuthoritativePromptFiles,
} from '../../../src/composers/prompt-files/loader';
import {
  analyzeCoreHashParity,
  type CoreHashParityActiveRow,
} from '../../../src/services/prompt-manifest/check-core-hash-parity';
import { loadCoreFile, computeCoreHash, type CoreFile } from '../../../src/services/prompt-lab/core-file-loader';
import { compileCoreFile } from '../../../src/services/prompt-lab/core-compiler';
import { resolvePromptContract } from '../../../src/services/prompt-lab/resolve-prompt-contract';
import { resolveRuntimeContract } from '../../../src/services/prompt-lab/resolve-runtime-contract';
import {
  loadCoreAgentPromptSeeds,
  matchesSeedConfig,
  type CoreAgentPromptSeed,
} from '../../../src/services/prompt-manifest/seed-core-agent-prompts';
import { loadSkillsBookRaw, REPO_ROOT } from '../../../src/services/skill-registry/skills-file';

export const PROMPT_DEPLOYMENT_TARGETS = ['emergent-kc-extract', 'emergent-kc-feed-gate'] as const;
export type PromptDeploymentTarget = (typeof PROMPT_DEPLOYMENT_TARGETS)[number];

export type DeploymentCheckLevel = 'pass' | 'warn' | 'fail';

export interface DeploymentCheckItem {
  target: string;
  id: string;
  level: DeploymentCheckLevel;
  detail: string;
}

export interface PromptCallLogRowLike {
  agentId: string;
  success: boolean;
  durationMs: number | null;
  promptDrift: boolean;
  systemPromptVersion: number | null;
  userId: string | null;
  pathId: string | null;
  sessionId: string | null;
  errorCode: string | null;
  createdAt: Date | string;
}

export interface PromptCallStats {
  agentId: string;
  total: number;
  success: number;
  failure: number;
  successRate: number | null;
  avgDurationMs: number | null;
  p50DurationMs: number | null;
  p95DurationMs: number | null;
  driftCount: number;
  byVersion: Record<string, number>;
  unattributedVersionCount: number;
  attribution: { missingUserId: number; missingSessionId: number; missingPathId: number };
  /** 最近 10 次调用（按 createdAt 升序取尾部）的归因缺口：只看近期，避免历史残留永久告警。 */
  recent: { sampled: number; missingUserId: number; missingSessionId: number; missingPathId: number };
  errorCodes: Record<string, number>;
  firstAt: string | null;
  lastAt: string | null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

/** 纯函数：prompt_call_logs 行 → 聚合统计（窗口/过滤由调用方完成）。 */
export function summarizePromptCalls(agentId: string, rows: PromptCallLogRowLike[]): PromptCallStats {
  const durations = rows
    .map((row) => row.durationMs)
    .filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms))
    .sort((a, b) => a - b);
  const success = rows.filter((row) => row.success === true).length;
  const byVersion: Record<string, number> = {};
  let unattributedVersionCount = 0;
  const errorCodes: Record<string, number> = {};
  let missingUserId = 0;
  let missingSessionId = 0;
  let missingPathId = 0;
  let driftCount = 0;
  let firstMs = Number.POSITIVE_INFINITY;
  let lastMs = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    if (row.systemPromptVersion === null || row.systemPromptVersion === undefined) unattributedVersionCount += 1;
    else byVersion[String(row.systemPromptVersion)] = (byVersion[String(row.systemPromptVersion)] || 0) + 1;
    if (!row.userId) missingUserId += 1;
    if (!row.sessionId) missingSessionId += 1;
    if (!row.pathId) missingPathId += 1;
    if (row.promptDrift === true) driftCount += 1;
    if (!row.success && row.errorCode) errorCodes[row.errorCode] = (errorCodes[row.errorCode] || 0) + 1;
    const ms = new Date(row.createdAt).getTime();
    if (Number.isFinite(ms)) {
      if (ms < firstMs) firstMs = ms;
      if (ms > lastMs) lastMs = ms;
    }
  }
  return {
    agentId,
    total: rows.length,
    success,
    failure: rows.length - success,
    successRate: rows.length > 0 ? success / rows.length : null,
    avgDurationMs: durations.length > 0 ? round1(durations.reduce((sum, ms) => sum + ms, 0) / durations.length) : null,
    p50DurationMs: percentile(durations, 0.5),
    p95DurationMs: percentile(durations, 0.95),
    driftCount,
    byVersion,
    unattributedVersionCount,
    attribution: { missingUserId, missingSessionId, missingPathId },
    recent: (() => {
      const recentRows = [...rows]
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
        .slice(-10);
      return {
        sampled: recentRows.length,
        missingUserId: recentRows.filter((row) => !row.userId).length,
        missingSessionId: recentRows.filter((row) => !row.sessionId).length,
        missingPathId: recentRows.filter((row) => !row.pathId).length,
      };
    })(),
    errorCodes,
    firstAt: Number.isFinite(firstMs) ? new Date(firstMs).toISOString() : null,
    lastAt: Number.isFinite(lastMs) ? new Date(lastMs).toISOString() : null,
  };
}

/** 每个目标在文件/manifest/户口/DB/健康检查各维度的只读快照。 */
export interface PromptDeploymentTargetSnapshot {
  skillId: string;
  agentId: string;
  core: {
    loaded: boolean;
    valid: boolean;
    computedHash: string | null;
    compiledLength: number | null;
    temperature: number | null;
    maxTokens: number | null;
  };
  promptFile: {
    loaded: boolean;
    coreHash: string | null;
    systemPromptLength: number | null;
    matchesCompiled: boolean;
  };
  seed: { present: boolean; coreHash: string | null; promptLength: number | null };
  manifest: {
    present: boolean;
    skillId: string | null;
    agentId: string | null;
    name: string | null;
    publishEnabled: boolean;
    hasPromptContract: boolean;
    hasRuntimeContract: boolean;
    resolvedPromptContractSource: string | null;
    resolvedRuntimeContractSource: string | null;
  };
  skillsEntry: {
    present: boolean;
    kind: string | null;
    coreFile: string | null;
    expectedCoreFile: string;
    coreFileExists: boolean;
    handlerRef: string | null;
    handlerRefExists: boolean;
    noPromptFile: boolean | null;
    promptArtifact: string | null;
    registrationPoint: string | null;
  };
  db: {
    activeRowCount: number;
    activeVersion: number | null;
    activeCoreHash: string | null;
    activePromptLength: number | null;
    metadataCoreHash: string | null;
    matchesSeed: boolean | null;
    healthCoreHashStatus: string | null;
    totalVersions: number;
  };
  calls: PromptCallStats | null;
}

function normalizePromptText(value: string | null | undefined): string {
  return (value || '').replace(/\r\n/g, '\n').trim();
}

/** 纯函数：把快照转成 pass/warn/fail 检查项。不做 IO。 */
export function evaluatePromptDeployment(snapshot: PromptDeploymentTargetSnapshot): DeploymentCheckItem[] {
  const items: DeploymentCheckItem[] = [];
  const add = (id: string, level: DeploymentCheckLevel, detail: string) => {
    items.push({ target: snapshot.agentId, id, level, detail });
  };
  const hashShort = snapshot.core.computedHash ? snapshot.core.computedHash.slice(0, 12) : 'null';

  if (!snapshot.core.loaded || !snapshot.core.valid || !snapshot.core.computedHash || snapshot.core.compiledLength === null) {
    add('core_file', 'fail', 'core.yaml 缺失/不合法/编译失败（prompts/core/' + snapshot.skillId + '.yaml）');
  } else {
    add('core_file', 'pass', 'core 编译成功 hash=' + hashShort + '… len=' + snapshot.core.compiledLength);
  }

  if (!snapshot.promptFile.loaded) {
    add('prompt_file', 'fail', 'loadPromptFile 返回空（默认实现缺失）');
  } else if (!snapshot.promptFile.matchesCompiled || snapshot.promptFile.coreHash !== snapshot.core.computedHash) {
    add('prompt_file', 'fail', 'loadPromptFile 的 systemPrompt/coreHash 与编译结果不一致');
  } else {
    add('prompt_file', 'pass', 'loadPromptFile 与编译产物一致（len=' + snapshot.promptFile.systemPromptLength + '）');
  }

  if (!snapshot.seed.present) {
    add('seed', 'fail', 'loadCoreAgentPromptSeeds() 中无此 prompt（启动 sync 不会维护它）');
  } else if (snapshot.seed.coreHash !== snapshot.core.computedHash) {
    add('seed', 'fail', 'seed.coreHash 与编译结果不一致（seed=' + String(snapshot.seed.coreHash).slice(0, 12) + '…）');
  } else {
    add('seed', 'pass', 'seed 已生成且 coreHash 一致（len=' + snapshot.seed.promptLength + '）');
  }

  if (!snapshot.manifest.present) {
    add('manifest', 'fail', 'prompts/manifests/' + snapshot.skillId + '.yaml 缺失或无法解析');
  } else {
    const manifestProblems: string[] = [];
    if (snapshot.manifest.skillId !== snapshot.skillId) manifestProblems.push('skillId=' + String(snapshot.manifest.skillId));
    if (snapshot.manifest.agentId !== snapshot.agentId) manifestProblems.push('agentId=' + String(snapshot.manifest.agentId));
    if (!snapshot.manifest.name) manifestProblems.push('name 为空');
    if (!snapshot.manifest.publishEnabled) manifestProblems.push('publish.enabled != true');
    if (!snapshot.manifest.hasPromptContract) manifestProblems.push('缺 promptContract');
    if (!snapshot.manifest.hasRuntimeContract) manifestProblems.push('缺 runtimeContract');
    if (snapshot.manifest.resolvedPromptContractSource !== 'manifest') manifestProblems.push('promptContract 解析 source=' + String(snapshot.manifest.resolvedPromptContractSource));
    if (snapshot.manifest.resolvedRuntimeContractSource !== 'manifest') manifestProblems.push('runtimeContract 解析 source=' + String(snapshot.manifest.resolvedRuntimeContractSource));
    if (manifestProblems.length > 0) add('manifest', 'fail', 'manifest 契约不完整/未生效：' + manifestProblems.join('; '));
    else add('manifest', 'pass', 'manifest 存在，promptContract/runtimeContract 均解析为 source=manifest，publish.enabled=true');
  }

  if (!snapshot.skillsEntry.present) {
    add('skills_entry', 'fail', 'prompts/skills.yaml 无 ' + snapshot.skillId + ' 条目');
  } else {
    const skillProblems: string[] = [];
    if (snapshot.skillsEntry.kind !== 'handler-only') skillProblems.push('kind=' + String(snapshot.skillsEntry.kind));
    if (snapshot.skillsEntry.coreFile !== snapshot.skillsEntry.expectedCoreFile) skillProblems.push('coreFile=' + String(snapshot.skillsEntry.coreFile));
    else if (!snapshot.skillsEntry.coreFileExists) skillProblems.push('coreFile 文件不存在：' + snapshot.skillsEntry.coreFile);
    if (!snapshot.skillsEntry.handlerRef) skillProblems.push('缺 handlerRef');
    else if (!snapshot.skillsEntry.handlerRefExists) skillProblems.push('handlerRef 文件不存在：' + snapshot.skillsEntry.handlerRef);
    if (snapshot.skillsEntry.promptArtifact) skillProblems.push('promptArtifact 不应与 coreFile 并存：' + snapshot.skillsEntry.promptArtifact);
    if (snapshot.skillsEntry.registrationPoint !== 'none') skillProblems.push('registrationPoint=' + String(snapshot.skillsEntry.registrationPoint) + '（handler-only 应为 none）');
    if (skillProblems.length > 0) add('skills_entry', 'fail', 'skills.yaml 条目不一致：' + skillProblems.join('; '));
    else add('skills_entry', 'pass', 'skills.yaml 条目一致（handler-only/coreFile 文件存在/handlerRef 文件存在/registrationPoint=none）');
  }

  if (snapshot.db.activeRowCount === 0) {
    add('db_active_prompt', 'fail', 'system DB 无 ACTIVE 基线行（variant=null）；需运行 prompts:sync 或重启');
  } else if (snapshot.db.activeRowCount > 1) {
    add('db_active_prompt', 'fail', 'system DB 存在 ' + snapshot.db.activeRowCount + ' 条 ACTIVE 基线行（variant=null），版本指针不唯一');
  } else {
    add('db_active_prompt', 'pass', 'ACTIVE v' + String(snapshot.db.activeVersion) + '（len=' + String(snapshot.db.activePromptLength) + '）');
  }

  if (snapshot.db.activeRowCount > 0) {
    const hashProblems: string[] = [];
    if (snapshot.db.activeCoreHash !== snapshot.core.computedHash) hashProblems.push('ACTIVE coreHash=' + String(snapshot.db.activeCoreHash).slice(0, 12) + '…');
    if (snapshot.db.metadataCoreHash !== snapshot.core.computedHash) hashProblems.push('metadata.promptLab.coreHash=' + String(snapshot.db.metadataCoreHash).slice(0, 12) + '…');
    if (hashProblems.length > 0) add('db_core_hash', 'fail', 'DB ACTIVE 与文件不同版：' + hashProblems.join('; ') + '（文件=' + hashShort + '…）');
    else add('db_core_hash', 'pass', 'DB ACTIVE coreHash + metadata.promptLab.coreHash 与文件一致');

    if (snapshot.db.matchesSeed === false) {
      add('db_seed_match', 'fail', 'ACTIVE 行与当前 seed 不一致（systemPrompt/temperature/maxTokens/metadata）；启动 prompts:sync 会改写 ACTIVE → 需先发布/同步');
    } else if (snapshot.db.matchesSeed === true) {
      add('db_seed_match', 'pass', 'ACTIVE 行与 seed 完全一致 → prompts:sync 为 no-op');
    }

    if (snapshot.db.healthCoreHashStatus === null) {
      add('health_corehash', 'warn', '健康中心 w4-corehash 报告未覆盖此 prompt');
    } else if (snapshot.db.healthCoreHashStatus === 'in-sync') {
      add('health_corehash', 'pass', '健康中心 w4-corehash = in-sync');
    } else {
      add('health_corehash', 'fail', '健康中心 w4-corehash = ' + snapshot.db.healthCoreHashStatus);
    }
  }

  const calls = snapshot.calls;
  if (!calls) {
    add('runtime_calls', 'warn', '未读取 prompt_call_logs（--no-calls）');
  } else if (calls.total === 0) {
    add('runtime_calls', 'warn', '窗口内无 prompt_call_logs 调用记录（部署后还没真实调用？）');
  } else {
    const versionKeys = Object.keys(calls.byVersion).sort();
    const versionInfo = versionKeys.length > 0 ? versionKeys.map((v) => 'v' + v + '×' + calls.byVersion[v]).join(' ') : '无';
    const activity = 'calls=' + calls.total + ' success=' + calls.success + '/' + calls.total
      + ' avg=' + String(calls.avgDurationMs) + 'ms p50=' + String(calls.p50DurationMs) + ' p95=' + String(calls.p95DurationMs)
      + ' versions=[' + versionInfo + '] unattributedVersion=' + calls.unattributedVersionCount
      + ' drift=' + calls.driftCount;
    const runtimeProblems: string[] = [];
    if (snapshot.db.activeVersion !== null && calls.byVersion[String(snapshot.db.activeVersion)] === undefined) {
      runtimeProblems.push('窗口内调用未命中当前 ACTIVE v' + snapshot.db.activeVersion);
    }
    if (calls.driftCount > 0) runtimeProblems.push('promptDrift=' + calls.driftCount + '（调用实际使用 DB prompt 且与文件默认不同）');
    if (calls.unattributedVersionCount > 0) runtimeProblems.push('systemPromptVersion 为空 ' + calls.unattributedVersionCount + ' 条');
    if (runtimeProblems.length > 0) add('runtime_calls', 'warn', activity + '；问题：' + runtimeProblems.join('; '));
    else add('runtime_calls', 'pass', activity);

    // 归因口径按调用形态区分：extract 是会话级（session/path/user 必填）；feed-gate 是 stage/lesson 级，
    // 没有会话上下文，sessionId 天然可空（有 target.sessionId 时会带上）。
    const gate = snapshot.skillId === 'emergent-kc-feed-gate';
    const recentProblems: string[] = [];
    if (calls.recent.missingUserId > 0) recentProblems.push('userId 缺失 ' + calls.recent.missingUserId);
    if (calls.recent.missingPathId > 0) recentProblems.push('pathId 缺失 ' + calls.recent.missingPathId);
    if (!gate && calls.recent.missingSessionId > 0) recentProblems.push('sessionId 缺失 ' + calls.recent.missingSessionId);
    const historicalProblems: string[] = [];
    if (calls.attribution.missingUserId > 0) historicalProblems.push('userId 缺失 ' + calls.attribution.missingUserId);
    if (calls.attribution.missingPathId > 0) historicalProblems.push('pathId 缺失 ' + calls.attribution.missingPathId);
    if (!gate && calls.attribution.missingSessionId > 0) historicalProblems.push('sessionId 缺失 ' + calls.attribution.missingSessionId);
    const recentNote = '最近 ' + calls.recent.sampled + ' 次调用' + (recentProblems.length > 0 ? '归因缺口：' + recentProblems.join('; ') : (gate ? 'userId/pathId 归因完整' : 'userId/pathId/sessionId 归因完整'));
    const historicalNote = historicalProblems.length > 0 ? '；窗口内历史缺失：' + historicalProblems.join('; ') : '';
    if (recentProblems.length > 0) add('prompt_attribution', 'warn', recentNote + historicalNote);
    else add('prompt_attribution', 'pass', recentNote + historicalNote);
  }

  return items;
}

export interface PromptDeploymentReport {
  generatedAt: string;
  windowDays: number;
  windowStart: string;
  targets: PromptDeploymentTarget[];
  checks: DeploymentCheckItem[];
  snapshots: PromptDeploymentTargetSnapshot[];
  summary: { total: number; pass: number; warn: number; fail: number; ok: boolean };
}

export interface LoadPromptDeploymentInput {
  targets?: readonly PromptDeploymentTarget[];
  days?: number;
  includeCalls?: boolean;
  now?: Date;
}

/** IO 装配：读文件 + 读 system/main DB（全部只读）→ 快照 + 检查项。 */
export async function loadPromptDeploymentReport(input: LoadPromptDeploymentInput = {}): Promise<PromptDeploymentReport> {
  const targets = (input.targets ?? PROMPT_DEPLOYMENT_TARGETS).slice();
  const days = input.days ?? 7;
  const includeCalls = input.includeCalls !== false;
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - days * 86400000);
  const agentIds = targets.map((id) => 'skill:' + id);

  const [scan, activeRows, book, seeds] = await Promise.all([
    Promise.resolve(scanAuthoritativePromptFiles()),
    systemPrisma.agent_prompts.findMany({
      where: { status: 'ACTIVE', variant: null },
      select: { agentId: true, metadata: true, coreHash: true, coreVersion: true },
    }),
    Promise.resolve(loadSkillsBookRaw()),
    Promise.resolve(loadCoreAgentPromptSeeds()),
  ]);

  const parity = analyzeCoreHashParity({
    files: scan.files,
    activeRows: activeRows as CoreHashParityActiveRow[],
    loadCore: (skillId) => loadCoreFile(skillId),
    diagnostics: scan.diagnostics,
  });

  let callRows: PromptCallLogRowLike[] = [];
  if (includeCalls) {
    callRows = await telemetryPrisma.prompt_call_logs.findMany({
      where: { agentId: { in: agentIds }, createdAt: { gte: since } },
      select: {
        agentId: true,
        success: true,
        durationMs: true,
        promptDrift: true,
        systemPromptVersion: true,
        userId: true,
        pathId: true,
        sessionId: true,
        errorCode: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  const snapshots: PromptDeploymentTargetSnapshot[] = [];
  for (const skillId of targets) {
    const agentId = 'skill:' + skillId;
    const loaded = loadCoreFile(skillId);
    const core: CoreFile | null = loaded?.core ?? null;
    const computedHash = core ? computeCoreHash(core) : null;
    let compiledPrompt: string | null = null;
    let compiledBodyLength: number | null = null;
    let compiledTemperature: number | null = null;
    let compiledMaxTokens: number | null = null;
    if (core) {
      try {
        const compiled = compileCoreFile(core, { coreVersion: core.coreVersion ?? 1 });
        compiledPrompt = compiled.prompt;
        compiledBodyLength = normalizePromptText(parsePromptFile('compiled.prompt', compiled.prompt).systemPrompt).length;
        compiledTemperature = typeof core.params?.temperature === 'number' ? core.params.temperature : null;
        compiledMaxTokens = typeof core.params?.maxTokens === 'number' ? core.params.maxTokens : null;
      } catch {
        compiledPrompt = null;
        compiledBodyLength = null;
      }
    }
    const promptFile = loadPromptFile(agentId);
    const seed: CoreAgentPromptSeed | undefined = seeds.find((item) => item.agentId === agentId);
    const compiledBody = compiledPrompt ? parsePromptFile('compiled.prompt', compiledPrompt).systemPrompt : null;

    const manifestPath = path.join(REPO_ROOT, 'prompts', 'manifests', skillId + '.yaml');
    let manifestPresent = false;
    let manifestRaw: Record<string, unknown> | null = null;
    try {
      const parsed = yaml.load(fs.readFileSync(manifestPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        manifestRaw = parsed as Record<string, unknown>;
        manifestPresent = true;
      }
    } catch {
      manifestRaw = null;
    }
    const resolvedPrompt = manifestPresent ? await resolvePromptContract(agentId) : null;
    const resolvedRuntime = manifestPresent ? await resolveRuntimeContract(agentId) : null;

    const entry = book.skills.find((item) => item.skillId === skillId);
    const handlerRefExists = entry?.handlerRef ? fs.existsSync(path.join(REPO_ROOT, entry.handlerRef)) : false;
    const expectedCoreFile = 'prompts/core/' + skillId + '.yaml';
    const coreFileExists = fs.existsSync(path.join(REPO_ROOT, expectedCoreFile));

    const activeForTarget = await systemPrisma.agent_prompts.findMany({
      where: { agentId, status: 'ACTIVE', variant: null },
      orderBy: [{ publishedAt: 'desc' }, { updatedAt: 'desc' }, { version: 'desc' }],
      select: {
        version: true,
        systemPrompt: true,
        temperature: true,
        maxTokens: true,
        model: true,
        metadata: true,
        coreHash: true,
        coreVersion: true,
      },
    });
    const active = activeForTarget[0] ?? null;
    let metadataCoreHash: string | null = null;
    if (active?.metadata) {
      try {
        const parsed = JSON.parse(active.metadata) as { promptLab?: { coreHash?: unknown } };
        if (typeof parsed?.promptLab?.coreHash === 'string') metadataCoreHash = parsed.promptLab.coreHash;
      } catch {
        metadataCoreHash = null;
      }
    }
    const totalVersions = await systemPrisma.agent_prompts.count({ where: { agentId } });
    const parityEntry = parity.results.find((item) => item.agentId === agentId) ?? null;

    snapshots.push({
      skillId,
      agentId,
      core: {
        loaded: loaded !== null && loaded !== undefined,
        valid: core !== null,
        computedHash,
        compiledLength: compiledBodyLength,
        temperature: compiledTemperature,
        maxTokens: compiledMaxTokens,
      },
      promptFile: {
        loaded: Boolean(promptFile && promptFile.systemPrompt),
        coreHash: promptFile?.coreHash ?? null,
        systemPromptLength: promptFile ? normalizePromptText(promptFile.systemPrompt).length : null,
        matchesCompiled: Boolean(promptFile && compiledBody !== null && normalizePromptText(promptFile.systemPrompt) === normalizePromptText(compiledBody)),
      },
      seed: {
        present: Boolean(seed),
        coreHash: seed?.coreHash ?? null,
        promptLength: seed ? normalizePromptText(seed.systemPrompt).length : null,
      },
      manifest: {
        present: manifestPresent,
        skillId: manifestRaw && typeof manifestRaw.skillId === 'string' ? manifestRaw.skillId : null,
        agentId: manifestRaw && typeof manifestRaw.agentId === 'string' ? manifestRaw.agentId : null,
        name: manifestRaw && typeof manifestRaw.name === 'string' ? manifestRaw.name : null,
        publishEnabled: Boolean(manifestRaw && manifestRaw.publish && (manifestRaw.publish as { enabled?: unknown }).enabled === true),
        hasPromptContract: Boolean(manifestRaw && manifestRaw.promptContract),
        hasRuntimeContract: Boolean(manifestRaw && manifestRaw.runtimeContract),
        resolvedPromptContractSource: resolvedPrompt?.source ?? null,
        resolvedRuntimeContractSource: resolvedRuntime?.source ?? null,
      },
      skillsEntry: {
        present: Boolean(entry),
        kind: entry?.kind ?? null,
        coreFile: entry?.coreFile ?? null,
        expectedCoreFile,
        coreFileExists,
        handlerRef: entry?.handlerRef ?? null,
        handlerRefExists,
        noPromptFile: entry?.noPromptFile ?? null,
        promptArtifact: entry?.promptArtifact ?? null,
        registrationPoint: entry?.registrationPoint ?? null,
      },
      db: {
        activeRowCount: activeForTarget.length,
        activeVersion: active?.version ?? null,
        activeCoreHash: active?.coreHash ?? null,
        activePromptLength: active ? normalizePromptText(active.systemPrompt).length : null,
        metadataCoreHash,
        matchesSeed: active && seed ? matchesSeedConfig(active, seed) : null,
        healthCoreHashStatus: parityEntry?.status ?? null,
        totalVersions,
      },
      calls: includeCalls ? summarizePromptCalls(agentId, callRows.filter((row) => row.agentId === agentId)) : null,
    });
  }

  const checks = snapshots.flatMap((snapshot) => evaluatePromptDeployment(snapshot));
  const summary = {
    total: checks.length,
    pass: checks.filter((item) => item.level === 'pass').length,
    warn: checks.filter((item) => item.level === 'warn').length,
    fail: checks.filter((item) => item.level === 'fail').length,
    ok: checks.every((item) => item.level !== 'fail'),
  };

  return {
    generatedAt: now.toISOString(),
    windowDays: days,
    windowStart: since.toISOString(),
    targets,
    checks,
    snapshots,
    summary,
  };
}

function parseArgs(argv: string[]): { json: boolean; strict: boolean; days: number; includeCalls: boolean; help: boolean; out: string | null } {
  const args: { json: boolean; strict: boolean; days: number; includeCalls: boolean; help: boolean; out: string | null } = { json: false, strict: false, days: 7, includeCalls: true, help: false, out: null };
  for (const raw of argv) {
    if (raw === '--json') args.json = true;
    else if (raw === '--strict') args.strict = true;
    else if (raw === '--no-calls') args.includeCalls = false;
    else if (raw === '--help' || raw === '-h') args.help = true;
    else if (raw.startsWith('--out=')) args.out = raw.slice('--out='.length);
    else if (raw.startsWith('--days=')) {
      const value = Number(raw.slice('--days='.length));
      if (Number.isFinite(value) && value > 0) args.days = value;
    }
  }
  return args;
}

function printHumanReport(report: PromptDeploymentReport): void {
  const lines: string[] = [];
  lines.push('# Prompt 部署同步体检（只读）  ' + report.generatedAt + '  窗口=' + report.windowDays + 'd');
  for (const snapshot of report.snapshots) {
    lines.push('');
    lines.push('## ' + snapshot.agentId + '  [hash=' + String(snapshot.core.computedHash).slice(0, 12) + '… ACTIVE=v' + String(snapshot.db.activeVersion) + ' totalVersions=' + snapshot.db.totalVersions + ']');
    for (const item of report.checks.filter((check) => check.target === snapshot.agentId)) {
      lines.push('  [' + item.level.toUpperCase() + '] ' + item.id + ': ' + item.detail);
    }
  }
  lines.push('');
  lines.push('summary: pass=' + report.summary.pass + ' warn=' + report.summary.warn + ' fail=' + report.summary.fail + ' → ' + (report.summary.ok ? 'OK' : 'FAILED'));
  process.stdout.write(lines.join('\n') + '\n');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write('用法: ts-node --transpile-only tools/experiments/overnight-ops/prompt-deployment-check.ts [--json] [--strict] [--days=7] [--no-calls]\n');
    return;
  }
  const report = await loadPromptDeploymentReport({ days: args.days, includeCalls: args.includeCalls });
  if (args.out) {
    const fsOut = await import('node:fs');
    const pathOut = await import('node:path');
    fsOut.mkdirSync(pathOut.dirname(pathOut.resolve(args.out)), { recursive: true });
    fsOut.writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (args.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  else printHumanReport(report);
  const failed = !report.summary.ok || (args.strict && report.summary.warn > 0);
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error('[prompt-deployment-check] 运行失败：', error);
      process.exitCode = 2;
    })
    .finally(async () => {
      await Promise.allSettled([systemPrisma.$disconnect(), telemetryPrisma.$disconnect()]);
    });
}
