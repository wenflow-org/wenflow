import { decryptSecret } from '../../utils/secret-crypto';
import { isPlaceholderApiKey } from '../../utils/api-key-placeholder';
import { buildFieldRoutingSeedManifest, detectFieldRoutingDrift } from '../field-routing/field-routing-bootstrap.service';
import { checkSkillsReadiness } from '../skill-registry/skills-readiness.service';
import { loadOrchestrationFiles } from '../field-routing/orchestration-file';
import { logger } from '../../utils/logger';
import { access, readdir } from 'fs/promises';
import path from 'path';

export interface ReadinessResult {
  ready: boolean;
  checks: {
    mainDatabase: 'ok' | 'failed';
    systemDatabase: 'ok' | 'failed';
    /** 第三库：独立遥测库（未分库时复用主库）。未注入客户端时 skipped（兼容旧调用方） */
    telemetryDatabase: 'ok' | 'failed' | 'skipped';
    /** 三库 _prisma_migrations 是否都已完成（无未完成/回滚行）。客户端无 raw 能力时 skipped */
    migrations: 'ok' | 'failed' | 'skipped';
    corePrompts: 'ok' | 'failed';
    aiConfiguration: 'ok' | 'warning';
    fieldRouting: 'ok' | 'failed';
    gatewayRegistry: 'ok' | 'failed';
  };
}

interface MainDatabase {
  users: { findFirst(args?: unknown): Promise<unknown> };
  learning_paths: { findFirst(args?: unknown): Promise<unknown> };
  domain_event_outbox: { findFirst(args?: unknown): Promise<unknown> };
}

interface SystemDatabase {
  platform_api_configs: { findFirst(args?: unknown): Promise<unknown> };
  agent_prompts: { findMany(args?: unknown): Promise<Array<{ agentId: string }>> };
  agent_contracts: { count(args?: unknown): Promise<number>; findMany(args?: unknown): Promise<Array<Record<string, unknown>>> };
  field_definitions: { count(args?: unknown): Promise<number>; findMany(args?: unknown): Promise<Array<Record<string, unknown>>> };
  agent_field_routings: { count(args?: unknown): Promise<number>; findMany(args?: unknown): Promise<Array<Record<string, unknown>>> };
  agent_registrations: { count(): Promise<number> };
  skill_registrations: { count(): Promise<number> };
}

/** 遥测三表的最小探活面（独立遥测库或复用主库的 PrismaClient 均满足） */
interface TelemetryDatabase {
  agent_call_logs: { findFirst(args?: unknown): Promise<unknown> };
  prompt_call_logs: { findFirst(args?: unknown): Promise<unknown> };
  llm_execution_attempts: { findFirst(args?: unknown): Promise<unknown> };
}

interface MigrationProbeClient {
  $queryRawUnsafe?: (query: string) => Promise<unknown>;
}

/**
 * 迁移状态明细：历史为空/有未完成或已回滚行判失败（R-01）。
 * 仅看 DB 行不够：磁盘上新增但尚未 `prisma migrate deploy` 的迁移不会出现在 _prisma_migrations 里，
 * 旧口径会把「DB 少一个迁移」误报为 ready；这里同时返回已应用迁移名，供与磁盘迁移目录比对。
 */
const MIGRATION_STATE_SQL = "SELECT migration_name AS name, CASE WHEN finished_at IS NULL OR rolled_back_at IS NOT NULL THEN 1 ELSE 0 END AS pending FROM _prisma_migrations";

export interface MigrationDirs {
  main?: string;
  system?: string;
  telemetry?: string;
}

/**
 * 迁移目录锚点：`__dirname` 在 ts-node 为 backend/src/services/platform、dist 为 backend/dist/services/platform，
 * 上三级都到 backend 包根；Docker 运行时为 /app（Dockerfile 已把 backend/prisma COPY 到 /app/prisma）。
 * 因此同一相对锚点在三种布局均指向 <包根>/prisma/...。
 */
const BACKEND_ROOT = path.resolve(__dirname, '../../..');
export const DEFAULT_MIGRATION_DIRS: Required<MigrationDirs> = {
  main: path.join(BACKEND_ROOT, 'prisma', 'migrations'),
  system: path.join(BACKEND_ROOT, 'prisma', 'system', 'migrations'),
  telemetry: path.join(BACKEND_ROOT, 'prisma', 'telemetry', 'migrations'),
};

