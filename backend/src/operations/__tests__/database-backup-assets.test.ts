import { createHash, randomBytes } from 'crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import sqlite3 from 'sqlite3'
import {
  BackupAssetRoot,
  createDatabaseBackup,
  DatabaseBackupManifest,
  restoreDatabaseBackup,
  verifyDatabaseBackup
} from '../database-backup'
import { parseBackupAssetRoots, resolveBackupAssetRoots } from '../backup-assets'
import { closeDatabase, executeSql, openDatabase, validateSqliteDatabase } from '../sqlite-database'

const MAIN_TABLES = ['users', 'learning_paths', 'path_generation_runs', 'domain_event_outbox', 'learner_projections']
const SYSTEM_TABLES = ['agent_prompts', 'agent_contracts', 'agent_field_routings', 'prompt_eval_cases']
const TELEMETRY_TABLES = ['agent_call_logs', 'prompt_call_logs', 'llm_execution_attempts']

const ASSET_FILES: Record<string, string> = {
  'uploads/materials/user1/doc.md': '# material doc',
  'uploads/materials/user1/record.json': '{"id":"m1"}',
  'uploads/materials/user1/nested/index.json': '{"chunks":[]}',
  'config/llm-providers.json': '{"providers":[]}',
  'config/mcp.json': '{"providers":[]}',
  'prompts/core/teach.yaml': 'skillId: teach',
  'prompts/skills.yaml': 'version: 1',
  'prompts/agent-snapshots.md': '# snapshots',
  'prompts/manifests/teach.yaml': 'x: 1'
}

const EXCLUDED_ASSET_FILES: Record<string, string> = {
  'uploads/materials/user1/evil.db': 'sqlite',
  'uploads/materials/user1/evil.db-wal': 'wal',
  'uploads/materials/user1/evil.db-shm': 'shm',
  'uploads/materials/user1/evil.sqlite': 'sqlite',
  'uploads/materials/user1/app.log': 'log',
  'uploads/materials/logs/old.txt': 'log directory',
  'uploads/materials/tmp/scratch.txt': 'tmp directory',
  'uploads/materials/.hidden': 'hidden file',
  'uploads/materials/user1/.partial-x': 'hidden file',
  'uploads/materials/backups/old.md': 'backup directory',
  'uploads/materials/node_modules/pkg/index.js': 'node modules',
  'uploads/materials/user1/note.tmp': 'tmp file',
  'config/.env': 'SECRET=1',
  'prompts/backups/unified-edit/old.yaml': 'backup directory'
}

const EXPECTED_INCLUDED = [
  'config:llm-providers.json',
  'config:mcp.json',
  'materials:user1/doc.md',
  'materials:user1/nested/index.json',
  'materials:user1/record.json',
  'prompts:agent-snapshots.md',
  'prompts:core/teach.yaml',
  'prompts:manifests/teach.yaml',
  'prompts:skills.yaml'
]

