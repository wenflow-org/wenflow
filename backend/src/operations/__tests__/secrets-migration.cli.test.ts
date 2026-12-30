export {}

const mainPrismaDisconnect = jest.fn().mockResolvedValue(undefined)
const systemPrismaDisconnect = jest.fn().mockResolvedValue(undefined)
const mainMcpFindMany = jest.fn()
const mainMcpUpdate = jest.fn()
const emptyMainModel = () => ({ findMany: jest.fn().mockResolvedValue([]), update: jest.fn() })
const emptySystemModel = () => ({ findMany: jest.fn().mockResolvedValue([]), update: jest.fn() })
const userApis = emptyMainModel()
const userAgents = emptyMainModel()
const platform = emptySystemModel()
const skills = emptySystemModel()
const providerSecrets = emptySystemModel()

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    user_api_configs: userApis,
    user_agent_model_configs: userAgents,
    user_agent_configs: userAgents,
    user_mcp_configs: { findMany: mainMcpFindMany, update: mainMcpUpdate },
    $disconnect: mainPrismaDisconnect
  }
}))

jest.mock('../../config/system-database', () => ({
  __esModule: true,
  default: {
    platform_api_configs: platform,
    skill_model_configs: skills,
    provider_secrets: providerSecrets,
    $disconnect: systemPrismaDisconnect
  }
}))

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSecretsMigrationCli, runSecretsMigrationCliMain } from '../secrets-migration.cli'

const currentKey = Buffer.alloc(32, 7).toString('base64')

