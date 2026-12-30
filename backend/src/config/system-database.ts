import 'dotenv/config';
import { resolve } from 'path';
import { PrismaClient } from '../generated/system-client';
import { resolveSqlitePath, sqliteUrlQuerySuffix } from '../utils/runtime-paths';
import { initializeSqlitePragmas, isSqliteDatabaseUrl, withSqliteConnectionParams } from './sqlite-pragmas';

const globalForSystemPrisma = globalThis as unknown as {
  systemPrisma: PrismaClient | undefined;
};

/* 自定义 output 的客户端不会像 @prisma/client 那样把相对 SQLite 路径锚定到原 schema 目录：
   `file:../system.db` 会被按进程 cwd 或生成目录解析，重启后可能指向不存在的文件
   （Error code 14: Unable to open the database file）。这里统一按 schema 目录换算成绝对路径。 */
const systemSchemaDir = resolve(__dirname, '..', '..', 'prisma', 'system');
const systemDbFile = resolveSqlitePath(process.env.SYSTEM_DATABASE_URL, systemSchemaDir);
const systemDatasource = systemDbFile
  ? {
      datasourceUrl: withSqliteConnectionParams(
        `file:${systemDbFile}${sqliteUrlQuerySuffix(process.env.SYSTEM_DATABASE_URL)}`
      )
    }
  : undefined;

export const systemPrisma = globalForSystemPrisma.systemPrisma ?? new PrismaClient(systemDatasource);

if (process.env.NODE_ENV !== 'production') {
  globalForSystemPrisma.systemPrisma = systemPrisma;
}

// 与主库（config/database.ts）同款 SQLite PRAGMA：system 库此前缺 WAL/busy_timeout，
// 锁冲突会立即报 database is locked 而非等待。PRAGMA 失败不阻断启动。
// WENFLOW_DB_READONLY=1（由 check:quality:readonly 等严格只读入口设置）时跳过连接级
// PRAGMA 初始化：`journal_mode=WAL` 等会改写 SQLite 文件头，即使只执行 SELECT 也会让
// 只读检查产生文件级写副作用；未设置该开关时行为与原先完全一致。
const skipPragmaInit = /^(1|true|yes|on)$/i.test((process.env.WENFLOW_DB_READONLY || '').trim());
if (!skipPragmaInit && isSqliteDatabaseUrl(process.env.SYSTEM_DATABASE_URL)) {
  void initializeSqlitePragmas(systemPrisma, { label: 'system-database' });
}

export default systemPrisma;
