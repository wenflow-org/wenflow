import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * jest 库地址隔离的口径（backend/scripts/jest-isolate-db.js，见其头部注释）。
 * 决策分支对应真实调用方：本地裸跑 jest、CI 预设 ci-*.db、门控的 DB 集成测试（默认安全隔离）。
 * apply / claim / ensure 用注入的 env 对象、临时目录和迁移函数，不碰本进程的 process.env、
 * 真实临时目录和真实迁移模板。
 */
interface SchemaSpec {
  file: string;
  schema: string;
  urlEnv: string;
}

interface IsolateDbModule {
  DIR_PREFIX: string;
  SAME_PROCESS_TOLERANCE_MS: number;
  STALE_DIR_TTL_MS: number;
  SCHEMAS: SchemaSpec[];
  decideDatabaseEnv(env: Record<string, string | undefined>): 'isolate' | 'keep';
  decideLogDirEnv(env: Record<string, string | undefined>): 'isolate' | 'keep';
  createIsolatedDatabaseEnv(dir: string): Record<string, string>;
  migrationsStamp(root?: string): string;
  ensureMigratedTemplate(opts?: {
    cacheDir?: string;
    stamp?: string;
    migrate?: (schema: SchemaSpec, dbFile: string) => void;
  }): string;
  claimProcessDir(
    tmpBase: string,
    pid?: number,
    startedAt?: number,
    onFirstClaim?: (dir: string) => void
  ): string;
  sweepStaleDirs(tmpBase: string, opts?: { now?: number; ttlMs?: number }): void;
  applyDatabaseEnv(
    env: Record<string, string | undefined>,
    opts?: { tmpBase?: string; ensureTemplate?: () => string }
  ): boolean;
  applyLogDirEnv(env: Record<string, string | undefined>, opts?: { tmpBase?: string }): boolean;
}

const isolateDb = require('../../../scripts/jest-isolate-db') as IsolateDbModule;
const { STALE_DIR_TTL_MS } = isolateDb;

/** 实践中不会是存活进程的 PID：Linux 的 pid_max 远小于它，Windows 的 PID 是 4 的倍数。 */
const DEAD_PID = 99999999;
/** 任意一个存活的非本进程：父进程在整个测试期间必然存活。 */
const OTHER_LIVE_PID = process.ppid;

/** 把 schema 与 migration.sql 写进一个假的 backend 根目录，用来验证迁移指纹。 */
function writeFakeMigrations(root: string, migrations: string[]): void {
  fs.mkdirSync(path.join(root, 'prisma', 'system'), { recursive: true });
  fs.mkdirSync(path.join(root, 'prisma', 'telemetry'), { recursive: true });
  fs.writeFileSync(path.join(root, 'prisma', 'schema.prisma'), 'datasource db {}');
  fs.writeFileSync(path.join(root, 'prisma', 'system', 'schema.prisma'), 'datasource db {}');
  fs.writeFileSync(path.join(root, 'prisma', 'telemetry', 'schema.prisma'), 'datasource db {}');
  for (const sql of migrations) {
    fs.mkdirSync(path.join(root, 'prisma', 'migrations', `2026010${migrations.indexOf(sql)}_m`), { recursive: true });
    fs.writeFileSync(path.join(root, 'prisma', 'migrations', `2026010${migrations.indexOf(sql)}_m`, 'migration.sql'), sql);
  }
}

