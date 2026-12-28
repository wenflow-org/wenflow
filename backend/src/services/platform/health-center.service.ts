/**
 * 健康中心聚合服务（基准体系版，DRIFT_BASELINE_SURVEY.md §4/§5）
 *
 * 三分语义模型：
 * - baseline-drift（基准漂移）：镜像偏离唯一声明源，方向确定 → 可一键修复（仅 fixable 类）
 * - consistency（一致性偏差）：双向对等、无单方基准 → 只提示不自动修（409 + 人工指引）
 * - override-record（覆盖记录）：managedByCode=false 的 admin 覆盖行 → info 只读展示
 * - runtime-info（运行时观测）：prompt_call_logs.promptDrift 遥测 → info 只读展示
 *
 * 每项携带基准元数据（base/semantics），全部复用既有纯函数/装配函数，禁止复制逻辑：
 * - W4 coreHash：analyzeCoreHashParity（check-core-hash-parity.ts）
 * - W1/W2/W3/W4：analyzeSkillReadiness（skills-readiness.service.ts）
 * - fields-sync：analyzeCoreFieldsSync（check-core-fields-sync.ts）
 * - 字段路由漂移：detectFieldRoutingDrift（field-routing-bootstrap.service.ts），
 *   contract 维度独立成项（P4：declared 值经 deriveContract(manifest) 派生，真实基准为 manifest）
 * - 快照：checkAgentSnapshotsDrift / generateAgentSnapshotsContent（generate-agent-snapshots.ts）
 * - yaml 交叉：runYamlVocabularyCheck（check-yaml-vocabulary.ts）
 * - 契约 parity：analyzePromptRuntimeContractMetadataParity + 查询装配（check-prompt-runtime-contract-metadata-parity.ts）
 * - 参数一致性（P1 两写）：core params ↔ skills/<skill>/definition.ts（manifest runtimeDefaults
 *   已于 P0-1 废弃），只读比对（definition.ts 是代码声明，不可一键修）
 *
 * 修复（POST /fix，仅 semantics='baseline-drift' 且 action='fixable'）：
 * - w4-corehash：备份 core/*.yaml → ensureCoreAgentPrompts('sync')（2026-12-01 起无产物层可编译）
 * - field-routing / field-routing-contract：syncStageFieldRoutingsFromFile 全量对账（跳过覆盖行）
 * - snapshots：备份 agent-snapshots.md → 重生成
 * 修复写 node_config_changes 审计（changeType='health-fix'，actorId），改 git 跟踪文件时响应注明需提交。
 */

import * as fs from 'fs';
import * as path from 'path';
import { loadSkillsBookRaw, type SkillsBook } from '../skill-registry/skills-file';
import { scanAuthoritativePromptFiles, type PromptFileScanResult } from '../../composers/prompt-files/loader';
import { scanCoreFiles, loadCoreFile, CORE_FILES_DIR } from '../prompt-lab/core-file-loader';
import {
  analyzeCoreHashParity,
  type CoreHashParityActiveRow,
  type CoreHashParityReport,
} from '../prompt-manifest/check-core-hash-parity';
import { analyzeSkillReadiness, type SkillsReadinessReport } from '../skill-registry/skills-readiness.service';
import {
  analyzeCoreFieldsSync,
  type CoreFieldsSyncSkillReport,
} from '../prompt-manifest/check-core-fields-sync';
import {
  detectFieldRoutingDrift,
  syncStageFieldRoutingsFromFile,
  type FieldRoutingDriftReport,
  type FieldRoutingFullSyncReport,
} from '../field-routing/field-routing-bootstrap.service';
import {
  analyzePromptRuntimeContractMetadataParity,
  collectDeclaredPromptRuntimeContractAgentIdCandidates,
  queryActivePromptRuntimeContractMetadataRows,
  type PromptRuntimeContractMetadataParityReport,
} from '../prompt-manifest/check-prompt-runtime-contract-metadata-parity';
import {
  runYamlVocabularyCheck,
  type YamlVocabularyCheckReport,
} from '../prompt-manifest/check-yaml-vocabulary';
import {
  AGENT_SNAPSHOTS_TARGET,
  checkAgentSnapshotsDrift,
  generateAgentSnapshotsContent,
} from '../prompt-manifest/generate-agent-snapshots';
import { ensureCoreAgentPrompts } from '../prompt-manifest/seed-core-agent-prompts';
import systemPrisma from '../../config/system-database';
import telemetryPrisma from '../../config/telemetry-database';
import {
  loadOrchestrationFiles,
  type OrchestrationStage,
} from '../field-routing/orchestration-file';
import { SKILL_RUNTIME_DEFINITIONS } from '../../coordinators/definitions-registry';
import { collectUnresolvedOrchestrationSteps } from '../agents/orchestration-steps.service';
import type { CoreAgentPromptEnsureResult } from '../prompt-manifest/seed-core-agent-prompts';
import type { Prisma as SystemPrisma } from '../../generated/system-client';
import type { Prisma as MainPrisma } from '@prisma/client';
import type { ActivePromptRuntimeContractMetadataRow } from '../prompt-manifest/check-prompt-runtime-contract-metadata-parity';

export interface HealthCenterPromptRow extends ActivePromptRuntimeContractMetadataRow {
  coreHash?: string | null;
  coreVersion?: number | null;
}

// ============================================================
// 类型（基准元数据 schema，DRIFT_BASELINE_SURVEY §4.1）
// ============================================================

export type HealthCenterBase =
  | 'file:core.yaml'        // 业务 SSOT（W4、yaml C1/C2、params P1）
  | 'file:manifest'         // 契约层（契约 parity、字段路由 contract 维度——P4 名实不符修正）
  | 'file:orchestration'    // 数据面（字段路由 field/routing 维度、快照）
  | 'file:skills.yaml'      // 户口簿（W1/W2，偏基准）
  | 'bidirectional'         // 无单方基准（fields-sync、W3）
  | 'db:managed'            // 覆盖层（managedByCode=false 行）
  | 'runtime';              // 运行时观测（prompt_call_logs.promptDrift）

export type HealthCenterSemantics = 'baseline-drift' | 'consistency' | 'override-record' | 'runtime-info';

export type HealthSeverity = 'ok' | 'warn' | 'error' | 'info';

export type HealthCenterAction = 'fixable' | 'manual' | 'none';