/**
 * 读取磁盘上应已应用的迁移目录名（仅含 migration.sql 的子目录）。
 * 目录缺失/不可读/为空时返回 null（调用方降级为只校验 DB 状态，不误报失败）。
 */
export async function readExpectedMigrationNames(dir: string): Promise<string[] | null> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const names: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        await access(path.join(dir, entry.name, 'migration.sql'));
        names.push(entry.name);
      } catch {
        /* 非迁移目录（如 migration_lock.toml 之外的杂项目录）忽略 */
      }
    }
    names.sort();
    return names.length > 0 ? names : null;
  } catch {
    return null;
  }
}

const CRITICAL_PROMPT_IDS = [
  'skill:goal-conversation',
  'skill:path-planning',
  'skill:path-task-design',
  'skill:teaching-turn',
  'skill:teaching-wrapup'
] as const;

export class ReadinessService {
  constructor(
    private readonly mainDatabase: MainDatabase,
    private readonly systemDatabase: SystemDatabase,
    private readonly timeoutMs = 2000,
    private readonly isDraining: () => boolean = () => false,
    private readonly telemetryDatabase?: TelemetryDatabase | null,
    /** 测试/特殊布局可覆盖迁移目录；默认按包根 prisma/ 解析 */
    private readonly migrationDirs: MigrationDirs = {}
  ) {}

  async check(): Promise<ReadinessResult> {
    const checks: ReadinessResult['checks'] = {
      mainDatabase: 'failed',
      systemDatabase: 'failed',
      telemetryDatabase: this.telemetryDatabase ? 'failed' : 'skipped',
      migrations: 'skipped',
      corePrompts: 'failed',
      aiConfiguration: 'warning',
      fieldRouting: 'failed',
      gatewayRegistry: 'failed'
    };

    if (this.isDraining()) return { ready: false, checks };

    await this.withTimeout(Promise.all([
      this.checkMainDatabase(checks),
      this.checkSystemDatabase(checks),
      this.checkTelemetryDatabase(checks),
      this.checkMigrations(checks)
    ])).catch(() => undefined);

    // AI 配置可选：缺失仅置 warning，不计入整体 readiness（其余五项为硬条件）
    return {
      ready: checks.mainDatabase === 'ok'
        && checks.systemDatabase === 'ok'
        && checks.telemetryDatabase !== 'failed'
        && checks.migrations !== 'failed'
        && checks.corePrompts === 'ok'
        && checks.fieldRouting === 'ok'
        && checks.gatewayRegistry === 'ok',
      checks
    };
  }

  private async checkMainDatabase(checks: ReadinessResult['checks']) {
    try {
      await Promise.all([
        this.mainDatabase.users.findFirst({ select: { id: true } }),
        this.mainDatabase.learning_paths.findFirst({ select: { id: true } }),
        this.mainDatabase.domain_event_outbox.findFirst({ select: { id: true } })
      ]);
      checks.mainDatabase = 'ok';
    } catch {
      checks.mainDatabase = 'failed';
    }
  }

