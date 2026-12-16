import { ReadinessService } from '../platform/readiness.service'
import { FIELD_ROUTING_SEED_MANIFEST } from '../field-routing/field-routing-bootstrap.service'
import { encryptSecret } from '../../utils/secret-crypto'
import fs from 'fs'
import path from 'path'

const originalSecretKeys = process.env.SECRET_ENCRYPTION_KEYS
const originalSecretKeyId = process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID
// logger 模块加载会触发 dotenv，注入 backend/.env 的 AI_API_*；测试须显式隔离，
// 避免"平台 AI 路由缺配置"用例被环境变量兜底误判为 ok
const originalAiKey = process.env.AI_API_KEY
const originalAiUrl = process.env.AI_API_URL
const originalAiModel = process.env.AI_MODEL

const PRISMA_ROOT = path.resolve(__dirname, '../../../prisma')

function diskMigrationNames(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, 'migration.sql')))
    .map((entry) => entry.name)
    .sort()
}

function appliedRows(names: string[]) {
  return names.map((name) => ({ name, pending: 0 }))
}

function migrationDirs() {
  return {
    main: path.join(PRISMA_ROOT, 'migrations'),
    system: path.join(PRISMA_ROOT, 'system', 'migrations'),
    telemetry: path.join(PRISMA_ROOT, 'telemetry', 'migrations'),
  }
}

function createDatabases() {
  const main = {
    users: { findFirst: jest.fn().mockResolvedValue(null) },
    learning_paths: { findFirst: jest.fn().mockResolvedValue(null) },
    domain_event_outbox: { findFirst: jest.fn().mockResolvedValue(null) }
  }
  const system = {
    platform_api_configs: {
      findFirst: jest.fn().mockResolvedValue({
        apiUrl: 'https://api.example.com/v1',
        apiKey: 'test-key',
        defaultModel: 'test-model'
      })
    },
    agent_prompts: {
      findMany: jest.fn().mockResolvedValue([
        { agentId: 'skill:goal-conversation' },
        { agentId: 'skill:path-planning' },
        { agentId: 'skill:path-task-design' },
        { agentId: 'skill:teaching-turn' },
        { agentId: 'skill:teaching-wrapup' }
      ])
    },
    agent_contracts: { count: jest.fn().mockResolvedValue(FIELD_ROUTING_SEED_MANIFEST.contractAgentIds.length), findMany: jest.fn().mockResolvedValue([]) },
    field_definitions: { count: jest.fn().mockResolvedValue(FIELD_ROUTING_SEED_MANIFEST.fieldKeys.length), findMany: jest.fn().mockResolvedValue([]) },
    agent_field_routings: { count: jest.fn().mockResolvedValue(FIELD_ROUTING_SEED_MANIFEST.routings.length), findMany: jest.fn().mockResolvedValue([]) },
    agent_registrations: { count: jest.fn().mockResolvedValue(1) },
    skill_registrations: { count: jest.fn().mockResolvedValue(1) }
  }
  return { main, system }
}