export interface HealthCenterItem {
  id: string;
  label: string;
  /** 基准元数据：谁是真源 */
  base: HealthCenterBase;
  /** 语义分级：决定修复语义 */
  semantics: HealthCenterSemantics;
  severity: HealthSeverity;
  status: string;
  count: number;
  detail: string[];
  cause: string;
  /** 正常态（severity=ok 或计数为 0）时行内那句说明。
      2026-11-07 用户走查「0 正常，底下却印着过期了、查不到」：cause 写的是**故障时的原因**，
      正常态照印就是拿故障文案吓人。正常态改读本字段（一句「查了什么、结论是什么」）。 */
  okNote: string;
  action: HealthCenterAction;
  fixHint: string;
  source: string;
}

export interface HealthCenterSummary {
  total: number;
  baselineDrift: number;
  consistency: number;
  overrideRecord: number;
  fixable: number;
}

export interface HealthCenterReport {
  generatedAt: string;
  summary: HealthCenterSummary;
  items: HealthCenterItem[];
}

export interface HealthCenterDbAdapter {
  agent_prompts: {
    findMany: (args?: SystemPrisma.agent_promptsFindManyArgs) => Promise<HealthCenterPromptRow[]>;
  };
  skill_registrations: {
    findMany: (args?: SystemPrisma.skill_registrationsFindManyArgs) => Promise<Array<{ name: string; updatedAt?: Date | string | null }>>;
  };
  agent_contracts: { findMany: (args?: SystemPrisma.agent_contractsFindManyArgs) => Promise<Array<Record<string, unknown>>> };
  field_definitions: { findMany: (args?: SystemPrisma.field_definitionsFindManyArgs) => Promise<Array<Record<string, unknown>>> };
  agent_field_routings: { findMany: (args?: SystemPrisma.agent_field_routingsFindManyArgs) => Promise<Array<Record<string, unknown>>> };
  node_config_changes: {
    create: (args: { data: Record<string, unknown> }) => Promise<unknown>;
  };
  /** 运行时 prompt 漂移遥测（遥测库 prompt_call_logs；未配置 TELEMETRY_DATABASE_URL 时遥测客户端复用主库）；缺省时 runtime 项标记不可用 */
  prompt_call_logs?: {
    findMany: (args?: MainPrisma.prompt_call_logsFindManyArgs) => Promise<Array<{ agentId: string; createdAt?: Date | string | null }>>;
  };
}

// ============================================================
// P1 参数一致性（只读比对，纯函数 + fs 装配）
// ============================================================

export interface ParamsConsistencyRow {
  skillId: string;
  core: { temperature: number; maxTokens: number } | null;
  definition: { defaultTemperature?: number; defaultMaxTokens?: number } | null;
  /**
   * definition.ts 存在预期：mainline 技能必须有定义文件；
   * aux/handler-only 的定义义务在 skills.yaml manifest + handler META（v4-aux-skills 形态），
   * 无 definition.ts 是预期形态，不产生"缺失"提示。
   */
  expectDefinition: boolean;
}

export interface ParamsConsistencyMismatch {
  skillId: string;
  field: 'temperature' | 'maxTokens';
  core: number | null;
  definition: number | null | undefined;
}

export interface ParamsConsistencyResult {
  mismatches: ParamsConsistencyMismatch[];
  /** definition.ts 未声明 defaultTemperature/defaultMaxTokens（或整个 definition 缺失）——只注明，不视为漂移 */
  missingDeclarations: string[];
}

/**
 * P1 两写比对：core params（真源）↔ skills/<skill>/definition.ts defaultTemperature/
 * defaultMaxTokens（展示权威）。manifest runtimeDefaults 已于 P0-1 废弃（参数唯一写源 = core）。
 * 任一已声明处与其他处不一致即 mismatch；definition.ts 缺声明只注明。
 */
export function analyzeParamsConsistency(rows: ParamsConsistencyRow[]): ParamsConsistencyResult {
  const mismatches: ParamsConsistencyMismatch[] = [];
  const missingDeclarations: string[] = [];

  for (const row of rows) {
    if (!row.core) continue;
    const def = row.definition;
    if (!def) {
      // 仅 mainline 需要 definition.ts；aux/handler-only 由 manifest 承载，缺失是预期形态
      if (row.expectDefinition) {
        missingDeclarations.push(`${row.skillId}：definition.ts 缺失（无 defaultTemperature/defaultMaxTokens）`);
      }
      continue;
    } else {
      const missing: string[] = [];
      if (def.defaultTemperature === undefined) missing.push('defaultTemperature');
      if (def.defaultMaxTokens === undefined) missing.push('defaultMaxTokens');
      if (missing.length > 0) missingDeclarations.push(`${row.skillId}：definition.ts 未声明 ${missing.join('/')}`);
    }

    for (const field of ['temperature', 'maxTokens'] as const) {
      const coreValue = row.core[field];
      const defValue = field === 'temperature' ? def.defaultTemperature : def.defaultMaxTokens;
      const declared: Array<[string, number | undefined | null]> = [
        ['core', coreValue],
        ['definition', defValue],
      ];
      const declaredValues = declared.filter(([, value]) => typeof value === 'number') as Array<[string, number]>;
      if (declaredValues.length < 2) continue;
      const first = declaredValues[0][1];
      const diverging = declaredValues.filter(([, value]) => value !== first);
      if (diverging.length > 0) {
        mismatches.push({
          skillId: row.skillId,
          field,
          core: coreValue,
          definition: defValue,
        });
      }
    }
  }

  return { mismatches, missingDeclarations: [...new Set(missingDeclarations)].sort() };
}

/** fs 装配：core 扫描 + SKILL_RUNTIME_DEFINITIONS 注册表 → 纯函数比对（P1 两写：manifest runtimeDefaults 已废弃） */
export function buildParamsConsistencyCheck(): ParamsConsistencyResult {
  const { files: cores } = scanCoreFiles();
  const definitions = new Map<string, { defaultTemperature?: number; defaultMaxTokens?: number }>();
  for (const def of SKILL_RUNTIME_DEFINITIONS) {
    const skillId = String(def.id || '').replace(/^skill:/, '').trim();
    if (!skillId) continue;
    definitions.set(skillId, {
      defaultTemperature: def.defaultTemperature,
      defaultMaxTokens: def.defaultMaxTokens,
    });
  }
  // definition.ts 存在预期：mainline 需定义文件（aux/handler-only 定义义务在 manifest + handler META）
  const book = loadSkillsBookRaw();
  const expectDefinitionBySkill = new Map(book.skills.map((entry) => [entry.skillId, entry.kind === 'mainline']));
  return analyzeParamsConsistency(
    cores.map((core) => ({
      skillId: core.skillId,
      core: { temperature: core.params.temperature, maxTokens: core.params.maxTokens },
      definition: definitions.get(core.skillId) ?? null,
      expectDefinition: expectDefinitionBySkill.get(core.skillId) ?? false,
    })),
  );
}

