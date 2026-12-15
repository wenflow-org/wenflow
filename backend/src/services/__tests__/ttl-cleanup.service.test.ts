const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
const mockRunBackgroundTask = jest.fn()

function modelMock() {
  return {
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 })
  }
}

const mainModels = {
  password_reset_tokens: modelMock(),
  projection_access_grants: modelMock(),
  teaching_message_operations: modelMock(),
  session_finalization_operations: modelMock(),
  virtual_operation_receipts: modelMock(),
  virtual_experiment_commands: modelMock(),
  backend_boot_registry: modelMock()
}
const systemModels = {
  node_config_changes: modelMock(),
  prompt_eval_runs: modelMock()
}
const telemetryModels = {
  llm_execution_attempts: modelMock()
}

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: mainModels
}))
jest.mock('../../config/system-database', () => ({
  __esModule: true,
  default: systemModels
}))
jest.mock('../../config/telemetry-database', () => ({
  __esModule: true,
  default: telemetryModels
}))
jest.mock('../../utils/logger', () => ({ logger: mockLogger }))
jest.mock('../jobs/background-task-tracker.service', () => ({ runBackgroundTask: mockRunBackgroundTask }))

import {
  TTL_CLEANUP_BATCH_SIZE,
  TtlCleanupService,
  resolveTtlCleanupIntervalMs,
  resolveTtlRetentionDays,
  TTL_CLEANUP_SPECS
} from '../platform/ttl-cleanup.service'

const NOW = new Date('2026-12-14T12:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000

describe('ttl-cleanup.service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    for (const model of [...Object.values(mainModels), ...Object.values(systemModels), ...Object.values(telemetryModels)]) {
      model.findMany.mockResolvedValue([])
      model.count.mockResolvedValue(0)
      model.deleteMany.mockResolvedValue({ count: 0 })
    }
  })

  it('dry-run 只统计不删除，覆盖全部声明表', async () => {
    const service = new TtlCleanupService({ dryRun: true })

    const result = await service.run(NOW)

    expect(result!.dryRun).toBe(true)
    expect(result!.tables.map(item => item.key)).toEqual(TTL_CLEANUP_SPECS.map(spec => spec.key))
    for (const model of [...Object.values(mainModels), ...Object.values(systemModels), ...Object.values(telemetryModels)]) {
      expect(model.count).toHaveBeenCalledTimes(1)
      expect(model.deleteMany).not.toHaveBeenCalled()
    }
  })

  it('过期凭证按 expiresAt 删除；遥测表走遥测库；幂等账本只删终态', async () => {
    const service = new TtlCleanupService({ dryRun: false })
    mainModels.password_reset_tokens.findMany
      .mockResolvedValueOnce([{ id: 't1' }])
      .mockResolvedValueOnce([])
    mainModels.password_reset_tokens.deleteMany.mockResolvedValue({ count: 1 })
    telemetryModels.llm_execution_attempts.findMany
      .mockResolvedValueOnce([{ id: 'a1' }])
      .mockResolvedValueOnce([])
    telemetryModels.llm_execution_attempts.deleteMany.mockResolvedValue({ count: 1 })

    const result = await service.run(NOW)

    expect(mainModels.password_reset_tokens.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['t1'] } } })
    expect(telemetryModels.llm_execution_attempts.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['a1'] } } })
    expect(mainModels.teaching_message_operations.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { in: ['completed', 'failed'] },
          updatedAt: { lt: new Date(NOW.getTime() - 30 * DAY) }
        }
      })
    )
    expect(result!.tables.find(item => item.key === 'password_reset_tokens')!.deletedRows).toBe(1)
    expect(result!.tables.find(item => item.key === 'llm_execution_attempts')!.deletedRows).toBe(1)
  })

  it('backend_boot_registry 用 epoch 毫秒比较 hb_at', async () => {
    const service = new TtlCleanupService({ dryRun: false })

    await service.run(NOW)

    expect(mainModels.backend_boot_registry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { hb_at: { lt: NOW.getTime() - DAY } } })
    )
  })

  it('分批删除：满批继续取下一批，空批退出', async () => {
    const service = new TtlCleanupService({ dryRun: false })
    const fullBatch = Array.from({ length: TTL_CLEANUP_BATCH_SIZE }, (_, index) => ({ id: `g${index}` }))
    mainModels.session_finalization_operations.findMany
      .mockResolvedValueOnce(fullBatch)
      .mockResolvedValueOnce([{ id: 'last' }])
      .mockResolvedValueOnce([])
    mainModels.session_finalization_operations.deleteMany
      .mockResolvedValueOnce({ count: TTL_CLEANUP_BATCH_SIZE })
      .mockResolvedValueOnce({ count: 1 })

    const result = await service.run(NOW)

    expect(mainModels.session_finalization_operations.deleteMany).toHaveBeenCalledTimes(2)
    expect(result!.tables.find(item => item.key === 'session_finalization_operations')!.deletedRows).toBe(
      TTL_CLEANUP_BATCH_SIZE + 1
    )
  })

  it('服务排空中跳过本轮', async () => {
    const service = new TtlCleanupService({ dryRun: false, lifecycle: { isDraining: () => true } })

    const result = await service.run(NOW)

    expect(result!.skipped).toBe(true)
    expect(mainModels.password_reset_tokens.findMany).not.toHaveBeenCalled()
  })

  it('模型缺失时跳过该表且不抛错', async () => {
    const service = new TtlCleanupService({ dryRun: false, systemDatabase: {} })

    const result = await service.run(NOW)

    expect(result!.tables.find(item => item.key === 'node_config_changes')!.deletedRows).toBe(0)
    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[ttl-cleanup] 模型不可用，跳过',
      expect.objectContaining({ table: 'node_config_changes' })
    )
  })
})

describe('ttl-cleanup 配置解析', () => {
  it('间隔未配置/非法时回退 24h', () => {
    expect(resolveTtlCleanupIntervalMs(undefined)).toBe(24 * 60 * 60 * 1000)
    expect(resolveTtlCleanupIntervalMs('abc')).toBe(24 * 60 * 60 * 1000)
    expect(resolveTtlCleanupIntervalMs('0')).toBe(24 * 60 * 60 * 1000)
    expect(resolveTtlCleanupIntervalMs('6')).toBe(6 * 60 * 60 * 1000)
  })

  it('表级保留期可覆盖，非法值回退默认', () => {
    const spec = TTL_CLEANUP_SPECS.find(item => item.key === 'password_reset_tokens')!
    expect(resolveTtlRetentionDays(spec, {})).toBe(7)
    expect(resolveTtlRetentionDays(spec, { TTL_RETENTION_DAYS_PASSWORD_RESET_TOKENS: '14' })).toBe(14)
    expect(resolveTtlRetentionDays(spec, { TTL_RETENTION_DAYS_PASSWORD_RESET_TOKENS: '0' })).toBe(7)
  })
})
