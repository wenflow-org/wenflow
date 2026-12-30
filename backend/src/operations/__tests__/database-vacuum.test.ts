import { mkdtemp, realpath, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import sqlite3 from 'sqlite3';
import { closeDatabase, executeSql, openDatabase } from '../sqlite-database';
import { DatabaseSpaceReport, vacuumDatabase, vacuumDatabases } from '../database-vacuum';

/** 造一个带碎片的库：批量写入后全量删除，页留在 freelist 而不归还 OS */
async function createBloatyDatabase(filePath: string): Promise<void> {
  const database = await openDatabase(filePath, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);
  try {
    await executeSql(database, 'CREATE TABLE bloat (id INTEGER PRIMARY KEY, payload TEXT);');
    const padding = 'x'.repeat(200);
    for (let batch = 0; batch < 20; batch += 1) {
      const values: string[] = [];
      for (let index = 0; index < 200; index += 1) {
        values.push(`(${batch * 200 + index}, '${padding}')`);
      }
      await executeSql(database, `INSERT INTO bloat (id, payload) VALUES ${values.join(',')};`);
    }
    await executeSql(database, 'DELETE FROM bloat;');
  } finally {
    await closeDatabase(database);
  }
}

/**
 * 钩子超时（2026-12-16，T-01）：beforeAll 要串行造 3 个 4000 行再清空的 SQLite 库，
 * 全量并发跑（其它 agent 的后端/Vite/测试同时占用磁盘与 CPU）时实测会超过 jest 默认 10s，
 * 导致 6 条用例级联超时并让 afterAll 的 rm 撞上 EBUSY。这里只给本 suite 的钩子充足预算
 * （60s），不改全项目默认 timeout；清理改为退避重试，减少 Windows 句柄未释放的残留。
 */
const VACUUM_HOOK_TIMEOUT_MS = 60_000;

async function removeTempRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 9) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

describe('database-vacuum', () => {
  jest.setTimeout(VACUUM_HOOK_TIMEOUT_MS);
  let tempRoot: string;
  let mainPath: string;
  let systemPath: string;
  let telemetryPath: string;
  const envBackup: Record<string, string | undefined> = {};

  beforeAll(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'wenflow-vacuum-'));
    mainPath = join(tempRoot, 'dev.db');
    systemPath = join(tempRoot, 'system.db');
    telemetryPath = join(tempRoot, 'telemetry.db');
    await createBloatyDatabase(mainPath);
    await createBloatyDatabase(systemPath);
    await createBloatyDatabase(telemetryPath);
    envBackup.DATABASE_URL = process.env.DATABASE_URL;
    envBackup.SYSTEM_DATABASE_URL = process.env.SYSTEM_DATABASE_URL;
    process.env.DATABASE_URL = `file:${mainPath}`;
    process.env.SYSTEM_DATABASE_URL = `file:${systemPath}`;
  }, VACUUM_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    process.env.DATABASE_URL = envBackup.DATABASE_URL;
    process.env.SYSTEM_DATABASE_URL = envBackup.SYSTEM_DATABASE_URL;
    await removeTempRoot(tempRoot);
  }, VACUUM_HOOK_TIMEOUT_MS);

  it('spaceReport 识别碎片（freelist > 0）', async () => {
    const { databaseSpaceStatus } = await import('../database-vacuum');
    const reports: DatabaseSpaceReport[] = await databaseSpaceStatus({
      backendRoot: join(__dirname, '..', '..'),
      databaseUrl: process.env.DATABASE_URL,
      systemDatabaseUrl: process.env.SYSTEM_DATABASE_URL
    });
    expect(reports).toHaveLength(2);
    for (const report of reports) {
      expect(report.freelistPages).toBeGreaterThan(0);
      expect(report.freelistRatio).toBeGreaterThan(0);
      expect(report.freelistRatio).toBeLessThanOrEqual(1);
    }
  });

  it('vacuumDatabase 回收 freelist 并通过 quick_check', async () => {
    const result = await vacuumDatabase('main', mainPath);
    expect(result.before.freelistPages).toBeGreaterThan(0);
    expect(result.after.freelistPages).toBe(0);
    expect(result.after.bytes).toBeLessThan(result.before.bytes);
    expect(result.reclaimedBytes).toBeGreaterThan(0);
  });

  it('vacuumDatabases 未确认停写窗口时拒绝执行', async () => {
    await expect(vacuumDatabases({
      backendRoot: join(__dirname, '..', '..'),
      databaseUrl: process.env.DATABASE_URL,
      systemDatabaseUrl: process.env.SYSTEM_DATABASE_URL,
      confirmQuiesced: false
    })).rejects.toThrow('--confirm-quiesced');
  });

  it('vacuumDatabases 按 scope 双库执行并归零碎片', async () => {
    const results = await vacuumDatabases({
      backendRoot: join(__dirname, '..', '..'),
      databaseUrl: process.env.DATABASE_URL,
      systemDatabaseUrl: process.env.SYSTEM_DATABASE_URL,
      confirmQuiesced: true,
      scope: 'both'
    });
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result.after.freelistPages).toBe(0);
    }
  });

  it('配置独立遥测库后 scope=telemetry 只 VACUUM 遥测库', async () => {
    const results = await vacuumDatabases({
      backendRoot: join(__dirname, '..', '..'),
      databaseUrl: process.env.DATABASE_URL,
      systemDatabaseUrl: process.env.SYSTEM_DATABASE_URL,
      telemetryDatabaseUrl: `file:${telemetryPath}`,
      confirmQuiesced: true,
      scope: 'telemetry'
    });
    expect(results.map(result => result.role)).toEqual(['telemetry']);
    expect(results[0].before.freelistPages).toBeGreaterThan(0);
    expect(results[0].after.freelistPages).toBe(0);
  });

  it('未配置遥测库时 scope=telemetry 明确报错', async () => {
    await expect(vacuumDatabases({
      backendRoot: join(__dirname, '..', '..'),
      databaseUrl: process.env.DATABASE_URL,
      systemDatabaseUrl: process.env.SYSTEM_DATABASE_URL,
      confirmQuiesced: true,
      scope: 'telemetry'
    })).rejects.toThrow('TELEMETRY_DATABASE_URL');
  });

  it('独立遥测库相对路径按 dataDirectory（Docker 数据卷）解析，与运行时同口径', async () => {
    const results = await vacuumDatabases({
      backendRoot: join(__dirname, '..', '..'),
      databaseUrl: process.env.DATABASE_URL,
      systemDatabaseUrl: process.env.SYSTEM_DATABASE_URL,
      telemetryDatabaseUrl: 'file:./telemetry.db',
      dataDirectory: tempRoot,
      confirmQuiesced: true,
      scope: 'telemetry'
    });
    expect(results.map(result => result.role)).toEqual(['telemetry']);
    expect(results[0].after.file).toBe(await realpath(telemetryPath));
  });

  it('dataDirectory 下的遥测库相对路径不允许用 .. 逃出数据卷', async () => {
    await expect(vacuumDatabases({
      backendRoot: join(__dirname, '..', '..'),
      databaseUrl: process.env.DATABASE_URL,
      systemDatabaseUrl: process.env.SYSTEM_DATABASE_URL,
      telemetryDatabaseUrl: 'file:../telemetry.db',
      dataDirectory: tempRoot,
      confirmQuiesced: true,
      scope: 'telemetry'
    })).rejects.toThrow(/数据目录/);
  });
});
