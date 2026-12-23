import { createHash } from 'crypto';
import { readFile, readdir } from 'fs/promises';
import { join } from 'path';
import sqlite3 from 'sqlite3';

export type DatabaseRole = 'main' | 'system' | 'telemetry';

export interface MigrationRecord {
  name: string;
  checksum: string;
}

const DATABASE_RULES: Record<DatabaseRole, {
  requiredTables: string[];
  forbiddenTables: string[];
  migrationDirectory: string[];
}> = {
  main: {
    requiredTables: ['users', 'learning_paths', 'path_generation_runs', 'domain_event_outbox', 'learner_projections'],
    forbiddenTables: ['agent_prompts', 'agent_contracts', 'prompt_eval_cases'],
    migrationDirectory: ['prisma', 'migrations']
  },
  system: {
    requiredTables: ['agent_prompts', 'agent_contracts', 'agent_field_routings', 'prompt_eval_cases'],
    forbiddenTables: ['users', 'learning_paths', 'domain_event_outbox'],
    migrationDirectory: ['prisma', 'system', 'migrations']
  },
  telemetry: {
    requiredTables: ['agent_call_logs', 'prompt_call_logs', 'llm_execution_attempts'],
    forbiddenTables: ['users', 'learning_paths', 'domain_event_outbox', 'agent_prompts', 'agent_contracts', 'prompt_eval_cases'],
    migrationDirectory: ['prisma', 'telemetry', 'migrations']
  }
};

export function openDatabase(filePath: string, mode = sqlite3.OPEN_READONLY): Promise<sqlite3.Database> {
  return new Promise((resolve, reject) => {
    const database = new sqlite3.Database(filePath, mode, error => {
      if (error) reject(error);
      else resolve(database);
    });
  });
}

export function closeDatabase(database: sqlite3.Database): Promise<void> {
  return new Promise((resolve, reject) => {
    database.close(error => error ? reject(error) : resolve());
  });
}

export function queryAll<T = unknown>(database: sqlite3.Database, sql: string, params: unknown[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    database.all<T>(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
  });
}

export function executeSql(database: sqlite3.Database, sql: string): Promise<void> {
  return new Promise((resolve, reject) => {
    database.exec(sql, error => error ? reject(error) : resolve());
  });
}

export async function sha256File(filePath: string): Promise<string> {
  const content = await readFile(filePath);
  return createHash('sha256').update(content).digest('hex');
}

export async function readExpectedMigrations(backendRoot: string, role: DatabaseRole): Promise<MigrationRecord[]> {
  const directory = join(backendRoot, ...DATABASE_RULES[role].migrationDirectory);
  const entries = (await readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  const migrations: MigrationRecord[] = [];
  for (const name of entries) {
    const sql = await readFile(join(directory, name, 'migration.sql'));
    migrations.push({ name, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  if (migrations.length === 0) throw new Error(`${role} migration 目录为空`);
  return migrations;
}

export async function validateSqliteDatabase(
  filePath: string,
  role: DatabaseRole,
  backendRoot: string,
  expectedMigrationsOverride?: MigrationRecord[],
  options: {
    /**
     * 升级前备份（T9-01）：库的已应用迁移只要求是当前代码迁移列表的前缀（库落后于代码），
     * 让「git pull → 备份旧库 → prisma migrate deploy」的标准升级流程可行。
     * 默认 false：verify / 还原仍需与期望迁移逐条全等；库领先于代码（多于期望）始终拒绝。
     */
    allowPendingMigrations?: boolean;
  } = {}
): Promise<{ migrations: MigrationRecord[]; journalMode: string }> {
  const database = await openDatabase(filePath);
  try {
    const integrity = await queryAll<{ integrity_check?: string }>(database, 'PRAGMA integrity_check');
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      throw new Error(`${role} 数据库 integrity_check 失败`);
    }
    const foreignKeys = await queryAll(database, 'PRAGMA foreign_key_check');
    if (foreignKeys.length > 0) throw new Error(`${role} 数据库 foreign_key_check 失败`);

    const tables = new Set((await queryAll<{ name: string }>(
      database,
      "SELECT name FROM sqlite_master WHERE type='table'"
    )).map(row => String(row.name)));
    for (const table of DATABASE_RULES[role].requiredTables) {
      if (!tables.has(table)) throw new Error(`${role} 数据库缺少关键表 ${table}`);
    }
    for (const table of DATABASE_RULES[role].forbiddenTables) {
      if (tables.has(table)) throw new Error(`${role} 数据库包含另一数据库的表 ${table}`);
    }
    if (!tables.has('_prisma_migrations')) throw new Error(`${role} 数据库缺少 migration 历史`);

    const expectedMigrations = expectedMigrationsOverride || await readExpectedMigrations(backendRoot, role);
    const applied = await queryAll<{
      migration_name: string;
      checksum: unknown;
      finished_at: unknown;
      rolled_back_at: unknown;
      applied_steps_count: unknown;
    }>(database, `
      SELECT migration_name, checksum, finished_at, rolled_back_at, applied_steps_count
      FROM _prisma_migrations
    `);
    if (applied.length > expectedMigrations.length) {
      throw new Error(`${role} 数据库 migration 数量超出当前代码（库领先于代码，请先升级代码）`);
    }
    if (applied.length !== expectedMigrations.length && !options.allowPendingMigrations) {
      throw new Error(`${role} 数据库 migration 数量与当前代码不一致`);
    }
    const appliedByName = new Map(applied.map(row => [String(row.migration_name), row]));
    if (appliedByName.size !== applied.length) {
      throw new Error(`${role} 数据库 migration 历史包含重复项`);
    }
    // 已应用迁移必须逐条等于期望迁移列表的前缀：名称 / checksum / 完成状态 / 步骤数全部核对。
    // 允许前缀时（allowPendingMigrations），库里多出来的未知迁移会因长度/名称对不上而失败。
    const expectedForApplied = expectedMigrations.slice(0, applied.length);
    for (const expected of expectedForApplied) {
      const actual = appliedByName.get(expected.name);
      if (!actual || actual.checksum !== expected.checksum
        || !actual.finished_at || actual.rolled_back_at || Number(actual.applied_steps_count) <= 0) {
        throw new Error(`${role} 数据库 migration 历史或 checksum 不一致`);
      }
    }
    const journal = await queryAll<{ journal_mode?: string }>(database, 'PRAGMA journal_mode');
    return {
      // 备份 manifest 记录库中真实已应用的迁移（而非当前代码里尚未应用的）。
      migrations: expectedForApplied,
      journalMode: String(journal[0]?.journal_mode || 'unknown').toLowerCase()
    };
  } finally {
    await closeDatabase(database);
  }
}
