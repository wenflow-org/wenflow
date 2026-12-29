export {}

const mainMcpFindMany = jest.fn()
const mainMcpUpdate = jest.fn()

const emptyMainModel = () => ({ findMany: jest.fn().mockResolvedValue([]), update: jest.fn() })
const emptySystemModel = () => ({ findMany: jest.fn().mockResolvedValue([]), update: jest.fn() })
const userApis = emptyMainModel()
const userAgents = emptyMainModel()
const platform = emptySystemModel()
const skills = emptySystemModel()
const lab = emptySystemModel()
const providerSecrets = emptySystemModel()

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    user_api_configs: userApis,
    user_agent_model_configs: userAgents,
    user_agent_configs: userAgents,
    user_mcp_configs: { findMany: mainMcpFindMany, update: mainMcpUpdate },
    $disconnect: jest.fn()
  }
}))

jest.mock('../../config/system-database', () => ({
  __esModule: true,
  default: {
    platform_api_configs: platform,
    skill_model_configs: skills,
    agent_lab_configs: lab,
    provider_secrets: providerSecrets,
    $disconnect: jest.fn()
  }
}))

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateDatabaseSecrets, migrateMcpSecrets } from '../migrate-database-secrets'
import { decryptSecret, encryptSecret } from '../../utils/secret-crypto'
import { USER_MCP_SECRET_CONTEXTS } from '../../services/mcp/user-mcp-config.service'
import { PROVIDER_SECRET_AAD } from '../../services/security/provider-secrets.service'

const oldKey = Buffer.alloc(32, 1).toString('base64')
const currentKey = Buffer.alloc(32, 2).toString('base64')
const healthCheckContext = 'main.user_mcp_configs.healthCheck'

