const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }

jest.mock('../../utils/logger', () => ({ logger: mockLogger }))

import {
  SQLITE_BUSY_TIMEOUT_MS,
  initializeSqlitePragmas,
  isSqliteDatabaseUrl,
  readBusyTimeout,
  withSqliteConnectionParams
} from '../sqlite-pragmas'

describe('sqlite-pragmas', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('识别 SQLite URL', () => {
    expect(isSqliteDatabaseUrl('file:./dev.db')).toBe(true)
    expect(isSqliteDatabaseUrl(' file:../system.db ')).toBe(true)
    expect(isSqliteDatabaseUrl('postgresql://localhost/db')).toBe(false)
    expect(isSqliteDatabaseUrl('')).toBe(false)
    expect(isSqliteDatabaseUrl(undefined)).toBe(false)
  })

  it('SQLite URL 追加 connection_limit=1 与 socket_timeout=30，已有参数不覆盖', () => {
    expect(withSqliteConnectionParams('file:./dev.db')).toBe('file:./dev.db?connection_limit=1&socket_timeout=30')
    expect(withSqliteConnectionParams('file:./dev.db?mode=rwc')).toBe('file:./dev.db?mode=rwc&connection_limit=1&socket_timeout=30')
    expect(withSqliteConnectionParams('file:./dev.db?connection_limit=3')).toBe('file:./dev.db?connection_limit=3&socket_timeout=30')
    expect(withSqliteConnectionParams('file:./dev.db?socket_timeout=5')).toBe('file:./dev.db?socket_timeout=5&connection_limit=1')
    expect(withSqliteConnectionParams('postgresql://localhost/db')).toBe('postgresql://localhost/db')
  })

  it('用 queryRaw 执行会返回结果行的 PRAGMA，并回读 busy_timeout', async () => {
    const client = {
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('busy_timeout;')) return [{ busy_timeout: SQLITE_BUSY_TIMEOUT_MS }]
        return []
      })
    }

    const result = await initializeSqlitePragmas(client, { label: 'main' })

    expect(result.failures).toEqual([])
    expect(result.busyTimeout).toBe(SQLITE_BUSY_TIMEOUT_MS)
    expect(client.$queryRawUnsafe.mock.calls.map(([sql]) => sql)).toEqual([
      'PRAGMA journal_mode=WAL;',
      `PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`,
      'PRAGMA synchronous=NORMAL;',
      'PRAGMA busy_timeout;'
    ])
    expect(mockLogger.warn).not.toHaveBeenCalled()
  })

  it('单个 PRAGMA 失败会记录具体错误，而不是被 allSettled 吞掉', async () => {
    const client = {
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('journal_mode')) throw new Error('Execute returned results')
        if (sql.includes('busy_timeout;')) return [{ busy_timeout: SQLITE_BUSY_TIMEOUT_MS }]
        return []
      })
    }

    const result = await initializeSqlitePragmas(client, { label: 'main' })

    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toContain('journal_mode=WAL')
    expect(result.failures[0]).toContain('Execute returned results')
    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[main] SQLite PRAGMA 初始化未全部生效',
      expect.objectContaining({ failures: [expect.stringContaining('journal_mode=WAL')] })
    )
  })

  it('busy_timeout 回读不符时单独告警', async () => {
    const client = {
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('busy_timeout;')) return [{ busy_timeout: 0 }]
        return []
      })
    }

    const result = await initializeSqlitePragmas(client, { label: 'system' })

    expect(result.busyTimeout).toBe(0)
    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[system] SQLite busy_timeout 未生效',
      { expected: SQLITE_BUSY_TIMEOUT_MS, actual: 0 }
    )
  })

  it('autoVacuum 开关决定是否追加配置（遥测库）', async () => {
    const client = { $queryRawUnsafe: jest.fn(async (_sql: string) => [{ busy_timeout: SQLITE_BUSY_TIMEOUT_MS }]) }

    await initializeSqlitePragmas(client, { label: 'telemetry', autoVacuum: true })

    expect(client.$queryRawUnsafe.mock.calls.map(([sql]) => sql)).toContain('PRAGMA auto_vacuum=INCREMENTAL;')
  })

  it('兼容 SQLite Prisma 返回的 timeout 字段与字符串值', () => {
    expect(readBusyTimeout([{ busy_timeout: '30000' }])).toBe(30000)
    // 实测 Prisma SQLite 的 PRAGMA busy_timeout 返回列名是 timeout
    expect(readBusyTimeout([{ timeout: '30000' }])).toBe(30000)
    expect(readBusyTimeout([{ timeout: 30000 }])).toBe(30000)
    expect(readBusyTimeout([])).toBeNull()
    expect(readBusyTimeout(null)).toBeNull()
  })
})