  private async checkSystemDatabase(checks: ReadinessResult['checks']) {
    try {
      // 编排文件会热重载：每次就绪检查现读声明，避免拿启动时的旧清单误判字段路由数量。
      const fieldManifest = buildFieldRoutingSeedManifest(loadOrchestrationFiles());
      const [activePrompts, contractCount, fieldCount, routingCount, agentCount, skillCount, platformConfig] = await Promise.all([
        this.systemDatabase.agent_prompts.findMany({
          where: {
            agentId: { in: [...CRITICAL_PROMPT_IDS] },
            status: 'ACTIVE'
          },
          select: { agentId: true }
        }),
        this.systemDatabase.agent_contracts.count({
          where: { agentId: { in: fieldManifest.contractAgentIds } }
        }),
      this.systemDatabase.field_definitions.count({
        // 数量判据按 (stage, fieldId) 复合键计（#125）：展平 fieldIds 的 in 计数会被「字段换阶段后的
        // 残留旧行」抬高（实测 156 vs 清单 148 → /readyz 恒 503），也分不清行落在哪个 stage；
        // 复合键只认声明内的行，残留行不计入（旧行由启动对账清理）。
        where: { OR: fieldManifest.fieldKeys.map((key) => ({ stage: key.stage, fieldId: key.fieldId })) }
      }),
        this.systemDatabase.agent_field_routings.count({
          where: { OR: fieldManifest.routings }
        }),
        this.systemDatabase.agent_registrations.count(),
        this.systemDatabase.skill_registrations.count(),
        this.systemDatabase.platform_api_configs.findFirst({
          where: { id: 'platform' },
          select: { apiUrl: true, apiKey: true, defaultModel: true }
        })
      ]);
      checks.systemDatabase = 'ok';
      const activePromptIds = new Set(activePrompts.map(prompt => prompt.agentId));
      checks.corePrompts = CRITICAL_PROMPT_IDS.every(agentId => activePromptIds.has(agentId)) ? 'ok' : 'failed';
      checks.aiConfiguration = this.hasValidAIConfiguration(platformConfig) ? 'ok' : 'warning';
      checks.fieldRouting = contractCount === fieldManifest.contractAgentIds.length
        && fieldCount === fieldManifest.fieldKeys.length
        && routingCount === fieldManifest.routings.length
        ? 'ok' : 'failed';
      checks.gatewayRegistry = agentCount > 0 && skillCount > 0 ? 'ok' : 'failed';

      // 声明漂移检测：编排文件声明 vs DB 行内容 diff（只读，warn 不阻断）
      // bootstrap 的 upsert(update:{}) 只建不更新，seed 改动后旧行不会自动同步——
      // 此检测让"声明一套、库里另一套"的漂移在启动时可见
      this.detectFieldRoutingDriftWarnings().catch(() => undefined);

      // W1-W5 技能完成度诊断（warn 级，不阻断就绪判定；60s 缓存防 /readyz 轮询反复 fs 扫描）
      this.runSkillReadinessWarnings().catch(() => undefined);
    } catch {
      checks.systemDatabase = 'failed';
    }
  }

  /** 第三库探活：遥测库缺表/未迁移/不可读时不能对外宣称 ready。 */
  private async checkTelemetryDatabase(checks: ReadinessResult['checks']) {
    const database = this.telemetryDatabase;
    if (!database) {
      checks.telemetryDatabase = 'skipped';
      return;
    }
    try {
      await Promise.all([
        database.agent_call_logs.findFirst({ select: { id: true } }),
        database.prompt_call_logs.findFirst({ select: { id: true } }),
        database.llm_execution_attempts.findFirst({ select: { id: true } }),
      ]);
      checks.telemetryDatabase = 'ok';
    } catch {
      checks.telemetryDatabase = 'failed';
    }
  }

