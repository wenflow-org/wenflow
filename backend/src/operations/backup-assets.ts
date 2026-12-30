import { randomUUID } from 'crypto';
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat
} from 'fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { sha256File } from './sqlite-database';

/**
 * 备份的文件资产（资料上传、可写配置、提示词快照）。
 *
 * 设计约束：
 * - 资产根目录可由 `WENFLOW_BACKUP_ASSET_ROOTS="name=path,..."` 完全覆盖；未设置时按实际存储 env 推导：
 *   materials（MATERIAL_UPLOAD_DIR，默认 <data>/uploads/materials）、
 *   config（LLM_PROVIDERS_CONFIG / MCP_CONFIG_PATH 所在目录）、prompts（PROMPTS_DIR / CORE_FILES_DIR，Docker 为 <data>/prompts）。
 * - 排除数据库文件（*.db/*.sqlite* 及 -wal/-shm/-journal）、日志（logs/、*.log）、临时与备份目录
 *   （隐藏文件/目录、backups/、tmp/、temp/、cache/、node_modules/、*.tmp、*.swp、*~）；符号链接/Junction 一律不跟随。
 * - manifest 只记录逻辑资产根名 + 相对路径 + 文件 sha256/大小/修改时间，不记录宿主机绝对路径。
 * - 还原先校验、再逐个写临时文件 + fsync + 原子 rename；只覆盖备份中存在的文件，不删除备份之后新增的文件。
 */

export interface BackupAssetRoot {
  /** 资产根逻辑名（写入 manifest；还原时按同名根定位当前目录） */
  name: string;
  /** 资产根目录的绝对路径（不写入 manifest） */
  path: string;
}

export interface BackupAssetRootManifest {
  name: string;
  files: number;
  bytes: number;
}

export interface BackupFileManifest {
  /** 资产根逻辑名 */
  root: string;
  /** 相对资产根的 POSIX 路径 */
  path: string;
  /** 相对备份目录的存储路径：files/<root>/<path> */
  file: string;
  sha256: string;
  bytes: number;
  modifiedAt: string;
}

export const BACKUP_ASSET_ROOT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const BACKUP_FILES_DIRECTORY = 'files';
const BACKUP_FILE_SHA256_PATTERN = /^[a-f0-9]{64}$/;
const EXCLUDED_DIRECTORY_NAMES = new Set([
  'backup', 'backups', 'logs', 'log', 'tmp', 'temp', 'cache', 'node_modules', 'coverage'
]);
const EXCLUDED_FILE_PATTERN = /(?:^|\.)(?:db|sqlite|sqlite3)(?:-(?:wal|shm|journal))?$|\.log(?:\.\d+)?$|\.tmp(?:-.*)?$|\.swp$|~$/i;

export interface ResolveBackupAssetRootsOptions {
  backendRoot: string;
  dataDirectory?: string;
  env?: NodeJS.ProcessEnv;
}

function sameOrInsidePath(root: string, candidate: string): boolean {
  const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const relativePath = relative(normalize(root), normalize(candidate));
  return relativePath === ''
    || (!relativePath.startsWith(`..${sep}`) && relativePath !== '..' && !isAbsolute(relativePath));
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function assertSafeAssetRelativePath(relativePath: string): void {
  if (!relativePath || relativePath.includes('\0') || relativePath.includes('\\') || isAbsolute(relativePath)) {
    throw new Error('备份 manifest 资产文件路径无效');
  }
  const segments = relativePath.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || /^[A-Za-z]:$/.test(segment))) {
    throw new Error('备份 manifest 资产文件路径无效');
  }
}