describe('jest 库地址隔离（jest-isolate-db）', () => {
  let tmpBase: string;

  beforeEach(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'jest-isolate-db-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  describe('decideDatabaseEnv：什么时候改指临时库', () => {
    it('本地裸跑 jest：两个地址都没设置 → 隔离（否则 .env 的 dev.db 会被 dotenv 带进来）', () => {
      expect(isolateDb.decideDatabaseEnv({})).toBe('isolate');
      expect(isolateDb.decideDatabaseEnv({ NODE_ENV: 'test' })).toBe('isolate');
    });

    it('调用方已显式指定地址（CI 的 ci-*.db，已迁移）→ 原样保留，只设了其中一个也保留', () => {
      expect(
        isolateDb.decideDatabaseEnv({ DATABASE_URL: 'file:./ci-main.db', SYSTEM_DATABASE_URL: 'file:./ci-system.db' })
      ).toBe('keep');
      expect(isolateDb.decideDatabaseEnv({ DATABASE_URL: 'file:./ci-main.db' })).toBe('keep');
      expect(isolateDb.decideDatabaseEnv({ SYSTEM_DATABASE_URL: 'file:./ci-system.db' })).toBe('keep');
    });

    it('门控集成测试默认也隔离：RUN_DB_INTEGRATION_TESTS=1 本身不再放行 .env 主库', () => {
      expect(isolateDb.decideDatabaseEnv({ RUN_DB_INTEGRATION_TESTS: '1' })).toBe('isolate');
      expect(isolateDb.decideDatabaseEnv({ RUN_DB_INTEGRATION_TESTS: 'true' })).toBe('isolate');
      // 显式指向本地默认 dev.db / system.db 仍不放行（防手滑把 .env 值带进来）
      expect(isolateDb.decideDatabaseEnv({
        RUN_DB_INTEGRATION_TESTS: '1',
        DATABASE_URL: 'file:./dev.db',
        SYSTEM_DATABASE_URL: 'file:../system.db'
      })).toBe('isolate');
      // 只给一个地址：另一个仍会落回 .env 主库，不满足默认安全
      expect(isolateDb.decideDatabaseEnv({
        RUN_DB_INTEGRATION_TESTS: '1',
        DATABASE_URL: 'file:./ci-main.db'
      })).toBe('isolate');
      expect(isolateDb.decideDatabaseEnv({
        RUN_DB_INTEGRATION_TESTS: '1',
        DATABASE_URL: 'file:./dev.db',
        SYSTEM_DATABASE_URL: 'file:./ci-system.db'
      })).toBe('isolate');
    });

    it('门控集成测试仅在显式非默认库或 ALLOW_DB_INTEGRATION_ON_MAIN=1 时保留', () => {
      // CI：workflow 级 env 预置 ci-*.db
      expect(isolateDb.decideDatabaseEnv({
        RUN_DB_INTEGRATION_TESTS: '1',
        DATABASE_URL: 'file:./ci-main.db',
        SYSTEM_DATABASE_URL: 'file:./ci-system.db'
      })).toBe('keep');
      // 显式隔离库绝对路径（本轮审计的 isolated-db 用法）
      expect(isolateDb.decideDatabaseEnv({
        RUN_DB_INTEGRATION_TESTS: '1',
        DATABASE_URL: 'file:E:/audit/isolated-db/main.db',
        SYSTEM_DATABASE_URL: 'file:E:/audit/isolated-db/system.db'
      })).toBe('keep');
      // 明确 opt-in 才允许在主库上跑
      expect(isolateDb.decideDatabaseEnv({
        RUN_DB_INTEGRATION_TESTS: '1',
        ALLOW_DB_INTEGRATION_ON_MAIN: '1'
      })).toBe('keep');
      expect(isolateDb.decideDatabaseEnv({
        RUN_DB_INTEGRATION_TESTS: '1',
        ALLOW_DB_INTEGRATION_ON_MAIN: 'true'
      })).toBe('isolate');
    });
  });

  describe('createIsolatedDatabaseEnv：地址形态', () => {
    it('三个库都在进程专用目录下，file: URL 只用正斜杠', () => {
      const env = isolateDb.createIsolatedDatabaseEnv(path.join('C:', 'temp', `${isolateDb.DIR_PREFIX}4242`));
      expect(env.DATABASE_URL).toBe(`file:C:/temp/${isolateDb.DIR_PREFIX}4242/main.db`);
      expect(env.SYSTEM_DATABASE_URL).toBe(`file:C:/temp/${isolateDb.DIR_PREFIX}4242/system.db`);
      expect(env.TELEMETRY_DATABASE_URL).toBe(`file:C:/temp/${isolateDb.DIR_PREFIX}4242/telemetry.db`);
    });
  });

  describe('migrationsStamp：迁移指纹', () => {
    it('是 64 位十六进制；同一份迁移文件两次计算一致', () => {
      const first = isolateDb.migrationsStamp();
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(isolateDb.migrationsStamp()).toBe(first);
    });

    it('已有迁移的内容变了、或新增了迁移，指纹都会变', () => {
      const root = fs.mkdtempSync(path.join(tmpBase, 'backend-'));
      writeFakeMigrations(root, ['CREATE TABLE a(id INTEGER);']);
      const before = isolateDb.migrationsStamp(root);

      writeFakeMigrations(root, ['CREATE TABLE a(id INTEGER, name TEXT);']);
      const edited = isolateDb.migrationsStamp(root);
      expect(edited).not.toBe(before);

      writeFakeMigrations(root, ['CREATE TABLE a(id INTEGER, name TEXT);', 'CREATE TABLE b(id INTEGER);']);
      expect(isolateDb.migrationsStamp(root)).not.toBe(edited);
    });
  });

  describe('ensureMigratedTemplate：迁移后的空库模板', () => {
    const recordMigrate = (calls: string[]) => (schema: SchemaSpec, dbFile: string) => {
      calls.push(schema.schema);
      fs.writeFileSync(dbFile, `migrated for ${schema.urlEnv}`);
    };

    it('首次建模板：三个库都迁移、写下指纹；指纹不变时不重建', () => {
      const calls: string[] = [];

      const templateDir = isolateDb.ensureMigratedTemplate({ cacheDir: tmpBase, stamp: 's1', migrate: recordMigrate(calls) });

      expect(calls).toEqual(['prisma/schema.prisma', 'prisma/system/schema.prisma', 'prisma/telemetry/schema.prisma']);
      expect(fs.readFileSync(path.join(templateDir, 'main.db'), 'utf8')).toBe('migrated for DATABASE_URL');
      expect(fs.readFileSync(path.join(templateDir, 'system.db'), 'utf8')).toBe('migrated for SYSTEM_DATABASE_URL');
      expect(fs.readFileSync(path.join(templateDir, 'telemetry.db'), 'utf8')).toBe('migrated for TELEMETRY_DATABASE_URL');
      expect(fs.readFileSync(path.join(templateDir, 'stamp'), 'utf8')).toBe('s1');

      expect(isolateDb.ensureMigratedTemplate({ cacheDir: tmpBase, stamp: 's1', migrate: recordMigrate(calls) })).toBe(
        templateDir
      );
      expect(calls).toHaveLength(3);
    });

    it('指纹变了（迁移文件有变）就重建', () => {
      const calls: string[] = [];
      isolateDb.ensureMigratedTemplate({ cacheDir: tmpBase, stamp: 's1', migrate: recordMigrate(calls) });

      const templateDir = isolateDb.ensureMigratedTemplate({ cacheDir: tmpBase, stamp: 's2', migrate: recordMigrate(calls) });

      expect(calls).toHaveLength(6);
      expect(fs.readFileSync(path.join(templateDir, 'stamp'), 'utf8')).toBe('s2');
      expect(fs.readdirSync(tmpBase)).toEqual(['jest-db-template']);
    });

    it('迁移失败时把错误抛出来，且不留半成品', () => {
      const failing = () => {
        throw new Error('prisma migrate deploy failed');
      };

      expect(() => isolateDb.ensureMigratedTemplate({ cacheDir: tmpBase, stamp: 's3', migrate: failing })).toThrow(
        'prisma migrate deploy failed'
      );
      expect(fs.readdirSync(tmpBase)).toEqual([]);
    });
  });

  describe('claimProcessDir：一个进程一对库文件，跨测试文件复用', () => {
    const PID = 4242;
    const STARTED_AT = 1_700_000_000_000;

    it('首次认领建目录并执行 onFirstClaim；同进程再次认领拿到同一个目录，不再执行', () => {
      const seen: string[] = [];
      const onFirstClaim = (dir: string) => {
        seen.push(dir);
        fs.writeFileSync(path.join(dir, 'main.db'), 'copied on first claim');
      };

      const first = isolateDb.claimProcessDir(tmpBase, PID, STARTED_AT, onFirstClaim);
      expect(path.basename(first)).toBe(`${isolateDb.DIR_PREFIX}${PID}`);

      // 启动时刻的两次计算会有几毫秒抖动
      const again = isolateDb.claimProcessDir(tmpBase, PID, STARTED_AT + 7, () => seen.push('ran again'));
      expect(again).toBe(first);
      expect(seen).toEqual([first]);
      expect(fs.readFileSync(path.join(again, 'main.db'), 'utf8')).toBe('copied on first claim');
    });

    it('onFirstClaim 抛错时不写认领标记，下次认领会重新执行它', () => {
      expect(() =>
        isolateDb.claimProcessDir(tmpBase, PID, STARTED_AT, () => {
          throw new Error('copy failed');
        })
      ).toThrow('copy failed');

      let ran = 0;
      isolateDb.claimProcessDir(tmpBase, PID, STARTED_AT, () => {
        ran += 1;
      });
      expect(ran).toBe(1);
    });

    it('同 PID 的前任留下的目录会被清空后再用（PID 会被系统复用）', () => {
      const stale = isolateDb.claimProcessDir(tmpBase, PID, STARTED_AT);
      fs.writeFileSync(path.join(stale, 'main.db'), 'left by a predecessor with the same pid');

      const claimed = isolateDb.claimProcessDir(
        tmpBase,
        PID,
        STARTED_AT + isolateDb.SAME_PROCESS_TOLERANCE_MS * 10
      );
      expect(claimed).toBe(stale);
      expect(fs.existsSync(path.join(claimed, 'main.db'))).toBe(false);
    });
  });

  describe('sweepStaleDirs：清掉已退出进程留下的临时目录', () => {
    it('删掉 PID 已不存在的目录，保留存活进程的和无关的目录', () => {
      const stale = path.join(tmpBase, `${isolateDb.DIR_PREFIX}${DEAD_PID}`);
      const alive = path.join(tmpBase, `${isolateDb.DIR_PREFIX}${OTHER_LIVE_PID}`);
      const unrelated = path.join(tmpBase, 'jest-isolate-db-test-other');
      for (const dir of [stale, alive, unrelated]) {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'main.db'), '');
      }

      isolateDb.sweepStaleDirs(tmpBase);

      expect(fs.existsSync(stale)).toBe(false);
      expect(fs.existsSync(alive)).toBe(true);
      expect(fs.existsSync(unrelated)).toBe(true);
    });

    // PID 存活分支：Windows 会很快复用 PID，存活检查命中的往往已是别的进程，
    // 目录实际属于早就退出的 worker。靠 TTL 兜住（时间注入，不 sleep）。
    it('PID 仍存活但目录很旧：按 PID 复用留下的陈货删掉', () => {
      const recycled = path.join(tmpBase, `${isolateDb.DIR_PREFIX}${OTHER_LIVE_PID}`);
      fs.mkdirSync(recycled);
      fs.writeFileSync(path.join(recycled, 'main.db'), '');

      const now = fs.statSync(recycled).mtimeMs + STALE_DIR_TTL_MS + 1;
      isolateDb.sweepStaleDirs(tmpBase, { now });

      expect(fs.existsSync(recycled)).toBe(false);
    });

    it('PID 仍存活且目录新鲜（另一个 jest 正在跑）：不删', () => {
      const running = path.join(tmpBase, `${isolateDb.DIR_PREFIX}${OTHER_LIVE_PID}`);
      fs.mkdirSync(running);
      fs.writeFileSync(path.join(running, 'main.db'), '');

      isolateDb.sweepStaleDirs(tmpBase, { now: Date.now() });

      expect(fs.existsSync(running)).toBe(true);
    });
  });

  describe('applyDatabaseEnv：落到 env 上', () => {
    it('隔离分支：地址指到本进程的临时目录，库里是迁移后的模板', () => {
      const templateDir = fs.mkdtempSync(path.join(tmpBase, 'template-'));
      for (const { file } of isolateDb.SCHEMAS) fs.writeFileSync(path.join(templateDir, file), 'migrated');
      const env: Record<string, string | undefined> = {};

      expect(isolateDb.applyDatabaseEnv(env, { tmpBase, ensureTemplate: () => templateDir })).toBe(true);

      const dir = path.join(tmpBase, `${isolateDb.DIR_PREFIX}${process.pid}`);
      expect(env.DATABASE_URL).toBe(`file:${dir.replace(/\\/g, '/')}/main.db`);
      expect(env.SYSTEM_DATABASE_URL).toBe(`file:${dir.replace(/\\/g, '/')}/system.db`);
      expect(env.TELEMETRY_DATABASE_URL).toBe(`file:${dir.replace(/\\/g, '/')}/telemetry.db`);
      expect(fs.readFileSync(path.join(dir, 'main.db'), 'utf8')).toBe('migrated');
      expect(fs.readFileSync(path.join(dir, 'system.db'), 'utf8')).toBe('migrated');
      expect(fs.readFileSync(path.join(dir, 'telemetry.db'), 'utf8')).toBe('migrated');
    });

    it('地址已被调用方指定时不做任何事', () => {
      const env = { DATABASE_URL: 'file:./ci-main.db', SYSTEM_DATABASE_URL: 'file:./ci-system.db' };

      expect(isolateDb.applyDatabaseEnv(env, { tmpBase, ensureTemplate: () => { throw new Error('must not run'); } })).toBe(false);
      expect(env).toEqual({ DATABASE_URL: 'file:./ci-main.db', SYSTEM_DATABASE_URL: 'file:./ci-system.db' });
      expect(fs.readdirSync(tmpBase)).toEqual([]);
    });

    it('RUN_DB_INTEGRATION_TESTS=1 但未提供显式非默认库：行为上真的落到临时库（不触主库）', () => {
      const templateDir = fs.mkdtempSync(path.join(tmpBase, 'template-'));
      for (const { file } of isolateDb.SCHEMAS) fs.writeFileSync(path.join(templateDir, file), 'migrated');
      const env: Record<string, string | undefined> = { RUN_DB_INTEGRATION_TESTS: '1' };

      expect(isolateDb.applyDatabaseEnv(env, { tmpBase, ensureTemplate: () => templateDir })).toBe(true);
      const dir = path.join(tmpBase, `${isolateDb.DIR_PREFIX}${process.pid}`);
      expect(env.DATABASE_URL).toBe(`file:${dir.replace(/\\/g, '/')}/main.db`);
      expect(env.SYSTEM_DATABASE_URL).toBe(`file:${dir.replace(/\\/g, '/')}/system.db`);
      expect(env.TELEMETRY_DATABASE_URL).toBe(`file:${dir.replace(/\\/g, '/')}/telemetry.db`);
      expect(env.DATABASE_URL).not.toContain('dev.db');
    });

    it('RUN_DB_INTEGRATION_TESTS=1 + ci-*.db：保留调用方地址', () => {
      const env: Record<string, string | undefined> = {
        RUN_DB_INTEGRATION_TESTS: '1',
        DATABASE_URL: 'file:./ci-main.db',
        SYSTEM_DATABASE_URL: 'file:./ci-system.db'
      };

      expect(isolateDb.applyDatabaseEnv(env, { tmpBase, ensureTemplate: () => { throw new Error('must not run'); } })).toBe(false);
      expect(env.DATABASE_URL).toBe('file:./ci-main.db');
      expect(env.SYSTEM_DATABASE_URL).toBe('file:./ci-system.db');
    });
  });

  /**
   * 日志目录隔离（2026-12-06）：utils/logger.ts 在模块顶层就挂文件 transport，不隔离的话单测里的
   * warn/info 全写进 backend/logs 的正式日志。与库地址分开决策。
   */
  describe('applyLogDirEnv：单测日志不写进正式日志', () => {
    it('没显式指定 LOG_DIR → 指到本进程的临时目录（库地址已被显式指定时也一样）', () => {
      const env: Record<string, string | undefined> = { DATABASE_URL: 'file:./ci-main.db' };

      expect(isolateDb.decideLogDirEnv({})).toBe('isolate');
      expect(isolateDb.applyLogDirEnv(env, { tmpBase })).toBe(true);

      const dir = path.join(tmpBase, `${isolateDb.DIR_PREFIX}${process.pid}`);
      expect(env.LOG_DIR).toBe(path.join(dir, 'logs'));
      // 只认领目录、给路径：不拷库（库地址是调用方的），目录本身由 logger 建
      expect(fs.existsSync(env.LOG_DIR as string)).toBe(false);
      expect(fs.readdirSync(dir)).toEqual(['owner-start']);
    });

    it('调用方已显式指定 LOG_DIR → 原样保留', () => {
      const env = { LOG_DIR: 'logs-ci' };

      expect(isolateDb.decideLogDirEnv(env)).toBe('keep');
      expect(isolateDb.applyLogDirEnv(env, { tmpBase })).toBe(false);
      expect(env).toEqual({ LOG_DIR: 'logs-ci' });
      expect(fs.readdirSync(tmpBase)).toEqual([]);
    });

    it('日志目录与隔离库在同一个进程目录下（清扫时一并删掉）', () => {
      const templateDir = fs.mkdtempSync(path.join(tmpBase, 'template-'));
      for (const { file } of isolateDb.SCHEMAS) fs.writeFileSync(path.join(templateDir, file), 'migrated');
      const env: Record<string, string | undefined> = {};

      isolateDb.applyDatabaseEnv(env, { tmpBase, ensureTemplate: () => templateDir });
      isolateDb.applyLogDirEnv(env, { tmpBase });

      const dbFile = path.normalize((env.DATABASE_URL as string).replace(/^file:/, ''));
      expect(path.dirname(path.normalize(env.LOG_DIR as string))).toBe(path.dirname(dbFile));
    });
  });
});
