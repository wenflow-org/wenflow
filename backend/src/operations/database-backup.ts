import { randomUUID } from 'crypto';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'fs/promises';
import { homedir, tmpdir } from 'os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import sqlite3 from 'sqlite3';
import { auditSensitivePaths } from '../services/security/sensitive-storage-permissions.service';
import { getSecretKeyringFingerprint, SecretKeyringFingerprint } from '../utils/secret-crypto';
import { validateSecretEncryptionConfig } from '../utils/secret-crypto';
import { resolveSqlitePath, validateRuntimeDatabaseUrls } from '../utils/runtime-paths';
import { resolveTelemetrySqlitePath } from '../utils/runtime-paths';
import {
  backupAssetFiles,
  BackupAssetRoot,
  BackupAssetRootManifest,
  BackupFileManifest,
  resolveBackupAssetRoots,
  restoreAssetFiles,
  RestoredAssetFile,
  validateBackupAssetManifest,
  verifyAssetFiles
} from './backup-assets';

export type {
  BackupAssetRoot,
  BackupAssetRootManifest,
  BackupFileManifest,
  RestoredAssetFile
} from './backup-assets';
import {
  closeDatabase,
  DatabaseRole,
  openDatabase,
  sha256File,
  validateSqliteDatabase
} from './sqlite-database';

interface BackupLike {
  step(pages: number, callback: (error: unknown, done: boolean) => void): void;
  finish(callback: () => void): void;
}

type DatabaseWithBackup = sqlite3.Database & {
  backup(destinationPath: string, callback: (error: Error | null) => void): BackupLike;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export interface BackupDatabaseManifest {
  role: DatabaseRole;
  file: string;
  sha256: string;
  bytes: number;
  sourceJournalMode: string;
  backupStartedAt: string;
  backupCompletedAt: string;
  migrations: Array<{ name: string; checksum: string }>;
}

interface DatabaseBackupManifestBase {
  backupId: string;
  createdAt: string;
  completedAt: string;
  method: 'sqlite-online-backup';
  pairAtomic: false;
  quiescence: 'operator-confirmed';
  databases: BackupDatabaseManifest[];
  keyring: SecretKeyringFingerprint;
}

/** 旧版（DB-only）备份 manifest；verify/restore 仍须兼容。 */
export interface DatabaseBackupManifestV1 extends DatabaseBackupManifestBase {
  schemaVersion: 'wenflow-sqlite-backup/v1';
}

/** 新版备份 manifest：数据库 + /app/data 文件资产（资料 / 可写配置 / 提示词）。 */
export interface DatabaseBackupManifestV2 extends DatabaseBackupManifestBase {
  schemaVersion: 'wenflow-sqlite-backup/v2';
  files: BackupFileManifest[];
  assetRoots: BackupAssetRootManifest[];
}

export type DatabaseBackupManifest = DatabaseBackupManifestV1 | DatabaseBackupManifestV2;

export interface CreateBackupOptions {
  backendRoot: string;
  projectRoot?: string;
  databaseUrl: string | undefined;
  systemDatabaseUrl: string | undefined;
  /** 配置了独立遥测库（TELEMETRY_DATABASE_URL）时一并备份；未配置则只备份主库 + system */
  telemetryDatabaseUrl?: string | undefined;
  /** 数据卷根（Docker 为 /app/data）；设置后相对遥测库路径锚在数据卷内，与运行时一致 */
  dataDirectory?: string | undefined;
  /** 文件资产根；缺省按部署 env 推导（materials / config / prompts），见 backup-assets.ts */
  assetRoots?: BackupAssetRoot[];
  outputRoot?: string;
  confirmQuiesced: boolean;
  skipPermissionAudit?: boolean;
}

function sleep(milliseconds: number) {
  return new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds));
}

function sameOrInside(root: string, candidate: string): boolean {
  const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const relativePath = relative(normalize(root), normalize(candidate));
  return relativePath === ''
    || (!relativePath.startsWith(`..${sep}`) && relativePath !== '..' && !isAbsolute(relativePath));
}

function defaultBackupRoot(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(localAppData, 'WenFlow', 'backups');
  }
  if (process.env.NODE_ENV === 'production') return '/var/backups/wenflow';
  return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'wenflow', 'backups');
}