  /**
   * 三库迁移状态：_prisma_migrations 存在、至少一行、无未完成/已回滚记录，
   * 且磁盘迁移目录中的每个迁移名都已出现在已应用集合里（R-01：防止「磁盘有、DB 未应用」漏检）。
   * 客户端不提供 $queryRawUnsafe（单测桩/旧注入）时 skipped，不改变既有就绪口径；
   * 迁移目录缺失/不可读时只做 DB 状态校验（不误报）；未分库时遥测客户端即主库客户端，
   * 遥测表由主库迁移基线创建（独立 telemetry baseline 不应用到主库），不额外比对遥测目录。
   */
  private async checkMigrations(checks: ReadinessResult['checks']) {
    const targets: Array<{ label: string; client: MigrationProbeClient; dir: string }> = [
      { label: 'main', client: this.mainDatabase as unknown as MigrationProbeClient, dir: this.migrationDirs.main ?? DEFAULT_MIGRATION_DIRS.main },
      { label: 'system', client: this.systemDatabase as unknown as MigrationProbeClient, dir: this.migrationDirs.system ?? DEFAULT_MIGRATION_DIRS.system },
    ];
    // 遥测库未分库时 telemetryPrisma === prisma（同一客户端引用），此时只跟随主库迁移集合。
    if (this.telemetryDatabase && this.telemetryDatabase !== (this.mainDatabase as unknown)) {
      targets.push({ label: 'telemetry', client: this.telemetryDatabase as unknown as MigrationProbeClient, dir: this.migrationDirs.telemetry ?? DEFAULT_MIGRATION_DIRS.telemetry });
    }
    if (targets.some(target => typeof target.client.$queryRawUnsafe !== 'function')) {
      checks.migrations = 'skipped';
      return;
    }
    try {
      for (const target of targets) {
        const rows = await target.client.$queryRawUnsafe!(MIGRATION_STATE_SQL) as Array<Record<string, unknown>>;
        const list = Array.isArray(rows) ? rows : [];
        if (list.length === 0) throw new Error('migration history empty');
        const applied = new Set<string>();
        for (const row of list) {
          if (Number(row.pending ?? 0) > 0) throw new Error('migration pending');
          const name = row.name ?? row.migration_name;
          if (name !== undefined && name !== null && String(name) !== '') applied.add(String(name));
        }
        const expected = await readExpectedMigrationNames(target.dir);
        if (expected && expected.some(name => !applied.has(name))) {
          logger.warn('[readiness] 磁盘存在未应用迁移', {
            database: target.label,
            missing: expected.filter(name => !applied.has(name)).slice(0, 5),
          });
          throw new Error('migration not applied');
        }
      }
      checks.migrations = 'ok';
    } catch {
      checks.migrations = 'failed';
    }
  }

  private async detectFieldRoutingDriftWarnings(): Promise<void> {
    try {
      const report = await detectFieldRoutingDrift(this.systemDatabase);
      if (report.driftCount > 0) {
        logger.warn(`[readiness] 字段路由声明漂移 ${report.driftCount} 项（编排文件声明与 DB 不一致，admin 编辑行已豁免）`, {
          items: report.items.slice(0, 20).map((item) => ({
            kind: item.kind,
            key: item.key,
            field: item.field,
            seed: item.seedValue,
            db: item.dbValue,
          })),
        });
      }
    } catch (error) {
      logger.debug('[readiness] 字段路由漂移检测失败（不影响就绪判定）', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async runSkillReadinessWarnings(): Promise<void> {
    try {
      const report = await checkSkillsReadiness(this.systemDatabase as unknown as Parameters<typeof checkSkillsReadiness>[0]);
      const items = [
        ...report.checks.W1.items,
        ...report.checks.W2.items,
        ...report.checks.W3.items,
        ...report.checks.W4.items,
      ];
      if (items.length > 0) {
        logger.warn(`[readiness] 技能完成度诊断 ${items.length} 项（W1..W5，不阻断就绪判定）`, {
          items: items.map((item) => ({
            code: item.code,
            skillId: item.skillId,
            message: item.message,
            hint: item.hint,
          })),
        });
      } else {
        logger.info('[readiness] 技能完成度诊断通过（W1..W5 无告警）');
      }
    } catch (error) {
      logger.debug('[readiness] 技能完成度诊断失败（不影响就绪判定）', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private hasValidAIConfiguration(config: unknown): boolean {
    const record = config && typeof config === 'object' ? config as Record<string, unknown> : {};
    const endpoint = String(record.apiUrl || process.env.AI_API_URL || '').trim();
    let apiKey = '';
    try {
      const rawApiKey = typeof record.apiKey === 'string' ? record.apiKey : undefined;
      apiKey = String(
        decryptSecret(rawApiKey, 'system.platform_api_configs.apiKey')
        || process.env.AI_API_KEY
        || ''
      ).trim();
    } catch {
      return false;
    }
    // #142：文档占位 key（sk-your-api-key 等）按「未配置」报 warning——旧判据只看非空，
    // 首部署照抄 .env.example 会把占位值报成 ok，而真实调用全部 401。
    if (isPlaceholderApiKey(apiKey)) return false;
    const model = String(record.defaultModel || process.env.AI_MODEL || '').trim();
    if (!endpoint || !apiKey || !model) return false;

    try {
      const url = new URL(endpoint);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }

  private async withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new Error('readiness timeout')), this.timeoutMs);
        })
      ]);
    } finally {
      clearTimeout(timer!);
    }
  }
}