export function parseBackupAssetRoots(spec: string, baseDirectory?: string): BackupAssetRoot[] {
  const roots: BackupAssetRoot[] = [];
  const names = new Set<string>();
  for (const rawItem of spec.split(/[,\n]/)) {
    const item = rawItem.trim();
    if (!item) continue;
    const separator = item.indexOf('=');
    if (separator <= 0) {
      throw new Error('WENFLOW_BACKUP_ASSET_ROOTS 每项格式应为 name=path（逗号分隔）');
    }
    const name = item.slice(0, separator).trim();
    const rawPath = item.slice(separator + 1).trim();
    if (!BACKUP_ASSET_ROOT_NAME_PATTERN.test(name)) {
      throw new Error(`备份资产根名称无效（小写字母/数字/_/-）: ${name}`);
    }
    if (!rawPath) throw new Error(`备份资产根 ${name} 缺少路径`);
    if (names.has(name)) throw new Error(`备份资产根名称重复: ${name}`);
    names.add(name);
    const absolutePath = isAbsolute(rawPath) || /^[A-Za-z]:[\\/]/.test(rawPath)
      ? resolve(rawPath)
      : resolve(baseDirectory ?? process.cwd(), rawPath);
    roots.push({ name, path: absolutePath });
  }
  if (roots.length === 0) throw new Error('WENFLOW_BACKUP_ASSET_ROOTS 为空');
  return roots;
}

/**
 * 解析本次备份/还原使用的资产根（默认按部署实际存储路径 + env 推导，可被 WENFLOW_BACKUP_ASSET_ROOTS 完全覆盖）。
 * 注意：是否启用独立遥测库不受这里影响；资产根始终是 data 卷内的文件，与数据库角色无关。
 */
export function resolveBackupAssetRoots(options: ResolveBackupAssetRootsOptions): BackupAssetRoot[] {
  const env = options.env ?? process.env;
  const backendRoot = resolve(options.backendRoot);
  const configuredSpec = asString(env.WENFLOW_BACKUP_ASSET_ROOTS).trim();
  if (configuredSpec) return parseBackupAssetRoots(configuredSpec, backendRoot);

  const dataDirectoryRaw = asString(options.dataDirectory ?? env.WENFLOW_DATA_DIR).trim();
  const dataRoot = dataDirectoryRaw ? resolve(dataDirectoryRaw) : undefined;
  const roots: BackupAssetRoot[] = [];
  const addRoot = (name: string, path: string) => {
    if (roots.some(root => root.name === name)) {
      throw new Error(`备份资产根名称重复: ${name}`);
    }
    roots.push({ name, path: resolve(path) });
  };
  const sameDirectory = (left: string, right: string) => {
    const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
    return normalize(resolve(left)) === normalize(resolve(right));
  };

  // 1) 资料上传（material-store.ts 默认 cwd/data/uploads/materials；Docker cwd=/app → /app/data/uploads/materials）
  const materialsRaw = asString(env.MATERIAL_UPLOAD_DIR).trim();
  const materialsPath = materialsRaw
    ? resolve(materialsRaw)
    : join(dataRoot ?? join(backendRoot, 'data'), 'uploads', 'materials');
  addRoot('materials', materialsPath);

  // 2) 可写配置（LLM 供应商注册表 / MCP 配置；Docker 镜像默认都指向 /app/data/config）
  const llmProvidersRaw = asString(env.LLM_PROVIDERS_CONFIG).trim();
  const mcpRaw = asString(env.MCP_CONFIG_PATH).trim();
  const llmProvidersPath = llmProvidersRaw ? resolve(llmProvidersRaw) : join(backendRoot, 'config', 'llm-providers.json');
  const mcpPath = mcpRaw ? resolve(mcpRaw) : join(backendRoot, 'config', 'mcp.json');
  const configDirs: string[] = [];
  const addConfigDirectory = (name: string, directory: string) => {
    if (configDirs.some(existing => sameDirectory(existing, directory))) return;
    configDirs.push(directory);
    addRoot(name, directory);
  };
  addConfigDirectory('config', dirname(llmProvidersPath));
  addConfigDirectory('config-mcp', dirname(mcpPath));

  // 3) 提示词快照（core / orchestration / manifests / skills.yaml / agent-snapshots.md；Docker 为 /app/data/prompts）
  const promptsRaw = asString(env.PROMPTS_DIR).trim();
  const coreFilesRaw = asString(env.CORE_FILES_DIR).trim();
  const promptsPath = promptsRaw
    ? resolve(promptsRaw)
    : coreFilesRaw
      ? dirname(resolve(coreFilesRaw))
      : dataRoot
        ? join(dataRoot, 'prompts')
        : resolve(backendRoot, '..', 'prompts');
  addRoot('prompts', promptsPath);

  return roots;
}

function isExcludedDirectoryName(name: string): boolean {
  return name.startsWith('.') || EXCLUDED_DIRECTORY_NAMES.has(name.toLowerCase());
}

