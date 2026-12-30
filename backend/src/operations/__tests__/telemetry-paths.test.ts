import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { resolveTelemetrySqlitePath, sqliteUrlQuerySuffix } from '../../utils/runtime-paths'

const repoRoot = resolve(__dirname, '..', '..', '..', '..')
const backendRoot = resolve(__dirname, '..', '..', '..')
const deployScript = require('../../../scripts/deploy-telemetry-schema.js') as {
  absoluteTelemetryUrl: (value: string | undefined, env?: Record<string, string | undefined>) => string
}

describe('独立遥测库路径口径（Docker 数据卷）', () => {
  const dataRoot = resolve('/app/data')
  const schemaDirectory = join(backendRoot, 'prisma')

  it('未设置 dataDirectory（裸机/开发）时保持 backend/prisma 锚点', () => {
    expect(resolveTelemetrySqlitePath('file:./telemetry.db', { schemaDirectory }))
      .toBe(join(schemaDirectory, 'telemetry.db'))
    expect(resolveTelemetrySqlitePath('file:./telemetry.db?mode=ro', {
      schemaDirectory,
      dataDirectory: '  '
    })).toBe(join(schemaDirectory, 'telemetry.db'))
    expect(sqliteUrlQuerySuffix('file:./telemetry.db?mode=ro')).toBe('?mode=ro')
  })

  it('Docker 数据卷下 file:./telemetry.db 落在 /app/data/telemetry.db', () => {
    expect(resolveTelemetrySqlitePath('file:./telemetry.db', { schemaDirectory, dataDirectory: dataRoot }))
      .toBe(join(dataRoot, 'telemetry.db'))
    expect(resolveTelemetrySqlitePath('file:telemetry.db', { schemaDirectory, dataDirectory: dataRoot }))
      .toBe(join(dataRoot, 'telemetry.db'))
    expect(resolveTelemetrySqlitePath('file:sub/telemetry.db?mode=rw', { schemaDirectory, dataDirectory: dataRoot }))
      .toBe(join(dataRoot, 'sub', 'telemetry.db'))
  })

  it('绝对路径/内存库/非 SQLite URL 行为保持', () => {
    const absolute = resolve('/var/lib/wenflow/telemetry.db')
    expect(resolveTelemetrySqlitePath(`file:${absolute}`, { schemaDirectory, dataDirectory: dataRoot }))
      .toBe(absolute)
    expect(resolveTelemetrySqlitePath('file::memory:', { schemaDirectory, dataDirectory: dataRoot })).toBeNull()
    expect(resolveTelemetrySqlitePath('postgresql://localhost/telemetry', { schemaDirectory, dataDirectory: dataRoot })).toBeNull()
    expect(resolveTelemetrySqlitePath(undefined, { schemaDirectory, dataDirectory: dataRoot })).toBeNull()
  })

  it('dataDirectory 下相对路径不允许用 .. 逃出数据卷', () => {
    expect(() => resolveTelemetrySqlitePath('file:../telemetry.db', { schemaDirectory, dataDirectory: dataRoot }))
      .toThrow(/数据目录/)
    expect(() => resolveTelemetrySqlitePath('file:./sub/../../telemetry.db', { schemaDirectory, dataDirectory: dataRoot }))
      .toThrow(/数据目录/)
  })

  it('纯 JS 遥测迁移脚本与运行时 helper 同口径（含查询串与逃逸拒绝）', () => {
    // 裸机默认：backend/prisma
    expect(deployScript.absoluteTelemetryUrl('file:./telemetry.db', {})).toBe(`file:${join(schemaDirectory, 'telemetry.db')}`)
    // Docker：WENFLOW_DATA_DIR=/app/data
    expect(deployScript.absoluteTelemetryUrl('file:./telemetry.db', { WENFLOW_DATA_DIR: dataRoot }))
      .toBe(`file:${join(dataRoot, 'telemetry.db')}`)
    expect(deployScript.absoluteTelemetryUrl('file:./sub/telemetry.db?mode=ro&socket_timeout=60', { WENFLOW_DATA_DIR: dataRoot }))
      .toBe(`file:${join(dataRoot, 'sub', 'telemetry.db')}?mode=ro&socket_timeout=60`)
    expect(deployScript.absoluteTelemetryUrl(`file:${resolve('/var/lib/wf/telemetry.db')}`, { WENFLOW_DATA_DIR: dataRoot }))
      .toBe(`file:${resolve('/var/lib/wf/telemetry.db')}`)
    expect(deployScript.absoluteTelemetryUrl('postgresql://host/db', {})).toBe('postgresql://host/db')
    expect(deployScript.absoluteTelemetryUrl('file::memory:', { WENFLOW_DATA_DIR: dataRoot })).toBe('file::memory:')
    expect(() => deployScript.absoluteTelemetryUrl('file:../telemetry.db', { WENFLOW_DATA_DIR: dataRoot }))
      .toThrow(/数据目录/)
    // 与 TS helper 对同一配置产出同一绝对路径
    const tsPath = resolveTelemetrySqlitePath('file:./telemetry.db', { schemaDirectory, dataDirectory: dataRoot })
    expect(deployScript.absoluteTelemetryUrl('file:./telemetry.db', { WENFLOW_DATA_DIR: dataRoot })).toBe(`file:${tsPath}`)
  })

  it('Docker 镜像与 compose 固定 WENFLOW_DATA_DIR，且不强行启用独立遥测库', () => {
    const dockerfile = readFileSync(join(repoRoot, 'backend', 'Dockerfile'), 'utf8')
    expect(dockerfile).toContain('ENV WENFLOW_DATA_DIR=/app/data')
    expect(dockerfile).toContain('dist/operations/secrets-migration.cli.js')

    const compose = readFileSync(join(repoRoot, 'docker-compose.yml'), 'utf8')
    expect(compose).toContain('- WENFLOW_DATA_DIR=/app/data')
    // 独立遥测库保持 opt-in：compose 不能无条件注入 TELEMETRY_DATABASE_URL（否则既有两库部署会被切成三库）
    expect(compose).not.toMatch(/^\s*-\s*TELEMETRY_DATABASE_URL=/m)
    // migrate 与 backend 两个服务都要有数据卷锚点
    expect(compose.match(/- WENFLOW_DATA_DIR=\/app\/data/g)?.length ?? 0).toBeGreaterThanOrEqual(2)

    const operations = readFileSync(join(repoRoot, 'docker-compose.operations.yml'), 'utf8')
    expect(operations).toContain('- WENFLOW_DATA_DIR=/app/data')
    expect(operations).not.toMatch(/^\s*-\s*TELEMETRY_DATABASE_URL=/m)

    const envExample = readFileSync(join(repoRoot, 'backend', '.env.example'), 'utf8')
    expect(envExample).toContain('WENFLOW_DATA_DIR')
    expect(envExample).toContain('file:./telemetry.db')
    expect(envExample).toMatch(/^# TELEMETRY_DATABASE_URL=/m)
  })
})
