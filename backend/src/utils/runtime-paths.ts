import { isAbsolute, relative, resolve, sep } from 'path';

export function resolveSqlitePath(url: string | undefined, schemaDirectory: string): string | null {
  const value = (url || '').trim();
  if (!value.startsWith('file:')) return null;
  let filePath = value.slice(5).split(/[?#]/, 1)[0];
  if (!filePath || filePath === ':memory:') return null;
  filePath = decodeURIComponent(filePath);
  if (/^[A-Za-z]:[\\/]/.test(filePath) || isAbsolute(filePath)) return resolve(filePath);
  return resolve(schemaDirectory, filePath);
}

/**
 * 解析独立遥测库（TELEMETRY_DATABASE_URL）的 SQLite 文件路径。
 *
 * - 绝对 file: 路径原样 resolve；
 * - 未设置 dataDirectory 时，相对路径锚在 schemaDirectory（本地为 backend/prisma，与主库同目录），
 *   保持既有裸机/开发行为不变；
 * - 设置 dataDirectory（Docker 镜像 ENV `WENFLOW_DATA_DIR=/app/data`）后，相对路径锚在数据卷根，
 *   例如 `file:./telemetry.db` → `/app/data/telemetry.db`。相对路径不允许离开数据目录
 *   （`..` 会解析到卷外），避免独立遥测库再次落进镜像层。
 *
 * 运行时遥测客户端、遥测迁移脚本、备份/还原与 vacuum 必须共用本函数口径。
 */
export function resolveTelemetrySqlitePath(
  url: string | undefined,
  options: { schemaDirectory: string; dataDirectory?: string }
): string | null {
  const value = (url || '').trim();
  if (!value.startsWith('file:')) return null;
  let filePath = value.slice(5).split(/[?#]/, 1)[0];
  if (!filePath || filePath === ':memory:') return null;
  filePath = decodeURIComponent(filePath);
  if (/^[A-Za-z]:[\\/]/.test(filePath) || isAbsolute(filePath)) return resolve(filePath);
  const dataDirectory = (options.dataDirectory || '').trim();
  if (!dataDirectory) return resolve(options.schemaDirectory, filePath);
  const dataRoot = resolve(dataDirectory);
  const resolvedPath = resolve(dataRoot, filePath);
  const normalize = (candidate: string) => process.platform === 'win32' ? candidate.toLowerCase() : candidate;
  const relativePath = relative(normalize(dataRoot), normalize(resolvedPath));
  if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error(
      'TELEMETRY_DATABASE_URL 相对路径不能离开数据目录；Docker 数据卷内请使用 file:./telemetry.db 或 file:/app/data/telemetry.db'
    );
  }
  return resolvedPath;
}

/**
 * 保留 SQLite URL 的查询串（`?mode=ro` / `?socket_timeout=60` 等）。
 *
 * `resolveSqlitePath` 只取文件路径；调用方把路径转绝对后再拼 URL 时若丢掉查询串，
 * 运维显式设置的只读模式/超时会静默失效。只保留 `?` 之后部分（SQLite file URL 不使用 hash）。
 */
export function sqliteUrlQuerySuffix(url: string | undefined): string {
  const value = (url || '').trim();
  if (!value.startsWith('file:')) return '';
  const queryIndex = value.indexOf('?');
  return queryIndex === -1 ? '' : value.slice(queryIndex);
}

export function validateRuntimeDatabaseUrls(
  databaseUrl: string | undefined,
  systemDatabaseUrl: string | undefined
): void {
  const main = (databaseUrl || '').trim().replace(/\\/g, '/');
  const system = (systemDatabaseUrl || '').trim().replace(/\\/g, '/');
  if (/^file:\.\/prisma\//i.test(main)) {
    throw new Error('DATABASE_URL 使用了旧嵌套路径；当前本地路径应为 file:./dev.db');
  }
  if (/^file:\.\/(?:prisma\/)?system\.db(?:[?#].*)?$/i.test(system)) {
    throw new Error('SYSTEM_DATABASE_URL 使用了旧歧义路径；当前本地路径应为 file:../system.db');
  }
}
