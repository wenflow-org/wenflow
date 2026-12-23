import 'dotenv/config';
import { resolve } from 'path';
import { PrismaClient } from '@prisma/client';
import { resolveSqlitePath, sqliteUrlQuerySuffix } from '../utils/runtime-paths';
import { initializeSqlitePragmas, isSqliteDatabaseUrl, withSqliteConnectionParams } from './sqlite-pragmas';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/* SQLite 显式钉成单连接（PRAGMA 是连接级状态，池轮换会让 busy_timeout 只对一条连接生效）；
   相对路径按 schema 目录换算成绝对路径，避免 datasourceUrl 被按进程 cwd 解析到错误位置。 */
const mainSchemaDir = resolve(__dirname, '..', '..', 'prisma');
const mainDbFile = resolveSqlitePath(process.env.DATABASE_URL, mainSchemaDir);
const prismaDatasource = mainDbFile
  ? {
      datasourceUrl: withSqliteConnectionParams(
        `file:${mainDbFile}${sqliteUrlQuerySuffix(process.env.DATABASE_URL)}`
      )
    }
  : undefined;

export const prisma = globalForPrisma.prisma ?? new PrismaClient(prismaDatasource);

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

// SQLite 锁风暴根治（2026-08）：WAL 模式 + busy_timeout
// - WAL：读写并发、单写不阻塞读，避免 rollback journal 下 74MB 级写事务长时间独占锁
// - busy_timeout：锁冲突时等待而非立即报 database is locked
// PostgreSQL 等其余 provider 无此 PRAGMA，忽略即可。
// 注意：PRAGMA 会返回结果行，必须走 queryRaw（旧实现用 executeRaw + allSettled，静默失效）。
if (isSqliteDatabaseUrl(process.env.DATABASE_URL)) {
  void initializeSqlitePragmas(prisma, { label: 'database' });
}

export default prisma;
