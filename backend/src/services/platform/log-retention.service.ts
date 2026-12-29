import prisma from '../../config/database';
import telemetryPrisma, { isTelemetryDatabaseSplit } from '../../config/telemetry-database';
import type { PrismaClient } from '@prisma/client';
import { logger } from '../../utils/logger';
import { runBackgroundTask } from '../jobs/background-task-tracker.service';
import { boundSimulationLog } from './simulation-log-buffer';
import { trimSessionLogRows, type VirtualSessionLogStoreClient } from './virtual-session-log-store';
import type { ApplicationLifecycle } from './application-lifecycle.service';

export const DEFAULT_LOG_RETENTION_DAYS = 90;
export const DEFAULT_LOG_RETENTION_INTERVAL_HOURS = 6;
/** outbox 死信（status='dead'）保留天数：保留人工 requeue 窗口，超期后清理（D4-04） */
export const DEFAULT_DEAD_OUTBOX_RETENTION_DAYS = 90;
export const LOG_RETENTION_CUTOFF_BUFFER_MS = 60 * 60 * 1000;
export const LOG_RETENTION_BATCH_SIZE = 5000;
/** 旧虚拟会话 `logs` 裁剪后的字节预算（比写入期预算更小：这些是过期现场，只留尾部） */
export const DEFAULT_VIRTUAL_SESSION_LOG_MAX_BYTES = 256 * 1024;
/**
 * 虚拟会话 logs 的**冷却窗**（小时）。日志保留窗是 90 天，但会话轨迹"冷得很快"：
 * 实测 >24h 的 26 个会话就占 91 MB（总 92 MB），且状态全是终态。等 90 天等于不回收。
 * 冷却窗内的会话由写入期预算（默认 2 MB）兜住，不会被这里裁。
 */
export const DEFAULT_VIRTUAL_SESSION_LOG_TRIM_AFTER_HOURS = 24;

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;
const MILLIS_PER_HOUR = 60 * 60 * 1000;

export interface LogRetentionTableSpec {
  table: 'agent_call_logs' | 'llm_execution_attempts' | 'prompt_call_logs' | 'login_attempts';
  timeField: 'calledAt' | 'startedAt' | 'createdAt';
}

export const LOG_RETENTION_TABLES: readonly LogRetentionTableSpec[] = [
  { table: 'agent_call_logs', timeField: 'calledAt' },
  { table: 'llm_execution_attempts', timeField: 'startedAt' },
  { table: 'prompt_call_logs', timeField: 'createdAt' },
  // 登录尝试遥测：安全调查窗口 90 天足够，且该表增速高于业务表（数据实证 4.6k 行）。
  // 唯一清理方（2026-12-14 去重）：audit-cleanup 不再重复扫这张表。
  { table: 'login_attempts', timeField: 'createdAt' }
];

const TABLE_RETENTION_ENV_KEYS: Record<LogRetentionTableSpec['table'], string> = {
  agent_call_logs: 'LOG_RETENTION_DAYS_AGENT_CALLS',
  llm_execution_attempts: 'LOG_RETENTION_DAYS_LLM_ATTEMPTS',
  prompt_call_logs: 'LOG_RETENTION_DAYS_PROMPT_CALLS',
  login_attempts: 'LOG_RETENTION_DAYS_LOGIN_ATTEMPTS'
};

/** 按表解析保留天数；未配置或非法时回退全局 `fallbackDays` */
export function resolveTableRetentionDays(
  table: LogRetentionTableSpec['table'],
  fallbackDays: number,
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env[TABLE_RETENTION_ENV_KEYS[table]];
  if (!raw) return fallbackDays;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallbackDays;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallbackDays;
  return parsed;
}

export interface LogRetentionTableResult {
  table: string;
  deletedRows: number;
  durationMs: number;
}

export interface LogRetentionRunResult {
  dryRun: boolean;
  cutoff: Date;
  skipped?: boolean;
  tables: LogRetentionTableResult[];
  /** 旧虚拟会话 `logs` 裁剪结果（只裁列、不删行） */
  virtualSessions?: VirtualSessionTrimResult;
  totalDeletedRows: number;
  durationMs: number;
}

export interface VirtualSessionTrimResult {
  scanned: number;
  trimmed: number;
  durationMs: number;
}