describe('database backup file assets', () => {
  let workspace: string
  let backendRoot: string
  let projectRoot: string
  let backupRoot: string
  let dataRoot: string
  let mainPath: string
  let systemPath: string
  let telemetryPath: string
  let assetRoots: BackupAssetRoot[]
  let previousKeys: string | undefined
  let previousCurrentKey: string | undefined
  const key = randomBytes(32).toString('base64')

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'wenflow-db-backup-assets-'))
    backendRoot = join(workspace, 'backend')
    projectRoot = join(workspace, 'project')
    backupRoot = join(workspace, 'external-backups')
    dataRoot = join(workspace, 'data')
    mainPath = join(dataRoot, 'main.db')
    systemPath = join(dataRoot, 'system.db')
    telemetryPath = join(dataRoot, 'telemetry.db')
    await mkdir(projectRoot)
    await mkdir(dataRoot)
    await createFixtureDatabase('main', mainPath, backendRoot)
    await createFixtureDatabase('system', systemPath, backendRoot)
    await createFixtureDatabase('telemetry', telemetryPath, backendRoot)
    for (const [relativePath, content] of Object.entries({ ...ASSET_FILES, ...EXCLUDED_ASSET_FILES })) {
      const filePath = join(dataRoot, relativePath)
      await mkdir(join(filePath, '..'), { recursive: true })
      await writeFile(filePath, content, 'utf8')
    }
    assetRoots = [
      { name: 'materials', path: join(dataRoot, 'uploads', 'materials') },
      { name: 'config', path: join(dataRoot, 'config') },
      { name: 'prompts', path: join(dataRoot, 'prompts') }
    ]
    previousKeys = process.env.SECRET_ENCRYPTION_KEYS
    previousCurrentKey = process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID
    process.env.SECRET_ENCRYPTION_KEYS = `v1:${key}`
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'v1'
  })

  afterEach(async () => {
    if (previousKeys === undefined) delete process.env.SECRET_ENCRYPTION_KEYS
    else process.env.SECRET_ENCRYPTION_KEYS = previousKeys
    if (previousCurrentKey === undefined) delete process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID
    else process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = previousCurrentKey
    await rm(workspace, { recursive: true, force: true })
  })

  async function createBackup(overrides: Partial<Parameters<typeof createDatabaseBackup>[0]> = {}) {
    return createDatabaseBackup({
      backendRoot,
      projectRoot,
      databaseUrl: `file:${mainPath}`,
      systemDatabaseUrl: `file:${systemPath}`,
      outputRoot: backupRoot,
      confirmQuiesced: true,
      skipPermissionAudit: true,
      assetRoots,
      ...overrides
    })
  }

  it('v2 备份包含资料/可写配置/提示词文件资产，排除 DB、日志、临时/备份目录并记录 sha256/大小/来源', async () => {
    const result = await createBackup()
    const manifest = result.manifest

    expect(manifest.schemaVersion).toBe('wenflow-sqlite-backup/v2')
    expect(manifest.files.map(entry => `${entry.root}:${entry.path}`).sort()).toEqual(EXPECTED_INCLUDED)
    expect(manifest.assetRoots).toEqual([
      { name: 'materials', files: 3, bytes: expect.any(Number) },
      { name: 'config', files: 2, bytes: expect.any(Number) },
      { name: 'prompts', files: 4, bytes: expect.any(Number) }
    ])
    for (const entry of manifest.files) {
      const source = await readFile(join(dataRoot, entry.root === 'materials' ? join('uploads', 'materials') : entry.root, entry.path))
      expect(entry.file).toBe(`files/${entry.root}/${entry.path}`)
      expect(entry.bytes).toBe(source.length)
      expect(entry.sha256).toBe(createHash('sha256').update(source).digest('hex'))
      expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/)
    }
    // manifest 不记录宿主机绝对路径，也不包含被排除的文件。
    const manifestText = await readFile(join(result.backupDirectory, 'manifest.json'), 'utf8')
    expect(manifestText).not.toContain(workspace)
    expect(manifestText).not.toContain('evil.db')
    expect(manifestText).not.toContain('.hidden')
    expect(manifestText).not.toContain('backups/')
    await expect(verifyDatabaseBackup(result.backupDirectory, backendRoot)).resolves.toEqual(manifest)
  })

  it('篡改任意资产文件后 verify 失败且 restore 不触碰当前数据', async () => {
    const result = await createBackup()
    await writeFile(join(result.backupDirectory, 'files', 'materials', 'user1', 'doc.md'), 'tampered')
    await expect(verifyDatabaseBackup(result.backupDirectory, backendRoot)).rejects.toThrow(/校验和不匹配/)

    await writeFile(mainPath, 'corrupted-db')
    await writeFile(join(dataRoot, 'uploads', 'materials', 'user1', 'doc.md'), 'current-doc')
    await expect(restoreDatabaseBackup({
      backupDirectory: result.backupDirectory,
      backendRoot,
      databaseUrl: `file:${mainPath}`,
      systemDatabaseUrl: `file:${systemPath}`,
      assetRoots,
      confirmQuiesced: true
    })).rejects.toThrow(/校验和不匹配/)
    expect(await readFile(join(dataRoot, 'uploads', 'materials', 'user1', 'doc.md'), 'utf8')).toBe('current-doc')
    expect(await readFile(mainPath, 'utf8')).toBe('corrupted-db')
  })

  it('restore 恢复被删/改的资料、配置、提示词与数据库，且不删除备份之后新增的文件', async () => {
    const result = await createBackup()
    const materialDoc = join(dataRoot, 'uploads', 'materials', 'user1', 'doc.md')
    const configMcp = join(dataRoot, 'config', 'mcp.json')
    const promptSkills = join(dataRoot, 'prompts', 'skills.yaml')
    const extraFile = join(dataRoot, 'uploads', 'materials', 'user1', 'after-backup.md')
    await writeFile(materialDoc, 'changed')
    await rm(configMcp)
    await writeFile(promptSkills, 'changed')
    await writeFile(extraFile, 'new after backup')
    await writeFile(mainPath, 'corrupted-db')
    await expect(restoreDatabaseBackup({
      backupDirectory: result.backupDirectory,
      backendRoot,
      databaseUrl: `file:${mainPath}`,
      systemDatabaseUrl: `file:${systemPath}`,
      assetRoots,
      confirmQuiesced: false
    })).rejects.toThrow(/confirm-quiesced/)
    // 未确认停写时不得改动任何文件。
    expect(await readFile(materialDoc, 'utf8')).toBe('changed')

    const restored = await restoreDatabaseBackup({
      backupDirectory: result.backupDirectory,
      backendRoot,
      databaseUrl: `file:${mainPath}`,
      systemDatabaseUrl: `file:${systemPath}`,
      assetRoots,
      confirmQuiesced: true
    })
    expect(restored.restored.map(item => item.role)).toEqual(['main', 'system'])
    expect(restored.restoredFiles.map(item => `${item.root}:${item.path}`).sort()).toEqual(EXPECTED_INCLUDED)
    expect(await readFile(materialDoc, 'utf8')).toBe('# material doc')
    expect(await readFile(configMcp, 'utf8')).toBe('{"providers":[]}')
    expect(await readFile(promptSkills, 'utf8')).toBe('version: 1')
    expect(await readFile(extraFile, 'utf8')).toBe('new after backup')
    await expect(validateSqliteDatabase(mainPath, 'main', backendRoot, result.manifest.databases[0].migrations))
      .resolves.toMatchObject({ journalMode: expect.any(String) })
  })

  it('当前资产根与 manifest 来源不一致时拒绝还原，且数据库保持原样', async () => {
    const result = await createBackup()
    const materialDoc = join(dataRoot, 'uploads', 'materials', 'user1', 'doc.md')
    await rm(materialDoc)
    await writeFile(mainPath, 'corrupted-db')
    await expect(restoreDatabaseBackup({
      backupDirectory: result.backupDirectory,
      backendRoot,
      databaseUrl: `file:${mainPath}`,
      systemDatabaseUrl: `file:${systemPath}`,
      // 缺少 prompts 根（例如 PROMPTS_DIR 被改到别处）
      assetRoots: assetRoots.filter(root => root.name !== 'prompts'),
      confirmQuiesced: true
    })).rejects.toThrow(/不一致/)
    expect(await readFile(mainPath, 'utf8')).toBe('corrupted-db')
    await expect(readFile(materialDoc)).rejects.toThrow()
  })

  it('兼容旧 v1 DB-only manifest：verify/restore 可用且不触碰文件资产', async () => {
    const result = await createBackup()
    const manifestPath = join(result.backupDirectory, 'manifest.json')
    const v2Manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
    const v1Manifest: Record<string, unknown> = { ...v2Manifest, schemaVersion: 'wenflow-sqlite-backup/v1' }
    delete v1Manifest.files
    delete v1Manifest.assetRoots
    await writeFile(manifestPath, `${JSON.stringify(v1Manifest, null, 2)}\n`, 'utf8')
    await rm(join(result.backupDirectory, 'files'), { recursive: true, force: true })

    await expect(verifyDatabaseBackup(result.backupDirectory, backendRoot))
      .resolves.toEqual(v1Manifest as unknown as DatabaseBackupManifest)

    // v1 不允许混入文件资产字段。
    await writeFile(manifestPath, `${JSON.stringify({ ...v1Manifest, files: [] }, null, 2)}\n`, 'utf8')
    await expect(verifyDatabaseBackup(result.backupDirectory, backendRoot)).rejects.toThrow(/格式无效/)
    await writeFile(manifestPath, `${JSON.stringify(v1Manifest, null, 2)}\n`, 'utf8')

    const materialDoc = join(dataRoot, 'uploads', 'materials', 'user1', 'doc.md')
    await rm(materialDoc)
    await writeFile(promptSkillsPath(), 'changed')
    await writeFile(mainPath, 'corrupted-db')
    const restored = await restoreDatabaseBackup({
      backupDirectory: result.backupDirectory,
      backendRoot,
      databaseUrl: `file:${mainPath}`,
      systemDatabaseUrl: `file:${systemPath}`,
      assetRoots,
      confirmQuiesced: true
    })
    expect(restored.restoredFiles).toEqual([])
    await expect(readFile(materialDoc)).rejects.toThrow()
    expect(await readFile(promptSkillsPath(), 'utf8')).toBe('changed')
    await expect(validateSqliteDatabase(mainPath, 'main', backendRoot, result.manifest.databases[0].migrations))
      .resolves.toMatchObject({ journalMode: expect.any(String) })
  })

  it('相对遥测库 URL 按 dataDirectory（Docker 数据卷）解析并随备份/还原保持一致', async () => {
    const result = await createBackup({
      telemetryDatabaseUrl: 'file:./telemetry.db',
      dataDirectory: dataRoot
    })
    expect(result.manifest.databases.map(database => database.role)).toEqual(['main', 'system', 'telemetry'])
    await expect(verifyDatabaseBackup(result.backupDirectory, backendRoot)).resolves.toEqual(result.manifest)
    await rm(telemetryPath)
    const restored = await restoreDatabaseBackup({
      backupDirectory: result.backupDirectory,
      backendRoot,
      databaseUrl: `file:${mainPath}`,
      systemDatabaseUrl: `file:${systemPath}`,
      telemetryDatabaseUrl: 'file:./telemetry.db',
      dataDirectory: dataRoot,
      assetRoots,
      confirmQuiesced: true
    })
    expect(restored.restored.map(item => item.role)).toEqual(['main', 'system', 'telemetry'])
    await expect(validateSqliteDatabase(telemetryPath, 'telemetry', backendRoot, result.manifest.databases[2].migrations))
      .resolves.toMatchObject({ journalMode: expect.any(String) })
  })

  it('dataDirectory 下的相对遥测库 URL 不允许逃出数据卷', async () => {
    await expect(createBackup({
      telemetryDatabaseUrl: 'file:../telemetry.db',
      dataDirectory: dataRoot
    })).rejects.toThrow(/数据目录/)
  })

  it('默认文件资产根按 env 推导（Docker 数据卷 / 裸机仓库），并可由 WENFLOW_BACKUP_ASSET_ROOTS 覆盖', () => {
    const dockerDataRoot = resolve('/app/data')
    const dockerRoots = resolveBackupAssetRoots({
      backendRoot: resolve('/app'),
      env: {
        WENFLOW_DATA_DIR: dockerDataRoot,
        LLM_PROVIDERS_CONFIG: join(dockerDataRoot, 'config', 'llm-providers.json'),
        MCP_CONFIG_PATH: join(dockerDataRoot, 'config', 'mcp.json')
      }
    })
    expect(dockerRoots).toEqual([
      { name: 'materials', path: join(dockerDataRoot, 'uploads', 'materials') },
      { name: 'config', path: join(dockerDataRoot, 'config') },
      { name: 'prompts', path: join(dockerDataRoot, 'prompts') }
    ])

    const localRoots = resolveBackupAssetRoots({ backendRoot: resolve('/repo/backend'), env: {} })
    expect(localRoots).toEqual([
      { name: 'materials', path: resolve('/repo/backend/data/uploads/materials') },
      { name: 'config', path: resolve('/repo/backend/config') },
      { name: 'prompts', path: resolve('/repo/prompts') }
    ])

    const custom = resolveBackupAssetRoots({
      backendRoot: resolve('/repo/backend'),
      env: { WENFLOW_BACKUP_ASSET_ROOTS: 'data=/srv/data,extra-config=/etc/wenflow' }
    })
    expect(custom).toEqual([
      { name: 'data', path: resolve('/srv/data') },
      { name: 'extra-config', path: resolve('/etc/wenflow') }
    ])
    expect(() => parseBackupAssetRoots('bad name=/x')).toThrow(/名称/)
    expect(() => parseBackupAssetRoots('a=/x,a=/y')).toThrow(/重复/)
    expect(() => parseBackupAssetRoots('no-separator')).toThrow(/name=path/)
  })

  function promptSkillsPath() {
    return join(dataRoot, 'prompts', 'skills.yaml')
  }
})

