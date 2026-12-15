import prisma from '../../config/database';
import systemPrisma from '../../config/system-database';
import telemetryPrisma from '../../config/telemetry-database';
import { logger } from '../../utils/logger';
import { runBackgroundTask } from '../jobs/background-task-tracker.service';
import type { ApplicationLifecycle } from './application-lifecycle.service';

/**
 * 统一 TTL 清理（2026-12-14）。
 *
 * 日志保留（log-retention）按「日志行年龄」清理，审计清理（audit-cleanup）按审计保留期清理；
 * 但库里还有一类**到期即无主**的行，此前没有任何调度清理：
 *   - 一次性凭证：password_reset_tokens、projection_access_grants
 *   - 遥测硬上限：llm_execution_attempts.expiresAt（写入时固定 90 天）
 *   - 幂等账本：teaching_message_operations / session_finalization_operations /
 *     virtual_operation_receipts / virtual_experiment_commands（终态后保留重放窗口即可）
 *   - 进程登记：backend_boot_registry（死进程的心跳行）
 *   - 系统审计：node_config_changes / prompt_eval_runs
 *
 * 本服务按「字段 + 保留期」声明式清理：expiresAt 类字段按「过期后再留一段宽限期」，
 * 其余按「字段时间早于 now - 保留期」。幂等账本只删终态行（processing 可能仍在途）。
 *
 * 环境变量：TTL_CLEANUP_INTERVAL_HOURS（默认 24）、TTL_CLEANUP_DRY_RUN=1。
 * 表级保留期可用 TTL_RETENTION_DAYS_<KEY> 覆盖（KEY 见各 spec 的 envKey）。
 */

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;
const MILLIS_PER_HOUR = 60 * 60 * 1000;

export const DEFAULT_TTL_CLEANUP_INTERVAL_HOURS = 24;
export const TTL_CLEANUP_BATCH_SIZE = 5000;

export type TtlDatabaseName = 'main' | 'system' | 'telemetry';
export type TtlTimeKind = 'date' | 'epochMs';
export type TtlIdField = 'id' | 'instance_id';

export interface TtlCleanupSpec {
  /** 报告键，同时用于 TTL_RETENTION_DAYS_<ENV_KEY> */
  key: string;
  envKey: string;
  database: TtlDatabaseName;
  model: string;
  /** 删除条件字段 */
  timeField: string;
  timeKind: TtlTimeKind;
  idField: TtlIdField;
  /** 字段时间 + retentionDays 之后可删 */
  retentionDays: number;
  /** 额外过滤（如只删终态） */
  where?: Record<string, unknown>;
}

const TERMINAL_IDEMPOTENCY_STATUS = { status: { in: ['completed', 'failed'] } };

export const TTL_CLEANUP_SPECS: readonly TtlCleanupSpec[] = [
  {
    key: 'password_reset_tokens',
    envKey: 'PASSWORD_RESET_TOKENS',
    database: 'main',
    model: 'password_reset_tokens',
    timeField: 'expiresAt',
    timeKind: 'date',
    idField: 'id',
    // 过期即不可用；留 7 天便于安全排查「刚过期就被用」
    retentionDays: 7
  },
  {
    key: 'projection_access_grants',
    envKey: 'PROJECTION_ACCESS_GRANTS',
    database: 'main',
    model: 'projection_access_grants',
    timeField: 'expiresAt',
    timeKind: 'date',
    idField: 'id',
    // 授权审计保留：过期/撤销后再留 30 天
    retentionDays: 30
  },
  {
    key: 'llm_execution_attempts',
    envKey: 'LLM_EXECUTION_ATTEMPTS',
    database: 'telemetry',
    model: 'llm_execution_attempts',
    timeField: 'expiresAt',
    timeKind: 'date',
    idField: 'id',
    // 写入时 expiresAt = startedAt + 90d，是遥测行的硬上限；宽限 7 天兜住时钟偏差
    retentionDays: 7
  },
  {
    key: 'teaching_message_operations',
    envKey: 'TEACHING_MESSAGE_OPERATIONS',
    database: 'main',
    model: 'teaching_message_operations',
    timeField: 'updatedAt',
    timeKind: 'date',
    idField: 'id',
    // 终态后 30 天内同 key 重放可命中；processing 可能仍在途，不删
    retentionDays: 30,
    where: TERMINAL_IDEMPOTENCY_STATUS
  },
  {
    key: 'session_finalization_operations',
    envKey: 'SESSION_FINALIZATION_OPERATIONS',
    database: 'main',
    model: 'session_finalization_operations',
    timeField: 'updatedAt',
    timeKind: 'date',
    idField: 'id',
    retentionDays: 30,
    where: TERMINAL_IDEMPOTENCY_STATUS
  },
  {
    key: 'virtual_operation_receipts',
    envKey: 'VIRTUAL_OPERATION_RECEIPTS',
    database: 'main',
    model: 'virtual_operation_receipts',
    timeField: 'updatedAt',
    timeKind: 'date',
    idField: 'id',
    retentionDays: 30,
    where: TERMINAL_IDEMPOTENCY_STATUS
  },
  {
    key: 'virtual_experiment_commands',
    envKey: 'VIRTUAL_EXPERIMENT_COMMANDS',
    database: 'main',
    model: 'virtual_experiment_commands',
    timeField: 'updatedAt',
    timeKind: 'date',
    idField: 'id',
    retentionDays: 30,
    where: TERMINAL_IDEMPOTENCY_STATUS
  },
  {
    key: 'background_jobs',
    envKey: 'BACKGROUND_JOBS',
    database: 'main',
    model: 'background_jobs',
    timeField: 'finishedAt',
    timeKind: 'date',
    idField: 'id',
    // 终态任务保留 30 天便于排查；pending/running 永不被 TTL 删除。
    retentionDays: 30,
    where: { status: { in: ['completed', 'failed', 'cancelled'] } }
  },
  {
    key: 'backend_boot_registry',
    envKey: 'BACKEND_BOOT_REGISTRY',
    database: 'main',
    model: 'backend_boot_registry',
    timeField: 'hb_at',
    timeKind: 'epochMs',
    idField: 'instance_id',
    // 心跳早于 24h 的进程登记必然已死（快档活性窗按分钟计）
    retentionDays: 1
  },
  {
    key: 'node_config_changes',
    envKey: 'NODE_CONFIG_CHANGES',
    database: 'system',
    model: 'node_config_changes',
    timeField: 'createdAt',
    timeKind: 'date',
    idField: 'id',
    // 配置变更审计保留 180 天（比业务日志长，便于追溯「谁改了什么」）
    retentionDays: 180
  },
  {
    key: 'prompt_eval_runs',
    envKey: 'PROMPT_EVAL_RUNS',
    database: 'system',
    model: 'prompt_eval_runs',
    timeField: 'createdAt',
    timeKind: 'date',
    idField: 'id',
    // 评估运行含大段 resultsJson，90 天调查窗足够
    retentionDays: 90
  }
];