async function ensureSafeOutputRoot(
  outputRoot: string,
  projectRoot: string | undefined,
  sourcePaths: string[],
  assetRootPaths: string[]
) {
  if (!isAbsolute(outputRoot)) throw new Error('备份目录必须是绝对路径');
  await mkdir(outputRoot, { recursive: true, mode: 0o700 });
  const outputStat = await lstat(outputRoot);
  if (outputStat.isSymbolicLink()) throw new Error('备份目录不能是符号链接或 Junction');
  const canonicalOutput = await realpath(outputRoot);
  if (projectRoot) {
    const canonicalProject = await realpath(projectRoot);
    if (sameOrInside(canonicalProject, canonicalOutput)) throw new Error('备份目录必须位于 Git 工作区之外');
  }
  for (const sourcePath of sourcePaths) {
    if (sameOrInside(dirname(sourcePath), canonicalOutput)) {
      throw new Error('备份目录不能位于源数据库目录内');
    }
  }
  for (const assetRootPath of assetRootPaths) {
    const canonicalAssetRoot = await realpath(assetRootPath).catch(() => resolve(assetRootPath));
    if (sameOrInside(canonicalAssetRoot, canonicalOutput)) {
      throw new Error('备份目录不能位于文件资产目录内');
    }
    if (sameOrInside(canonicalOutput, canonicalAssetRoot)) {
      throw new Error('文件资产目录不能位于备份目录内');
    }
  }
  return canonicalOutput;
}

export async function backupSqliteOnline(
  sourcePath: string,
  destinationPath: string,
  options: { deadlineMs?: number; pagesPerStep?: number } = {}
): Promise<void> {
  const database = await openDatabase(sourcePath, sqlite3.OPEN_READONLY);
  const deadline = Date.now() + (options.deadlineMs || 60_000);
  const pagesPerStep = options.pagesPerStep || 256;
  let backup: BackupLike | undefined;
  let backupFinished = false;
  try {
    backup = await new Promise<BackupLike>((resolveBackup, reject) => {
      const instance: BackupLike = (database as DatabaseWithBackup).backup(destinationPath, (error: Error | null) => {
        if (error) reject(error);
        else resolveBackup(instance);
      });
    });
    let completed = false;
    while (!completed) {
      if (Date.now() >= deadline) throw new Error('SQLite 在线备份超时');
      try {
        completed = await new Promise<boolean>((resolveStep, reject) => {
          backup!.step(pagesPerStep, (error, done) => {
            if (error) reject(error);
            else resolveStep(done);
          });
        });
      } catch (error) {
        const errno = (error as { errno?: unknown } | null)?.errno;
        if (errno !== sqlite3.BUSY && errno !== sqlite3.LOCKED) throw error;
        await sleep(50);
      }
    }
    await new Promise<void>(resolveFinish => backup!.finish(resolveFinish));
    backupFinished = true;
  } finally {
    if (backup && !backupFinished) {
      await new Promise<void>(resolveFinish => backup!.finish(resolveFinish));
    }
    await closeDatabase(database);
  }
}

