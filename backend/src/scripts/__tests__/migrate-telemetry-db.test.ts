import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';
import {
  ensureIfNotExistsDdl,
  migrateTelemetryDatabase,
  parseMigrateTelemetryArgs,
} from '../migrate-telemetry-db';

function openDb(filePath: string): Promise<sqlite3.Database> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(filePath, (error) => {
      if (error) reject(error);
      else resolve(db);
    });
  });
}

function closeDb(db: sqlite3.Database): Promise<void> {
  return new Promise((resolve, reject) => {
    db.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function execSql(db: sqlite3.Database, sql: string): Promise<void> {
  return new Promise((resolve, reject) => {
    db.exec(sql, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function runSql(db: sqlite3.Database, sql: string, params: unknown[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params as never, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function getCount(db: sqlite3.Database, table: string): Promise<number> {
  return new Promise((resolve, reject) => {
    db.get(`SELECT COUNT(*) AS n FROM "${table}"`, (error: Error | null, row: { n: number } | undefined) => {
      if (error) reject(error);
      else resolve(Number(row?.n ?? 0));
    });
  });
}

describe('migrate-telemetry-db', () => {
  let tmpDir: string;
  let sourcePath: string;
  let targetPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-telemetry-migrate-'));
    sourcePath = path.join(tmpDir, 'source.db');
    targetPath = path.join(tmpDir, 'nested', 'telemetry.db');

    const sourceDb = await openDb(sourcePath);
    try {
      await execSql(sourceDb, `
        CREATE TABLE "agent_call_logs" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "agentId" TEXT NOT NULL,
          "calledAt" INTEGER NOT NULL
        );
        CREATE INDEX "agent_call_logs_calledAt_idx" ON "agent_call_logs"("calledAt");

        CREATE TABLE "prompt_call_logs" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "agentId" TEXT NOT NULL,
          "createdAt" INTEGER NOT NULL
        );
        CREATE INDEX "prompt_call_logs_createdAt_idx" ON "prompt_call_logs"("createdAt");

        CREATE TABLE "llm_execution_attempts" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "model" TEXT NOT NULL,
          "startedAt" INTEGER NOT NULL
        );
        CREATE INDEX "llm_execution_attempts_startedAt_idx" ON "llm_execution_attempts"("startedAt");
      `);

      const now = Date.now();
      const oldTs = now - 40 * 24 * 60 * 60 * 1000;
      const recentTs = now - 2 * 24 * 60 * 60 * 1000;

      await runSql(sourceDb, 'INSERT INTO "agent_call_logs" ("id", "agentId", "calledAt") VALUES (?, ?, ?)', ['a-old', 'tutor', oldTs]);
      await runSql(sourceDb, 'INSERT INTO "agent_call_logs" ("id", "agentId", "calledAt") VALUES (?, ?, ?)', ['a-new', 'tutor', recentTs]);
      await runSql(sourceDb, 'INSERT INTO "prompt_call_logs" ("id", "agentId", "createdAt") VALUES (?, ?, ?)', ['p-new', 'skill:quiz', recentTs]);
      await runSql(sourceDb, 'INSERT INTO "llm_execution_attempts" ("id", "model", "startedAt") VALUES (?, ?, ?)', ['l-old', 'gpt-4o', oldTs]);
      await runSql(sourceDb, 'INSERT INTO "llm_execution_attempts" ("id", "model", "startedAt") VALUES (?, ?, ?)', ['l-new', 'gpt-4o', recentTs]);
    } finally {
      await closeDb(sourceDb);
    }
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parseMigrateTelemetryArgs 解析默认与显式参数', () => {
    expect(parseMigrateTelemetryArgs([])).toEqual({
      apply: false,
      initOnly: false,
      sinceDays: undefined,
      batchSize: 1000,
      source: undefined,
      target: undefined,
    });
    expect(
      parseMigrateTelemetryArgs([
        '--apply',
        '--init-only',
        '--since-days=30',
        '--batch-size=250',
        '--source=a.db',
        '--target=b.db',
      ])
    ).toEqual({
      apply: true,
      initOnly: true,
      sinceDays: 30,
      batchSize: 250,
      source: 'a.db',
      target: 'b.db',
    });
  });

  it('ensureIfNotExistsDdl 幂等补全 IF NOT EXISTS', () => {
    expect(ensureIfNotExistsDdl('CREATE TABLE "t" ("id" TEXT)')).toBe('CREATE TABLE IF NOT EXISTS "t" ("id" TEXT)');
    expect(ensureIfNotExistsDdl('CREATE INDEX "idx" ON "t"("id")')).toBe('CREATE INDEX IF NOT EXISTS "idx" ON "t"("id")');
    expect(ensureIfNotExistsDdl('CREATE UNIQUE INDEX "uidx" ON "t"("id")')).toBe('CREATE UNIQUE INDEX IF NOT EXISTS "uidx" ON "t"("id")');
    expect(ensureIfNotExistsDdl('CREATE TABLE IF NOT EXISTS "t" ("id" TEXT)')).toBe('CREATE TABLE IF NOT EXISTS "t" ("id" TEXT)');
  });

  it('dry-run 只统计不创建目标库', async () => {
    const result = await migrateTelemetryDatabase({
      apply: false,
      sourcePath,
      targetPath,
    });

    expect(result.dryRun).toBe(true);
    expect(fs.existsSync(targetPath)).toBe(false);
    expect(result.tables).toEqual([
      { table: 'agent_call_logs', sourceMatched: 2, copied: 0, skipped: 0 },
      { table: 'prompt_call_logs', sourceMatched: 1, copied: 0, skipped: 0 },
      { table: 'llm_execution_attempts', sourceMatched: 2, copied: 0, skipped: 0 },
    ]);
  });

  it('--apply 建表并全量搬迁，重复执行幂等不重复', async () => {
    const first = await migrateTelemetryDatabase({
      apply: true,
      batchSize: 1,
      sourcePath,
      targetPath,
    });

    expect(first.dryRun).toBe(false);
    expect(fs.existsSync(targetPath)).toBe(true);
    expect(first.tables).toEqual([
      { table: 'agent_call_logs', sourceMatched: 2, copied: 2, skipped: 0 },
      { table: 'prompt_call_logs', sourceMatched: 1, copied: 1, skipped: 0 },
      { table: 'llm_execution_attempts', sourceMatched: 2, copied: 2, skipped: 0 },
    ]);

    const second = await migrateTelemetryDatabase({
      apply: true,
      sourcePath,
      targetPath,
    });

    expect(second.tables).toEqual([
      { table: 'agent_call_logs', sourceMatched: 2, copied: 0, skipped: 2 },
      { table: 'prompt_call_logs', sourceMatched: 1, copied: 0, skipped: 1 },
      { table: 'llm_execution_attempts', sourceMatched: 2, copied: 0, skipped: 2 },
    ]);

    const targetDb = await openDb(targetPath);
    try {
      expect(await getCount(targetDb, 'agent_call_logs')).toBe(2);
      expect(await getCount(targetDb, 'prompt_call_logs')).toBe(1);
      expect(await getCount(targetDb, 'llm_execution_attempts')).toBe(2);
    } finally {
      await closeDb(targetDb);
    }
  });

  it('--since-days 仅搬迁时间窗口内的近期行', async () => {
    const result = await migrateTelemetryDatabase({
      apply: true,
      sinceDays: 14,
      sourcePath,
      targetPath,
    });

    expect(result.tables).toEqual([
      { table: 'agent_call_logs', sourceMatched: 1, copied: 1, skipped: 0 },
      { table: 'prompt_call_logs', sourceMatched: 1, copied: 1, skipped: 0 },
      { table: 'llm_execution_attempts', sourceMatched: 1, copied: 1, skipped: 0 },
    ]);

    const targetDb = await openDb(targetPath);
    try {
      expect(await getCount(targetDb, 'agent_call_logs')).toBe(1);
      expect(await getCount(targetDb, 'prompt_call_logs')).toBe(1);
      expect(await getCount(targetDb, 'llm_execution_attempts')).toBe(1);
    } finally {
      await closeDb(targetDb);
    }
  });
});