/**
 * 旧虚拟会话 logs 裁剪用的最小委托（仅用到 findMany/update，便于单测注入 mock）。
 * `updatedAt` 不参与裁剪条件之外的排序，故可安全按 id 游标翻页。
 */
interface VirtualSessionLogModel {
  findMany(args: Record<string, unknown>): Promise<Array<{ id: string; logs: string | null }>>;
  update(args: { where: { id: string }; data: { logs: string } }): Promise<unknown>;
}

interface LogRetentionFindManyArgs {
  where: Record<string, { lt: Date }>;
  orderBy: Record<string, 'asc'>;
  take: number;
  select: { id: true };
}

interface LogRetentionDeleteManyArgs {
  where: { id: { in: string[] } };
}

interface LogRetentionModel {
  findMany(args: LogRetentionFindManyArgs): Promise<Array<{ id: string }>>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  deleteMany(args: LogRetentionDeleteManyArgs): Promise<{ count: number }>;
}

type LogRetentionDatabase = Pick<
  PrismaClient,
  'agent_call_logs' | 'llm_execution_attempts' | 'prompt_call_logs' | 'login_attempts' | '$queryRawUnsafe' | '$executeRawUnsafe'
>;

function isSqliteDatabaseUrl(value: string | undefined): boolean {
  return (value || '').trim().startsWith('file:');
}

export function resolveLogRetentionDays(value: string | undefined): number {
  if (!value || value.trim() === '') return DEFAULT_LOG_RETENTION_DAYS;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    logger.warn(`[log-retention] LOG_RETENTION_DAYS 无效（${value}），使用默认 ${DEFAULT_LOG_RETENTION_DAYS} 天`);
    return DEFAULT_LOG_RETENTION_DAYS;
  }
  return parsed;
}

export function resolveLogRetentionIntervalMs(value: string | undefined): number {
  if (!value || value.trim() === '') return DEFAULT_LOG_RETENTION_INTERVAL_HOURS * MILLIS_PER_HOUR;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    logger.warn(
      `[log-retention] LOG_RETENTION_INTERVAL_HOURS 无效（${value}），使用默认 ${DEFAULT_LOG_RETENTION_INTERVAL_HOURS} 小时`
    );
    return DEFAULT_LOG_RETENTION_INTERVAL_HOURS * MILLIS_PER_HOUR;
  }
  return parsed * MILLIS_PER_HOUR;
}

export function isLogRetentionDryRun(value: string | undefined): boolean {
  return value === '1';
}

/** 解析 outbox 死信保留天数（LOG_RETENTION_DAYS_DEAD_OUTBOX，默认 90 天；非法回退默认） */
export function resolveDeadOutboxRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LOG_RETENTION_DAYS_DEAD_OUTBOX;
  if (!raw) return DEFAULT_DEAD_OUTBOX_RETENTION_DAYS;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return DEFAULT_DEAD_OUTBOX_RETENTION_DAYS;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return DEFAULT_DEAD_OUTBOX_RETENTION_DAYS;
  return parsed;
}

export function resolveVirtualSessionLogMaxBytes(env: Record<string, string | undefined> = process.env): number {
  const raw = env.VIRTUAL_SESSION_LOG_RETENTION_MAX_BYTES;
  if (!raw || raw.trim() === '') return DEFAULT_VIRTUAL_SESSION_LOG_MAX_BYTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 16 * 1024) return DEFAULT_VIRTUAL_SESSION_LOG_MAX_BYTES;
  return Math.floor(parsed);
}

export function resolveVirtualSessionLogTrimAfterHours(env: Record<string, string | undefined> = process.env): number {
  const raw = env.VIRTUAL_SESSION_LOG_TRIM_AFTER_HOURS;
  if (!raw || raw.trim() === '') return DEFAULT_VIRTUAL_SESSION_LOG_TRIM_AFTER_HOURS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_VIRTUAL_SESSION_LOG_TRIM_AFTER_HOURS;
  return Math.floor(parsed);
}

export interface LogRetentionServiceOptions {
  database?: LogRetentionDatabase;
  retentionDays?: number;
  intervalMs?: number;
  dryRun?: boolean;
  /** outbox 死信保留天数（缺省 LOG_RETENTION_DAYS_DEAD_OUTBOX，默认 90 天） */
  deadOutboxRetentionDays?: number;
  /** 旧虚拟会话 logs 裁剪预算（字节）；<=0 则关闭该步骤 */
  virtualSessionLogMaxBytes?: number;
  /** 虚拟会话 logs 的冷却窗（小时，默认 24）；<=0 则关闭该步骤 */
  virtualSessionLogTrimAfterHours?: number;
  lifecycle?: Pick<ApplicationLifecycle, 'isDraining'>;
}