async function syncFile(filePath: string) {
  const handle = await open(filePath, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function backupOne(
  role: DatabaseRole,
  sourcePath: string,
  destinationPath: string,
  backendRoot: string
): Promise<BackupDatabaseManifest> {
  // 升级前备份（T9-01）：源库允许落后于当前代码（已应用迁移是代码迁移列表的前缀）。
  const source = await validateSqliteDatabase(sourcePath, role, backendRoot, undefined, { allowPendingMigrations: true });
  const backupStartedAt = new Date().toISOString();
  await backupSqliteOnline(sourcePath, destinationPath);
  await syncFile(destinationPath);
  const backupCompletedAt = new Date().toISOString();
  // 备份产物与源库同状态：按源库实际已应用的迁移逐条核对（精确匹配，不放松）。
  await validateSqliteDatabase(destinationPath, role, backendRoot, source.migrations);
  const metadata = await stat(destinationPath);
  return {
    role,
    file: basename(destinationPath),
    sha256: await sha256File(destinationPath),
    bytes: metadata.size,
    sourceJournalMode: source.journalMode,
    backupStartedAt,
    backupCompletedAt,
    migrations: source.migrations
  };
}

export async function createDatabaseBackup(options: CreateBackupOptions): Promise<{
  backupDirectory: string;
  manifest: DatabaseBackupManifestV2;
}> {
  if (!options.confirmQuiesced) {
    throw new Error('双库备份要求停写窗口；请确认后使用 --confirm-quiesced');
  }
  validateSecretEncryptionConfig(true);
  validateRuntimeDatabaseUrls(options.databaseUrl, options.systemDatabaseUrl);
  const mainPath = resolveSqlitePath(options.databaseUrl, join(options.backendRoot, 'prisma'));
  const systemPath = resolveSqlitePath(options.systemDatabaseUrl, join(options.backendRoot, 'prisma', 'system'));
  if (!mainPath || !systemPath) throw new Error('正式备份仅支持 SQLite file: 数据库');
  const dataDirectory = (options.dataDirectory ?? process.env.WENFLOW_DATA_DIR ?? '').trim() || undefined;
  const telemetryUrl = (options.telemetryDatabaseUrl || '').trim();
  const telemetryPath = telemetryUrl
    // 与运行时遥测客户端同口径：本地锚 backend/prisma，Docker（WENFLOW_DATA_DIR）锚数据卷根。
    ? resolveTelemetrySqlitePath(telemetryUrl, {
        schemaDirectory: join(options.backendRoot, 'prisma'),
        dataDirectory
      })
    : null;
  if (telemetryUrl && !telemetryPath) throw new Error('TELEMETRY_DATABASE_URL 必须是 SQLite file: 路径');
  const sources: Array<{ role: DatabaseRole; path: string }> = [
    { role: 'main', path: mainPath },
    { role: 'system', path: systemPath },
    ...(telemetryPath ? [{ role: 'telemetry' as const, path: telemetryPath }] : [])
  ];
  for (const { path: sourcePath } of sources) {
    const sourceStat = await lstat(sourcePath);
    if (sourceStat.isSymbolicLink()) throw new Error('源数据库不能是符号链接或 Junction');
  }
  const canonicalSources = await Promise.all(sources.map(async source => ({
    role: source.role,
    path: await realpath(source.path)
  })));
  if (new Set(canonicalSources.map(source => source.path)).size !== canonicalSources.length) {
    throw new Error('主库 / System DB / 遥测库不能指向同一个文件');
  }
  for (const { path: sourcePath } of canonicalSources) {
    const sourceStat = await lstat(sourcePath);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) throw new Error('源数据库必须是普通文件');
  }

  const assetRoots = options.assetRoots !== undefined
    ? options.assetRoots
    : resolveBackupAssetRoots({ backendRoot: options.backendRoot, dataDirectory, env: process.env });
  const assetRootPaths = assetRoots.map((root) => resolve(root.path));

  const outputRoot = await ensureSafeOutputRoot(
    resolve(options.outputRoot || process.env.WENFLOW_BACKUP_DIR || defaultBackupRoot()),
    options.projectRoot,
    canonicalSources.map(source => source.path),
    assetRootPaths
  );
  if (!options.skipPermissionAudit) {
    const findings = await auditSensitivePaths([{ path: outputRoot, kind: 'directory' }]);
    if (findings.some(finding => finding.status !== 'ok')) {
      throw new Error('备份根目录权限不安全，请先收紧 ACL/mode');
    }
  }

  const createdAt = new Date().toISOString();
  const backupId = `${createdAt.replace(/[-:.]/g, '')}-${randomUUID()}`;
  const staging = join(outputRoot, `.partial-${backupId}`);
  const published = join(outputRoot, backupId);
  await mkdir(staging, { mode: 0o700 });
  try {
    const databases: BackupDatabaseManifest[] = [];
    for (const source of canonicalSources) {
      databases.push(await backupOne(source.role, source.path, join(staging, `${source.role}.db`), options.backendRoot));
    }
    const { files, assetRoots: assetRootManifest } = await backupAssetFiles({
      roots: assetRoots,
      stagingDirectory: staging
    });
    const manifest: DatabaseBackupManifestV2 = {
      schemaVersion: 'wenflow-sqlite-backup/v2',
      backupId,
      createdAt,
      completedAt: new Date().toISOString(),
      method: 'sqlite-online-backup',
      pairAtomic: false,
      quiescence: 'operator-confirmed',
      databases,
      files,
      assetRoots: assetRootManifest,
      keyring: getSecretKeyringFingerprint()
    };
    const manifestPath = join(staging, 'manifest.json');
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    await syncFile(manifestPath);
    await rename(staging, published);
    return { backupDirectory: published, manifest };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

function assertSafeManifest(manifest: unknown): asserts manifest is DatabaseBackupManifest {
  const candidate = asRecord(manifest);
  const schemaVersion = candidate.schemaVersion;
  const isV1 = schemaVersion === 'wenflow-sqlite-backup/v1';
  const isV2 = schemaVersion === 'wenflow-sqlite-backup/v2';
  if (!manifest || typeof manifest !== 'object' || (!isV1 && !isV2)
    || candidate.method !== 'sqlite-online-backup' || candidate.pairAtomic !== false
    || !Array.isArray(candidate.databases)
    || (candidate.databases.length !== 2 && candidate.databases.length !== 3)) {
    throw new Error('备份 manifest 格式无效');
  }
  const roles = new Set(candidate.databases.map((database) => asRecord(database).role));
  if (!roles.has('main') || !roles.has('system') || roles.size !== candidate.databases.length) {
    throw new Error('备份 manifest 缺少主库或 System DB');
  }
  for (const database of candidate.databases) {
    const row = asRecord(database);
    if (!['main', 'system', 'telemetry'].includes(String(row.role))
      || row.file !== `${String(row.role)}.db`
      || typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)
      || typeof row.bytes !== 'number' || !Number.isSafeInteger(row.bytes) || row.bytes <= 0
      || !Array.isArray(row.migrations) || row.migrations.length === 0
      || row.migrations.some((migration) => {
        const entry = asRecord(migration);
        return !migration || typeof entry.name !== 'string' || !/^\d{14}_[A-Za-z0-9_-]+$/.test(entry.name)
          || typeof entry.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(entry.checksum);
      })) {
      throw new Error('备份 manifest 数据库条目无效');
    }
  }
  const keyring = asRecord(candidate.keyring);
  const keys = Array.isArray(keyring.keys) ? keyring.keys : [];
  if (!candidate.keyring || keyring.exported !== false
    || typeof keyring.currentKeyId !== 'string' || !keyring.currentKeyId
    || !Array.isArray(keyring.keys) || keys.length === 0
    || keys.some((key) => {
      const entry = asRecord(key);
      return !key || typeof entry.keyId !== 'string'
        || typeof entry.fingerprint !== 'string'
        || !/^sha256:[a-f0-9]{64}$/.test(entry.fingerprint);
    })
    || !keys.some((key) => asRecord(key).keyId === keyring.currentKeyId)) {
    throw new Error('备份 manifest Keyring 指纹无效');
  }
  if (isV2) {
    // v2 必须包含文件资产清单（可为空数组，但结构必须完整且计数自洽）。
    validateBackupAssetManifest(candidate.files, candidate.assetRoots);
  } else if ('files' in candidate || 'assetRoots' in candidate) {
    // 旧 v1 manifest 不允许混入文件资产字段，避免「半新半旧」无法判断还原范围。
    throw new Error('备份 manifest 格式无效');
  }
}

function assertKeyringMatches(expected: SecretKeyringFingerprint) {
  const current = getSecretKeyringFingerprint();
  // T9-02：只要求 manifest 记录的**每一把**历史密钥在当前 Keyring 里仍存在且指纹一致。
  // 按文档轮换（加新 Key、切 currentKeyId、保留旧 Key）后，旧备份仍可验证；
  // 只有把旧 Key 从 SECRET_ENCRYPTION_KEYS 删除后才失败——并给出具体缺哪把的明确报错。
  const currentByKeyId = new Map(current.keys.map((key) => [key.keyId, key.fingerprint]));
  const missing = expected.keys.filter((key) => currentByKeyId.get(key.keyId) !== key.fingerprint);
  if (missing.length > 0) {
    throw new Error(
      `当前 Keyring 缺少备份所需的历史密钥: ${missing.map((key) => key.keyId).join(', ')}；`
      + '请把这些旧密钥保留在 SECRET_ENCRYPTION_KEYS 中后再验证/还原'
    );
  }
}

export async function verifyDatabaseBackup(
  backupDirectory: string,
  backendRoot: string
): Promise<DatabaseBackupManifest> {
  const canonicalDirectory = await realpath(resolve(backupDirectory));
  const directoryStat = await lstat(canonicalDirectory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error('备份路径必须是普通目录');
  const manifestPath = join(canonicalDirectory, 'manifest.json');
  const manifestStat = await stat(manifestPath);
  if (manifestStat.size > 1024 * 1024) throw new Error('备份 manifest 过大');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assertSafeManifest(manifest);
  assertKeyringMatches(manifest.keyring);

  const tempDirectory = await mkdtemp(join(tmpdir(), 'wenflow-backup-verify-'));
  try {
    for (const database of manifest.databases) {
      const source = join(canonicalDirectory, database.file);
      const sourceStat = await lstat(source);
      if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) throw new Error('备份数据库必须是普通文件');
      if (sourceStat.size !== database.bytes || await sha256File(source) !== database.sha256) {
        throw new Error(`${database.role} 备份校验和不匹配`);
      }
      const isolated = join(tempDirectory, database.file);
      await copyFile(source, isolated);
      const validation = await validateSqliteDatabase(
        isolated,
        database.role,
        backendRoot,
        database.migrations
      );
      if (JSON.stringify(validation.migrations) !== JSON.stringify(database.migrations)) {
        throw new Error(`${database.role} 备份 migration manifest 不一致`);
      }
    }
    if (manifest.schemaVersion === 'wenflow-sqlite-backup/v2') {
      await verifyAssetFiles(canonicalDirectory, manifest.files);
    }
    return manifest;
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

export interface RestoreDatabaseBackupOptions {
  backupDirectory: string;
  backendRoot: string;
  databaseUrl: string | undefined;
  systemDatabaseUrl: string | undefined;
  telemetryDatabaseUrl?: string | undefined;
  /** 数据卷根（Docker 为 /app/data）；设置后相对遥测库路径锚在数据卷内，与运行时一致 */
  dataDirectory?: string | undefined;
  /** 文件资产根；缺省按当前部署 env 推导，manifest 引用的每个资产根都必须在当前配置中存在 */
  assetRoots?: BackupAssetRoot[];
  confirmQuiesced: boolean;
}

export interface RestoreDatabaseBackupResult {
  backupDirectory: string;
  manifest: DatabaseBackupManifest;
  restored: Array<{ role: DatabaseRole; file: string }>;
  /** v2 备份中按 manifest 还原的文件资产；v1（DB-only）备份为空数组 */
  restoredFiles: RestoredAssetFile[];
}

/**
 * 从已校验备份还原当前配置的 SQLite 库（T9-04）。
 *
 * 安全约束：
 * - 必须先停止后端/写流量并显式 --confirm-quiesced（与 create 同一口径）；
 * - 先走 verifyDatabaseBackup：数据库与文件资产 SHA-256 / 完整性 / 外键 / 表归属 / migration / Keyring 全部通过才动手；
 * - 备份包含的库（2 或 3 个）必须与当前 DATABASE_URL / SYSTEM_DATABASE_URL / TELEMETRY_DATABASE_URL 完全一致，
 *   避免「三库部署只还原两库」留下陈旧遥测库；
 * - 逐库写到同目录临时文件、fsync，清掉旧库遗留的 -wal/-shm/-journal 后原子 rename，随后再校验一次。
 * - v2 备份的文件资产按 manifest 的资产根逻辑名映射到当前配置目录，逐个写临时文件 + fsync + 原子 rename；
 *   v1 旧备份只还原数据库，不触碰文件资产。资产还原采用覆盖式（不删除备份之后新增的文件），且先于数据库替换执行。
 */
export async function restoreDatabaseBackup(options: RestoreDatabaseBackupOptions): Promise<RestoreDatabaseBackupResult> {
  if (!options.confirmQuiesced) {
    throw new Error('还原会覆盖当前数据库文件，请先停止后端/写流量并确认后使用 --confirm-quiesced');
  }
  validateSecretEncryptionConfig(true);
  validateRuntimeDatabaseUrls(options.databaseUrl, options.systemDatabaseUrl);
  const mainPath = resolveSqlitePath(options.databaseUrl, join(options.backendRoot, 'prisma'));
  const systemPath = resolveSqlitePath(options.systemDatabaseUrl, join(options.backendRoot, 'prisma', 'system'));
  if (!mainPath || !systemPath) throw new Error('正式还原仅支持 SQLite file: 数据库');
  const dataDirectory = (options.dataDirectory ?? process.env.WENFLOW_DATA_DIR ?? '').trim() || undefined;
  const telemetryUrl = (options.telemetryDatabaseUrl || '').trim();
  const telemetryPath = telemetryUrl
    ? resolveTelemetrySqlitePath(telemetryUrl, {
        schemaDirectory: join(options.backendRoot, 'prisma'),
        dataDirectory
      })
    : null;
  if (telemetryUrl && !telemetryPath) throw new Error('TELEMETRY_DATABASE_URL 必须是 SQLite file: 路径');
  const targets: Array<{ role: DatabaseRole; path: string }> = [
    { role: 'main', path: mainPath },
    { role: 'system', path: systemPath },
    ...(telemetryPath ? [{ role: 'telemetry' as const, path: telemetryPath }] : [])
  ];
  const manifest = await verifyDatabaseBackup(options.backupDirectory, options.backendRoot);
  const manifestRoles = manifest.databases.map((database) => database.role).sort().join(',');
  const targetRoles = targets.map((target) => target.role).sort().join(',');
  if (manifestRoles !== targetRoles) {
    throw new Error(
      `备份包含的数据库（${manifestRoles}）与当前配置的数据库（${targetRoles}）不一致；`
      + '请对齐 DATABASE_URL / SYSTEM_DATABASE_URL / TELEMETRY_DATABASE_URL 后再还原（独立遥测库必须一并还原）'
    );
  }
  const canonicalBackup = await realpath(resolve(options.backupDirectory));
  let restoredFiles: RestoredAssetFile[] = [];
  if (manifest.schemaVersion === 'wenflow-sqlite-backup/v2' && manifest.files.length > 0) {
    const assetRoots = options.assetRoots !== undefined
      ? options.assetRoots
      : resolveBackupAssetRoots({ backendRoot: options.backendRoot, dataDirectory, env: process.env });
    // 资产先于数据库替换：资产校验/路径安全检查失败时数据库保持原样。
    restoredFiles = await restoreAssetFiles({
      canonicalBackupDirectory: canonicalBackup,
      files: manifest.files,
      roots: assetRoots
    });
  }
  const restored: Array<{ role: DatabaseRole; file: string }> = [];
  for (const target of targets) {
    const entry = manifest.databases.find((database) => database.role === target.role);
    if (!entry) throw new Error(`备份缺少 ${target.role} 数据库条目`);
    const source = join(canonicalBackup, entry.file);
    await mkdir(dirname(target.path), { recursive: true, mode: 0o700 });
    const existing = await lstat(target.path).catch(() => null);
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
      throw new Error(`${target.role} 目标数据库不是普通文件，拒绝还原: ${target.path}`);
    }
    const temp = `${target.path}.restore-${randomUUID()}`;
    try {
      await copyFile(source, temp);
      await syncFile(temp);
      // 旧库的 -wal/-shm/-journal 相对于旧 main 文件，保留会让新库读到旧提交：先清掉再原子替换。
      await rm(`${target.path}-wal`, { force: true });
      await rm(`${target.path}-shm`, { force: true });
      await rm(`${target.path}-journal`, { force: true });
      await rename(temp, target.path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    await validateSqliteDatabase(target.path, target.role, options.backendRoot, entry.migrations);
    restored.push({ role: target.role, file: entry.file });
  }
  return { backupDirectory: canonicalBackup, manifest, restored, restoredFiles };
}