function isExcludedFileName(name: string): boolean {
  return name.startsWith('.') || EXCLUDED_FILE_PATTERN.test(name);
}

interface CollectedAssetFile {
  root: string;
  relativePath: string;
  sourcePath: string;
}

async function walkAssetDirectory(
  rootName: string,
  currentDirectory: string,
  relativeDirectory: string,
  collected: CollectedAssetFile[]
): Promise<void> {
  const entries = await readdir(currentDirectory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    // 符号链接/Junction 不跟随、不备份（避免逃逸资产根或备份到任意宿主机路径）。
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (isExcludedDirectoryName(entry.name)) continue;
      const nextRelative = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      await walkAssetDirectory(rootName, join(currentDirectory, entry.name), nextRelative, collected);
      continue;
    }
    if (!entry.isFile()) continue;
    if (isExcludedFileName(entry.name)) continue;
    collected.push({
      root: rootName,
      relativePath: relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name,
      sourcePath: join(currentDirectory, entry.name)
    });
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

export async function backupAssetFiles(options: {
  roots: BackupAssetRoot[];
  stagingDirectory: string;
}): Promise<{ files: BackupFileManifest[]; assetRoots: BackupAssetRootManifest[] }> {
  const files: BackupFileManifest[] = [];
  const assetRoots: BackupAssetRootManifest[] = [];
  const seenNames = new Set<string>();
  for (const root of options.roots) {
    if (!BACKUP_ASSET_ROOT_NAME_PATTERN.test(root.name)) {
      throw new Error(`备份资产根名称无效（小写字母/数字/_/-）: ${root.name}`);
    }
    if (seenNames.has(root.name)) throw new Error(`备份资产根名称重复: ${root.name}`);
    seenNames.add(root.name);
    if (!isAbsolute(root.path)) throw new Error(`备份资产根必须是绝对路径: ${root.name}`);
    const rootPath = resolve(root.path);
    let rootStat;
    try {
      rootStat = await lstat(rootPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // 资产根尚未创建（如全新部署还没上传资料）：记录 0 文件，不视为错误。
        assetRoots.push({ name: root.name, files: 0, bytes: 0 });
        continue;
      }
      throw error;
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`资产根必须是普通目录（符号链接/Junction 不允许）: ${root.name}`);
    }
    const collected: CollectedAssetFile[] = [];
    await walkAssetDirectory(root.name, rootPath, '', collected);
    let totalBytes = 0;
    for (const file of collected) {
      const destination = join(options.stagingDirectory, BACKUP_FILES_DIRECTORY, file.root, ...file.relativePath.split('/'));
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const before = await lstat(file.sourcePath);
      if (before.isSymbolicLink() || !before.isFile()) {
        throw new Error(`资产文件必须是普通文件（符号链接/Junction 不允许）: ${file.root}/${file.relativePath}`);
      }
      await copyFile(file.sourcePath, destination);
      const after = await lstat(file.sourcePath);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
        throw new Error(`备份期间资产文件发生变化，请确认后端已停止写入: ${file.root}/${file.relativePath}`);
      }
      const destinationStat = await stat(destination);
      files.push({
        root: file.root,
        path: file.relativePath,
        file: `${BACKUP_FILES_DIRECTORY}/${file.root}/${file.relativePath}`,
        sha256: await sha256File(destination),
        bytes: destinationStat.size,
        modifiedAt: before.mtime.toISOString()
      });
      totalBytes += destinationStat.size;
    }
    assetRoots.push({ name: root.name, files: collected.length, bytes: totalBytes });
  }
  files.sort((left, right) => left.root === right.root
    ? left.path.localeCompare(right.path)
    : left.root.localeCompare(right.root));
  return { files, assetRoots };
}

export interface ValidatedAssetManifest {
  files: BackupFileManifest[];
  assetRoots: BackupAssetRootManifest[];
}