describe('ReadinessService', () => {
  beforeEach(() => {
    delete process.env.AI_API_KEY
    delete process.env.AI_API_URL
    delete process.env.AI_MODEL
  })

  afterEach(() => {
    if (originalSecretKeys === undefined) delete process.env.SECRET_ENCRYPTION_KEYS
    else process.env.SECRET_ENCRYPTION_KEYS = originalSecretKeys
    if (originalSecretKeyId === undefined) delete process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID
    else process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = originalSecretKeyId
    if (originalAiKey === undefined) delete process.env.AI_API_KEY
    else process.env.AI_API_KEY = originalAiKey
    if (originalAiUrl === undefined) delete process.env.AI_API_URL
    else process.env.AI_API_URL = originalAiUrl
    if (originalAiModel === undefined) delete process.env.AI_MODEL
    else process.env.AI_MODEL = originalAiModel
  })

  it('双库和核心运行态可读时返回 ready', async () => {
    const { main, system } = createDatabases()
    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(true)
    expect(result.checks).toEqual({
      mainDatabase: 'ok',
      systemDatabase: 'ok',
      telemetryDatabase: 'skipped',
      migrations: 'skipped',
      corePrompts: 'ok',
      aiConfiguration: 'ok',
      fieldRouting: 'ok',
      gatewayRegistry: 'ok'
    })
  })

  it('主库查询失败时只返回状态，不泄露错误', async () => {
    const { main, system } = createDatabases()
    main.users.findFirst.mockRejectedValue(new Error('file:/secret/path.db'))
    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(false)
    expect(result.checks.mainDatabase).toBe('failed')
    expect(JSON.stringify(result)).not.toContain('secret/path')
  })

  it('缺少 ACTIVE Prompt 或注册表为空时不 ready', async () => {
    const { main, system } = createDatabases()
    system.agent_prompts.findMany.mockResolvedValue([])
    system.skill_registrations.count.mockResolvedValue(0)
    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(false)
    expect(result.checks.corePrompts).toBe('failed')
    expect(result.checks.gatewayRegistry).toBe('failed')
  })

  it('平台 AI 路由缺少 endpoint、key 或 model 时降级为 warning 且不阻塞整体 ready', async () => {
    const { main, system } = createDatabases()
    system.platform_api_configs.findFirst.mockResolvedValue({
      apiUrl: 'https://api.example.com/v1',
      apiKey: '',
      defaultModel: 'test-model'
    })
    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(true)
    expect(result.checks.aiConfiguration).toBe('warning')
  })

  it('#142：平台 key 为文档占位值（sk-your-api-key）时报 warning 而非 ok', async () => {
    const { main, system } = createDatabases()
    system.platform_api_configs.findFirst.mockResolvedValue({
      apiUrl: 'https://api.example.com/v1',
      apiKey: 'sk-your-api-key',
      defaultModel: 'test-model'
    })
    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(true)
    expect(result.checks.aiConfiguration).toBe('warning')
  })

  it('#142：平台 key 密文为文档占位值时同样报 warning', async () => {
    process.env.SECRET_ENCRYPTION_KEYS = `test:${Buffer.alloc(32, 7).toString('base64')}`
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'test'
    const { main, system } = createDatabases()
    system.platform_api_configs.findFirst.mockResolvedValue({
      apiUrl: 'https://api.example.com/v1',
      apiKey: encryptSecret('sk-your-api-key', 'system.platform_api_configs.apiKey'),
      defaultModel: 'test-model'
    })

    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(true)
    expect(result.checks.aiConfiguration).toBe('warning')
  })

  it('#142：env 兜底 AI_API_KEY 为占位值时报 warning，真实 key 仍报 ok', async () => {
    const { main, system } = createDatabases()
    system.platform_api_configs.findFirst.mockResolvedValue({
      apiUrl: 'https://api.example.com/v1',
      apiKey: '',
      defaultModel: 'test-model'
    })

    process.env.AI_API_KEY = 'sk-your-api-key'
    const placeholderResult = await new ReadinessService(main, system).check()
    expect(placeholderResult.checks.aiConfiguration).toBe('warning')

    process.env.AI_API_KEY = 'sk-real-abc123def456'
    const realResult = await new ReadinessService(main, system).check()
    expect(realResult.checks.aiConfiguration).toBe('ok')
  })

  it('平台 API Key 加密后仍会验证其可解密性', async () => {
    process.env.SECRET_ENCRYPTION_KEYS = `test:${Buffer.alloc(32, 7).toString('base64')}`
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'test'
    const { main, system } = createDatabases()
    system.platform_api_configs.findFirst.mockResolvedValue({
      apiUrl: 'https://api.example.com/v1',
      apiKey: encryptSecret('test-key', 'system.platform_api_configs.apiKey'),
      defaultModel: 'test-model'
    })

    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(true)
    expect(result.checks.aiConfiguration).toBe('ok')
  })

  it('平台 API Key 密文无法解密时降级为 warning 且不阻塞整体 ready', async () => {
    process.env.SECRET_ENCRYPTION_KEYS = `test:${Buffer.alloc(32, 7).toString('base64')}`
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'test'
    const encrypted = encryptSecret('test-key', 'system.platform_api_configs.apiKey')
    process.env.SECRET_ENCRYPTION_KEYS = `other:${Buffer.alloc(32, 8).toString('base64')}`
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'other'
    const { main, system } = createDatabases()
    system.platform_api_configs.findFirst.mockResolvedValue({
      apiUrl: 'https://api.example.com/v1',
      apiKey: encrypted,
      defaultModel: 'test-model'
    })

    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(true)
    expect(result.checks.aiConfiguration).toBe('warning')
  })

  it('字段路由 seed 只完成一部分时不 ready', async () => {
    const { main, system } = createDatabases()
    system.field_definitions.count.mockResolvedValue(FIELD_ROUTING_SEED_MANIFEST.fieldKeys.length - 1)
    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(false)
    expect(result.checks.fieldRouting).toBe('failed')
  })

  it('查询超时时返回 not ready', async () => {
    const { main, system } = createDatabases()
    main.users.findFirst.mockImplementation(() => new Promise(() => undefined))
    const result = await new ReadinessService(main, system, 5).check()

    expect(result.ready).toBe(false)
    expect(result.checks.mainDatabase).toBe('failed')
  })

  it('draining 时立即 not ready 且不再查询数据库', async () => {
    const { main, system } = createDatabases()
    const result = await new ReadinessService(main, system, 2000, () => true).check()

    expect(result.ready).toBe(false)
    expect(main.users.findFirst).not.toHaveBeenCalled()
    expect(system.agent_prompts.findMany).not.toHaveBeenCalled()
  })

  it('遥测库不可读时 not ready（第三库纳入就绪）', async () => {
    const { main, system } = createDatabases()
    const telemetry = {
      agent_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      prompt_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      llm_execution_attempts: { findFirst: jest.fn().mockRejectedValue(new Error('no such table')) },
    }
    const result = await new ReadinessService(main, system, 2000, () => false, telemetry).check()

    expect(result.ready).toBe(false)
    expect(result.checks.telemetryDatabase).toBe('failed')
  })

  it('迁移历史有未完成/回滚行时 not ready', async () => {
    const { main, system } = createDatabases()
    const dirs = migrationDirs()
    const mainRows = appliedRows(diskMigrationNames(dirs.main))
    const systemRows = appliedRows(diskMigrationNames(dirs.system))
    systemRows[0] = { ...systemRows[0], pending: 1 }
    Object.assign(main, { $queryRawUnsafe: jest.fn().mockResolvedValue(mainRows) })
    Object.assign(system, { $queryRawUnsafe: jest.fn().mockResolvedValue(systemRows) })
    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(false)
    expect(result.checks.migrations).toBe('failed')
  })

  it('三库迁移历史完整时 migrations=ok', async () => {
    const { main, system } = createDatabases()
    const dirs = migrationDirs()
    Object.assign(main, { $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.main))) })
    Object.assign(system, { $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.system))) })
    const telemetry = {
      agent_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      prompt_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      llm_execution_attempts: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.telemetry))),
    }
    const result = await new ReadinessService(main, system, 2000, () => false, telemetry).check()

    expect(result.ready).toBe(true)
    expect(result.checks.telemetryDatabase).toBe('ok')
    expect(result.checks.migrations).toBe('ok')
  })

  it('R-01：磁盘存在但 DB 未应用的迁移时 not ready', async () => {
    const { main, system } = createDatabases()
    const dirs = migrationDirs()
    const expectedMain = diskMigrationNames(dirs.main)
    expect(expectedMain.length).toBeGreaterThan(0)
    // 模拟：最新一个迁移已落盘，但尚未 migrate deploy（DB 里没有它的已完成行）
    Object.assign(main, { $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(expectedMain.slice(0, -1))) })
    Object.assign(system, { $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.system))) })
    const telemetry = {
      agent_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      prompt_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      llm_execution_attempts: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.telemetry))),
    }
    const result = await new ReadinessService(main, system, 2000, () => false, telemetry).check()

    expect(result.ready).toBe(false)
    expect(result.checks.migrations).toBe('failed')
  })

  it('R-01：遥测库少一个已落盘迁移时 not ready', async () => {
    const { main, system } = createDatabases()
    const dirs = migrationDirs()
    Object.assign(main, { $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.main))) })
    Object.assign(system, { $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.system))) })
    const expectedTelemetry = diskMigrationNames(dirs.telemetry)
    expect(expectedTelemetry.length).toBeGreaterThan(0)
    const telemetry = {
      agent_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      prompt_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      llm_execution_attempts: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(expectedTelemetry.slice(0, -1))),
    }
    const result = await new ReadinessService(main, system, 2000, () => false, telemetry).check()

    expect(result.ready).toBe(false)
    expect(result.checks.migrations).toBe('failed')
  })

  it('R-01：迁移历史为空时 not ready', async () => {
    const { main, system } = createDatabases()
    Object.assign(main, { $queryRawUnsafe: jest.fn().mockResolvedValue([]) })
    Object.assign(system, { $queryRawUnsafe: jest.fn().mockResolvedValue([]) })
    const result = await new ReadinessService(main, system).check()

    expect(result.ready).toBe(false)
    expect(result.checks.migrations).toBe('failed')
  })

  it('R-01：迁移目录缺失/不可读时降级为只校验 DB 状态，不误报失败', async () => {
    const { main, system } = createDatabases()
    const missing = path.join(__dirname, '__no_such_migrations_dir__')
    Object.assign(main, { $queryRawUnsafe: jest.fn().mockResolvedValue([{ name: 'any_applied_migration', pending: 0 }]) })
    Object.assign(system, { $queryRawUnsafe: jest.fn().mockResolvedValue([{ name: 'any_system_migration', pending: 0 }]) })
    const result = await new ReadinessService(main, system, 2000, () => false, null, {
      main: missing, system: missing, telemetry: missing,
    }).check()

    expect(result.ready).toBe(true)
    expect(result.checks.migrations).toBe('ok')
  })

  it('R-01：未分库时遥测客户端复用主库，不因独立 telemetry baseline 未应用到主库而误报', async () => {
    const { main, system } = createDatabases()
    const dirs = migrationDirs()
    const raw = jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.main)))
    Object.assign(main, {
      $queryRawUnsafe: raw,
      // 未分库时同一个 PrismaClient 同时承载遥测三表
      agent_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      prompt_call_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      llm_execution_attempts: { findFirst: jest.fn().mockResolvedValue(null) },
    })
    Object.assign(system, { $queryRawUnsafe: jest.fn().mockResolvedValue(appliedRows(diskMigrationNames(dirs.system))) })
    // 未分库：telemetryPrisma === prisma（同一引用）；主库只应用了 main 迁移，没有 telemetry baseline
    const result = await new ReadinessService(main, system, 2000, () => false, main as never).check()

    expect(result.ready).toBe(true)
    expect(result.checks.migrations).toBe('ok')
    expect(raw).toHaveBeenCalledTimes(1)
  })
})