export interface TtlCleanupTableResult {
  key: string;
  deletedRows: number;
  durationMs: number;
  skipped?: boolean;
}

export interface TtlCleanupRunResult {
  dryRun: boolean;
  skipped?: boolean;
  cutoff: Date;
  tables: TtlCleanupTableResult[];
  totalDeletedRows: number;
  durationMs: number;
}

interface TtlModelLike {
  findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  count(args: unknown): Promise<number>;
  deleteMany(args: unknown): Promise<{ count: number }>;
}

type TtlDatabaseLike = Record<string, unknown>;

export interface TtlCleanupServiceOptions {
  database?: TtlDatabaseLike;
  systemDatabase?: TtlDatabaseLike;
  telemetryDatabase?: TtlDatabaseLike;
  intervalMs?: number;
  dryRun?: boolean;
  lifecycle?: Pick<ApplicationLifecycle, 'isDraining'>;
}

export function resolveTtlCleanupIntervalMs(value: string | undefined): number {
  if (!value || value.trim() === '') return DEFAULT_TTL_CLEANUP_INTERVAL_HOURS * MILLIS_PER_HOUR;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    logger.warn(
      `[ttl-cleanup] TTL_CLEANUP_INTERVAL_HOURS 无效（${value}），使用默认 ${DEFAULT_TTL_CLEANUP_INTERVAL_HOURS} 小时`
    );
    return DEFAULT_TTL_CLEANUP_INTERVAL_HOURS * MILLIS_PER_HOUR;
  }
  return parsed * MILLIS_PER_HOUR;
}

export function resolveTtlRetentionDays(
  spec: TtlCleanupSpec,
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env[`TTL_RETENTION_DAYS_${spec.envKey}`];
  if (!raw) return spec.retentionDays;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return spec.retentionDays;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return spec.retentionDays;
  return parsed;
}

function cutoffValue(spec: TtlCleanupSpec, retentionDays: number, nowMs: number): Date | number {
  const cutoffMs = nowMs - retentionDays * MILLIS_PER_DAY;
  return spec.timeKind === 'epochMs' ? cutoffMs : new Date(cutoffMs);
}

export class TtlCleanupService {
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private inFlightRun: Promise<TtlCleanupRunResult | null> | null = null;
  private lifecycle: Pick<ApplicationLifecycle, 'isDraining'> | null;
  private readonly databases: Record<TtlDatabaseName, TtlDatabaseLike>;
  private readonly intervalMs: number;
  private readonly dryRun: boolean;