/** 校验 manifest 中 files / assetRoots 的结构、路径与计数一致性（verify/restore 共用）。 */
export function validateBackupAssetManifest(filesInput: unknown, rootsInput: unknown): ValidatedAssetManifest {
  if (!Array.isArray(filesInput) || !Array.isArray(rootsInput)) {
    throw new Error('备份 manifest 资产条目无效');
  }
  const rootNames = new Set<string>();
  const rootStats = new Map<string, { files: number; bytes: number }>();
  for (const rawRoot of rootsInput) {
    const root = rawRoot !== null && typeof rawRoot === 'object' ? rawRoot as Record<string, unknown> : {};
    const name = asString(root.name);
    if (!BACKUP_ASSET_ROOT_NAME_PATTERN.test(name) || rootNames.has(name)
      || typeof root.files !== 'number' || !Number.isSafeInteger(root.files) || root.files < 0
      || typeof root.bytes !== 'number' || !Number.isSafeInteger(root.bytes) || root.bytes < 0) {
      throw new Error('备份 manifest 资产根条目无效');
    }
    rootNames.add(name);
    rootStats.set(name, { files: root.files, bytes: root.bytes });
  }
  const files: BackupFileManifest[] = [];
  const seenKeys = new Set<string>();
  const actualStats = new Map<string, { files: number; bytes: number }>();
  for (const rawFile of filesInput) {
    const entry = rawFile !== null && typeof rawFile === 'object' ? rawFile as Record<string, unknown> : {};
    const root = asString(entry.root);
    const relativePath = asString(entry.path);
    if (!BACKUP_ASSET_ROOT_NAME_PATTERN.test(root) || !rootNames.has(root)) {
      throw new Error('备份 manifest 资产文件条目无效');
    }
    assertSafeAssetRelativePath(relativePath);
    if (entry.file !== `${BACKUP_FILES_DIRECTORY}/${root}/${relativePath}`
      || typeof entry.sha256 !== 'string' || !BACKUP_FILE_SHA256_PATTERN.test(entry.sha256)
      || typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0
      || typeof entry.modifiedAt !== 'string' || Number.isNaN(Date.parse(entry.modifiedAt))) {
      throw new Error('备份 manifest 资产文件条目无效');
    }
    const key = `${root}/${relativePath}`;
    if (seenKeys.has(key)) throw new Error('备份 manifest 资产文件条目重复');
    seenKeys.add(key);
    files.push({
      root,
      path: relativePath,
      file: entry.file,
      sha256: entry.sha256,
      bytes: entry.bytes,
      modifiedAt: entry.modifiedAt
    });
    const stats = actualStats.get(root) ?? { files: 0, bytes: 0 };
    stats.files += 1;
    stats.bytes += entry.bytes;
    actualStats.set(root, stats);
  }
  for (const [name, expected] of rootStats) {
    const actual = actualStats.get(name) ?? { files: 0, bytes: 0 };
    if (actual.files !== expected.files || actual.bytes !== expected.bytes) {
      throw new Error('备份 manifest 资产根统计与文件清单不一致');
    }
  }
  const assetRoots: BackupAssetRootManifest[] = [...rootStats.entries()]
    .map(([name, stats]) => ({ name, files: stats.files, bytes: stats.bytes }));
  return { files, assetRoots };
}

function backupAssetFilePath(backupDirectory: string, entry: BackupFileManifest): string {
  return join(backupDirectory, BACKUP_FILES_DIRECTORY, entry.root, ...entry.path.split('/'));
}

export async function verifyAssetFiles(
  canonicalBackupDirectory: string,
  files: BackupFileManifest[]
): Promise<void> {
  for (const entry of files) {
    const source = backupAssetFilePath(canonicalBackupDirectory, entry);
    if (!sameOrInsidePath(canonicalBackupDirectory, source)) {
      throw new Error('备份 manifest 资产文件路径逃逸备份目录');
    }
    const sourceStat = await lstat(source).catch(() => null);
    if (!sourceStat || sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
      throw new Error(`备份资产文件缺失或不是普通文件: ${entry.root}/${entry.path}`);
    }
    if (sourceStat.size !== entry.bytes || await sha256File(source) !== entry.sha256) {
      throw new Error(`备份资产文件校验和不匹配: ${entry.root}/${entry.path}`);
    }
  }
}

export interface RestoreAssetFilesOptions {
  canonicalBackupDirectory: string;
  files: BackupFileManifest[];
  roots: BackupAssetRoot[];
}

export interface RestoredAssetFile {
  root: string;
  path: string;
  file: string;
}