export class LogRetentionService {
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private inFlightRun: Promise<LogRetentionRunResult | null> | null = null;
  private readonly database: LogRetentionDatabase;
  private readonly telemetryDatabase: LogRetentionDatabase;
  private readonly retentionDays: number;
  private readonly deadOutboxRetentionDays: number;
  private readonly intervalMs: number;
  private readonly dryRun: boolean;
  private readonly virtualSessionLogMaxBytes: number;
  private readonly virtualSessionLogTrimAfterHours: number;
  private lifecycle: Pick<ApplicationLifecycle, 'isDraining'> | null;

  constructor(options: LogRetentionServiceOptions = {}) {
    this.database = options.database ?? prisma;
    this.telemetryDatabase = options.database ?? telemetryPrisma;
    this.retentionDays = options.retentionDays ?? resolveLogRetentionDays(process.env.LOG_RETENTION_DAYS);
    this.deadOutboxRetentionDays = options.deadOutboxRetentionDays ?? resolveDeadOutboxRetentionDays();
    this.intervalMs = options.intervalMs ?? resolveLogRetentionIntervalMs(process.env.LOG_RETENTION_INTERVAL_HOURS);
    this.dryRun = options.dryRun ?? isLogRetentionDryRun(process.env.LOG_RETENTION_DRY_RUN);
    this.virtualSessionLogMaxBytes = options.virtualSessionLogMaxBytes ?? resolveVirtualSessionLogMaxBytes();
    this.virtualSessionLogTrimAfterHours = options.virtualSessionLogTrimAfterHours ?? resolveVirtualSessionLogTrimAfterHours();
    this.lifecycle = options.lifecycle ?? null;
  }

  getRetentionDays(): number {
    return this.retentionDays;
  }

  getIntervalMs(): number {
    return this.intervalMs;
  }

  isDryRun(): boolean {
    return this.dryRun;
  }

  isRunning(): boolean {
    return this.inFlight;
  }

