#!/usr/bin/env node
/**
 * jest 库地址隔离（jest.config.js 的 setupFiles）：单测不再落到 .env 指向的开发库。
 *
 * 背景：src/config/database.ts、src/config/system-database.ts、src/utils/logger.ts 的模块顶层都有
 * `import 'dotenv/config'`，而 utils/logger 几乎被每个模块引用——本地裸跑 jest 时 .env 随之加载，
 * DATABASE_URL=file:./dev.db 指向的就是 backend/prisma/dev.db。且 config/database.ts 在导入瞬间就会
 * 对库执行三条 PRAGMA（WAL 等），不需要测试显式查库。CI 没出过事，只因为流水线预先把两个地址
 * 设成了独立的 ci-*.db——dotenv 不覆盖已存在的变量。
 *
 * 做法：在 setupFiles（早于任何业务模块导入）里沿用同一条规则——调用方没有显式指定地址时，
 * 把各库地址指到本进程专用的临时目录，一个 jest 进程一组库文件。库带迁移后的表结构但不带数据，
 * 与 CI「先 migrate deploy 再跑测试」同口径（有单测会真的查表，空库跑不过）。做法是迁移一次做成
 * 模板（node_modules/.cache，不入库），每个进程启动时拷贝一份；迁移文件一变，模板按内容指纹重建。
 * 需要带数据的真实库的测试要么是门控的集成测试，要么自建临时库。
 *
 * 集成测试默认安全（2026-12-16，T-02）：RUN_DB_INTEGRATION_TESTS=1 本身**不再**等于放行
 * .env 主库（旧行为会让本地裸跑 npm run test:integration 直接打开 dev.db/system.db）。
 * 现在 RUN=1 时也只有满足以下任一条件才 keep，否则仍隔离到进程临时库：
 *   - 显式同时提供 DATABASE_URL 与 SYSTEM_DATABASE_URL，且两者都不是本地默认的
 *     dev.db/system.db（例如 CI 的 ci-main.db/ci-system.db，或显式隔离库绝对路径）；
 *   - 显式设置 ALLOW_DB_INTEGRATION_ON_MAIN=1（明确接受在 .env 主库上跑集成测试）。
 *
 * 日志目录同理（2026-12-06）：utils/logger.ts 在模块顶层就建目录、挂文件 transport，单测里的每条
 * warn/info 都会写进 backend/logs 的正式日志。正式日志 17.2 万行里有 5.0 万行不带请求上下文，其中
 * 混着大量用例告警（如「figure 被归一化拒绝」6368 行，真实课堂只有 2 次），按日志排查线上问题时
 * 得先剔掉它们。调用方没有显式指定 LOG_DIR 时，日志指到同一个进程专用目录下的 logs/，随目录一起被
 * 清扫；与库地址分开决策——库地址被显式指定时（CI 的 ci-*.db）日志照样隔离。
 *
 * jest 沙箱的两条约束决定了下面的写法（jest 29.7，jest-util/createProcessObject.js）：
 * - 每个测试文件各有一份沙箱，process.env 是真实 env 的拷贝，这里的写入留不到下一个测试文件，
 *   所以每个测试文件都会重新执行本模块：目录按「PID + 进程启动时刻」认领，拷贝模板只在首次认领时做；
 * - 沙箱里的 process 是真实 process 的拷贝，挂在它身上的 exit 回调不会被调用，沙箱内也拿不到
 *   真实 process：**做不到「worker 退出即删」**。因此分两层清扫：认领目录时清一遍已退出的（这里），
 *   整个 run 结束后由 scripts/jest-sweep-db-tmp.js（globalTeardown）再清一遍——后者才是一次全量
 *   结束后不留残渣的关键。
 */
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { DIR_PREFIX, sweepStaleDirs } = require('./lib/sweep-jest-db-tmp');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(BACKEND_ROOT, 'node_modules', '.cache');
const PRISMA_CLI = path.join(BACKEND_ROOT, 'node_modules', 'prisma', 'build', 'index.js');
/** 与 CI 的 prisma:migrate:deploy:all 同一组 schema：主库 + System 库 + 独立遥测库。 */
const SCHEMAS = [
  { file: 'main.db', schema: 'prisma/schema.prisma', urlEnv: 'DATABASE_URL' },
  { file: 'system.db', schema: 'prisma/system/schema.prisma', urlEnv: 'SYSTEM_DATABASE_URL' },
  { file: 'telemetry.db', schema: 'prisma/telemetry/schema.prisma', urlEnv: 'TELEMETRY_DATABASE_URL' },
];
const MIGRATION_DIRS = ['prisma/migrations', 'prisma/system/migrations', 'prisma/telemetry/migrations'];
const STAMP_FILE = 'stamp';