async function resolveRestoreRoots(
  files: BackupFileManifest[],
  roots: BackupAssetRoot[]
): Promise<Map<string, string>> {
  const currentByName = new Map<string, string>();
  for (const root of roots) {
    if (!BACKUP_ASSET_ROOT_NAME_PATTERN.test(root.name)) {
      throw new Error(`备份资产根名称无效（小写字母/数字/_/-）: ${root.name}`);
    }
    if (currentByName.has(root.name)) throw new Error(`备份资产根名称重复: ${root.name}`);
    if (!isAbsolute(root.path)) throw new Error(`备份资产根必须是绝对路径: ${root.name}`);
    currentByName.set(root.name, root.path);
  }
  const referencedRoots = [...new Set(files.map(file => file.root))].sort();
  const missing = referencedRoots.filter(name => !currentByName.has(name));
  if (missing.length > 0) {
    throw new Error(
      `备份包含的文件资产（${referencedRoots.join(', ')}）与当前配置的资产目录（${[...currentByName.keys()].sort().join(', ')}）不一致；`
      + '请对齐 MATERIAL_UPLOAD_DIR / LLM_PROVIDERS_CONFIG / MCP_CONFIG_PATH / PROMPTS_DIR 或 WENFLOW_BACKUP_ASSET_ROOTS 后再还原'
    );
  }
  const resolved = new Map<string, string>();
  for (const name of referencedRoots) {
    const rootPath = resolve(currentByName.get(name)!);
    const existing = await lstat(rootPath).catch(() => null);
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        throw new Error(`还原资产根必须是普通目录（符号链接/Junction 不允许）: ${name}`);
      }
    } else {
      await mkdir(rootPath, { recursive: true, mode: 0o700 });
    }
    const canonical = await realpath(rootPath);
    const canonicalStat = await lstat(canonical);
    if (canonicalStat.isSymbolicLink() || !canonicalStat.isDirectory()) {
      throw new Error(`还原资产根必须是普通目录（符号链接/Junction 不允许）: ${name}`);
    }
    resolved.set(name, canonical);
  }
  return resolved;
}

export async function restoreAssetFiles(options: RestoreAssetFilesOptions): Promise<RestoredAssetFile[]> {
  if (options.files.length === 0) return [];
  const roots = await resolveRestoreRoots(options.files, options.roots);
  interface RestorePlan { entry: BackupFileManifest; root: string; target: string; }
  const plans: RestorePlan[] = [];
  // 预检全部目标：任何路径逃逸、符号链接、非常规文件都会在写盘前拒绝。
  for (const entry of options.files) {
    const rootReal = roots.get(entry.root)!;
    const target = join(rootReal, ...entry.path.split('/'));
    if (!sameOrInsidePath(rootReal, target)) {
      throw new Error(`备份 manifest 资产文件路径逃逸资产根: ${entry.root}/${entry.path}`);
    }
    const segments = entry.path.split('/');
    let current = rootReal;
    for (let index = 0; index < segments.length - 1; index += 1) {
      current = join(current, segments[index]);
      const parentStat = await lstat(current).catch(() => null);
      if (!parentStat) break;
      if (parentStat.isSymbolicLink()) {
        throw new Error(`还原目标路径包含符号链接/Junction，拒绝覆盖: ${entry.root}/${entry.path}`);
      }
      if (!parentStat.isDirectory()) {
        throw new Error(`还原目标父路径不是目录，拒绝覆盖: ${entry.root}/${entry.path}`);
      }
    }
    const targetStat = await lstat(target).catch(() => null);
    if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
      throw new Error(`还原目标不是普通文件，拒绝覆盖: ${entry.root}/${entry.path}`);
    }
    plans.push({ entry, root: rootReal, target });
  }
  const restored: RestoredAssetFile[] = [];
  for (const plan of plans) {
    const { entry, root, target } = plan;
    const source = backupAssetFilePath(options.canonicalBackupDirectory, entry);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const parentReal = await realpath(dirname(target));
    if (!sameOrInsidePath(root, parentReal)) {
      throw new Error(`还原目标路径逃逸资产根，拒绝覆盖: ${entry.root}/${entry.path}`);
    }
    const temp = `${target}.restore-${randomUUID()}`;
    try {
      await copyFile(source, temp);
      await syncFile(temp);
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    restored.push({ root: entry.root, path: entry.path, file: entry.file });
  }
  return restored;
}