async function createFixtureDatabase(role: 'main' | 'system' | 'telemetry', filePath: string, backendRoot: string) {
  const migrationName = role === 'main'
    ? '20260717000000_main_baseline'
    : role === 'system'
      ? '20260717000000_system_baseline'
      : '20261214140000_telemetry_baseline'
  const migrationDirectory = role === 'main'
    ? join(backendRoot, 'prisma', 'migrations', migrationName)
    : role === 'system'
      ? join(backendRoot, 'prisma', 'system', 'migrations', migrationName)
      : join(backendRoot, 'prisma', 'telemetry', 'migrations', migrationName)
  await mkdir(migrationDirectory, { recursive: true })
  const migrationSql = role === 'main' ? '-- main fixture\n' : role === 'system' ? '-- system fixture\n' : '-- telemetry fixture\n'
  await writeFile(join(migrationDirectory, 'migration.sql'), migrationSql)
  const checksum = createHash('sha256').update(migrationSql).digest('hex')
  const tables = role === 'main' ? MAIN_TABLES : role === 'system' ? SYSTEM_TABLES : TELEMETRY_TABLES
  const database = await openDatabase(filePath, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE)
  try {
    await executeSql(database, `
      CREATE TABLE _prisma_migrations (
        id TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        finished_at DATETIME,
        migration_name TEXT NOT NULL,
        logs TEXT,
        rolled_back_at DATETIME,
        started_at DATETIME NOT NULL,
        applied_steps_count INTEGER NOT NULL DEFAULT 0
      );
      ${tables.map(table => `CREATE TABLE ${table} (id TEXT PRIMARY KEY);`).join('\n')}
      INSERT INTO _prisma_migrations (
        id, checksum, finished_at, migration_name, started_at, applied_steps_count
      ) VALUES ('migration-id', '${checksum}', CURRENT_TIMESTAMP, '${migrationName}', CURRENT_TIMESTAMP, 1);
    `)
  } finally {
    await closeDatabase(database)
  }
}