// ============================================================
// 聚合（GET /api/admin/health-center）与巡检聚合（GET /health-center/summary）共享扫描层
// ============================================================

function buildItem(
  id: string,
  fields: Omit<HealthCenterItem, 'id' | 'okNote'> & { okNote?: string },
): HealthCenterItem {
  return { id, okNote: fields.okNote ?? '检查通过：声明与登记一致', ...fields };
}

/**
 * 单次扫描的中间产物：健康中心 14 项报告与巡检聚合报告共用的数据底座。
 * 一次请求只做一次 fs 扫描 + 一次 DB 查询 + 一轮纯函数分析（YAML 解析走 yaml-file-cache）。
 */
export interface HealthCenterScanData {
  scan: PromptFileScanResult;
  book: SkillsBook;
  orchestrationStages: OrchestrationStage[];
  activeRows: CoreHashParityActiveRow[];
  registrations: Array<{ name: string; updatedAt?: Date | string | null }>;
  driftReport: FieldRoutingDriftReport;
  parityActiveRows: ActivePromptRuntimeContractMetadataRow[];
  overrideRows: [
    Array<Record<string, unknown>>,
    Array<Record<string, unknown>>,
    Array<Record<string, unknown>>,
  ];
  runtimeDriftRows: {
    rows: Array<{ agentId: string; createdAt?: Date | string | null }>;
    note: string | null;
  };
  parityReport: CoreHashParityReport;
  readiness: SkillsReadinessReport;
  fieldsSyncReports: CoreFieldsSyncSkillReport[];
  contractParity: PromptRuntimeContractMetadataParityReport;
  snapshotCheck: { drifted: boolean; detail: string };
  yamlCheck: YamlVocabularyCheckReport;
  paramsCheck: ParamsConsistencyResult;
}

/**
 * 单次扫描层：fs 目录扫描 + DB 查询 + 复用既有纯函数分析，一次取齐全部中间产物。
 * buildHealthCenterReport 与 buildHealthCenterSummaryReport 共用本层，
 * 两个端点不重复扫描/重复查询。options.book 仅供测试注入（无 skill 空态）。
 */