describe('密钥审计/迁移 operations CLI（Docker runtime 可用）', () => {
  const originalKeys = process.env.SECRET_ENCRYPTION_KEYS
  const originalCurrentKeyId = process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID
  const originalExitCode = process.exitCode

  beforeEach(() => {
    jest.clearAllMocks()
    userApis.findMany.mockResolvedValue([])
    userAgents.findMany.mockResolvedValue([])
    platform.findMany.mockResolvedValue([])
    skills.findMany.mockResolvedValue([])
    providerSecrets.findMany.mockResolvedValue([])
    mainMcpFindMany.mockResolvedValue([])
    mainMcpUpdate.mockResolvedValue({})
    process.env.SECRET_ENCRYPTION_KEYS = `v1:${currentKey}`
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'v1'
    process.exitCode = 0
  })

  afterAll(() => {
    if (originalKeys === undefined) delete process.env.SECRET_ENCRYPTION_KEYS
    else process.env.SECRET_ENCRYPTION_KEYS = originalKeys
    if (originalCurrentKeyId === undefined) delete process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID
    else process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = originalCurrentKeyId
    process.exitCode = originalExitCode
  })

  it('--help 输出 Docker/本地用法且不访问数据库', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      expect(await runSecretsMigrationCli(['--help'])).toBe(0)
      const text = String(logSpy.mock.calls[0][0])
      expect(text).toContain('dist/operations/secrets-migration.cli.js')
      expect(text).toContain('--apply')
      expect(text).toContain('docker compose run --rm --no-deps --entrypoint node backend')
      expect(platform.findMany).not.toHaveBeenCalled()
    } finally {
      logSpy.mockRestore()
    }
  })

  it('默认 db audit 只统计不写库，输出与旧脚本一致的 JSON', async () => {
    platform.findMany.mockResolvedValue([{ id: 'p1', apiKey: 'plain-platform-key' }])
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      expect(await runSecretsMigrationCli([])).toBe(0)
      expect(JSON.parse(String(logSpy.mock.calls[0][0]))).toEqual({
        mode: 'audit', scanned: 1, pending: 1, migrated: 0, failed: 0
      })
      expect(platform.update).not.toHaveBeenCalled()
    } finally {
      logSpy.mockRestore()
    }
  })

  it('--apply 将明文密钥加密写库', async () => {
    platform.findMany.mockResolvedValue([{ id: 'p1', apiKey: 'plain-platform-key' }])
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      expect(await runSecretsMigrationCli(['--apply'])).toBe(0)
      expect(platform.update).toHaveBeenCalledTimes(1)
      expect(platform.update.mock.calls[0][0].data.apiKey).toMatch(/^wfsec:v1:v1:/)
      expect(JSON.parse(String(logSpy.mock.calls[0][0]))).toEqual({
        mode: 'apply', scanned: 1, pending: 1, migrated: 1, failed: 0
      })
    } finally {
      logSpy.mockRestore()
    }
  })

  it('--mode=mcp 支持 --file 空格与等号两种写法并执行轮换', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-secrets-cli-'))
    const configPath = join(dir, 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ providers: [{ id: 'p1', apiKey: 'plain-mcp-key' }] }), 'utf8')
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      expect(await runSecretsMigrationCli(['--mode=mcp', '--file', configPath, '--apply'])).toBe(0)
      const saved = JSON.parse(readFileSync(configPath, 'utf8')) as { providers: Array<{ apiKey: string }> }
      expect(saved.providers[0].apiKey).toMatch(/^wfsec:v1:v1:/)
      const output = JSON.parse(String(logSpy.mock.calls[0][0]))
      expect(output).toMatchObject({ mode: 'apply', file: configPath, scanned: 1, pending: 1, migrated: 1, failed: 0 })

      writeFileSync(configPath, JSON.stringify({ providers: [{ id: 'p2', apiKey: 'plain-mcp-key-2' }] }), 'utf8')
      expect(await runSecretsMigrationCli([`--mode=mcp`, `--file=${configPath}`, '--apply'])).toBe(0)
      const savedAgain = JSON.parse(readFileSync(configPath, 'utf8')) as { providers: Array<{ apiKey: string }> }
      expect(savedAgain.providers[0].apiKey).toMatch(/^wfsec:v1:v1:/)
    } finally {
      logSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('未知 --mode 返回退出码 1 并打印可选值', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(await runSecretsMigrationCli(['--mode=bogus'])).toBe(1)
      expect(String(errorSpy.mock.calls[0][0])).toContain('未知的 --mode=bogus')
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('致命错误被捕获为退出码 1，并始终断开数据库连接', async () => {
    delete process.env.SECRET_ENCRYPTION_KEYS
    delete process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(await runSecretsMigrationCliMain(['--mode=db'])).toBe(1)
      expect(process.exitCode).toBe(1)
      expect(String(errorSpy.mock.calls[0][0])).toContain('[secret-migration] fatal:')
      expect(mainPrismaDisconnect).toHaveBeenCalled()
      expect(systemPrismaDisconnect).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('旧 ts-node 脚本保持薄封装，runtime 镜像/构建产物包含 operations CLI', () => {
    const fs = require('node:fs') as typeof import('node:fs')
    const path = require('node:path') as typeof import('node:path')
    const backendRoot = path.resolve(__dirname, '..', '..', '..')
    const repoRoot = path.resolve(backendRoot, '..')
    const legacyScript = fs.readFileSync(path.join(backendRoot, 'src', 'scripts', 'migrate-database-secrets.ts'), 'utf8')
    expect(legacyScript).toContain('runSecretsMigrationCliMain')
    expect(legacyScript).not.toContain('findMany')
    expect(legacyScript).not.toContain('reencryptSecret')
    const dockerfile = fs.readFileSync(path.join(backendRoot, 'Dockerfile'), 'utf8')
    expect(dockerfile).toContain('dist/operations/secrets-migration.cli.js')
    const service = fs.readFileSync(path.join(backendRoot, 'src', 'services', 'security', 'secret-migration.service.ts'), 'utf8')
    expect(service).toContain('export async function migrateDatabaseSecrets')
    expect(service).toContain('export function migrateMcpSecrets')
    const packageJson = JSON.parse(fs.readFileSync(path.join(backendRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    // 现有 npm 脚本行为兼容：仍走 ts-node 旧入口（薄封装）。
    expect(packageJson.scripts['secrets:audit']).toContain('src/scripts/migrate-database-secrets.ts')
    expect(packageJson.scripts['secrets:migrate']).toContain('src/scripts/migrate-database-secrets.ts --apply')
    expect(repoRoot).toBeTruthy()
  })
})