const OWNER_FILE = 'owner-start';
/** 同一进程两次计算启动时刻只差几毫秒；同 PID 的前任至少差它自己的整个生命周期。 */
const SAME_PROCESS_TOLERANCE_MS = 500;

function toFileUrl(file) {
  return `file:${file.replace(/\\/g, '/')}`;
}

/** 本地默认开发库地址（.env 口径：主库 file:./dev.db，System 库 file:../system.db；含旧写法）。 */
const DEFAULT_LOCAL_DEV_DB_URLS = new Set([
  'file:./dev.db',
  'file:dev.db',
  'file:./prisma/dev.db',
  'file:prisma/dev.db',
  'file:../system.db',
  'file:./system.db',
  'file:system.db',
  'file:./prisma/system.db',
  'file:prisma/system.db',
]);

/** 纯判定：是否指向本地默认 dev.db/system.db（忽略查询串/反斜杠/大小写）。 */
function isDefaultLocalDevDbUrl(value) {
  const normalized = String(value ?? '').trim().replace(/\\/g, '/').split(/[?#]/, 1)[0].toLowerCase();
  return normalized !== '' && DEFAULT_LOCAL_DEV_DB_URLS.has(normalized);
}

/** 纯决策：'isolate'（改指临时库）或 'keep'（调用方自己的地址，不动）。 */
function decideDatabaseEnv(env) {
  if (env.RUN_DB_INTEGRATION_TESTS === '1') {
    // 显式 opt-in：明确接受在主库上跑集成测试
    if (env.ALLOW_DB_INTEGRATION_ON_MAIN === '1') return 'keep';
    const main = String(env.DATABASE_URL ?? '').trim();
    const system = String(env.SYSTEM_DATABASE_URL ?? '').trim();
    // 只给了一个地址时另一个仍会从 .env 落回主库：不满足“默认安全”，继续隔离
    if (!main || !system) return 'isolate';
    // 任一个仍指向本地默认 dev.db/system.db → 不 keep
    if (isDefaultLocalDevDbUrl(main) || isDefaultLocalDevDbUrl(system)) return 'isolate';
    return 'keep';
  }
  if (env.DATABASE_URL !== undefined || env.SYSTEM_DATABASE_URL !== undefined) return 'keep';
  return 'isolate';
}

/** 纯决策：'isolate'（日志改指临时目录）或 'keep'（调用方自己的 LOG_DIR，不动）。 */
function decideLogDirEnv(env) {
  return env.LOG_DIR !== undefined ? 'keep' : 'isolate';
}

/** 各库地址。 */
function createIsolatedDatabaseEnv(dir) {
  const env = {};
  for (const { file, urlEnv } of SCHEMAS) env[urlEnv] = toFileUrl(path.join(dir, file));
  return env;
}

/** 迁移指纹：schema 与全部 migration.sql 的内容哈希。任一变化都会让模板重建。 */
function migrationsStamp(root = BACKEND_ROOT) {
  const hash = crypto.createHash('sha256');
  const feed = (rel) => hash.update(rel).update('\0').update(fs.readFileSync(path.join(root, rel))).update('\0');
  for (const { schema } of SCHEMAS) feed(schema);
  for (const dir of MIGRATION_DIRS) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, dir));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const rel = path.join(dir, name, 'migration.sql');
      if (fs.existsSync(path.join(root, rel))) feed(rel);
    }
  }
  return hash.digest('hex');
}