export async function collectHealthCenterScan(
  db: HealthCenterDbAdapter,
  options?: { book?: SkillsBook },
): Promise<HealthCenterScanData> {
  const scan = scanAuthoritativePromptFiles();
  const book = options?.book ?? loadSkillsBookRaw();
  const orchestrationStages = loadOrchestrationFiles();

  const [activeRows, registrations, driftReport, parityActiveRows, overrideRows, runtimeDriftRows] = await Promise.all([
    // 只取基线行（variant: null），与 W4/core-hash-parity、skills-readiness 同一口径；
    // A/B 实验臂行不参与基线对账，漏过滤会被当成基线误报 db-mismatch。
    db.agent_prompts.findMany({
      where: { status: 'ACTIVE', variant: null },
      select: { agentId: true, metadata: true, coreHash: true, coreVersion: true },
    }),
    db.skill_registrations.findMany({ select: { name: true, updatedAt: true } }),
    detectFieldRoutingDrift(db, { stages: orchestrationStages }),
    queryActivePromptRuntimeContractMetadataRows(
      db,
      collectDeclaredPromptRuntimeContractAgentIdCandidates(scan.files),
    ),
    Promise.all([
      db.agent_contracts.findMany({ where: { managedByCode: false } }),
      db.field_definitions.findMany({ where: { managedByCode: false } }),
      db.agent_field_routings.findMany({ where: { managedByCode: false } }),
    ]),
    (async () => {
      try {
        if (!db.prompt_call_logs?.findMany) {
          return { rows: [], note: 'prompt_call_logs 适配器未提供（运行时遥测不可用）' };
        }
        // 时间窗（2026-12-09）：原先只按 createdAt desc 取 50 条、不设窗口，
        // 于是「早就修好但历史行还留着」的漂移会永久占住卡片——改名前后的旧记录
        // 一直顶在那里，新记录反而挤不进来。改为近 7 天，与「运行时降级事件」同窗口。
        const rows = await db.prompt_call_logs.findMany({
          where: { promptDrift: true, createdAt: { gte: new Date(Date.now() - 7 * 86400000) } },
          select: { agentId: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 50,
        });
        return { rows, note: null };
      } catch (error) {
        return {
          rows: [],
          note: `prompt_call_logs 查询失败：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    })(),
  ]);

  // W4：复用 core-hash-parity 分析层（同一漂移口径，单一实现）
  const parityReport = analyzeCoreHashParity({
    files: scan.files,
    activeRows,
    loadCore: (skillId) => loadCoreFile(skillId),
    diagnostics: scan.diagnostics,
  });

  // W1-W5：复用 skills-readiness 纯分析层（同一报告，不重复扫描/查询）
  const readiness = analyzeSkillReadiness({ book, activeRows, registrations, parityReport });

  // fields-sync：复用 analyzeCoreFieldsSync 纯函数
  const fieldsSyncReports = analyzeCoreFieldsSync(orchestrationStages, book.skills);

  // 契约 parity：复用 analyzePromptRuntimeContractMetadataParity 纯函数
  const contractParity = analyzePromptRuntimeContractMetadataParity({
    files: scan.files,
    activeRows: parityActiveRows,
    diagnostics: scan.diagnostics,
  });

  // 快照 / yaml 交叉 / P1 参数两写
  const [snapshotCheck, yamlCheck, paramsCheck] = await Promise.all([
    checkAgentSnapshotsDrift(),
    Promise.resolve(runYamlVocabularyCheck()),
    Promise.resolve(buildParamsConsistencyCheck()),
  ]);

  return {
    scan,
    book,
    orchestrationStages,
    activeRows,
    registrations,
    driftReport,
    parityActiveRows,
    overrideRows,
    runtimeDriftRows,
    parityReport,
    readiness,
    fieldsSyncReports,
    contractParity,
    snapshotCheck,
    yamlCheck,
    paramsCheck,
  };
}

/**
 * 运行时遥测采样按 Skill 归并：`<agentId> ×N @ <最近ISO>`。
 * 原实现平铺最多 20 条 ISO 行，计数（50）与明细条数对不上且不可读；归并后行数=去重 Skill 数、计数一致。
 */
function groupRuntimeDriftRows(rows: { agentId: string; createdAt?: string | Date | null }[]): string[] {
  const groups = new Map<string, { count: number; latest: number; latestIso: string }>()
  for (const row of rows) {
    const agent = String(row.agentId || 'unknown')
    const ts = row.createdAt ? new Date(row.createdAt).getTime() : 0
    const g = groups.get(agent) || { count: 0, latest: 0, latestIso: '' }
    g.count += 1
    if (Number.isFinite(ts) && ts > g.latest) {
      g.latest = ts
      g.latestIso = row.createdAt ? new Date(row.createdAt).toISOString() : ''
    }
    groups.set(agent, g)
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].latest - a[1].latest)
    .map(([agent, g]) => `${agent} ×${g.count}${g.latestIso ? ` @ ${g.latestIso}` : ''}`)
}

/** 纯组装：由单次扫描中间产物装配 14 项健康清单（健康中心与巡检聚合共用同一实现） */
export function assembleHealthCenterItems(data: HealthCenterScanData): HealthCenterItem[] {
  const {
    driftReport,
    readiness,
    parityReport,
    fieldsSyncReports,
    contractParity,
    snapshotCheck,
    yamlCheck,
    paramsCheck,
    overrideRows,
    runtimeDriftRows,
  } = data;

  const truncateDetailWithNote = (lines: string[], limit: number): string[] => (
    lines.length <= limit
      ? lines
      : [...lines.slice(0, limit), `…… 其余 ${lines.length - limit} 条已省略（共 ${lines.length} 条）`]
  );

  // ---- 字段路由漂移拆两维度（P4 名实不符：contract 维度真实基准为 manifest） ----
  const contractDrift = driftReport.items.filter((item) => item.kind === 'contract');
  const fieldRoutingDrift = driftReport.items.filter((item) => item.kind !== 'contract');
  const formatDrift = (items: typeof driftReport.items): string[] =>
    truncateDetailWithNote(
      items.map((d) => `${d.kind} ${d.key} .${d.field}：声明=${JSON.stringify(d.seedValue)} ≠ DB=${JSON.stringify(d.dbValue)}`),
      20
    );

  // ---- 逐项组装 ----
  const w1 = readiness.checks.W1;
  const w2 = readiness.checks.W2;
  const w3 = readiness.checks.W3;
  const w4 = readiness.checks.W4;
  const parityResultByAgent = new Map(parityReport.results.map((r) => [r.agentId, r]));
  const w4Detail = w4.drifted.map((agentId) => {
    const result = parityResultByAgent.get(agentId);
    return `${agentId} status=${result?.status || 'drifted'}${result?.detail ? `：${result.detail}` : ''}`;
  });

  const fieldsSyncMissing = fieldsSyncReports.flatMap((r) => r.missing);
  const fieldsSyncOrphans = fieldsSyncReports.flatMap((r) => r.orphan);
  const fieldsSyncTypeMismatch = fieldsSyncReports.flatMap((r) => r.typeMismatch);

  const overrideRowsAll = [...overrideRows[0], ...overrideRows[1], ...overrideRows[2]];
  const overrideDetail = truncateDetailWithNote(
    overrideRowsAll.map((row) => {
      const key = row.agentId ?? `${String(row.stage ?? '')}/${String(row.fieldId ?? '')}`;
      const table =
        row.agentId !== undefined && row.displayName !== undefined
          ? 'agent_contracts'
          : row.stage !== undefined && row.fieldId !== undefined
            ? 'field_definitions'
            : 'agent_field_routings';
      return `${table} ${String(key)}`;
    }),
    30
  );

  // 编排步骤解析（编排定义 steps → Agent manifest，单一实现见 orchestration-steps.service.ts）
  const unresolvedSteps = collectUnresolvedOrchestrationSteps();

  const items: HealthCenterItem[] = [
    // ============ baseline-drift（基准漂移，单向，可一键修复或人工） ============
    buildItem('w4-corehash', {
      label: 'W4 漂移（core.yaml ↔ DB 哈希）',
      base: 'file:core.yaml',
      semantics: 'baseline-drift',
      severity: w4.drifted.length > 0 ? 'error' : 'ok',
      status: w4.drifted.length > 0 ? 'drifted' : 'clean',
      count: w4.drifted.length,
      detail: w4Detail,
      cause: '核心文件（core.yaml）已改动，但数据库 ACTIVE 没跟着同步——线上仍在跑旧版 prompt',
      okNote: '核心文件与数据库 ACTIVE 的哈希一致（2026-12-01 起无产物层）',
      action: 'fixable',
      fixHint: '点此一键修复：从 core.yaml 重新同步数据库 ACTIVE（不生成任何产物文件）',
      source: 'check-core-hash-parity.ts + seed-core-agent-prompts.ts',
    }),
    buildItem('field-routing-contract', {
      label: '契约漂移（编排契约 vs DB）',
      base: 'file:manifest',
      semantics: 'baseline-drift',
      severity: contractDrift.length > 0 ? 'error' : 'ok',
      status: contractDrift.length > 0 ? 'drifted' : 'clean',
      count: contractDrift.length,
      detail: formatDrift(contractDrift),
      cause: '编排契约声明与数据库登记的契约不一致：声明改了但库里没同步（以 manifest 契约文件为唯一基准）',
      okNote: '编排契约声明与数据库登记一致',
      action: 'fixable',
      fixHint: '点此一键修复：按编排契约基准全量对账数据库（admin 手工改过的行自动跳过保护）',
      source: 'field-routing-bootstrap.service.ts（detectFieldRoutingDrift kind=contract）',
    }),
    buildItem('field-routing', {
      label: '字段路由（字段/路由维度）',
      base: 'file:orchestration',
      semantics: 'baseline-drift',
      severity: fieldRoutingDrift.length > 0 ? 'error' : 'ok',
      status: fieldRoutingDrift.length > 0 ? 'drifted' : 'clean',
      count: fieldRoutingDrift.length,
      detail: formatDrift(fieldRoutingDrift),
      cause: '编排文件（数据面声明）与数据库中的字段/路由登记不一致：声明改了但库里没同步',
      okNote: '编排文件的字段与路由声明，与数据库登记一致',
      action: 'fixable',
      fixHint: '点此一键修复：以编排文件为准全量对账数据库（admin 手工改过的行自动跳过保护）',
      source: 'field-routing-bootstrap.service.ts（detectFieldRoutingDrift kind=field/routing）',
    }),
    buildItem('contract-parity', {
      label: '契约一致性（manifest ↔ DB 契约元数据）',
      base: 'file:manifest',
      semantics: 'baseline-drift',
      severity: contractParity.hasErrors ? 'error' : 'ok',
      status: contractParity.hasErrors ? 'drifted' : 'clean',
      count: contractParity.summary.errorCount,
      detail: truncateDetailWithNote(
        contractParity.results
          .filter((r) => r.status !== 'in-sync')
          .map((r) => `${r.agentId} status=${r.status}${r.detail ? `：${r.detail}` : ''}`),
        20
      )
        // D2（2026-10-22 拍板 A）：差异行可能来自 admin 手工编辑（覆盖行），契约同步会跳过它们；
        // 不加说明时这类红点会永久存在，且页面看不出「为什么修了还在」。
        .concat(contractParity.hasErrors
          ? ['若差异行是 admin 手工编辑的覆盖行，契约同步会跳过它，需人工确认后再处理。']
          : []),
      cause: '契约文件（manifest）与数据库登记的契约元数据不一致：缺失或非法即判定失败，不回退默认值',
      okNote: '契约文件与数据库登记的契约元数据逐条一致',
      action: 'manual',
      fixHint: '需开发处理：定位差异后执行契约同步（DB 从 manifest 收敛），或经 w4 一键修复的数据库同步后复查',
      source: 'check-prompt-runtime-contract-metadata-parity.ts',
    }),
    buildItem('orchestration-steps', {
      label: '步骤解析（编排步骤 ↔ Agent 名册）',
      base: 'file:orchestration',
      semantics: 'consistency',
      severity: unresolvedSteps.length > 0 ? 'error' : 'ok',
      status: unresolvedSteps.length > 0 ? 'unresolved' : 'clean',
      count: unresolvedSteps.length,
      detail: truncateDetailWithNote(
        unresolvedSteps.map((s) => `${s.orchestratorName} 第 ${s.step} 步 agentId=${s.agentId}${s.role ? `（${s.role}）` : ''}`),
        20
      ),
      cause: '编排定义里的步骤引用的 agent 或技能，在 Agent 名册与辅助技能表里都查不到：该步骤运行时不可路由——通常是引用了未注册的 agent，或 agent 改名后编排没同步（服务类步骤与 v4 辅助技能按约定不计入本项）',
      okNote: '编排里每个步骤引用的 agent 与技能，在名册里都查得到（运行时都可路由）',
      action: 'manual',
      fixHint: '需开发处理：把该 agent/技能注册进名册，或把编排步骤改指到已注册的参与方；编排图页「字段旅程」可定位到具体阶段',
      source: 'orchestration-steps.service.ts（与 runtime-definitions orchestrators 端点同口径，排除服务步骤与辅助技能）',
    }),
    buildItem('snapshots', {
      label: '编排快照文档（agent-snapshots.md）',
      base: 'file:orchestration',
      semantics: 'baseline-drift',
      severity: snapshotCheck.drifted ? 'error' : 'ok',
      status: snapshotCheck.drifted ? 'drifted' : 'clean',
      count: snapshotCheck.drifted ? 1 : 0,
      detail: snapshotCheck.drifted ? [snapshotCheck.detail] : [],
      cause: '自动生成的编排快照文档（agent-snapshots.md）与编排文件 + core 字段声明不一致：文档过期了',
      okNote: '编排快照文档与当前编排声明、core 字段声明一致',
      action: 'fixable',
      fixHint: '点此一键修复：重新生成编排快照文档（先备份；生成物需提交代码）',
      source: 'generate-agent-snapshots.ts',
    }),
    buildItem('yaml-crosscheck', {
      label: 'YAML 交叉校验（词表 / 参数 / 失败策略）',
      base: 'file:core.yaml',
      semantics: 'baseline-drift',
      severity: yamlCheck.ok ? 'ok' : 'error',
      status: yamlCheck.ok ? 'clean' : 'drifted',
      count: yamlCheck.errors.length,
      detail: truncateDetailWithNote(yamlCheck.errors, 20),
      cause: 'core / manifest / 编排 YAML 的词表或参数自检不通过：失败策略映射、core 参数必填、valueType / visibilityPreset / acceptableAgentIds 等（C1–C5）',
      okNote: 'core / manifest / 编排 YAML 词表与参数自检通过（C1–C5）',
      action: 'manual',
      fixHint: '需开发处理：按报错项修 core / manifest / 编排 YAML 中对应的词表或参数声明',
      source: 'check-yaml-vocabulary.ts',
    }),
    buildItem('params-consistency', {
      label: '参数一致性（core 与代码声明）',
      base: 'file:core.yaml',
      // 语义=consistency 而非 baseline-drift：本项是「core 与 definition.ts 两处声明」的对等比对
      //（definition 是镜像，core 为唯一写源），不存在「配置改了没生效」的方向性——那类（契约/W4/字段路由）
      // 才进漂移分维度（health-center-summary 的 drift 摘要与前端漂移卡只收那三维，见 2026-09-29 走查：
      // 按旧口径它算 baseline-drift 却不在漂移卡里，造成概要卡「漂移 0」与「1 异常」打架）。
      semantics: 'consistency',
      severity: paramsCheck.mismatches.length > 0 ? 'error' : paramsCheck.missingDeclarations.length > 0 ? 'warn' : 'ok',
      status: paramsCheck.mismatches.length > 0
        ? 'drifted'
        : paramsCheck.missingDeclarations.length > 0
          ? 'missing-declarations'
          : 'clean',
      count: paramsCheck.mismatches.length > 0 ? paramsCheck.mismatches.length : paramsCheck.missingDeclarations.length,
      detail: [
        ...truncateDetailWithNote(
          paramsCheck.mismatches.map((m) =>
            `${m.skillId} ${m.field}：core=${m.core} definition.ts=${m.definition ?? '—'}`,
          ),
          20
        ),
        ...truncateDetailWithNote(
          paramsCheck.missingDeclarations.map((n) => `[提示] ${n}`),
          20
        ),
      ],
      cause: '模型参数（temperature/maxTokens）在核心文件与代码声明（definition.ts）两处不一致：同一条参数有两个值',
      okNote: '模型参数在核心文件与代码声明两处逐条一致',
      action: 'manual',
      fixHint: '需开发处理：统一 core.yaml 与 definition.ts 两处声明后重启/同步生效（definition.ts 是代码，不可一键修；长期建议按 DRIFT_BASELINE_SURVEY §5.1 改为从 core 派生）',
      source: 'core-file-loader.ts + coordinators/definitions-registry.ts',
    }),
    // ============ consistency（一致性偏差，双向对等，人工决策） ============
    buildItem('fields-sync', {
      label: '字段同步（core 声明 ↔ 编排路由）',
      base: 'bidirectional',
      semantics: 'consistency',
      severity: fieldsSyncMissing.length > 0
        ? 'error'
        : fieldsSyncOrphans.length > 0 || fieldsSyncTypeMismatch.length > 0
          ? 'warn'
          : 'ok',
      status: fieldsSyncMissing.length > 0
        ? 'missing'
        : fieldsSyncOrphans.length > 0
          ? 'orphan'
          : fieldsSyncTypeMismatch.length > 0
            ? 'type-mismatch'
            : 'clean',
      count: fieldsSyncMissing.length + fieldsSyncOrphans.length + fieldsSyncTypeMismatch.length,
      detail: truncateDetailWithNote([
        ...fieldsSyncMissing.map((m) => `[错误] 缺项 ${m.fieldId}：${m.detail}`),
        ...fieldsSyncOrphans.map((o) => `[警告] 孤儿 ${o.coreField}：${o.detail}`),
        ...fieldsSyncTypeMismatch.map((t) => `[警告] 类型不一致 ${t.fieldId}：core=${t.coreType} → 期望 ${t.expectedValueType}，编排=${t.routingValueType}`),
      ], 30),
      cause: 'core 声明的字段与编排产出的字段对不上（缺项/孤儿/类型不一致）：两边分别维护，漏改了一方',
      okNote: 'core 声明的字段与编排产出的字段逐条对齐（无缺项、无孤儿、类型一致）',
      action: 'manual',
      fixHint: '需开发决策：补编排路由、登记豁免，或明确接受存量孤儿',
      source: 'check-core-fields-sync.ts',
    }),
    buildItem('w1-active', {
      label: '生效版本检查（W1 · 活跃技能版本比对）',
      base: 'file:skills.yaml',
      semantics: 'consistency',
      severity: w1.items.length > 0 ? 'warn' : 'ok',
      status: w1.items.length > 0 ? 'unregistered' : 'clean',
      count: w1.items.length,
      detail: w1.items.map((i) => `W1 ${i.skillId || ''}：${i.message}`),
      cause: '技能注册表里的活跃技能与数据库 ACTIVE 版本对不上：有技能缺"当前生效版"，或数据库残留已下架技能',
      okNote: '技能注册表里的每个活跃技能，在数据库里都有且只有一个生效版本',
      action: 'manual',
      fixHint: '需开发处理：执行同步（prompts:sync-core 或启动自动 sync）补缺侧，或登记/清理残留侧',
      source: 'skills-readiness.service.ts',
    }),
    buildItem('w2-registration', {
      label: '技能注册对账（W2 · 注册表与数据库比对）',
      base: 'file:skills.yaml',
      semantics: 'consistency',
      severity: w2.items.length > 0 ? 'warn' : 'ok',
      status: w2.items.length > 0 ? 'unregistered' : 'clean',
      count: w2.items.length,
      detail: w2.items.map((i) => `W2 ${i.skillId || ''}：${i.message}`),
      cause: '技能注册表与数据库注册表对不上：有技能没注册，或数据库里有多出来的注册记录',
      action: 'manual',
      okNote: '技能注册表与数据库注册表一一对应',
      fixHint: '需开发处理：补注册片段（skills/index.ts），或清理多余的注册记录',
      source: 'skills-readiness.service.ts',
    }),
    buildItem('w3-wiring', {
      label: '接线对账（W3 · 步骤与声明比对）',
      base: 'bidirectional',
      semantics: 'consistency',
      severity: w3.items.length > 0 ? 'warn' : 'ok',
      status: w3.items.length > 0 ? 'unwired' : 'clean',
      count: w3.items.length,
      detail: w3.items.map((i) => `W3 ${i.skillId || ''}：${i.message}`),
      cause: '运行时定义的执行步骤与技能注册表的 coordinator 声明对不上：接线两边各维护了一份',
      okNote: '运行时定义的执行步骤与技能注册表的声明一致',
      action: 'manual',
      fixHint: '需开发处理：在 coordinator 定义里补 steps、登记豁免，或移除引用',
      source: 'skills-readiness.service.ts',
    }),
    // ============ override-record（覆盖层，info 只读） ============
    buildItem('override-record', {
      /* label 只给名字：它的括号解释与下面 cause 首句同义，检查行上会连着读两遍
         （2026-10-29 冗余副文审计）。覆盖权口径留在 cause 与术语表。 */
      label: '覆盖行',
      base: 'db:managed',
      semantics: 'override-record',
      severity: 'info',
      status: overrideRowsAll.length > 0 ? 'active' : 'none',
      count: overrideRowsAll.length,
      detail: overrideDetail.length > 0
        ? [
            ...overrideDetail,
            '覆盖行跳过对账与同步是有意设计（保留人工微调）；覆盖是隐式的：无负责人/原因元数据，与文件背离不可见',
          ]
        : ['当前无覆盖行（三表均为代码托管）——漂移计数不为零即真实文件/DB 背离，与覆盖无关'],
      cause: 'admin 在后台手工改过的配置行清单：覆盖权高于文件基准，对账时自动跳过',
      okNote: '当前没有被手工改过的配置行（字段/路由/契约三表都是代码托管）',
      action: 'none',
      fixHint: `只读展示：当前 ${overrideRowsAll.length} 条覆盖行；如需撤销覆盖，需开发将行恢复为代码托管后重新对账`,
      source: 'field-routing-bootstrap.service.ts（三表 where managedByCode=false）',
    }),
    // ============ runtime-info（运行时观测，只读；有漂移读数时按 warn 计入「检查异常」） ============
    buildItem('runtime-prompt', {
      /* label 去掉「（遥测：代码侧 prompt vs DB ACTIVE）」：它和 cause 首句逐字同义，
         检查行渲染成「名字 + 解释」两行时会连着读两遍（2026-10-29 冗余副文审计）。 */
      /* label 同样只留名字（2026-10-29 冗余副文审计 + 2026-12-09 复核）：
         「近 7 天」这个窗口写在 cause 里，label 上再挂一遍会与 cause 首句同义复读。 */
      label: '运行时漂移',
      base: 'runtime',
      semantics: 'runtime-info',
      /* 2026-12-21 走查：有漂移却标 info/蓝点、读「运行时观测」，既不计入「检查异常」也不进
         「只看异常」；用户看到的是一条 11 条漂移的「正常观测项」。改为：有漂移 → warn，
         计入异常；无漂移 → ok。读不到仍保持 info + status=unavailable（由 abnormal 的 status 分支兜住）。 */
      severity: runtimeDriftRows.note ? 'info' : runtimeDriftRows.rows.length > 0 ? 'warn' : 'ok',
      status: runtimeDriftRows.note ? 'unavailable' : runtimeDriftRows.rows.length > 0 ? 'observed' : 'none',
      count: runtimeDriftRows.rows.length,
      detail: runtimeDriftRows.note
        ? [runtimeDriftRows.note]
        : groupRuntimeDriftRows(runtimeDriftRows.rows),
      cause: '运行时遥测：每次 LLM 调用时比对"代码侧 prompt 与数据库 ACTIVE 版本"是否一致，记录异常（近 7 天）',
      okNote: '近 7 天的调用里，代码侧 prompt 与数据库生效版本始终一致',
      action: 'none',
      fixHint: '只读观察项：出现漂移时按「需关注」计入检查异常；修复=重新同步数据库（w4 一键修复覆盖）',
      source: 'prompt-composer.ts（detectPromptDrift）+ prompt_call_logs',
    }),
  ];

  return items;
}

export async function buildHealthCenterReport(db: HealthCenterDbAdapter): Promise<HealthCenterReport> {
  const data = await collectHealthCenterScan(db);
  const items = assembleHealthCenterItems(data);

  const summary: HealthCenterSummary = {
    total: items.length,
    baselineDrift: items.filter((item) => item.semantics === 'baseline-drift').length,
    consistency: items.filter((item) => item.semantics === 'consistency').length,
    overrideRecord: items.filter((item) => item.semantics === 'override-record').length,
    fixable: items.filter((item) => item.action === 'fixable' && item.severity !== 'ok').length,
  };

  return { generatedAt: new Date().toISOString(), summary, items };
}

// ============================================================
// 60s 内存缓存（防轮询反复 fs 扫描；?refresh=1 强制重算）
// ============================================================

const CACHE_TTL_MS = 60_000;
let lastComputedAt = 0;
let cachedReport: HealthCenterReport | null = null;

export async function getHealthCenterReport(
  db: HealthCenterDbAdapter,
  options?: { skipCache?: boolean },
): Promise<HealthCenterReport> {
  const now = Date.now();
  if (!options?.skipCache && cachedReport && now - lastComputedAt < CACHE_TTL_MS) {
    return cachedReport;
  }
  const report = await buildHealthCenterReport(db);
  cachedReport = report;
  lastComputedAt = now;
  return report;
}

export function resetHealthCenterCache(): void {
  cachedReport = null;
  lastComputedAt = 0;
}

// ============================================================
// 一键修复（POST /api/admin/health-center/fix）
// ============================================================

export const HEALTH_CENTER_FIXABLE_IDS: readonly string[] = [
  'w4-corehash',
  'field-routing-contract',
  'field-routing',
  'snapshots',
];

export const HEALTH_CENTER_MANUAL_GUIDANCE: Record<string, string> = {
  'contract-parity': '需开发处理：定位契约差异后执行契约同步（DB 从 manifest 收敛），或经 w4 一键修复的数据库同步后复查',
  'orchestration-steps': '需开发处理：核对编排步骤引用的 agent / v4 辅助技能是否在名册内；缺登记则补名册，引用错误则改编排 YAML',
  'yaml-crosscheck': '需开发处理：按报错项修 core / manifest / 编排 YAML 中对应的词表或参数声明',
  'params-consistency': '需开发处理：definition.ts 是代码声明，不可一键修——人工统一 core.yaml 参数 ↔ skills/<skill>/definition.ts 两处后重启生效',
  'fields-sync': 'fields-sync 属一致性偏差（无单方基准）：需开发决策——补编排路由、登记豁免，或明确接受存量孤儿',
  'w1-active': 'W1 属一致性偏差：执行同步（prompts:sync-core）补缺侧，或登记/清理残留侧',
  'w2-registration': 'W2 属一致性偏差：在 skills/index.ts 补注册片段后重启，或清理幽灵行',
  'w3-wiring': 'W3 属一致性偏差（两边各维护一份）：在 coordinator 定义里补 steps，或登记豁免、移除引用',
};

export const HEALTH_CENTER_READONLY_GUIDANCE: Record<string, string> = {
  'override-record': '覆盖行只读展示：覆盖权高于文件基准，跳过对账为有意设计；如需撤销覆盖，需开发将行恢复为代码托管后重新对账',
  'runtime-prompt': '运行时 prompt 漂移为观测项（info）：修复语义 = 重新同步数据库（w4 一键修复覆盖）',
};

export interface HealthCenterFixDeps {
  ensureCoreAgentPromptsSync: () => Promise<CoreAgentPromptEnsureResult>;
  syncAllFieldRoutings: () => Promise<FieldRoutingFullSyncReport[]>;
  renderAgentSnapshots: () => Promise<string>;
  writeAgentSnapshots: (content: string) => Promise<string>;
}

/**
 * 组装健康中心 DB 适配器：系统库表 + 遥测库 prompt_call_logs（运行时 promptDrift 遥测；
 * 未配置 TELEMETRY_DATABASE_URL 时 telemetryPrisma 复用主库）。
 * 由 service 层持有 DB 客户端，routes 层只消费适配器，避免越层直连。
 */
export function createHealthCenterDbAdapter(): HealthCenterDbAdapter {
  return Object.assign(
    Object.create(systemPrisma),
    systemPrisma,
    { prompt_call_logs: telemetryPrisma.prompt_call_logs },
  ) as unknown as HealthCenterDbAdapter;
}

/** 组装一键修复依赖（与路由层解耦，保持原实现与行为不变） */
export function buildHealthCenterFixDeps(): HealthCenterFixDeps {
  return {
    ensureCoreAgentPromptsSync: () => ensureCoreAgentPrompts(systemPrisma, 'sync'),
    syncAllFieldRoutings: async () => {
      const reports: FieldRoutingFullSyncReport[] = [];
      for (const stage of loadOrchestrationFiles()) {
        reports.push(await syncStageFieldRoutingsFromFile(systemPrisma, stage));
      }
      return reports;
    },
    renderAgentSnapshots: () => generateAgentSnapshotsContent(),
    writeAgentSnapshots: async (content) => {
      await fs.promises.writeFile(AGENT_SNAPSHOTS_TARGET, content, 'utf-8');
      return AGENT_SNAPSHOTS_TARGET;
    },
  };
}

export interface HealthCenterFixInput {
  db: HealthCenterDbAdapter;
  id: string;
  deps: HealthCenterFixDeps;
  actorId?: string;
  backupsRoot?: string;
}

export interface HealthCenterFixSuccess {
  ok: true;
  id: string;
  fixed: boolean;
  backupDir: string | null;
  gitCommitHint: string;
  before: HealthCenterItem;
  after: HealthCenterItem;
  auditId?: string;
}

export interface HealthCenterFixRejected {
  ok: false;
  id: string;
  status: 404 | 409;
  error: string;
  fixHint?: string;
}

export type HealthCenterFixResult = HealthCenterFixSuccess | HealthCenterFixRejected;

/** 备份目录：<backupsRoot>/<ts>/；不存在的文件静默跳过 */
async function backupFiles(backupDir: string, files: string[]): Promise<void> {
  if (files.length === 0) return;
  await fs.promises.mkdir(backupDir, { recursive: true });
  for (const file of files) {
    try {
      await fs.promises.copyFile(file, path.join(backupDir, path.basename(file)));
    } catch {
      // 文件不存在或读取失败：跳过（备份尽力而为，不阻断修复）
    }
  }
}

async function writeHealthFixAudit(
  db: HealthCenterDbAdapter,
  input: { targetId: string; before: unknown; after: unknown; actorId?: string },
): Promise<string> {
  const fallbackAuditId = `health-fix-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await db.node_config_changes.create({
    data: {
      id: fallbackAuditId,
      changeType: 'health-fix',
      targetTable: 'health-center',
      targetId: input.targetId,
      before: JSON.stringify(input.before),
      after: JSON.stringify(input.after),
      actorId: input.actorId ?? 'admin',
      actorRole: 'admin',
      reason: 'health-center one-click fix（baseline 收敛）',
    },
  });
  return (created as { id?: string } | null | undefined)?.id || fallbackAuditId;
}

const PROMPTS_DIR = path.resolve(CORE_FILES_DIR, '..');

/** prompts/core/*.yaml 清单（w4 修复备份对象；2026-12-01 起产物层已删除，备份 SSOT） */
async function listCoreFiles(): Promise<string[]> {
  const entries = await fs.promises.readdir(CORE_FILES_DIR).catch(() => []);
  return entries
    .filter((name) => name.endsWith('.yaml'))
    .map((name) => path.join(CORE_FILES_DIR, name));
}

/**
 * 执行一键修复。只允许 semantics='baseline-drift' 且 action='fixable' 的项：
 * w4-corehash / field-routing / field-routing-contract / snapshots。
 * consistency 与 manual 类返回 409 + 人工指引；override-record / runtime-prompt 只读返回 409；未知 id 404。
 * 顺序：先备份 → 执行 → 复检（buildHealthCenterReport）→ 审计写入（node_config_changes, changeType='health-fix'）。
 */
export async function runHealthCenterFix(input: HealthCenterFixInput): Promise<HealthCenterFixResult> {
  const { db, id, deps, actorId } = input;
  const backupsRoot = input.backupsRoot ?? path.join(PROMPTS_DIR, 'backups', 'health-fix');
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(backupsRoot, ts);

  if (!HEALTH_CENTER_FIXABLE_IDS.includes(id)) {
    const manualHint = HEALTH_CENTER_MANUAL_GUIDANCE[id];
    if (manualHint !== undefined) {
      return { ok: false, id, status: 409, error: `${id} 属人工决策类（action=manual），不支持一键修复`, fixHint: manualHint };
    }
    const readonlyHint = HEALTH_CENTER_READONLY_GUIDANCE[id];
    if (readonlyHint !== undefined) {
      return { ok: false, id, status: 409, error: `${id} 为只读观测项（info 级），不支持一键修复`, fixHint: readonlyHint };
    }
    return { ok: false, id, status: 404, error: `未知检查项：${id}` };
  }

  const before = await buildHealthCenterReport(db);
  const beforeItem = before.items.find((item) => item.id === id);
  if (!beforeItem) {
    return { ok: false, id, status: 404, error: `检查项 ${id} 未出现在当前报告中` };
  }

  let backupDirUsed: string | null = null;
  let gitCommitHint = '';
  let afterItem: HealthCenterItem;

  if (id === 'w4-corehash') {
    // 2026-12-01：产物层（skill.*.md）已删除，修复 = 备份 core.yaml + 从 yaml 重新同步 DB，无需再编译产物
    const cores = await listCoreFiles();
    await backupFiles(backupDir, cores);
    backupDirUsed = backupDir;
    const syncResult = await deps.ensureCoreAgentPromptsSync();
    const after = await buildHealthCenterReport(db);
    afterItem = after.items.find((item) => item.id === 'w4-corehash')!;
    gitCommitHint = `core.yaml 未改动，无需 git 提交；DB 已从 core.yaml 重新同步（created=${syncResult.created.length} updated=${syncResult.updated?.length ?? 0}）`;
  } else if (id === 'field-routing' || id === 'field-routing-contract') {
    const syncReports = await deps.syncAllFieldRoutings();
    const after = await buildHealthCenterReport(db);
    afterItem = after.items.find((item) => item.id === id)!;
    gitCommitHint = `DB 全量对账完成（${syncReports.length} 个 stage，managedByCode=false 覆盖行跳过），无 git 跟踪文件改动`;
  } else {
    // snapshots
    await backupFiles(backupDir, [AGENT_SNAPSHOTS_TARGET]);
    backupDirUsed = backupDir;
    const content = await deps.renderAgentSnapshots();
    await deps.writeAgentSnapshots(content);
    const after = await buildHealthCenterReport(db);
    afterItem = after.items.find((item) => item.id === 'snapshots')!;
    gitCommitHint = 'agent-snapshots.md 已重新生成，产物为 git 跟踪文件，需 git 提交';
  }

  const auditId = await writeHealthFixAudit(db, {
    targetId: id,
    before: { severity: beforeItem.severity, status: beforeItem.status, count: beforeItem.count },
    after: { severity: afterItem.severity, status: afterItem.status, count: afterItem.count },
    actorId,
  });

  // 修复后缓存已过期：强制下次重算
  resetHealthCenterCache();

  return {
    ok: true,
    id,
    fixed: afterItem.severity === 'ok' && afterItem.count === 0,
    backupDir: backupDirUsed,
    gitCommitHint,
    before: beforeItem,
    after: afterItem,
    auditId,
  };
}
