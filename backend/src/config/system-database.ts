import 'dotenv/config';
import { resolve } from 'path';
import { PrismaClient } from '../generated/system-client';
import { resolveSqlitePath } from '../utils/runtime-paths';

const globalForSystemPrisma = globalThis as unknown as {
  systemPrisma: PrismaClient | undefined;
};

/* 自定义 output 的客户端不会像 @prisma/client 那样把相对 SQLite 路径锚定到原 schema 目录：
   `file:../system.db` 会被按进程 cwd 或生成目录解析，重启后可能指向不存在的文件
   （Error code 14: Unable to open the database file）。这里统一按 schema 目录换算成绝对路径。 */
const systemSchemaDir = resolve(__dirname, '..', '..', 'prisma', 'system');
const systemDbFile = resolveSqlitePath(process.env.SYSTEM_DATABASE_URL, systemSchemaDir);
const systemDatasource = systemDbFile ? { datasourceUrl: `file:${systemDbFile}` } : undefined;

export const systemPrisma = globalForSystemPrisma.systemPrisma ?? new PrismaClient(systemDatasource);

if (process.env.NODE_ENV !== 'production') {
  globalForSystemPrisma.systemPrisma = systemPrisma;
}

// 与主库（config/database.ts）同款 SQLite PRAGMA：system 库此前缺 WAL/busy_timeout，
// 锁冲突会立即报 database is locked 而非等待。PRAGMA 失败不阻断启动。
const isSqlite = (process.env.SYSTEM_DATABASE_URL || '').startsWith('file:');
if (isSqlite) {
  Promise.allSettled([
    systemPrisma.$executeRawUnsafe('PRAGMA journal_mode=WAL;'),
    systemPrisma.$executeRawUnsafe('PRAGMA busy_timeout=30000;'),
    systemPrisma.$executeRawUnsafe('PRAGMA synchronous=NORMAL;')
  ]).catch(() => {
    console.warn('[system-database] SQLite PRAGMA 初始化未全部生效');
  });
}

export default systemPrisma;
