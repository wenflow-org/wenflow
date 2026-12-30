import { PrismaClient } from '@prisma/client';
import { resolve } from 'path';
import prisma from './database';
import { logger } from '../utils/logger';
import { resolveTelemetrySqlitePath, sqliteUrlQuerySuffix } from '../utils/runtime-paths';
import { initializeSqlitePragmas, isSqliteDatabaseUrl, withSqliteConnectionParams } from './sqlite-pragmas';

const globalForTelemetryPrisma = globalThis as unknown as {
  __wenflowTelemetryPrisma?: PrismaClient;
  __wenflowTelemetryPragmasInitialized?: boolean;
};

const telemetryDatabaseUrl = (process.env.TELEMETRY_DATABASE_URL || '').trim();
const isSplit = telemetryDatabaseUrl.length > 0;

/**
 * 遥测库复用主库 PrismaClient（schema 位于 backend/prisma）。相对 SQLite 路径解析统一走
 * resolveTelemetrySqlitePath：裸机/开发锚在 `backend/prisma`（不是 `prisma/telemetry`）；
 * Docker 镜像设置 `WENFLOW_DATA_DIR=/app/data` 后锚在数据卷根，`file:./telemetry.db` 落到
 * `/app/data/telemetry.db`，不再写进镜像层 `/app/prisma`。迁移/备份/还原/vacuum 必须同口径。
 */
const telemetrySchemaDir = resolve(__dirname, '..', '..', 'prisma');
const telemetryDbFile = resolveTelemetrySqlitePath(telemetryDatabaseUrl, {
  schemaDirectory: telemetrySchemaDir,
  dataDirectory: process.env.WENFLOW_DATA_DIR
});
const telemetryDatasourceUrl = telemetryDbFile
  ? `file:${telemetryDbFile}${sqliteUrlQuerySuffix(telemetryDatabaseUrl)}`
  : telemetryDatabaseUrl;

function createTelemetryClient(url: string): PrismaClient {
  const client =
    globalForTelemetryPrisma.__wenflowTelemetryPrisma ??
    new PrismaClient({
      datasources: { db: { url: withSqliteConnectionParams(url) } }
    });

  if (process.env.NODE_ENV !== 'production') {
    globalForTelemetryPrisma.__wenflowTelemetryPrisma = client;
  }

  // WENFLOW_DB_READONLY=1（由 check:quality:readonly 等严格只读入口设置）时跳过连接级
  // PRAGMA 初始化：split 遥测库在 import 时即创建客户端，`journal_mode=WAL` / auto_vacuum
  // 等会建库或改写 SQLite 文件头，即使只执行 SELECT 也会让只读检查产生文件级写副作用；
  // 未设置该开关时行为与原先完全一致。
  const skipPragmaInit = /^(1|true|yes|on)$/i.test((process.env.WENFLOW_DB_READONLY || '').trim());
  if (!skipPragmaInit && isSqliteDatabaseUrl(url) && !globalForTelemetryPrisma.__wenflowTelemetryPragmasInitialized) {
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
export const telemetryPrisma: PrismaClient = isSplit ? createTelemetryClient(telemetryDatasourceUrl) : prisma;

export async function disconnectTelemetryDatabase(): Promise<void> {
  if (!isSplit) return;
  await telemetryPrisma.$disconnect();
}

export default telemetryPrisma;