  /** 启动定时清理并立即执行一轮；幂等，重复调用仅补充 lifecycle 引用 */
  start(lifecycle: Pick<ApplicationLifecycle, 'isDraining'>): void {
    this.lifecycle = lifecycle;
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.scheduleRun();
    }, this.intervalMs);
    this.timer.unref?.();
    logger.info('[log-retention] 定时清理已启动', {
      retentionDays: this.retentionDays,
      intervalHours: this.intervalMs / MILLIS_PER_HOUR,
      dryRun: this.dryRun,
      cutoffBufferMs: LOG_RETENTION_CUTOFF_BUFFER_MS,
      batchSize: LOG_RETENTION_BATCH_SIZE,
      tables: LOG_RETENTION_TABLES.map(item => item.table)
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
      logger.warn('[log-retention] 上一轮清理仍在进行，跳过本轮');
      return;
    }
    runBackgroundTask('logs.retention.run', () => this.run());
  }

  /** 执行一轮清理；已有轮次在途时跳过并返回 null */
  run(): Promise<LogRetentionRunResult | null> {
    if (this.inFlight) {
      logger.warn('[log-retention] 上一轮清理仍在进行，跳过本轮');
      return Promise.resolve(null);
    }
    const run = this.performRun()
      .catch((error) => {
        logger.error('[log-retention] 清理失败', {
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

  private async performRun(): Promise<LogRetentionRunResult> {
    if (this.lifecycle?.isDraining()) {
      logger.info('[log-retention] 服务正在关闭，跳过本轮清理');
      return {
        dryRun: this.dryRun,
        cutoff: new Date(),
        skipped: true,
        tables: [],
        totalDeletedRows: 0,
        durationMs: 0
      };
    }

    const startedAt = Date.now();
    // cutoff = now - 保留期 - 1h 缓冲（容忍各端时钟偏差，避免误删窗口内新写入的日志）
    const cutoff = new Date(startedAt - this.retentionDays * MILLIS_PER_DAY - LOG_RETENTION_CUTOFF_BUFFER_MS);
    const tables: LogRetentionTableResult[] = [];

    for (const spec of LOG_RETENTION_TABLES) {
      const tableStartedAt = Date.now();
      const tableRetentionDays = resolveTableRetentionDays(spec.table, this.retentionDays);
      const tableCutoff = tableRetentionDays === this.retentionDays
        ? cutoff
        : new Date(startedAt - tableRetentionDays * MILLIS_PER_DAY - LOG_RETENTION_CUTOFF_BUFFER_MS);
      const deletedRows = await this.cleanupTable(spec, tableCutoff);
      const durationMs = Date.now() - tableStartedAt;
      tables.push({ table: spec.table, deletedRows, durationMs });
      logger.info('[log-retention] 清理完成', {
        table: spec.table,
        deletedRows,
        durationMs,
        retentionDays: tableRetentionDays,
        cutoff: tableCutoff.toISOString(),
        dryRun: this.dryRun
      });
    }

    // degradation_events（raw 表，不在 prisma schema）：降级遥测 30 天调查窗足够，
    // 与 90 天遥测表分开口径（2026-10-08 落库时约定）
    {
      const tableStartedAt = Date.now();
      const degradationCutoff = new Date(Date.now() - 30 * MILLIS_PER_DAY);
      const deletedRows = await this.cleanupDegradationEvents(degradationCutoff);
      tables.push({ table: 'degradation_events', deletedRows, durationMs: Date.now() - tableStartedAt });
    }

    // outbox/inbox 双账本「只进不出」还债（2026-10-08 数据三件套）：published 事件
    // 7 天调查窗后删除（先删 inbox 回执再删事件；pending/failed 不动——重投语义不变）
    {
      const tableStartedAt = Date.now();
      const outboxCutoff = new Date(Date.now() - 7 * MILLIS_PER_DAY);
      const deletedRows = await this.cleanupPublishedOutbox(outboxCutoff);
      tables.push({ table: 'domain_event_outbox', deletedRows, durationMs: Date.now() - tableStartedAt });
    }

    // D4-04：死信（status='dead'）此前只增不减。保留 N 天（默认 90 天）供人工 requeue 窗口，
    // 超期后清理；先删对应 inbox 回执再删事件（与 published 清理同顺序），避免留下孤儿回执。
    // pending/processing 永不被本分支删除。
    {
      const tableStartedAt = Date.now();
      const deadCutoff = new Date(Date.now() - this.deadOutboxRetentionDays * MILLIS_PER_DAY);
      const deletedRows = await this.cleanupDeadOutbox(deadCutoff);
      tables.push({ table: 'domain_event_outbox_dead', deletedRows, durationMs: Date.now() - tableStartedAt });
      logger.info('[log-retention] outbox 死信清理完成', {
        deletedRows,
        retentionDays: this.deadOutboxRetentionDays,
        cutoff: deadCutoff.toISOString(),
        dryRun: this.dryRun
      });
    }

    const virtualSessions = await this.trimVirtualSessionLogs();

    // dry-run 只读：不执行 WAL checkpoint（会写库/阻塞读），保持“试跑零副作用”。
    if (!this.dryRun) await this.checkpoint();

    return {
      dryRun: this.dryRun,
      cutoff,
      tables,
      virtualSessions,
      totalDeletedRows: tables.reduce((sum, item) => sum + item.deletedRows, 0),
      durationMs: Date.now() - startedAt
    };
  }

  /**
   * 旧虚拟会话 `logs` 裁剪：只改列、不删行。
   *
   * 为什么需要：虚拟会话的 `logs` 是追加式轨迹，实测有**单行 31.9 MB**（整表 92 MB 几乎全在此）。
   * VACUUM 只回收 freelist 空闲页，**不会**缩小仍存活的大字段——必须先把列裁小。
   */
  private async trimVirtualSessionLogs(): Promise<VirtualSessionTrimResult> {
    const startedAt = Date.now();
    const budget = this.virtualSessionLogMaxBytes;
    const delegate = (this.database as unknown as { virtual_sessions?: VirtualSessionLogModel }).virtual_sessions;
    if (budget <= 0 || this.virtualSessionLogTrimAfterHours <= 0 || !delegate?.findMany || !delegate?.update) {
      return { scanned: 0, trimmed: 0, durationMs: 0 };
    }
    // 冷却窗（默认 24h）而非 90 天日志保留窗：会话轨迹冷得快，等 90 天等于不回收
    const trimCutoff = new Date(startedAt - this.virtualSessionLogTrimAfterHours * MILLIS_PER_HOUR);
    let cursor: string | null = null;
    let scanned = 0;
    let trimmed = 0;
    for (;;) {
      const rows = await delegate.findMany({
        where: { updatedAt: { lt: trimCutoff } },
        orderBy: { id: 'asc' },
        take: LOG_RETENTION_BATCH_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, logs: true }
      });
      if (rows.length === 0) break;
      for (const row of rows) {
        scanned += 1;
        // 日志子表权威的会话：裁最旧行（旧列已冻结置 null，无需处理）
        // 两个方法标成可选：下方就是按「是否都具备」分支的（注入的库可能只有其中一部分）
        const sideDelegate = (this.database as unknown as {
          virtual_session_logs?: {
            findMany?(args: Record<string, unknown>): Promise<Array<{ id: number }>>;
            deleteMany?(args: Record<string, unknown>): Promise<unknown>;
          }
        }).virtual_session_logs;
        if (sideDelegate?.findMany && sideDelegate?.deleteMany) {
          const existing = await sideDelegate.findMany({
            where: { sessionId: row.id },
            take: 1,
            select: { id: true }
          });
          if (existing.length > 0) {
            if (!this.dryRun) {
              const deleted = await trimSessionLogRows(row.id, budget, this.database as unknown as VirtualSessionLogStoreClient);
              if (deleted > 0) trimmed += 1;
            } else {
              trimmed += 1;
            }
            continue;
          }
        }
        const raw = typeof row.logs === 'string' ? row.logs : '';
        if (raw.length <= budget) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          // 解析不了的不动：宁可不裁，也不毁数据
          continue;
        }
        const bounded = JSON.stringify(boundSimulationLog(Array.isArray(parsed) ? parsed : [], budget));
        if (bounded.length >= raw.length) continue;
        if (!this.dryRun) {
          await delegate.update({ where: { id: row.id }, data: { logs: bounded } });
        }
        trimmed += 1;
      }
      cursor = rows[rows.length - 1].id;
      if (rows.length < LOG_RETENTION_BATCH_SIZE) break;
    }
    const durationMs = Date.now() - startedAt;
    logger.info('[log-retention] 虚拟会话 logs 裁剪完成', {
      scanned,
      trimmed,
      budget,
      trimAfterHours: this.virtualSessionLogTrimAfterHours,
      dryRun: this.dryRun,
      durationMs
    });
    return { scanned, trimmed, durationMs };
  }

  /** 分页循环删除：每次取最旧的一批，直到空批；每批独立事务（Prisma 自动） */
  /** domain_event_outbox published 事件清理（raw SQL；先清对应 inbox 回执再删事件） */
  private async cleanupPublishedOutbox(cutoff: Date): Promise<number> {
    try {
      if (this.dryRun) {
        const counted = await this.database.$queryRawUnsafe<Array<{ n: number }>>(
          "SELECT COUNT(*) AS n FROM domain_event_outbox WHERE status = 'published' AND createdAt < ?",
          cutoff.getTime()
        );
        return Number(counted[0]?.n ?? 0);
      }
      const inbox = await this.database.$executeRawUnsafe(
        'DELETE FROM domain_event_inbox WHERE eventId IN (SELECT id FROM domain_event_outbox WHERE status = \'published\' AND createdAt < ?)',
        cutoff.getTime()
      );
      const outbox = await this.database.$executeRawUnsafe(
        "DELETE FROM domain_event_outbox WHERE status = 'published' AND createdAt < ?",
        cutoff.getTime()
      );
      if (inbox > 0) logger.info('[log-retention] inbox 回执随事件清理', { deletedRows: inbox });
      return outbox;
    } catch (error) {
      logger.warn('[log-retention] outbox 清理跳过（表结构不符或不可写）', {
        error: error instanceof Error ? error.message : String(error)
      });
      return 0;
    }
  }

  /**
   * D4-04：outbox 死信清理（raw SQL；先清对应 inbox 回执再删事件）。
   * 只删 `status='dead'` 且最后更新时间早于 cutoff 的行——dead 是终态（worker 不再拾取），
   * updatedAt 即进入死信的时间；人工 requeue 出口 `requeueDeadOutboxEvents` 保持不变，
   * 保留窗内仍可重放，超期行由本清理兜底回收。dry-run 只计数不删除。
   */
  private async cleanupDeadOutbox(cutoff: Date): Promise<number> {
    try {
      if (this.dryRun) {
        const counted = await this.database.$queryRawUnsafe<Array<{ n: number }>>(
          "SELECT COUNT(*) AS n FROM domain_event_outbox WHERE status = 'dead' AND updatedAt < ?",
          cutoff.getTime()
        );
        return Number(counted[0]?.n ?? 0);
      }
      const inbox = await this.database.$executeRawUnsafe(
        "DELETE FROM domain_event_inbox WHERE eventId IN (SELECT id FROM domain_event_outbox WHERE status = 'dead' AND updatedAt < ?)",
        cutoff.getTime()
      );
      const outbox = await this.database.$executeRawUnsafe(
        "DELETE FROM domain_event_outbox WHERE status = 'dead' AND updatedAt < ?",
        cutoff.getTime()
      );
      if (inbox > 0) logger.info('[log-retention] inbox 回执随死信清理', { deletedRows: inbox });
      return outbox;
    } catch (error) {
      logger.warn('[log-retention] outbox 死信清理跳过（表结构不符或不可写）', {
        error: error instanceof Error ? error.message : String(error)
      });
      return 0;
    }
  }

  /** degradation_events 降级遥测清理（raw SQL；表不存在时静默 0——首次落库前的运行周期） */
  private async cleanupDegradationEvents(cutoff: Date): Promise<number> {
    try {
      if (this.dryRun) {
        const counted = await this.database.$queryRawUnsafe<Array<{ n: number }>>(
          'SELECT COUNT(*) AS n FROM degradation_events WHERE createdAt < ?',
          cutoff.getTime()
        );
        return Number(counted[0]?.n ?? 0);
      }
      const result = await this.database.$executeRawUnsafe(
        'DELETE FROM degradation_events WHERE createdAt < ?',
        cutoff.getTime()
      );
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 全新库的预期路径：degradation_events 是 raw 表、首次落库时才自建（degradation-telemetry.ts），
      // 首个降级事件前每次保留清理都会撞 no such table——按设计静默 0，不算告警。
      if (!/no such table/i.test(message)) {
        logger.warn('[log-retention] degradation_events 清理跳过（表未创建或不可写）', { error: message });
      }
      return 0;
    }
  }

  private getDatabaseForTable(table: LogRetentionTableSpec['table']): LogRetentionDatabase {
    return table === 'login_attempts' ? this.database : this.telemetryDatabase;
  }

  private async cleanupTable(spec: LogRetentionTableSpec, cutoff: Date): Promise<number> {
    const model = this.getDatabaseForTable(spec.table)[spec.table] as unknown as LogRetentionModel;
    // dry-run 只统计：直接 count 一次并返回。旧实现把整批加进 deletedRows 后 continue，
    // 下一轮仍查到同一批记录 → 无限循环（命中任意一条过期记录即卡死）。
    if (this.dryRun) {
      return model.count({ where: { [spec.timeField]: { lt: cutoff } } });
    }
    let deletedRows = 0;
    for (;;) {
      const batch = await model.findMany({
        where: { [spec.timeField]: { lt: cutoff } },
        orderBy: { [spec.timeField]: 'asc' },
        take: LOG_RETENTION_BATCH_SIZE,
        select: { id: true }
      });
      if (batch.length === 0) break;
      const result = await model.deleteMany({
        where: { id: { in: batch.map(row => row.id) } }
      });
      deletedRows += result.count;
    }
    return deletedRows;
  }

  /** 收尾触发 SQLite WAL checkpoint，回收 WAL 空间；非 SQLite 或无 WAL 时静默跳过 */
  private async checkpoint(): Promise<void> {
    if (isSqliteDatabaseUrl(process.env.DATABASE_URL)) {
      try {
        await this.database.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch (error) {
        logger.warn('[log-retention] WAL checkpoint 失败（忽略，不影响清理结果）', {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
    if (
      isTelemetryDatabaseSplit() &&
      this.telemetryDatabase !== this.database &&
      isSqliteDatabaseUrl(process.env.TELEMETRY_DATABASE_URL)
    ) {
      try {
        await this.telemetryDatabase.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch (error) {
        logger.warn('[log-retention] 遥测库 WAL checkpoint 失败（忽略，不影响清理结果）', {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }
}

export const logRetentionService = new LogRetentionService();
