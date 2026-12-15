import { decryptSecret } from '../../utils/secret-crypto';
import { isPlaceholderApiKey } from '../../utils/api-key-placeholder';
import { FIELD_ROUTING_SEED_MANIFEST, detectFieldRoutingDrift } from '../field-routing/field-routing-bootstrap.service';
import { checkSkillsReadiness } from '../skill-registry/skills-readiness.service';
import { logger } from '../../utils/logger';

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

/** 迁移历史存在且没有未完成/已回滚行；total=0 也判失败（缺少 migration 历史）。 */
const MIGRATION_STATE_SQL = "SELECT COUNT(*) AS total, SUM(CASE WHEN finished_at IS NULL OR rolled_back_at IS NOT NULL THEN 1 ELSE 0 END) AS pending FROM _prisma_migrations";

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
    private readonly telemetryDatabase?: TelemetryDatabase | null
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
      const [activePrompts, contractCount, fieldCount, routingCount, agentCount, skillCount, platformConfig] = await Promise.all([
        this.systemDatabase.agent_prompts.findMany({
          where: {
            agentId: { in: [...CRITICAL_PROMPT_IDS] },
            status: 'ACTIVE'
          },
          select: { agentId: true }
        }),
        this.systemDatabase.agent_contracts.count({
          where: { agentId: { in: FIELD_ROUTING_SEED_MANIFEST.contractAgentIds } }
        }),
      this.systemDatabase.field_definitions.count({
        // 数量判据按 (stage, fieldId) 复合键计（#125）：展平 fieldIds 的 in 计数会被「字段换阶段后的
        // 残留旧行」抬高（实测 156 vs 清单 148 → /readyz 恒 503），也分不清行落在哪个 stage；
        // 复合键只认声明内的行，残留行不计入（旧行由启动对账清理）。
        where: { OR: FIELD_ROUTING_SEED_MANIFEST.fieldKeys.map((key) => ({ stage: key.stage, fieldId: key.fieldId })) }
      }),
        this.systemDatabase.agent_field_routings.count({
          where: { OR: FIELD_ROUTING_SEED_MANIFEST.routings }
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
      checks.fieldRouting = contractCount === FIELD_ROUTING_SEED_MANIFEST.contractAgentIds.length
        && fieldCount === FIELD_ROUTING_SEED_MANIFEST.fieldKeys.length
        && routingCount === FIELD_ROUTING_SEED_MANIFEST.routings.length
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
   * 三库迁移状态：_prisma_migrations 存在、至少一行、且无未完成/已回滚记录。
   * 客户端不提供 $queryRawUnsafe（单测桩/旧注入）时 skipped，不改变既有就绪口径。
   */
  private async checkMigrations(checks: ReadinessResult['checks']) {
    const clients = [
      this.mainDatabase,
      this.systemDatabase,
      ...(this.telemetryDatabase ? [this.telemetryDatabase] : []),
    ] as unknown as MigrationProbeClient[];
    if (clients.some(client => typeof client.$queryRawUnsafe !== 'function')) {
      checks.migrations = 'skipped';
      return;
    }
    try {
      for (const client of clients) {
        const rows = await client.$queryRawUnsafe!(MIGRATION_STATE_SQL) as Array<Record<string, unknown>>;
        const row = rows?.[0] ?? {};
        const total = Number(row.total ?? 0);
        const pending = Number(row.pending ?? 0);
        if (!Number.isFinite(total) || total <= 0 || pending > 0) {
          throw new Error('migration state invalid');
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
