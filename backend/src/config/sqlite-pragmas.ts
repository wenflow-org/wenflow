/**
 * SQLite 连接级 PRAGMA 初始化（主库 / 系统库 / 遥测库共用）。
 *
 * 关键点：`journal_mode`、`busy_timeout` 等 PRAGMA 会**返回结果行**，必须走
 * `$queryRawUnsafe`；用 `$executeRawUnsafe` 时 Prisma 会以 "Execute returned results"
 * 拒绝，旧实现又用 `Promise.allSettled(...).catch()`（allSettled 永不 reject），
 * 结果 busy_timeout 从未生效且连一条告警都没有。
 */
import { logger } from '../utils/logger';

export const SQLITE_BUSY_TIMEOUT_MS = 30000;

type SqlitePragmaClient = {
  // 不用泛型方法签名：返回行只交给 readBusyTimeout 解析（入参 unknown），
  // 泛型会让测试里的 jest mock（返回具体行类型）无法赋值给该接口。
  $queryRawUnsafe(query: string): Promise<unknown>;
};

export function isSqliteDatabaseUrl(value: string | undefined | null): boolean {
  return (value || '').trim().startsWith('file:');
}

/**
 * SQLite 连接参数：单连接 + 30s socket_timeout。
 *
 * - `connection_limit=1`：PRAGMA（journal_mode/synchronous/auto_vacuum）是连接级状态，
 *   默认池会按并发轮换连接，只在启动时设置一条无法覆盖新连接。
 * - `socket_timeout=30`（秒）：Prisma SQLite 在**建连时**把它映射为 busy_timeout=30000ms，
 *   新连接天然带锁等待；这比启动后补 PRAGMA 更可靠（实测 `PRAGMA busy_timeout` 回读 30000）。
 */
export const SQLITE_SOCKET_TIMEOUT_SECONDS = 30;

export function withSqliteConnectionParams(url: string): string {
  if (!isSqliteDatabaseUrl(url)) return url;
  let next = url;
  if (!/[?&]connection_limit=/i.test(next)) {
    next += `${next.includes('?') ? '&' : '?'}connection_limit=1`;
  }
  if (!/[?&]socket_timeout=/i.test(next)) {
    next += `&socket_timeout=${SQLITE_SOCKET_TIMEOUT_SECONDS}`;
  }
  return next;
}

/** 从 `PRAGMA busy_timeout;` 的返回行里取实际值（不同驱动/版本返回 busy_timeout 或 timeout） */
export function readBusyTimeout(result: unknown): number | null {
  const row = Array.isArray(result) ? result[0] : result;
  if (!row || typeof row !== 'object') return null;
  const record = row as Record<string, unknown>;
  const raw = record.busy_timeout ?? record.timeout;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * 初始化连接级 PRAGMA。失败只告警、不阻断启动（readonly/内存库等场景允许降级）。
 * 调用方用 `void initializeSqlitePragmas(...)` 即可；返回 Promise 便于测试与启动自检。
 */
export async function initializeSqlitePragmas(
  client: SqlitePragmaClient,
  options: {
    label: string;
    /** 遥测库历史配置含 auto_vacuum=INCREMENTAL；主库/系统库保持原语义不额外加 */
    autoVacuum?: boolean;
  }
): Promise<{ applied: string[]; failures: string[]; busyTimeout: number | null }> {
  const statements = [
    ['journal_mode=WAL', 'PRAGMA journal_mode=WAL;'],
    [`busy_timeout=${SQLITE_BUSY_TIMEOUT_MS}`, `PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`],
    ['synchronous=NORMAL', 'PRAGMA synchronous=NORMAL;'],
    ...(options.autoVacuum ? [['auto_vacuum=INCREMENTAL', 'PRAGMA auto_vacuum=INCREMENTAL;']] : [])
  ] as const;

  const applied: string[] = [];
  const failures: string[] = [];
  // 顺序执行：PRAGMA 是连接级状态，并发 queryRaw 会被连接池分发到不同连接，
  // 导致“设置了但当前连接仍是默认值”。顺序执行让同一空闲连接完成设置与回读。
  for (const [name, sql] of statements) {
    try {
      await client.$queryRawUnsafe(sql);
      applied.push(name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${name}: ${message}`);
    }
  }

  let busyTimeout: number | null = null;
  try {
    busyTimeout = readBusyTimeout(await client.$queryRawUnsafe('PRAGMA busy_timeout;'));
  } catch (error) {
    failures.push(`busy_timeout 回读: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (failures.length > 0) {
    logger.warn(`[${options.label}] SQLite PRAGMA 初始化未全部生效`, { failures });
  }
  if (busyTimeout !== SQLITE_BUSY_TIMEOUT_MS) {
    // 回读值不符是关键信号：锁冲突时仍会立即报 database is locked
    logger.warn(`[${options.label}] SQLite busy_timeout 未生效`, {
      expected: SQLITE_BUSY_TIMEOUT_MS,
      actual: busyTimeout
    });
  }
  return { applied, failures, busyTimeout };
}
