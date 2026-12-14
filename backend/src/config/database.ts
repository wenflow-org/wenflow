import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { initializeSqlitePragmas, isSqliteDatabaseUrl } from './sqlite-pragmas';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma = globalForPrisma.prisma ?? new PrismaClient();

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