function runMigrate({ schema, urlEnv }, dbFile) {
  const result = childProcess.spawnSync(process.execPath, [PRISMA_CLI, 'migrate', 'deploy', '--schema', schema], {
    cwd: BACKEND_ROOT,
    env: { ...process.env, [urlEnv]: toFileUrl(dbFile) },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(
      `[jest-isolate-db] prisma migrate deploy 失败（${schema}），无法准备测试库模板：\n${result.stderr || result.stdout}`
    );
  }
}

function readStamp(dir) {
  try {
    return fs.readFileSync(path.join(dir, STAMP_FILE), 'utf8');
  } catch {
    return '';
  }
}

/** 迁移后的空库模板：已有且指纹一致则直接用，否则在旁边建好再整体换入。 */
function ensureMigratedTemplate({ cacheDir = CACHE_DIR, stamp = migrationsStamp(), migrate = runMigrate } = {}) {
  const templateDir = path.join(cacheDir, 'jest-db-template');
  const ready = () =>
    readStamp(templateDir) === stamp && SCHEMAS.every(({ file }) => fs.existsSync(path.join(templateDir, file)));
  fs.mkdirSync(cacheDir, { recursive: true });
  // 并发启动的多个 jest 进程可能各建一份：只有一个能换入，其余重查后发现已就绪。重查不通过（多半是
  // 另一个进程正在换入）就再试，最多三次。
  for (let attempt = 0; attempt < 3 && !ready(); attempt += 1) {
    const staging = fs.mkdtempSync(path.join(cacheDir, 'jest-db-template-building-'));
    try {
      for (const schema of SCHEMAS) migrate(schema, path.join(staging, schema.file));
      fs.writeFileSync(path.join(staging, STAMP_FILE), stamp);
      try {
        fs.rmSync(templateDir, { recursive: true, force: true });
        fs.renameSync(staging, templateDir);
      } catch {
        /* 换入失败（另一个进程刚换入或正在读）：按它的结果重查 */
      }
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  if (!ready()) {
    throw new Error('[jest-isolate-db] 迁移后的测试库模板未就绪，请检查上方 prisma migrate deploy 的输出');
  }
  return templateDir;
}

function processStartTime() {
  return Math.round(Date.now() - process.uptime() * 1000);
}

/**
 * 认领本进程的临时目录：已认领过则原样复用（库文件跨测试文件保留）；否则先清扫，
 * 再清掉同 PID 的前任可能留下的内容。onFirstClaim 只在首次认领时执行，正常完成后才写下认领标记。
 */
function claimProcessDir(tmpBase, pid = process.pid, startedAt = processStartTime(), onFirstClaim = () => {}) {
  const dir = path.join(tmpBase, `${DIR_PREFIX}${pid}`);
  let owner = 0;
  try {
    owner = Number(fs.readFileSync(path.join(dir, OWNER_FILE), 'utf8'));
  } catch {
    /* 首次认领 */
  }
  if (Math.abs(owner - startedAt) < SAME_PROCESS_TOLERANCE_MS) return dir;

  sweepStaleDirs(tmpBase);
  // PID 会被系统复用：同 PID 的前任若留下目录，存活检查会把它误判为「仍在运行」，必须显式清掉。
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  onFirstClaim(dir);
  fs.writeFileSync(path.join(dir, OWNER_FILE), String(startedAt));
  return dir;
}

function applyDatabaseEnv(
  env = process.env,
  { tmpBase = os.tmpdir(), ensureTemplate = ensureMigratedTemplate } = {}
) {
  if (decideDatabaseEnv(env) !== 'isolate') return false;
  const dir = claimProcessDir(tmpBase, process.pid, processStartTime(), (claimed) => {
    const templateDir = ensureTemplate();
    for (const { file } of SCHEMAS) fs.copyFileSync(path.join(templateDir, file), path.join(claimed, file));
  });
  Object.assign(env, createIsolatedDatabaseEnv(dir));
  return true;
}

/**
 * 把日志目录指到本进程的临时目录（库地址隔离与否都适用：目录没认领过就在这里认领，不拷库）。
 * 目录名由 logger 自己建（utils/logger.ts 的 mkdirSync），这里只给路径。
 */
function applyLogDirEnv(env = process.env, { tmpBase = os.tmpdir() } = {}) {
  if (decideLogDirEnv(env) !== 'isolate') return false;
  env.LOG_DIR = path.join(claimProcessDir(tmpBase), 'logs');
  return true;
}

module.exports = {
  DIR_PREFIX,
  SAME_PROCESS_TOLERANCE_MS,
  SCHEMAS,
  isDefaultLocalDevDbUrl,
  decideDatabaseEnv,
  decideLogDirEnv,
  createIsolatedDatabaseEnv,
  migrationsStamp,
  ensureMigratedTemplate,
  claimProcessDir,
  sweepStaleDirs,
  applyDatabaseEnv,
  applyLogDirEnv,
};

// 作为 setupFiles 被 require 时即生效；地址已被调用方指定时是空操作。
applyDatabaseEnv();
applyLogDirEnv();

// 单测不触网（2026-12-11）：生成式白板默认开启，引擎链路上「顺带跑到」的用例会真的走
// callPrompt → 网关（本地 .env 有真实渠道时表现为 10s 测试超时 / 60s+ 挂起；无网 CI 才
// 恰好快速失败）。单测里默认关掉，白板自身由专用用例直接调函数 + mock 覆盖；
// 需要验证引擎接线的用例可显式设置 BOARD_VISUAL_CANVAS=1。
if (process.env.BOARD_VISUAL_CANVAS === undefined) process.env.BOARD_VISUAL_CANVAS = '0';