  constructor(options: TtlCleanupServiceOptions = {}) {
    const main = options.database ?? (prisma as unknown as TtlDatabaseLike);
    const telemetry = options.telemetryDatabase ?? (telemetryPrisma as unknown as TtlDatabaseLike);
    this.databases = {
      main,
      telemetry,
      system: options.systemDatabase ?? (systemPrisma as unknown as TtlDatabaseLike)
    };
    this.intervalMs = options.intervalMs ?? resolveTtlCleanupIntervalMs(process.env.TTL_CLEANUP_INTERVAL_HOURS);
    this.dryRun = options.dryRun ?? process.env.TTL_CLEANUP_DRY_RUN === '1';
    this.lifecycle = options.lifecycle ?? null;
  }

  getIntervalMs(): number {
    return this.intervalMs;
  }

  isDryRun(): boolean {
    return this.dryRun;
  }

  /** 启动定时清理并立即执行一轮；幂等，重复调用仅补充 lifecycle 引用 */
  start(lifecycle: Pick<ApplicationLifecycle, 'isDraining'>): void {
    this.lifecycle = lifecycle;
    if (this.timer) return;
    this.timer = setInterval(() => this.scheduleRun(), this.intervalMs);
    this.timer.unref?.();
    logger.info('[ttl-cleanup] 到期数据定时清理已启动', {
      intervalHours: this.intervalMs / MILLIS_PER_HOUR,
      dryRun: this.dryRun,
      tables: TTL_CLEANUP_SPECS.map(spec => spec.key)
    });
    this.scheduleRun();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inFlightRun;
  }

  private scheduleRun(): void {
    if (this.inFlight) {
      logger.warn('[ttl-cleanup] 上一轮清理仍在进行，跳过本轮');
      return;
    }
    runBackgroundTask('ttl.cleanup.run', () => this.run());
  }

  /** 执行一轮清理；已有轮次在途时跳过并返回 null */
  run(now: Date = new Date()): Promise<TtlCleanupRunResult | null> {
    if (this.inFlight) {
      logger.warn('[ttl-cleanup] 上一轮清理仍在进行，跳过本轮');
      return Promise.resolve(null);
    }
    const run = this.performRun(now)
      .catch((error) => {
        logger.error('[ttl-cleanup] 清理失败', {
          error: error instanceof Error ? error.message : String(error)
        });
        return null;
      })
      .finally(() => {
        this.inFlight = false;
        this.inFlightRun = null;
      });
    this.inFlight = true;
    this.inFlightRun = run;
    return run;
  }

  private async performRun(now: Date): Promise<TtlCleanupRunResult> {
    if (this.lifecycle?.isDraining()) {
      logger.info('[ttl-cleanup] 服务正在关闭，跳过本轮清理');
      return {
        dryRun: this.dryRun,
        skipped: true,
        cutoff: now,
        tables: [],
        totalDeletedRows: 0,
        durationMs: 0
      };
    }

    const startedAt = Date.now();
    const tables: TtlCleanupTableResult[] = [];
    for (const spec of TTL_CLEANUP_SPECS) {
      const tableStartedAt = Date.now();
      const retentionDays = resolveTtlRetentionDays(spec);
      const deletedRows = await this.cleanupSpec(spec, retentionDays, now.getTime());
      tables.push({ key: spec.key, deletedRows, durationMs: Date.now() - tableStartedAt });
      logger.info('[ttl-cleanup] 清理完成', {
        table: spec.key,
        database: spec.database,
        deletedRows,
        retentionDays,
        dryRun: this.dryRun
      });
    }

    return {
      dryRun: this.dryRun,
      cutoff: now,
      tables,
      totalDeletedRows: tables.reduce((sum, item) => sum + item.deletedRows, 0),
      durationMs: Date.now() - startedAt
    };
  }

  private async cleanupSpec(spec: TtlCleanupSpec, retentionDays: number, nowMs: number): Promise<number> {
    const database = this.databases[spec.database];
    const model = database[spec.model] as TtlModelLike | undefined;
    if (!model || typeof model.findMany !== 'function' || typeof model.deleteMany !== 'function') {
      logger.warn('[ttl-cleanup] 模型不可用，跳过', { table: spec.key, database: spec.database });
      return 0;
    }

    const cutoff = cutoffValue(spec, retentionDays, nowMs);
    const where = {
      ...(spec.where || {}),
      [spec.timeField]: { lt: cutoff }
    };

    if (this.dryRun) {
      return model.count({ where });
    }

    let deletedRows = 0;
    for (;;) {
      const batch = await model.findMany({
        where,
        orderBy: { [spec.timeField]: 'asc' },
        take: TTL_CLEANUP_BATCH_SIZE,
        select: { [spec.idField]: true }
      });
      if (batch.length === 0) break;
      const ids = batch.map(row => row[spec.idField]);
      const result = await model.deleteMany({ where: { [spec.idField]: { in: ids } } });
      deletedRows += result.count;
      if (batch.length < TTL_CLEANUP_BATCH_SIZE) break;
    }
    return deletedRows;
  }
}

export const ttlCleanupService = new TtlCleanupService();
