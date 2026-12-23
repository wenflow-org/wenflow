/* eslint-disable no-console -- 运维 CLI：面向人读的输出 */
/**
 * 独立遥测数据库初始化与历史数据搬迁脚本（默认 dry-run）。
 *
 * 注意：**前向的表结构不再由本脚本维护**。`prisma/telemetry/schema.prisma` 是遥测三张表的
 * 事实源，`npm run telemetry:migrate:deploy`（已并入 prisma:migrate:deploy:all）负责建表/升级；
 * 本脚本只保留「从主库把历史数据搬进独立遥测库」的一次性能力，建表仍按主库 sqlite_master
 * 复制以兼容无迁移的旧库。
 *
 * 用法：
 *   npx ts-node --transpile-only src/scripts/migrate-telemetry-db.ts                    # dry-run 统计
 *   npx ts-node --transpile-only src/scripts/migrate-telemetry-db.ts --apply            # 建表 + 全量幂等迁移
 *   npx ts-node --transpile-only src/scripts/migrate-telemetry-db.ts --apply --init-only
 *   npx ts-node --transpile-only src/scripts/migrate-telemetry-db.ts --apply --since-days=30 --batch-size=1000
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import sqlite3 from 'sqlite3';

export interface TelemetryTableSpec {
  table: 'agent_call_logs' | 'prompt_call_logs' | 'llm_execution_attempts';
  timeColumn: 'calledAt' | 'createdAt' | 'startedAt';
}

export const TELEMETRY_TABLES: readonly TelemetryTableSpec[] = [
  { table: 'agent_call_logs', timeColumn: 'calledAt' },
  { table: 'prompt_call_logs', timeColumn: 'createdAt' },
  { table: 'llm_execution_attempts', timeColumn: 'startedAt' },
];

export interface MigrateTelemetryArgs {
  apply: boolean;
  initOnly: boolean;
  sinceDays?: number;
  batchSize: number;
  source?: string;
  target?: string;
}

export interface MigrateTelemetryOptions {
  apply: boolean;
  initOnly?: boolean;
  sinceDays?: number;
  batchSize?: number;
  sourcePath: string;
  targetPath: string;
}

export interface TableMigrationResult {
  table: TelemetryTableSpec['table'];
  sourceMatched: number;
  copied: number;
  skipped: number;
}

export interface MigrateTelemetryResult {
  dryRun: boolean;
  initOnly: boolean;
  sourcePath: string;
  targetPath: string;
  tables: TableMigrationResult[];
}

const DEFAULT_BATCH_SIZE = 1000;
const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

function parsePositiveInt(raw: string, flagName: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${flagName} 必须为正整数，收到: ${raw}`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${flagName} 必须为正整数，收到: ${raw}`);
  }
  return value;
}

export function parseMigrateTelemetryArgs(argv: string[]): MigrateTelemetryArgs {
  let apply = false;
  let initOnly = false;
  let sinceDays: number | undefined;
  let batchSize = DEFAULT_BATCH_SIZE;
  let source: string | undefined;
  let target: string | undefined;

  for (const arg of argv) {
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--init-only') {
      initOnly = true;
    } else if (arg.startsWith('--since-days=')) {
      sinceDays = parsePositiveInt(arg.slice('--since-days='.length), '--since-days');
    } else if (arg.startsWith('--batch-size=')) {
      batchSize = parsePositiveInt(arg.slice('--batch-size='.length), '--batch-size');
    } else if (arg.startsWith('--source=')) {
      source = arg.slice('--source='.length).trim() || undefined;
    } else if (arg.startsWith('--target=')) {
      target = arg.slice('--target='.length).trim() || undefined;
    }
  }

  return { apply, initOnly, sinceDays, batchSize, source, target };
}

export function resolveSqliteFilePath(dbUrl: string, prismaDir: string): string {
  const trimmed = dbUrl.trim();
  if (!trimmed) {
    throw new Error('数据库路径/URL 不能为空');
  }
  if (trimmed.startsWith('file:')) {
    const withoutScheme = trimmed.slice('file:'.length).split('?')[0];
    return path.isAbsolute(withoutScheme)
      ? path.resolve(withoutScheme)
      : path.resolve(prismaDir, withoutScheme);
  }
  return path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(process.cwd(), trimmed);
}

export function ensureIfNotExistsDdl(sql: string): string {
  const trimmed = sql.trim();
  if (/^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/i.test(trimmed)) {
    return trimmed;
  }
  if (/^CREATE\s+TABLE\s+/i.test(trimmed)) {
    return trimmed.replace(/^CREATE\s+TABLE\s+/i, 'CREATE TABLE IF NOT EXISTS ');
  }
  if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\b/i.test(trimmed)) {
    return trimmed;
  }
  if (/^CREATE\s+UNIQUE\s+INDEX\s+/i.test(trimmed)) {
    return trimmed.replace(/^CREATE\s+UNIQUE\s+INDEX\s+/i, 'CREATE UNIQUE INDEX IF NOT EXISTS ');
  }
  if (/^CREATE\s+INDEX\s+/i.test(trimmed)) {
    return trimmed.replace(/^CREATE\s+INDEX\s+/i, 'CREATE INDEX IF NOT EXISTS ');
  }
  return trimmed;
}

function openSqlite(filePath: string, mode: number): Promise<sqlite3.Database> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(filePath, mode, (error) => {
      if (error) reject(error);
      else resolve(db);
    });
  });
}

function closeSqlite(db: sqlite3.Database): Promise<void> {
  return new Promise((resolve, reject) => {
    db.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function runSql(db: sqlite3.Database, sql: string, params: unknown[] = []): Promise<{ changes: number }> {
  return new Promise((resolve, reject) => {
    db.run(sql, params as never, function onDone(error: Error | null) {
      if (error) reject(error);
      else resolve({ changes: this.changes ?? 0 });
    });
  });
}

function allSql<T>(db: sqlite3.Database, sql: string, params: unknown[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params as never, (error: Error | null, rows: T[]) => {
      if (error) reject(error);
      else resolve(rows);
    });
  });
}

function getSql<T>(db: sqlite3.Database, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    db.get(sql, params as never, (error: Error | null, row: T | undefined) => {
      if (error) reject(error);
      else resolve(row);
    });
  });
}

interface SqliteMasterRow {
  type: 'table' | 'index';
  name: string;
  tbl_name: string;
  sql: string | null;
}

interface TableInfoRow {
  name: string;
}

interface CountRow {
  n: number;
}

async function countSourceRows(
  sourceDb: sqlite3.Database,
  spec: TelemetryTableSpec,
  sinceMs: number | null
): Promise<number> {
  const whereClause = sinceMs === null ? '' : ` WHERE "${spec.timeColumn}" >= ?`;
  const params = sinceMs === null ? [] : [sinceMs];
  const row = await getSql<CountRow>(
    sourceDb,
    `SELECT COUNT(*) AS n FROM "${spec.table}"${whereClause}`,
    params
  );
  return Number(row?.n ?? 0);
}

async function copyTableRows(
  sourceDb: sqlite3.Database,
  targetDb: sqlite3.Database,
  spec: TelemetryTableSpec,
  sinceMs: number | null,
  batchSize: number
): Promise<TableMigrationResult> {
  const sourceMatched = await countSourceRows(sourceDb, spec, sinceMs);
  if (sourceMatched === 0) {
    return { table: spec.table, sourceMatched: 0, copied: 0, skipped: 0 };
  }

  const columnsInfo = await allSql<TableInfoRow>(sourceDb, `PRAGMA table_info("${spec.table}")`);
  const columns = columnsInfo.map((col) => col.name);
  if (columns.length === 0) {
    return { table: spec.table, sourceMatched, copied: 0, skipped: sourceMatched };
  }

  const quotedCols = columns.map((col) => `"${col}"`).join(', ');
  const placeholders = columns.map(() => '?').join(', ');
  const insertSql = `INSERT OR IGNORE INTO "${spec.table}" (${quotedCols}) VALUES (${placeholders})`;
  const timeFilter = sinceMs === null ? '' : ` AND "${spec.timeColumn}" >= ?`;

  let lastRowId = 0;
  let copied = 0;
  let skipped = 0;

  for (;;) {
    const queryParams: unknown[] = sinceMs === null ? [lastRowId, batchSize] : [lastRowId, sinceMs, batchSize];
    const rows = await allSql<Record<string, unknown>>(
      sourceDb,
      `SELECT rowid AS "__rowid__", ${quotedCols} FROM "${spec.table}" WHERE rowid > ?${timeFilter} ORDER BY rowid ASC LIMIT ?`,
      queryParams
    );
    if (rows.length === 0) break;

    await runSql(targetDb, 'BEGIN IMMEDIATE');
    let batchCopied = 0;
    try {
      for (const row of rows) {
        const values = columns.map((col) => row[col]);
        const res = await runSql(targetDb, insertSql, values);
        batchCopied += res.changes;
      }
      await runSql(targetDb, 'COMMIT');
    } catch (error) {
      await runSql(targetDb, 'ROLLBACK').catch(() => {});
      throw error;
    }

    copied += batchCopied;
    skipped += rows.length - batchCopied;
    lastRowId = Number(rows[rows.length - 1].__rowid__);
    if (rows.length < batchSize) break;
  }

  return { table: spec.table, sourceMatched, copied, skipped };
}

export async function migrateTelemetryDatabase(options: MigrateTelemetryOptions): Promise<MigrateTelemetryResult> {
  const initOnly = Boolean(options.initOnly);
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const sinceMs = typeof options.sinceDays === 'number'
    ? Date.now() - options.sinceDays * MILLIS_PER_DAY
    : null;

  if (!fs.existsSync(options.sourcePath)) {
    throw new Error(`源数据库不存在: ${options.sourcePath}`);
  }

  const sourceDb = await openSqlite(options.sourcePath, sqlite3.OPEN_READONLY);
  let targetDb: sqlite3.Database | null = null;

  try {
    if (!options.apply) {
      const tables: TableMigrationResult[] = [];
      for (const spec of TELEMETRY_TABLES) {
        const sourceMatched = await countSourceRows(sourceDb, spec, sinceMs);
        tables.push({ table: spec.table, sourceMatched, copied: 0, skipped: 0 });
      }
      return {
        dryRun: true,
        initOnly,
        sourcePath: options.sourcePath,
        targetPath: options.targetPath,
        tables,
      };
    }

    fs.mkdirSync(path.dirname(options.targetPath), { recursive: true });
    targetDb = await openSqlite(options.targetPath, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);

    await runSql(targetDb, 'PRAGMA journal_mode=WAL;');
    await runSql(targetDb, 'PRAGMA busy_timeout=30000;');
    await runSql(targetDb, 'PRAGMA synchronous=NORMAL;');
    await runSql(targetDb, 'PRAGMA auto_vacuum=INCREMENTAL;');

    const tableNamesPlaceholders = TELEMETRY_TABLES.map(() => '?').join(', ');
    const ddlRows = await allSql<SqliteMasterRow>(
      sourceDb,
      `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND tbl_name IN (${tableNamesPlaceholders}) AND sql IS NOT NULL`,
      TELEMETRY_TABLES.map((spec) => spec.table)
    );

    const tableDdls = ddlRows.filter((row) => row.type === 'table' && row.sql);
    const indexDdls = ddlRows.filter((row) => row.type === 'index' && row.sql);

    for (const row of tableDdls) {
      if (row.sql) await runSql(targetDb, ensureIfNotExistsDdl(row.sql));
    }
    for (const row of indexDdls) {
      if (row.sql) await runSql(targetDb, ensureIfNotExistsDdl(row.sql));
    }

    const tables: TableMigrationResult[] = [];
    if (initOnly) {
      for (const spec of TELEMETRY_TABLES) {
        const sourceMatched = await countSourceRows(sourceDb, spec, sinceMs);
        tables.push({ table: spec.table, sourceMatched, copied: 0, skipped: 0 });
      }
    } else {
      for (const spec of TELEMETRY_TABLES) {
        tables.push(await copyTableRows(sourceDb, targetDb, spec, sinceMs, batchSize));
      }
    }

    return {
      dryRun: false,
      initOnly,
      sourcePath: options.sourcePath,
      targetPath: options.targetPath,
      tables,
    };
  } finally {
    await closeSqlite(sourceDb).catch(() => {});
    if (targetDb) {
      await closeSqlite(targetDb).catch(() => {});
    }
  }
}

async function main(): Promise<void> {
  const args = parseMigrateTelemetryArgs(process.argv.slice(2));
  const prismaDir = path.resolve(__dirname, '..', '..', 'prisma');
  const sourceUrl = args.source ?? process.env.DATABASE_URL ?? 'file:./dev.db';
  const targetUrl = args.target ?? process.env.TELEMETRY_DATABASE_URL ?? '';

  if (!targetUrl.trim()) {
    throw new Error('请配置 TELEMETRY_DATABASE_URL 或传入 --target=<path>');
  }

  const sourcePath = resolveSqliteFilePath(sourceUrl, prismaDir);
  const targetPath = resolveSqliteFilePath(targetUrl, prismaDir);

  const result = await migrateTelemetryDatabase({
    apply: args.apply,
    initOnly: args.initOnly,
    sinceDays: args.sinceDays,
    batchSize: args.batchSize,
    sourcePath,
    targetPath,
  });

  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[migrate-telemetry-db] 执行失败:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