describe('数据库 Secret 迁移', () => {
  const originalKeys = process.env.SECRET_ENCRYPTION_KEYS
  const originalCurrentKeyId = process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID

  beforeEach(() => {
    jest.clearAllMocks()
    userApis.findMany.mockResolvedValue([])
    userAgents.findMany.mockResolvedValue([])
    platform.findMany.mockResolvedValue([])
    skills.findMany.mockResolvedValue([])
    lab.findMany.mockResolvedValue([])
    providerSecrets.findMany.mockResolvedValue([])
    mainMcpFindMany.mockResolvedValue([])
    mainMcpUpdate.mockResolvedValue({})
    process.env.SECRET_ENCRYPTION_KEYS = `old:${oldKey},current:${currentKey}`
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'current'
  })

  afterAll(() => {
    if (originalKeys === undefined) delete process.env.SECRET_ENCRYPTION_KEYS
    else process.env.SECRET_ENCRYPTION_KEYS = originalKeys
    if (originalCurrentKeyId === undefined) delete process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID
    else process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = originalCurrentKeyId
  })

  it('审计根标量 healthCheck Secret 但不写库', async () => {
    mainMcpFindMany.mockResolvedValue([{
      id: 'mcp-1',
      providers: '[]',
      tools: '[]',
      healthCheck: JSON.stringify('Bearer legacy-secret')
    }])

    const stats = await migrateDatabaseSecrets(false)

    expect(stats).toEqual({ scanned: 3, pending: 1, migrated: 0, failed: 0 })
    expect(mainMcpUpdate).not.toHaveBeenCalled()
  })

  it('应用模式将旧密钥根标量轮换到当前密钥', async () => {
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'old'
    const oldEnvelope = encryptSecret('Bearer legacy-secret', healthCheckContext)!
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'current'
    mainMcpFindMany.mockResolvedValue([{
      id: 'mcp-1',
      providers: '[]',
      tools: '[]',
      healthCheck: JSON.stringify(oldEnvelope)
    }])

    const stats = await migrateDatabaseSecrets(true)

    expect(stats).toEqual({ scanned: 3, pending: 1, migrated: 1, failed: 0 })
    expect(mainMcpUpdate).toHaveBeenCalledTimes(1)
    const stored = JSON.parse(mainMcpUpdate.mock.calls[0][0].data.healthCheck)
    expect(stored).toMatch(/^wfsec:v1:current:/)
    expect(decryptSecret(stored, healthCheckContext)).toBe('Bearer legacy-secret')
  })

  it('providers 使用冻结 AAD（servers）轮换，而不是按当前列名拼 providers', async () => {
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'old'
    const oldEnvelope = encryptSecret('mcp-provider-key', USER_MCP_SECRET_CONTEXTS.providers)!
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'current'
    mainMcpFindMany.mockResolvedValue([{
      id: 'mcp-2',
      providers: JSON.stringify([{ id: 'p1', apiKey: oldEnvelope }]),
      tools: '[]',
      healthCheck: 'null'
    }])

    const stats = await migrateDatabaseSecrets(true)

    expect(stats.migrated).toBe(1)
    const storedTree = JSON.parse(mainMcpUpdate.mock.calls[0][0].data.providers)
    expect(decryptSecret(storedTree[0].apiKey, USER_MCP_SECRET_CONTEXTS.providers)).toBe('mcp-provider-key')
  })

  it('把 system.provider_secrets.apiKey 纳入扫描与重加密', async () => {
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'old'
    const oldEnvelope = encryptSecret('byok-provider-key', PROVIDER_SECRET_AAD)!
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'current'
    providerSecrets.findMany.mockResolvedValue([{ id: 'ps-1', apiKey: oldEnvelope }])

    const stats = await migrateDatabaseSecrets(true)

    expect(stats).toEqual({ scanned: 1, pending: 1, migrated: 1, failed: 0 })
    const stored = providerSecrets.update.mock.calls[0][0].data.apiKey
    expect(stored).toMatch(/^wfsec:v1:current:/)
    expect(decryptSecret(stored, PROVIDER_SECRET_AAD)).toBe('byok-provider-key')
  })

  it('--mode=mcp 能把旧 key 密文轮换到 current（不再跳过已加密值）', () => {
    const context = 'system.mcp_config.apiKey'
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'old'
    const oldEnvelope = encryptSecret('mcp-provider-key', context)!
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'current'

    const dir = mkdtempSync(join(tmpdir(), 'wf-mcp-secret-'))
    const configPath = join(dir, 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ providers: [{ id: 'p1', apiKey: oldEnvelope }] }), 'utf8')
    try {
      const stats = migrateMcpSecrets(true, configPath)
      expect(stats).toEqual({ scanned: 1, pending: 1, migrated: 1, failed: 0 })
      const saved = JSON.parse(readFileSync(configPath, 'utf8'))
      expect(saved.providers[0].apiKey).toMatch(/^wfsec:v1:current:/)
      expect(decryptSecret(saved.providers[0].apiKey, context)).toBe('mcp-provider-key')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('--mode=mcp 未显式指定路径时默认读取 MCP_CONFIG_PATH 指向的配置', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-mcp-env-'))
    const envConfigPath = join(dir, 'env-mcp.json')
    writeFileSync(envConfigPath, JSON.stringify({ providers: [{ id: 'env', apiKey: 'env-plain-key' }] }), 'utf8')
    const previous = process.env.MCP_CONFIG_PATH
    process.env.MCP_CONFIG_PATH = `  ${envConfigPath}  `
    try {
      const stats = migrateMcpSecrets(true)
      expect(stats).toEqual({ scanned: 1, pending: 1, migrated: 1, failed: 0 })
      const saved = JSON.parse(readFileSync(envConfigPath, 'utf8'))
      expect(saved.providers[0].apiKey).toMatch(/^wfsec:v1:current:/)
      expect(decryptSecret(saved.providers[0].apiKey, 'system.mcp_config.apiKey')).toBe('env-plain-key')
    } finally {
      if (previous === undefined) delete process.env.MCP_CONFIG_PATH
      else process.env.MCP_CONFIG_PATH = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('显式 configPath 优先于 MCP_CONFIG_PATH', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-mcp-explicit-'))
    const envConfigPath = join(dir, 'env-mcp.json')
    const explicitConfigPath = join(dir, 'explicit-mcp.json')
    writeFileSync(envConfigPath, JSON.stringify({ providers: [{ id: 'env', apiKey: 'env-plain-key' }] }), 'utf8')
    writeFileSync(explicitConfigPath, JSON.stringify({ providers: [{ id: 'explicit', apiKey: 'explicit-plain-key' }] }), 'utf8')
    const previous = process.env.MCP_CONFIG_PATH
    process.env.MCP_CONFIG_PATH = envConfigPath
    try {
      const stats = migrateMcpSecrets(true, explicitConfigPath)
      expect(stats).toEqual({ scanned: 1, pending: 1, migrated: 1, failed: 0 })
      const savedExplicit = JSON.parse(readFileSync(explicitConfigPath, 'utf8'))
      expect(savedExplicit.providers[0].apiKey).toMatch(/^wfsec:v1:current:/)
      // 显式路径优先：环境变量指向的文件不应被改写
      const savedEnv = JSON.parse(readFileSync(envConfigPath, 'utf8'))
      expect(savedEnv.providers[0].apiKey).toBe('env-plain-key')
    } finally {
      if (previous === undefined) delete process.env.MCP_CONFIG_PATH
      else process.env.MCP_CONFIG_PATH = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
