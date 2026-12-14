import { PrismaClient } from '@prisma/client';
import prisma from './database';
import { logger } from '../utils/logger';
import { initializeSqlitePragmas, isSqliteDatabaseUrl, withSqliteConnectionParams } from './sqlite-pragmas';

const globalForTelemetryPrisma = globalThis as unknown as {
  __wenflowTelemetryPrisma?: PrismaClient;
  __wenflowTelemetryPragmasInitialized?: boolean;
};

const telemetryDatabaseUrl = (process.env.TELEMETRY_DATABASE_URL || '').trim();
const isSplit = telemetryDatabaseUrl.length > 0;

function createTelemetryClient(url: string): PrismaClient {
  const client =
    globalForTelemetryPrisma.__wenflowTelemetryPrisma ??
    new PrismaClient({
      datasources: { db: { url: withSqliteConnectionParams(url) } }
    });

  if (process.env.NODE_ENV !== 'production') {
    globalForTelemetryPrisma.__wenflowTelemetryPrisma = client;
  }

  if (isSqliteDatabaseUrl(url) && !globalForTelemetryPrisma.__wenflowTelemetryPragmasInitialized) {
    globalForTelemetryPrisma.__wenflowTelemetryPragmasInitialized = true;
    // 遥测库沿用历史 auto_vacuum=INCREMENTAL；统一走 queryRaw（PRAGMA 有结果行）
    void initializeSqlitePragmas(client, { label: 'telemetry-db', autoVacuum: true }).catch((error) => {
      logger.warn('[telemetry-db] SQLite PRAGMA 初始化失败（忽略，不影响启动）', {
        error: error instanceof Error ? error.message : String(error)
      });
    });
  }

  return client;
}

/** 是否启用了独立的遥测数据库（由 TELEMETRY_DATABASE_URL 控制，未配置时回退主库） */
export function isTelemetryDatabaseSplit(): boolean {
  return isSplit;
}

/**
 * 遥测库 Prisma 客户端：
 * - 配置 `TELEMETRY_DATABASE_URL` 时使用独立连接池（写入与清理与主库物理隔离）
 * - 未配置时直接复用主库 `prisma` 单例，保持单库部署与测试 mock 零差异
 */
export const telemetryPrisma: PrismaClient = isSplit ? createTelemetryClient(telemetryDatabaseUrl) : prisma;

export async function disconnectTelemetryDatabase(): Promise<void> {
  if (!isSplit) return;
  await telemetryPrisma.$disconnect();
}

export default telemetryPrisma;
